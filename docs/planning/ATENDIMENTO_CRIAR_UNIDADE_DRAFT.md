# DRAFT ONLY — Persistência de `unidade_id` no RPC `public.atendimento_criar` (sem número reservado)

> **STATUS: DOC/LAB DRAFT ONLY — NÃO APLICADO, SEM NÚMERO DE MIGRATION RESERVADO, SEM ALTERAÇÃO EM `supabase/migrations/`, `supabase/rollback/` OU `supabase/migrations.lock`.**
>
> Promoção para migration numerada, rollback, atualização do lock e decisão `D-xxx` em `docs/DECISIONS.md` exigem autorização específica do Platform Owner.

## 1. Inventário de migrations e reservas vigentes

| Faixa / Decisão | Estado | Escopo |
|---|---|---|
| `001`–`047` (sem `036`) | Publicadas e travadas em `supabase/migrations.lock` | Imutáveis; `019` cria `atendimento_criar`, `040` adiciona `agendamentos.unidade_id` (nullable), `046` replica `agendamentos.unidade_id` em `checkout_agendamentos_046`, `047` encerra leitura direta das tabelas da `040` |
| `048` (`SAIDA_APPBARBER_V5_SPEC.md` §6) | Reservada (sem DDL) | Pacotes flexíveis |
| `049` (`SAIDA_APPBARBER_V5_SPEC.md`) | Reservada (sem DDL) | Contas a pagar e recorrência financeira |
| `D-145` (PR `#236`) | Sem número reservado (draft) | Guarda atômica de fechamento de caixa |
| **Esta proposta** | **Sem número reservado (DRAFT ONLY)** | Persistir `unidade_id` em todas as etapas de `public.atendimento_criar`, com validação fail-closed no banco |

## 2. Causa raiz e contrato

- Na `019_atendimento_multiservico.sql` (linhas 125–127), `public.atendimento_criar(uuid, jsonb, uuid)` executa `INSERT INTO public.agendamentos (...)` sem a coluna `unidade_id` (introduzida posteriormente).
- Como `046` (`checkout_agendamentos_046`) replica `agendamentos.unidade_id`, grupos criados via `POST /api/agenda/atendimentos` gravavam `unidade_id = NULL` em `agendamentos` e nos vínculos `046`, gerando indisponibilidade/quebra de isolamento por filial em empresas multiunidade (D-134).
- Nota de schema real (`001`–`047`): `public.profissionais` não possui coluna `unidade_id` (conforme `DECISIONS.md` D-133/D-134); a unidade no banco é validada contra `public.unidades` e `public.membership_units` (paridade com `042_capacity_waitlist_resources.sql:agendamento_criar`).
- **Sem alteração de assinatura**: preserva `public.atendimento_criar(p_empresa_id uuid, p_etapas jsonb, p_created_by uuid default null) returns jsonb`, `security definer`, `set search_path = pg_catalog, public, pg_temp` e `grant execute ... to service_role` (revogado de `public`, `anon`, `authenticated`).
- **Sem backfill e sem regra financeira**: registros legados com `unidade_id IS NULL` permanecem intactos (D-013); valores em centavos (`valor_centavos`) não são alterados.
- **Regras no banco (defesa em profundidade)**:
  1. Cada etapa pode informar `unidade_id` no elemento JSONB `p_etapas` (derivado exclusivamente de `req.auth` no backend).
  2. Se informada, `unidade_id` deve existir e estar ativa em `public.unidades` para `p_empresa_id` (`HS422 UNIDADE_INVALIDA`).
  3. Multi-profissional na mesma unidade é preservado; etapas com unidades distintas falham fechado (`HS422 UNIDADE_CONFLITO`) e mistura de etapa com unidade explícita e etapa sem unidade falha fechado (`HS422 UNIDADE_OBRIGATORIA`) antes de qualquer `INSERT`.
  4. Compatibilidade `N-1` (API antiga omitindo `unidade_id` em todas as etapas): resolve para a única unidade ativa vinculada à membership do ator (`v_actor_unit_count = 1`) ou para a única unidade ativa da empresa (`v_unit_total = 1`). Em empresa multiunidade sem unidade resolvível, falha fechado (`HS422 UNIDADE_OBRIGATORIA`).
  5. Quando `p_created_by IS NOT NULL` e a membership ativa do ator possui vínculos explícitos em `public.membership_units`, a unidade resolvida do grupo deve pertencer às unidades autorizadas do ator (`HS403 UNIT_NOT_AUTHORIZED`).
  6. Travas `pg_advisory_xact_lock` em ordem determinística (`ORDER BY 1`) e conferência de conflitos (`HS409`) preservadas integralmente.

