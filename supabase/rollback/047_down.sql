begin;
set local lock_timeout = '5s';

drop index public.ix_caixa_movimentos_empresa_data;
drop index public.ix_agendamento_eventos_empresa_tipo_criado;

-- Restaura exatamente o grant da 040 para authenticated. As policies nunca saíram.
grant select on public.no_show_governance_policies, public.appointment_deposits_ledger,
  public.client_b2c_subscriptions, public.no_show_attendance_events to authenticated;

commit;
