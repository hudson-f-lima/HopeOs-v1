-- DRAFT ONLY — proposta D-121, sem assinatura do Owner.
-- Fora do pipeline de migrations. A numeração 037 exige reconferência.
begin;
set local search_path = pg_catalog, public, extensions, pg_temp;
create extension if not exists pg_trgm with schema public;

-- Manter a ordem das travas coerente durante esta operação de schema.
alter table public.unidades add constraint unidades_empresa_id_id_037 unique (empresa_id,id);
alter table public.clientes
  add column shared_phone_family boolean not null default false,
  add column merged_into_client_id uuid,
  add column name_phonetic_key text,
  add constraint clientes_empresa_id_id_037 unique (empresa_id,id),
  add constraint clientes_destino_empresa_037 foreign key (empresa_id,merged_into_client_id)
    references public.clientes(empresa_id,id),
  add constraint clientes_destino_distinto_037 check (merged_into_client_id <> id);

-- O índice legado é uma busca NÃO única; preservá-lo para os perfis familiares.
-- Clientes antigos podem compartilhar número antes da 037, inclusive em registros
-- inativos. Indicar somente esse fato, preservando nome, titularidade e histórico.
with numeros_compartilhados as (
  select empresa_id, public.chave_numero_br(whatsapp) as numero
    from public.clientes
    where public.chave_numero_br(whatsapp) is not null
    group by empresa_id, public.chave_numero_br(whatsapp)
    having count(*) > 1
)
update public.clientes c set shared_phone_family=true
  from numeros_compartilhados n
  where n.empresa_id=c.empresa_id and public.chave_numero_br(c.whatsapp)=n.numero;
create unique index clientes_numero_titular_037 on public.clientes
  (empresa_id,public.chave_numero_br(whatsapp))
  where merged_into_client_id is null and shared_phone_family = false;
create index clientes_nome_trgm_037 on public.clientes using gin (nome gin_trgm_ops);

create table public.client_merge_audit (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  unidade_id uuid not null,
  source_client_id uuid not null,
  target_client_id uuid not null,
  match_trigger text not null check (btrim(match_trigger) <> ''),
  similarity_score real check (similarity_score between 0 and 1),
  snapshot_before_json jsonb not null,
  undone_at timestamptz,
  created_at timestamptz not null default now(),
  check (source_client_id <> target_client_id),
  foreign key (empresa_id,unidade_id) references public.unidades(empresa_id,id),
  foreign key (empresa_id,source_client_id) references public.clientes(empresa_id,id),
  foreign key (empresa_id,target_client_id) references public.clientes(empresa_id,id)
);
alter table public.client_merge_audit enable row level security;
revoke all on public.client_merge_audit from public, anon, authenticated, service_role;
-- Somente o backend lê os snapshots via RBAC. A policy também limita o tenant
-- caso no futuro se conceda SELECT. Escrita passa pelas funções com service_role.
create policy auditoria_leitura_da_empresa on public.client_merge_audit
  for select to authenticated using (exists (
    select 1 from public.empresa_memberships m
     where m.user_id = auth.uid() and m.empresa_id = client_merge_audit.empresa_id
       and m.status = 'ativo' and m.role in ('admin','gestor')));

-- p_cliente_id é produzido pelo backend. Para candidato novo ele reserva um UUID.
-- Resolver novamente dentro da trava da 027 para todas as instâncias da API.
create function public.cliente_resolver_reserva_037(
  p_empresa_id uuid, p_numero text, p_cliente_id uuid, p_cliente_novo jsonb
) returns jsonb language plpgsql set search_path = pg_catalog, public, extensions, pg_temp as $$
declare
  nome_pedido text := btrim(p_cliente_novo->>'nome');
  candidato public.clientes%rowtype;
  melhor_id uuid;
  melhor real;
  segundo real;
  compartilhado boolean;
