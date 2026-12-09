# Migration 044 — auditoria da carteira e recebimentos avulsos no caixa (DRAFT ONLY)

> **Aprovado pelo Platform Owner em 2026-12-09** (as 4 recomendações da seção 10). Promovido para
> `supabase/migrations/044_carteira_auditoria_e_caixa.sql`, `supabase/rollback/044_down.sql` e
> `supabase/tests/gate_044.sql`, com hash no `migrations.lock` (D-131). Este documento fica como registro do desenho.
> Pela D-010, o merge na `main` aplica a 044 em produção.

## 1. Problema
A Onda 07A precisa de três operações financeiras fora da comanda (roteiro PR 4b):
1. **ajuste compensatório** na carteira do cliente (corrigir um crédito errado, estornar um cashback);
2. **crédito avulso pago** (o cliente deixa R$ 100 em PIX para usar depois);
3. **quitação de fiado** (o cliente paga o que deve sem fazer serviço).

Sobre o schema 001–043 nenhuma delas tem onde ficar de forma auditável (auditoria do PR 4a, 2026-12-09):
- `client_wallet_ledger` (038) não tem **autor** nem **motivo**. Um ajuste manual sem quem/por quê viola a D-013.
- O caixa só conhece comandas (`comando_pagamentos`) e `caixa_ajustes` (010), que aceita apenas `sangria`/`suprimento`,
  não tem `unidade_id` nem forma de pagamento e guarda `int`.
- `applyCheckoutBalanceDelta` não quita fiado: um pagamento a mais sempre vira crédito livre.

## 2. Alternativas rejeitadas
| Alternativa | Por que não |
|---|---|
| `caixa_ajustes` com tipo `suprimento` e motivo | Mistura reforço de troco com recebimento de cliente; sem forma (PIX/cartão somem do fechamento por forma); sem unidade; não diz a qual cliente pertence |
| Comanda vazia (sem itens) recebendo o valor | O valor entra como **venda**: infla faturamento, ticket médio e as métricas M13; crédito é passivo, não receita. Abre caminho para comissão indevida se alguém lançar item |
| `domain_events` como trilha de auditoria | É fila de saída: `status` mutável e despacho para destino externo (o motivo vazaria) |
| `integration_audit_events` (007) | Exige `integration_id NOT NULL`: é auditoria de integração, não de operador |
| Autor/motivo dentro de `idempotency_key` ou `tx_type` | Texto sem tipo nem FK; não auditável |

## 3. Escopo exato (dois temas, uma migration)
**A. Auditoria em `client_wallet_ledger`** (retrocompatível):
- colunas novas `created_by_user_id uuid null` (FK `app_users`) e `reason text null`;
- `reason` nunca vazio quando presente;
- os `tx_type` manuais (`manual_adjust`, `manual_credit_deposit`, `debt_settled_manual`) **exigem** autor e motivo;
- lançamentos automáticos existentes (cashback, crédito de pagamento a mais, fiado do checkout, resgate) seguem sem
  autor e sem motivo; nenhum dado é reescrito;
- o trigger de imutabilidade da 038 (`historico_imutavel`) fica intacto.

**B. Tabela nova `caixa_recebimentos_carteira`** (append-only), uma linha por dinheiro recebido do cliente fora da
comanda, por `(empresa_id, unidade_id)` e forma:
- `operation_type`: `credit_deposit` (só crédito) ou `debt_settlement` (quita fiado; o excedente vira crédito livre);
- **compensação cruzada**: `debt_settled_cents + credit_added_cents = amount_cents`;
- `forma_code` com FK em `formas_pagamento (empresa_id, code)`: as formas são cadastro da empresa (`CaixaEngine`
  agrupa por `forma_code`), não uma lista fixa. Um `CHECK` com nomes fixos divergiria do cadastro;
- `data` = dia do caixa no fuso do app (o `CaixaEngine` fecha por `data`, como `caixa_ajustes`/`caixa_movimentos`);
- autor e motivo obrigatórios; `idempotency_key` única;
- ligação rastreável com o ledger: `client_wallet_ledger.cash_receipt_id` (FK composta com empresa, unidade e
  cliente), de modo que um recebimento com compensação cruzada aponte para os dois lançamentos (quitação + crédito).

Fora desta migration: rotas HTTP, serviços, UI, espelho em memória, mudança no `CaixaEngine` e o gate (vêm no PR de
execução depois da aprovação).

## 4. Invariantes
- **Lei do Salão-Parceiro / `cotaParte.js`:** nada aqui cria `comandos` nem `comando_itens`; a cota-parte só incide
  sobre itens. Recebimento de carteira é passivo (crédito) ou baixa de recebível (fiado), nunca receita de serviço.
- **Métricas de receita (M13):** continuam lendo só comandas. O fechamento de caixa passa a somar
  `caixa_recebimentos_carteira` numa linha própria ("Recebimentos de carteira"), separada de vendas.
- **D-013:** a tabela nova e o ledger são append-only (UPDATE/DELETE/TRUNCATE recusados); correção é lançamento novo.
- **Tenant:** FK compostas `(empresa_id, unidade_id)` → `unidades` e `(empresa_id, cliente_id)` → `clientes`; o ledger
  só aponta para recebimento do mesmo `(empresa_id, unidade_id, cliente_id)`.
