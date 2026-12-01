-- Rollback da migration 030 (D-104): tira o histórico das metas, a RPC meta_definir e o dia de corte.
-- O histórico gravado se perde (o gatilho de imutabilidade sai junto com a tabela). O backend sem a
-- 030 volta a gravar a meta direto, sem motivo nem histórico; a trava do mês fechado (D-103) segue.
begin;
drop trigger if exists trg_metas_historico on public.metas;
drop function if exists public.meta_definir(uuid, uuid, text, text, int, text, uuid);
drop function if exists public.metas_registrar_historico();
drop table if exists public.metas_historico;
drop function if exists public.metas_historico_imutavel();
alter table public.empresas drop column if exists metas_dia_corte;
commit;
