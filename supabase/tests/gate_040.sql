-- Gate 040 (D-124) — fixtures revertidas ao final.
begin;
insert into public.empresas(id,nome) values
  ('40000000-0000-4000-8000-000000000001','Tenant A'),('40000000-0000-4000-8000-000000000002','Tenant B');
insert into public.unidades(id,empresa_id,nome) values
  ('40000000-0000-4000-8000-000000000011','40000000-0000-4000-8000-000000000001','A1'),
  ('40000000-0000-4000-8000-000000000012','40000000-0000-4000-8000-000000000001','A2'),
  ('40000000-0000-4000-8000-000000000021','40000000-0000-4000-8000-000000000002','B1');
insert into auth.users(id,email) values ('40000000-0000-4000-8000-000000000040','gate040@example.invalid');
insert into public.empresa_memberships(id,empresa_id,user_id,role) values
  ('40000000-0000-4000-8000-000000000041','40000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000040','recepcao');
insert into public.membership_units values
  ('40000000-0000-4000-8000-000000000041','40000000-0000-4000-8000-000000000011');
insert into public.no_show_governance_policies(empresa_id,unidade_id)
  select empresa_id,id from public.unidades where nome in ('A1','A2','B1');

do $$
declare
  empresa uuid := '40000000-0000-4000-8000-000000000001';
  unidade uuid := '40000000-0000-4000-8000-000000000011';
  cliente uuid := gen_random_uuid();
  agenda uuid := gen_random_uuid();
  tabela text;
begin
  foreach tabela in array array['no_show_governance_policies','appointment_deposits_ledger',
    'client_b2c_subscriptions','no_show_attendance_events'] loop
    if not (select relrowsecurity from pg_class where oid=to_regclass('public.'||tabela)) or
      has_table_privilege('anon','public.'||tabela,'select') or
      has_table_privilege('authenticated','public.'||tabela,'insert') then
      raise exception 'Permissões indevidas em %',tabela;
    end if;
  end loop;
  insert into public.clientes(id,empresa_id,nome) values (cliente,empresa,'Gate 040');
  begin
    update public.clientes set no_show_trust_level=-1 where id=cliente;
    raise exception 'Trust Score aceitou nível negativo';
  exception when check_violation then null; end;
  begin
    update public.clientes set no_show_trust_level=4 where id=cliente;
    raise exception 'Trust Score aceitou nível acima de N3';
  exception when check_violation then null; end;
  begin
    update public.no_show_governance_policies set deposit_pct=9 where unidade_id=unidade;
    raise exception 'Percentual de sinal aceitou valor abaixo da faixa';
  exception when check_violation then null; end;
  begin
    update public.no_show_governance_policies set deposit_pct=101 where unidade_id=unidade;
    raise exception 'Percentual de sinal aceitou valor acima da faixa';
  exception when check_violation then null; end;
  begin
    update public.no_show_governance_policies set deposit_pix_ttl_min=4 where unidade_id=unidade;
    raise exception 'TTL PIX aceitou valor abaixo da faixa';
  exception when check_violation then null; end;
  begin
    update public.no_show_governance_policies set deposit_pix_ttl_min=61 where unidade_id=unidade;
    raise exception 'TTL PIX aceitou valor acima da faixa';
  exception when check_violation then null; end;
  insert into public.agendamentos(id,empresa_id,unidade_id,cliente_id,data,horario,valor_centavos,
    deposit_amount_required_cents,deposit_status,deposit_expires_at,deposit_booking_starts_at,deposit_provider)
  values (agenda,empresa,unidade,cliente,'2030-01-01','10:00',10000,3000,'pending',
    '2030-01-01 12:15Z','2030-01-01 13:00Z','pix_psp');
  begin
    update public.agendamentos set status='confirmado' where id=agenda;
    raise exception 'Reserva pendente confirmada fora do pagamento';
  exception when check_violation then null; end;
  update public.agendamentos set status='cancelado' where id=agenda;
  begin
    update public.agendamentos set status='agendado' where id=agenda;
    raise exception 'Vaga expirada recuperada pelo fluxo legado';
  exception when check_violation then null; end;
  begin
    insert into public.appointment_deposits_ledger(empresa_id,unidade_id,agendamento_id,cliente_id,amount_cents,tx_type,idempotency_key)
      values (empresa,'40000000-0000-4000-8000-000000000012',agenda,cliente,3000,'late_payment_wallet_credit','gate-wrong-unit');
    raise exception 'Ledger aceitou filial incorreta';
  exception when foreign_key_violation then null; end;
  insert into public.appointment_deposits_ledger(empresa_id,unidade_id,agendamento_id,cliente_id,amount_cents,tx_type,idempotency_key)
    values (empresa,unidade,agenda,cliente,3000,'late_payment_wallet_credit','gate-040-deposit');
  begin
    -- Outro tipo evita que a unicidade por reserva/tipo esconda uma falha na chave idempotente.
    insert into public.appointment_deposits_ledger(empresa_id,unidade_id,agendamento_id,cliente_id,amount_cents,tx_type,idempotency_key)
      values (empresa,unidade,agenda,cliente,3000,'pix_received','gate-040-deposit');
    raise exception 'Ledger aceitou chave idempotente duplicada';
  exception when unique_violation then null; end;
  begin
    truncate table public.appointment_deposits_ledger;
    raise exception 'Ledger aceitou truncamento';
  exception when sqlstate '55000' then null; end;
end $$;

set local role authenticated;
do $$
declare tabela text;
begin
  -- 047: a API é a única via de leitura.
  foreach tabela in array array['no_show_governance_policies','appointment_deposits_ledger',
    'client_b2c_subscriptions','no_show_attendance_events'] loop
    begin
      execute format('select 1 from public.%I limit 1',tabela);
      raise exception 'authenticated ainda lê %',tabela;
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
-- As policies seguem corretas caso o grant volte (down da 047). Grant só nesta transação.
reset role;
grant select on public.no_show_governance_policies to authenticated;
set local role authenticated;
do $$ begin
  if exists(select from public.no_show_governance_policies) then raise exception 'Sessão sem JWT viu dados'; end if;
end $$;
select set_config('request.jwt.claim.sub','40000000-0000-4000-8000-000000000040',true);
do $$ begin
  if (select array_agg(unidade_id) from public.no_show_governance_policies)
    is distinct from array['40000000-0000-4000-8000-000000000011']::uuid[] then
    raise exception 'RLS não isolou empresa e filiais';
  end if;
end $$;
rollback;
