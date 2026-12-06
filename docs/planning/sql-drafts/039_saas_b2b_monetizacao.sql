-- DRAFT ONLY — D-123, aguardando autorização do Platform Owner.
-- Base obrigatória: 038_flow_outbox_foundation.sql, incluindo D-013 e outbox.
begin;

create table public.saas_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (btrim(code) <> ''),
  name text not null check (btrim(name) <> ''),
  base_price_monthly_cents bigint not null check (base_price_monthly_cents >= 0),
  included_units integer not null check (included_units >= 0),
  extra_unit_price_cents bigint not null check (extra_unit_price_cents >= 0),
  included_features_json jsonb not null default '{}'::jsonb
    check (jsonb_typeof(included_features_json) = 'object' and
           not jsonb_path_exists(included_features_json, '$.* ? (@.type() != "boolean")')),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.tenant_subscriptions (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null unique references public.empresas(id),
  plan_id uuid not null references public.saas_plans(id),
  provider_subscription_id text unique check (btrim(provider_subscription_id) <> ''),
  status text not null check (status in
    ('active','pending_payment','grace_period','restricted','suspended','canceled')),
  current_period_start timestamptz not null,
  current_period_end timestamptz not null,
  cancel_at_period_end boolean not null default false,
  grace_until timestamptz,
  overdue_since date,
  last_provider_event_ts bigint not null default 0 check (last_provider_event_ts >= 0),
  pending_plan_id uuid references public.saas_plans(id),
  pending_plan_effective_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (empresa_id,id),
  check (current_period_start < current_period_end),
  check ((pending_plan_id is null) = (pending_plan_effective_at is null)),
  check (pending_plan_id <> plan_id)
);

create table public.tenant_feature_flags (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  feature_key text not null check (btrim(feature_key) <> ''),
  source_type text not null check (source_type in ('plan','addon_recurring','trial')),
  plan_id uuid references public.saas_plans(id),
  unit_price_monthly_cents bigint not null default 0 check (unit_price_monthly_cents >= 0),
  is_active boolean not null default true,
  starts_at timestamptz not null default now(),
  expires_at timestamptz,
  unique (empresa_id,feature_key,source_type),
  check ((source_type='plan') = (plan_id is not null)),
  check (expires_at is null or starts_at < expires_at),
  check (source_type <> 'trial' or expires_at is not null)
);

