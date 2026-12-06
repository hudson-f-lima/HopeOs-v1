-- Migration 041 (D-128) — Ecossistema Financeiro Onda 05 (M11/M14/M15/M16)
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