## 3. SQL proposto (UP — DRAFT ONLY)

```sql
-- DRAFT ONLY: não aplicar em produção sem autorização do Platform Owner e promoção com número/lock.
begin;

create or replace function public.atendimento_criar(
  p_empresa_id uuid,
  p_etapas jsonb,
  p_created_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_n int;
  v_data date;
  v_cli uuid;
  v_buffer int;
  v_grupo uuid := gen_random_uuid();
  v_e jsonb;
  v_i int := 0;
  v_prof uuid; v_serv uuid; v_hora time; v_dur int; v_ini int; v_fim int;
  v_etapa_unid uuid;
  v_unidade uuid := null;
  v_has_explicit_unid boolean := false;
  v_has_omitted_unid boolean := false;
  v_unit_total int := 0;
  v_unit_unica uuid := null;
  v_membership_id uuid := null;
  v_membership_role text := null;
  v_actor_unit_count int := 0;
  v_actor_unit_unica uuid := null;
  v_conflitos jsonb;
  v_row public.agendamentos%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_chave text;
begin
  if p_empresa_id is null then raise exception 'empresa_id obrigatorio' using errcode = 'P0001'; end if;
  if p_etapas is null or jsonb_typeof(p_etapas) <> 'array' then raise exception 'etapas invalidas' using errcode = 'P0001'; end if;
  v_n := jsonb_array_length(p_etapas);
  if v_n < 1 or v_n > 6 then raise exception 'atendimento deve ter de 1 a 6 etapas' using errcode = 'P0001'; end if;
  if p_created_by is not null then
    select m.id, m.role::text into v_membership_id, v_membership_role
      from public.empresa_memberships m
     where m.user_id = p_created_by and m.empresa_id = p_empresa_id and m.status = 'ativo'
     limit 1;
    if v_membership_id is null then
      raise exception 'ator sem membership ativa na empresa' using errcode = 'P0001';
    end if;
    if v_membership_role not in ('admin', 'gestor') then
      select count(*), (case when count(*) = 1 then min(mu.unit_id::text)::uuid else null end)
        into v_actor_unit_count, v_actor_unit_unica
        from public.membership_units mu
        join public.unidades u on u.id = mu.unit_id and u.empresa_id = p_empresa_id and u.ativo is not false
       where mu.membership_id = v_membership_id;
    end if;
  end if;

  select count(*), (case when count(*) = 1 then min(u.id::text)::uuid else null end)
    into v_unit_total, v_unit_unica
    from public.unidades u
   where u.empresa_id = p_empresa_id and u.ativo is not false;

  v_data := (p_etapas->0->>'data')::date;
  v_cli := nullif(p_etapas->0->>'cliente_id', '')::uuid;
  if v_data is null then raise exception 'data obrigatoria' using errcode = 'P0001'; end if;
  if v_cli is not null and not exists (select 1 from public.clientes where id = v_cli and empresa_id = p_empresa_id) then
    raise exception 'cliente nao encontrado: %', v_cli using errcode = 'P0001';
  end if;

  -- Validação de cada etapa antes de travar: mesmo dia, mesmo cliente, cadastro da empresa e mesma unidade.
  for v_e in select e from jsonb_array_elements(p_etapas) as e loop
    v_prof := nullif(v_e->>'profissional_id', '')::uuid;
    v_serv := nullif(v_e->>'servico_id', '')::uuid;
    v_dur := coalesce(nullif(v_e->>'duracao_min', '')::int, 0);
    if v_prof is null or v_serv is null or (v_e->>'horario') is null then
      raise exception 'profissional, servico e horario obrigatorios em cada etapa' using errcode = 'P0001';
    end if;
    if (v_e->>'data')::date is distinct from v_data then raise exception 'etapas em dias diferentes' using errcode = 'P0001'; end if;
    if nullif(v_e->>'cliente_id', '')::uuid is distinct from v_cli then raise exception 'etapas de clientes diferentes' using errcode = 'P0001'; end if;
    if v_dur <= 0 or v_dur > 600 then raise exception 'duracao invalida' using errcode = 'P0001'; end if;

    if not exists (
      select 1 from public.profissionais p
       where p.id = v_prof and p.empresa_id = p_empresa_id
    ) then
      raise exception 'profissional nao encontrado: %', v_prof using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.servicos where id = v_serv and empresa_id = p_empresa_id) then
      raise exception 'servico nao encontrado: %', v_serv using errcode = 'P0001';
    end if;

    v_etapa_unid := nullif(v_e->>'unidade_id', '')::uuid;
    if v_etapa_unid is not null then
      if not exists (
        select 1 from public.unidades u
         where u.id = v_etapa_unid and u.empresa_id = p_empresa_id and u.ativo is not false
      ) then
        raise exception 'UNIDADE_INVALIDA' using errcode = 'HS422';
      end if;
      v_has_explicit_unid := true;
      if v_has_omitted_unid then
        raise exception 'UNIDADE_OBRIGATORIA' using errcode = 'HS422';
      end if;
      if v_unidade is not null and v_unidade <> v_etapa_unid then
        raise exception 'UNIDADE_CONFLITO' using errcode = 'HS422';
      end if;
      v_unidade := v_etapa_unid;
    else
      v_has_omitted_unid := true;
      if v_has_explicit_unid then
        raise exception 'UNIDADE_OBRIGATORIA' using errcode = 'HS422';
      end if;
    end if;
  end loop;

  if v_membership_id is not null and v_membership_role not in ('admin', 'gestor') then
    if v_actor_unit_count = 0 then
      raise exception 'UNIT_NOT_AUTHORIZED' using errcode = 'HS403';
    end if;
    if v_unidade is null then
      if v_actor_unit_count = 1 then
        v_unidade := v_actor_unit_unica;
      else
        raise exception 'UNIDADE_OBRIGATORIA' using errcode = 'HS422';
      end if;
    elsif not exists (
      select 1 from public.membership_units mu
       where mu.membership_id = v_membership_id and mu.unit_id = v_unidade
    ) then
      raise exception 'UNIT_NOT_AUTHORIZED' using errcode = 'HS403';
    end if;
  elsif v_unidade is null then
    if v_unit_total = 1 then
      v_unidade := v_unit_unica;
    elsif v_unit_total > 1 then
      raise exception 'UNIDADE_OBRIGATORIA' using errcode = 'HS422';
    end if;
  end if;

  -- Travas em ordem fixa (mesma chave do agendamento_criar): sem deadlock entre duas reservas.
  for v_chave in
    select distinct 'agenda:' || p_empresa_id || ':' || (e->>'profissional_id') || ':' || v_data
      from jsonb_array_elements(p_etapas) as e order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_chave, 0));
  end loop;

  select coalesce(buffer_min, 0) into v_buffer from public.empresas where id = p_empresa_id;

  for v_e in select e from jsonb_array_elements(p_etapas) as e loop
    v_i := v_i + 1;
    v_prof := (v_e->>'profissional_id')::uuid;
    v_serv := (v_e->>'servico_id')::uuid;
    v_hora := (v_e->>'horario')::time;
    v_dur := (v_e->>'duracao_min')::int;
    v_ini := extract(hour from v_hora)::int * 60 + extract(minute from v_hora)::int;
    v_fim := v_ini + v_dur;

    select jsonb_agg(jsonb_build_object('etapa', v_i, 'id', a.id, 'horario', a.horario, 'duracaoMin', a.duracao_min, 'status', a.status))
      into v_conflitos
    from public.agendamentos a
    where a.empresa_id = p_empresa_id
      and a.profissional_id = v_prof
      and a.data = v_data
      and a.status not in ('cancelado', 'no_show', 'reagendado')
      and (
        (a.grupo_id is distinct from v_grupo
          and (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int) < v_fim + v_buffer
          and v_ini < (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int + a.duracao_min + v_buffer))
        or (a.grupo_id = v_grupo
          and (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int) < v_fim
          and v_ini < (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int + a.duracao_min))
      );
    if v_conflitos is not null then
      raise exception 'SCHEDULE_CONFLICT' using errcode = 'HS409', detail = v_conflitos::text;
    end if;

    insert into public.agendamentos (empresa_id, unidade_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min, valor_centavos, status, grupo_id, grupo_seq, created_by)
    values (p_empresa_id, v_unidade, v_cli, v_prof, v_serv, v_data, v_hora, v_dur,
            coalesce(nullif(v_e->>'valor_centavos', '')::int, 0), 'agendado', v_grupo, v_i, p_created_by)
    returning * into v_row;
    v_out := v_out || to_jsonb(v_row);
  end loop;

  return jsonb_build_object('grupo_id', v_grupo, 'agendamentos', v_out);
end $$;

revoke all on function public.atendimento_criar(uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.atendimento_criar(uuid, jsonb, uuid) to service_role;

commit;
```

