-- Migration 043 — Substituir o dia de escala numa transação (D-130). Autorizada pelo Platform Owner em
-- 2026-12-07 (opção 3 da auditoria de Escalas; decisões 1–4 do desenho aprovadas). Aplica em produção só no
-- merge (D-010). Desenho: docs/planning/ESCALAS_043_SUBSTITUIR_DIA_DRAFT.md.
--
--   disponibilidade_dias_substituir   para 1–92 datas e 1–50 alvos (unidade ou profissional), tira das datas as
--                                     exceções que a folha do dia gerencia e grava o novo estado, tudo ou nada.
--                                     Unidade: horario/fechamento. Profissional: horario/ausencia. 'bloqueio'
--                                     nunca é tocado. Intervalo maior que a data é fatiado (mesmo id para o
--                                     pedaço de antes, pedaço novo para o de depois; autoria preservada).
--                                     Lista vazia = o dia volta à escala padrão. Nada no passado (R-01/M13).
--                                     O que o próprio profissional marcou (D-046) só ele muda.
-- Sem tabela, coluna ou constraint nova; funções 013/015/023 intactas.
begin;

create or replace function public.disponibilidade_dias_substituir(
  p_empresa_id uuid, p_actor_id uuid, p_hoje date, p_datas date[], p_alvos jsonb, p_decisoes jsonb
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_datas date[];
  v_alvo jsonb;
  v_x jsonb;
  v_prof uuid;
  v_tipos text[];
  v_d date;
  v_row disponibilidade_excecoes%rowtype;
  v_novo disponibilidade_excecoes%rowtype;
  v_profs uuid[] := '{}';
  v_tem_unidade boolean := false;
  v_orig_ids uuid[] := '{}';
  v_novos_ids uuid[] := '{}';
  v_antes jsonb := '[]'::jsonb;
  v_depois jsonb;
  v_linhas int := 0;
  v_noop boolean := false;
  v_tipos_alvo text[];
  v_n int;
begin
  -- ---------- 1. Quem chama e o que chega ----------
  if p_actor_id is null or not exists (select 1 from empresa_memberships
       where empresa_id = p_empresa_id and user_id = p_actor_id and status = 'ativo') then
    raise exception 'disponibilidade: ator sem vínculo ativo na empresa' using errcode = 'P0001';
  end if;
  if p_hoje is null or p_hoje < current_date - 1 or p_hoje > current_date + 1 then
    raise exception 'disponibilidade: data de hoje inválida' using errcode = '22023';
  end if;
  if p_datas is null or cardinality(p_datas) not between 1 and 92 or array_position(p_datas, null) is not null then
    raise exception 'disponibilidade: escolha de 1 a 92 datas' using errcode = '22023';
  end if;
  select array_agg(d order by d) into v_datas from (select distinct d from unnest(p_datas) as d) s;
  if cardinality(v_datas) <> cardinality(p_datas) then
    raise exception 'disponibilidade: data repetida' using errcode = '22023';
  end if;
  if v_datas[1] < p_hoje then
    raise exception 'Não dá para mudar a escala de um dia que já passou.' using errcode = 'P0001';
  end if;
  if p_alvos is null or jsonb_typeof(p_alvos) <> 'array' or jsonb_array_length(p_alvos) not between 1 and 50 then
    raise exception 'disponibilidade: escolha de 1 a 50 alvos' using errcode = '22023';
  end if;

  perform 1 from empresas where id = p_empresa_id for update;

  for v_alvo in select a from jsonb_array_elements(p_alvos) as a loop
    if jsonb_typeof(v_alvo) <> 'object' or jsonb_typeof(coalesce(v_alvo->'excecoes', 'null'::jsonb)) <> 'array' then
      raise exception 'disponibilidade: alvo inválido' using errcode = '22023';
    end if;
    begin
      v_prof := nullif(v_alvo->>'profissionalId', '')::uuid;
    exception when invalid_text_representation then
      raise exception 'disponibilidade: profissional inválido' using errcode = '22023';
    end;
    if v_prof is null then
      if v_tem_unidade then raise exception 'disponibilidade: alvo repetido' using errcode = '22023'; end if;
      v_tem_unidade := true;
    else
      if v_prof = any(v_profs) then raise exception 'disponibilidade: alvo repetido' using errcode = '22023'; end if;
      if not exists (select 1 from profissionais where id = v_prof and empresa_id = p_empresa_id) then
        raise exception 'disponibilidade: profissional não encontrado na empresa' using errcode = 'P0002';
      end if;
      v_profs := v_profs || v_prof;
    end if;
    -- Uma forma por alvo: unidade = 1 fechamento ou 1..N horários; profissional = 1 ausência ou 1..N horários.
    select coalesce(array_agg(distinct x->>'tipo'), '{}'), count(*) into v_tipos_alvo, v_n
      from jsonb_array_elements(v_alvo->'excecoes') as x;
    if exists (select 1 from jsonb_array_elements(v_alvo->'excecoes') as x where jsonb_typeof(x) <> 'object')
       or (v_prof is null and not v_tipos_alvo <@ array['horario', 'fechamento'])
       or (v_prof is not null and not v_tipos_alvo <@ array['horario', 'ausencia'])
       or cardinality(v_tipos_alvo) > 1
       or (v_tipos_alvo && array['fechamento', 'ausencia'] and v_n > 1)
       or v_n > 12 then
      raise exception 'disponibilidade: exceções do alvo inválidas' using errcode = '22023';
    end if;
    begin
      if exists (select 1 from jsonb_array_elements(v_alvo->'excecoes') as x
                  where (x->>'tipo' = 'horario' and (nullif(x->>'inicio', '') is null or nullif(x->>'fim', '') is null
                          or (x->>'fim')::time <= (x->>'inicio')::time))
                     or (x->>'tipo' = 'ausencia' and (nullif(x->>'inicio', '') is not null or nullif(x->>'fim', '') is not null))
                     or (x->>'tipo' = 'fechamento' and ((nullif(x->>'inicio', '') is null) <> (nullif(x->>'fim', '') is null)
                          or (nullif(x->>'inicio', '') is not null and (x->>'fim')::time <= (x->>'inicio')::time)))
                     or char_length(coalesce(x->>'motivo', '')) > 200) then
        raise exception 'disponibilidade: horário inválido' using errcode = '22023';
      end if;
      if exists (select 1 from jsonb_array_elements(v_alvo->'excecoes') with ordinality as a(x, i)
                   join jsonb_array_elements(v_alvo->'excecoes') with ordinality as b(y, j) on a.i < b.j
                  where a.x->>'tipo' = 'horario' and b.y->>'tipo' = 'horario'
                    and (a.x->>'inicio')::time < (b.y->>'fim')::time and (b.y->>'inicio')::time < (a.x->>'fim')::time) then
        raise exception 'disponibilidade: períodos sobrepostos' using errcode = '22023';
      end if;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception 'disponibilidade: horário inválido' using errcode = '22023';
    end;
    v_linhas := v_linhas + v_n * cardinality(v_datas);
  end loop;
  if v_linhas > 2000 then
    raise exception 'disponibilidade: alteração grande demais' using errcode = '22023';
  end if;

  -- ---------- 2. Estado de antes (o que a folha gerencia nas datas) ----------
  for v_alvo in select a from jsonb_array_elements(p_alvos) as a loop
    v_prof := nullif(v_alvo->>'profissionalId', '')::uuid;
    v_tipos := case when v_prof is null then array['horario', 'fechamento'] else array['horario', 'ausencia'] end;
    for v_row in
      select * from disponibilidade_excecoes x
       where x.empresa_id = p_empresa_id and x.profissional_id is not distinct from v_prof and x.tipo = any(v_tipos)
         and exists (select 1 from unnest(v_datas) d where x.data_inicio <= d and x.data_fim >= d)
       order by x.id for update
    loop
      if disponibilidade_excecao_do_profissional(p_empresa_id, v_row)
         and not disponibilidade_ator_e_o_profissional(p_empresa_id, p_actor_id, v_row.profissional_id) then
        raise exception 'Este dia tem uma ausência marcada pelo próprio profissional: só ele pode mudar.' using errcode = 'P0001';
      end if;
      v_orig_ids := v_orig_ids || v_row.id;
      v_antes := v_antes || jsonb_build_array(to_jsonb(v_row) - 'empresa_id');
    end loop;
  end loop;

  -- ---------- 3. Troca, numa subtransação (desfeita se nada mudar de fato) ----------
  begin
    for v_alvo in select a from jsonb_array_elements(p_alvos) as a loop
      v_prof := nullif(v_alvo->>'profissionalId', '')::uuid;
      v_tipos := case when v_prof is null then array['horario', 'fechamento'] else array['horario', 'ausencia'] end;
      foreach v_d in array v_datas loop
        for v_row in
          select * from disponibilidade_excecoes x
           where x.empresa_id = p_empresa_id and x.profissional_id is not distinct from v_prof and x.tipo = any(v_tipos)
             and x.data_inicio <= v_d and x.data_fim >= v_d and not (x.id = any(v_novos_ids))
           order by x.id for update
        loop
          if v_row.data_inicio < v_d and v_row.data_fim > v_d then
            update disponibilidade_excecoes set data_fim = v_d - 1 where id = v_row.id;
            insert into disponibilidade_excecoes (empresa_id, unidade_id, profissional_id, tipo, data_inicio, data_fim, inicio, fim, motivo, created_by)
            values (p_empresa_id, v_row.unidade_id, v_row.profissional_id, v_row.tipo, v_d + 1, v_row.data_fim, v_row.inicio, v_row.fim, v_row.motivo, v_row.created_by)
            returning * into v_novo;
            -- O pedaço de depois ainda pode cobrir outra data escolhida: segue no laço dessa data.
          elsif v_row.data_inicio < v_d then
            update disponibilidade_excecoes set data_fim = v_d - 1 where id = v_row.id;
          elsif v_row.data_fim > v_d then
            update disponibilidade_excecoes set data_inicio = v_d + 1 where id = v_row.id;
          else
            delete from disponibilidade_excecoes where id = v_row.id;
          end if;
        end loop;
        for v_x in select x from jsonb_array_elements(v_alvo->'excecoes') as x loop
          insert into disponibilidade_excecoes (empresa_id, profissional_id, tipo, data_inicio, data_fim, inicio, fim, motivo, created_by)
          values (p_empresa_id, v_prof, v_x->>'tipo', v_d, v_d, nullif(v_x->>'inicio', '')::time, nullif(v_x->>'fim', '')::time,
                  nullif(btrim(coalesce(v_x->>'motivo', '')), ''), p_actor_id)
          returning * into v_novo;
          v_novos_ids := v_novos_ids || v_novo.id;
        end loop;
      end loop;
    end loop;

    -- Nada mudou de fato nas datas escolhidas (mesmo tipo, horas e motivo): desfaz e não grava evento.
    if not exists (
      with antes as (
        select coalesce(a->>'profissional_id', '') p, a->>'tipo' t, d, coalesce(a->>'inicio', '') i, coalesce(a->>'fim', '') f, coalesce(a->>'motivo', '') m
          from jsonb_array_elements(v_antes) a, unnest(v_datas) d
         where (a->>'data_inicio')::date <= d and (a->>'data_fim')::date >= d
      ), depois as (
        select coalesce(x.profissional_id::text, '') p, x.tipo t, d, coalesce(x.inicio::text, '') i, coalesce(x.fim::text, '') f, coalesce(x.motivo, '') m
          from disponibilidade_excecoes x, unnest(v_datas) d
         where x.empresa_id = p_empresa_id and x.data_inicio <= d and x.data_fim >= d
           and ((x.profissional_id is null and v_tem_unidade and x.tipo in ('horario', 'fechamento'))
             or (x.profissional_id = any(v_profs) and x.tipo in ('horario', 'ausencia')))
      )
      (select * from antes except all select * from depois)
      union all
      (select * from depois except all select * from antes)
    ) then
      raise exception using errcode = 'HS000', message = 'sem mudança';
    end if;
  exception when sqlstate 'HS000' then
    v_noop := true;
  end;

  if v_noop then
    return jsonb_build_object('removidas', '[]'::jsonb, 'criadas', '[]'::jsonb, 'mudou', false,
      'versao', (select coalesce(max(seq), 0) from disponibilidade_eventos where empresa_id = p_empresa_id));
  end if;

  -- ---------- 4. Trilha (cadeia 023): o que saiu e o que ficou/entrou ----------
  select coalesce(jsonb_agg(to_jsonb(x) - 'empresa_id' order by x.data_inicio, x.id), '[]'::jsonb) into v_depois
    from disponibilidade_excecoes x
   where x.empresa_id = p_empresa_id
     and (x.id = any(v_orig_ids) or x.id = any(v_novos_ids)
       or (x.created_at = now() and ((x.profissional_id is null and v_tem_unidade) or x.profissional_id = any(v_profs))));
  if jsonb_array_length(v_antes) > 0 then
    insert into disponibilidade_eventos (empresa_id, actor_id, acao, profissional_id, antes, depois, decisoes)
    values (p_empresa_id, p_actor_id, 'excecao_remover', case when cardinality(v_profs) = 1 and not v_tem_unidade then v_profs[1] end,
            v_antes, '[]'::jsonb, coalesce(p_decisoes, '[]'::jsonb));
  end if;
  if jsonb_array_length(v_depois) > 0 then
    insert into disponibilidade_eventos (empresa_id, actor_id, acao, profissional_id, antes, depois, decisoes)
    values (p_empresa_id, p_actor_id, 'excecao_criar', case when cardinality(v_profs) = 1 and not v_tem_unidade then v_profs[1] end,
            '[]'::jsonb, v_depois, coalesce(p_decisoes, '[]'::jsonb));
  end if;
  return jsonb_build_object('removidas', v_antes, 'criadas', v_depois, 'mudou', true,
    'versao', (select coalesce(max(seq), 0) from disponibilidade_eventos where empresa_id = p_empresa_id));
end $$;

revoke all on function public.disponibilidade_dias_substituir(uuid, uuid, date, date[], jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.disponibilidade_dias_substituir(uuid, uuid, date, date[], jsonb, jsonb) to service_role;

commit;
