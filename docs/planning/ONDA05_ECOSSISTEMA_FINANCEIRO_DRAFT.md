# Onda 05 — Ecossistema Financeiro (M11 · M14 · M15 · M16)

**STATUS: PROMOTED — D-128**
**Base:** `origin/main@3e718ef` (pós-PR #156) · **Migration promovida:** `041` (`D-128`, autorizada pelo Platform Owner em `2026-12-06`)

> [!IMPORTANT]
> Documento promovido sob **`D-128`**. Artefatos oficiais publicados em `supabase/migrations/041_ecossistema_financeiro_contas.sql`, `supabase/rollback/041_down.sql`, `supabase/tests/gate_041.sql` e `supabase/migrations.lock`.

---

## 1. Decisão — `D-128` (`PROMOTED`)

- **Escopo:**
  - **M11 (Cashback Off-Peak / Yield):** `dynamic_pricing_rules` + `CashbackYieldService.js` respeitando piso de margem (`min_margin_floor_bps`), bloqueio de mensalidade para assinantes (liberado apenas `upsell_addon` e `retail_product_vip`), crédito somente após pagamento confirmado e expiração `avg_return_cycle_days + 10d` (fallback `30d`).
  - **M14 (PDV Multi-Profissional & Gorjetas):** extensão de `comandos` + `order_tips` append-only (`tip_exempt`), edição inline na UI sem campo Token, alocação separada de gorjeta e botões rápidos `15d`/`21d`.
  - **M15 (Conta Corrente Cliente):** extensão de `clientes` + `ClientAccountService.js` integrado ao `client_wallet_ledger` (`038`), resgate FIFO por menor `expires_at` antes de `free_credit_non_expiring`, delta `+crédito` e `-fiado` (`debt_ledger`) validado contra `credit_limit_cents` e assumido 100% pela `unidade_id`.
  - **M16 (Conta Corrente Colaborador):** `professional_wallet_accounts`, `professional_advances` e `professional_settlement_batches` + `ProfessionalAccountService.js` integrado ao `professional_wallet_ledger` (`038`).
- **Invariantes fiscais (Lei do Salão-Parceiro):**
  1. 100% do cashback é creditado em carteira preservando o preço cheio de tabela na base fiscal e de `cotaParte.js`.
  2. Subsídio de carteira e risco de fiado (`debt_balance`) são assumidos 100% pela `unidade_id`; o profissional recebe 100% da cota-parte.
  3. Gorjetas (`order_tips`) possuem classificação `tip_exempt`, 100% isentas da receita do salão.
  4. Garantia mínima pró-rata é confrontada **exclusivamente** contra comissão pura; bônus, gorjetas e `indemnity_no_show` somam por fora.
  5. Vales limitados rigidamente a `max_advance_pct` (padrão 80%) do saldo produzido disponível.

---

## 2. Migration Proposta — `041_ecossistema_financeiro_contas.sql` (`DRAFT ONLY`)

```sql
-- Migration 041 (D-128 DRAFT ONLY) — Ecossistema Financeiro Onda 05 (M11/M14/M15/M16)
begin;

-- M14: extensão financeira do pedido/comanda
alter table public.comandos
  add column tips_total_cents bigint not null default 0 check (tips_total_cents >= 0),
  add column received_amount_cents bigint not null default 0 check (received_amount_cents >= 0),
  add column balance_delta_cents bigint not null default 0,
  add column cashback_generated_cents bigint not null default 0 check (cashback_generated_cents >= 0);

-- M15: extensão da conta corrente e ciclo médio de retorno do cliente
alter table public.clientes
  add column wallet_balance_cents bigint not null default 0 check (wallet_balance_cents >= 0),
  add column debt_balance_cents bigint not null default 0 check (debt_balance_cents >= 0),
  add column credit_limit_cents bigint not null default 0 check (credit_limit_cents >= 0),
  add column avg_return_cycle_days integer null check (avg_return_cycle_days is null or avg_return_cycle_days between 1 and 365);

-- M11: regras de cashback off-peak com piso de margem
create table public.dynamic_pricing_rules (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  unidade_id uuid null,
  rule_type text not null check (rule_type in ('off_peak_cashback')),
  eligible_scope text not null check (eligible_scope in ('off_peak_service', 'upsell_addon', 'retail_product_vip')),
  cashback_type text not null check (cashback_type in ('fixed', 'pct')),
  cashback_value_cents_or_bps bigint not null check (cashback_value_cents_or_bps >= 0),
  min_margin_floor_bps integer not null check (min_margin_floor_bps between 0 and 10000),
  expiration_fallback_days integer not null default 30 check (expiration_fallback_days between 1 and 365),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (cashback_type <> 'pct' or cashback_value_cents_or_bps <= 10000),
  foreign key (empresa_id, unidade_id) references public.unidades(empresa_id, id)
);
create index dynamic_pricing_rules_escopo_041
  on public.dynamic_pricing_rules(empresa_id, unidade_id, is_active, created_at desc);

-- M14: gorjetas separadas por profissional e isentas da receita do salão (append-only D-013)
create table public.order_tips (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  order_id uuid not null,
  professional_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  tax_classification text not null default 'tip_exempt' check (tax_classification = 'tip_exempt'),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  foreign key (empresa_id, unidade_id) references public.unidades(empresa_id, id),
  foreign key (empresa_id, order_id) references public.comandos(empresa_id, id),
  foreign key (empresa_id, professional_id) references public.profissionais(empresa_id, id)
);
create index order_tips_pedido_041 on public.order_tips(empresa_id, unidade_id, order_id, created_at);

-- M16: conta corrente do colaborador por unidade
create table public.professional_wallet_accounts (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  professional_id uuid not null,
  available_balance_cents bigint not null default 0,
  pending_balance_cents bigint not null default 0 check (pending_balance_cents >= 0),
  open_vales_balance_cents bigint not null default 0 check (open_vales_balance_cents >= 0),
  min_guarantee_monthly_cents bigint not null default 0 check (min_guarantee_monthly_cents >= 0),
  max_advance_pct integer not null default 80 check (max_advance_pct between 0 and 100),
  tax_regime text not null default 'salao_parceiro_cnpj' check (btrim(tax_regime) <> ''),
  updated_at timestamptz not null default now(),
  unique (unidade_id, professional_id),
  unique (empresa_id, unidade_id, professional_id),
  foreign key (empresa_id, unidade_id) references public.unidades(empresa_id, id),
  foreign key (empresa_id, professional_id) references public.profissionais(empresa_id, id)
);

-- M16: vales parcelados com trava rígida no teto da conta
create table public.professional_advances (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  professional_id uuid not null,
  total_amount_cents bigint not null check (total_amount_cents > 0),
  installments_total integer not null check (installments_total >= 1),
  installments_paid integer not null default 0 check (installments_paid between 0 and installments_total),
  remaining_amount_cents bigint not null check (remaining_amount_cents between 0 and total_amount_cents),
  status text not null default 'open' check (status in ('open', 'settled', 'canceled')),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  foreign key (empresa_id, unidade_id) references public.unidades(empresa_id, id),
  foreign key (empresa_id, professional_id) references public.profissionais(empresa_id, id)
);
create index professional_advances_abertos_041
  on public.professional_advances(empresa_id, unidade_id, professional_id, status, created_at);

-- M16: lotes de fechamento de repasse e vínculo NFSe parceiro
create table public.professional_settlement_batches (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  professional_id uuid not null,
  period_start date not null,
  period_end date not null,
  pure_commission_cents bigint not null check (pure_commission_cents >= 0),
  min_guarantee_topup_cents bigint not null default 0 check (min_guarantee_topup_cents >= 0),
  bonus_cents bigint not null default 0 check (bonus_cents >= 0),
  tips_cents bigint not null default 0 check (tips_cents >= 0),
  indemnity_no_show_cents bigint not null default 0 check (indemnity_no_show_cents >= 0),
  advances_offset_cents bigint not null default 0 check (advances_offset_cents >= 0),
  net_payout_cents bigint not null,
  nfse_reference text null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'paid')),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  check (period_end >= period_start),
  check (net_payout_cents = pure_commission_cents + min_guarantee_topup_cents + bonus_cents + tips_cents + indemnity_no_show_cents - advances_offset_cents),
  foreign key (empresa_id, unidade_id) references public.unidades(empresa_id, id),
  foreign key (empresa_id, professional_id) references public.profissionais(empresa_id, id)
);
create index professional_settlement_batches_periodo_041
  on public.professional_settlement_batches(empresa_id, unidade_id, professional_id, period_start, period_end);

-- RLS obrigatória em todas as novas tabelas e imutabilidade em order_tips
do $$
declare tabela text;
begin
  foreach tabela in array array[
    'dynamic_pricing_rules',
    'order_tips',
    'professional_wallet_accounts',
    'professional_advances',
    'professional_settlement_batches'
  ] loop
    execute format('alter table public.%I enable row level security', tabela);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', tabela);
    execute format('create policy escopo_de_leitura on public.%I for select to authenticated using (public.flow_escopo_permitido_038(empresa_id, unidade_id))', tabela);
    execute format('grant select, insert on public.%I to service_role', tabela);
  end loop;
end $$;

create trigger order_tips_imutavel_041
  before update or delete or truncate on public.order_tips
  for each statement execute function public.flow_ledger_imutavel_038();

grant update (available_balance_cents, pending_balance_cents, open_vales_balance_cents, min_guarantee_monthly_cents, max_advance_pct, tax_regime, updated_at)
  on public.professional_wallet_accounts to service_role;
grant update (installments_paid, remaining_amount_cents, status)
  on public.professional_advances to service_role;
grant update (nfse_reference, status)
  on public.professional_settlement_batches to service_role;

commit;
```

---

## 3. Rollback Proposto — `041_down.sql` (`DRAFT ONLY`)

```sql
-- Rollback 041 (D-128 DRAFT ONLY) — reversão antes de haver dados operacionais.
begin;

lock table public.comandos, public.clientes, public.dynamic_pricing_rules, public.order_tips,
  public.professional_wallet_accounts, public.professional_advances, public.professional_settlement_batches
  in access exclusive mode;

do $$
begin
  if exists (select from public.comandos where tips_total_cents <> 0 or received_amount_cents <> 0 or balance_delta_cents <> 0 or cashback_generated_cents <> 0)
    or exists (select from public.clientes where wallet_balance_cents <> 0 or debt_balance_cents <> 0 or credit_limit_cents <> 0 or avg_return_cycle_days is not null)
    or exists (select from public.dynamic_pricing_rules)
    or exists (select from public.order_tips)
    or exists (select from public.professional_wallet_accounts)
    or exists (select from public.professional_advances)
    or exists (select from public.professional_settlement_batches)
  then
    raise exception '041: dados operacionais presentes, requer procedimento de reversão autorizado';
  end if;
end $$;

drop table public.professional_settlement_batches,
  public.professional_advances,
  public.professional_wallet_accounts,
  public.order_tips,
  public.dynamic_pricing_rules;

alter table public.clientes
  drop column wallet_balance_cents,
  drop column debt_balance_cents,
  drop column credit_limit_cents,
  drop column avg_return_cycle_days;

alter table public.comandos
  drop column tips_total_cents,
  drop column received_amount_cents,
  drop column balance_delta_cents,
  drop column cashback_generated_cents;

commit;
```

---

## 4. Gate SQL Proposto — `gate_041.sql` (`DRAFT ONLY`)

```sql
-- Gate 041 (D-128 DRAFT ONLY) — rollback completo ao final.
begin;

insert into public.empresas(id, nome) values
  ('50000000-0000-4000-8000-000000000001', 'Tenant Onda05 A'),
  ('50000000-0000-4000-8000-000000000002', 'Tenant Onda05 B');
insert into public.unidades(id, empresa_id, nome) values
  ('50000000-0000-4000-8000-000000000011', '50000000-0000-4000-8000-000000000001', 'UA1'),
  ('50000000-0000-4000-8000-000000000012', '50000000-0000-4000-8000-000000000001', 'UA2'),
  ('50000000-0000-4000-8000-000000000021', '50000000-0000-4000-8000-000000000002', 'UB1');
insert into auth.users(id, email) values
  ('50000000-0000-4000-8000-000000000040', 'gate041@example.invalid');
insert into public.empresa_memberships(id, empresa_id, user_id, role) values
  ('50000000-0000-4000-8000-000000000041', '50000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000040', 'recepcao');
insert into public.membership_units values
  ('50000000-0000-4000-8000-000000000041', '50000000-0000-4000-8000-000000000011');

do $$
declare
  e1 uuid := '50000000-0000-4000-8000-000000000001';
  e2 uuid := '50000000-0000-4000-8000-000000000002';
  u1 uuid := '50000000-0000-4000-8000-000000000011';
  u2b uuid := '50000000-0000-4000-8000-000000000021';
  cli uuid := gen_random_uuid();
  prof uuid := gen_random_uuid();
  cmd uuid := gen_random_uuid();
  tabela text;
begin
  foreach tabela in array array[
    'dynamic_pricing_rules',
    'order_tips',
    'professional_wallet_accounts',
    'professional_advances',
    'professional_settlement_batches'
  ] loop
    if not (select relrowsecurity from pg_class where oid = to_regclass('public.' || tabela)) or
      has_table_privilege('anon', 'public.' || tabela, 'select') or
      has_table_privilege('authenticated', 'public.' || tabela, 'insert') then
      raise exception 'RLS/privilégio inválido em %', tabela;
    end if;
  end loop;

  insert into public.clientes(id, empresa_id, nome, credit_limit_cents, avg_return_cycle_days)
    values (cli, e1, 'Cliente 041', 10000, 21);
  insert into public.profissionais(id, empresa_id, nome) values (prof, e1, 'Prof 041');
  insert into public.comandos(id, empresa_id, cliente_id, data, subtotal_servicos_centavos, total_recebido_centavos, status)
    values (cmd, e1, cli, '2026-06-01', 10000, 10000, 'fechado');

  -- Cross-tenant FK bloqueada em order_tips
  begin
    insert into public.order_tips(empresa_id, unidade_id, order_id, professional_id, amount_cents, idempotency_key)
      values (e1, u2b, cmd, prof, 500, 'tip-cross-tenant');
    raise exception 'FK cross-tenant aceita em order_tips';
  exception when foreign_key_violation then null; end;

  insert into public.order_tips(empresa_id, unidade_id, order_id, professional_id, amount_cents, idempotency_key)
    values (e1, u1, cmd, prof, 500, 'tip-ok-1');

  -- Imutabilidade de order_tips (D-013)
  begin
    update public.order_tips set amount_cents = 900 where idempotency_key = 'tip-ok-1';
    raise exception 'order_tips aceitou UPDATE';
  exception when sqlstate '55000' then null; end;

  -- Check max_advance_pct 0..100
  begin
    insert into public.professional_wallet_accounts(empresa_id, unidade_id, professional_id, max_advance_pct)
      values (e1, u1, prof, 101);
    raise exception 'max_advance_pct acima de 100 aceito';
  exception when check_violation then null; end;

  -- Check net_payout_cents consistente em lote
  begin
    insert into public.professional_settlement_batches(
      empresa_id, unidade_id, professional_id, period_start, period_end,
      pure_commission_cents, min_guarantee_topup_cents, bonus_cents, tips_cents,
      indemnity_no_show_cents, advances_offset_cents, net_payout_cents, idempotency_key
    ) values (
      e1, u1, prof, '2026-06-01', '2026-06-30',
      5000, 1000, 200, 500, 0, 100, 9999, 'batch-inconsistente'
    );
    raise exception 'net_payout_cents inconsistente aceito';
  exception when check_violation then null; end;

  insert into public.professional_settlement_batches(
    empresa_id, unidade_id, professional_id, period_start, period_end,
    pure_commission_cents, min_guarantee_topup_cents, bonus_cents, tips_cents,
    indemnity_no_show_cents, advances_offset_cents, net_payout_cents, nfse_reference, idempotency_key
  ) values (
    e1, u1, prof, '2026-06-01', '2026-06-30',
    5000, 1000, 200, 500, 0, 100, 6600, 'NFSE-2026-001', 'batch-ok-1'
  );
end $$;

grant select on public.order_tips to authenticated;
set local role authenticated;
set local "request.jwt.claim.sub" = '50000000-0000-4000-8000-000000000040';
do $$
begin
  if (select count(*) from public.order_tips) <> 1 then
    raise exception 'RLS deveria retornar 1 gorjeta na unidade autorizada';
  end if;
end $$;

rollback;
```

---

## 5. Registro do Piloto DEEP (`intelligent-compact-ui-ux`) & Validação

- **Versão / Escopo de branch:** `origin/main@fcc09f8..feat/onda05-ecossistema-financeiro` (rebaseado sobre PR #155; `DRAFT ONLY` para SQL `041` / `D-128`, sem alterações em `supabase/migrations/`, `supabase/rollback/`, `supabase/migrations.lock` ou `backend/src/engines/`).
- **Validação SQL DRAFT (`PostgreSQL 16` em container efêmero):** `041_ecossistema_financeiro_contas.sql` + `gate_041.sql` + `041_down.sql` executados em ciclo completo (`PG16_041_CYCLE_VERIFIED`, `exit 0`), validando DDL, ledgers append-only, constraints e consulta `RLS` sob `role authenticated`.

### 5.1 Comparativo Baseline (`47d4dc1` / inalterado em `fcc09f8`) vs Proposta (mesmo viewport — Playwright/Chromium headless, `recepcao@dev.local`)

| Métrica | Baseline (`47d4dc1`) `390×844` | Proposta `390×844` | Delta `390×844` | Baseline (`47d4dc1`) `360×800` | Proposta `360×800` | Delta `360×800` |
|---|---:|---:|---:|---:|---:|---:|
| Altura `.checkout-card` (`checkoutHeight`) | `678 px` | `662 px` | `-16 px` (`-2,36%`) | `699 px` | `683 px` | `-16 px` (`-2,29%`) |
| Altura `#comandasCheckout` (`sectionHeight`) | *(não medido isolado no baseline)* | `738 px` | — | *(não medido isolado no baseline)* | `759 px` | — |
| Altura total da página (`docScrollHeight`) | `886 px` | `947 px` | `+61 px` (`+6,88%`) | `907 px` | `968 px` | `+61 px` (`+6,72%`) |
| Overflow horizontal (`overflowX`) | `false` | `false` | `0` | `false` | `false` | `0` |
| Alvos interativos visíveis | `15` | `18` | `+3` | — | — | — |
| Alvos `< 44×44 CSS px` (`below44`) | `0` (`[]`) | `0` (`[]`) | `0` | — | — | — |
| Presença de campo manual `Token` | `false` | `false` | `0` | — | — | — |

- **Contraste sRGB WCAG AA medido (`checkout-onda05.e2e.js`, revalidado sobre `fcc09f8`):**
  - Tema claro (`CONTRAST_LIGHT`): `#coCarteiraBox .co5-pill-ok` = `7,29:1`; `#coCarteiraBox .co5-pill-warn` = `6,84:1`; `#coGorjetaProfBox .co5-tip-prof-head strong` = `9,50:1`; `#coGorjetaProfBox .co5-pill-ok` = `7,29:1`; `#btnSimular` = `7,10:1` (mínimo `6,84:1`, todos `>= 4,5:1`).
  - Tema escuro (`CONTRAST_DARK`): `#coCarteiraBox .co5-pill-ok` = `11,62:1`; `#coCarteiraBox .co5-pill-warn` = `12,03:1`; `#coGorjetaProfBox .co5-tip-prof-head strong` = `12,75:1`; `#coGorjetaProfBox .co5-pill-ok` = `11,62:1`; `#btnSimular` = `7,31:1` (mínimo `7,31:1`, todos `>= 4,5:1`).
- **Calibração frente à meta de `references/spec.md`:** A meta de redução global de `50–65%` para checkout standalone não se aplica integralmente na integração ao shell legado sem perda de funcionalidades existentes; manteve-se redução local em `.checkout-card` (`-2,36%` em `390×844` e `-2,29%` em `360×800`) mesmo absorvendo carteira FIFO, crédito/fiado, cashback, gorjetas multi-profissional e reagendamento rápido por meio de `<details>` progressivos.
- **Cobertura de cenários & separação de evidência (automatizada vs inspeção vs humana):**
  - *E2E Chromium (`checkout-onda05.e2e.js`, `exit 0`):* checkout multi-profissional com edição inline do executor do item 1, simulação e resgate FIFO (`R$ 30,00`), crédito livre (`+R$ 15,00`), cashback off-peak com vencimento (`R$ 10,00`), gorjetas separadas com `tax_classification: tip_exempt` (Ana `R$ 10,00` + Bruno `R$ 5,00`), bloqueio visual e persistente de fiado acima do limite (`#coDeltaErro`), fiado aprovado dentro do limite (`debt_balance_cents = 8000`), guarda offline (`setOffline(true)` bloqueando confirmação), reagendamento `+15d` e matriz de permissões (`recepcao@dev.local`, `profissional@dev.local` somente leitura, `admin@dev.local` com vale bloqueado `>80%`, vale `2x` e fechamento `NFSE-2026-001` com complemento de garantia mínima).
  - *Gates de serviço/API (`node:test`):* assinatura B2C ativa bloqueada em `off_peak_service` e elegível em `upsell_addon`/`retail_product_vip` (`cashback-yield-gate.test.js`), divisão de pagamento FIFO + residual crédito/fiado (`client-account-fifo-gate.test.js`), teto de vale 80% + confronto de garantia mínima apenas contra comissão pura + `financeiro:proprio` (`professional-account-gate.test.js`).
  - *Limitações / observação humana não executada:* cronometragem com operadores reais em salão, navegação manual com leitores de tela nativos (VoiceOver/TalkBack) e zoom de acessibilidade OS de `200%` em dispositivo físico não foram executados neste ambiente headless.

### 5.2 Scorecard DEEP (`intelligent-compact-ui-ux`)

| Dimensão | Peso | Nota | Ponderada | Evidência objetiva & ressalvas |
|---|---:|---:|---:|---|
| `intencao` | 15% | 9,0 | 1,350 | Ações organizadas por intenção de fechamento (carteira FIFO, ajuste residual, gorjeta isenta, reagendamento `+15d`/`+21d`), atribuição inline preservada e perfis isolados (`checkout-onda05.e2e.js`). Sem cronometragem com operador humano. |
| `cognitivo` | 20% | 8,5 | 1,700 | Extrato/lotes FIFO e formulários de vale/lote em `<details>` sob demanda; erro bloqueante `#coDeltaErro` e resumo consolidado `#coOnda05Result`; página total cresceu `+61 px` por conviver com controles legados. |
| `espaco` | 15% | 8,0 | 1,200 | `.checkout-card` encolheu `-16 px` (`-2,36%` em `390×844`; `-2,29%` em `360×800`) com `overflowX: false`, acomodando M11/M14/M15 sem sobreposição; `docScrollHeight` aumentou `+6,88%` no shell legado. |
| `interacao` | 20% | 9,0 | 1,800 | `18` alvos visíveis, `below44: []` (`>= 44 px`), atalho "Usar máximo", edição inline de profissional, guarda offline real e bloqueio imediato de limite de fiado verificados em E2E. |
| `acessibilidade` | 15% | 8,5 | 1,275 | Contraste mínimo medido `6,84:1` (claro) e `7,31:1` (escuro) (`>= 4,5:1`), estados com texto/shape além de cor e alvos `>= 44 px`; leitor de tela físico e zoom 200% não testados em hardware real. |
| `semantica` | 10% | 9,5 | 0,950 | Tokens 80–15–5 (`--o5-*` em `apps/business/css/checkout-onda05.css`) sem inflar `app.css`; separação explícita de `tip_exempt`, `free_credit`, `cashback_expiring` e `debt_ledger`; escape `escapeHtml` certificado por `test:redteam` (RT-13). |
| `responsividade_desempenho` | 5% | 8,5 | 0,425 | `overflowX: false` em `390×844` e `360×800`, ativos modulares em `scripts/public-assets.json` e `service-worker.js` sincronizados via `compat:sync`/`compat:check`; sem benchmark dedicado de CPU throttling. |
| **Total Ponderado** | **100%** | — | **8,70** | **Meta `>= 8,5/10` e nenhuma dimensão `< 7` (mínima `8,0`), sem bloqueio crítico de segurança/RLS/permissão/acessibilidade.** |

### 5.3 Ciclo Red/Blue Team Focado no Diff Onda 05

| ID | Achado (Red Team) | Correção aplicada (Blue Team) | Estado | Testes de regressão |
|---|---|---|---|---|
| `RT-O5-01` | Reaproveitamento de `idempotency_key` com payload/comanda distinta ou duplicação de lançamento na mesma comanda | Checagem de conflito (`409 IDEMPOTENCY_CONFLICT`) e unicidade por comanda em `CashbackYieldService`, `ClientAccountService` (`ORDER_REDEEM_ALREADY_APPLIED`, `ORDER_DELTA_ALREADY_APPLIED`) e `ProfessionalAccountService` | **FECHADO** | `regressão RT-O5-01/06: bloqueia segundo cashback na mesma comanda e chave reaproveitada em outra comanda`; `regressão RT-O5-01/02: bloqueia segundo ajuste na mesma comanda com chave nova e comanda de outra unidade`; `regressão RT-O5-01/04: bloqueia lote com período sobreposto e segunda gravação de gorjetas na mesma comanda` |
| `RT-O5-02` | Leitura/operação de comanda de outra `unidade_id` do mesmo tenant ou injeção de `unidade_id` no body | `Onda05Repository.getOrder` exige `unidadeId` compatível (`404 ORDER_NOT_FOUND`), `financeiroOps.js` aplica `resolverEscopoUnidade(req)` e bloqueia `unidade_id`/`unidadeId` no body (`422 FORBIDDEN_FIELD`) | **FECHADO** | `regressão RT-O5-01/02: bloqueia segundo ajuste na mesma comanda com chave nova e comanda de outra unidade`; `controles negativos: fiado acima do limite bloqueia transação, campo unidade_id é proibido e escopo own bloqueia colega` |
| `RT-O5-04` | Fechamento com sobreposição de período para o mesmo colaborador, segunda gravação de gorjetas por comanda e elevação sem `financeiro:proprio` | `ProfessionalAccountService.generateSettlementBatch` rejeita intervalo sobreposto (`409 SETTLEMENT_PERIOD_OVERLAP`), `recordOrderTips` rejeita segunda chave por comanda (`409 ORDER_TIPS_ALREADY_RECORDED`) e rotas `/contas/colaborador/*` aplicam RBAC `financeiro:proprio` | **FECHADO** | `regressão RT-O5-01/04: bloqueia lote com período sobreposto e segunda gravação de gorjetas na mesma comanda`; `RBAC e regra próprio dinheiro em /contas/colaborador/*` |
| `RT-O5-06` | Segundo crédito de cashback na mesma comanda com outra chave e violação de piso de margem / assinante / comanda em aberto | Bloqueio `409 ORDER_CASHBACK_ALREADY_CREDITED` em `CashbackYieldService.creditCashbackForPaidOrder`, trava de piso de margem e exclusão de `off_peak_service` para assinantes | **FECHADO** | `regressão RT-O5-01/06: bloqueia segundo cashback na mesma comanda e chave reaproveitada em outra comanda`; `controle negativo: piso de margem zera cashback e comanda não paga é rejeitada` |
| `RT-O5-07` | Medição incompleta de `#comandasCheckout` no viewport alvo, submissão offline, extrapolação de limite fiado e composição HTML em UI | Inclusão de `sectionHeight` em `checkout-onda05.e2e.js` (`390×844` e `360×800`), guarda offline (`#coOfflineAviso`), validação pré-envio de limite de crédito e `escapeHtml` em todos os templates de `contasOnda05.js` | **FECHADO** | `checkout-onda05.e2e.js` (`offline bloqueia confirmação sem gravar comanda`, `bloqueio visual de fiado acima do limite exibido em #coDeltaErro`, `PILOT_METRICS_390`/`360`) + `test:redteam` (RT-13) |

### 5.4 Matriz de Comandos & Verificação (`origin/main@fcc09f8..feat/onda05-ecossistema-financeiro`)

- Gates focais Onda 05 (Blue Team verificados com `exit 0`):
  - `node --test --test-reporter=dot backend/tests/cashback-yield-gate.test.js backend/tests/client-account-fifo-gate.test.js backend/tests/professional-account-gate.test.js` (`14/14`, `exit 0`)
  - `NODE_PATH=/tmp/pw-onda05/node_modules node backend/tests/e2e/run-all.js checkout-onda05` (`1/1 E2E verdes`, `exit 0`)
- Bateria final executada sobre o commit final de entrega rebaseado em `origin/main@fcc09f8` (gates offline Onda 05, `finance-gate-v1`, `p0-financeiro-reconciliacao`, `onda04-5-routes-gate`, `test:ai` para `test:auth`/`test:auth-roundtrips`/`test:caixa`/`test:ganhos`/`test:periodo-seletor`/`test:disponibilidade`/`test:redteam`, `build`, `compat:check`, `test:architecture` e suíte E2E completa `80/80` nos 4 shards do CI).

