# Grupo A — Ondas 2 e 3: Base de Clientes LGPD, Fix Trigger `auth.users`, Desempenho D-096 e Índices P2 (`DRAFT ONLY`)

> **STATUS:** **`DRAFT ONLY`** — **`BLOQUEADO`** até autorização explícita do Platform Owner registrada em [`../DECISIONS.md`](../DECISIONS.md) e linhas em [`../../supabase/migrations.lock`](../../supabase/migrations.lock).  
> **Nenhum arquivo `.sql` executável foi criado.** Todo SQL abaixo é rascunho técnico para revisão; lembrar que merge na `main` aplica `supabase/migrations/` em produção automaticamente (D-010).  
> **Base factual:** `main` @ `fa5ecce` (2026-12-02, migrations `001–031` aplicadas em produção).

---

## 1. Objetivo e separação em 2 ondas coesas

Seguindo a regra de **um tema coeso por migration** (`.claude/skills/migration-segura/SKILL.md`), este desenho separa as pendências do Grupo A pós-`031` em duas ondas sequenciais independentes:

| Onda | Migration proposta | Tema coeso | Risco em produção | Pré-requisito |
|---|---|---|---|---|
| **Onda 2** | **`032`** | Base de Clientes LGPD (`aceita_mensagens`, opt-out, `aniversario date`) + Fix Trigger `auth.users → app_users` + atualização do `doctor.js` | Baixo (colunas nulas/default seguro + trigger `after delete`) | Autorização formal `032` |
| **Onda 3** | **`033`** | Desempenho da ocupação (D-096: índice de expressão + RPC) + índices das FKs operacionais quentes (P2) | Baixo (somente `CREATE INDEX` + 1 RPC read-only) | Autorização formal `033` |

*(Alternativa válida caso o dono prefira 1 único PR: consolidar 032 + 033 em uma única `032`. Recomendação técnica: manter `032` e `033` separadas para rollback e auditoria cirúrgicos.)*

---

## 2. Diagnóstico factual no código atual (`REAL`)

| Componente | Estado atual (`REAL`) | Evidência no repositório |
|---|---|---|
| Tabela `clientes` | Colunas: `id`, `empresa_id`, `nome`, `whatsapp`, `observacoes`, `faltas`, `ativo`, `created_at`, `updated_at` (+ `created_by`, `updated_by` da `007`). Sem consentimento de mensagens nem aniversário. | [`supabase/migrations/001_init.sql`](../../supabase/migrations/001_init.sql) |
| Validadores/rotas de `clientes` | `POST /api/clientes` e `PATCH /api/clientes/:id` usam `validateCreateClientePayload` / `validateUpdateClientePayload` (recusam campos perigosos `id`, `empresa_id`, `unit_id`). Cadastro rápido (`!pode('clientes:editar')`) restringe campos. | [`backend/src/routes/index.js`](../../backend/src/routes/index.js), [`backend/src/validators/cadastros.validator.js`](../../backend/src/validators/cadastros.validator.js) |
| Trava LGPD de mensageria | `criarCanalProvedor()` devolve `podeContatar() { return false; }` sempre. Mesmo com `WHATSAPP_ENABLED=true` + provedor registrado, nada sai sem o campo de opt-in/opt-out do cliente. | [`backend/src/notifications/canais.js`](../../backend/src/notifications/canais.js) |
| Trigger `auth.users → app_users` | `trg_app_users_sync_from_auth` roda `after insert or update of email on auth.users`. O índice único `ux_app_users_email` já é parcial (`where email is not null`). Ao excluir um usuário no Auth, a linha sobrevive em `app_users` mantendo o `email`, travando futura recriação com o mesmo e-mail (`duplicate key value violates unique constraint "ux_app_users_email"`). | [`supabase/migrations/007_identity_tenant_rbac_actor.sql`](../../supabase/migrations/007_identity_tenant_rbac_actor.sql), [`../audit/TRIGGER_AUTH_USERS_2026-11-23.md`](../audit/TRIGGER_AUTH_USERS_2026-11-23.md) |
| `doctor.js` (ops read-only) | Verifica tabelas somente até `011` (`TABLES`) e 4 RPCs (`001–009`); não conhece `012–031`. | [`backend/scripts/ops/doctor.js`](../../backend/scripts/ops/doctor.js) |
| Ocupação fora do período (D-096/D-097) | `recibosForaDoPeriodo` lê até `20.000` comandas fora da janela em memória; acima do teto volta para lotes `ilike` (medido em 3,4 s de banco no Postgres local na D-096). | [`backend/src/repositories/producaoPeriodo.js`](../../backend/src/repositories/producaoPeriodo.js) |
| FKs sem índice (P2) | Auditoria estática nas 31 migrations: **51 tabelas**, **62 índices**, **96 FKs sem índice dedicado** (sendo ~18 FKs operacionais de alto giro/join e o restante colunas frias de auditoria `created_by`/`updated_by`/`actor_id`). | Varredura de `supabase/migrations/001–031` (2026-12-02) |