begin
  if p_empresa_id is null or p_cliente_id is null or p_numero is null
     or p_numero is distinct from public.chave_numero_br(p_numero)
     or coalesce(length(nome_pedido),0) < 2 then
    raise exception 'Identidade inválida' using errcode='HS422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cliente_numero:' || p_empresa_id::text || ':' || p_numero,0));
  perform id from public.clientes where empresa_id=p_empresa_id
    and public.chave_numero_br(whatsapp)=p_numero order by id for update;
  select * into candidato from public.clientes where id=p_cliente_id;
  if found and (candidato.empresa_id <> p_empresa_id or not candidato.ativo
     or candidato.merged_into_client_id is not null
     or public.chave_numero_br(candidato.whatsapp) is distinct from p_numero) then
    raise exception 'Identidade indisponível' using errcode='HS422';
  end if;
  select id, pontuacao, proxima into melhor_id, melhor, segundo
  from (select id, pontuacao, lead(pontuacao) over (order by pontuacao desc,id) as proxima
          from (select id, similarity(lower(normalize(nome)),lower(normalize(nome_pedido))) as pontuacao
                from public.clientes where empresa_id=p_empresa_id and ativo
                  and merged_into_client_id is null and public.chave_numero_br(whatsapp)=p_numero) nomes
       ) ordenados order by pontuacao desc,id limit 1;
  if melhor >= 0.72::real then
    if segundo = melhor or (candidato.id is not null and melhor_id <> candidato.id) then
      raise exception 'Identidade indisponível' using errcode='HS422';
    end if;
    return jsonb_build_object('cliente_id',melhor_id,'cliente_criado',false,
                              'cliente_concorrente',melhor_id <> p_cliente_id);
  end if;
  if candidato.id is not null or (melhor_id is null and exists (
     select 1 from public.clientes where empresa_id=p_empresa_id and public.chave_numero_br(whatsapp)=p_numero
  )) then raise exception 'Identidade indisponível' using errcode='HS422'; end if;
  compartilhado := melhor_id is not null;
  if compartilhado then
    update public.clientes set shared_phone_family=true where empresa_id=p_empresa_id
      and ativo and merged_into_client_id is null and public.chave_numero_br(whatsapp)=p_numero
      and not shared_phone_family;
  end if;
  insert into public.clientes(id,empresa_id,nome,whatsapp,ativo,shared_phone_family,observacoes)
    values(p_cliente_id,p_empresa_id,nome_pedido,p_numero,true,compartilhado,nullif(p_cliente_novo->>'observacoes',''));
  return jsonb_build_object('cliente_id',p_cliente_id,'cliente_criado',true,'cliente_concorrente',false);
end $$;

create function public.agendamento_publico_criar_identidade(
  p_empresa_id uuid,p_numero text,p_cliente_id uuid,p_cliente_novo jsonb,p_agendamento jsonb,p_evento jsonb
) returns jsonb language plpgsql set search_path=pg_catalog, public, pg_temp as $$
declare identidade jsonb;
begin
  identidade := public.cliente_resolver_reserva_037(p_empresa_id,p_numero,p_cliente_id,p_cliente_novo);
  return public.agendamento_publico_criar(p_empresa_id,p_numero,(identidade->>'cliente_id')::uuid,
    p_cliente_novo,p_agendamento,p_evento) || identidade;
end $$;
create function public.agendamento_publico_atendimento_criar_identidade(
  p_empresa_id uuid,p_numero text,p_cliente_id uuid,p_cliente_novo jsonb,p_data date,
  p_etapas jsonb,p_disp_versao bigint,p_evento jsonb
) returns jsonb language plpgsql set search_path=pg_catalog, public, pg_temp as $$
declare identidade jsonb;
begin
  identidade := public.cliente_resolver_reserva_037(p_empresa_id,p_numero,p_cliente_id,p_cliente_novo);
  return public.agendamento_publico_atendimento_criar(p_empresa_id,p_numero,(identidade->>'cliente_id')::uuid,
    p_cliente_novo,p_data,p_etapas,p_disp_versao,p_evento) || identidade;
end $$;

create function public.clientes_mesclar(
  p_empresa_id uuid,p_unidade_id uuid,p_origem_id uuid,p_destino_id uuid,
  p_match_trigger text,p_similarity_score real
) returns jsonb language plpgsql set search_path=pg_catalog, public, pg_temp as $$
declare
  auditoria public.client_merge_audit%rowtype;
  origem public.clientes%rowtype;
  destino public.clientes%rowtype;
