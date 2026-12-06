-- Rollback 040 (D-124) — reversão de schema antes de haver dados operacionais.
begin;
lock table public.agendamentos, public.clientes, public.appointment_deposits_ledger,
  public.client_b2c_subscriptions, public.no_show_attendance_events, public.no_show_governance_policies, public.unidades
  in access exclusive mode;
do $$
begin
  if exists (select from public.agendamentos where unidade_id is not null or deposit_status<>'none'
      or deposit_booking_starts_at is not null or checkin_prompt_sent_at is not null or payment_channel<>'pos_presential')
    or exists (select from public.clientes where no_show_trust_level<>0 or no_show_rolling_count<>0
      or consecutive_attended_count<>0 or cashback_frozen_until is not null
      or peak_priority_frozen_until is not null or no_show_rehabilitated_at is not null)
    or exists (select from public.unidades where pix_psp_account_id is not null)
    or exists (select from public.appointment_deposits_ledger)
    or exists (select from public.client_b2c_subscriptions)
    or exists (select from public.no_show_attendance_events)
    or exists (select from public.no_show_governance_policies)
  then raise exception '040: dados operacionais presentes, requer procedimento de reversão autorizado';
  end if;
end $$;

drop table public.no_show_attendance_events, public.client_b2c_subscriptions,
  public.appointment_deposits_ledger, public.no_show_governance_policies;
alter table public.assinatura_planos drop constraint assinaturas_planos_escopo_040;
drop trigger validar_intento_040 on public.agendamentos;
drop function public.agendamento_validar_intento_040();
drop trigger proteger_sinal_040 on public.agendamentos;
drop function public.agendamento_proteger_sinal_040();
alter table public.agendamentos drop column unidade_id, drop column deposit_amount_required_cents,
  drop column deposit_status, drop column deposit_payment_intent_id, drop column deposit_expires_at,
  drop column deposit_booking_starts_at,
  drop column deposit_provider, drop column checkin_prompt_sent_at, drop column payment_channel;
alter table public.clientes drop column no_show_trust_level, drop column no_show_rolling_count,
  drop column consecutive_attended_count, drop column cashback_frozen_until,
  drop column peak_priority_frozen_until, drop column no_show_rehabilitated_at;
alter table public.unidades drop column pix_psp_account_id;
commit;
