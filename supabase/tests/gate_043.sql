-- Gate SQL da migration 043 (D-130): substituir o dia de escala numa transação. Datas relativas a hoje;
-- fixtures sintéticas e transação desfeita no final.
\set ON_ERROR_STOP 1
begin;
set local client_min_messages = warning;

create function pg_temp.estado_043(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'aceitou';
exception when others then
  return sqlstate;
end $$;

insert into empresas (id, nome) values ('e4300000-0000-4000-8000-00000000000a', 'A043'), ('e4300000-0000-4000-8000-00000000000b', 'B043');
insert into profissionais (id, empresa_id, nome, horario) values
  ('a4300000-0000-4000-8000-0000000000a1', 'e4300000-0000-4000-8000-00000000000a', 'Ana', '{}'),
  ('a4300000-0000-4000-8000-0000000000a2', 'e4300000-0000-4000-8000-00000000000a', 'Bia', '{}'),
  ('a4300000-0000-4000-8000-0000000000b1', 'e4300000-0000-4000-8000-00000000000b', 'Outra', '{}');
insert into app_users (id, email, nome) values
  ('c4300000-0000-4000-8000-0000000000a1', 'adm@t043', 'Admin'),
  ('c4300000-0000-4000-8000-0000000000a2', 'ana@t043', 'Ana'),
  ('c4300000-0000-4000-8000-0000000000b1', 'admb@t043', 'Admin B');
insert into empresa_memberships (id, empresa_id, user_id, role, profissional_id) values
  ('d4300000-0000-4000-8000-0000000000a1', 'e4300000-0000-4000-8000-00000000000a', 'c4300000-0000-4000-8000-0000000000a1', 'admin', null),
  ('d4300000-0000-4000-8000-0000000000a2', 'e4300000-0000-4000-8000-00000000000a', 'c4300000-0000-4000-8000-0000000000a2', 'profissional', 'a4300000-0000-4000-8000-0000000000a1'),
  ('d4300000-0000-4000-8000-0000000000b1', 'e4300000-0000-4000-8000-00000000000b', 'c4300000-0000-4000-8000-0000000000b1', 'admin', null);

-- 0. Acesso: só service_role executa.
do $$
declare f text := 'public.disponibilidade_dias_substituir(uuid, uuid, date, date[], jsonb, jsonb)';
begin
  if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
     or has_function_privilege('public', f, 'execute') or not has_function_privilege('service_role', f, 'execute') then
    raise exception 'gate_043 bloco 0: privilégios errados';
  end if;
  if not (select prosecdef from pg_proc where oid = f::regprocedure) then
    raise exception 'gate_043 bloco 0: precisa ser security definer';
  end if;
end $$;

do $$
declare
  e uuid := 'e4300000-0000-4000-8000-00000000000a';
  adm uuid := 'c4300000-0000-4000-8000-0000000000a1';
  ana_u uuid := 'c4300000-0000-4000-8000-0000000000a2';
  ana uuid := 'a4300000-0000-4000-8000-0000000000a1';
  bia uuid := 'a4300000-0000-4000-8000-0000000000a2';
  h date := current_date;
  d1 date := current_date + 2;
  r jsonb; v0 bigint; v1 bigint; n int; id_ferias uuid; ok jsonb;
begin
  -- 1. Cria: horário especial da unidade em d1 (2 períodos) e da Bia; uma chamada = um evento de criação.
  select coalesce(max(seq), 0) into v0 from disponibilidade_eventos where empresa_id = e;
  r := disponibilidade_dias_substituir(e, adm, h, array[d1], jsonb_build_array(
         jsonb_build_object('profissionalId', null, 'excecoes', jsonb_build_array(
           jsonb_build_object('tipo', 'horario', 'inicio', '09:00', 'fim', '12:00', 'motivo', 'Véspera'),
           jsonb_build_object('tipo', 'horario', 'inicio', '13:00', 'fim', '18:00', 'motivo', 'Véspera'))),
         jsonb_build_object('profissionalId', bia, 'excecoes', jsonb_build_array(
           jsonb_build_object('tipo', 'horario', 'inicio', '10:00', 'fim', '16:00')))), null);
  select count(*) into n from disponibilidade_excecoes where empresa_id = e and data_inicio = d1;
  if n <> 3 or not (r->>'mudou')::boolean or (r->>'versao')::bigint <> v0 + 1 then
    raise exception 'gate_043 bloco 1: esperado 3 linhas e 1 evento (n=%, r=%)', n, r;
  end if;

  -- 2. Troca: unidade fecha em d1; o horário especial sai e o fechamento entra (remover + criar = 2 eventos).
  r := disponibilidade_dias_substituir(e, adm, h, array[d1], jsonb_build_array(
         jsonb_build_object('profissionalId', null, 'excecoes', jsonb_build_array(jsonb_build_object('tipo', 'fechamento', 'motivo', 'Feriado')))), null);
  if (select count(*) from disponibilidade_excecoes where empresa_id = e and profissional_id is null and data_inicio = d1) <> 1
     or not exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id is null and data_inicio = d1 and tipo = 'fechamento' and inicio is null)
     or (r->>'versao')::bigint <> v0 + 3 or jsonb_array_length(r->'removidas') <> 2 then
    raise exception 'gate_043 bloco 2: troca não ficou atômica e completa (r=%)', r;
  end if;
  if not exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id = bia and data_inicio = d1) then
    raise exception 'gate_043 bloco 2: alvo fora da chamada (Bia) não pode mudar';
  end if;

  -- 3. Lista vazia = volta ao padrão; repetir não muda nada e não grava evento.
  r := disponibilidade_dias_substituir(e, adm, h, array[d1], '[{"profissionalId": null, "excecoes": []}]', null);
  if exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id is null and data_inicio = d1) then
    raise exception 'gate_043 bloco 3: unidade não voltou ao padrão';
  end if;
  select (r->>'versao')::bigint into v1;
  r := disponibilidade_dias_substituir(e, adm, h, array[d1], '[{"profissionalId": null, "excecoes": []}]', null);
  if (r->>'mudou')::boolean or (r->>'versao')::bigint <> v1 then
    raise exception 'gate_043 bloco 3: chamada sem mudança gravou evento (r=%)', r;
  end if;
  -- Regravar exatamente o mesmo horário da Bia também não é mudança.
  r := disponibilidade_dias_substituir(e, adm, h, array[d1], jsonb_build_array(jsonb_build_object('profissionalId', bia,
         'excecoes', jsonb_build_array(jsonb_build_object('tipo', 'horario', 'inicio', '10:00', 'fim', '16:00')))), null);
  if (r->>'mudou')::boolean then raise exception 'gate_043 bloco 3: mesmo estado contou como mudança'; end if;

  -- 4. Fatia: férias da Bia de d+10 a d+15 (marcadas pela gestão) e um bloqueio em d+12.
  r := disponibilidade_excecoes_criar(e, jsonb_build_array(
         jsonb_build_object('profissionalId', bia, 'tipo', 'ausencia', 'dataInicio', h + 10, 'dataFim', h + 15, 'motivo', 'Férias'),
         jsonb_build_object('profissionalId', bia, 'tipo', 'bloqueio', 'dataInicio', h + 12, 'dataFim', h + 12, 'inicio', '08:00', 'fim', '09:00')), adm, null);
  select id into id_ferias from disponibilidade_excecoes where empresa_id = e and profissional_id = bia and tipo = 'ausencia';
  r := disponibilidade_dias_substituir(e, ana_u, h, array[h + 12, h + 13], jsonb_build_array(jsonb_build_object('profissionalId', bia,
         'excecoes', jsonb_build_array(jsonb_build_object('tipo', 'horario', 'inicio', '09:00', 'fim', '12:00')))), null);
  if not exists (select 1 from disponibilidade_excecoes where id = id_ferias and data_inicio = h + 10 and data_fim = h + 11 and created_by = adm) then
    raise exception 'gate_043 bloco 4: pedaço de antes deveria manter id, datas e autoria';
  end if;
  if not exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id = bia and tipo = 'ausencia'
                  and data_inicio = h + 14 and data_fim = h + 15 and motivo = 'Férias' and created_by = adm) then
    raise exception 'gate_043 bloco 4: pedaço de depois deveria existir com a autoria original';
  end if;
  if (select count(*) from disponibilidade_excecoes where empresa_id = e and profissional_id = bia and tipo = 'horario' and data_inicio between h + 12 and h + 13) <> 2
     or exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id = bia and tipo = 'ausencia' and data_inicio <= h + 13 and data_fim >= h + 12) then
    raise exception 'gate_043 bloco 4: datas escolhidas deveriam ter só o horário novo';
  end if;
  if not exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id = bia and tipo = 'bloqueio' and data_inicio = h + 12) then
    raise exception 'gate_043 bloco 4: bloqueio nunca é tocado';
  end if;

  -- 5. D-046: a ausência que a Ana marcou só ela muda.
  r := disponibilidade_excecoes_criar(e, jsonb_build_array(jsonb_build_object('profissionalId', ana, 'tipo', 'ausencia',
         'dataInicio', h + 20, 'dataFim', h + 20, 'motivo', 'Médico')), ana_u, null);
  if pg_temp.estado_043(format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": %s, "excecoes": []}]', null)$q$,
       e, adm, h, h + 20, to_json(ana::text))) <> 'P0001' then
    raise exception 'gate_043 bloco 5: gestão não pode mudar o que a profissional marcou';
  end if;
  if not exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id = ana and data_inicio = h + 20) then
    raise exception 'gate_043 bloco 5: recusa deveria deixar a ausência intacta';
  end if;
  r := disponibilidade_dias_substituir(e, ana_u, h, array[h + 20], jsonb_build_array(jsonb_build_object('profissionalId', ana, 'excecoes', '[]'::jsonb)), null);
  if exists (select 1 from disponibilidade_excecoes where empresa_id = e and profissional_id = ana and data_inicio = h + 20) then
    raise exception 'gate_043 bloco 5: a própria profissional deveria conseguir mudar';
  end if;

  -- 6. Atomicidade: o primeiro alvo é válido, o segundo é de outra empresa; nada fica gravado.
  select count(*) into n from disponibilidade_excecoes where empresa_id = e;
  if pg_temp.estado_043(format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[],
       '[{"profissionalId": null, "excecoes": [{"tipo": "fechamento"}]}, {"profissionalId": "a4300000-0000-4000-8000-0000000000b1", "excecoes": []}]', null)$q$,
       e, adm, h, h + 30)) <> 'P0002'
     or (select count(*) from disponibilidade_excecoes where empresa_id = e) <> n then
    raise exception 'gate_043 bloco 6: tenant cruzado deveria recusar tudo';
  end if;

  -- 7. Cadeia de eventos (023) continua íntegra.
  ok := disponibilidade_cadeia_conferir(e);
  if not (ok->>'ok')::boolean then raise exception 'gate_043 bloco 7: cadeia quebrada (%)', ok; end if;
