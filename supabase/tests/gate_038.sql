-- Gate 038 (D-122). Fixtures e privilégios temporários são revertidos no fim.
begin;
insert into public.empresas(id,nome) values ('00000000-0000-4000-a000-0000000000aa','tenant A'),('00000000-0000-4000-a000-0000000000bb','tenant B');
insert into public.unidades(id,empresa_id,nome) values
 ('00000000-0000-4000-a000-0000000000a1','00000000-0000-4000-a000-0000000000aa','A1'),
 ('00000000-0000-4000-a000-0000000000a2','00000000-0000-4000-a000-0000000000aa','A2'),
 ('00000000-0000-4000-a000-0000000000b1','00000000-0000-4000-a000-0000000000bb','B1');
insert into auth.users(id,email) values ('00000000-0000-4000-a000-0000000000d1','worker@example.invalid');
insert into public.empresa_memberships(id,empresa_id,user_id,role) values
 ('00000000-0000-4000-a000-0000000000ca','00000000-0000-4000-a000-0000000000aa','00000000-0000-4000-a000-0000000000d1','recepcao');
insert into public.membership_units values ('00000000-0000-4000-a000-0000000000ca','00000000-0000-4000-a000-0000000000a1');
insert into public.tenant_credit_ledger(empresa_id,unidade_id,channel,tx_type,amount_cents,unit_cost_snapshot_cents,reference_id,idempotency_key)
 select empresa_id,id,'whatsapp','credit',100,1,'teste',id::text from public.unidades where nome in ('A1','A2','B1');
do $$
declare t text; operacao text; fk record;
begin
  foreach t in array array['tenant_credit_ledger','client_wallet_ledger','professional_wallet_ledger','cash_flow_ledger','reconciliation_ledger'] loop
    foreach operacao in array array['update public.%I set id=id where false','delete from public.%I where false','truncate table public.%I'] loop
      begin
        -- FKs novas (045) não podem mascarar o trigger esperado com 0A000.
        -- DDL só nesta subtransação; o 55000 restaura cada FK antes de continuar.
        if operacao = 'truncate table public.%I' then
          for fk in select conrelid::regclass as tabela, conname from pg_constraint
            where contype='f' and confrelid=to_regclass('public.'||t)
              and conrelid<>confrelid
          loop
            execute format('alter table %s drop constraint %I',fk.tabela,fk.conname);
          end loop;
        end if;
        execute format(operacao,t); raise exception 'Operação aceita: % em %',operacao,t;
      exception when sqlstate '55000' then null; end;
    end loop;
  end loop;
  begin
    insert into public.tenant_credit_ledger(empresa_id,unidade_id,channel,tx_type,amount_cents,unit_cost_snapshot_cents,reference_id,idempotency_key)
    values ('00000000-0000-4000-a000-0000000000bb','00000000-0000-4000-a000-0000000000a1','sms','credit',100,1,'teste','mistura');
    raise exception 'Mistura aceita';
  exception when foreign_key_violation then null; end;