- **RLS:** mesmo padrão da 038/041: RLS ligada, `revoke all`, leitura `authenticated` por
  `flow_escopo_permitido_038(empresa_id, unidade_id)`, `service_role` com `select, insert` apenas.
  O repositório não usa `FORCE ROW LEVEL SECURITY` (o backend usa `service_role`, que ignora RLS por papel); mantido.
- **Valores:** `bigint` em centavos, como o ledger que esta tabela alimenta (038/041), e não `int` como a 010.

## 5. DDL — upgrade (`044_carteira_auditoria_e_caixa.sql`)
```sql
-- 044 (D-131) — auditoria da carteira e recebimentos avulsos no caixa. DRAFT ONLY.
begin;

-- A. Auditoria no ledger da carteira (retrocompatível; nenhum dado é reescrito).
alter table public.client_wallet_ledger
  add column created_by_user_id uuid null references public.app_users(id),
  add column reason text null,
  add constraint client_wallet_ledger_reason_044 check (reason is null or btrim(reason) <> ''),
  add constraint client_wallet_ledger_manual_auditado_044 check (
    tx_type not in ('manual_adjust', 'manual_credit_deposit', 'debt_settled_manual')
    or (created_by_user_id is not null and reason is not null)
  );

-- B. Recebimentos de carteira no caixa, fora da comanda.
create table public.caixa_recebimentos_carteira (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  cliente_id uuid not null,
  data date not null,
  operation_type text not null check (operation_type in ('credit_deposit', 'debt_settlement')),
  forma_code text not null,
  amount_cents bigint not null check (amount_cents > 0),
  debt_settled_cents bigint not null default 0 check (debt_settled_cents >= 0),
  credit_added_cents bigint not null default 0 check (credit_added_cents >= 0),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_by_user_id uuid not null references public.app_users(id),
  reason text not null check (btrim(reason) <> ''),
  created_at timestamptz not null default now(),
  check (debt_settled_cents + credit_added_cents = amount_cents),
  check ((operation_type = 'credit_deposit') = (debt_settled_cents = 0)),
  unique (empresa_id, unidade_id, cliente_id, id),
  foreign key (empresa_id, unidade_id) references public.unidades(empresa_id, id),
  foreign key (empresa_id, cliente_id) references public.clientes(empresa_id, id),
  foreign key (empresa_id, forma_code) references public.formas_pagamento(empresa_id, code)
);
create index caixa_receb_carteira_unidade_044 on public.caixa_recebimentos_carteira (empresa_id, unidade_id, created_at desc);
create index caixa_receb_carteira_cliente_044 on public.caixa_recebimentos_carteira (empresa_id, cliente_id, created_at desc);
create index caixa_receb_carteira_dia_044 on public.caixa_recebimentos_carteira (empresa_id, unidade_id, data);

-- Ligação ledger → recebimento, sempre do mesmo cliente na mesma unidade da mesma empresa.
alter table public.client_wallet_ledger
  add column cash_receipt_id uuid null,
  add constraint client_wallet_ledger_receipt_fk_044
    foreign key (empresa_id, unidade_id, cliente_id, cash_receipt_id)
    references public.caixa_recebimentos_carteira(empresa_id, unidade_id, cliente_id, id),
  add constraint client_wallet_ledger_receipt_tipo_044 check (
    cash_receipt_id is null or tx_type in ('manual_credit_deposit', 'debt_settled_manual')
  );
create index client_wallet_ledger_receipt_044 on public.client_wallet_ledger (cash_receipt_id) where cash_receipt_id is not null;

-- RLS e privilégios no padrão 038/041; append-only pelo trigger da 038.
alter table public.caixa_recebimentos_carteira enable row level security;
revoke all on public.caixa_recebimentos_carteira from public, anon, authenticated, service_role;
create policy escopo_de_leitura on public.caixa_recebimentos_carteira
  for select to authenticated using (public.flow_escopo_permitido_038(empresa_id, unidade_id));
grant select, insert on public.caixa_recebimentos_carteira to service_role;
create trigger historico_imutavel
  before update or delete or truncate on public.caixa_recebimentos_carteira
  for each statement execute function public.flow_ledger_imutavel_038();

commit;
```

## 6. DDL — rollback (`044_down.sql`)
```sql
-- Rollback 044 (D-131) — volta ao schema 043. Recusa se já houver dado operacional da 044.
begin;

lock table public.client_wallet_ledger, public.caixa_recebimentos_carteira in access exclusive mode;

do $$
begin
  if exists (select from public.caixa_recebimentos_carteira)
    or exists (select from public.client_wallet_ledger
               where created_by_user_id is not null or reason is not null or cash_receipt_id is not null)
  then
    raise exception '044: dados operacionais presentes, requer procedimento de reversão autorizado';
  end if;
end $$;

drop index public.client_wallet_ledger_receipt_044;
alter table public.client_wallet_ledger
  drop constraint client_wallet_ledger_receipt_tipo_044,
  drop constraint client_wallet_ledger_receipt_fk_044,
  drop column cash_receipt_id;

drop table public.caixa_recebimentos_carteira;

alter table public.client_wallet_ledger
  drop constraint client_wallet_ledger_manual_auditado_044,
  drop constraint client_wallet_ledger_reason_044,
  drop column reason,
  drop column created_by_user_id;

commit;
```
`DROP TABLE` não passa pelo trigger de `TRUNCATE`/`DELETE`; a recusa por dados operacionais é feita antes, como na 041.

