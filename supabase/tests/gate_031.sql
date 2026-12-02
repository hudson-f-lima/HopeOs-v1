-- Gate SQL da migration 031 (múltiplos serviços no App Cliente, D-115). Transação desfeita no final.
\set ON_ERROR_STOP 1
begin;
set local client_min_messages = warning;

insert into empresas (id, nome, buffer_min) values
  ('e3100000-0000-4000-8000-00000000000a', 'Empresa A 031', 10),
  ('e3100000-0000-4000-8000-00000000000b', 'Empresa B 031', 0);
insert into profissionais (id, empresa_id, nome, ativo) values
  ('a3100000-0000-4000-8000-0000000000a1', 'e3100000-0000-4000-8000-00000000000a', 'Ana', true),
  ('a3100000-0000-4000-8000-0000000000a2', 'e3100000-0000-4000-8000-00000000000a', 'Bruno', true),
  ('a3100000-0000-4000-8000-0000000000a9', 'e3100000-0000-4000-8000-00000000000a', 'Inativo', false),
  ('a3100000-0000-4000-8000-0000000000b1', 'e3100000-0000-4000-8000-00000000000b', 'Prof B', true);
insert into servicos (id, empresa_id, nome, valor_centavos, duracao_min, ativo) values
  ('b3100000-0000-4000-8000-0000000000a1', 'e3100000-0000-4000-8000-00000000000a', 'Corte', 6000, 45, true),
  ('b3100000-0000-4000-8000-0000000000a2', 'e3100000-0000-4000-8000-00000000000a', 'Barba', 4000, 30, true),
  ('b3100000-0000-4000-8000-0000000000a3', 'e3100000-0000-4000-8000-00000000000a', 'Sobrancelha', 2500, 15, true),
  ('b3100000-0000-4000-8000-0000000000a4', 'e3100000-0000-4000-8000-00000000000a', 'Hidratacao', 5000, 30, true),
  ('b3100000-0000-4000-8000-0000000000a5', 'e3100000-0000-4000-8000-00000000000a', 'Quinto', 3000, 20, true),
  ('b3100000-0000-4000-8000-0000000000b1', 'e3100000-0000-4000-8000-00000000000b', 'Servico B', 5000, 30, true);
insert into clientes (id, empresa_id, nome, whatsapp, ativo) values
  ('c3100000-0000-4000-8000-0000000000b1', 'e3100000-0000-4000-8000-00000000000b', 'Cliente B', '5511988880000', true);

create function pg_temp.criar_visita(p_numero text, p_etapas jsonb, p_disp bigint default null, p_cli uuid default null)
returns jsonb language plpgsql as $$
begin
  return agendamento_publico_atendimento_criar(
    'e3100000-0000-4000-8000-00000000000a', p_numero, p_cli,
    jsonb_build_object('nome', 'Cliente Multi', 'observacoes', 'Cadastro pelo link de agendamento online'),
    '2030-05-10'::date, p_etapas, p_disp,
    jsonb_build_object('tipo', 'origem_link_publico', 'payload', jsonb_build_object('origem', 'link_publico', 'dedup', 'novo'))
  );
exception when others then
  return to_jsonb('ERRO ' || sqlstate || ' ' || sqlerrm);
end $$;

-- 1. Caminho feliz: 2 etapas com a mesma profissional sem buffer interno (09:00-09:45 + 09:45-10:15).
do $$
declare
  r jsonb;
  v_grupo uuid;
  v_prim uuid;
  v_cli uuid;
begin
  r := pg_temp.criar_visita('5511977770001', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a1', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '09:00', 'duracao_min', 45, 'valor_centavos', 6000),
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a1', 'servico_id', 'b3100000-0000-4000-8000-0000000000a2', 'horario', '09:45', 'duracao_min', 30, 'valor_centavos', 4000)
  ), 0);
  if jsonb_typeof(r) <> 'object' or (r->>'cliente_criado')::boolean is not true then
    raise exception 'gate_031 bloco 1: falha na criacao (%)', r;
  end if;
  v_grupo := (r->>'grupo_id')::uuid;
  v_prim := (r->>'primeiro_agendamento_id')::uuid;
  v_cli := (r->>'cliente_id')::uuid;
  if (select count(*) from agendamentos where empresa_id = 'e3100000-0000-4000-8000-00000000000a' and grupo_id = v_grupo and cliente_id = v_cli) <> 2 then
    raise exception 'gate_031 bloco 1: esperado 2 etapas no grupo';
  end if;
  if (select count(*) from agendamento_eventos where empresa_id = 'e3100000-0000-4000-8000-00000000000a' and agendamento_id = v_prim and tipo = 'origem_link_publico' and (payload->>'etapas_count')::int = 2) <> 1 then
    raise exception 'gate_031 bloco 1: esperado 1 evento na etapa 1 com etapas_count=2';
  end if;
end $$;

