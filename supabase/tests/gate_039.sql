-- Gate 039 (D-123). Visibilidade, privilégios e unicidade em fixtures descartáveis.
begin;

insert into public.empresas(id,nome) values
  ('39000000-0000-4000-8000-000000000001','Gate 039 A'),
  ('39000000-0000-4000-8000-000000000002','Gate 039 B');
insert into auth.users(id,email) values
  ('39000000-0000-4000-8000-000000000003','gate039@example.invalid');
insert into public.empresa_memberships(empresa_id,user_id,role)
values ('39000000-0000-4000-8000-000000000001','39000000-0000-4000-8000-000000000003','admin');
insert into public.saas_plans(id,code,name,base_price_monthly_cents,included_units,extra_unit_price_cents)
values ('39000000-0000-4000-8000-000000000004','gate-039','Plano gate',5000,1,1200);

set local role service_role;
insert into public.tenant_subscriptions(empresa_id,plan_id,status,current_period_start,current_period_end)
select id,'39000000-0000-4000-8000-000000000004','active','2030-01-01','2030-02-01'
from public.empresas where id in ('39000000-0000-4000-8000-000000000001','39000000-0000-4000-8000-000000000002');
insert into public.tenant_feature_flags(empresa_id,feature_key,source_type)
select empresa_id,'gate-039-feature','addon_recurring' from public.tenant_subscriptions;
insert into public.tenant_feature_flags(empresa_id,feature_key,source_type,expires_at)
values ('39000000-0000-4000-8000-000000000001','gate-039-feature','trial',now()+interval '1 day');
do $$
begin
  begin
    insert into public.tenant_feature_flags(empresa_id,feature_key,source_type)
    values ('39000000-0000-4000-8000-000000000001','gate-039-feature','addon_recurring');
    raise exception 'Chave de entitlement duplicada foi aceita';
  exception when unique_violation then null;
  end;
end $$;
reset role;

do $$
declare tabela text;
begin
  foreach tabela in array array['saas_plans','tenant_subscriptions','tenant_feature_flags','tenant_wallets',
    'tenant_credit_reservations','tenant_credit_topups','saas_invoices','saas_dunning_events','saas_webhook_failures']
  loop
    if not coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.'||tabela)),false) then
      raise exception 'RLS ausente em %',tabela;
    end if;
    if has_table_privilege('anon','public.'||tabela,'SELECT') or
       has_table_privilege('authenticated','public.'||tabela,'INSERT') then
      raise exception 'Privilégio indevido em %',tabela;
    end if;
  end loop;
end $$;

-- Grants limitados à fixture para provar o comportamento da policy.
grant select on public.tenant_subscriptions, public.tenant_feature_flags to authenticated;
set local role authenticated;
do $$ begin
  if exists(select from public.tenant_subscriptions) or exists(select from public.tenant_feature_flags) then
    raise exception 'Sessão sem identidade viu dados de tenant';
  end if;
end $$;
select set_config('request.jwt.claim.sub','39000000-0000-4000-8000-000000000003',true);
do $$ begin
  if (select array_agg(empresa_id) from public.tenant_subscriptions)
      is distinct from array['39000000-0000-4000-8000-000000000001']::uuid[] then
    raise exception 'RLS não isolou as assinaturas';
  end if;
  if (select count(*) from public.tenant_feature_flags) <> 2 or
      exists(select from public.tenant_feature_flags where empresa_id='39000000-0000-4000-8000-000000000002') then
    raise exception 'RLS não isolou os entitlements';
  end if;
end $$;

rollback;