begin
  if p_empresa_id is null or p_unidade_id is null or p_origem_id is null or p_destino_id is null
     or p_origem_id = p_destino_id or coalesce(btrim(p_match_trigger),'') = ''
     or p_similarity_score not between 0 and 1 then
    raise exception 'Parâmetros inválidos' using errcode='22023';
  end if;
  if not exists (select 1 from public.unidades where id=p_unidade_id and empresa_id=p_empresa_id and ativo) then
    raise exception 'Recurso indisponível' using errcode='HS404';
  end if;
  -- Uma mescla/desmescla por empresa por vez. Com reservas, travar clientes sempre na ordem do ID.
  perform pg_advisory_xact_lock(hashtextextended('mescla:'||p_empresa_id::text,0));
  perform id from public.clientes where empresa_id=p_empresa_id and id in (p_origem_id,p_destino_id)
    order by id for update;
  select * into origem from public.clientes where empresa_id=p_empresa_id and id=p_origem_id;
  select * into destino from public.clientes where empresa_id=p_empresa_id and id=p_destino_id;
  if origem.id is null or destino.id is null then raise exception 'Recurso indisponível' using errcode='HS404'; end if;
  if not origem.ativo or not destino.ativo or origem.merged_into_client_id is not null
     or destino.merged_into_client_id is not null or exists (select 1 from public.clientes
       where empresa_id=p_empresa_id and merged_into_client_id=p_origem_id) then
    raise exception 'Conflito de mescla' using errcode='HS409';
  end if;
  update public.clientes set merged_into_client_id=p_destino_id where id=p_origem_id and empresa_id=p_empresa_id;
  insert into public.client_merge_audit(empresa_id,unidade_id,source_client_id,target_client_id,
    match_trigger,similarity_score,snapshot_before_json) values
    (p_empresa_id,p_unidade_id,p_origem_id,p_destino_id,p_match_trigger,p_similarity_score,
     jsonb_build_object('merged_into_client_id',origem.merged_into_client_id))
    returning * into auditoria;
  return to_jsonb(auditoria);
end $$;

create function public.clientes_desfazer_mescla(p_empresa_id uuid,p_unidade_id uuid,p_auditoria_id uuid)
returns jsonb language plpgsql set search_path=pg_catalog, public, pg_temp as $$
declare auditoria public.client_merge_audit%rowtype;
begin
  if p_empresa_id is null or p_unidade_id is null or p_auditoria_id is null then
    raise exception 'Parâmetros inválidos' using errcode='22023';
  end if;
  if not exists (select 1 from public.unidades where id=p_unidade_id and empresa_id=p_empresa_id and ativo) then
    raise exception 'Recurso indisponível' using errcode='HS404';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mescla:'||p_empresa_id::text,0));
  select * into auditoria from public.client_merge_audit
    where empresa_id=p_empresa_id and unidade_id=p_unidade_id and id=p_auditoria_id for update;
  if not found then raise exception 'Recurso indisponível' using errcode='HS404'; end if;
  perform id from public.clientes where id=auditoria.source_client_id and empresa_id=p_empresa_id for update;
  if auditoria.undone_at is not null or clock_timestamp() >= auditoria.created_at + interval '24 hours' then
    raise exception 'Reversão indisponível' using errcode='HS409';
  end if;
  begin
    update public.clientes set merged_into_client_id=(auditoria.snapshot_before_json->>'merged_into_client_id')::uuid
      where empresa_id=p_empresa_id and id=auditoria.source_client_id and merged_into_client_id=auditoria.target_client_id;
    if not found then raise exception 'Conflito de mescla' using errcode='HS409'; end if;
  exception when unique_violation then
    -- Outro perfil pode ter ocupado o índice parcial durante a janela da reversão.
    raise exception 'Conflito de titularidade' using errcode='HS409';
  end;
  update public.client_merge_audit set undone_at=clock_timestamp() where id=auditoria.id returning * into auditoria;
  return to_jsonb(auditoria);
end $$;

revoke all on function public.cliente_resolver_reserva_037(uuid,text,uuid,jsonb),
  public.agendamento_publico_criar_identidade(uuid,text,uuid,jsonb,jsonb,jsonb),
  public.agendamento_publico_atendimento_criar_identidade(uuid,text,uuid,jsonb,date,jsonb,bigint,jsonb),
  public.clientes_mesclar(uuid,uuid,uuid,uuid,text,real),
  public.clientes_desfazer_mescla(uuid,uuid,uuid) from public,anon,authenticated;

-- As RPCs SECURITY INVOKER seguem o modelo do backend service_role.
-- Apenas o mínimo necessário às RPCs da auditoria.
grant select, insert on public.client_merge_audit to service_role;
grant update(undone_at) on public.client_merge_audit to service_role;
grant execute on function public.cliente_resolver_reserva_037(uuid,text,uuid,jsonb),
  public.agendamento_publico_criar_identidade(uuid,text,uuid,jsonb,jsonb,jsonb),
  public.agendamento_publico_atendimento_criar_identidade(uuid,text,uuid,jsonb,date,jsonb,bigint,jsonb),
  public.clientes_mesclar(uuid,uuid,uuid,uuid,text,real),
  public.clientes_desfazer_mescla(uuid,uuid,uuid) to service_role;
commit;
