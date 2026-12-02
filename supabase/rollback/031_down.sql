-- Rollback da migration 031 (D-115): remove apenas as 3 funções RPC novas, sem perda de dados.
begin;

drop function if exists public.agendamento_grupo_remarcar(uuid, uuid, text[], date, jsonb, bigint, timestamptz, uuid);
drop function if exists public.agendamento_grupo_atualizar_status(uuid, uuid, text[], text, uuid);
drop function if exists public.agendamento_publico_atendimento_criar(uuid, text, uuid, jsonb, date, jsonb, bigint, jsonb);

commit;
