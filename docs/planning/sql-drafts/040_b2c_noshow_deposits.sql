-- DRAFT ONLY — D-124. Aplicação exclusivamente em PostgreSQL descartável.
begin;

alter table public.unidades add column pix_psp_account_id text unique check (btrim(pix_psp_account_id) <> '');

alter table public.clientes
  add column no_show_trust_level smallint not null default 0 check (no_show_trust_level between 0 and 3),
  add column no_show_rolling_count integer not null default 0 check (no_show_rolling_count >= 0),
  add column consecutive_attended_count integer not null default 0 check (consecutive_attended_count >= 0),
  add column cashback_frozen_until timestamptz,
  add column peak_priority_frozen_until timestamptz,
  add column no_show_rehabilitated_at timestamptz;

create table public.no_show_governance_policies (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  unidade_id uuid,
  rolling_window_days integer not null default 90 check (rolling_window_days > 0),
  free_cancel_cutoff_min integer not null default 120 check (free_cancel_cutoff_min >= 0),
  deposit_pct integer not null default 30 check (deposit_pct between 10 and 100),
  deposit_pix_ttl_min integer not null default 15 check (deposit_pix_ttl_min between 5 and 60),
  rehab_streak_required integer not null default 2 check (rehab_streak_required > 0),
  subscriber_penalty_mode text not null default 'freeze_peak_15d'
    check (subscriber_penalty_mode in ('freeze_peak_15d','consume_credit','none')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id)
);
create unique index noshow_politica_ativa_040
  on public.no_show_governance_policies(empresa_id,unidade_id) nulls not distinct where is_active;

alter table public.agendamentos
  add column unidade_id uuid,
  add column deposit_amount_required_cents bigint not null default 0 check (deposit_amount_required_cents >= 0),
  add column deposit_status text not null default 'none'
    check (deposit_status in ('none','pending','paid','applied_to_order','forfeited','refunded_on_time','late_payment_credited')),
  add column deposit_payment_intent_id uuid unique,
  add column deposit_expires_at timestamptz,
  add column deposit_booking_starts_at timestamptz,
  add column deposit_provider text check (deposit_provider in ('stripe_connect','pix_psp')),
  add column checkin_prompt_sent_at timestamptz,
  add column payment_channel text not null default 'pos_presential'
    check (payment_channel in ('app_prepaid','pos_presential')),
  add constraint agendamentos_unidade_040 foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id),
  add constraint agendamentos_intento_040 foreign key (empresa_id,unidade_id,deposit_payment_intent_id)
    references public.payment_intents(empresa_id,unidade_id,id),
  add constraint agendamentos_escopo_040 unique (empresa_id,unidade_id,id,cliente_id),
  add constraint agendamentos_sinal_040 check (
    (deposit_status='none' and deposit_amount_required_cents=0 and deposit_payment_intent_id is null
      and deposit_expires_at is null and deposit_provider is null)
    or (deposit_status<>'none' and unidade_id is not null and cliente_id is not null
      and deposit_amount_required_cents>0 and deposit_expires_at is not null and deposit_provider is not null
      and deposit_booking_starts_at is not null and deposit_expires_at <= deposit_booking_starts_at
      and (deposit_status='pending' or deposit_payment_intent_id is not null))
  );
create index agendamentos_expiracao_sinal_040 on public.agendamentos(empresa_id,unidade_id,deposit_expires_at,id)
  where deposit_status='pending' and status='agendado';

-- Enquanto o PIX estiver pendente, as rotas legadas podem cancelar a reserva.
-- Uma confirmação, remarcação ou checkout por essas rotas não pode substituir a liquidação.
create function public.agendamento_proteger_sinal_040() returns trigger language plpgsql as $$
begin
  if old.deposit_status <> 'none' and (
    tg_op='DELETE' or new.id is distinct from old.id or new.empresa_id is distinct from old.empresa_id
    or new.unidade_id is distinct from old.unidade_id or new.cliente_id is distinct from old.cliente_id
    or new.deposit_amount_required_cents is distinct from old.deposit_amount_required_cents
    or new.deposit_expires_at is distinct from old.deposit_expires_at
    or new.deposit_provider is distinct from old.deposit_provider
    or new.deposit_booking_starts_at is distinct from old.deposit_booking_starts_at
    or new.data is distinct from old.data or new.horario is distinct from old.horario
    or new.duracao_min is distinct from old.duracao_min or new.valor_centavos is distinct from old.valor_centavos
    or new.profissional_id is distinct from old.profissional_id or new.servico_id is distinct from old.servico_id
    or new.status='reagendado'
    or (old.deposit_payment_intent_id is not null and new.deposit_payment_intent_id is distinct from old.deposit_payment_intent_id)
    or (new.deposit_status is distinct from old.deposit_status and not (
      (old.deposit_status='pending' and (
        (new.deposit_status='paid' and old.status='agendado' and new.status='confirmado')
        or (new.deposit_status='late_payment_credited' and new.status='cancelado')))
      or (old.deposit_status='paid' and new.deposit_status in ('applied_to_order','forfeited','refunded_on_time'))
    ))
    or (old.deposit_status='pending' and (
      (new.status not in ('agendado','cancelado') and new.deposit_status<>'paid')
      or (old.status='cancelado' and new.status <> 'cancelado')
    ))
  ) then raise exception 'Agendamento com sinal exige fluxo de pagamento autorizado' using errcode='23514';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger proteger_sinal_040 before update or delete on public.agendamentos
  for each row execute function public.agendamento_proteger_sinal_040();

