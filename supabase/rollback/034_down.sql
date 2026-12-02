-- Rollback da Migration 034 (D-118)
begin;

drop function if exists public.cliente_vincular_acesso_por_token(uuid, text);
drop trigger if exists trg_cliente_reservas_vinculos_mesma_empresa on public.cliente_reservas_vinculos;
drop function if exists public.cliente_reservas_vinculos_mesma_empresa();
drop table if exists public.cliente_reservas_vinculos;
drop trigger if exists trg_cliente_contas_on_auth_delete on auth.users;
drop function if exists public.cliente_contas_on_auth_delete();
drop table if exists public.cliente_contas;

commit;