-- 2. Conflito na 2a etapa (respeitando buffer_min = 10 com outro grupo): HS409, zero etapa e zero cliente orfao.
do $$
declare r jsonb;
begin
  r := pg_temp.criar_visita('5511977770002', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '09:30', 'duracao_min', 45, 'valor_centavos', 6000),
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a1', 'servico_id', 'b3100000-0000-4000-8000-0000000000a2', 'horario', '10:15', 'duracao_min', 30, 'valor_centavos', 4000)
  ), 0);
  if r::text not like '%HS409%' then
    raise exception 'gate_031 bloco 2: conflito de buffer nao detectado (%)', r;
  end if;
  if exists (select 1 from clientes where empresa_id = 'e3100000-0000-4000-8000-00000000000a' and whatsapp = '5511977770002') then
    raise exception 'gate_031 bloco 2: sobrou cliente orfao';
  end if;
  if exists (select 1 from agendamentos where empresa_id = 'e3100000-0000-4000-8000-00000000000a' and profissional_id = 'a3100000-0000-4000-8000-0000000000a2') then
    raise exception 'gate_031 bloco 2: gravou 1a etapa apesar do conflito na 2a';
  end if;
end $$;

-- 3. Validacoes negativas: >4 etapas, servico duplicado, tenant cruzado (profissional/servico/cliente de B), profissional inativo.
do $$
declare r jsonb;
begin
  -- 5 etapas
  r := pg_temp.criar_visita('5511977770003', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '09:00', 'duracao_min', 30),
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a2', 'horario', '09:30', 'duracao_min', 30),
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a3', 'horario', '10:00', 'duracao_min', 15),
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a4', 'horario', '10:15', 'duracao_min', 30),
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a5', 'horario', '10:45', 'duracao_min', 20)
  ));
  if r::text not like '%P0001%1 a 4 etapas%' then raise exception 'gate_031 bloco 3: 5 etapas aceitas (%)', r; end if;

  -- Servico duplicado
  r := pg_temp.criar_visita('5511977770003', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '11:00', 'duracao_min', 30),
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '11:30', 'duracao_min', 30)
  ));
  if r::text not like '%P0001%servico duplicado%' then raise exception 'gate_031 bloco 3: servico duplicado aceito (%)', r; end if;

  -- Servico de outra empresa
  r := pg_temp.criar_visita('5511977770003', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000b1', 'horario', '11:00', 'duracao_min', 30)
  ));
  if r::text not like '%P0001%servico invalido%' then raise exception 'gate_031 bloco 3: servico de B aceito (%)', r; end if;

  -- Profissional inativo
  r := pg_temp.criar_visita('5511977770003', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a9', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '11:00', 'duracao_min', 30)
  ));
  if r::text not like '%P0001%profissional invalido%' then raise exception 'gate_031 bloco 3: prof inativo aceito (%)', r; end if;

  -- Cliente de outra empresa
  r := pg_temp.criar_visita('5511977770003', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '11:00', 'duracao_min', 30)
  ), null, 'c3100000-0000-4000-8000-0000000000b1');
  if r::text not like '%P0001%cliente nao encontrado%' then raise exception 'gate_031 bloco 3: cliente de B aceito (%)', r; end if;
end $$;

-- 4. Escala mudou (026): HS412 sem gravar nada.
insert into app_users (id, email, nome) values ('c3100000-0000-4000-8000-0000000000f1', 'gate031@t', 'Gate031');
insert into disponibilidade_eventos (empresa_id, actor_id, acao, profissional_id)
  values ('e3100000-0000-4000-8000-00000000000a', 'c3100000-0000-4000-8000-0000000000f1', 'excecao_criar', 'a3100000-0000-4000-8000-0000000000a1');
do $$
declare r jsonb;
begin
  r := pg_temp.criar_visita('5511977770004', jsonb_build_array(
    jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a2', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '11:00', 'duracao_min', 30)
  ), 0);
  if r::text not like '%HS412%' then raise exception 'gate_031 bloco 4: disp_versao velha aceita (%)', r; end if;
  if exists (select 1 from clientes where empresa_id = 'e3100000-0000-4000-8000-00000000000a' and whatsapp = '5511977770004') then
    raise exception 'gate_031 bloco 4: sobrou cliente apos HS412';
  end if;
end $$;

-- 5. Confirmar, remarcar (movendo acesso atomicamente) e cancelar grupo; falha parcial bloqueada (HS410).
do $$
declare
  v_grupo uuid;
  v_prim uuid;
  v_acesso uuid;
  v_versao bigint;
  r jsonb;
  v_novo_grupo uuid;
  v_novo_prim uuid;
  v_err text;
