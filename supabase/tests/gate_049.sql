-- Prova do schema numerado do caixa por período, em transação descartável. Nada persiste.
\set ON_ERROR_STOP on
begin;
do $$
declare
  e uuid := gen_random_uuid(); u uuid := gen_random_uuid(); a uuid := gen_random_uuid(); t text; f regprocedure;
  p uuid; r jsonb; recusou boolean;
begin
  foreach t in array array['caixa_periodos', 'caixa_contagens', 'caixa_reaberturas'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then raise exception '049: RLS ausente em %', t; end if;
    if has_table_privilege('anon', 'public.' || t, 'select') or has_table_privilege('authenticated', 'public.' || t, 'select')
       or has_table_privilege('service_role', 'public.' || t, 'insert,update,delete,truncate') or not has_table_privilege('service_role', 'public.' || t, 'select') then
      raise exception '049: privilégios divergentes em %', t;
    end if;
  end loop;
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace
    and proname in ('caixa_periodo_travar', 'caixa_periodo_carimbar', 'caixa_periodo_esperado', 'caixa_abrir', 'caixa_conferir', 'caixa_fechar', 'caixa_reabrir') loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then raise exception '049: % exposta', f; end if;
  end loop;

  insert into public.empresas (id, nome) values (e, 'Fixture 049');
  insert into public.unidades (id, empresa_id, nome) values (u, e, 'U');
  insert into public.app_users (id, nome) values (a, 'Fixture 049');
  insert into public.empresa_memberships (empresa_id, user_id, role) values (e, a, 'admin');

  -- Empresa que nunca abriu caixa: tudo segue como antes da 049.
  insert into public.caixa_ajustes (empresa_id, data, tipo, valor_centavos, motivo, idempotency_key, actor_id) values (e, current_date, 'suprimento', 100, 'antes', 'g49-0', a);
  p := (public.caixa_abrir(e, u, 1000, null, 'g49-a', a)->>'periodoId')::uuid;
  insert into public.caixa_ajustes (empresa_id, data, tipo, valor_centavos, motivo, idempotency_key, actor_id) values (e, current_date, 'suprimento', 500, 'troco', 'g49-1', a);
  if public.caixa_periodo_esperado(e, p) <> 1500 then raise exception '049: esperado divergente'; end if;
  r := public.caixa_fechar(e, p, 1400, 1000, 'cofre', null, current_date, 'g49-f1', a, p);
  if r->>'resultado' <> 'nao_bateu' then raise exception '049: primeira contagem errada fechou'; end if;
  r := public.caixa_fechar(e, p, 1500, 1000, 'cofre', null, current_date, 'g49-f2', a, p);
  if r->>'resultado' <> 'fechado' then raise exception '049: contagem certa não fechou'; end if;
  begin
    recusou := false;
    insert into public.caixa_ajustes (empresa_id, data, tipo, valor_centavos, motivo, idempotency_key, actor_id) values (e, current_date, 'sangria', 1, 'fechado', 'g49-2', a);
  exception when sqlstate 'HS409' then recusou := sqlerrm = 'CAIXA_FECHADO'; end;
  if not recusou then raise exception '049: caixa fechado aceitou movimento'; end if;
end $$;
rollback;
