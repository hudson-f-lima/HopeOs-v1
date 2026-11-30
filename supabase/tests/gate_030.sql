-- Gate SQL da migration 030 (histórico das metas e dia de corte, D-104). Transação desfeita no final.
-- O backfill sobre metas anteriores à 030 é provado em backfill_030.sh.
\set ON_ERROR_STOP 1
begin;
set local client_min_messages = warning;

create function pg_temp.erro_de(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;

insert into empresas (id, nome) values ('e3000000-0000-4000-8000-00000000000a', 'A'), ('e3000000-0000-4000-8000-00000000000b', 'B');
insert into app_users (id, email, nome) values
  ('c3000000-0000-4000-8000-0000000000a1', 'gestor-a@t', 'Gestor A'),
  ('c3000000-0000-4000-8000-0000000000b1', 'gestor-b@t', 'Gestor B');
insert into empresa_memberships (empresa_id, user_id, role, status) values
  ('e3000000-0000-4000-8000-00000000000a', 'c3000000-0000-4000-8000-0000000000a1', 'admin', 'ativo'),
  ('e3000000-0000-4000-8000-00000000000b', 'c3000000-0000-4000-8000-0000000000b1', 'admin', 'ativo');
insert into profissionais (id, empresa_id, nome) values
  ('a3000000-0000-4000-8000-0000000000a1', 'e3000000-0000-4000-8000-00000000000a', 'Ana'),
  ('a3000000-0000-4000-8000-0000000000b1', 'e3000000-0000-4000-8000-00000000000b', 'Zeca');

-- 1. Dia de corte: nasce 10; fora de 1..28 é recusado.
do $$ begin
  if (select metas_dia_corte from empresas where id = 'e3000000-0000-4000-8000-00000000000a') <> 10 then raise exception 'gate_030 bloco 1: corte padrão deveria ser 10'; end if;
  if pg_temp.erro_de($q$update empresas set metas_dia_corte = 0 where id = 'e3000000-0000-4000-8000-00000000000a'$q$) is null then raise exception 'gate_030 bloco 1: corte 0 aceito'; end if;
  if pg_temp.erro_de($q$update empresas set metas_dia_corte = 29 where id = 'e3000000-0000-4000-8000-00000000000a'$q$) is null then raise exception 'gate_030 bloco 1: corte 29 aceito'; end if;
  update empresas set metas_dia_corte = 28 where id = 'e3000000-0000-4000-8000-00000000000a';
end $$;

-- 2. RPC: criar, alterar com motivo, repetir o mesmo valor (sem registro) e remover. Cada mudança vira
--    um registro com autor, motivo e pelo_app; a remoção apaga a meta e o histórico fica.
do $$ declare r jsonb; h record; n int; begin
  r := meta_definir('e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000a1', '2026-12', 'faturamento', 100000, null, 'c3000000-0000-4000-8000-0000000000a1');
  if r->>'acao' <> 'criacao' or (r->>'alvo')::int <> 100000 then raise exception 'gate_030 bloco 2: criação %', r; end if;
  r := meta_definir('e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000a1', '2026-12', 'faturamento', 80000, '  Ana de férias 10 dias  ', 'c3000000-0000-4000-8000-0000000000a1');
  if r->>'acao' <> 'alteracao' then raise exception 'gate_030 bloco 2: alteração %', r; end if;
  r := meta_definir('e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000a1', '2026-12', 'faturamento', 80000, 'igual', 'c3000000-0000-4000-8000-0000000000a1');
  if r->>'acao' <> 'nenhuma' then raise exception 'gate_030 bloco 2: mesmo valor deveria ser nenhuma %', r; end if;
  r := meta_definir('e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000a1', '2026-12', 'faturamento', null, 'Saiu do salão', 'c3000000-0000-4000-8000-0000000000a1');
  if r->>'acao' <> 'remocao' then raise exception 'gate_030 bloco 2: remoção %', r; end if;
  if exists (select 1 from metas where empresa_id = 'e3000000-0000-4000-8000-00000000000a') then raise exception 'gate_030 bloco 2: meta não foi removida'; end if;
  select count(*) into n from metas_historico where empresa_id = 'e3000000-0000-4000-8000-00000000000a';
  if n <> 3 then raise exception 'gate_030 bloco 2: esperava 3 registros, veio %', n; end if;
  for h in select * from metas_historico where empresa_id = 'e3000000-0000-4000-8000-00000000000a' order by created_at loop
    if h.actor_id <> 'c3000000-0000-4000-8000-0000000000a1' or not h.pelo_app then raise exception 'gate_030 bloco 2: autor/pelo_app %', row_to_json(h); end if;
  end loop;
  if (select string_agg(acao || ':' || coalesce(valor_anterior::text, '-') || '>' || coalesce(valor_novo::text, '-') || ':' || coalesce(motivo, '-'), ' | ' order by created_at)
        from metas_historico where empresa_id = 'e3000000-0000-4000-8000-00000000000a')
     <> 'criacao:->100000:- | alteracao:100000>80000:Ana de férias 10 dias | remocao:80000>-:Saiu do salão' then
    raise exception 'gate_030 bloco 2: sequência errada';
  end if;
end $$;

-- 3. SQL direto (fora do app) também fica registrado, sem autor; motivo e autor da RPC não vazam.
do $$ declare h record; begin
  insert into metas (empresa_id, profissional_id, mes, tipo, valor_alvo) values ('e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000a1', '2026-12', 'produtos', 5000);
  update metas set valor_alvo = 6000 where empresa_id = 'e3000000-0000-4000-8000-00000000000a' and tipo = 'produtos';
  update metas set updated_at = now() where empresa_id = 'e3000000-0000-4000-8000-00000000000a' and tipo = 'produtos'; -- sem mudar valor: sem registro
  select * into h from metas_historico where empresa_id = 'e3000000-0000-4000-8000-00000000000a' and tipo = 'produtos' order by created_at desc limit 1;
  if h.acao <> 'alteracao' or h.valor_anterior <> 5000 or h.valor_novo <> 6000 or h.actor_id is not null or h.pelo_app or h.motivo is not null then
    raise exception 'gate_030 bloco 3: SQL direto mal registrado %', row_to_json(h);
  end if;
  if (select count(*) from metas_historico where tipo = 'produtos' and empresa_id = 'e3000000-0000-4000-8000-00000000000a') <> 2 then raise exception 'gate_030 bloco 3: update sem mudança de valor gerou registro'; end if;
end $$;

-- 4. Histórico imutável: update, delete e truncate falham.
do $$ begin
  if pg_temp.erro_de($q$update metas_historico set valor_novo = 1$q$) is null then raise exception 'gate_030 bloco 4: update aceito'; end if;
  if pg_temp.erro_de($q$delete from metas_historico$q$) is null then raise exception 'gate_030 bloco 4: delete aceito'; end if;
  if pg_temp.erro_de($q$truncate metas_historico$q$) is null then raise exception 'gate_030 bloco 4: truncate aceito'; end if;
end $$;

-- 5. RPC recusa autor sem vínculo, profissional de outra empresa e motivo longo; nada é gravado.
do $$ declare antes int; e text; begin
  select count(*) into antes from metas_historico;
  e := pg_temp.erro_de($q$select meta_definir('e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000a1', '2026-12', 'atendimentos', 10, null, 'c3000000-0000-4000-8000-0000000000b1')$q$);
  if e is null or e not like 'P0001%' then raise exception 'gate_030 bloco 5: autor de outra empresa aceito: %', e; end if;
  e := pg_temp.erro_de($q$select meta_definir('e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000b1', '2026-12', 'atendimentos', 10, null, 'c3000000-0000-4000-8000-0000000000a1')$q$);
  if e is null or e not like 'P0002%' then raise exception 'gate_030 bloco 5: profissional de outra empresa aceito: %', e; end if;
  e := pg_temp.erro_de(format('select meta_definir(%L, %L, %L, %L, 10, %L, %L)', 'e3000000-0000-4000-8000-00000000000a', 'a3000000-0000-4000-8000-0000000000a1', '2026-12', 'atendimentos', repeat('x', 501), 'c3000000-0000-4000-8000-0000000000a1'));
  if e is null then raise exception 'gate_030 bloco 5: motivo de 501 aceito'; end if;
  if (select count(*) from metas_historico) <> antes then raise exception 'gate_030 bloco 5: algo foi gravado'; end if;
end $$;

-- 6. Isolamento e permissões: anon e authenticated não leem o histórico nem chamam a RPC.
do $$ begin
  if has_table_privilege('anon', 'public.metas_historico', 'select') or has_table_privilege('authenticated', 'public.metas_historico', 'select') then
    raise exception 'gate_030 bloco 6: histórico legível pelo cliente';
  end if;
  if has_function_privilege('anon', 'public.meta_definir(uuid, uuid, text, text, int, text, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.meta_definir(uuid, uuid, text, text, int, text, uuid)', 'execute') then
    raise exception 'gate_030 bloco 6: RPC chamável pelo cliente';
  end if;
  if has_table_privilege('service_role', 'public.metas_historico', 'update') or has_table_privilege('service_role', 'public.metas_historico', 'delete') then
    raise exception 'gate_030 bloco 6: service_role pode alterar o histórico';
  end if;
  if exists (select 1 from metas_historico where empresa_id = 'e3000000-0000-4000-8000-00000000000b') then raise exception 'gate_030 bloco 6: registro na empresa B'; end if;
end $$;

-- 7. Controle negativo: com o gatilho desligado (como numa carga de backup), a mudança passa sem
--    registro. Prova que o registro vem do gatilho e não de outro lugar.
do $$ declare antes int; begin
  select count(*) into antes from metas_historico;
  alter table metas disable trigger trg_metas_historico;
  update metas set valor_alvo = 7000 where empresa_id = 'e3000000-0000-4000-8000-00000000000a' and tipo = 'produtos';
  alter table metas enable trigger trg_metas_historico;
  if (select count(*) from metas_historico) <> antes then raise exception 'gate_030 bloco 7: registro sem o gatilho?'; end if;
end $$;

rollback;
\echo 'OK gate_030: histórico por gatilho (app e SQL direto), mesmo valor sem registro, imutável, RPC com autor e tenant, corte 1..28'
