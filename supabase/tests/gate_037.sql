\set ON_ERROR_STOP 1
begin;

do $$
declare
  empresa uuid := gen_random_uuid();
  outra_empresa uuid := gen_random_uuid();
  unidade uuid := gen_random_uuid();
  profissional uuid := gen_random_uuid();
  servico uuid := gen_random_uuid();
  segundo_servico uuid := gen_random_uuid();
  mae uuid := gen_random_uuid();
  filha uuid := gen_random_uuid();
  telefone text := '5521980801234';
  etapa jsonb;
  evento jsonb := '{"tipo":"origem_link_publico","payload":{}}';
  reserva jsonb;
  auditoria jsonb;
begin
  insert into empresas(id,nome) values (empresa,'Gate 037'),(outra_empresa,'Outra empresa');
  insert into unidades(id,empresa_id,nome) values (unidade,empresa,'Unidade');
  insert into profissionais(id,empresa_id,nome) values (profissional,empresa,'Ana');
  insert into servicos(id,empresa_id,nome,valor_centavos,duracao_min)
    values (servico,empresa,'Corte',5000,30),(segundo_servico,empresa,'Barba',5000,30);
  etapa := jsonb_build_object('profissional_id',profissional,'servico_id',servico,
    'data','2030-02-10','horario','09:00','duracao_min',30,'valor_centavos',5000,'status','agendado');

  set local role service_role;
  reserva := agendamento_publico_criar_identidade(empresa,telefone,mae,
    '{"nome":"Maria Fernanda"}',etapa,evento);
  if (reserva->>'cliente_criado')::boolean is distinct from true
     or (reserva->>'cliente_id')::uuid is distinct from mae then
    raise exception '027 não criou cadastro e reserva';
  end if;

  reserva := agendamento_publico_atendimento_criar_identidade(empresa,telefone,filha,
    '{"nome":"Beatriz Souza"}','2030-02-10',
    jsonb_build_array(etapa || '{"horario":"10:00"}',etapa || jsonb_build_object('horario','11:00','servico_id',segundo_servico)),null,evento);
  if (reserva->>'cliente_criado')::boolean is distinct from true
     or (reserva->>'cliente_id')::uuid is distinct from filha then
    raise exception '031 não criou perfil familiar independente';
  end if;

  reserva := agendamento_publico_criar_identidade(empresa,telefone,gen_random_uuid(),
    '{"nome":"MARIA FERNANDA"}',etapa || '{"horario":"12:00"}',evento);
  if (reserva->>'cliente_criado')::boolean is distinct from false
     or (reserva->>'cliente_id')::uuid is distinct from mae then
    raise exception 'Mesmo nome não reutilizou o perfil';
  end if;

  if (select count(*) from clientes where empresa_id=empresa and ativo and shared_phone_family
      and ((id=mae and nome='Maria Fernanda') or (id=filha and nome='Beatriz Souza'))) <> 2
    or (select count(*) from agendamentos where empresa_id=empresa and cliente_id=mae) <> 2
    or (select count(*) from agendamentos where empresa_id=empresa and cliente_id=filha) <> 2 then
    raise exception 'Perfis ou históricos de reserva misturados';
  end if;

  begin
    perform agendamento_publico_criar_identidade(outra_empresa,telefone,mae,
      '{"nome":"Maria Fernanda"}',etapa,evento);
    raise exception 'Reserva aceitou cliente de outra empresa';
  exception when sqlstate 'HS422' then null;
  end;

  auditoria := clientes_mesclar(empresa,unidade,filha,mae,'revisao',null);
  if (select merged_into_client_id from clientes where id=filha) is distinct from mae
     or auditoria->>'empresa_id' is distinct from empresa::text then
    raise exception 'Mescla sem ponteiro ou auditoria';
  end if;
  begin
    perform clientes_desfazer_mescla(outra_empresa,unidade,(auditoria->>'id')::uuid);
    raise exception 'Reversão aceitou auditoria de outra empresa';
  exception when sqlstate 'HS404' then null;
  end;
  auditoria := clientes_desfazer_mescla(empresa,unidade,(auditoria->>'id')::uuid);
  if auditoria->>'undone_at' is null or
     (select merged_into_client_id from clientes where id=filha) is not null then
    raise exception 'Reversão não restaurou o perfil';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.client_merge_audit'::regclass)
    or has_table_privilege('anon','public.client_merge_audit','SELECT')
    or has_function_privilege('authenticated','public.clientes_mesclar(uuid,uuid,uuid,uuid,text,real)','EXECUTE') then
    raise exception 'Perímetro da auditoria exposto';
  end if;
end $$;

rollback;
