-- Migration 032 (D-116):
-- 1. Base de Clientes: consentimento LGPD (fail-closed) + profundidade aprovada (Q4/Q5:
--    aceita_mensagens, opt_out_em, opt_out_origem, aniversario date, apelido, email, cpf).
-- 2. Profissionais: perfil operacional/App Cliente (apelido, cor_agenda, bio, ordem_agenda,
--    aceita_online, foto_path) + dados gerenciais Salão-Parceiro (email, cpf_cnpj, chave_pix,
--    tipo_vinculo, data_nascimento, data_admissao, observacoes).
-- 3. Fix do trigger auth.users -> app_users ao excluir conta no Auth: preserva histórico em
--    app_users (referenciado por ledgers imutáveis), marca ativo=false e zera email para
--    liberar o índice parcial ux_app_users_email (where email is not null, migration 007).
begin;

-- 1. Clientes
alter table public.clientes
  add column if not exists aceita_mensagens boolean not null default false,
  add column if not exists opt_out_em timestamptz null,
  add column if not exists opt_out_origem text null,
  add column if not exists aniversario date null,
  add column if not exists apelido text null,
  add column if not exists email text null,
  add column if not exists cpf text null;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_opt_out_origem' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_opt_out_origem
      check (opt_out_origem is null or opt_out_origem in ('cliente', 'recepcao', 'gestao', 'sistema'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_aniversario_faixa' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_aniversario_faixa
      check (aniversario is null or (aniversario >= date '1900-01-01' and aniversario <= date '2100-01-01'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_opt_out_coerencia' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_opt_out_coerencia
      check (not (aceita_mensagens = true and opt_out_em is not null));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_cpf_digitos' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_cpf_digitos
      check (cpf is null or cpf ~ '^[0-9]{11}$');
  end if;
end $$;

create index if not exists ix_clientes_empresa_aniversario
  on public.clientes (empresa_id, aniversario)
  where ativo = true and aniversario is not null;

create index if not exists ix_clientes_empresa_cpf
  on public.clientes (empresa_id, cpf)
  where cpf is not null;

-- 2. Profissionais
alter table public.profissionais
  add column if not exists apelido text null,
  add column if not exists cor_agenda text null,
  add column if not exists bio text null,
  add column if not exists ordem_agenda integer not null default 100,
  add column if not exists aceita_online boolean not null default true,
  add column if not exists foto_path text null,
  add column if not exists email text null,
  add column if not exists cpf_cnpj text null,
  add column if not exists chave_pix text null,
  add column if not exists tipo_vinculo text null,
  add column if not exists data_nascimento date null,
  add column if not exists data_admissao date null,
  add column if not exists observacoes text null;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_cor_agenda' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_cor_agenda
      check (cor_agenda is null or cor_agenda ~ '^#[0-9a-fA-F]{6}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_ordem_agenda' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_ordem_agenda
      check (ordem_agenda >= 0 and ordem_agenda <= 9999);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_cpf_cnpj' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_cpf_cnpj
      check (cpf_cnpj is null or cpf_cnpj ~ '^[0-9]{11}([0-9]{3})?$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_tipo_vinculo' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_tipo_vinculo
      check (tipo_vinculo is null or tipo_vinculo in ('clt', 'parceiro', 'autonomo', 'socio'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_datas_faixa' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_datas_faixa
      check (
        (data_nascimento is null or (data_nascimento >= date '1900-01-01' and data_nascimento <= date '2100-01-01'))
        and (data_admissao is null or (data_admissao >= date '1950-01-01' and data_admissao <= date '2100-01-01'))
      );
  end if;
end $$;

-- 3. Fix trigger auth.users -> app_users ao excluir conta no Auth
create or replace function public.app_users_on_auth_delete()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.app_users
     set ativo = false,
         email = null,
         updated_at = now()
   where id = old.id;
  return old;
end;
$$;

revoke all on function public.app_users_on_auth_delete() from public, anon, authenticated;
grant execute on function public.app_users_on_auth_delete() to service_role;

drop trigger if exists trg_app_users_on_auth_delete on auth.users;
create trigger trg_app_users_on_auth_delete
  after delete on auth.users
  for each row execute function public.app_users_on_auth_delete();

commit;