begin
  select grupo_id, id into v_grupo, v_prim
    from agendamentos
   where empresa_id = 'e3100000-0000-4000-8000-00000000000a' and grupo_seq = 1
   limit 1;

  insert into agendamento_acessos (empresa_id, agendamento_id, token_hash, expira_em, origem)
    values ('e3100000-0000-4000-8000-00000000000a', v_prim, repeat('a', 64), '2030-05-11T12:00:00Z', 'link_publico')
    returning id into v_acesso;

  -- Confirmar grupo inteiro
  r := agendamento_grupo_atualizar_status('e3100000-0000-4000-8000-00000000000a', v_grupo, array['agendado'], 'confirmado', null);
  if (select count(*) from agendamentos where empresa_id = 'e3100000-0000-4000-8000-00000000000a' and grupo_id = v_grupo and status = 'confirmado') <> 2 then
    raise exception 'gate_031 bloco 5: confirmar nao atualizou todas as etapas';
  end if;

  -- Outra empresa nao altera grupo de A
  v_err := null;
  begin
    perform agendamento_grupo_atualizar_status('e3100000-0000-4000-8000-00000000000b', v_grupo, array['confirmado'], 'cancelado', null);
  exception when others then v_err := sqlstate || ' ' || sqlerrm;
  end;
  if v_err is null or v_err not like 'P0001%grupo nao encontrado%' then
    raise exception 'gate_031 bloco 5: empresa B alterou grupo de A (%)', v_err;
  end if;

  -- Remarcar grupo inteiro sobrepondo o proprio horario anterior (09:00 -> 09:15): antigo vira reagendado, novo criado, acesso movido + remarcacoes=1.
  select coalesce(max(seq), 0) into v_versao from disponibilidade_eventos where empresa_id = 'e3100000-0000-4000-8000-00000000000a';
  r := agendamento_grupo_remarcar(
    'e3100000-0000-4000-8000-00000000000a', v_grupo, array['agendado', 'confirmado'],
    '2030-05-10'::date,
    jsonb_build_array(
      jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a1', 'servico_id', 'b3100000-0000-4000-8000-0000000000a1', 'horario', '09:15', 'duracao_min', 45, 'valor_centavos', 6000),
      jsonb_build_object('profissional_id', 'a3100000-0000-4000-8000-0000000000a1', 'servico_id', 'b3100000-0000-4000-8000-0000000000a2', 'horario', '10:00', 'duracao_min', 30, 'valor_centavos', 4000)
    ),
    v_versao, '2030-05-11T15:00:00Z'::timestamptz, null
  );
  v_novo_grupo := (r->>'grupo_id')::uuid;
  v_novo_prim := (r->>'primeiro_agendamento_id')::uuid;
  if (select count(*) from agendamentos where grupo_id = v_grupo and status = 'reagendado') <> 2 then
    raise exception 'gate_031 bloco 5: grupo antigo nao virou reagendado';
  end if;
  if (select count(*) from agendamentos where grupo_id = v_novo_grupo and status = 'agendado') <> 2 then
    raise exception 'gate_031 bloco 5: grupo novo nao tem 2 etapas agendadas';
  end if;
  if not exists (select 1 from agendamento_acessos where id = v_acesso and agendamento_id = v_novo_prim and remarcacoes = 1) then
    raise exception 'gate_031 bloco 5: acesso nao foi movido atomicamente para a nova etapa 1';
  end if;

  -- Se 1 etapa do novo grupo ja esta em_atendimento, cancelar grupo inteiro falha atomicamente (HS410) sem alterar a outra etapa.
  update agendamentos set status = 'em_atendimento' where grupo_id = v_novo_grupo and grupo_seq = 1;
  v_err := null;
  begin
    perform agendamento_grupo_atualizar_status('e3100000-0000-4000-8000-00000000000a', v_novo_grupo, array['agendado', 'confirmado'], 'cancelado', null);
  exception when others then v_err := sqlstate || ' ' || sqlerrm;
  end;
  if v_err is null or v_err not like 'HS410%AGENDAMENTO_MUDOU%' then
    raise exception 'gate_031 bloco 5: cancelamento parcial nao bloqueado (%)', v_err;
  end if;
  if (select status from agendamentos where grupo_id = v_novo_grupo and grupo_seq = 2) <> 'agendado' then
    raise exception 'gate_031 bloco 5: etapa 2 foi alterada indevidamente';
  end if;

  -- Restaura etapa 1 e cancela grupo inteiro com sucesso.
  update agendamentos set status = 'agendado' where grupo_id = v_novo_grupo and grupo_seq = 1;
  perform agendamento_grupo_atualizar_status('e3100000-0000-4000-8000-00000000000a', v_novo_grupo, array['agendado', 'confirmado'], 'cancelado', null);
  if (select count(*) from agendamentos where grupo_id = v_novo_grupo and status = 'cancelado') <> 2 then
    raise exception 'gate_031 bloco 5: cancelar grupo nao cancelou todas as etapas';
  end if;
end $$;

-- 6. Acesso: so service_role executa as 3 funcoes.
do $$
declare f text;
begin
  foreach f in array array[
    'public.agendamento_publico_atendimento_criar(uuid, text, uuid, jsonb, date, jsonb, bigint, jsonb)',
    'public.agendamento_grupo_atualizar_status(uuid, uuid, text[], text, uuid)',
    'public.agendamento_grupo_remarcar(uuid, uuid, text[], date, jsonb, bigint, timestamptz, uuid)'
  ] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'gate_031 bloco 6: % exposta para anon/authenticated', f;
    end if;
    if not has_function_privilege('service_role', f, 'execute') then
      raise exception 'gate_031 bloco 6: % sem execute para service_role', f;
    end if;
  end loop;
end $$;

rollback;
\echo 'gate_031 OK'