---

## 3. Onda 2 — Proposta Migration `032` (`DRAFT ONLY`)

### 3.1 Decisões de domínio incorporadas
- **Formato do aniversário (aprovado pelo dono no rascunho):** **`aniversario date null`** (`AAAA-MM-DD`).
  - Validação no SQL: `aniversario is null or (aniversario >= date '1900-01-01' and aniversario <= date '2100-01-01')` (evita função não imutável `current_date` em constraint).
  - Validação no backend: formato estrito `^\d{4}-\d{2}-\d{2}$`, data real de calendário, `>= 1900-01-01` e `<= hoje` (no fuso `APP_TIMEZONE`).
- **Consentimento LGPD fail-closed (opt-in explícito):**
  - `aceita_mensagens boolean not null default false` — nenhum cliente existente passa a receber mensagens automáticas retroativamente sem registro explícito.
  - `opt_out_em timestamptz null` e `opt_out_origem text null` (`check (opt_out_origem is null or opt_out_origem in ('cliente', 'recepcao', 'gestao', 'sistema'))`).
  - Regra de consistência: ao mudar `aceita_mensagens` de `true` para `false` (ou registrar opt-out), o backend grava `opt_out_em = now()` e `opt_out_origem` (pelo papel/canal); ao reativar (`aceita_mensagens = true`), limpa `opt_out_em = null` e `opt_out_origem = null` (mantendo `updated_by` + `updated_at`).
- **Preservação histórica no fix do trigger `auth.users`:**
  - `app_users` **nunca** é deletada (suas PKs são referenciadas por `actor_id` / `created_by` em ledgers imutáveis da `009` e `030`).
  - Como `ux_app_users_email` na `007` já tem predicado `where email is not null`, o trigger `after delete on auth.users` apenas atualiza `app_users set ativo = false, email = null, updated_at = now() where id = old.id`.
  - **Bônus:** zero alteração na migration `007` e zero quebra de histórico; o e-mail fica imediatamente liberado para um novo convite/cadastro no Auth.
  - **Caso adicional (`update of email`):** se um usuário vivo alterar e-mail no Auth para um e-mail que pertença a outro `app_users` já inativo e sem conta correspondente em `auth.users`, a constraint única continua protegendo contas ativas; `gate_032.sql` testa explicitamente a recriação pós-exclusão (antes falhava, depois passa) e que conta ativa duplicada continua barrada.

### 3.2 SQL rascunho — `032_clientes_lgpd_auth_trigger.sql` (`DRAFT ONLY`)

```sql
-- DRAFT ONLY — NÃO EXECUTÁVEL SEM AUTORIZAÇÃO FORMAL EM docs/DECISIONS.md
begin;

-- 1. Base de clientes: consentimento LGPD (fail-closed) e aniversário
alter table public.clientes
  add column if not exists aceita_mensagens boolean not null default false,
  add column if not exists opt_out_em timestamptz null,
  add column if not exists opt_out_origem text null,
  add column if not exists aniversario date null;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_opt_out_origem' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_opt_out_origem
      check (opt_out_origem is null or opt_out_origem in ('cliente', 'recepcao', 'gestao', 'sistema'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_aniversario_faixa' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_aniversario_faixa
      check (aniversario is null or (aniversario >= date '1900-01-01' and aniversario <= date '2100-01-01'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_opt_out_coerencia' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_opt_out_coerencia
      check (not (aceita_mensagens = true and opt_out_em is not null));
  end if;
end $$;

-- Índice leve para consulta de aniversariantes por mês/dia dentro do tenant
create index if not exists ix_clientes_empresa_aniversario
  on public.clientes (empresa_id, aniversario)
  where ativo = true and aniversario is not null;

-- 2. Fix do trigger auth.users -> app_users ao excluir conta no Auth
-- Preserva app_users (histórico/ledgers imutáveis), desativa e libera email
-- (ux_app_users_email já é parcial: where email is not null).
create or replace function public.app_users_on_auth_delete()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.app_users
     set ativo = false,
         email = null,
         updated_at = now()
   where id = old.id;
  return old;
end;
$$;

revoke all on function public.app_users_on_auth_delete() from public, anon, authenticated;
grant execute on function public.app_users_on_auth_delete() to service_role;

drop trigger if exists trg_app_users_on_auth_delete on auth.users;
create trigger trg_app_users_on_auth_delete
  after delete on auth.users
  for each row execute function public.app_users_on_auth_delete();

commit;
```

