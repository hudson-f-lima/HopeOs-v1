-- Prova do schema numerado, em transação descartável. Nada persiste.
\set ON_ERROR_STOP on
begin;
do $$
declare e uuid := gen_random_uuid(); a uuid := gen_random_uuid(); k text := gen_random_uuid()::text; c text := gen_random_uuid()::text;
begin
  if not (select relrowsecurity from pg_class where oid='public.caixa_intencoes'::regclass) then raise exception '048: RLS ausente'; end if;
  if has_table_privilege('anon','public.caixa_intencoes','select') or has_table_privilege('authenticated','public.caixa_intencoes','select')
     or has_table_privilege('service_role','public.caixa_intencoes','insert,update,delete,truncate') then raise exception '048: privilégios divergentes'; end if;
  if has_function_privilege('anon','public.caixa_fechamento_cancelar(uuid,uuid,text,date,int,int,text)','execute')
     or has_function_privilege('authenticated','public.caixa_fechamento_cancelar(uuid,uuid,text,date,int,int,text)','execute')
     or not has_function_privilege('service_role','public.caixa_fechamento_cancelar(uuid,uuid,text,date,int,int,text)','execute') then raise exception '048: RPC divergente'; end if;
  if exists (select from public.caixa_fechamentos f left join public.caixa_intencoes i on i.empresa_id=f.empresa_id and i.chave=f.idempotency_key where i.estado is distinct from 'EFETIVADA') then raise exception '048: carga divergente'; end if;
  insert into public.empresas(id,nome) values (e,'Fixture 048');
  insert into public.app_users(id,nome) values (a,'Fixture 048');
  insert into public.empresa_memberships(empresa_id,user_id,role) values (e,a,'admin');
  insert into public.caixa_fechamentos(empresa_id,data,esperado_dinheiro_centavos,contado_dinheiro_centavos,diferenca_centavos,idempotency_key,actor_id) values(e,current_date,0,0,0,k,a);
  if public.caixa_fechamento_cancelar(e,a,k,current_date,0,0,null) <> 'EFETIVADA' then raise exception '048: efetivação perdida'; end if;
  if public.caixa_fechamento_cancelar(e,a,c,current_date,0,0,null) <> 'CANCELADA' then raise exception '048: cancelamento não registrado'; end if;
  if exists (select from public.caixa_fechamentos where empresa_id=e and idempotency_key=c) then raise exception '048: cancelamento virou fechamento'; end if;
end $$;
rollback;
