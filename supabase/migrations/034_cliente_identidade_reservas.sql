-- Migration 034 (D-118): Identidade verificada do Cliente e vínculo multi-reserva / multi-tenant.
-- Resolve o P0 do App Cliente: permite login passwordless progressivo (Supabase Auth)
-- mantendo 100% de compatibilidade com o fluxo visitante (guest-first) e links legados (#t=).
--
-- Segurança:
-- - `cliente_contas` é completamente isolada de `empresa_memberships` (zero privilégio B2B).
-- - `trg_cliente_contas_on_auth_delete` desativa e anonimiza contato ao excluir conta no Auth.
-- - `cliente_reservas_vinculos` exige `agendamento_id` único (1 reserva -> no máximo 1 conta),
--   impedindo sequestro por claim concorrente ou link vazado (`HS409 TOKEN_JA_VINCULADO`).
-- - Telefones compartilhados em família (`clientes`, 027) nunca se misturam: cada vínculo é
--   explícito por sessão autenticada ou prova criptográfica de posse de token válido não expirado.
-- - Todas as tabelas têm RLS deny-all (`anon`/`authenticated` sem acesso; só `service_role`).

begin;

-- 1. Conta do cliente final (1 linha por auth.users.id que usa o App Cliente)
create table if not exists public.cliente_contas (
  user_id uuid primary key,
  email text null check (email is null or char_length(btrim(email)) between 3 and 254),
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  whatsapp text null check (whatsapp is null or char_length(btrim(whatsapp)) <= 30),
  lembretes_ativos boolean not null default true,
  privacidade_versao text null check (privacidade_versao is null or char_length(btrim(privacidade_versao)) <= 40),
  privacidade_aceito_em timestamptz null,
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ix_cliente_contas_email
  on public.cliente_contas (lower(email))
  where email is not null;

alter table public.cliente_contas enable row level security;
revoke all on table public.cliente_contas from public, anon, authenticated;
grant select, insert, update on table public.cliente_contas to service_role;

-- Trigger ao excluir conta no Supabase Auth: desativa e limpa e-mail/WhatsApp da conta cliente
create or replace function public.cliente_contas_on_auth_delete()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.cliente_contas
     set ativo = false,
         email = null,
         whatsapp = null,
         updated_at = now()
   where user_id = old.id;
  return old;
end;
$$;

revoke all on function public.cliente_contas_on_auth_delete() from public, anon, authenticated;
grant execute on function public.cliente_contas_on_auth_delete() to service_role;

drop trigger if exists trg_cliente_contas_on_auth_delete on auth.users;
create trigger trg_cliente_contas_on_auth_delete
  after delete on auth.users
  for each row execute function public.cliente_contas_on_auth_delete();

-- 2. Vínculo verificado entre conta cliente e cada agendamento (multi-reserva, multi-serviço, multi-tenant)
create table if not exists public.cliente_reservas_vinculos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  unidade_id uuid null references public.unidades(id),
  user_id uuid not null references public.cliente_contas(user_id) on delete cascade,
  cliente_id uuid not null references public.clientes(id) on delete cascade,
  agendamento_id uuid not null references public.agendamentos(id) on delete cascade,
  grupo_id uuid null,
  origem text not null check (origem in ('sessao_autenticada', 'claim_token', 'recorrencia')),
  vinculado_em timestamptz not null default now(),
  constraint uq_cliente_reservas_vinculos_ag unique (agendamento_id)
);

create index if not exists ix_cliente_reservas_vinculos_user_empresa
  on public.cliente_reservas_vinculos (user_id, empresa_id, vinculado_em desc, id asc);

create index if not exists ix_cliente_reservas_vinculos_empresa_cliente
  on public.cliente_reservas_vinculos (empresa_id, cliente_id);

alter table public.cliente_reservas_vinculos enable row level security;
revoke all on table public.cliente_reservas_vinculos from public, anon, authenticated;
grant select, insert, update, delete on table public.cliente_reservas_vinculos to service_role;

-- Integridade multi-tenant no banco: agendamento, cliente e unidade precisam ser da mesma empresa
create or replace function public.cliente_reservas_vinculos_mesma_empresa()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_ag record;
begin
  select id, empresa_id, cliente_id, grupo_id
    into v_ag
    from public.agendamentos
   where id = new.agendamento_id;

  if not found then
    raise exception 'AGENDAMENTO_INEXISTENTE' using errcode = '23503';
  end if;

  if v_ag.empresa_id <> new.empresa_id then
    raise exception 'CROSS_TENANT_AGENDAMENTO' using errcode = '23514';
  end if;

  if v_ag.cliente_id is distinct from new.cliente_id then
    raise exception 'CLIENTE_DIVERGENTE_AGENDAMENTO' using errcode = '23514';
  end if;

  if not exists (
    select 1 from public.clientes c
     where c.id = new.cliente_id and c.empresa_id = new.empresa_id
  ) then
    raise exception 'CROSS_TENANT_CLIENTE' using errcode = '23514';
  end if;

  if new.unidade_id is not null and not exists (
    select 1 from public.unidades u
     where u.id = new.unidade_id and u.empresa_id = new.empresa_id
  ) then
    raise exception 'CROSS_TENANT_UNIDADE' using errcode = '23514';
  end if;

  new.grupo_id := v_ag.grupo_id;
  return new;
end;
$$;

revoke all on function public.cliente_reservas_vinculos_mesma_empresa() from public, anon, authenticated;
grant execute on function public.cliente_reservas_vinculos_mesma_empresa() to service_role;

drop trigger if exists trg_cliente_reservas_vinculos_mesma_empresa on public.cliente_reservas_vinculos;
create trigger trg_cliente_reservas_vinculos_mesma_empresa
  before insert or update of empresa_id, unidade_id, cliente_id, agendamento_id
  on public.cliente_reservas_vinculos
  for each row execute function public.cliente_reservas_vinculos_mesma_empresa();

-- 3. RPC atômica para reivindicar reserva(s) de visitante via prova de posse de token válido (#t=)
create or replace function public.cliente_vincular_acesso_por_token(
  p_user_id uuid,
  p_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_conta public.cliente_contas%rowtype;
  v_acesso public.agendamento_acessos%rowtype;
  v_ag public.agendamentos%rowtype;
  v_ids uuid[];
  v_dono_outro uuid;
  v_novos int := 0;
  v_existentes int := 0;
  v_ins int := 0;
  v_row record;
  v_origem text;
begin
  if p_user_id is null or p_token_hash is null or char_length(btrim(p_token_hash)) <> 64 then
    return jsonb_build_object('encontrado', false, 'vinculados', 0, 'ja_vinculados', 0);
  end if;

  select * into v_conta
    from public.cliente_contas
   where user_id = p_user_id;

  if not found or v_conta.ativo is false then
    raise exception 'CONTA_CLIENTE_INATIVA' using errcode = 'HS403';
  end if;

  -- Exige acesso não revogado E não expirado (evita replay de link antigo vencido).
  select * into v_acesso
    from public.agendamento_acessos
   where token_hash = p_token_hash
     and revogado_em is null
     and expira_em > now();

  if not found then
    return jsonb_build_object('encontrado', false, 'vinculados', 0, 'ja_vinculados', 0);
  end if;

  select * into v_ag
    from public.agendamentos
   where id = v_acesso.agendamento_id
     and empresa_id = v_acesso.empresa_id;

  if not found or v_ag.cliente_id is null then
    return jsonb_build_object('encontrado', false, 'vinculados', 0, 'ja_vinculados', 0);
  end if;

  -- Trava determinística 64-bit cobrindo grupo_id, serie_id ou id individual (zero corrida de claim).
  perform pg_advisory_xact_lock(
    hashtextextended('cliente_vinculo:' || v_ag.empresa_id::text || ':' || coalesce(v_ag.grupo_id, v_ag.serie_id, v_ag.id)::text, 0)
  );

  select array_agg(a.id order by coalesce(a.grupo_seq, 0), a.id)
    into v_ids
    from public.agendamentos a
   where a.empresa_id = v_ag.empresa_id
     and a.cliente_id = v_ag.cliente_id
     and (
       a.id = v_ag.id
       or (v_ag.grupo_id is not null and a.grupo_id = v_ag.grupo_id)
       or (v_ag.serie_id is not null and a.serie_id = v_ag.serie_id)
     );

  if v_ids is null or cardinality(v_ids) = 0 then
    return jsonb_build_object('encontrado', false, 'vinculados', 0, 'ja_vinculados', 0);
  end if;

  -- Anti-takeover: se qualquer etapa já pertence a outra conta verificada, recusa tudo.
  select v.user_id
    into v_dono_outro
    from public.cliente_reservas_vinculos v
   where v.agendamento_id = any(v_ids)
     and v.user_id <> p_user_id
   limit 1;

  if v_dono_outro is not null then
    raise exception 'TOKEN_JA_VINCULADO' using errcode = 'HS409';
  end if;

  for v_row in
    select a.id, a.grupo_id, a.serie_id
      from public.agendamentos a
     where a.id = any(v_ids)
     order by coalesce(a.grupo_seq, 0), a.id
  loop
    if exists (
      select 1 from public.cliente_reservas_vinculos v
       where v.agendamento_id = v_row.id and v.user_id = p_user_id
    ) then
      v_existentes := v_existentes + 1;
    else
      v_origem := case
        when v_ag.serie_id is not null
         and v_row.id <> v_ag.id
         and (v_ag.grupo_id is null or v_row.grupo_id is distinct from v_ag.grupo_id)
        then 'recorrencia'
        else 'claim_token'
      end;

      insert into public.cliente_reservas_vinculos (
        empresa_id, unidade_id, user_id, cliente_id, agendamento_id, grupo_id, origem
      ) values (
        v_ag.empresa_id, null, p_user_id, v_ag.cliente_id, v_row.id, v_row.grupo_id, v_origem
      )
      on conflict (agendamento_id) do nothing;

      get diagnostics v_ins = row_count;
      if v_ins = 0 then
        if exists (
          select 1 from public.cliente_reservas_vinculos v
           where v.agendamento_id = v_row.id and v.user_id <> p_user_id
        ) then
          raise exception 'TOKEN_JA_VINCULADO' using errcode = 'HS409';
        end if;
        v_existentes := v_existentes + 1;
      else
        v_novos := v_novos + 1;
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'encontrado', true,
    'empresa_id', v_ag.empresa_id,
    'cliente_id', v_ag.cliente_id,
    'agendamento_id', v_ag.id,
    'grupo_id', v_ag.grupo_id,
    'vinculados', v_novos,
    'ja_vinculados', v_existentes
  );
end;
$$;

revoke all on function public.cliente_vincular_acesso_por_token(uuid, text) from public, anon, authenticated;
grant execute on function public.cliente_vincular_acesso_por_token(uuid, text) to service_role;

commit;
