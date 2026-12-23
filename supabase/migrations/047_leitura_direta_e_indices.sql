begin;
set local lock_timeout = '5s';

-- 1. Leitura direta: o cliente autenticado passa a depender só da API.
--    As policies escopo_de_leitura_040 permanecem e ficam inertes sem o grant.
revoke select on public.no_show_governance_policies, public.appointment_deposits_ledger,
  public.client_b2c_subscriptions, public.no_show_attendance_events from authenticated;

-- Falha fechada: um REVOKE pode não ter efeito se o privilégio vier de outra origem (PUBLIC, papel herdado, outro concedente).
do $$
declare tabela text;
begin
  foreach tabela in array array['no_show_governance_policies','appointment_deposits_ledger',
    'client_b2c_subscriptions','no_show_attendance_events'] loop
    if has_any_column_privilege('authenticated','public.'||tabela,'select')
      or has_any_column_privilege('anon','public.'||tabela,'select') then
      raise exception '047: leitura direta ainda permitida em %',tabela;
    end if;
    if not has_table_privilege('service_role','public.'||tabela,'select')
      or not has_table_privilege('service_role','public.'||tabela,'insert') then
      raise exception '047: service_role sem acesso a %',tabela;
    end if;
  end loop;
end $$;

-- 2. contarDesde (teto diário do link público) e eventosAgendaDesde (novos agendamentos online).
create index ix_agendamento_eventos_empresa_tipo_criado
  on public.agendamento_eventos (empresa_id, tipo, created_at desc);

-- 3. Caixa do dia e caixa por período.
create index ix_caixa_movimentos_empresa_data
  on public.caixa_movimentos (empresa_id, data);

commit;
