# PR-4a · SPEC 046 · Unicidade da agenda e consumo de assinatura

> **Status (26/12/2026): PROMOVIDA.** Aprovada na D-141, integrada no PR #223 e aplicada em produção em 22/12. O SQL vigente é `supabase/migrations/046_checkout_vinculo_assinatura.sql`; o texto abaixo é o registro do desenho de 20/12 e não deve ser executado.

**Registro original · DRAFT ONLY · 20/12/2026**
Base `f6558e6eb7da0331eff021f1bc257dff56c7382e` (#210–213). Esta proposta não autoriza migração, operação remota ou ativação de pagamentos. O experimento usa somente PostgreSQL 17 local descartável com o shim do projeto. As medições de produção do briefing são externas a este ensaio.

## 1. Escopo e critérios de aceite

| Item | Contrato da proposta | Prova que distingue 045 e 046 |
|---|---|---|
| BUG-01 | Cada par empresa e agendamento pertence a no máximo uma comanda para sempre. Uma venda avulsa continua independente. Estorno compensa valores e mantém o vínculo. | Dois grupos com primeiras chaves diferentes e uma etapa comum geram um único fechamento. O perdedor não deixa item, caixa ou vínculo parcial. |
| BUG-14 | Dois fechamentos de uma assinatura global disputam a mesma cota do serviço e ciclo. Após esperar a transação anterior, recontar usos válidos, inclusive os itens desta comanda. | Com uma cota restante, duas sessões e duas agendas, uma grava e a outra recebe conflito. Se a primeira reverter, a segunda pode concluir. |
| BUG-25 | Venda na data financeira de São Paulo. Uso do plano no dia civil do atendimento, ou da venda avulsa. Ciclo ancorado no início da assinatura. | Atendimento em 30/11 fechado em 20/12 consome novembro. A data do caixa não muda. |

O briefing identifica os IDs e temas. Os critérios de 14 e 25 são a interpretação funcional derivada de `backend/src/routes/index.js:102–116,1438–1460`, `backend/src/services/AssinaturaCheckout.js:37–74` e da RPC 022. Confirmar a correspondência com o inventário do Owner antes do PR-4b. Nenhum dos três itens muda de estado em produção neste PR.

## 2. Plano de implantação e fronteiras

1. **PR-4a, agora.** Revisar o domínio, a matriz de provas, as duas partes do UP e o DOWN. Executar em base sintética limpa. Conferir duplicidades, vínculo individual, grupo, replay, estorno e concorrência real. Testar a reversão e uma segunda carga.
2. **Decisão D-xxx, bloqueio do Owner.** Validar vínculo permanente mesmo após estorno integral, tratamento de unidade ausente no legado, regra de consumo, janela operacional e resposta de conflito. Repetir o inventário de vínculos em cópia autorizada e conciliada, inclusive órfãos e divergências de unidade. O zero de duplicidades informado em 19/12 não substitui esse passo. Não corrigir recibos ou ledgers por edição.
3. **PR-4b, após decisão.** Promover UP, DOWN, lock, gates SQL, backend e memoryBackend juntos. Conservar o cálculo de preço e a cota-parte, o fechamento e a escrita no ledger de equipe na mesma transação. Substituir a procura textual pela relação exata. Preservar o replay da mesma intenção, comparar a revisão financeira e rejeitar uma intenção diferente com 409. Nenhum reparo de agenda, evento ou baixa em caso de aborto. Testar também a via PostgREST e o cliente transacional, a seleção de unidade e o replay com resposta perdida.
4. **Implantação futura.** Manter `EQUIPE_PAGAMENTOS_LIBERADOS=false`. Drenar fechamentos antes da troca. Limitar a espera por locks, abortar integralmente em erro e medir o tempo da carga em cópia representativa. Só considerar virada da flag após merge, deploy e confirmação da 046 em produção conforme decisão do Owner. PR-5, liquidação, 047, M29/M30 e mudança das regras dos cinco ledgers não integram esta etapa.

**Ensaio da carga e operação.** Validar a cadeia 001–045, sem 036. Ensaiar ambos os blocos UP na ordem abaixo em transação única somente em clone descartável. Mesmo com `ROLLBACK`, esse ensaio usa DDL e bloqueia escritas. A recuperação UUIDv8 sem metadados varre a agenda da empresa para cada recibo nessa condição. Em ambiguidade interromper e conciliar. Para a promoção também verificar o custo do novo índice, privilégios e conexões READ COMMITTED. Executar os dois blocos DOWN na ordem inversa, em uma transação, apenas com checkout suspenso e consumidores anteriores compatíveis. A reversão mantém os usos já registrados e remove a garantia nova. Não reabrir vendas com versões mistas.

**Escopo dos dados.** A autorização continua na API. Resolver empresa e unidade do contexto autenticado. A agenda pertence à unidade e a assinatura à empresa. A API continua validando serviço, preço, aprovação, cobrança, horários, cliente e dia comum do grupo. O banco serializa consumo e vínculo. Não recalcular o passado nem misturar a data de venda com a competência do uso. Valores em centavos inteiros e ajustes por compensação conforme D-013. O saldo M16 segue vindo de `professional_wallet_ledger` (D-137).

**Paridade do PR-4b.** A rota atual valida as agendas individualmente. Rejeitar explicitamente um grupo com duas unidades conhecidas diferentes mesmo para operador com acesso a ambas. Mapear `AGENDAMENTO_ESCOPO_INVALIDO` para conflito 409 de origem alterada, mantendo 403 na autorização prévia. Contabilizar grupos legados nessa condição antes da carga. Espelhar vínculo exato, recusa sem efeitos parciais, estorno, recontagem e replay em `backend/src/dev/memoryBackend.js:514–529,657–723`. Cobrir as duas vias de `SupabaseRepository.js:548–617`. Verificar em PR-4b o relógio único e a configuração de isolamento da conexão PostgREST.

### Inventário prévio somente leitura · PostgreSQL 16+

Antes do PR-4b, com autorização expressa e visibilidade integral das três tabelas, executar **apenas o SELECT abaixo** em sessão de leitura no schema até 045. Não requer funções da 046. Registrar horário, versão, escopo e totais agregados. Não exportar snapshots ou identificadores. Comparar os totais com o universo esperado no instante da consulta. Se a visibilidade for parcial ou desconhecida, o resultado é inconclusivo.

Cada coluna após `comandas_com_vinculo` conta comandas afetadas, exceto `agendas_duplicadas`, que conta pares distintos de empresa e agenda. As categorias podem se sobrepor. Qualquer contagem dessas colunas acima de zero interrompe a promoção para conciliação. A unidade nula legada é aceita pelo UP proposto. O inventário representa um instante e não elimina a validação transacional na carga. A leitura pode fazer uma varredura das agendas para recuperar chaves UUIDv8 sem declaração.

<!-- inventario -->
```sql
WITH recibos AS (
  SELECT c.empresa_id, c.id, substr(c.id::text,15,1)='8' AS v8,
         c.snapshot #>> '{request,raw,agendamentoId}' AS primeiro,
         coalesce(nullif(c.snapshot #> '{request,raw,agendamentoIds}', 'null'::jsonb),'[]'::jsonb) AS lista,
         c.snapshot #>> '{request,raw,unidadeOrigemId}' AS origem
  FROM public.comandos c
), declarados AS (
  SELECT r.empresa_id, r.id, r.v8, r.origem, jsonb_typeof(r.lista)<>'array' AS lista_invalida,
         x.ids, coalesce(x.invalido,false) AS uuid_invalido
  FROM recibos r
  CROSS JOIN LATERAL (
    SELECT array_agg(DISTINCT uid ORDER BY uid) FILTER (WHERE uid IS NOT NULL) AS ids,
           bool_or(uid IS NULL) AS invalido
    FROM (
      SELECT CASE WHEN pg_input_is_valid(btrim(v),'uuid') THEN btrim(v)::uuid END AS uid
      FROM jsonb_array_elements_text(jsonb_build_array(r.primeiro) ||
           CASE WHEN jsonb_typeof(r.lista)='array' THEN r.lista ELSE '[]'::jsonb END) AS j(v)
      WHERE v IS NOT NULL AND v <> ''
    ) validados
  ) x
), candidatos AS (
  -- Para v8 declarado basta conferir o primeiro UUID ordenado. Legados sem lista exigem busca.
  SELECT d.empresa_id,d.id,a.id AS agenda,
         substring(sha256(convert_to('checkout-agendamento:v1:' || d.empresa_id::text ||
                   ':' || a.id::text,'UTF8')) FROM 1 FOR 16) AS b
  FROM declarados d JOIN public.agendamentos a ON a.empresa_id=d.empresa_id
  WHERE d.v8 AND (d.ids IS NULL OR a.id=d.ids[1])
), chaves AS (
  SELECT empresa_id,id,array_agg(agenda) AS encontrados
  FROM candidatos
  WHERE encode(set_byte(set_byte(b,6,(get_byte(b,6) & 15) | 128),
                        8,(get_byte(b,8) & 63) | 128),'hex')::uuid=id
  GROUP BY empresa_id,id
), resolvidos AS (
  SELECT d.*, d.v8 AND cardinality(k.encontrados) IS DISTINCT FROM 1 AS chave_inconsistente,
         coalesce(d.ids,k.encontrados) AS agendas,
         CASE WHEN pg_input_is_valid(d.origem,'uuid') THEN d.origem::uuid END AS unidade
  FROM declarados d LEFT JOIN chaves k USING (empresa_id,id)
), vinculos AS (
  SELECT r.empresa_id,r.id,v.agenda,a.id IS NULL AS orfao,a.unidade_id,
         a.unidade_id<>r.unidade AS diverge
  FROM resolvidos r CROSS JOIN LATERAL unnest(r.agendas) v(agenda)
  LEFT JOIN public.agendamentos a ON a.empresa_id=r.empresa_id AND a.id=v.agenda
), por_recibo AS (
  SELECT empresa_id,id,bool_or(orfao) AS orfao,count(DISTINCT unidade_id)>1 AS misto,
         bool_or(diverge) AS diverge
  FROM vinculos GROUP BY empresa_id,id
), duplicadas AS (
  SELECT empresa_id,agenda FROM vinculos GROUP BY empresa_id,agenda HAVING count(*)>1
)
SELECT count(*) AS comandas, count(r.agendas) AS comandas_com_vinculo,
       count(*) FILTER (WHERE lista_invalida OR cardinality(agendas)>20) AS listas_invalidas,
       count(*) FILTER (WHERE uuid_invalido) AS uuid_agenda_invalido,
       count(*) FILTER (WHERE chave_inconsistente) AS v8_sem_correspondencia_unica,
       count(*) FILTER (WHERE p.orfao) AS agendas_orfas,
       count(*) FILTER (WHERE p.misto) AS grupos_multiunidade,
       count(*) FILTER (WHERE r.agendas IS NOT NULL AND r.origem IS NOT NULL AND
         (u.id IS NULL OR p.diverge)) AS origem_invalida,
       (SELECT count(*) FROM duplicadas) AS agendas_duplicadas
FROM resolvidos r LEFT JOIN por_recibo p USING (empresa_id,id)
LEFT JOIN public.unidades u ON u.empresa_id=r.empresa_id AND u.id=r.unidade;
```

## 3. Proposta SQL para revisão

Ordem do UP: vínculo, assinatura. Ordem do DOWN: assinatura, vínculo. Os testes identificam cada bloco por um comentário HTML. Os blocos de laboratório da seção seguinte nunca integram a migration.

### DRAFT ONLY · BUG-01 · UP

Uma comanda pode cobrir até 20 agendas. O vínculo persiste após estorno, inclusive integral. A PK do cabeçalho só cobre a primeira chave ordenada do grupo (`routes/index.js:1438–1446`). A PK abaixo arbitra cada agenda na transação das três RPCs, inclusive grupos parcialmente sobrepostos. A origem é a união dos campos de `snapshot.request.raw` gravados em `SupabaseRepository.js:548–617`. UUIDv8 sem declaração só é recuperável na carga histórica, com uma correspondência exata conforme `CheckoutReplay.js:32`. Ausência de ambos em UUID comum caracteriza venda avulsa. Nenhum vínculo inferido de nome, horário, cliente ou status.

Executar o bloco integralmente dentro da transação da 046. O ensaio do UP com ROLLBACK é exclusivo do laboratório. O lock barra gravações durante conferência e carga. Qualquer órfão, ambiguidade, dado inválido ou duplicidade cancela tudo e exige conciliação pelo Owner. O registro guarda a unidade da agenda. Um NULL legado continua NULL, sem conceder leitura direta ao navegador. A origem declarada precisa existir na empresa e coincidir com toda unidade conhecida.

<!-- vinculo-up -->
```sql
LOCK TABLE public.comandos, public.agendamentos IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.checkout_agendamentos_046 (
  empresa_id uuid NOT NULL,
  agendamento_id uuid NOT NULL,
  comando_id uuid NOT NULL,
  unidade_id uuid,
  PRIMARY KEY (empresa_id, agendamento_id),
  FOREIGN KEY (empresa_id, comando_id) REFERENCES public.comandos (empresa_id, id),
  FOREIGN KEY (empresa_id, agendamento_id) REFERENCES public.agendamentos (empresa_id, id),
  FOREIGN KEY (empresa_id, unidade_id, agendamento_id)
    REFERENCES public.agendamentos (empresa_id, unidade_id, id)
);
CREATE INDEX checkout_agendamentos_comando_046
  ON public.checkout_agendamentos_046 (empresa_id, comando_id);
ALTER TABLE public.checkout_agendamentos_046 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.checkout_agendamentos_046 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.checkout_agendamentos_046 TO service_role;
CREATE TRIGGER checkout_vinculo_imutavel_046
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.checkout_agendamentos_046
  FOR EACH STATEMENT EXECUTE FUNCTION public.flow_ledger_imutavel_038();

CREATE FUNCTION public.checkout_uuid_046(e uuid, a uuid) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT encode(set_byte(set_byte(b,6,(get_byte(b,6) & 15) | 128),
                           8,(get_byte(b,8) & 63) | 128),'hex')::uuid
  FROM (SELECT substring(sha256(convert_to('checkout-agendamento:v1:' || e::text ||
                ':' || a::text, 'UTF8')) FROM 1 FOR 16) AS b) dados
$$;

CREATE FUNCTION public.checkout_vincular_046(c public.comandos, historico boolean)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  bruto jsonb := c.snapshot #> '{request,raw}';
  lista jsonb := coalesce(nullif(bruto->'agendamentoIds', 'null'::jsonb), '[]'::jsonb);
  ids uuid[];
  agenda uuid;
  origem uuid;
  unidade uuid;
BEGIN
  IF jsonb_typeof(lista) <> 'array' THEN RAISE EXCEPTION 'AGENDAMENTO_LISTA_INVALIDA'; END IF;
  SELECT array_agg(DISTINCT id ORDER BY id) INTO ids
    FROM (SELECT btrim(v)::uuid id
          FROM jsonb_array_elements_text(jsonb_build_array(bruto->'agendamentoId') || lista) AS j(v)
          WHERE v IS NOT NULL AND v <> '') normalizados;
  IF substr(c.id::text,15,1) = '8' THEN
    IF ids IS NULL AND historico THEN
      SELECT array_agg(a.id) INTO ids FROM public.agendamentos a
        WHERE a.empresa_id = c.empresa_id AND public.checkout_uuid_046(a.empresa_id,a.id) = c.id;
      IF cardinality(ids) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'AGENDAMENTO_LEGADO_AMBIGUO'; END IF;
    END IF;
    IF public.checkout_uuid_046(c.empresa_id,ids[1]) IS DISTINCT FROM c.id THEN
      RAISE EXCEPTION 'AGENDAMENTO_CHAVE_INVALIDA';
    END IF;
  END IF;
  IF ids IS NULL THEN RETURN; END IF;
  IF cardinality(ids) > 20 THEN RAISE EXCEPTION 'AGENDAMENTO_LISTA_INVALIDA'; END IF;
  origem := (bruto->>'unidadeOrigemId')::uuid;
  IF origem IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.unidades WHERE empresa_id = c.empresa_id AND id = origem
  ) THEN RAISE EXCEPTION 'AGENDAMENTO_ESCOPO_INVALIDO'; END IF;

  FOREACH agenda IN ARRAY ids LOOP
    SELECT a.unidade_id INTO unidade FROM public.agendamentos a
      WHERE a.empresa_id = c.empresa_id AND a.id = agenda FOR SHARE;
    IF NOT FOUND OR (origem IS NOT NULL AND unidade IS NOT NULL AND unidade <> origem) THEN
      RAISE EXCEPTION 'AGENDAMENTO_ESCOPO_INVALIDO';
    END IF;
    origem := coalesce(origem, unidade);
    INSERT INTO public.checkout_agendamentos_046 (empresa_id,agendamento_id,comando_id,unidade_id)
      VALUES (c.empresa_id,agenda,c.id,unidade)
      ON CONFLICT (empresa_id,agendamento_id) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'AGENDAMENTO_COMANDA_JA_FECHADA'; END IF;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.checkout_uuid_046(uuid,uuid),
  public.checkout_vincular_046(public.comandos,boolean) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE recibo public.comandos;
BEGIN
  FOR recibo IN SELECT * FROM public.comandos ORDER BY empresa_id, id LOOP
    PERFORM public.checkout_vincular_046(recibo,true);
  END LOOP;
END $$;

CREATE FUNCTION public.checkout_inserido_046() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM public.checkout_vincular_046(NEW,false);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.checkout_inserido_046() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER checkout_vincular_046 AFTER INSERT ON public.comandos
  FOR EACH ROW EXECUTE FUNCTION public.checkout_inserido_046();
CREATE TRIGGER checkout_origem_imutavel_046 BEFORE UPDATE ON public.comandos
  FOR EACH ROW WHEN (OLD.snapshot IS DISTINCT FROM NEW.snapshot)
  EXECUTE FUNCTION public.flow_ledger_imutavel_038();
```

O replay sem INSERT da 003 não executa o gatilho. O perdedor de uma disputa por agenda recebe `P0001 AGENDAMENTO_COMANDA_JA_FECHADA` (mapear para 409 no PR-4b), separado do `unique_violation` tratado pela 003. Cabe ao backend distinguir repetição efetiva da intenção de uma colisão da PK estável. A carga nunca altera recibos nem status da agenda. A ordenação global dos UUIDs evita pedidos de vínculo em sentidos opostos.

### BUG-14 e BUG-25 · Assinatura (DRAFT ONLY)

A data financeira da comanda continua sendo a do servidor no fuso de São Paulo. A data do uso segue o dia comum das agendas vinculadas à comanda ou a data da comanda avulsa. Em grupos, todos os atendimentos têm o mesmo cliente e dia (`routes/index.js:1268–1277`). Não alterar usos históricos.

A RPC da 022 identifica o replay antes da recontagem. Para uma venda nova, depois de adquirir os vínculos de agenda e antes de emitir os usos, travar todas as assinaturas em ordem de UUID. Em READ COMMITTED cada consulta de histórico vê o vencedor já confirmado e os itens anteriores da mesma venda. Descontar estornos. A cota consumida é por serviço e ciclo. O teto de exceções é por assinatura e ciclo, mesmo sem consumo. O intervalo entre usos do mesmo serviço atravessa ciclos. As regras seguem `AssinaturaCicloEngine.historicoDoCiclo` e `AssinaturaRegrasEngine.avaliarUso`. A API continua responsável pelo pagamento das mensalidades, preço, aprovação e restrições de cobertura. No PR-4b usar um único instante por checkout, espelhar a recontagem em memória e traduzir `P0001 / ASSINATURA_REGRA_ALTERADA` em HTTP 409 nas duas vias de `SupabaseRepository`. Preservar o tratamento de P0002.

<!-- assinatura-up -->
```sql
create or replace function public.checkout_close_assinatura(
  p_empresa_id uuid, p_payload jsonb, p_preview jsonb, p_usos jsonb,
  p_actor_id uuid default null, p_integration_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_res jsonb;
  v_comando_id uuid;
  v_uso jsonb;
  v_item_id uuid;
  v_data date;
  v_cliente uuid;
  v_dia_agenda date;
  v_grupo_valido boolean;
  v_ass uuid;
  v_serv uuid;
  v_ciclo date;
  v_regra record;
  v_passos int;
  v_meses int;
  v_qtd bigint;
  v_fora bigint;
  v_ultimo date;
begin
  if jsonb_typeof(coalesce(p_usos, '[]'::jsonb)) <> 'array' then
    raise exception 'checkout_close_assinatura: p_usos deve ser uma lista' using errcode = '22023';
  end if;
  v_res := public.checkout_close_autoria(p_empresa_id, p_payload, p_preview, p_actor_id, p_integration_id);
  if coalesce((v_res->>'idempotent')::boolean, false) then
    return v_res;
  end if;
  v_comando_id := (v_res->>'comandoId')::uuid;
  -- A recontagem após a espera precisa de uma nova visão dos usos confirmados.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'ASSINATURA_REQUER_READ_COMMITTED' using errcode = '0A000';
  end if;
  select c.cliente_id, c.data into strict v_cliente, v_data
    from public.comandos c where c.id = v_comando_id and c.empresa_id = p_empresa_id;
  -- Inclui o formato com apenas a lista. O vínculo já reteve as agendas FOR SHARE.
  select min(ag.data), count(distinct ag.data) = 1
      and bool_and(ag.cliente_id is not distinct from v_cliente and ag.data is not null)
    into v_dia_agenda, v_grupo_valido
    from public.checkout_agendamentos_046 x
    join public.agendamentos ag on ag.empresa_id=x.empresa_id and ag.id=x.agendamento_id
    where x.empresa_id=p_empresa_id and x.comando_id=v_comando_id;
  if v_dia_agenda is not null then
    if not v_grupo_valido then
      raise exception 'ASSINATURA_REGRA_ALTERADA' using errcode = 'P0001';
    end if;
    v_data := v_dia_agenda;
  end if;

  -- A assinatura, inclusive em agenda de outra unidade da empresa, consome uma só cota.
  perform a.id from public.assinaturas a
    where a.empresa_id = p_empresa_id and a.cliente_id = v_cliente
      and a.id in (select (x->>'assinaturaId')::uuid from jsonb_array_elements(p_usos) x)
    order by a.id for no key update;
  for v_uso in select * from jsonb_array_elements(p_usos) loop
    v_ass := (v_uso->>'assinaturaId')::uuid;
    v_serv := (v_uso->>'servicoId')::uuid;
    select a.inicio, p.periodicidade, p.fora_regra_acao, p.fora_regra_teto_ciclo,
           i.limite_por_ciclo, i.intervalo_min_dias
      into v_regra
      from public.assinaturas a
      join public.assinatura_planos p on p.id = a.plano_id and p.empresa_id = a.empresa_id
      join public.assinatura_plano_itens i on i.plano_id = p.id and i.empresa_id = a.empresa_id
      where a.id = v_ass and a.empresa_id = p_empresa_id and a.cliente_id = v_cliente
        and i.servico_id = v_serv and a.inicio <= v_data
        and (a.status = 'ativa' or (a.status = 'cancelada' and
          (v_data < a.cancelada_em or (a.cancelar_no_fim_do_ciclo and v_data = a.cancelada_em))))
      for share of p, i;
    if not found then
      raise exception 'ASSINATURA_REGRA_ALTERADA' using errcode = 'P0001';
    end if;

    -- Cada ciclo parte da contratação, inclusive se fevereiro encurtou o ciclo anterior.
    v_passos := case v_regra.periodicidade when 'anual' then 12 when 'semestral' then 6
                   when 'trimestral' then 3 else 1 end;
    v_meses := (extract(year from v_data) - extract(year from v_regra.inicio))::int * 12
             + (extract(month from v_data) - extract(month from v_regra.inicio))::int;
    v_meses := (v_meses / v_passos) * v_passos;
    v_ciclo := (v_regra.inicio + make_interval(months => v_meses))::date;
    if v_ciclo > v_data then
      v_ciclo := (v_regra.inicio + make_interval(months => v_meses - v_passos))::date;
    end if;
    select count(*) filter (where u.servico_id = v_serv and u.ciclo_inicio = v_ciclo and u.consome_uso),
           count(*) filter (where u.ciclo_inicio = v_ciclo and u.tipo = 'fora_da_regra'),
           max(u.data) filter (where u.servico_id = v_serv)
      into v_qtd, v_fora, v_ultimo
      from public.assinatura_usos u
      where u.empresa_id = p_empresa_id and u.assinatura_id = v_ass
        and not exists (select 1 from public.assinatura_usos_estornos e
                        where e.empresa_id = p_empresa_id and e.uso_id = u.id);

    if (v_uso->>'cicloInicio')::date is distinct from v_ciclo
       or v_qtd >= v_regra.limite_por_ciclo
       or (v_uso->>'tipo' = 'coberto' and
         (v_data - v_ultimo < v_regra.intervalo_min_dias or (v_uso->>'consomeUso')::boolean is not true))
       or (v_uso->>'tipo' = 'fora_da_regra' and
         (v_fora >= v_regra.fora_regra_teto_ciclo or v_regra.fora_regra_acao = 'bloquear'
          or v_regra.fora_regra_acao is distinct from (v_uso->>'acao')
          or (v_uso->>'consomeUso')::boolean is distinct from
             (v_regra.fora_regra_acao <> 'cobrar_percentual_sem_consumir'))) then
      raise exception 'ASSINATURA_REGRA_ALTERADA' using errcode = 'P0001';
    end if;
    select i.id into v_item_id
    from public.comando_itens i
    where i.comando_id = v_comando_id and i.empresa_id = p_empresa_id and i.tipo = 'servico'
      and i.servico_id = (v_uso->>'servicoId')::uuid and i.profissional_id = (v_uso->>'profissionalId')::uuid
      and i.preco_unitario_centavos = (v_uso->>'precoUnitarioCentavos')::int
      and not exists (select 1 from public.assinatura_usos u where u.comando_item_id = i.id)
    order by i.id
    limit 1;
    if v_item_id is null then
      raise exception 'checkout_close_assinatura: item da comanda não encontrado para o uso do plano' using errcode = 'P0002';
    end if;
    insert into public.assinatura_usos (empresa_id, assinatura_id, ciclo_inicio, comando_id, comando_item_id, servico_id, profissional_id, data,
      tipo, consome_uso, valor_tabela_centavos, valor_cobrado_centavos, acao, motivos, aprovado_por, created_by)
    values (p_empresa_id, v_ass, v_ciclo, v_comando_id, v_item_id,
      (v_uso->>'servicoId')::uuid, (v_uso->>'profissionalId')::uuid, v_data,
      v_uso->>'tipo', (v_uso->>'consomeUso')::boolean, (v_uso->>'valorTabelaCentavos')::int, (v_uso->>'valorCobradoCentavos')::int,
      nullif(v_uso->>'acao', ''), coalesce(v_uso->'motivos', '[]'::jsonb), nullif(v_uso->>'aprovadoPor', '')::uuid, p_actor_id);
  end loop;
  return v_res;
end $$;
```

#### Reversão do corpo de assinatura

Restaurar a função da 022 via CREATE OR REPLACE na transação de reversão. A assinatura e os privilégios permanecem iguais.

<!-- assinatura-down -->
```sql
create or replace function public.checkout_close_assinatura(
  p_empresa_id uuid, p_payload jsonb, p_preview jsonb, p_usos jsonb,
  p_actor_id uuid default null, p_integration_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_res jsonb;
  v_comando_id uuid;
  v_uso jsonb;
  v_item_id uuid;
  v_data date;
begin
  if jsonb_typeof(coalesce(p_usos, '[]'::jsonb)) <> 'array' then
    raise exception 'checkout_close_assinatura: p_usos deve ser uma lista' using errcode = '22023';
  end if;
  v_res := public.checkout_close_autoria(p_empresa_id, p_payload, p_preview, p_actor_id, p_integration_id);
  if coalesce((v_res->>'idempotent')::boolean, false) then
    return v_res;
  end if;
  v_comando_id := (v_res->>'comandoId')::uuid;
  select data into v_data from public.comandos where id = v_comando_id and empresa_id = p_empresa_id;
  for v_uso in select * from jsonb_array_elements(coalesce(p_usos, '[]'::jsonb)) loop
    select i.id into v_item_id
    from public.comando_itens i
    where i.comando_id = v_comando_id and i.empresa_id = p_empresa_id and i.tipo = 'servico'
      and i.servico_id = (v_uso->>'servicoId')::uuid and i.profissional_id = (v_uso->>'profissionalId')::uuid
      and i.preco_unitario_centavos = (v_uso->>'precoUnitarioCentavos')::int
      and not exists (select 1 from public.assinatura_usos u where u.comando_item_id = i.id)
    order by i.id
    limit 1;
    if v_item_id is null then
      raise exception 'checkout_close_assinatura: item da comanda não encontrado para o uso do plano' using errcode = 'P0002';
    end if;
    insert into public.assinatura_usos (empresa_id, assinatura_id, ciclo_inicio, comando_id, comando_item_id, servico_id, profissional_id, data,
      tipo, consome_uso, valor_tabela_centavos, valor_cobrado_centavos, acao, motivos, aprovado_por, created_by)
    values (p_empresa_id, (v_uso->>'assinaturaId')::uuid, (v_uso->>'cicloInicio')::date, v_comando_id, v_item_id,
      (v_uso->>'servicoId')::uuid, (v_uso->>'profissionalId')::uuid, v_data,
      v_uso->>'tipo', (v_uso->>'consomeUso')::boolean, (v_uso->>'valorTabelaCentavos')::int, (v_uso->>'valorCobradoCentavos')::int,
      nullif(v_uso->>'acao', ''), coalesce(v_uso->'motivos', '[]'::jsonb), nullif(v_uso->>'aprovadoPor', '')::uuid, p_actor_id);
  end loop;
  return v_res;
end $$;
```

### DRAFT ONLY · BUG-01 · DOWN

Somente após retornar os leitores à versão anterior e suspender fechamentos. A relação é derivada dos recibos preservados, sem mutação de dados financeiros. Sua remoção suspende a garantia de unicidade por etapa. Reaplicar exige repetir o inventário e o ensaio de carga.

<!-- vinculo-down -->
```sql
LOCK TABLE public.comandos IN SHARE ROW EXCLUSIVE MODE;
DROP TRIGGER checkout_origem_imutavel_046 ON public.comandos;
DROP TRIGGER checkout_vincular_046 ON public.comandos;
DROP FUNCTION public.checkout_inserido_046();
DROP FUNCTION public.checkout_vincular_046(public.comandos,boolean);
DROP FUNCTION public.checkout_uuid_046(uuid,uuid);
DROP TABLE public.checkout_agendamentos_046;
```

## 4. Laboratório local

### Fixture sintética para PostgreSQL 17 descartável

Somente na base isolada, com o schema até 045. Esta seção também pode preparar os dados anteriores ao UP. As funções de `prova046` pertencem ao laboratório e morrem com a base. A prova usa as RPCs de 003, 007, 009 e 022. Comandas a partir de 200 simulam a chave estável da API. As demais simulam IDs legados ou chamadas diretas à RPC. O helper só atende ao plano mensal da fixture. Os IDs são locais ao cenário. O relógio do banco só determina a data do par venda/estorno, pois a RPC 009 exige a data corrente. O teste de virada de mês usa datas fixas.

<!-- fixture -->
```sql
set time zone 'America/Sao_Paulo';
create schema prova046;
create function prova046.id(n int) returns uuid language sql immutable strict as $$
  select ('04600000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;

do $seed$
declare
  e uuid := prova046.id(1); u uuid := prova046.id(2); ator uuid := prova046.id(3);
  c uuid := prova046.id(4); s uuid := prova046.id(5); p uuid := prova046.id(6);
  plano uuid := prova046.id(7); a uuid := prova046.id(8);
begin
  insert into empresas(id,nome) values(e,'Empresa 046');
  insert into unidades(id,empresa_id,nome) values(u,e,'Unidade 046'),(prova046.id(9),e,'Filial 046');
  insert into app_users(id,nome) values(ator,'Operador 046');
  insert into empresa_memberships(empresa_id,user_id,role) values(e,ator,'admin');
  insert into clientes(id,empresa_id,nome) values(c,e,'Cliente 046');
  insert into servicos(id,empresa_id,nome) values(s,e,'Serviço 046');
  insert into profissionais(id,empresa_id,nome) values(p,e,'Profissional 046');
  insert into assinatura_planos(id,empresa_id,nome,preco_centavos,comissao_regra)
    values(plano,e,'Mensal 046',9500,'tabela');
  insert into assinatura_plano_itens(empresa_id,plano_id,servico_id,limite_por_ciclo)
    values(e,plano,s,1);
  insert into assinaturas(id,empresa_id,cliente_id,plano_id,inicio)
    values(a,e,c,plano,date '2026-11-01');
  insert into assinatura_cobrancas(empresa_id,assinatura_id,ciclo_inicio,vencimento,valor_centavos,estado,pago_em)
    select e,a,d,d,9500,'paga',d from (values (date '2026-11-01'),(date '2026-12-01')) t(d);
  insert into agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario,duracao_min,valor_centavos)
    select prova046.id(n),e,case when n in (19,20) then prova046.id(9) else u end,c,p,s,
           case when n < 15 then date '2026-11-30' else date '2026-12-20' end,
           make_time(n-3,0,0),30,1000 from generate_series(11,21) n;
end $seed$;

create function prova046.fechar(comanda int, agenda int, com_plano boolean default false,
  dia date default date '2026-12-20', chave text default null, grupo int[] default null, legado uuid default null, excecao boolean default false, dados_raw jsonb default null)
returns jsonb language plpgsql as $fn$
declare
  e uuid := prova046.id(1); c uuid := prova046.id(4);
  s uuid := prova046.id(5); p uuid := prova046.id(6);
  preco int := case when com_plano then 0 else 1000 end;
  atendimento date; req jsonb; prev jsonb; usos jsonb;
begin
  if agenda is null then atendimento := dia;
  else select data into strict atendimento from agendamentos where id=prova046.id(agenda) and empresa_id=e;
  end if;
  req := jsonb_build_object('id',coalesce(legado,prova046.id(comanda)),'data',dia,'hora','10:00','clienteId',c,
    'idempotencyKey',coalesce(chave,'fixture-046-'||comanda),
    'raw',jsonb_build_object('clienteId',c,'agendamentoId',prova046.id(agenda),'unidadeOrigemId',prova046.id(case when agenda in (19,20) then 9 else 2 end))
      || case when grupo is null then '{}'::jsonb
              else jsonb_build_object('agendamentoIds',array(select prova046.id(i) from unnest(grupo) i)) end);
  if dados_raw is not null then req := jsonb_set(req,'{raw}',dados_raw); end if;
  if comanda >= 200 then
    req := jsonb_set(req,'{id}',to_jsonb(public.checkout_uuid_046(e,
      prova046.id(least(agenda,(select min(n) from unnest(grupo) n))))));
  end if;
  prev := jsonb_build_object(
    'totals',jsonb_build_object('subtotalServicosCentavos',preco,'servicosLiquidosCentavos',preco,
      'itensLiquidosCentavos',preco,'totalRecebidoCentavos',preco,'receitaEmpresaCentavos',preco),
    'payments',case when preco=0 then '[]'::jsonb else jsonb_build_array(jsonb_build_object('formaCode','pix','valorCentavos',preco)) end,
    'gorjetas','[]'::jsonb,
    'itens',jsonb_build_array(jsonb_build_object('tipo','servico','servicoId',s,'profissionalId',p,
      'quantidade',1,'precoUnitarioCentavos',preco,'valorBrutoCentavos',preco,
      'valorLiquidoCentavos',preco,'receitaEmpresaCentavos',preco)));
  if not com_plano then return public.checkout_close_autoria(e,req,prev,prova046.id(3),null); end if;
  usos := jsonb_build_array(jsonb_build_object('assinaturaId',prova046.id(8),'servicoId',s,
    'profissionalId',p,'precoUnitarioCentavos',preco,'cicloInicio',date_trunc('month',atendimento::timestamp)::date,
    'tipo','coberto','consomeUso',true,'valorTabelaCentavos',1000,'valorCobradoCentavos',preco));
  if excecao then
    usos := jsonb_build_array((usos->0) || jsonb_build_object('tipo','fora_da_regra','acao','cobertura_total'));
  end if;
  return public.checkout_close_assinatura(e,req,prev,usos,prova046.id(3),null);
end $fn$;
```

### Prova após o UP

Uma agenda de novembro paga em dezembro deve consumir o ciclo de novembro. A agenda 13 permanece disponível após a recusa do segundo uso. As agendas 15 a 20 e o ciclo de dezembro ficam livres para a prova concorrente.

<!-- prova -->
```sql
do $teste$
declare
  e uuid := prova046.id(1); r jsonb; repeticao jsonb;
begin
  r := prova046.fechar(100,11,false,current_date);
  repeticao := prova046.fechar(100,11,false,current_date);
  if r->>'idempotent' is distinct from 'false' or repeticao->>'idempotent' is distinct from 'true'
     or repeticao->>'comandoId' is distinct from prova046.id(100)::text
     or (select count(*) from caixa_movimentos where comando_id=prova046.id(100)) <> 1
  then raise exception '046 replay comum'; end if;
  perform public.comanda_estornar(e,prova046.id(100),jsonb_build_object('tipo','total',
    'motivoCodigo','erro_lancamento','motivo','Estorno integral de teste','data',current_date,
    'idempotencyKey','estorno-046-100'),prova046.id(3));
  begin
    perform prova046.fechar(101,11);
    raise exception '046 reutilizou agenda estornada';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'AGENDAMENTO_COMANDA_JA_FECHADA' then raise; end if;
  end;
  if (select count(*) from caixa_movimentos where comando_id=prova046.id(100)) <> 2
     or (select sum(valor_centavos) from caixa_movimentos where comando_id=prova046.id(100)) <> 0
     or not exists (select 1 from public.checkout_agendamentos_046
        where empresa_id=e and agendamento_id=prova046.id(11) and comando_id=prova046.id(100))
  then raise exception '046 estorno ou vínculo permanente'; end if;

  r := prova046.fechar(102,12,true);
  repeticao := prova046.fechar(102,12,true);
  if r->>'idempotent' is distinct from 'false' or repeticao->>'idempotent' is distinct from 'true'
     or repeticao->>'comandoId' is distinct from prova046.id(102)::text
     or (select count(*) from assinatura_usos where comando_id=prova046.id(102)) <> 1
     or not exists (select 1 from assinatura_usos u join comandos c on c.id=u.comando_id
       where c.id=prova046.id(102) and c.data=date '2026-12-20' and u.data=date '2026-11-30'
         and u.ciclo_inicio=date '2026-11-01' and u.consome_uso)
  then raise exception '046 replay com plano ou data do uso'; end if;
  begin
    perform prova046.fechar(103,13,true);
    raise exception '046 excedeu limite de um uso';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'ASSINATURA_REGRA_ALTERADA' then raise; end if;
  end;
  if exists (select 1 from comandos where id in (prova046.id(101),prova046.id(103)))
     or exists (select 1 from public.checkout_agendamentos_046 where agendamento_id=prova046.id(13))
  then raise exception '046 gravação parcial'; end if;
end $teste$;
```

## 5. Ensaio reproduzível e concorrência

**Somente numa máquina de desenvolvimento sem credenciais de produção.** Na raiz com Node 22, dependências do backend instaladas e `initdb`, `pg_ctl` e `postgres` 17 no PATH, execute como usuário sem privilégios. O ensaio cria um cluster novo em diretório privado sem TCP, usa conexões por socket Unix e remove apenas o cluster que criou. Não usa URL de banco da aplicação. O bloco JavaScript é o executor das provas deste documento, não é código de deployment.

```bash
set -eo pipefail
bash supabase/tests/check_migrations.sh
doc=docs/planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md
sed -n '/^\x60\x60\x60js$/,/^\x60\x60\x60$/p' "$doc" | sed '1d;$d' | node - "$doc"
```

Controle negativo na 045 com duas chaves, duas ofertas já calculadas para a última cota e dia da agenda diferente da venda. Verificar também que o UP interrompe uma carga duplicada. O gate 022 original usa um recibo sem cliente e um plano sem item. Rodar o original em 045. Na 046 ajustar somente a entrada em memória, preservando todas as asserções. Em PR-4b incorporar a correção da fixture ao gate antes de promover. As agendas 19 e 20 pertencem à filial. O ensaio de desistência parte de 0/1 e o de commit de 1/2. A disputa espera `pg_blocking_pids` confirmar a contenção entre sessões distintas. Timeout ou erro inesperado reprova a execução.

```js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { Client } = require('./backend/node_modules/pg');
const { comandoIdDoAgendamento } = require('./backend/src/services/CheckoutReplay');
const read = p => fs.readFileSync(p, 'utf8');
const md = read(process.argv[2]);
const blocks = Object.fromEntries([...md.matchAll(/<!-- ([a-z-]+) -->\n```sql\n([\s\S]*?)\n```/g)]
  .map(m => [m[1], m[2]]));
assert.deepEqual(Object.keys(blocks), ['inventario','vinculo-up','assinatura-up','assinatura-down','vinculo-down','fixture','prova']);
const up = blocks['vinculo-up'] + '\n' + blocks['assinatura-up'];
const down = blocks['assinatura-down'] + '\n' + blocks['vinculo-down'];
const duplicada = 'AGENDAMENTO_COMANDA_JA_FECHADA';
const esgotada = 'ASSINATURA_REGRA_ALTERADA';
const id = n => '04600000-0000-4000-8000-' + String(n).padStart(12,'0');
const bin = (cmd,args) => execFileSync(cmd,args,{encoding:'utf8',stdio:['ignore','pipe','inherit']});
assert.match(bin('postgres',['-V']),/PostgreSQL\) 17\./);
const dir = fs.mkdtempSync('/tmp/pr4a-');
const db = dir + '/db';
const conectar = () => new Client({host:dir, port:55466, user:'postgres', database:'postgres',
  ssl:false, options:'-c search_path=public -c timezone=America/Sao_Paulo -c statement_timeout=15000'});
const a = conectar(), b = conectar();
const q = (sql, args) => a.query(sql, args);
const valor = async (sql, args) => (await q(sql, args)).rows[0].v;
const aplicar = sql => q('BEGIN; SET LOCAL lock_timeout=\'3s\';\n'+sql+'\nCOMMIT;');
const corpo = () => valor("select pg_get_functiondef('public.checkout_close_assinatura(uuid,jsonb,jsonb,jsonb,uuid,uuid)'::regprocedure) v");
const gate = read('supabase/tests/gate_022.sql').replace(/^\\(?:set|echo).*$/gm,'');
const ajustado = gate
  .replace("'id', p_comanda,", "'clienteId','d2200000-0000-4000-8000-0000000000a1','id', p_comanda,")
  .replace('create function pg_temp.fechar', `
    insert into assinatura_plano_itens(empresa_id,plano_id,servico_id) values
    ('e2200000-0000-4000-8000-00000000000a','f2200000-0000-4000-8000-0000000000a1','b2200000-0000-4000-8000-0000000000a1');
    create function pg_temp.fechar`);
async function disputa(nome, primeira, segunda, erro) {
  await q('begin');
  const r = await valor('select prova046.fechar('+primeira+') v');
  assert.equal(r.idempotent,false);
  const segundaResposta = b.query('select prova046.fechar('+segunda+') v')
    .then(res=>({ok:res.rows[0].v}),e=>({erro:e.message,code:e.code}));
  const fim = Date.now()+5000;
  try {
    while (!await valor('select pg_backend_pid()=any(pg_blocking_pids($1)) v',[b.processID])) {
      assert.ok(Date.now()<fim,'não observou espera: '+nome);
      await new Promise(done=>setTimeout(done,15));
    }
    await q(erro ? 'commit' : 'rollback');
  } catch (e) { await q('rollback'); await segundaResposta; throw e; }
  const resultado = await segundaResposta;
  if (erro) assert.deepEqual(resultado,{erro,code:'P0001'});
  else assert.equal(resultado.ok?.idempotent,false);
  console.log('PASS espera real e resultado:',nome);
}

async function ensaio() {
  await a.connect();
  const versao = await valor("select current_setting('server_version') v");
  assert.match(versao,/^17\./);
  assert.equal(await valor("select current_setting('data_directory') v"),db);
  const mig = fs.readdirSync('supabase/migrations').filter(s=>/^\d{3}_.*\.sql$/.test(s)).sort();
  assert.deepEqual(mig.map(s=>Number(s.slice(0,3))),Array.from({length:45},(_,i)=>i+1).filter(i=>i!==36));
  await q(read('supabase/tests/supabase_shim.sql'));
  for (const file of mig) await q(read('supabase/migrations/'+file));
  const original = await corpo();
  await q(gate);
  await aplicar(up);
  await assert.rejects(q(gate),{code:'P0001',message:esgotada});
  await q('rollback');
  await q(ajustado);
  await aplicar(down);
  assert.equal(await corpo(),original);
  console.log('PASS PG',versao,'44 migrations, gate 022 original em 045 e fixture adaptada em 046');
  await q(blocks.fixture);
  await q('begin');
  await q('select prova046.fechar(110,11), prova046.fechar(111,11)');
  await q('select prova046.fechar(112,12,true), prova046.fechar(113,13,true)');
  assert.equal(await valor("select count(*)::int v from comandos"),4);
  assert.equal(await valor("select count(*)::int v from assinatura_usos where data='2026-12-20' and ciclo_inicio='2026-11-01'"),2);
  const inventario = async esperado => {
    const { rows } = await q(blocks.inventario);
    assert.deepEqual(rows, [{ listas_invalidas:'0', uuid_agenda_invalido:'0',
      v8_sem_correspondencia_unica:'0', agendas_orfas:'0', grupos_multiunidade:'0',
      origem_invalida:'0', agendas_duplicadas:'0', ...esperado }]);
  };
  await inventario({comandas:'4',comandas_com_vinculo:'4',agendas_duplicadas:'1'});
  await assert.rejects(q(up),{code:'P0001',message:duplicada});
  await q('rollback');
  assert.equal(await valor("select to_regclass('public.checkout_agendamentos_046') v"),null);
  console.log('PASS controles 045, carga recusada e reversão total');
  await q('begin');
  const exemplos = [
    {agendamentoId:'invalido'}, {agendamentoIds:'invalido'},
    {agendamentoId:id(999)}, {agendamentoIds:[id(11),id(19)],unidadeOrigemId:id(2)},
    {agendamentoId:id(12),unidadeOrigemId:id(9)},
    {agendamentoId:id(13),unidadeOrigemId:'invalida'},
    {agendamentoId:id(14),agendamentoIds:[id(14),id(14)]},
    {agendamentoIds:Array.from({length:21},(_,n)=>id(n+300))}
  ];
  for (const [i,raw] of exemplos.entries()) {
    await q('select prova046.fechar($1,null,dados_raw=>$2::jsonb)',[120+i,raw]);
  }
  await q('select prova046.fechar(140,null,legado=>$1)',[comandoIdDoAgendamento(id(1),id(990))]);
  await inventario({comandas:'9',comandas_com_vinculo:'6', listas_invalidas:'2',
    uuid_agenda_invalido:'1', agendas_orfas:'2', grupos_multiunidade:'1',
    origem_invalida:'3', v8_sem_correspondencia_unica:'1'});
  await q('rollback');
  await q('select prova046.fechar(150,14), prova046.fechar(151,null)');
  const historico = comandoIdDoAgendamento(id(1),id(21));
  await q("select prova046.fechar(152,null,false,'2026-12-20',null,null,$1)",[historico]);
  await q('begin read only');
  await inventario({comandas:'3',comandas_com_vinculo:'2'});
  await q('rollback');
  console.log('PASS inventário READ ONLY na 045 e controles sintéticos');
  await aplicar(up);
  assert.equal(await valor('select count(*)::int v from checkout_agendamentos_046'),2);
  assert.equal(await valor('select comando_id v from checkout_agendamentos_046 where agendamento_id=prova046.id(21)'),historico);
  await assert.rejects(q("select prova046.fechar(153,15,false,'2026-12-20',null,array[15,19])"),
    {code:'P0001',message:'AGENDAMENTO_ESCOPO_INVALIDO'});
  assert.equal(await valor('select count(*)::int v from checkout_agendamentos_046 where agendamento_id=prova046.id(15)'),0);
  assert.equal(await valor('select comando_id v from checkout_agendamentos_046 where agendamento_id=prova046.id(14)'),id(150));
  assert.equal(await valor("select relrowsecurity v from pg_class where oid='public.checkout_agendamentos_046'::regclass"),true);
  await assert.rejects(q('delete from checkout_agendamentos_046'),{code:'55000'});
  await q(blocks.prova);
  console.log('PASS carga, avulsa, RLS habilitada, imutabilidade, replay, estorno, data e limite');
  // Avulsa em 01/12. O último uso ocorreu em 30/11. A distância é de um dia civil.
  await q('begin');
  await q('update assinatura_plano_itens set intervalo_min_dias=2 where plano_id=prova046.id(7)');
  await q('savepoint intervalo');
  await assert.rejects(q("select prova046.fechar(161,null,true,'2026-12-01')"),{code:'P0001',message:esgotada});
  await q('rollback to intervalo');
  await q("select prova046.fechar(162,null,true,'2026-12-02')");
  assert.equal(await valor("select data::text v from assinatura_usos where comando_id=prova046.id(162)"),'2026-12-02');
  await q('rollback');
  // A cota geral tem espaço para dois usos, mas só uma exceção é permitida.
  await q('begin');
  await q("update assinatura_planos set fora_regra_acao='cobertura_total', fora_regra_teto_ciclo=1 where id=prova046.id(7)");
  await q('update assinatura_plano_itens set dias_semana=array[1]::smallint[], limite_por_ciclo=2 where plano_id=prova046.id(7)');
  await q('select prova046.fechar(163,18,true,excecao=>true)');
  await assert.rejects(q('select prova046.fechar(164,19,true,excecao=>true)'),{code:'P0001',message:esgotada});
  await q('rollback');
  console.log('PASS virada de ciclo, intervalo entre ciclos e teto de exceções');
  await b.connect();
  assert.notEqual(a.processID,b.processID);
  await disputa('grupos 15+17 e 16+17',
    "200,15,false,'2026-12-20',null,array[17,15]",
    "201,16,false,'2026-12-20',null,array[16,17]",duplicada);
  const vencedor = comandoIdDoAgendamento(id(1),id(15));
  const perdedor = comandoIdDoAgendamento(id(1),id(16));
  assert.equal(await valor('select count(*)::int v from checkout_agendamentos_046 where comando_id=$1',[vencedor]),2);
  assert.equal(await valor('select count(*)::int v from caixa_movimentos where comando_id=$1',[vencedor]),1);
  assert.equal(await valor('select count(*)::int v from checkout_agendamentos_046 where agendamento_id=prova046.id(16)'),0);
  for (const [t,k] of [['comandos','id'],['comando_itens','comando_id'],['caixa_movimentos','comando_id']]) {
    assert.equal(await valor('select count(*)::int v from '+t+' where '+k+'=$1',[perdedor]),0);
  }
  await disputa('último uso com desistência','202,18,true','203,19,true',null);
  assert.equal(await valor("select count(*)::int v from assinatura_usos where ciclo_inicio='2026-12-01'"),1);
  assert.equal(await valor("select count(*)::int v from checkout_agendamentos_046 where agendamento_id=prova046.id(18)"),0);
  // A cota é da empresa. A 19 pertence à filial e a 18 à matriz.
  await q('update assinatura_plano_itens set limite_por_ciclo=2 where plano_id=prova046.id(7)');
  await disputa('último uso com commit','204,18,true','205,20,true',esgotada);
  assert.equal(await valor("select count(*)::int v from assinatura_usos where ciclo_inicio='2026-12-01'"),2);
  assert.equal(await valor("select count(*)::int v from comandos where idempotency_key='fixture-046-205'"),0);
  assert.equal(await valor("select count(*)::int v from checkout_agendamentos_046 where agendamento_id=prova046.id(20)"),0);
  const vinculos = () => valor('select jsonb_agg(to_jsonb(v) order by agendamento_id) v from checkout_agendamentos_046 v');
  const antes = await vinculos();
  await aplicar(down);
  assert.equal(await corpo(),original);
  assert.equal(await valor("select to_regclass('public.checkout_agendamentos_046') v"),null);
  await aplicar(up);
  assert.deepEqual(await vinculos(),antes);
  await aplicar(down);
  assert.equal(await corpo(),original);
  console.log('PASS DOWN, reconstrução idêntica, DOWN e corpo original');
}
(async()=>{
  let iniciado=false;
  try {
    bin('initdb',['-D',db,'-U','postgres','--auth-local=trust','--auth-host=reject','--encoding=UTF8','--locale=C','--no-sync']);
    bin('pg_ctl',['-D',db,'-l',dir+'/pg.log','-o',"-k "+dir+" -p 55466 -c listen_addresses='' -c unix_socket_permissions=0700",'start']);
    iniciado=true;
    await ensaio();
  } finally {
    await Promise.allSettled([a.end(),b.end()]);
    if (iniciado || fs.existsSync(db+'/postmaster.pid')) bin('pg_ctl',['-D',db,'-m','fast','stop']);
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
```

## 6. Registro de validação e decisão pendente

Ensaio de 20/12/2026 sobre a base indicada, Node 22.23.5 e PostgreSQL 17.11 local. O cluster foi criado com os binários de `@embedded-postgres/linux-x64@17.11.0-beta.19` e encerrado após a execução. Código de saída 0.

| Observação | Evidência |
|---|---|
| Inventário na 045 | SELECT em transação READ ONLY com três comandas sintéticas, duas vinculadas. Controles separados para duplicata, órfão, UUID e lista inválidos, grupo acima de 20, chave v8 sem correspondência, origem divergente e grupo multiunidade. Inventário remoto pendente. |
| Base publicada com dados fictícios | 44 migrations carregadas. A 045 aceitou dois recibos da mesma agenda com IDs diferentes e dois usos de uma única cota. A competência de ambos os usos seguiu a venda. O UP rejeitou a duplicidade e reverteu integralmente. |
| Vínculos | Carga de ID comum e histórico UUIDv8, avulsa sem vínculo, rejeição de grupo entre unidades, estorno integral sem reutilização, caixa compensado e replays sem duplicação. |
| Assinatura | Uso na data da agenda, virada de ciclo em venda avulsa, intervalo entre ciclos e teto de exceções aprovados. |
| Sessões reais | Três esperas observadas. Em grupos sobrepostos, um fechamento e nenhum resíduo do perdedor. Na disputa entre unidades a cota foi liberada no rollback e consumida no commit. |
| Reversão | Corpo da RPC original restaurado. Relação reconstruída com os mesmos dados após novo UP. |
| Dependência do PR-4b | O gate 022 original passou na 045 e retornou `ASSINATURA_REGRA_ALTERADA` na proposta. Com cliente e item de plano incluídos apenas no laboratório, os oito blocos passaram. A fixture versionada permanece intacta. |

**Limites.** O teste usa o proprietário do cluster e verifica a ativação da RLS no catálogo. Não certifica políticas no Supabase, identidade de usuários, PostgREST, deploy, aplicação em produção, volume real, concorrência com alteração de catálogo nem paridade da futura implementação em memória. O gate 022 ainda precisa da adaptação indicada no PR-4b. As demais etapas do roadmap continuam condicionadas à decisão do Owner.

## 7. Testemunho da 046 em produção · evidência mínima

Lista documental de 23/12/2026. **Não autoriza SQL remoto.** Serve para conciliar uma comanda **real, já concluída no atendimento normal**. Não criar, repetir nem estornar venda em produção para obter a prova.

**Situação:** sem evidência. O último registro (`PROJECT_STATE.md`, 22/12) tem 52 comandas, 44 vinculadas, 45 vínculos e nenhuma comanda pelo caminho novo. Enquanto faltar, a 047 (PR #232) continua bloqueada.

| # | Evidência | Aceite |
|---|---|---|
| 1 | Comanda criada depois da publicação do `6553f10` (22/12, 22:01 de Brasília) | `comandos.created_at` posterior; contagem total acima de 52 |
| 2 | Veio da agenda, não é venda avulsa | `agendamentoId` ou `agendamentoIds` no pedido gravado em `snapshot.request.raw` |
| 3 | O gatilho criou o vínculo | Linhas em `checkout_agendamentos_046` da comanda iguais aos agendamentos distintos do pedido |
| 4 | Vínculo íntegro | Zero órfãos; mesma empresa; mesma unidade do agendamento |
| 5 | Agenda e dinheiro fecham | Cada agendamento em uma só comanda; soma dos pagamentos igual ao total da comanda |
| 6 | Só se houver item de assinatura | Um uso por item, no ciclo do dia do atendimento. Sem item de assinatura, BUG-14 e BUG-25 seguem sem prova em produção |

**Registro permitido:** data e hora, contagens, igualdades (sim ou não), SHA publicado, SHA-256 da consulta e código de saída. Sem nome, telefone, cliente, identificador ou valor individual. A consulta roda em `BEGIN READ ONLY` e `ROLLBACK`.

**Ação humana mínima**
1. O Owner confirma que uma comanda com agendamento foi fechada no uso normal depois de 22/12, 22:01.
2. O Owner autoriza e executa a conferência somente leitura desta lista, e o resultado entra em `PROJECT_STATE.md`.

**Limites.** Uma comanda comprova o caminho feliz. Disputa simultânea e repetição seguem provadas só em PostgreSQL 17 no CI (PR #228). Esta prova não libera `EQUIPE_PAGAMENTOS_LIBERADOS` nem dispensa a pré-checagem e a liberação próprias da 047.
