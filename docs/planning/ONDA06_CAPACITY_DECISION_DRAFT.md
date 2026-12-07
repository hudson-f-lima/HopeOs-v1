# Onda 06 — capacidade e lista de espera

> **PROMOTED — D-129 (06/12/2026).** O Platform Owner autorizou a promoção da migration 042 com rollback, hashes e gates em PostgreSQL 16 descartável. As fontes executáveis são [migration 042](../../supabase/migrations/042_capacity_waitlist_resources.sql) e [rollback](../../supabase/rollback/042_down.sql). A aplicação em produção acompanha o merge futuro na `main`, conforme D-010. Split-Time e lista de espera automática continuam desligados na aplicação.

> O conteúdo SQL abaixo preserva o desenho anterior à promoção como referência histórica **DRAFT ONLY**. Para executar gates autorizados, use [gate 042](../../supabase/tests/gate_042.sql) e [concorrência 042](../../supabase/tests/concorrencia_042.sh) da revisão promovida. O contrato promovido usa o fuso global `America/Sao_Paulo` e inclui confirmação de oferta transacional, trigger de capacidade e exclusão de recurso. Os três cenários de concorrência promovidos são espera × espera, espera × link público comum e dois profissionais disputando o mesmo recurso. As provas marcadas como pendentes neste desenho devem ser verificadas contra esses arquivos e seus resultados.

## Pré-condições e limites da proposta

As chaves compostas de unidades/clientes vêm da 037, de profissionais da 038 e o escopo de agendamentos da 040. Serviços são um catálogo por empresa. A chave adicional proposta abaixo permite comprovar esse pertencimento. O vínculo de um profissional à unidade e sua escala ativa devem ser validados pela futura operação transacional. O SQL deste draft ainda não implementa confirmação de ofertas nem arbitragem de concorrência.

## 042_capacity_waitlist_resources.sql

```sql
-- DRAFT ONLY — NÃO APLICADO. NÃO executar nem promover.
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

ALTER TABLE public.servicos
  ADD COLUMN has_interleave_pause boolean NOT NULL DEFAULT false,
  ADD COLUMN pause_start_offset_min integer,
  ADD COLUMN pause_duration_min integer,
  ADD CONSTRAINT servicos_empresa_id_id_042 UNIQUE (empresa_id, id),
  ADD CONSTRAINT servicos_interleave_pause_valid CHECK (
    (NOT has_interleave_pause AND pause_start_offset_min IS NULL AND pause_duration_min IS NULL)
    OR (has_interleave_pause
      AND pause_start_offset_min IS NOT NULL AND pause_duration_min IS NOT NULL
      AND pause_start_offset_min >= 0 AND pause_duration_min > 0
      AND pause_start_offset_min::bigint + pause_duration_min::bigint < duracao_min::bigint)
  );

CREATE TABLE public.unit_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL,
  unidade_id uuid NOT NULL,
  nome text NOT NULL CHECK (length(btrim(nome)) > 0),
  ativo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT unit_resources_scope_042 UNIQUE (empresa_id, unidade_id, id),
  CONSTRAINT unit_resources_unit_042 FOREIGN KEY (empresa_id, unidade_id)
    REFERENCES public.unidades(empresa_id, id)
);

ALTER TABLE public.agendamentos
  ADD COLUMN is_flexible_pro boolean NOT NULL DEFAULT false,
  ADD COLUMN resource_id uuid DEFAULT NULL,
  ADD CONSTRAINT agendamentos_resource_unit_042 CHECK (resource_id IS NULL OR unidade_id IS NOT NULL),
  ADD CONSTRAINT agendamentos_resource_scope_042 FOREIGN KEY (empresa_id, unidade_id, resource_id)
    REFERENCES public.unit_resources(empresa_id, unidade_id, id);

CREATE TABLE public.waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL,
  unidade_id uuid NOT NULL,
  cliente_id uuid NOT NULL,
  servico_id uuid NOT NULL,
  profissional_id uuid,
  janela_inicio timestamptz NOT NULL,
  janela_fim timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'atendida', 'cancelada', 'expirada')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waitlist_entries_scope_042 UNIQUE (empresa_id, unidade_id, id),
  CONSTRAINT waitlist_entries_window_042 CHECK (janela_fim > janela_inicio),
  CONSTRAINT waitlist_entries_unit_042 FOREIGN KEY (empresa_id, unidade_id)
    REFERENCES public.unidades(empresa_id, id),
  CONSTRAINT waitlist_entries_client_042 FOREIGN KEY (empresa_id, cliente_id)
    REFERENCES public.clientes(empresa_id, id),
  CONSTRAINT waitlist_entries_service_042 FOREIGN KEY (empresa_id, servico_id)
    REFERENCES public.servicos(empresa_id, id),
  CONSTRAINT waitlist_entries_professional_042 FOREIGN KEY (empresa_id, profissional_id)
    REFERENCES public.profissionais(empresa_id, id)
);

CREATE TABLE public.gap_fill_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL,
  unidade_id uuid NOT NULL,
  waitlist_entry_id uuid NOT NULL,
  slot_token text NOT NULL UNIQUE CHECK (length(slot_token) >= 32),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'aceita', 'expirada', 'cancelada')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gap_fill_offers_expiry_042 CHECK (expires_at > created_at),
  CONSTRAINT gap_fill_offers_unit_042 FOREIGN KEY (empresa_id, unidade_id)
    REFERENCES public.unidades(empresa_id, id),
  CONSTRAINT gap_fill_offers_entry_042 FOREIGN KEY (empresa_id, unidade_id, waitlist_entry_id)
    REFERENCES public.waitlist_entries(empresa_id, unidade_id, id)
);
CREATE INDEX waitlist_entries_active_042 ON public.waitlist_entries(empresa_id, unidade_id, janela_inicio)
  WHERE status = 'ativa';
CREATE INDEX gap_fill_offers_pending_042 ON public.gap_fill_offers(empresa_id, unidade_id, expires_at)
  WHERE status = 'pendente';

ALTER TABLE public.unit_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waitlist_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gap_fill_offers ENABLE ROW LEVEL SECURITY;
CREATE POLICY unit_resources_scope ON public.unit_resources TO authenticated
  USING (public.flow_escopo_permitido_038(empresa_id, unidade_id))
  WITH CHECK (public.flow_escopo_permitido_038(empresa_id, unidade_id));
CREATE POLICY waitlist_entries_scope ON public.waitlist_entries TO authenticated
  USING (public.flow_escopo_permitido_038(empresa_id, unidade_id))
  WITH CHECK (public.flow_escopo_permitido_038(empresa_id, unidade_id));
CREATE POLICY gap_fill_offers_scope ON public.gap_fill_offers TO authenticated
  USING (public.flow_escopo_permitido_038(empresa_id, unidade_id))
  WITH CHECK (public.flow_escopo_permitido_038(empresa_id, unidade_id));
REVOKE ALL ON public.unit_resources, public.waitlist_entries, public.gap_fill_offers
  FROM PUBLIC, anon, authenticated;
-- Sem acesso direto do cliente nesta proposta. Qualquer concessão futura exige gates de RLS.
-- service_role tem bypass de RLS e exige autorização e escopo explícitos na API/RPC futura.
COMMIT;
```

