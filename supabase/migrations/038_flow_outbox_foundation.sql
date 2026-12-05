-- Migration 038 — Fundação financeira e entrega de eventos (D-122).
-- Pré-requisito: fundação física até 037. Executar como transação.
begin;
alter table public.empresas add column stripe_b2b_customer_id text unique
  check (btrim(stripe_b2b_customer_id) <> '');
alter table public.unidades
  add column stripe_connect_account_id text unique check (btrim(stripe_connect_account_id) <> ''),
  add column stripe_charges_enabled boolean not null default false,
  add column stripe_payouts_enabled boolean not null default false;

-- FKs compostas impedem misturar referências mesmo no backend com BYPASSRLS.
-- As chaves de unidades/clientes já existem na 037.
alter table public.comandos add constraint comandos_empresa_id_id_038 unique (empresa_id,id);
alter table public.agendamentos add constraint agendamentos_empresa_id_id_038 unique (empresa_id,id);
alter table public.profissionais add constraint profissionais_empresa_id_id_038 unique (empresa_id,id);

create table public.payment_intents (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  unidade_id uuid,
  provider text not null check (provider in ('stripe_b2b','stripe_connect','pix_psp')),
  provider_account_id text not null check (btrim(provider_account_id) <> ''),
  provider_intent_id text check (btrim(provider_intent_id) <> ''),
  origin_type text not null check (origin_type in
    ('saas_billing','order','appointment_deposit','b2c_subscription','wallet_topup')),
  origin_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  fee_cents bigint not null default 0 check (fee_cents >= 0),
  net_cents bigint not null default 0 check (net_cents >= 0),
  status text not null default 'created' check (status in
    ('created','authorized','confirmed','settled','refunded','disputed','failed')),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  last_provider_event_ts bigint not null default 0 check (last_provider_event_ts >= 0),
  created_at timestamptz not null default now(),
  check ((provider='stripe_b2b') = (unidade_id is null)),
  check ((provider='stripe_b2b') = (origin_type='saas_billing')),
  unique (empresa_id,unidade_id,id),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id)
);
create unique index payment_intents_provider_id_038
  on public.payment_intents(provider,provider_account_id,provider_intent_id) where provider_intent_id is not null;

create table public.webhook_inbox_events (
  event_id text primary key check (btrim(event_id) <> ''),
  empresa_id uuid not null references public.empresas(id),
  unidade_id uuid,
  provider text not null check (provider in ('stripe_b2b','stripe_connect','pix_psp')),
  account_scope text not null,
  provider_event_id text not null check (btrim(provider_event_id) <> ''),
  provider_account_id text not null check (btrim(provider_account_id) <> ''),
  check ((provider,account_scope) in (('stripe_b2b','platform'),('stripe_connect','connect'),('pix_psp','pix'))),
  unique (provider,provider_account_id,provider_event_id),
  event_type text not null check (btrim(event_type) <> ''),
  event_created_at bigint not null check (event_created_at >= 0),
  payload_json jsonb not null check (jsonb_typeof(payload_json)='object'),
  status text not null default 'received' check (status in
    ('received','processed','ignored_out_of_order','ignored_transition')),
  processed_at timestamptz,
  check ((provider='stripe_b2b') = (unidade_id is null)),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id)
);

create table public.tenant_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  unidade_id uuid,
  channel text not null check (btrim(channel) <> ''),
  tx_type text not null check (btrim(tx_type) <> ''),
  amount_cents bigint not null,
  unit_cost_snapshot_cents bigint not null check (unit_cost_snapshot_cents >= 0),
  reference_id text not null,
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id)
);
create index tenant_credit_conta_038 on public.tenant_credit_ledger(empresa_id,unidade_id,channel,created_at,id);

create table public.client_wallet_ledger (
  lot_sequence bigint generated always as identity,
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  cliente_id uuid not null,
  order_id uuid,
  agendamento_id uuid,
  reference_ledger_id uuid,
  tx_type text not null check (btrim(tx_type) <> ''),
  bucket_type text not null check (bucket_type in ('cashback_expiring','free_credit_non_expiring','debt_ledger')),
  amount_cents bigint not null,
  balance_after_cents bigint not null,
  expires_at timestamptz,
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  check ((bucket_type='cashback_expiring') = (expires_at is not null)),
  check (reference_ledger_id is null or reference_ledger_id <> id),
  unique (empresa_id,unidade_id,cliente_id,id),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id),
  foreign key (empresa_id,cliente_id) references public.clientes(empresa_id,id),
  foreign key (empresa_id,order_id) references public.comandos(empresa_id,id),
  foreign key (empresa_id,agendamento_id) references public.agendamentos(empresa_id,id),
  foreign key (empresa_id,unidade_id,cliente_id,reference_ledger_id) references public.client_wallet_ledger(empresa_id,unidade_id,cliente_id,id)
);
create index client_wallet_lotes_038 on public.client_wallet_ledger(empresa_id,unidade_id,cliente_id,expires_at,created_at,lot_sequence);

