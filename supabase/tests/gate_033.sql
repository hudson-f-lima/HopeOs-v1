-- Gate SQL da Migration 033 (D-117):
-- 1) Verifica existência dos 20 índices (2 D-096 + 18 FKs quentes).
-- 2) Verifica permissões da RPC comandas_por_agendamentos (somente service_role; anon/authenticated recusados).
-- 3) Testa equivalência funcional: espaços/maiúsculas em agendamentoId, fechamento agrupado (agendamentoIds[]),
--    match por PK (p_comanda_ids), filtro fora da janela [p_inicio, p_fim] e isolamento cross-tenant.
-- 4) Verifica EXPLAIN usando ix_comandos_empresa_agendamento_checkout em volume sintético.
-- Tudo dentro de uma transação revertida no fim (zero resíduo).

begin;

do $$
declare
  v_esperados text[] := array[
    'ix_comandos_empresa_agendamento_checkout',
    'ix_comandos_empresa_agendamentos_grupo',
    'ix_agendamentos_empresa_cliente',
    'ix_agendamentos_empresa_servico',
    'ix_agendamentos_empresa_profissional_data',
    'ix_comandos_empresa_cliente',
    'ix_comando_itens_comando',
    'ix_comando_itens_servico',
    'ix_comando_pagamentos_comando',
    'ix_comando_gorjetas_comando',
    'ix_caixa_movimentos_empresa_comando',
    'ix_produto_estoque_movimentos_comando',
    'ix_agendamento_eventos_empresa_agendamento',
    'ix_comanda_estorno_itens_empresa_comando',
    'ix_comanda_estorno_gorjetas_empresa_comando',
    'ix_lista_espera_empresa_cliente',
    'ix_agendamento_series_empresa_cliente',
    'ix_assinaturas_empresa_plano',
    'ix_assinatura_usos_empresa_servico',
    'ix_profissional_servicos_empresa_servico'
  ];
  v_faltando text[];
begin
  select array_agg(x)
    into v_faltando
  from unnest(v_esperados) x
  where not exists (
    select 1 from pg_indexes where schemaname = 'public' and indexname = x
  );
  if v_faltando is not null then
    raise exception 'Indices ausentes na 033: %', v_faltando;
  end if;

  -- Permissões da RPC: apenas service_role
  if has_function_privilege('anon', 'public.comandas_por_agendamentos(uuid, text[], uuid[], date, date)', 'EXECUTE') then
    raise exception 'anon nao pode executar comandas_por_agendamentos';
  end if;
  if has_function_privilege('authenticated', 'public.comandas_por_agendamentos(uuid, text[], uuid[], date, date)', 'EXECUTE') then
    raise exception 'authenticated nao pode executar comandas_por_agendamentos';
  end if;
  if not has_function_privilege('service_role', 'public.comandas_por_agendamentos(uuid, text[], uuid[], date, date)', 'EXECUTE') then
    raise exception 'service_role deve poder executar comandas_por_agendamentos';
  end if;
end $$;

do $$
declare
  v_emp_a uuid := '00000000-0000-4000-8000-00000000033a';
  v_emp_b uuid := '00000000-0000-4000-8000-00000000033b';
  v_ag_1  text := '11111111-1111-4111-8111-111111111331';
  v_ag_2  text := '11111111-1111-4111-8111-111111111332';
  v_ag_3  text := '11111111-1111-4111-8111-111111111333';
  v_ag_dentro text := '11111111-1111-4111-8111-111111111334';
  v_ag_outra  text := '11111111-1111-4111-8111-111111111335';
  v_cmd_espacos uuid := '22222222-2222-4222-8222-222222222331';
  v_cmd_grupo   uuid := '22222222-2222-4222-8222-222222222332';
  v_cmd_pk      uuid := '22222222-2222-4222-8222-222222222333';
  v_cmd_dentro  uuid := '22222222-2222-4222-8222-222222222334';
  v_cmd_outra   uuid := '22222222-2222-4222-8222-222222222335';
  v_ids uuid[];
  v_plan text;