### 3.3 Rollback rascunho — `032_down.sql` (`DRAFT ONLY`)

```sql
-- DRAFT ONLY — Reverte 032_clientes_lgpd_auth_trigger.sql
begin;

drop trigger if exists trg_app_users_on_auth_delete on auth.users;
drop function if exists public.app_users_on_auth_delete();

drop index if exists public.ix_clientes_empresa_aniversario;

alter table public.clientes
  drop constraint if exists chk_clientes_opt_out_coerencia,
  drop constraint if exists chk_clientes_aniversario_faixa,
  drop constraint if exists chk_clientes_opt_out_origem;

alter table public.clientes
  drop column if exists aniversario,
  drop column if exists opt_out_origem,
  drop column if exists opt_out_em,
  drop column if exists aceita_mensagens;

commit;
```

### 3.4 Backend, ERP e `doctor.js` na Onda 2
1. **`backend/src/validators/cadastros.validator.js`:**
   - Aceitar `aniversario` (`null`, `''` → `null`, ou `YYYY-MM-DD` real entre `1900-01-01` e hoje) e `aceita_mensagens` (`boolean`, padrão `false` na criação; `aceitaMensagens` como alias camelCase opcional ou padronizar snake_case — manter consistência com `faltas`/`ativo` do mesmo validador).
   - Recusar `opt_out_em` e `opt_out_origem` vindos diretamente do body (sempre calculados no servidor quando `aceita_mensagens` transita para `false` ou volta para `true`, usando `req.auth.role`).
   - No cadastro rápido (`!pode('clientes:editar')`), manter `aceita_mensagens: false` fixo e opcionalmente permitir `aniversario` nulo (sem elevar privilégio).
2. **`backend/src/notifications/canais.js`:**
   - Atualizar `podeContatar(cliente)`:
     ```js
     podeContatar(cliente) {
       return Boolean(cliente && cliente.ativo !== false && cliente.aceita_mensagens === true && !cliente.opt_out_em);
     }
     ```
   - **Trava dupla preservada:** `ativo()` continua exigindo `WHATSAPP_ENABLED === 'true'` / `SMS_ENABLED === 'true'` **e** provedor registrado. Nenhuma mensagem sai sem fornecedor contratado.
   - Atualizar `L11` em `backend/tests/lembretes-push-gate.test.js` com testes positivos e negativos de `podeContatar(cliente)` (`default false`, `aceita_mensagens: true` sem opt-out, `opt_out_em` preenchido, cliente inativo, `null`).
3. **`apps/business/` (`index.html`, `js/ui/cadastros.js`) + `npm run compat:sync`:**
   - No modal de cliente: campo `<input id="clAniversario" type="date">` e checkbox `<input id="clAceitaMensagens" type="checkbox">` com rótulo claro (*"Aceita receber lembretes e avisos por mensagem"*), exibindo a data de opt-out se existir (`opt_out_em`).
   - Na lista de clientes: exibir badge discreto de opt-out/aceite e filtro opcional *"Aniversariantes do mês"* (calculado sobre `aniversario` real, sem dado inventado).
   - Manter compatibilidade com `clientesVisiveis(req, ...)` (quem não tem `clientes:contato` não vê WhatsApp; `aniversario` segue a mesma política de privacidade — ocultar ou manter visível apenas para quem tem `clientes:ver`? **Decisão rápida abaixo**).