create table public.professional_wallet_ledger (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  professional_id uuid not null,
  source_type text not null check (btrim(source_type) <> ''),
  source_id text not null,
  reference_ledger_id uuid,
  gross_cents bigint not null,
  gateway_fee_cents bigint not null,
  supply_cost_cents bigint not null,
  net_cents bigint not null,
  balance_after_cents bigint not null,
  status text not null check (btrim(status) <> ''),
  tax_classification text not null check (tax_classification in
    ('partner_quota','tip_exempt','indemnity_no_show','advance_offset','bonus')),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  check (reference_ledger_id is null or reference_ledger_id <> id),
  unique (empresa_id,unidade_id,professional_id,id),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id),
  foreign key (empresa_id,professional_id) references public.profissionais(empresa_id,id),
  foreign key (empresa_id,unidade_id,professional_id,reference_ledger_id)
    references public.professional_wallet_ledger(empresa_id,unidade_id,professional_id,id)
);
create index professional_wallet_conta_038 on public.professional_wallet_ledger(empresa_id,unidade_id,professional_id,created_at,id);

create table public.cash_flow_ledger (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  payment_intent_id uuid,
  order_id uuid,
  settlement_date date not null,
  direction text not null check (direction in ('inflow','outflow')),
  gross_cents bigint not null check (gross_cents >= 0),
  mdr_fee_cents bigint not null check (mdr_fee_cents >= 0),
  net_cents bigint not null check (net_cents >= 0),
  status text not null check (status in ('scheduled','settled','reconciled')),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id),
  foreign key (empresa_id,unidade_id,payment_intent_id) references public.payment_intents(empresa_id,unidade_id,id),
  foreign key (empresa_id,order_id) references public.comandos(empresa_id,id)
);
create index cash_flow_data_038 on public.cash_flow_ledger(empresa_id,unidade_id,settlement_date);

create table public.reconciliation_ledger (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  payment_intent_id uuid,
  order_id uuid,
  expected_cents bigint not null,
  settled_cents bigint not null,
  divergence_cents bigint not null,
  status text not null check (status in ('matched','divergence_open','resolved')),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_at timestamptz not null default now(),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id),
  foreign key (empresa_id,unidade_id,payment_intent_id) references public.payment_intents(empresa_id,unidade_id,id),
  foreign key (empresa_id,order_id) references public.comandos(empresa_id,id)
);

create table public.domain_events (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  unidade_id uuid,
  event_type text not null check (btrim(event_type) <> ''),
  aggregate_type text not null check (btrim(aggregate_type) <> ''),
  aggregate_id uuid not null,
  payload_json jsonb not null check (jsonb_typeof(payload_json) = 'object'),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  status text not null default 'pending' check (status in ('pending','processing','dispatched','dead_letter')),
  attempts integer not null default 0 check (attempts between 0 and 5),
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  claim_token uuid,
  claimed_until timestamptz,
  dispatched_at timestamptz,
  check ((status='processing') = (claim_token is not null)),
  check ((status='processing') = (claimed_until is not null)),
  check ((status='dispatched') = (dispatched_at is not null)),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id)
);
create index outbox_pendentes_038 on public.domain_events(next_attempt_at,created_at,id) where status='pending';
create index outbox_leases_038 on public.domain_events(claimed_until,id) where status='processing';

-- A membership é sempre lida no servidor. Apenas admin/gestor vê a frente de toda a
-- empresa; os demais precisam de associação à unidade exata. Sem JWT nada é visível.
create function public.flow_escopo_permitido_038(p_empresa_id uuid,p_unidade_id uuid)
returns boolean language sql stable security definer set search_path=pg_catalog, pg_temp as $$
  select exists (
    select 1 from public.empresa_memberships m join public.app_users a on a.id=m.user_id and a.ativo
    where m.empresa_id=p_empresa_id and m.user_id=auth.uid() and m.status='ativo'
      and (p_unidade_id is null or exists (select 1 from public.unidades u
           where u.empresa_id=m.empresa_id and u.id=p_unidade_id and u.ativo))
      and (m.role in ('admin','gestor') or (p_unidade_id is not null and exists (
        select 1 from public.membership_units mu where mu.membership_id=m.id and mu.unit_id=p_unidade_id)))
  );
