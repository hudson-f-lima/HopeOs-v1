-- Rollback da Migration 035 (D-119)
begin;

alter table public.unidades
  drop constraint if exists unidades_theme_coerente,
  drop constraint if exists unidades_theme_subtle_rgba_formato,
  drop constraint if exists unidades_theme_hover_hex_formato,
  drop constraint if exists unidades_theme_on_primary_hex_formato,
  drop constraint if exists unidades_theme_primary_hex_formato,
  drop constraint if exists unidades_theme_mode_valido,
  drop constraint if exists unidades_logo_path_formato,
  drop column if exists theme_updated_at,
  drop column if exists theme_subtle_rgba,
  drop column if exists theme_hover_hex,
  drop column if exists theme_on_primary_hex,
  drop column if exists theme_primary_hex,
  drop column if exists theme_mode,
  drop column if exists logo_path;

alter table public.empresas
  drop constraint if exists empresas_theme_coerente,
  drop constraint if exists empresas_theme_subtle_rgba_formato,
  drop constraint if exists empresas_theme_hover_hex_formato,
  drop constraint if exists empresas_theme_on_primary_hex_formato,
  drop constraint if exists empresas_theme_primary_hex_formato,
  drop constraint if exists empresas_theme_mode_valido,
  drop constraint if exists empresas_logo_path_formato,
  drop column if exists theme_updated_at,
  drop column if exists theme_subtle_rgba,
  drop column if exists theme_hover_hex,
  drop column if exists theme_on_primary_hex,
  drop column if exists theme_primary_hex,
  drop column if exists theme_mode,
  drop column if exists logo_path;

commit;