`expires_at > created_at` valida a janela persistida. A expiração real deve ser conferida com relógio do servidor na confirmação, mesmo se o status ainda for `pendente`. O token deve ser aleatório, imprevisível e de uso único. Seu comprimento e unicidade não comprovam entropia. Token e contato do cliente devem ser omitidos de logs. Nenhum identificador enviado pelo cliente confere autoridade de empresa/unidade.

## 042_down.sql

```sql
-- DRAFT ONLY — NÃO APLICADO. NÃO executar.
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;
-- Impede corrida entre o guard e a remoção de schema. Sem CASCADE.
LOCK TABLE public.servicos, public.agendamentos, public.unit_resources,
  public.waitlist_entries, public.gap_fill_offers IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.gap_fill_offers)
     OR EXISTS (SELECT 1 FROM public.waitlist_entries)
     OR EXISTS (SELECT 1 FROM public.unit_resources)
     OR EXISTS (SELECT 1 FROM public.agendamentos WHERE is_flexible_pro OR resource_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.servicos WHERE has_interleave_pause
       OR pause_start_offset_min IS NOT NULL OR pause_duration_min IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback 042 bloqueado: existem dados operacionais' USING ERRCODE = '55000';
  END IF;
END $$;
ALTER TABLE public.agendamentos
  DROP CONSTRAINT agendamentos_resource_scope_042,
  DROP CONSTRAINT agendamentos_resource_unit_042,
  DROP COLUMN resource_id, DROP COLUMN is_flexible_pro;
DROP TABLE public.gap_fill_offers;
DROP TABLE public.waitlist_entries;
DROP TABLE public.unit_resources;
ALTER TABLE public.servicos
  DROP CONSTRAINT servicos_interleave_pause_valid,
  DROP CONSTRAINT servicos_empresa_id_id_042,
  DROP COLUMN pause_duration_min, DROP COLUMN pause_start_offset_min, DROP COLUMN has_interleave_pause;
COMMIT;
```

## gate_042.sql

