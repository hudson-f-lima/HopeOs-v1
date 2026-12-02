-- Migration 031 — Múltiplos serviços no App Cliente (D-115, Onda 1 do Grupo A).
-- Autorizada formalmente pelo Platform Owner em 2026-12-01 ("Migração 031 aprovada formalmente")
-- a partir de docs/planning/APP_CLIENTE_MULTISERVICO_DRAFT.md. Aplica em produção só no merge.
--
-- Zero tabelas novas e zero alterações de colunas: reutiliza agendamentos.grupo_id/grupo_seq
-- (001/019), chave_numero_br (027), disponibilidade_eventos.seq (023/026) e agendamento_acessos
-- (017). Cria exclusivamente 3 funções SECURITY DEFINER restritas a service_role:
-- 1. agendamento_publico_atendimento_criar: grava visita pública de 1 a 4 serviços + cliente +
--    1 evento origem_link_publico na etapa 1 na mesma transação, com travas em ordem fixa
--    (cliente_numero -> agenda ordenada -> disponibilidade_eventos).
-- 2. agendamento_grupo_atualizar_status: confirma ou cancela todas as etapas de um grupo
--    atomicamente sob FOR UPDATE; se qualquer etapa mudou de status, recusa tudo (HS410).
-- 3. agendamento_grupo_remarcar: remarca o grupo inteiro atomicamente sob FOR UPDATE + travas
--    de agenda ordenadas + versão de escala (026), ignorando o próprio grupo no conflito e
--    movendo os acessos ativos da etapa 1 antiga para a nova etapa 1 na mesma transação.
begin;

