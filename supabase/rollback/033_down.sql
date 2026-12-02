-- Rollback da Migration 033 (D-117)
-- Remove os 20 índices criados pela 033 e a RPC read-only comandas_por_agendamentos.

begin;

drop index if exists public.ix_profissional_servicos_empresa_servico;
drop index if exists public.ix_assinatura_usos_empresa_servico;
drop index if exists public.ix_assinaturas_empresa_plano;
drop index if exists public.ix_agendamento_series_empresa_cliente;
drop index if exists public.ix_lista_espera_empresa_cliente;
drop index if exists public.ix_comanda_estorno_gorjetas_empresa_comando;
drop index if exists public.ix_comanda_estorno_itens_empresa_comando;
drop index if exists public.ix_agendamento_eventos_empresa_agendamento;
drop index if exists public.ix_produto_estoque_movimentos_comando;
drop index if exists public.ix_caixa_movimentos_empresa_comando;
drop index if exists public.ix_comando_gorjetas_comando;
drop index if exists public.ix_comando_pagamentos_comando;
drop index if exists public.ix_comando_itens_servico;
drop index if exists public.ix_comando_itens_comando;
drop index if exists public.ix_comandos_empresa_cliente;
drop index if exists public.ix_agendamentos_empresa_profissional_data;
drop index if exists public.ix_agendamentos_empresa_servico;
drop index if exists public.ix_agendamentos_empresa_cliente;

drop function if exists public.comandas_por_agendamentos(uuid, text[], uuid[], date, date);
drop index if exists public.ix_comandos_empresa_agendamentos_grupo;
drop index if exists public.ix_comandos_empresa_agendamento_checkout;

commit;
