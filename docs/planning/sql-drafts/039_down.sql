-- DRAFT ONLY — rollback D-123, somente em banco descartável.
begin;
lock table public.payment_intents, public.saas_plans, public.tenant_subscriptions, public.tenant_feature_flags,
  public.tenant_wallets, public.tenant_credit_reservations, public.tenant_credit_topups,
  public.saas_invoices, public.saas_dunning_events, public.saas_webhook_failures in access exclusive mode;
do $$
declare tabela text;
declare tem_dados boolean;
begin
  foreach tabela in array array['saas_plans','tenant_subscriptions','tenant_feature_flags','tenant_wallets',
    'tenant_credit_reservations','tenant_credit_topups','saas_invoices','saas_dunning_events','saas_webhook_failures']
  loop
    execute format('select exists(select 1 from public.%I)',tabela) into tem_dados;
    if tem_dados then raise exception 'Rollback 039 bloqueado: % contém dados',tabela; end if;
  end loop;
  if exists(select 1 from public.payment_intents where origin_type='tenant_wallet_topup') then
    raise exception 'Rollback 039 bloqueado: há pagamentos de recarga';
  end if;
end $$;
drop table public.saas_webhook_failures, public.saas_dunning_events, public.saas_invoices,
  public.tenant_credit_topups, public.tenant_credit_reservations, public.tenant_wallets,
  public.tenant_feature_flags, public.tenant_subscriptions, public.saas_plans;
alter table public.payment_intents
  drop constraint payment_intents_recarga_metodo_039,
  drop constraint payment_intents_escopo_origem_039,
  drop constraint payment_intents_origem_039,
  drop column payment_method,
  add constraint payment_intents_origin_type_check check
    (origin_type in ('saas_billing','order','appointment_deposit','b2c_subscription','wallet_topup')),
  add constraint payment_intents_check1 check ((provider='stripe_b2b') = (origin_type='saas_billing'));
commit;
