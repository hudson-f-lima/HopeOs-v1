-- Gate 047 (D-143): a API é a única via de leitura das tabelas da 040; índices de agenda e caixa.
-- A recusa com SET ROLE authenticated é provada no gate_040, que também exercita a RLS por filial na
-- tabela de políticas; aqui as quatro policies são conferidas pela definição.
\set ON_ERROR_STOP on
begin;
do $$
declare tabela text; esperado text[]; atual text[]; indice text; colunas text; filial text; abertas text;
begin
  -- Vale para o schema inteiro: nenhuma migration futura reabre leitura direta sem reprovar aqui.
  select string_agg(c.relname||' ('||papel||')',', ' order by c.relname,papel) into abertas
    from pg_class c cross join unnest(array['anon','authenticated']) papel
    where c.relnamespace='public'::regnamespace and c.relkind in ('r','p','v','m','f')
      and has_any_column_privilege(papel,c.oid,'select');
  if abertas is not null then
    raise exception 'gate_047: leitura direta permitida em %',abertas;
  end if;

  foreach tabela in array array['no_show_governance_policies','appointment_deposits_ledger',
    'client_b2c_subscriptions','no_show_attendance_events'] loop
    -- service_role mantém exatamente os privilégios da 040: histórico não ganha update nem delete.
    esperado := case when tabela in ('appointment_deposits_ledger','no_show_attendance_events')
      then array['INSERT','SELECT'] else array['INSERT','SELECT','UPDATE'] end;
    select array_agg(a.privilege_type::text order by a.privilege_type::text) into atual
      from pg_class c cross join lateral aclexplode(c.relacl) a
      where c.oid=('public.'||tabela)::regclass and a.grantee='service_role'::regrole;
    if atual is distinct from esperado then
      raise exception 'gate_047: service_role em % com %, esperado %',tabela,atual,esperado;
    end if;
    if exists(select from pg_attribute where attrelid=('public.'||tabela)::regclass and attacl is not null) then
      raise exception 'gate_047: grant de coluna inesperado em %',tabela;
    end if;
    filial := case when tabela='client_b2c_subscriptions' then 'origin_unidade_id' else 'unidade_id' end;
    if not (select relrowsecurity from pg_class where oid=('public.'||tabela)::regclass)
      or (select count(*) from pg_policies where schemaname='public' and tablename=tabela
            and policyname='escopo_de_leitura_040' and cmd='SELECT' and permissive='PERMISSIVE'
            and roles=array['authenticated']::name[]
            and qual=format('flow_escopo_permitido_038(empresa_id, %s)',filial))<>1
      or (select count(*) from pg_policies where schemaname='public' and tablename=tabela)<>1 then
      raise exception 'gate_047: RLS ou policy da 040 alterada em %',tabela;
    end if;
  end loop;

  for indice,colunas in values
    ('ix_agendamento_eventos_empresa_tipo_criado','agendamento_eventos USING btree (empresa_id, tipo, created_at DESC)'),
    ('ix_caixa_movimentos_empresa_data','caixa_movimentos USING btree (empresa_id, data)') loop
    if not exists(select from pg_index i join pg_class c on c.oid=i.indexrelid
        where c.relnamespace='public'::regnamespace and c.relname=indice and i.indisvalid and i.indpred is null
          and pg_get_indexdef(c.oid) like '% ON public.'||colunas) then
      raise exception 'gate_047: índice % ausente, inválido ou com outras colunas',indice;
    end if;
  end loop;
end $$;
rollback;
