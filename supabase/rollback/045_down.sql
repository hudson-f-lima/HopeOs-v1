-- D-140 — rollback estrutural sem perda de dados. Nenhuma compensação é apagada.
begin;
lock table public.cash_flow_ledger, public.professional_settlement_batches,
  public.professional_wallet_ledger in access exclusive mode;
do $$
begin
  if exists (select from public.professional_wallet_ledger
    where tax_classification in ('payout', 'payout_reversal', 'opening_balance', 'tip_reversal')
      or settlement_batch_id is not null)
    or exists (select from public.professional_settlement_batches
      where status = 'reversed' or paid_at is not null
        or paid_by_user_id is not null or cash_flow_entry_id is not null)
  then
    raise exception '045: dados operacionais presentes; rollback recusado, requer reversão autorizada';
  end if;
end $$;

drop trigger settlement_batch_sem_truncate_045 on public.professional_settlement_batches;
drop trigger settlement_batch_preservar_045 on public.professional_settlement_batches;
drop function public.settlement_batch_preservar_045();
drop index public.uq_opening_balance_per_account;
drop index public.uq_payout_reversal_per_entry;
drop index public.uq_payout_per_batch;
alter table public.professional_wallet_ledger
  drop constraint professional_wallet_payment_shape_045,
  drop constraint professional_wallet_batch_scope_045,
  drop constraint professional_wallet_ledger_tax_classification_check,
  drop column settlement_batch_id,
  add constraint professional_wallet_ledger_tax_classification_check check (tax_classification in
    ('partner_quota', 'tip_exempt', 'indemnity_no_show', 'advance_offset', 'bonus'));

drop index public.uq_active_settlement_batch_period;
alter table public.professional_settlement_batches
  drop constraint excl_active_settlement_batch_period_045,
  drop constraint settlement_batch_cash_scope_045,
  drop constraint settlement_batch_cash_once_045,
  drop constraint settlement_batch_paid_by_045,
  drop constraint settlement_batch_payment_metadata_045,
  drop constraint settlement_batch_scope_045,
  drop constraint professional_settlement_batches_status_check,
  drop column paid_at,
  drop column paid_by_user_id,
  drop column cash_flow_entry_id,
  add constraint professional_settlement_batches_status_check check (status in ('draft', 'approved', 'paid'));
alter table public.cash_flow_ledger drop constraint cash_flow_scope_045;
-- btree_gist pertence à 042 e não é removida.
commit;
