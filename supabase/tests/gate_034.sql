-- Gate SQL da Migration 034 (D-118):
-- 1) Verifica tabelas, RLS deny-all e ausência de privilégios para anon/authenticated.
-- 2) Verifica permissões da RPC cliente_vincular_acesso_por_token (service_role only).
-- 3) Testa vínculo atômico de grupo multi-serviço (grupo_id) e recorrência (serie_id) via token.
-- 4) Testa idempotência (re-claim pela mesma conta) e anti-takeover (HS409 por outra conta).
-- 5) Testa isolamento cross-tenant no trigger trg_cliente_reservas_vinculos_mesma_empresa.
-- Tudo dentro de uma transação revertida no fim (zero resíduo).

begin;

do $$
declare
  v_rls boolean;
  v_e1 uuid := gen_random_uuid();
  v_e2 uuid := gen_random_uuid();
  v_c1 uuid := gen_random_uuid();
  v_c2 uuid := gen_random_uuid();
  v_p1 uuid := gen_random_uuid();
  v_s1 uuid := gen_random_uuid();
  v_s2 uuid := gen_random_uuid();
  v_u1 uuid := gen_random_uuid();
  v_u2 uuid := gen_random_uuid();
  v_grupo uuid := gen_random_uuid();
  v_serie uuid := gen_random_uuid();
  v_ag1 uuid := gen_random_uuid();
  v_ag2 uuid := gen_random_uuid();
  v_ag3 uuid := gen_random_uuid();
  v_ag4 uuid := gen_random_uuid();
  v_hash1 text := repeat('a', 64);
  v_hash2 text := repeat('b', 64);
  v_res jsonb;
  v_count int;
  v_falhou boolean := false;