## 7. Contrato para o PR de execução (depois da aprovação)
- **Ajuste compensatório** (`POST /api/contas/cliente/:id/ajustes`): `tx_type='manual_adjust'`, sinal livre,
  `bucket_type` `free_credit_non_expiring` ou `cashback_expiring` (com `expires_at` futuro), `reference_ledger_id`
  opcional, autor e motivo; sem linha em `caixa_recebimentos_carteira` (não mexe no caixa). Recusa se
  `wallet_balance_cents` ficar negativo.
- **Crédito avulso** (`credit_deposit`): uma linha no caixa + um lançamento `manual_credit_deposit`
  (`free_credit_non_expiring`, valor positivo, `cash_receipt_id`), numa transação com `FOR UPDATE` no cliente.
- **Quitação** (`debt_settlement`): `debt_settled_cents = min(amount, fiado)`; lançamento `debt_settled_manual` em
  `debt_ledger` com valor positivo (baixa o fiado); excedente em `manual_credit_deposit`; ambos com `cash_receipt_id`.
  Atualiza `clientes.debt_balance_cents` e `wallet_balance_cents`.
- **Soma recebimento = lançamentos** não cabe em `CHECK` entre tabelas: a função de escrita garante na transação e o
  gate prova (inclusive com controle negativo).
- **Caixa:** `CaixaEngine` soma `caixa_recebimentos_carteira` do dia por `forma_code` numa linha própria; dinheiro
  entra no esperado da gaveta; PIX/cartão entram no total por forma; nada entra em "vendas".
- **RBAC:** `comissoes:pagar` (admin/gestor) para ajuste; crédito avulso e quitação também pela recepção com
  `comanda:fechar` — **decisão do Owner** (seção 10, item 3). Profissional comum: 403.
- **Idempotência:** chave única nas duas tabelas; repetição com o mesmo corpo devolve o mesmo resultado; corpo
  diferente com a mesma chave é 409.

## 8. Gates previstos (no PR de execução)
`gate_044.sql` (constraints, FKs compostas, RLS por unidade, append-only, recusas), concorrência (dois recebimentos
simultâneos do mesmo cliente não quitam o mesmo fiado duas vezes), ciclo `WITH_ROLLBACK=1 supabase/tests/run.sh`,
gate offline do serviço com espelho em memória e controle negativo, E2E do fechamento de caixa.

## 9. Exercício local deste rascunho (2026-12-09)
PostgreSQL 16 local descartável, shim + 001–043, SQL das seções 5 e 6 extraído deste arquivo para fora do repositório:
- upgrade sobre 001–043: aplicado;
- aceitos: lançamento automático sem autor/motivo; ajuste manual com autor e motivo; quitação com excedente
  (600 de fiado + 400 de crédito) com os dois lançamentos ligados ao recebimento;
- 15 recusas, todas pelo motivo esperado: manual sem autor/motivo e motivo em branco (23514); soma diferente do valor,
  crédito avulso quitando fiado e recebimento sem motivo (23514); forma fora do cadastro e unidade/cliente de outra
  empresa (23503); ligação com recebimento de outro cliente ou de outra unidade (23503); tipo automático ligado a
  recebimento (23514); `idempotency_key` repetida (23505); UPDATE, DELETE e TRUNCATE no recebimento e UPDATE no
  ledger (55000, trigger da 038);
- RLS ligada, política `escopo_de_leitura` de SELECT, `service_role` só com `select`/`insert`, `anon` sem acesso;
- rollback com dado: recusado (`044: dados operacionais presentes…`), e a tabela segue com o registro;
- rollback limpo: `pg_dump -s` idêntico ao do 043 (diff vazio); reaplicação do upgrade: ok.

Não é o gate oficial da seção 8.

## 10. Decisões para o Owner
1. **Formas por FK no cadastro** (`formas_pagamento`) em vez de lista fixa no `CHECK`. Recomendado.
2. **Uma tabela para crédito avulso e quitação**, com `operation_type` e compensação cruzada (fiado primeiro, o
   excedente vira crédito livre). Recomendado: um recebimento, um registro de caixa.
3. **Quem pode receber:** só gestão (`comissoes:pagar`) ou também a recepção (`comanda:fechar`)? Recomendado:
   recepção recebe crédito avulso e quitação; ajuste compensatório só a gestão.
4. **Caixa por unidade:** a tabela nova já tem `unidade_id`, mas o caixa de hoje (`caixa_ajustes`,
   `caixa_movimentos`, fechamento) é por empresa. Recomendado: o fechamento passa a filtrar esta tabela pela unidade
   em uso, sem mudar o resto do caixa neste passo.