begin
  insert into public.empresas (id, nome) values (v_emp_a, 'Gate 033 A'), (v_emp_b, 'Gate 033 B');

  insert into public.agendamentos (id, empresa_id, data, horario) values
    (v_ag_1::uuid, v_emp_a, '2026-11-01', '09:00'),
    (v_ag_2::uuid, v_emp_a, '2026-11-01', '10:00'),
    (v_ag_3::uuid, v_emp_a, '2026-11-01', '11:00'),
    (v_ag_dentro::uuid, v_emp_a, '2026-11-01', '12:00'),
    (v_ag_outra::uuid, v_emp_b, '2026-11-01', '09:00');

  -- 1) Recibo fora da janela com espaços e maiúsculas no agendamentoId
  insert into public.comandos (id, empresa_id, data, status, snapshot) values
    (v_cmd_espacos, v_emp_a, '2026-12-05', 'fechado',
     jsonb_build_object('request', jsonb_build_object('raw', jsonb_build_object('agendamentoId', '  ' || upper(v_ag_1) || ' ')))),
  -- 2) Recibo agrupado fora da janela (agendamentoIds[] com v_ag_2 como secundário)
    (v_cmd_grupo, v_emp_a, '2026-10-15', 'fechado',
     jsonb_build_object('request', jsonb_build_object('raw', jsonb_build_object('agendamentoId', v_ag_3, 'agendamentoIds', jsonb_build_array(v_ag_3, upper(v_ag_2)))))),
  -- 3) Recibo sem snapshot encontrado pela PK (p_comanda_ids)
    (v_cmd_pk, v_emp_a, '2026-12-06', 'fechado', '{}'::jsonb),
  -- 4) Recibo DENTRO da janela [2026-11-01, 2026-11-30]: não deve sair
    (v_cmd_dentro, v_emp_a, '2026-11-15', 'fechado',
     jsonb_build_object('request', jsonb_build_object('raw', jsonb_build_object('agendamentoId', v_ag_dentro)))),
  -- 5) Recibo de OUTRA empresa com agendamentoId consultado: nunca pode vazar
    (v_cmd_outra, v_emp_b, '2026-12-05', 'fechado',
     jsonb_build_object('request', jsonb_build_object('raw', jsonb_build_object('agendamentoId', v_ag_outra))));

  select array_agg(r.id order by r.id)
    into v_ids
  from public.comandas_por_agendamentos(
    v_emp_a,
    array[v_ag_1, v_ag_2, v_ag_dentro, v_ag_outra],
    array[v_cmd_pk],
    '2026-11-01'::date,
    '2026-11-30'::date
  ) r;

  if v_ids is distinct from array[v_cmd_espacos, v_cmd_grupo, v_cmd_pk] then
    raise exception 'Resultado inesperado da RPC comandas_por_agendamentos: %', v_ids;
  end if;

  -- Prova de plano: com seqscan desabilitado na sessão de teste, Postgres usa o índice de expressão da 033.
  perform set_config('enable_seqscan', 'off', true);
  create temp table _plan_033 (line text) on commit drop;
  for v_plan in execute format(
    'explain (format text) select id from public.comandos where empresa_id = %L and snapshot->''request''->''raw''->>''agendamentoId'' is not null and lower(btrim(snapshot->''request''->''raw''->>''agendamentoId'')) = any(%L::text[])',
    v_emp_a,
    array[v_ag_1]
  ) loop
    insert into _plan_033 values (v_plan);
  end loop;

  select string_agg(line, E'\n') into v_plan from _plan_033;
  if position('ix_comandos_empresa_agendamento_checkout' in v_plan) = 0 then
    raise exception 'EXPLAIN nao usou ix_comandos_empresa_agendamento_checkout: %', v_plan;
  end if;
end $$;

rollback;