begin
  -- 1. RLS e privilégios
  for v_rls in
    select c.relrowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname in ('cliente_contas', 'cliente_reservas_vinculos')
  loop
    if not v_rls then
      raise exception 'gate_034: RLS desligado em tabela da 034';
    end if;
  end loop;

  if has_table_privilege('anon', 'public.cliente_contas', 'SELECT')
     or has_table_privilege('authenticated', 'public.cliente_contas', 'SELECT')
     or has_table_privilege('anon', 'public.cliente_reservas_vinculos', 'SELECT')
     or has_table_privilege('authenticated', 'public.cliente_reservas_vinculos', 'SELECT') then
    raise exception 'gate_034: anon/authenticated não pode acessar tabelas da 034';
  end if;

  if has_function_privilege('anon', 'public.cliente_vincular_acesso_por_token(uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.cliente_vincular_acesso_por_token(uuid, text)', 'EXECUTE') then
    raise exception 'gate_034: anon/authenticated não pode executar cliente_vincular_acesso_por_token';
  end if;

  if not has_function_privilege('service_role', 'public.cliente_vincular_acesso_por_token(uuid, text)', 'EXECUTE') then
    raise exception 'gate_034: service_role precisa executar cliente_vincular_acesso_por_token';
  end if;

  -- 2. Fixtures sintéticas de 2 empresas
  insert into public.empresas (id, nome) values (v_e1, 'Salao Gate 034 A'), (v_e2, 'Salao Gate 034 B');
  insert into public.clientes (id, empresa_id, nome, whatsapp) values
    (v_c1, v_e1, 'Cliente 1', '11999990001'),
    (v_c2, v_e2, 'Cliente 2', '11999990002');
  insert into public.profissionais (id, empresa_id, nome) values (v_p1, v_e1, 'Prof 1');
  insert into public.servicos (id, empresa_id, nome, valor_centavos, duracao_min, slot_min) values
    (v_s1, v_e1, 'Corte', 5000, 30, 30),
    (v_s2, v_e1, 'Barba', 3500, 30, 30);

  insert into public.agendamento_series (id, empresa_id, cliente_id, profissional_id, servico_id, frequencia, data_inicio, horario, duracao_min, ocorrencias)
  values (v_serie, v_e1, v_c1, v_p1, v_s1, 'semanal', current_date + 2, '10:00', 30, 2);

  -- Grupo multi-serviço (2 etapas)
  insert into public.agendamentos (id, empresa_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min, valor_centavos, status, grupo_id, grupo_seq) values
    (v_ag1, v_e1, v_c1, v_p1, v_s1, current_date + 1, '09:00', 30, 5000, 'agendado', v_grupo, 1),
    (v_ag2, v_e1, v_c1, v_p1, v_s2, current_date + 1, '09:30', 30, 3500, 'agendado', v_grupo, 2);

  -- Série recorrente (2 ocorrências)
  insert into public.agendamentos (id, empresa_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min, valor_centavos, status, serie_id, serie_seq) values
    (v_ag3, v_e1, v_c1, v_p1, v_s1, current_date + 2, '10:00', 30, 5000, 'agendado', v_serie, 1),
    (v_ag4, v_e1, v_c1, v_p1, v_s1, current_date + 9, '10:00', 30, 5000, 'agendado', v_serie, 2);

  insert into public.agendamento_acessos (empresa_id, agendamento_id, token_hash, expira_em, origem) values
    (v_e1, v_ag1, v_hash1, now() + interval '5 days', 'link_publico'),
    (v_e1, v_ag3, v_hash2, now() + interval '5 days', 'link_publico');

  insert into public.cliente_contas (user_id, email, nome) values
    (v_u1, 'cliente1@gate034.local', 'Cliente Um'),
    (v_u2, 'cliente2@gate034.local', 'Cliente Dois');

  -- 3. Claim de grupo multi-serviço vincula as 2 etapas atomicamente
  v_res := public.cliente_vincular_acesso_por_token(v_u1, v_hash1);
  if (v_res->>'encontrado')::boolean is not true or (v_res->>'vinculados')::int <> 2 then
    raise exception 'gate_034: claim de grupo deveria vincular 2 etapas, veio %', v_res;
  end if;

  -- Idempotência pela mesma conta
  v_res := public.cliente_vincular_acesso_por_token(v_u1, v_hash1);
  if (v_res->>'vinculados')::int <> 0 or (v_res->>'ja_vinculados')::int <> 2 then
    raise exception 'gate_034: re-claim idempotente falhou: %', v_res;
  end if;

  -- 4. Claim de recorrência vincula as 2 ocorrências da série
  v_res := public.cliente_vincular_acesso_por_token(v_u1, v_hash2);
  if (v_res->>'vinculados')::int <> 2 then
    raise exception 'gate_034: claim de série deveria vincular 2 ocorrências, veio %', v_res;
  end if;

  select count(*) into v_count from public.cliente_reservas_vinculos where user_id = v_u1;
  if v_count <> 4 then
    raise exception 'gate_034: esperado 4 vínculos para u1, encontrado %', v_count;
  end if;

  -- 5. Anti-takeover: outra conta tentando reivindicar o mesmo token recebe HS409
  v_falhou := false;
  begin
    perform public.cliente_vincular_acesso_por_token(v_u2, v_hash1);
  exception when sqlstate 'HS409' then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_034: outra conta conseguiu reivindicar token já vinculado';
  end if;

  -- 6. Cross-tenant no trigger: empresa_id divergente bloqueado
  v_falhou := false;
  begin
    insert into public.cliente_reservas_vinculos (empresa_id, user_id, cliente_id, agendamento_id, origem)
    values (v_e2, v_u2, v_c2, v_ag1, 'sessao_autenticada');
  exception when check_violation then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_034: trigger deveria bloquear vínculo cross-tenant';
  end if;

  -- 7. Token inexistente ou expirado retorna encontrado=false sem erro
  v_res := public.cliente_vincular_acesso_por_token(v_u1, repeat('f', 64));
  if (v_res->>'encontrado')::boolean is not false then
    raise exception 'gate_034: token inexistente deveria retornar encontrado=false';
  end if;

  insert into public.agendamento_acessos (empresa_id, agendamento_id, token_hash, expira_em, origem)
  values (v_e1, v_ag2, repeat('e', 64), now() - interval '1 hour', 'link_publico');
  v_res := public.cliente_vincular_acesso_por_token(v_u2, repeat('e', 64));
  if (v_res->>'encontrado')::boolean is not false then
    raise exception 'gate_034: token expirado não pode ser reivindicado, veio %', v_res;
  end if;

  -- 8. Trigger auth.users delete limpa e desativa cliente_contas
  insert into auth.users (id, email) values (v_u2, 'cliente2@gate034.local') on conflict (id) do nothing;
  delete from auth.users where id = v_u2;
  if exists (select 1 from public.cliente_contas where user_id = v_u2 and (ativo is true or email is not null)) then
    raise exception 'gate_034: trigger auth.users delete não desativou/limpou cliente_contas';
  end if;

  raise notice 'OK gate_034: RLS, permissões, claim multi-serviço/série, idempotência, anti-takeover HS409, token expirado, auth delete e cross-tenant verdes.';
end $$;

rollback;
