-- DRAFT ONLY — rollback da proposta D-122, somente ambiente descartável.
-- Com registros reais, aborta antes de apagar o histórico ou configuração.
begin;
lock table public.empresas,public.unidades,public.domain_events,public.webhook_inbox_events,
  public.payment_intents,public.tenant_credit_ledger,public.client_wallet_ledger,
  public.professional_wallet_ledger,public.cash_flow_ledger,public.reconciliation_ledger in access exclusive mode;
do $$
declare tabela text; tem_dados boolean;
begin
  foreach tabela in array array['payment_intents','webhook_inbox_events','domain_events','tenant_credit_ledger',
    'client_wallet_ledger','professional_wallet_ledger','cash_flow_ledger','reconciliation_ledger']
  loop
    execute format('select exists(select from public.%I)',tabela) into tem_dados;
    if tem_dados then raise exception 'Rollback bloqueado por dados em %',tabela; end if;
  end loop;
  if exists(select 1 from public.empresas where stripe_b2b_customer_id is not null)
     or exists(select 1 from public.unidades where stripe_connect_account_id is not null
                                      or stripe_charges_enabled or stripe_payouts_enabled) then
    raise exception 'Rollback bloqueado por configuração de provedor';
  end if;
end $$;
drop function public.outbox_finalizar(uuid,uuid,boolean,text),public.outbox_reservar(integer,integer);
drop table public.domain_events,public.webhook_inbox_events,public.tenant_credit_ledger,public.client_wallet_ledger,
  public.professional_wallet_ledger,public.cash_flow_ledger,public.reconciliation_ledger;
drop table public.payment_intents;
drop function public.flow_ledger_imutavel_038(),public.flow_escopo_permitido_038(uuid,uuid);
alter table public.comandos drop constraint comandos_empresa_id_id_038;
alter table public.agendamentos drop constraint agendamentos_empresa_id_id_038;
alter table public.profissionais drop constraint profissionais_empresa_id_id_038;
alter table public.empresas drop column stripe_b2b_customer_id;
alter table public.unidades drop column stripe_connect_account_id, drop column stripe_charges_enabled,drop column stripe_payouts_enabled;
commit;