end $$;

-- 8. Controles negativos de entrada (cada um precisa ser recusado com o código certo).
do $$
declare
  e text := 'e4300000-0000-4000-8000-00000000000a';
  adm text := 'c4300000-0000-4000-8000-0000000000a1';
  admb text := 'c4300000-0000-4000-8000-0000000000b1';
  h date := current_date;
  casos text[][] := array[
    -- [descrição, sql, sqlstate esperado]
    array['passado', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": []}]', null)$q$, e, adm, h, h - 1), 'P0001'],
    array['hoje adulterado', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": []}]', null)$q$, e, adm, h - 5, h - 5), '22023'],
    array['ator de outra empresa', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": []}]', null)$q$, e, admb, h, h + 1), 'P0001'],
    array['93 datas', format($q$select disponibilidade_dias_substituir(%L, %L, %L, (select array_agg(%L::date + g) from generate_series(1, 93) g), '[{"profissionalId": null, "excecoes": []}]', null)$q$, e, adm, h, h), '22023'],
    array['data repetida', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L, %L]::date[], '[{"profissionalId": null, "excecoes": []}]', null)$q$, e, adm, h, h + 1, h + 1), '22023'],
    array['alvo repetido', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": []}, {"profissionalId": null, "excecoes": []}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['ausência na unidade', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": [{"tipo": "ausencia"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['bloqueio pela folha', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": "a4300000-0000-4000-8000-0000000000a2", "excecoes": [{"tipo": "bloqueio", "inicio": "09:00", "fim": "10:00"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['tipos misturados', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": [{"tipo": "fechamento"}, {"tipo": "horario", "inicio": "09:00", "fim": "10:00"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['períodos sobrepostos', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": [{"tipo": "horario", "inicio": "09:00", "fim": "12:00"}, {"tipo": "horario", "inicio": "11:00", "fim": "14:00"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['horário sem hora', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": [{"tipo": "horario"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['fim antes do início', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": [{"tipo": "horario", "inicio": "12:00", "fim": "09:00"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['hora inválida', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": null, "excecoes": [{"tipo": "horario", "inicio": "25:00", "fim": "26:00"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['ausência com hora', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": "a4300000-0000-4000-8000-0000000000a2", "excecoes": [{"tipo": "ausencia", "inicio": "09:00", "fim": "10:00"}]}]', null)$q$, e, adm, h, h + 1), '22023'],
    array['nenhum alvo', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[]', null)$q$, e, adm, h, h + 1), '22023'],
    array['profissional inválido', format($q$select disponibilidade_dias_substituir(%L, %L, %L, array[%L]::date[], '[{"profissionalId": "x", "excecoes": []}]', null)$q$, e, adm, h, h + 1), '22023']
  ];
  i int; obtido text;
begin
  for i in 1 .. array_length(casos, 1) loop
    obtido := pg_temp.estado_043(casos[i][2]);
    if obtido is distinct from casos[i][3] then
      raise exception 'gate_043 bloco 8 (%): esperado %, obtido %', casos[i][1], casos[i][3], obtido;
    end if;
  end loop;
end $$;

-- 9. Escrita direta continua proibida para service_role (013): só a função grava.
do $$
begin
  if has_table_privilege('service_role', 'public.disponibilidade_excecoes', 'insert')
     or has_table_privilege('service_role', 'public.disponibilidade_excecoes', 'delete') then
    raise exception 'gate_043 bloco 9: service_role não pode gravar direto';
  end if;
end $$;

rollback;
\echo 'gate_043 OK'