$$;
revoke all on function public.flow_escopo_permitido_038(uuid,uuid) from public, anon;
grant execute on function public.flow_escopo_permitido_038(uuid,uuid) to authenticated;

create function public.flow_ledger_imutavel_038() returns trigger language plpgsql as $$
begin
  raise exception 'Ledger imutável (D-013); corrija com novo lançamento' using errcode='55000';
end $$;

do $$
declare tabela text;
begin
  foreach tabela in array array['payment_intents','webhook_inbox_events','domain_events','tenant_credit_ledger',
    'client_wallet_ledger','professional_wallet_ledger','cash_flow_ledger','reconciliation_ledger']
  loop
    execute format('alter table public.%I enable row level security',tabela);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role',tabela);
    execute format('create policy escopo_de_leitura on public.%I for select to authenticated using (public.flow_escopo_permitido_038(empresa_id,unidade_id))',tabela);
    execute format('grant select,insert on public.%I to service_role',tabela);
    if tabela like '%ledger' then
      execute format('create trigger historico_imutavel before update or delete or truncate on public.%I for each statement execute function public.flow_ledger_imutavel_038()',tabela);
    end if;
  end loop;
end $$;
grant update(provider_intent_id,status,fee_cents,net_cents,last_provider_event_ts) on public.payment_intents to service_role;
grant update(status,processed_at) on public.webhook_inbox_events to service_role;

-- O worker recebe somente eventos efetivamente reservados por esta chamada.
create function public.outbox_reservar(p_limite integer default 20,p_lease_segundos integer default 60)
returns setof public.domain_events language plpgsql security definer set search_path=pg_catalog, pg_temp as $$
declare instante timestamptz := clock_timestamp();
begin
  if p_limite is null or p_limite not between 1 and 100 or
     p_lease_segundos is null or p_lease_segundos not between 1 and 3600 then
    raise exception 'Limite ou duração de lease inválido' using errcode='22023';
  end if;
  with expirados as (
    select id from public.domain_events where status='processing' and claimed_until<=instante and attempts=5
    order by claimed_until,id limit p_limite for update skip locked
  )
  update public.domain_events d set status='dead_letter',claim_token=null,claimed_until=null,last_error='LEASE_EXPIRED'
    from expirados e where e.id=d.id;
  return query
  with prontos as (
    select id from public.domain_events
     where attempts<5 and ((status='pending' and next_attempt_at<=instante) or (status='processing' and claimed_until<=instante))
     order by next_attempt_at,created_at,id limit p_limite for update skip locked
  )
  update public.domain_events d set status='processing', attempts=d.attempts+1,
    claim_token=gen_random_uuid(),claimed_until=instante+make_interval(secs=>p_lease_segundos)
    from prontos p where d.id=p.id returning d.*;
end $$;
create function public.outbox_finalizar(p_id uuid,p_lease_id uuid,p_sucesso boolean,p_erro text default null)
returns boolean language plpgsql security definer set search_path=pg_catalog, pg_temp as $$
declare instante timestamptz;
begin
  if p_sucesso is null then raise exception 'Resultado obrigatório' using errcode='22023'; end if;
  -- Conferir TTL após obter o lock da linha, inclusive se um finalizador precisou esperar.
  perform 1 from public.domain_events where id=p_id and status='processing' and claim_token=p_lease_id for update;
  if not found then return false; end if;
  instante := clock_timestamp();
  update public.domain_events set status=case when p_sucesso then 'dispatched'
         when attempts>=5 then 'dead_letter' else 'pending' end,
    dispatched_at=case when p_sucesso then instante end,
    last_error=case when p_sucesso then null when p_erro='HANDLER_NOT_FOUND' then 'HANDLER_NOT_FOUND' else 'HANDLER_FAILED' end,
    next_attempt_at=case when not p_sucesso and attempts<5
         then instante + interval '1 minute' * (1 << (attempts-1)) else next_attempt_at end,
    claim_token=null,claimed_until=null
    where id=p_id and claim_token=p_lease_id and claimed_until>instante;
  return found;
end $$;
revoke all on function public.outbox_reservar(integer,integer),public.outbox_finalizar(uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.outbox_reservar(integer,integer),public.outbox_finalizar(uuid,uuid,boolean,text) to service_role;
commit;