-- A inbox grava o estado do pagamento após aplicar os efeitos da agenda.
-- Verificar no commit permite a troca atômica e rejeita uma confirmação avulsa.
create function public.agendamento_validar_intento_040() returns trigger
language plpgsql set search_path=pg_catalog,public,pg_temp as $$
begin
  if new.deposit_payment_intent_id is not null and not exists (
    select 1 from public.payment_intents p
    where p.id=new.deposit_payment_intent_id and p.empresa_id=new.empresa_id and p.unidade_id=new.unidade_id
      and p.origin_type='appointment_deposit' and p.origin_id=new.id
      and p.provider=new.deposit_provider and p.amount_cents=new.deposit_amount_required_cents
      and (new.deposit_status='pending' or p.status='settled')
  ) then raise exception 'Sinal sem pagamento B2C correspondente' using errcode='23514';
  end if;
  return null;
end $$;
create constraint trigger validar_intento_040 after update or insert on public.agendamentos
  deferrable initially deferred for each row
  when (new.deposit_payment_intent_id is not null)
  execute function public.agendamento_validar_intento_040();

create table public.appointment_deposits_ledger (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  agendamento_id uuid not null,
  order_id uuid,
  cliente_id uuid not null,
  payment_intent_id uuid,
  amount_cents bigint not null check (amount_cents>0),
  tx_type text not null check (tx_type in ('pix_received','applied_checkout','forfeited_no_show',
    'refunded_on_time','late_payment_wallet_credit')),
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  unique (empresa_id,unidade_id,agendamento_id,tx_type),
  foreign key (empresa_id,unidade_id,agendamento_id,cliente_id)
    references public.agendamentos(empresa_id,unidade_id,id,cliente_id),
  foreign key (empresa_id,unidade_id,payment_intent_id)
    references public.payment_intents(empresa_id,unidade_id,id),
  foreign key (empresa_id,order_id) references public.comandos(empresa_id,id),
  check ((tx_type='applied_checkout') = (order_id is not null))
);

alter table public.assinatura_planos add constraint assinaturas_planos_escopo_040 unique (empresa_id,id);
create table public.client_b2c_subscriptions (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  cliente_id uuid not null,
  plan_id uuid not null,
  origin_unidade_id uuid not null,
  provider_subscription_id text,
  status text not null check (status in ('active','past_due','canceled')),
  current_period_end timestamptz,
  last_provider_event_ts bigint not null default 0 check (last_provider_event_ts >= 0),
  created_at timestamptz not null default now(),
  foreign key (empresa_id,cliente_id) references public.clientes(empresa_id,id),
  foreign key (empresa_id,plan_id) references public.assinatura_planos(empresa_id,id),
  foreign key (empresa_id,origin_unidade_id) references public.unidades(empresa_id,id),
  unique (empresa_id,origin_unidade_id,provider_subscription_id)
);
create index client_b2c_assinatura_ativa_040 on public.client_b2c_subscriptions(empresa_id,cliente_id,current_period_end)
  where status='active';

-- Uma evidência final por visita. O histórico permite contagem móvel e replay.
create table public.no_show_attendance_events (
  empresa_id uuid not null,
  unidade_id uuid not null,
  agendamento_id uuid primary key,
  cliente_id uuid not null,
  outcome text not null check (outcome in ('attended','canceled_on_time','canceled_late','no_show')),
  occurred_at timestamptz not null,
  foreign key (empresa_id,unidade_id,agendamento_id,cliente_id)
    references public.agendamentos(empresa_id,unidade_id,id,cliente_id)
);
create index no_show_attendance_cliente_040 on public.no_show_attendance_events(empresa_id,cliente_id,occurred_at);

-- As tabelas são escritas pelo backend. Funcões da 038 conferem associação ativa e filial.
do $$
declare tabela text; coluna text;
begin
  foreach tabela in array array['no_show_governance_policies','appointment_deposits_ledger',
    'client_b2c_subscriptions','no_show_attendance_events'] loop
    coluna := case when tabela='client_b2c_subscriptions' then 'origin_unidade_id' else 'unidade_id' end;
    execute format('alter table public.%I enable row level security',tabela);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role',tabela);
    execute format('create policy escopo_de_leitura_040 on public.%I for select to authenticated
      using (public.flow_escopo_permitido_038(empresa_id,%I))',tabela,coluna);
    execute format('grant select on public.%I to authenticated',tabela);
    execute format('grant select,insert on public.%I to service_role',tabela);
    if tabela in ('appointment_deposits_ledger','no_show_attendance_events') then
      execute format('create trigger historico_imutavel_040 before update or delete or truncate on public.%I
        for each statement execute function public.flow_ledger_imutavel_038()',tabela);
    else
      execute format('grant update on public.%I to service_role',tabela);
    end if;
  end loop;
end $$;

commit;