create table public.tenant_wallets (
  empresa_id uuid primary key references public.empresas(id),
  sms_credits_cents bigint not null default 0 check (sms_credits_cents >= 0),
  whatsapp_credits_cents bigint not null default 0 check (whatsapp_credits_cents >= 0),
  reserved_credits_cents bigint not null default 0 check (reserved_credits_cents >= 0),
  auto_recharge_cfg jsonb not null default '{}'::jsonb check (jsonb_typeof(auto_recharge_cfg)='object'),
  updated_at timestamptz not null default now()
);
create table public.tenant_credit_reservations (
  empresa_id uuid not null references public.tenant_wallets(empresa_id),
  idempotency_key text not null check (btrim(idempotency_key) <> ''),
  cost_cents bigint not null check (cost_cents > 0),
  channel text not null check (channel in ('sms','whatsapp')),
  status text not null default 'reserved' check (status in ('reserved','committed','released')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (empresa_id,idempotency_key)
);
create index tenant_credit_reservations_expirar_039 on public.tenant_credit_reservations(empresa_id,expires_at)
  where status='reserved';

create table public.tenant_credit_topups (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  idempotency_key text not null check (btrim(idempotency_key) <> ''),
  channel text not null check (channel in ('sms','whatsapp')),
  amount_cents bigint not null check (amount_cents > 0),
  payment_method text not null check (payment_method in ('pix','card')),
  created_at timestamptz not null default now(),
  unique (empresa_id,idempotency_key)
);

create table public.saas_invoices (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  subscription_id uuid not null,
  period_start date not null,
  billing_key text not null default 'monthly' check (btrim(billing_key) <> ''),
  amount_cents bigint not null check (amount_cents >= 0),
  breakdown_json jsonb not null check (jsonb_typeof(breakdown_json)='object'),
  status text not null default 'open' check (status in ('open','past_due','paid')),
  created_at timestamptz not null default now(),
  unique (empresa_id,subscription_id,period_start,billing_key),
  foreign key (empresa_id,subscription_id) references public.tenant_subscriptions(empresa_id,id)
);
create table public.saas_dunning_events (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  subscription_id uuid not null,
  from_status text not null check (from_status in ('active','pending_payment','grace_period','restricted','suspended','canceled')),
  to_status text not null check (to_status in ('active','pending_payment','grace_period','restricted','suspended','canceled')),
  reason text not null check (btrim(reason) <> ''),
  event_id text check (btrim(event_id) <> ''),
  created_at timestamptz not null default now(),
  unique (empresa_id,event_id),
  foreign key (empresa_id,subscription_id) references public.tenant_subscriptions(empresa_id,id)
);
create index saas_dunning_historico_039 on public.saas_dunning_events(empresa_id,subscription_id,created_at,id);

-- A 038 já restringe stripe_b2b ao escopo de empresa (unidade_id nulo).
alter table public.payment_intents
  drop constraint payment_intents_origin_type_check,
  drop constraint payment_intents_check1,
  add column payment_method text check (payment_method in ('pix','card')),
  add constraint payment_intents_origem_039 check
    (origin_type in ('saas_billing','tenant_wallet_topup','order','appointment_deposit','b2c_subscription','wallet_topup')),
  add constraint payment_intents_escopo_origem_039 check
    ((provider='stripe_b2b') = (origin_type in ('saas_billing','tenant_wallet_topup'))),
  add constraint payment_intents_recarga_metodo_039 check
    ((origin_type = 'tenant_wallet_topup') = (payment_method is not null));

-- Falhas de efeitos são registradas após o rollback da inbox, preservando o retry.
create table public.saas_webhook_failures (
  empresa_id uuid not null references public.empresas(id),
  event_id text not null check (btrim(event_id) <> ''),
  created_at timestamptz not null default now(),
  primary key (empresa_id,event_id)
);

alter table public.saas_plans enable row level security;
create policy catalogo_ativo_039 on public.saas_plans for select to authenticated using (is_active and auth.uid() is not null);
revoke all on public.saas_plans from public,anon,authenticated,service_role;
grant select on public.saas_plans to service_role;
do $$
declare tabela text;
begin
  foreach tabela in array array['tenant_subscriptions','tenant_feature_flags','tenant_wallets','tenant_credit_reservations',
    'tenant_credit_topups','saas_invoices','saas_dunning_events','saas_webhook_failures']
  loop
    execute format('alter table public.%I enable row level security',tabela);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',tabela);
    execute format('create policy leitura_tenant_039 on public.%I for select to authenticated using (public.flow_escopo_permitido_038(empresa_id,null))',tabela);
    execute format('grant select,insert on public.%I to service_role',tabela);
  end loop;
end $$;
-- O backend insere o snapshot completo uma vez; somente estado de cobrança evolui.
grant update(status) on public.saas_invoices to service_role;
grant update(plan_id,provider_subscription_id,status,current_period_start,current_period_end,cancel_at_period_end,
    grace_until,overdue_since,last_provider_event_ts,pending_plan_id,pending_plan_effective_at,updated_at)
    on public.tenant_subscriptions to service_role;
grant update(plan_id,is_active,unit_price_monthly_cents,starts_at,expires_at) on public.tenant_feature_flags to service_role;
grant update(sms_credits_cents,whatsapp_credits_cents,reserved_credits_cents,auto_recharge_cfg,updated_at)
    on public.tenant_wallets to service_role;
grant update(status,updated_at) on public.tenant_credit_reservations to service_role;
create trigger historico_imutavel before update or delete or truncate on public.saas_dunning_events
  for each statement execute function public.flow_ledger_imutavel_038();
create trigger pedido_imutavel before update or delete or truncate on public.tenant_credit_topups
  for each statement execute function public.flow_ledger_imutavel_038();
commit;