create or replace function public.agendamento_publico_atendimento_criar(
  p_empresa_id uuid,
  p_numero text,
  p_cliente_id uuid,
  p_cliente_novo jsonb,
  p_data date,
  p_etapas jsonb,
  p_disp_versao bigint,
  p_evento jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_n int;
  v_cli uuid := p_cliente_id;
  v_criado boolean := false;
  v_concorrente boolean := false;
  v_nome text := btrim(coalesce(p_cliente_novo->>'nome', ''));
  v_versao bigint;
  v_buffer int;
  v_grupo uuid := gen_random_uuid();
  v_chave text;
  v_e jsonb;
  v_i int := 0;
  v_prof uuid;
  v_serv uuid;
  v_hora time;
  v_dur int;
  v_val int;
  v_ini int;
  v_fim int;
  v_fim_ant int := null;
  v_conflitos jsonb;
  v_row public.agendamentos%rowtype;
  v_primeiro_id uuid;
  v_out jsonb := '[]'::jsonb;
  v_payload jsonb := coalesce(p_evento->'payload', '{}'::jsonb);
begin
  if p_empresa_id is null or p_data is null then
    raise exception 'empresa_id e data obrigatorios' using errcode = 'P0001';
  end if;
  if p_numero is null or p_numero !~ '^55[0-9]{10,11}$' then
    raise exception 'numero invalido' using errcode = 'P0001';
  end if;
  if p_evento is null or coalesce(p_evento->>'tipo', '') = '' then
    raise exception 'tipo do evento obrigatorio' using errcode = 'P0001';
  end if;
  if p_etapas is null or jsonb_typeof(p_etapas) <> 'array' then
    raise exception 'etapas invalidas' using errcode = 'P0001';
  end if;
  v_n := jsonb_array_length(p_etapas);
  if v_n < 1 or v_n > 4 then
    raise exception 'visita publica deve ter de 1 a 4 etapas' using errcode = 'P0001';
  end if;

  -- Validação estrutural e de pertencimento ao tenant antes de adquirir travas.
  for v_e in select e from jsonb_array_elements(p_etapas) as e loop
    v_prof := nullif(v_e->>'profissional_id', '')::uuid;
    v_serv := nullif(v_e->>'servico_id', '')::uuid;
    v_dur := coalesce(nullif(v_e->>'duracao_min', '')::int, 0);
    v_val := coalesce(nullif(v_e->>'valor_centavos', '')::int, 0);
    if v_prof is null or v_serv is null or nullif(v_e->>'horario', '') is null then
      raise exception 'profissional, servico e horario obrigatorios em cada etapa' using errcode = 'P0001';
    end if;
    v_hora := (v_e->>'horario')::time;
    if v_dur <= 0 or v_dur > 600 then
      raise exception 'duracao invalida' using errcode = 'P0001';
    end if;
    if v_val < 0 then
      raise exception 'valor invalido' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.profissionais where id = v_prof and empresa_id = p_empresa_id and ativo) then
      raise exception 'profissional invalido: %', v_prof using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.servicos where id = v_serv and empresa_id = p_empresa_id and ativo) then
      raise exception 'servico invalido: %', v_serv using errcode = 'P0001';
    end if;
    v_ini := extract(hour from v_hora)::int * 60 + extract(minute from v_hora)::int;
    v_fim := v_ini + v_dur;
    if v_fim_ant is not null and v_ini < v_fim_ant then
      raise exception 'etapas fora de ordem ou sobrepostas' using errcode = 'P0001';
    end if;
    v_fim_ant := v_fim;
  end loop;

  if (select count(distinct (e->>'servico_id')) from jsonb_array_elements(p_etapas) as e) <> v_n then
    raise exception 'servico duplicado na visita' using errcode = 'P0001';
  end if;

  select coalesce(buffer_min, 0) into v_buffer from public.empresas where id = p_empresa_id;
  if not found then
    raise exception 'empresa nao encontrada' using errcode = 'P0001';
  end if;

  -- Ordem fixa de travas (idêntica à 027 -> 019/026): zero deadlock em concorrência cruzada.
  perform pg_advisory_xact_lock(hashtextextended('cliente_numero:' || p_empresa_id::text || ':' || p_numero, 0));

  for v_chave in
    select distinct 'agenda:' || p_empresa_id::text || ':' || (e->>'profissional_id') || ':' || p_data::text
      from jsonb_array_elements(p_etapas) as e order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_chave, 0));
  end loop;

  if p_disp_versao is not null then
    perform pg_advisory_xact_lock(hashtextextended('disponibilidade_eventos:' || p_empresa_id::text, 0));
    select coalesce(max(seq), 0) into v_versao
      from public.disponibilidade_eventos where empresa_id = p_empresa_id;
    if v_versao <> p_disp_versao then
      raise exception 'ESCALA_MUDOU' using errcode = 'HS412', detail = jsonb_build_object('versao', v_versao)::text;
    end if;
  end if;

  -- Resolve ou cria cliente (mesma regra da 027).
  if v_cli is not null then
    if not exists (select 1 from public.clientes where id = v_cli and empresa_id = p_empresa_id and ativo) then
      raise exception 'cliente nao encontrado: %', v_cli using errcode = 'P0001';
    end if;
  else
    select id into v_cli from public.clientes
      where empresa_id = p_empresa_id and ativo and public.chave_numero_br(whatsapp) = p_numero
      order by created_at, id limit 1;
    if v_cli is not null then
      v_concorrente := true;
    else
      if length(v_nome) < 2 then
        raise exception 'nome obrigatorio' using errcode = 'P0001';
      end if;
      insert into public.clientes (empresa_id, nome, whatsapp, ativo, observacoes, created_by)
        values (p_empresa_id, v_nome, p_numero, true, nullif(p_cliente_novo->>'observacoes', ''), null)
        returning id into v_cli;
      v_criado := true;
    end if;
  end if;

  -- Conferência de conflito + gravação de todas as etapas sob o mesmo grupo_id.
  for v_e in select e from jsonb_array_elements(p_etapas) as e loop
    v_i := v_i + 1;
    v_prof := (v_e->>'profissional_id')::uuid;
    v_serv := (v_e->>'servico_id')::uuid;
    v_hora := (v_e->>'horario')::time;
    v_dur := (v_e->>'duracao_min')::int;
    v_val := coalesce(nullif(v_e->>'valor_centavos', '')::int, 0);
    v_ini := extract(hour from v_hora)::int * 60 + extract(minute from v_hora)::int;
    v_fim := v_ini + v_dur;

    select jsonb_agg(jsonb_build_object('etapa', v_i, 'id', a.id, 'horario', a.horario, 'duracaoMin', a.duracao_min, 'status', a.status))
      into v_conflitos
    from public.agendamentos a
    where a.empresa_id = p_empresa_id
      and a.profissional_id = v_prof
      and a.data = p_data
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

    insert into public.agendamentos (
      empresa_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min,
      valor_centavos, status, grupo_id, grupo_seq, created_by
    ) values (
      p_empresa_id, v_cli, v_prof, v_serv, p_data, v_hora, v_dur,
      v_val, 'agendado', v_grupo, v_i, null
    ) returning * into v_row;

    if v_i = 1 then v_primeiro_id := v_row.id; end if;
    v_out := v_out || to_jsonb(v_row);
  end loop;

  if v_concorrente then v_payload := v_payload || jsonb_build_object('dedup', 'existente_concorrente'); end if;
  v_payload := v_payload || jsonb_build_object('grupo_id', v_grupo, 'etapas_count', v_n);

  insert into public.agendamento_eventos (empresa_id, agendamento_id, tipo, payload, created_at)
    values (p_empresa_id, v_primeiro_id, p_evento->>'tipo', v_payload,
            coalesce(nullif(p_evento->>'created_at', '')::timestamptz, now()));

  return jsonb_build_object(
    'grupo_id', v_grupo,
    'primeiro_agendamento_id', v_primeiro_id,
    'agendamentos', v_out,
    'cliente_id', v_cli,
    'cliente_criado', v_criado,
    'cliente_concorrente', v_concorrente
  );
