-- Migration 030 — Histórico das metas e dia de corte configurável (D-104).
-- Autorizada pelo Platform Owner em 2026-11-30 ("etapa 2 migração aprovada; dia do corte aprovado
-- (configurável)"). Complementa a D-103 (mês fechado não muda, regra do backend). Aplica em produção
-- só no merge.
--
--   metas_historico: um registro por mudança de meta (criação, alteração, remoção), só inclusão.
--     valor_anterior / valor_novo   null quando não havia (criação) ou deixou de haver (remoção)
--     motivo                        texto do app (até 500); obrigatório depois do dia de corte (regra
--                                   do backend, D-104)
--     actor_id                      quem mudou pelo app; null quando a mudança veio por SQL direto
--     pelo_app                      true quando veio pela RPC meta_definir
--     created_at                    clock_timestamp(): ordem exata, mesmo dentro de uma transação
--   Meta original de (profissional, mês, tipo) = o primeiro registro dele. Nenhum dado é calculado
--   aqui; a leitura fica no backend.
--   Gravação: o gatilho trg_metas_historico em `metas` registra TODA mudança, venha de onde vier.
--   A RPC meta_definir grava a meta, o motivo e o autor numa transação só (o motivo e o autor
--   chegam ao gatilho por set_config local). Mudança de valor igual não gera registro.
--   Imutável: update, delete e truncate no histórico falham (mesmo padrão do ledger da 009). Limpar
--   dados exige SQL autorizado com o gatilho desligado (RUNBOOK §4.1).
--   Backfill: cada meta existente ganha um registro 'migracao_030' com o valor de hoje. As alterações
--   anteriores à 030 não foram registradas e não podem ser reconstruídas.
--   empresas.metas_dia_corte: depois deste dia do mês, mudar a meta do mês corrente exige motivo
--   (padrão 10, de 1 a 28).
-- Não toca 001–029. Rollback: supabase/rollback/030_down.sql.
begin;
set local client_min_messages = warning;

alter table public.empresas
  add column if not exists metas_dia_corte smallint not null default 10 check (metas_dia_corte between 1 and 28);

create table if not exists public.metas_historico (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  meta_id uuid null,
  profissional_id uuid not null,
  mes text not null check (mes ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  tipo text not null check (tipo in ('faturamento', 'atendimentos', 'produtos')),
  acao text not null check (acao in ('criacao', 'alteracao', 'remocao', 'migracao_030')),
  valor_anterior int null check (valor_anterior > 0),
  valor_novo int null check (valor_novo > 0),
  motivo text null check (char_length(motivo) between 1 and 500),
  actor_id uuid null,
  pelo_app boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  check (
    acao = 'criacao' and valor_anterior is null and valor_novo is not null
    or acao = 'alteracao' and valor_anterior is not null and valor_novo is not null
    or acao = 'remocao' and valor_anterior is not null and valor_novo is null
    or acao = 'migracao_030' and valor_anterior is null and valor_novo is not null)
);
create index if not exists ix_metas_historico_chave on public.metas_historico (empresa_id, mes, profissional_id, tipo, created_at);

-- Backfill antes do gatilho: o valor vigente de cada meta vira a linha de base.
insert into public.metas_historico (empresa_id, meta_id, profissional_id, mes, tipo, acao, valor_novo, motivo, actor_id, pelo_app, created_at)
select m.empresa_id, m.id, m.profissional_id, m.mes, m.tipo, 'migracao_030', m.valor_alvo,
       'Valor vigente na migração 030; alterações anteriores não foram registradas.', m.updated_by, false, m.updated_at
  from public.metas m
 where not exists (select 1 from public.metas_historico h where h.meta_id = m.id);

-- Só inclusão.
create or replace function public.metas_historico_imutavel() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'histórico de metas imutável: % em %', tg_op, tg_table_name using errcode = 'P0001';
end;
$$;
drop trigger if exists trg_metas_historico_imutavel on public.metas_historico;
create trigger trg_metas_historico_imutavel before update or delete on public.metas_historico
  for each row execute function public.metas_historico_imutavel();
drop trigger if exists trg_metas_historico_imutavel_truncate on public.metas_historico;
create trigger trg_metas_historico_imutavel_truncate before truncate on public.metas_historico
  for each statement execute function public.metas_historico_imutavel();

-- Toda mudança em `metas` vira um registro. Motivo e autor vêm da RPC (set_config local); sem eles,
-- a mudança foi por fora do app e fica com actor_id null e pelo_app false.
create or replace function public.metas_registrar_historico() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_motivo text := nullif(btrim(coalesce(current_setting('hopeos.meta_motivo', true), '')), '');
  v_actor uuid := nullif(coalesce(current_setting('hopeos.meta_actor', true), ''), '')::uuid;
  v_app boolean := v_actor is not null;
begin
  if tg_op = 'INSERT' then
    insert into metas_historico (empresa_id, meta_id, profissional_id, mes, tipo, acao, valor_anterior, valor_novo, motivo, actor_id, pelo_app)
    values (new.empresa_id, new.id, new.profissional_id, new.mes, new.tipo, 'criacao', null, new.valor_alvo, v_motivo, v_actor, v_app);
  elsif tg_op = 'UPDATE' then
    if (new.profissional_id, new.mes, new.tipo) is distinct from (old.profissional_id, old.mes, old.tipo) then
      -- Mudar a chave é tirar uma meta e pôr outra: dois registros, cada um na sua chave.
      insert into metas_historico (empresa_id, meta_id, profissional_id, mes, tipo, acao, valor_anterior, valor_novo, motivo, actor_id, pelo_app)
      values (old.empresa_id, old.id, old.profissional_id, old.mes, old.tipo, 'remocao', old.valor_alvo, null, v_motivo, v_actor, v_app),
             (new.empresa_id, new.id, new.profissional_id, new.mes, new.tipo, 'criacao', null, new.valor_alvo, v_motivo, v_actor, v_app);
    elsif new.valor_alvo is distinct from old.valor_alvo then
      insert into metas_historico (empresa_id, meta_id, profissional_id, mes, tipo, acao, valor_anterior, valor_novo, motivo, actor_id, pelo_app)
      values (new.empresa_id, new.id, new.profissional_id, new.mes, new.tipo, 'alteracao', old.valor_alvo, new.valor_alvo, v_motivo, v_actor, v_app);
    end if;
  else
    insert into metas_historico (empresa_id, meta_id, profissional_id, mes, tipo, acao, valor_anterior, valor_novo, motivo, actor_id, pelo_app)
    values (old.empresa_id, old.id, old.profissional_id, old.mes, old.tipo, 'remocao', old.valor_alvo, null, v_motivo, v_actor, v_app);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_metas_historico on public.metas;
create trigger trg_metas_historico after insert or update or delete on public.metas
  for each row execute function public.metas_registrar_historico();

-- Define, altera ou remove (p_valor_alvo null ou 0) a meta, com motivo e autor, numa transação só.
-- As regras de negócio (mês fechado, motivo depois do corte, quem pode) são do backend; aqui só o
-- vínculo do autor com a empresa, o profissional da empresa e o registro.
create or replace function public.meta_definir(
  p_empresa_id uuid, p_profissional_id uuid, p_mes text, p_tipo text, p_valor_alvo int, p_motivo text, p_actor_id uuid
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_atual metas%rowtype;
  v_nova metas%rowtype;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_acao text;
begin
  if p_actor_id is null or not exists (select 1 from empresa_memberships where empresa_id = p_empresa_id and user_id = p_actor_id and status = 'ativo') then
    raise exception 'meta: autor sem vínculo ativo na empresa' using errcode = 'P0001';
  end if;
  if not exists (select 1 from profissionais where id = p_profissional_id and empresa_id = p_empresa_id) then
    raise exception 'meta: profissional não pertence à empresa' using errcode = 'P0002';
  end if;
  if v_motivo is not null and char_length(v_motivo) > 500 then
    raise exception 'meta: motivo com mais de 500 caracteres' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('meta|' || p_empresa_id || '|' || p_profissional_id || '|' || p_mes || '|' || p_tipo, 0));
  perform set_config('hopeos.meta_motivo', coalesce(v_motivo, ''), true);
  perform set_config('hopeos.meta_actor', p_actor_id::text, true);
  select * into v_atual from metas where empresa_id = p_empresa_id and profissional_id = p_profissional_id and mes = p_mes and tipo = p_tipo for update;
  if coalesce(p_valor_alvo, 0) = 0 then
    if found then delete from metas where id = v_atual.id; v_acao := 'remocao'; else v_acao := 'nenhuma'; end if;
  elsif found then
    if v_atual.valor_alvo = p_valor_alvo then
      v_nova := v_atual; v_acao := 'nenhuma';
    else
      update metas set valor_alvo = p_valor_alvo, updated_by = p_actor_id, updated_at = now() where id = v_atual.id returning * into v_nova;
      v_acao := 'alteracao';
    end if;
  else
    insert into metas (empresa_id, profissional_id, mes, tipo, valor_alvo, created_by, updated_by)
    values (p_empresa_id, p_profissional_id, p_mes, p_tipo, p_valor_alvo, p_actor_id, p_actor_id) returning * into v_nova;
    v_acao := 'criacao';
  end if;
  perform set_config('hopeos.meta_motivo', '', true);
  perform set_config('hopeos.meta_actor', '', true);
  return jsonb_build_object('id', v_nova.id, 'alvo', v_nova.valor_alvo, 'acao', v_acao);
end;
$$;

revoke all on table public.metas_historico from public, anon, authenticated;
alter table public.metas_historico enable row level security;
revoke update, delete, truncate on table public.metas_historico from service_role; -- o padrão do Supabase dá tudo
grant select, insert on table public.metas_historico to service_role;
revoke all on function public.metas_historico_imutavel() from public, anon, authenticated;
revoke all on function public.metas_registrar_historico() from public, anon, authenticated;
revoke all on function public.meta_definir(uuid, uuid, text, text, int, text, uuid) from public, anon, authenticated;
grant execute on function public.meta_definir(uuid, uuid, text, text, int, text, uuid) to service_role;

commit;
