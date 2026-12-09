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