## 4. Rollback proposto (DOWN — DRAFT ONLY)

Reaplica integralmente a definição original de `public.atendimento_criar(uuid, jsonb, uuid)` de `supabase/migrations/019_atendimento_multiservico.sql` (linhas 26–136), preservando `revoke all ... from public, anon, authenticated` e `grant execute ... to service_role`, sem alterar nem apagar linhas gravadas em `agendamentos` ou `checkout_agendamentos_046`.

## 5. Roteiro de verificação em PostgreSQL 17/16 descartável (quando disponível)

1. Subir PG17 descartável e aplicar `001`–`046` (sem `036`).
2. **RED (sobre `019`)**: executar `atendimento_criar` com 2 etapas na unidade A -> observar `agendamentos.unidade_id IS NULL` em ambas etapas e `checkout_agendamentos_046.unidade_id IS NULL` após checkout.
3. Aplicar o SQL da §3 em sessão descartável.
4. **GREEN**:
   - Grupo 2 etapas multi-pro na unidade A -> `agendamentos.unidade_id = UA` nas 2 linhas e `checkout_agendamentos_046.unidade_id = UA` nas 2 linhas.
   - `profissional B` para ator restrito a UA -> `HS403`, 0 linhas gravadas.
   - Cross-unit (`PA` em UA + `PB` em UB) -> `HS422 UNIDADE_CONFLITO`, 0 linhas gravadas.
   - Escopo ambíguo (`unidade_id = NULL` em empresa com 2 unidades ativas) -> `HS422 UNIDADE_OBRIGATORIA`, 0 linhas gravadas.
   - Privilégios: `has_function_privilege('anon'|'authenticated', 'atendimento_criar(uuid, jsonb, uuid)', 'execute') = false` e `'service_role' = true`.
   - Concorrência: reutilizar `supabase/tests/concurrency_atendimento.sh` -> 1 sucesso (2 etapas UA) e 1 `HS409` (0 etapas parciais).