```sql
-- DRAFT ONLY — NÃO APLICADO. Gate de schema futuro em banco descartável autorizado.
-- Executar imediatamente após upgrade com fixtures anteriores à 042, antes de habilitar flags.
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;
DO $$
DECLARE t text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.servicos WHERE has_interleave_pause IS DISTINCT FROM false
       OR pause_start_offset_min IS NOT NULL OR pause_duration_min IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.agendamentos
       WHERE is_flexible_pro IS DISTINCT FROM false OR resource_id IS NOT NULL) THEN
    RAISE EXCEPTION '042 deve preservar defaults desligados nos dados anteriores';
  END IF;
  FOREACH t IN ARRAY ARRAY['unit_resources', 'waitlist_entries', 'gap_fill_offers'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('public.' || t) AND relrowsecurity) THEN
      RAISE EXCEPTION '042 exige RLS em %', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass('public.' || t)
        AND polqual IS NOT NULL AND polwithcheck IS NOT NULL) THEN
      RAISE EXCEPTION '042 exige USING e WITH CHECK em %', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.servicos'::regclass AND conname = 'servicos_interleave_pause_valid'
        AND contype = 'c' AND convalidated) THEN
    RAISE EXCEPTION '042 exige constraint validada para pausa';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.gap_fill_offers'::regclass
        AND conname = 'gap_fill_offers_slot_token_key' AND contype = 'u') THEN
    RAISE EXCEPTION '042 exige token único';
  END IF;
END $$;
ROLLBACK;
```

Antes da promoção, completar o gate com fixtures sintéticas e controles negativos. Cobrir `INSERT` omitindo as colunas novas e confirmar defaults, pausa ligada com offsets nulos/negativos, duração zero ou fora da duração do serviço, token duplicado, expiração inválida, status inválido, FK de outra empresa e FK de outra unidade. Cada erro esperado deve usar savepoint e verificar o SQLSTATE da constraint correspondente. Validar negação direta para `anon`/`authenticated`; para testar as políticas com privilégios de tabela, conceder acesso somente dentro da transação descartável e depois fazer `ROLLBACK`. Usar JWTs de duas empresas e memberships com unidades distintas, testando leitura, inserção e alteração. O guard do rollback deve recusar cada tipo de dado operacional e manter schema/dados íntegros. Após fixtures limpas, validar upgrade → gate → downgrade → upgrade → gate. A inspeção de catálogo acima cobre estrutura; as provas comportamentais ainda estão pendentes.

## Promoção e concorrência obrigatória

A futura promoção exige operação transacional única usada por lista de espera, link público e reserva profissional, com travas em ordem estável e verificação de disponibilidade dentro da transação. O contrato precisa definir a identidade imutável da oferta, o vínculo com horário/profissional/recurso e consumo condicional do token pendente e não expirado. Datas e intervalos serão resolvidos no timezone real da unidade e comparados por instante, com fronteiras semiabertas `[início, fim)`. Alterações de escala e `disp_versao` devem ser revalidadas sob a mesma disciplina de concorrência. Esses elementos ainda precisam de implementação antes de qualquer habilitação.

Executar a prova em PostgreSQL descartável com conexões independentes, barreira para iniciar transações simultâneas e resultados persistidos inspecionados após commit.

- Disputar a mesma vaga entre oferta de espera e link público, depois entre oferta de espera e reserva profissional. Exatamente uma operação confirma em cada disputa. Os perdedores recebem `Horário não está mais disponível`.
- Repetir com o mesmo profissional e intervalos sobrepostos, inclusive entre unidades se ele atua em ambas. Unidade diferente não libera um profissional já ocupado.
- Repetir com profissionais distintos e o mesmo recurso físico na mesma unidade. Exatamente uma confirmação usa esse recurso.
- Confirmar que recursos distintos ou empresas distintas não se bloqueiam por coincidência de horário. Rejeitar referências cruzadas de empresa/unidade antes da reserva.
- Disputar duas confirmações do mesmo token, testar oferta expirada durante a espera pela trava e repetir pedido após timeout. Consumo do token, status da espera e agendamento devem confirmar ou reverter juntos.
- Inspecionar ausência de dupla ocupação, agendamento órfão, token consumido sem reserva e efeitos colaterais dos perdedores. Testar rollback da operação e propagação da mensagem funcional sem detalhes internos.

O gate e a prova Postgres desta proposta permanecem **NÃO EXECUTADOS**. Sua conclusão deve ser registrada contra a revisão futura autorizada, com comandos, resultados e controles negativos. Testes unitários e memory backend fornecem evidência adicional de regras puras.

## Flags desta entrega

`has_interleave_pause=false`, `is_flexible_pro=false`, `resource_id=NULL`. A entrega mantém o fluxo manual de lista de espera. Split-Time, interleaving, alocação de recurso e geração/envio automático de ofertas aguardam autorização e provas acima. A confirmação atual permanece no servidor com validação fail-closed de `disp_versao`.
