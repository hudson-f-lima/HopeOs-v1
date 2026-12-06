-- Rollback 041 (D-128) — reversão de schema antes de haver dados operacionais.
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