4. **`backend/scripts/ops/doctor.js`:**
   - Estender `TABLES` para cobrir todas as tabelas de `012–032` e `RPCS` para cobrir as RPCs críticas (`agendamento_publico_criar`, `agendamento_publico_remarcar`, `agendamento_publico_atendimento_criar`, `agendamento_grupo_atualizar_status`, `agendamento_grupo_remarcar`, `meta_definir`, etc.) + atualizar `ops-gate.test.js` se necessário.

---

## 4. Onda 3 — Proposta Migration `033` (`DRAFT ONLY`)

### 4.1 D-096 — Índice de expressão + RPC `comandas_por_agendamentos`
- **Problema medido na D-096 (`REAL`):** em salões acima do teto de 20.000 comandas fora da janela (D-097), `recibosForaDoPeriodo` volta a rodar lotes de 40 `ilike '%<uuid>%'` sem índice (~3,4 s de banco).
- **Solução exata (D-096):**
  1. Índice de expressão parcial em `comandos` usando a mesma normalização do motor (`lower(btrim(...))` = `idAgendaDoRecibo`):
     ```sql
     -- DRAFT ONLY
     create index if not exists ix_comandos_empresa_agendamento_checkout
       on public.comandos (empresa_id, lower(btrim(snapshot->'request'->'raw'->>'agendamentoId')))
       where snapshot->'request'->'raw'->>'agendamentoId' is not null;
     ```
  2. RPC read-only `public.comandas_por_agendamentos(p_empresa_id uuid, p_agendamento_ids text[], p_comanda_ids uuid[], p_inicio date, p_fim date)` (`SECURITY DEFINER`, `set search_path = pg_catalog, public`, restrita a `service_role`) retornando `comandos` fora da janela `[p_inicio, p_fim]` que casem por `lower(btrim(snapshot->'request'->'raw'->>'agendamentoId')) = any(p_agendamento_ids)` **ou** `id = any(p_comanda_ids)`, ordenadas por `id`.
  3. **Gate de equivalência obrigatório (D-096/D-097):** manter `producaoPeriodo.js` com fallback automático caso a RPC `033` não exista e provar no gate `ocupacao-leitura` + `gate_033.sql` o **mesmo sha256** da ocupação e do Desempenho do salão (incluindo recibos antigos com espaços/maiúsculas no `agendamentoId` e controle negativo).

### 4.2 Índices das FKs operacionais quentes (P2 — seletivo, sem inchar escrita)
Em vez de indexar cegamente 96 FKs (muitas delas colunas frias `created_by` / `updated_by` / `actor_id` raramente filtradas em produção, que só encarecem `INSERT`/`UPDATE`), a Onda 3 propõe **18 índices cirúrgicos nas FKs operacionais realmente consultadas/unidas** (com `empresa_id` à frente quando a tabela é multi-tenant):

| # | Tabela | Colunas do índice proposto | Consulta / FK atendida |
|---|---|---|---|
| 1 | `agendamentos` | `(empresa_id, cliente_id)` | Histórico e limite de futuros por cliente |
| 2 | `agendamentos` | `(empresa_id, servico_id)` | Regras de intervalo por serviço / relatórios |
| 3 | `comandos` | `(empresa_id, cliente_id)` | Retenção, RFM, oportunidades e histórico do cliente |
| 4 | `comando_itens` | `(comando_id)` | Join itens da comanda (checkout, estorno, ganhos, painel) |
| 5 | `comando_itens` | `(servico_id)` | Integridade FK e relatórios por serviço |
| 6 | `comando_pagamentos` | `(comando_id)` | Join pagamentos da comanda (caixa, estorno, taxas) |
| 7 | `comando_gorjetas` | `(comando_id)` | Join gorjetas da comanda (estorno, ganhos) |
| 8 | `caixa_movimentos` | `(empresa_id, comando_id)` | Fechamento de caixa e estorno por comanda |
| 9 | `produto_estoque_movimentos` | `(comando_id)` | Rastreabilidade de estoque por comanda |
| 10 | `agendamento_eventos` | `(empresa_id, agendamento_id)` | Linha do tempo do agendamento e online novos |
| 11 | `comanda_estorno_itens` | `(comando_id)` | Cálculo de saldo estornável na comanda |
| 12 | `comanda_estorno_gorjetas` | `(empresa_id, comando_id)` | Cálculo de gorjeta estornada na comanda |
| 13 | `lista_espera` | `(empresa_id, cliente_id)` | Baixa/verificação da lista de espera |
| 14 | `agendamento_lembretes` | `(agendamento_id)` | Agendador de lembretes push (a cada 60 s) |
| 15 | `agendamento_series` | `(empresa_id, cliente_id)` | Recorrência por cliente |
| 16 | `assinaturas` | `(empresa_id, plano_id)` | Margem e listagem de assinantes por plano |
| 17 | `assinatura_cobrancas` | `(assinatura_id)` | Histórico de cobranças da assinatura |
| 18 | `assinatura_usos` | `(comando_item_id)` | Vínculo uso de assinatura ↔ item da comanda / estorno |

