-- Migration 033 — Desempenho da ocupação (D-096) + índices seletivos de FKs operacionais quentes (D-117)
-- Autorizada pelo Platform Owner em 2026-12-02 (D-117).
-- Zero tabelas ou colunas novas: cria apenas 20 índices (2 D-096 + 18 FKs quentes sem redundância)
-- e 1 RPC read-only (service_role-only) com equivalência comprovada ao motor de ocupação/desempenho.

begin;

-- ============================================================================
-- 1. D-096: Índices de vínculo checkout <-> agendamento + RPC comandas_por_agendamentos
-- ============================================================================

create index if not exists ix_comandos_empresa_agendamento_checkout
  on public.comandos (empresa_id, lower(btrim(snapshot->'request'->'raw'->>'agendamentoId')))
  where snapshot->'request'->'raw'->>'agendamentoId' is not null;

create index if not exists ix_comandos_empresa_agendamentos_grupo
  on public.comandos (empresa_id)
  where jsonb_typeof(snapshot->'request'->'raw'->'agendamentoIds') = 'array';

create or replace function public.comandas_por_agendamentos(
  p_empresa_id uuid,
  p_agendamento_ids text[],
  p_comanda_ids uuid[],
  p_inicio date default null,
  p_fim date default null
)
returns table (
  id uuid,
  empresa_id uuid,
  data date,
  status text,
  cliente_id uuid,
  agendamento_checkout text,
  agendamentos_checkout text
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with norm as (
    select coalesce(
      array_agg(distinct lower(btrim(x))) filter (where x is not null and btrim(x) <> ''),
      array[]::text[]
    ) as ag_ids
    from unnest(coalesce(p_agendamento_ids, array[]::text[])) as x
  ),
  hits as (
    select c.id
    from public.comandos c, norm
    where c.empresa_id = p_empresa_id
      and cardinality(norm.ag_ids) > 0
      and c.snapshot->'request'->'raw'->>'agendamentoId' is not null
      and lower(btrim(c.snapshot->'request'->'raw'->>'agendamentoId')) = any(norm.ag_ids)
      and (p_inicio is null or p_fim is null or c.data < p_inicio or c.data > p_fim)
    union
    select c.id
    from public.comandos c
    where c.empresa_id = p_empresa_id
      and coalesce(cardinality(p_comanda_ids), 0) > 0
      and c.id = any(p_comanda_ids)
      and (p_inicio is null or p_fim is null or c.data < p_inicio or c.data > p_fim)
    union
    select c.id
    from public.comandos c, norm
    where c.empresa_id = p_empresa_id
      and cardinality(norm.ag_ids) > 0
      and jsonb_typeof(c.snapshot->'request'->'raw'->'agendamentoIds') = 'array'
      and exists (
        select 1
        from jsonb_array_elements_text(c.snapshot->'request'->'raw'->'agendamentoIds') as elem
        where lower(btrim(elem)) = any(norm.ag_ids)
      )
      and (p_inicio is null or p_fim is null or c.data < p_inicio or c.data > p_fim)
  )
  select
    c.id,
    c.empresa_id,
    c.data,
    c.status,
    c.cliente_id,
    (c.snapshot->'request'->'raw'->'agendamentoId')::text as agendamento_checkout,
    (c.snapshot->'request'->'raw'->'agendamentoIds')::text as agendamentos_checkout
  from hits h
  join public.comandos c on c.id = h.id
  where c.empresa_id = p_empresa_id
  order by c.id;
$$;

revoke all on function public.comandas_por_agendamentos(uuid, text[], uuid[], date, date) from public, anon, authenticated;
grant execute on function public.comandas_por_agendamentos(uuid, text[], uuid[], date, date) to service_role;

-- ============================================================================
-- 2. 18 índices seletivos de FKs operacionais quentes (sem redundância com 001-032)
-- ============================================================================

create index if not exists ix_agendamentos_empresa_cliente
  on public.agendamentos (empresa_id, cliente_id)
  where cliente_id is not null;

create index if not exists ix_agendamentos_empresa_servico
  on public.agendamentos (empresa_id, servico_id)
  where servico_id is not null;

create index if not exists ix_agendamentos_empresa_profissional_data
  on public.agendamentos (empresa_id, profissional_id, data)
  where profissional_id is not null;

create index if not exists ix_comandos_empresa_cliente
  on public.comandos (empresa_id, cliente_id)
  where cliente_id is not null;

create index if not exists ix_comando_itens_comando
  on public.comando_itens (comando_id);

create index if not exists ix_comando_itens_servico
  on public.comando_itens (servico_id)
  where servico_id is not null;

create index if not exists ix_comando_pagamentos_comando
  on public.comando_pagamentos (comando_id);

create index if not exists ix_comando_gorjetas_comando
  on public.comando_gorjetas (comando_id);

create index if not exists ix_caixa_movimentos_empresa_comando
  on public.caixa_movimentos (empresa_id, comando_id)
  where comando_id is not null;

create index if not exists ix_produto_estoque_movimentos_comando
  on public.produto_estoque_movimentos (comando_id)
  where comando_id is not null;

create index if not exists ix_agendamento_eventos_empresa_agendamento
  on public.agendamento_eventos (empresa_id, agendamento_id);

create index if not exists ix_comanda_estorno_itens_empresa_comando
  on public.comanda_estorno_itens (empresa_id, comando_id);

create index if not exists ix_comanda_estorno_gorjetas_empresa_comando
  on public.comanda_estorno_gorjetas (empresa_id, comando_id);

create index if not exists ix_lista_espera_empresa_cliente
  on public.lista_espera (empresa_id, cliente_id)
  where cliente_id is not null;

create index if not exists ix_agendamento_series_empresa_cliente
  on public.agendamento_series (empresa_id, cliente_id);

create index if not exists ix_assinaturas_empresa_plano
  on public.assinaturas (empresa_id, plano_id);

create index if not exists ix_assinatura_usos_empresa_servico
  on public.assinatura_usos (empresa_id, servico_id);

create index if not exists ix_profissional_servicos_empresa_servico
  on public.profissional_servicos (empresa_id, servico_id);

commit;
