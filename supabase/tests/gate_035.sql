-- Gate SQL da Migration 035 (D-119):
-- 1) Verifica defaults e colunas em empresas e unidades.
-- 2) Verifica recusa de hex/rgba/mode/logo_path inválidos (anti-CSS-injection e path traversal).
-- 3) Verifica coerência de tokens (tudo nulo ou tudo preenchido).
-- 4) Verifica persistência válida em empresas e override opcional em unidades.
-- 5) Confirma que RLS deny-all continua ativo e anon/authenticated seguem sem acesso.
-- Tudo revertido no fim (zero resíduo).

begin;

do $$
declare
  v_e uuid := gen_random_uuid();
  v_u uuid := gen_random_uuid();
  v_mode text;
  v_rls boolean;
  v_falhou boolean;
begin
  -- 1. Defaults ao inserir empresa e unidade
  insert into public.empresas (id, nome) values (v_e, 'Barbearia Gate 035');
  select theme_mode into v_mode from public.empresas where id = v_e;
  if v_mode <> 'auto' then
    raise exception 'gate_035 bloco 1: default de empresas.theme_mode errado (%)', v_mode;
  end if;

  insert into public.unidades (id, empresa_id, nome) values (v_u, v_e, 'Unidade Centro');
  select theme_mode into v_mode from public.unidades where id = v_u;
  if v_mode is not null then
    raise exception 'gate_035 bloco 1: default de unidades.theme_mode deve ser null (%)', v_mode;
  end if;

  -- 2. Gravação completa válida em empresa e unidade
  update public.empresas
     set logo_path = v_e::text || '/logo.png',
         theme_mode = 'dark',
         theme_primary_hex = '#C59B5F',
         theme_on_primary_hex = '#09090B',
         theme_hover_hex = '#B4884B',
         theme_subtle_rgba = 'rgba(197,155,95,0.12)',
         theme_updated_at = now()
   where id = v_e;

  update public.unidades
     set logo_path = v_e::text || '/unidades/' || v_u::text || '.webp',
         theme_mode = 'light',
         theme_primary_hex = '#18181B',
         theme_on_primary_hex = '#FFFFFF',
         theme_hover_hex = '#27272A',
         theme_subtle_rgba = 'rgba(24,24,27,0.12)',
         theme_updated_at = now()
   where id = v_u;

  -- 3. Recusa de estado parcial (coerência)
  v_falhou := false;
  begin
    update public.empresas set theme_primary_hex = '#18181B', theme_on_primary_hex = null where id = v_e;
  exception when check_violation then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_035 bloco 3: aceitou tema parcial em empresas';
  end if;

  -- 4. Recusa de CSS injection / hex malformado / on_primary fora da whitelist
  v_falhou := false;
  begin
    update public.empresas set theme_primary_hex = '#000;}body{display:none' where id = v_e;
  exception when check_violation then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_035 bloco 4: aceitou hex inválido';
  end if;

  v_falhou := false;
  begin
    update public.empresas set theme_on_primary_hex = '#123456' where id = v_e;
  exception when check_violation then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_035 bloco 4: aceitou on_primary fora de #FFFFFF/#09090B';
  end if;

  v_falhou := false;
  begin
    update public.empresas set theme_mode = 'neon' where id = v_e;
  exception when check_violation then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_035 bloco 4: aceitou theme_mode inválido';
  end if;

  -- 5. Recusa de SVG e path traversal no logo_path
  v_falhou := false;
  begin
    update public.empresas set logo_path = v_e::text || '/logo.svg' where id = v_e;
  exception when check_violation then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_035 bloco 5: aceitou logo.svg';
  end if;

  v_falhou := false;
  begin
    update public.unidades set logo_path = '../' || v_e::text || '/logo.png' where id = v_u;
  exception when check_violation then
    v_falhou := true;
  end;
  if not v_falhou then
    raise exception 'gate_035 bloco 5: aceitou path traversal em unidades.logo_path';
  end if;

  -- 6. Reset limpo para padrão (todos os tokens nulos)
  update public.unidades
     set logo_path = null,
         theme_mode = null,
         theme_primary_hex = null,
         theme_on_primary_hex = null,
         theme_hover_hex = null,
         theme_subtle_rgba = null
   where id = v_u;

  -- 7. RLS e ausência de exposição a anon/authenticated
  for v_rls in
    select c.relrowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname in ('empresas', 'unidades')
  loop
    if not v_rls then
      raise exception 'gate_035 bloco 7: RLS desligado';
    end if;
  end loop;

  if has_table_privilege('anon', 'public.empresas', 'SELECT')
     or has_table_privilege('authenticated', 'public.empresas', 'SELECT')
     or has_table_privilege('anon', 'public.unidades', 'SELECT')
     or has_table_privilege('authenticated', 'public.unidades', 'SELECT') then
    raise exception 'gate_035 bloco 7: anon/authenticated com acesso a empresas/unidades';
  end if;

  raise notice 'OK gate_035: defaults, constraints, coerência, anti-XSS/CSS-injection, override por unidade e RLS verdes.';
end $$;

rollback;
