-- Migration 035 — Identidade Visual Multi-Tenant e White-Label (D-119)
-- Adiciona colunas de logotipo e tokens derivados do tema em `empresas` (padrão da rede)
-- e colunas opcionais equivalentes em `unidades` (NULL = herda da empresa).
-- Todos os valores são validados por constraints de formato e coerência no banco,
-- impedindo CSS injection ou estados parciais ilegíveis.

begin;

-- 1. Colunas em public.empresas (padrão da rede / estabelecimento)
alter table public.empresas
  add column if not exists logo_path text null,
  add column if not exists theme_mode text not null default 'auto',
  add column if not exists theme_primary_hex text null,
  add column if not exists theme_on_primary_hex text null,
  add column if not exists theme_hover_hex text null,
  add column if not exists theme_subtle_rgba text null,
  add column if not exists theme_updated_at timestamptz null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'empresas_logo_path_formato') then
    alter table public.empresas add constraint empresas_logo_path_formato
      check (logo_path is null or logo_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/logo\.(jpg|png|webp)$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'empresas_theme_mode_valido') then
    alter table public.empresas add constraint empresas_theme_mode_valido
      check (theme_mode in ('auto', 'light', 'dark'));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'empresas_theme_primary_hex_formato') then
    alter table public.empresas add constraint empresas_theme_primary_hex_formato
      check (theme_primary_hex is null or theme_primary_hex ~ '^#[0-9A-Fa-f]{6}$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'empresas_theme_on_primary_hex_formato') then
    alter table public.empresas add constraint empresas_theme_on_primary_hex_formato
      check (theme_on_primary_hex is null or theme_on_primary_hex in ('#FFFFFF', '#09090B'));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'empresas_theme_hover_hex_formato') then
    alter table public.empresas add constraint empresas_theme_hover_hex_formato
      check (theme_hover_hex is null or theme_hover_hex ~ '^#[0-9A-Fa-f]{6}$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'empresas_theme_subtle_rgba_formato') then
    alter table public.empresas add constraint empresas_theme_subtle_rgba_formato
      check (theme_subtle_rgba is null or theme_subtle_rgba ~ '^rgba\([0-9]{1,3},[0-9]{1,3},[0-9]{1,3},0\.[0-9]{1,2}\)$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'empresas_theme_coerente') then
    alter table public.empresas add constraint empresas_theme_coerente
      check (
        (theme_primary_hex is null and theme_on_primary_hex is null and theme_hover_hex is null and theme_subtle_rgba is null)
        or
        (theme_primary_hex is not null and theme_on_primary_hex is not null and theme_hover_hex is not null and theme_subtle_rgba is not null)
      );
  end if;
end $$;

-- 2. Colunas opcionais em public.unidades (NULL = herda da empresa)
alter table public.unidades
  add column if not exists logo_path text null,
  add column if not exists theme_mode text null,
  add column if not exists theme_primary_hex text null,
  add column if not exists theme_on_primary_hex text null,
  add column if not exists theme_hover_hex text null,
  add column if not exists theme_subtle_rgba text null,
  add column if not exists theme_updated_at timestamptz null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'unidades_logo_path_formato') then
    alter table public.unidades add constraint unidades_logo_path_formato
      check (logo_path is null or logo_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/unidades/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'unidades_theme_mode_valido') then
    alter table public.unidades add constraint unidades_theme_mode_valido
      check (theme_mode is null or theme_mode in ('auto', 'light', 'dark'));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'unidades_theme_primary_hex_formato') then
    alter table public.unidades add constraint unidades_theme_primary_hex_formato
      check (theme_primary_hex is null or theme_primary_hex ~ '^#[0-9A-Fa-f]{6}$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'unidades_theme_on_primary_hex_formato') then
    alter table public.unidades add constraint unidades_theme_on_primary_hex_formato
      check (theme_on_primary_hex is null or theme_on_primary_hex in ('#FFFFFF', '#09090B'));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'unidades_theme_hover_hex_formato') then
    alter table public.unidades add constraint unidades_theme_hover_hex_formato
      check (theme_hover_hex is null or theme_hover_hex ~ '^#[0-9A-Fa-f]{6}$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'unidades_theme_subtle_rgba_formato') then
    alter table public.unidades add constraint unidades_theme_subtle_rgba_formato
      check (theme_subtle_rgba is null or theme_subtle_rgba ~ '^rgba\([0-9]{1,3},[0-9]{1,3},[0-9]{1,3},0\.[0-9]{1,2}\)$');
  end if;

  if not exists (select 1 from pg_constraint where conname = 'unidades_theme_coerente') then
    alter table public.unidades add constraint unidades_theme_coerente
      check (
        (theme_primary_hex is null and theme_on_primary_hex is null and theme_hover_hex is null and theme_subtle_rgba is null)
        or
        (theme_primary_hex is not null and theme_on_primary_hex is not null and theme_hover_hex is not null and theme_subtle_rgba is not null)
      );
  end if;
end $$;

commit;