end $$;
do $$
declare t text; intent_id uuid; conta text := 'acct_gate_038';
begin
  foreach t in array array['payment_intents','webhook_inbox_events','domain_events','tenant_credit_ledger',
                           'client_wallet_ledger','professional_wallet_ledger','cash_flow_ledger','reconciliation_ledger'] loop
    if not (select relrowsecurity from pg_class where oid=to_regclass('public.'||t)) then
      raise exception 'RLS ausente em %',t;
    end if;
  end loop;
  insert into public.payment_intents(empresa_id,unidade_id,provider,provider_account_id,origin_type,origin_id,amount_cents,idempotency_key)
    values ('00000000-0000-4000-a000-0000000000aa','00000000-0000-4000-a000-0000000000a1',
       'stripe_connect',conta,'order',gen_random_uuid(),1000,'gate-038-intent') returning id into intent_id;
  begin
    insert into public.payment_intents(empresa_id,unidade_id,provider,provider_account_id,origin_type,origin_id,amount_cents,idempotency_key)
      select empresa_id,unidade_id,provider,provider_account_id,origin_type,origin_id,amount_cents,idempotency_key
      from public.payment_intents where id=intent_id;
    raise exception 'Chave idempotente de pagamento duplicada';
  exception when unique_violation then null; end;
  insert into public.webhook_inbox_events(event_id,provider_event_id,provider_account_id,empresa_id,unidade_id,provider,account_scope,event_type,event_created_at,payload_json)
    values ('gate-038-event','evt_038',conta,'00000000-0000-4000-a000-0000000000aa',
      '00000000-0000-4000-a000-0000000000a1','stripe_connect','connect','payment.updated',100,'{}');
  begin
    insert into public.webhook_inbox_events(event_id,provider_event_id,provider_account_id,empresa_id,unidade_id,provider,account_scope,event_type,event_created_at,payload_json)
      select event_id,'evt_diferente',provider_account_id,empresa_id,unidade_id,provider,account_scope,event_type,event_created_at,payload_json
      from public.webhook_inbox_events where event_id='gate-038-event';
    raise exception 'PK do webhook duplicada';
  exception when unique_violation then null; end;
end $$;
-- As tabelas estão fechadas por padrão; conceder leitura temporária para exercitar a policy.
grant select on public.tenant_credit_ledger to authenticated;
set local role authenticated;
do $$ begin if exists(select 1 from public.tenant_credit_ledger) then raise exception 'Sem JWT viu dados'; end if; end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-a000-0000000000d1',true);
do $$
begin
  if (select array_agg(unidade_id::text) from public.tenant_credit_ledger) is distinct from array['00000000-0000-4000-a000-0000000000a1'] then
    raise exception 'RLS por unidade ou empresa falhou'; end if;
  begin perform * from public.outbox_reservar(1,1); raise exception 'Worker autorizado erroneamente';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
insert into public.domain_events(empresa_id,event_type,aggregate_type,aggregate_id,payload_json,idempotency_key)
 values ('00000000-0000-4000-a000-0000000000aa','confirmado','pagamento',gen_random_uuid(),'{}','worker');
do $$
declare ev public.domain_events%rowtype; antigo uuid;
begin
  select * into strict ev from public.outbox_reservar(20,60);
  if ev.attempts<>1 or ev.status<>'processing' then raise exception 'reserva'; end if;
  if exists(select from public.outbox_reservar(20,60)) then raise exception 'claim duplicado'; end if;
  if public.outbox_finalizar(ev.id,gen_random_uuid(),true) then raise exception 'fencing'; end if;
  if not public.outbox_finalizar(ev.id,ev.claim_token,false,'sensitive message') then raise exception 'retry'; end if;
  select * into ev from public.domain_events where id=ev.id;
  if ev.status<>'pending' or ev.last_error<>'HANDLER_FAILED' or ev.next_attempt_at < clock_timestamp()+interval '59 seconds' then
    raise exception 'retry sem atraso ou vazamento'; end if;
  for i in 2..5 loop
    update public.domain_events set next_attempt_at=clock_timestamp()-interval '1 second',claimed_until=case when status='processing' then clock_timestamp()-interval '1 second' end where id=ev.id;
    antigo := ev.claim_token;
    select * into strict ev from public.outbox_reservar(20,60);
    if ev.attempts<>i or ev.claim_token is not distinct from antigo then raise exception 'reclaim inválido'; end if;
  end loop;
  update public.domain_events set claimed_until=clock_timestamp()-interval '1 second' where id=ev.id;
  if exists(select from public.outbox_reservar(20,60)) then raise exception '6a tentativa'; end if;
  if (select status from public.domain_events where id=ev.id)<>'dead_letter' then raise exception 'dead letter'; end if;
end $$;
rollback;