*(Todas com `CREATE INDEX IF NOT EXISTS` e rollback exato `DROP INDEX IF EXISTS` em `033_down.sql`, validado no ciclo `WITH_ROLLBACK=1` do Postgres 16 + verificação `EXPLAIN`.)*

---

## 5. Plano de testes e critérios de aceite (quando autorizado)

- **Onda 2 (`032`):**
  - `supabase/tests/gate_032.sql`: colunas LGPD/aniversário com constraints (defaults `false`, coerência `aceita_mensagens=true` × `opt_out_em`, data fora da faixa recusada), `anon`/`authenticated` sem acesso, **reprodução do bug `auth.users` → exclusão libera e-mail e recriação com novo UUID funciona mantendo histórico em `app_users`**, e controle negativo (e-mail de usuário ativo continua único).
  - `WITH_ROLLBACK=1 supabase/tests/run.sh` (aplica `001–032`, testa, faz rollback da `032`, reaplica, testa novamente).
  - Gates offline: `cadastros-reais-gate`, `lembretes-push-gate` (`podeContatar` positivo + negativo), `ops-gate` (`doctor.js` 001–032), `redteam-gate` (rejeição de `opt_out_em`/`opt_out_origem` forjados no body).
  - E2E na PWA (`apps/business/`): criar/editar cliente com `aniversario` + toggle de `aceita_mensagens`, verificar persistência e opt-out.
- **Onda 3 (`033`):**
  - `supabase/tests/gate_033.sql`: existência dos 19 índices (D-096 + 18 FKs), permissões `service_role`-only da RPC `comandas_por_agendamentos`, equivalência com `idAgendaDoRecibo` (espaços/maiúsculas) e `EXPLAIN` usando o índice em volume sintético.
  - `WITH_ROLLBACK=1 supabase/tests/run.sh` + `ocupacao-leitura-gate` com mesmo sha256.

---

## 6. Riscos, limites e itens fora de escopo
- **WhatsApp/SMS automáticos continuam `DESLIGADOS`:** a Onda 2 apenas remove a trava de schema (`podeContatar`), **não** contrata fornecedor nem habilita envios.
- **Dados de saúde (alergias/anamnese):** continuam **`BLOQUEADOS`** sem parecer jurídico (LGPD art. 11).
- **Supabase Auth real (`auth.users` delete trigger):** o `gate_032.sql` valida no Postgres 16 com `supabase_shim.sql`; após merge em produção, manter a mitigação operacional até confirmação no Supabase real (ou teste em conta descartável).
- **Red Team:** nenhum documento/feature é declarado aprovado em produção sem Red Team registrado.

---

## 7. Decisões pendentes para autorizar execução (Platform Owner)
1. **Autorização formal da Migration `032` (Onda 2):** aprova criar `032_clientes_lgpd_auth_trigger.sql` (+ rollback, gate, `canais.js`, UI ERP, `doctor.js`) e registrar como **D-116**?
2. **Autorização formal da Migration `033` (Onda 3):** aprova criar `033_desempenho_ocupacao_indices_fk.sql` (+ rollback, gate, RPC D-096) em PR sequencial separado e registrar como **D-117** (ou prefere rodar só a `032` primeiro)?
3. **Visibilidade de `aniversario` para papéis sem `clientes:contato` (ex.: profissional):** manter `aniversario` restrito a quem tem `clientes:contato` (padrão mais seguro — recomendado) ou visível para quem tem `clientes:ver`?