end;
$$;

create or replace function public.agendamento_grupo_atualizar_status(
  p_empresa_id uuid,
  p_grupo_id uuid,
  p_de_status text[],
  p_para_status text,
  p_updated_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.agendamentos%rowtype;
  v_total int := 0;
  v_out jsonb := '[]'::jsonb;
begin
  if p_empresa_id is null or p_grupo_id is null then
    raise exception 'empresa_id e grupo_id obrigatorios' using errcode = 'P0001';
  end if;
  if p_de_status is null or cardinality(p_de_status) = 0 then
    raise exception 'status de origem obrigatorio' using errcode = 'P0001';
  end if;
  if p_para_status not in ('confirmado', 'cancelado') then
    raise exception 'status de destino invalido' using errcode = 'P0001';
  end if;
  if p_updated_by is not null and not exists (
    select 1 from public.empresa_memberships where user_id = p_updated_by and empresa_id = p_empresa_id and status = 'ativo'
  ) then
    raise exception 'ator sem membership ativa na empresa' using errcode = 'P0001';
  end if;

  for v_row in
    select * from public.agendamentos
    where empresa_id = p_empresa_id and grupo_id = p_grupo_id
    order by grupo_seq, id
    for update
  loop
    v_total := v_total + 1;
    if not (v_row.status = any (p_de_status)) then
      raise exception 'AGENDAMENTO_MUDOU'
        using errcode = 'HS410',
              detail = jsonb_build_object('id', v_row.id, 'status', v_row.status)::text;
    end if;
  end loop;

  if v_total = 0 then
    raise exception 'grupo nao encontrado: %', p_grupo_id using errcode = 'P0001';
  end if;

  if p_para_status = 'cancelado' then
    update public.agendamentos
       set status = 'cancelado',
           cancelled_by = p_updated_by,
           updated_at = now(),
           updated_by = p_updated_by
     where empresa_id = p_empresa_id and grupo_id = p_grupo_id;
  else
    update public.agendamentos
       set status = p_para_status,
           updated_at = now(),
           updated_by = p_updated_by
     where empresa_id = p_empresa_id and grupo_id = p_grupo_id;
  end if;

  select coalesce(jsonb_agg(to_jsonb(a) order by a.grupo_seq, a.id), '[]'::jsonb)
    into v_out
    from public.agendamentos a
   where a.empresa_id = p_empresa_id and a.grupo_id = p_grupo_id;

  return jsonb_build_object('grupo_id', p_grupo_id, 'agendamentos', v_out);
end;
$$;

create or replace function public.agendamento_grupo_remarcar(
  p_empresa_id uuid,
  p_grupo_id uuid,
  p_de_status text[],
  p_data date,
  p_etapas jsonb,
  p_disp_versao bigint default null,
  p_novo_expira_em timestamptz default null,
  p_created_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_n int;
  v_e jsonb;
  v_i int := 0;
  v_prof uuid;
  v_serv uuid;
  v_hora time;
  v_dur int;
  v_val int;
  v_ini int;
  v_fim int;
  v_fim_ant int := null;
  v_row public.agendamentos%rowtype;
  v_orig_ids uuid[] := array[]::uuid[];
  v_orig_primeiro_id uuid := null;
  v_cli uuid := null;
  v_total int := 0;
  v_chave text;
  v_versao bigint;
  v_buffer int;
  v_novo_grupo uuid := gen_random_uuid();
  v_novo_primeiro_id uuid := null;
  v_conflitos jsonb;
  v_novos jsonb := '[]'::jsonb;
  v_origs jsonb := '[]'::jsonb;
begin
  if p_empresa_id is null or p_grupo_id is null or p_data is null then
    raise exception 'empresa_id, grupo_id e data obrigatorios' using errcode = 'P0001';
  end if;
  if p_de_status is null or cardinality(p_de_status) = 0 then
    raise exception 'status de origem obrigatorio' using errcode = 'P0001';
  end if;
  if p_etapas is null or jsonb_typeof(p_etapas) <> 'array' then
    raise exception 'etapas invalidas' using errcode = 'P0001';
  end if;
  v_n := jsonb_array_length(p_etapas);
  if v_n < 1 or v_n > 4 then
    raise exception 'visita publica deve ter de 1 a 4 etapas' using errcode = 'P0001';
  end if;
  if p_created_by is not null and not exists (
    select 1 from public.empresa_memberships where user_id = p_created_by and empresa_id = p_empresa_id and status = 'ativo'
  ) then
    raise exception 'ator sem membership ativa na empresa' using errcode = 'P0001';
  end if;

  for v_e in select e from jsonb_array_elements(p_etapas) as e loop
    v_prof := nullif(v_e->>'profissional_id', '')::uuid;
    v_serv := nullif(v_e->>'servico_id', '')::uuid;
    v_dur := coalesce(nullif(v_e->>'duracao_min', '')::int, 0);
    v_val := coalesce(nullif(v_e->>'valor_centavos', '')::int, 0);
    if v_prof is null or v_serv is null or nullif(v_e->>'horario', '') is null then
      raise exception 'profissional, servico e horario obrigatorios em cada etapa' using errcode = 'P0001';
    end if;
    v_hora := (v_e->>'horario')::time;
    if v_dur <= 0 or v_dur > 600 then
      raise exception 'duracao invalida' using errcode = 'P0001';
    end if;
    if v_val < 0 then
      raise exception 'valor invalido' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.profissionais where id = v_prof and empresa_id = p_empresa_id and ativo) then
      raise exception 'profissional invalido: %', v_prof using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.servicos where id = v_serv and empresa_id = p_empresa_id and ativo) then
      raise exception 'servico invalido: %', v_serv using errcode = 'P0001';
    end if;
    v_ini := extract(hour from v_hora)::int * 60 + extract(minute from v_hora)::int;
    v_fim := v_ini + v_dur;
    if v_fim_ant is not null and v_ini < v_fim_ant then
      raise exception 'etapas fora de ordem ou sobrepostas' using errcode = 'P0001';
    end if;
    v_fim_ant := v_fim;
  end loop;

  if (select count(distinct (e->>'servico_id')) from jsonb_array_elements(p_etapas) as e) <> v_n then
    raise exception 'servico duplicado na visita' using errcode = 'P0001';
  end if;

  -- Trava todas as etapas do grupo original em ordem fixa (mesma ordem do atualizar_status).
  for v_row in
    select * from public.agendamentos
    where empresa_id = p_empresa_id and grupo_id = p_grupo_id
    order by grupo_seq, id
    for update
  loop
    v_total := v_total + 1;
    if not (v_row.status = any (p_de_status)) then
      raise exception 'AGENDAMENTO_MUDOU'
        using errcode = 'HS410',
              detail = jsonb_build_object('id', v_row.id, 'status', v_row.status)::text;
    end if;
    if v_orig_primeiro_id is null then
      v_orig_primeiro_id := v_row.id;
      v_cli := v_row.cliente_id;
    end if;
    v_orig_ids := array_append(v_orig_ids, v_row.id);
  end loop;

  if v_total = 0 then
    raise exception 'grupo nao encontrado: %', p_grupo_id using errcode = 'P0001';
  end if;

  -- Travas de agenda das novas etapas em ordem fixa + versão da escala (026).
  for v_chave in
    select distinct 'agenda:' || p_empresa_id::text || ':' || (e->>'profissional_id') || ':' || p_data::text
      from jsonb_array_elements(p_etapas) as e order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_chave, 0));
  end loop;

  if p_disp_versao is not null then
    perform pg_advisory_xact_lock(hashtextextended('disponibilidade_eventos:' || p_empresa_id::text, 0));
    select coalesce(max(seq), 0) into v_versao
      from public.disponibilidade_eventos where empresa_id = p_empresa_id;
    if v_versao <> p_disp_versao then
      raise exception 'ESCALA_MUDOU' using errcode = 'HS412', detail = jsonb_build_object('versao', v_versao)::text;
    end if;
  end if;

  select coalesce(buffer_min, 0) into v_buffer from public.empresas where id = p_empresa_id;

  for v_e in select e from jsonb_array_elements(p_etapas) as e loop
    v_i := v_i + 1;
    v_prof := (v_e->>'profissional_id')::uuid;
    v_serv := (v_e->>'servico_id')::uuid;
    v_hora := (v_e->>'horario')::time;
    v_dur := (v_e->>'duracao_min')::int;
    v_val := coalesce(nullif(v_e->>'valor_centavos', '')::int, 0);
    v_ini := extract(hour from v_hora)::int * 60 + extract(minute from v_hora)::int;
    v_fim := v_ini + v_dur;

    select jsonb_agg(jsonb_build_object('etapa', v_i, 'id', a.id, 'horario', a.horario, 'duracaoMin', a.duracao_min, 'status', a.status))
      into v_conflitos
    from public.agendamentos a
    where a.empresa_id = p_empresa_id
      and a.profissional_id = v_prof
      and a.data = p_data
      and a.status not in ('cancelado', 'no_show', 'reagendado')
      and not (a.id = any (v_orig_ids))
      and (
        (a.grupo_id is distinct from v_novo_grupo
          and (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int) < v_fim + v_buffer
          and v_ini < (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int + a.duracao_min + v_buffer))
        or (a.grupo_id = v_novo_grupo
          and (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int) < v_fim
          and v_ini < (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int + a.duracao_min))
      );
    if v_conflitos is not null then
      raise exception 'SCHEDULE_CONFLICT' using errcode = 'HS409', detail = v_conflitos::text;
    end if;

    insert into public.agendamentos (
      empresa_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min,
      valor_centavos, status, grupo_id, grupo_seq, created_by
    ) values (
      p_empresa_id, v_cli, v_prof, v_serv, p_data, v_hora, v_dur,
      v_val, 'agendado', v_novo_grupo, v_i, p_created_by
    ) returning * into v_row;

    if v_i = 1 then v_novo_primeiro_id := v_row.id; end if;
    v_novos := v_novos || to_jsonb(v_row);
  end loop;

  update public.agendamentos
     set status = 'reagendado',
         updated_at = now(),
         updated_by = p_created_by
   where empresa_id = p_empresa_id and grupo_id = p_grupo_id;

  select coalesce(jsonb_agg(to_jsonb(a) order by a.grupo_seq, a.id), '[]'::jsonb)
    into v_origs
    from public.agendamentos a
   where a.empresa_id = p_empresa_id and a.grupo_id = p_grupo_id;

  if p_novo_expira_em is not null then
    update public.agendamento_acessos
       set agendamento_id = v_novo_primeiro_id,
           expira_em = p_novo_expira_em,
           remarcacoes = remarcacoes + 1,
           updated_at = now()
     where empresa_id = p_empresa_id
       and agendamento_id = v_orig_primeiro_id
       and revogado_em is null;
  end if;

  return jsonb_build_object(
    'grupo_id', v_novo_grupo,
    'primeiro_agendamento_id', v_novo_primeiro_id,
    'original_primeiro_id', v_orig_primeiro_id,
    'novos', v_novos,
    'originais', v_origs
  );
end;
$$;

revoke all on function public.agendamento_publico_atendimento_criar(uuid, text, uuid, jsonb, date, jsonb, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.agendamento_publico_atendimento_criar(uuid, text, uuid, jsonb, date, jsonb, bigint, jsonb) to service_role;

revoke all on function public.agendamento_grupo_atualizar_status(uuid, uuid, text[], text, uuid) from public, anon, authenticated;
grant execute on function public.agendamento_grupo_atualizar_status(uuid, uuid, text[], text, uuid) to service_role;

revoke all on function public.agendamento_grupo_remarcar(uuid, uuid, text[], date, jsonb, bigint, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.agendamento_grupo_remarcar(uuid, uuid, text[], date, jsonb, bigint, timestamptz, uuid) to service_role;

commit;
