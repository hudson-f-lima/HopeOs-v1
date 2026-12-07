-- Rollback 042 (D-129) — exige ausência de dados operacionais.
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;
-- Impede corrida entre o guard e a remoção de schema. Sem CASCADE.
LOCK TABLE public.servicos, public.agendamentos, public.unit_resources,
  public.waitlist_entries, public.gap_fill_offers IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.gap_fill_offers)
     OR EXISTS (SELECT 1 FROM public.waitlist_entries)
     OR EXISTS (SELECT 1 FROM public.unit_resources)
     OR EXISTS (SELECT 1 FROM public.agendamentos WHERE is_flexible_pro OR resource_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.servicos WHERE has_interleave_pause
       OR pause_start_offset_min IS NOT NULL OR pause_duration_min IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback 042 bloqueado: existem dados operacionais' USING ERRCODE = '55000';
  END IF;
END $$;
DROP TRIGGER agendamento_capacity_guard_042 ON public.agendamentos;
DROP FUNCTION public.agendamento_capacity_guard_042();
DROP FUNCTION public.gap_fill_offer_claim(uuid, uuid, text, uuid);
ALTER TABLE public.agendamentos DROP CONSTRAINT agendamentos_resource_no_overlap_042;
DROP TABLE public.gap_fill_offers;
ALTER TABLE public.agendamentos
  DROP CONSTRAINT agendamentos_scope_042,
  DROP CONSTRAINT agendamentos_resource_scope_042,
  DROP CONSTRAINT agendamentos_resource_unit_042,
  DROP COLUMN resource_id, DROP COLUMN is_flexible_pro;
DROP TABLE public.waitlist_entries;
DROP TABLE public.unit_resources;
ALTER TABLE public.servicos
  DROP CONSTRAINT servicos_interleave_pause_valid,
  DROP CONSTRAINT servicos_empresa_id_id_042,
  DROP COLUMN pause_duration_min, DROP COLUMN pause_start_offset_min, DROP COLUMN has_interleave_pause;
create or replace function public.agendamento_criar(
  p_empresa_id uuid,
  p_agendamento jsonb,
  p_permitir_conflito boolean default false,
  p_ignorar_id uuid default null,
  p_created_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prof uuid := nullif(p_agendamento->>'profissional_id', '')::uuid;
  v_serv uuid := nullif(p_agendamento->>'servico_id', '')::uuid;
  v_cli uuid := nullif(p_agendamento->>'cliente_id', '')::uuid;
  v_data date := (p_agendamento->>'data')::date;
  v_hora time := (p_agendamento->>'horario')::time;
  v_dur int := coalesce(nullif(p_agendamento->>'duracao_min', '')::int, 30);
  v_buffer int;
  v_ini int;
  v_fim int;
  v_conflitos jsonb;
  v_row agendamentos%rowtype;
  v_versao bigint;
begin
  if p_empresa_id is null then raise exception 'empresa_id obrigatorio' using errcode = 'P0001'; end if;
  if v_prof is null or v_serv is null or v_data is null or v_hora is null then
    raise exception 'profissional, servico, data e horario obrigatorios' using errcode = 'P0001';
  end if;
  if v_dur <= 0 then raise exception 'duracao invalida' using errcode = 'P0001'; end if;
  if not exists (select 1 from profissionais where id = v_prof and empresa_id = p_empresa_id) then
    raise exception 'profissional nao encontrado: %', v_prof using errcode = 'P0001';
  end if;
  if not exists (select 1 from servicos where id = v_serv and empresa_id = p_empresa_id) then
    raise exception 'servico nao encontrado: %', v_serv using errcode = 'P0001';
  end if;
  if v_cli is not null and not exists (select 1 from clientes where id = v_cli and empresa_id = p_empresa_id) then
    raise exception 'cliente nao encontrado: %', v_cli using errcode = 'P0001';
  end if;
  if p_created_by is not null and not exists (
    select 1 from empresa_memberships where user_id = p_created_by and empresa_id = p_empresa_id and status = 'ativo'
  ) then
    raise exception 'ator sem membership ativa na empresa' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('agenda:' || p_empresa_id || ':' || v_prof || ':' || v_data, 0));

  -- 026 (D-058): a disponibilidade foi conferida no backend antes desta chamada. Se a escala mudou
  -- desde então (novo evento em disponibilidade_eventos), recusa sem gravar. A trava é a mesma que
  -- o gatilho de disponibilidade_eventos (023) usa: mudança de escala e reserva acontecem uma de
  -- cada vez. Sem 'disp_versao' (encaixe forçado ou chamadas antigas), segue como antes.
  if p_agendamento ? 'disp_versao' then
    perform pg_advisory_xact_lock(hashtextextended('disponibilidade_eventos:' || p_empresa_id::text, 0));
    select coalesce(max(seq), 0) into v_versao from disponibilidade_eventos where empresa_id = p_empresa_id;
    if v_versao <> coalesce(nullif(p_agendamento->>'disp_versao', '')::bigint, -1) then
      raise exception 'ESCALA_MUDOU' using errcode = 'HS412', detail = jsonb_build_object('versao', v_versao)::text;
    end if;
  end if;

  select coalesce(buffer_min, 0) into v_buffer from empresas where id = p_empresa_id;
  v_ini := extract(hour from v_hora)::int * 60 + extract(minute from v_hora)::int;
  v_fim := v_ini + v_dur;

  if not p_permitir_conflito then
    select jsonb_agg(jsonb_build_object('id', a.id, 'horario', a.horario, 'duracaoMin', a.duracao_min, 'status', a.status, 'bufferMin', v_buffer))
      into v_conflitos
    from agendamentos a
    where a.empresa_id = p_empresa_id
      and a.profissional_id = v_prof
      and a.data = v_data
      and a.status not in ('cancelado', 'no_show', 'reagendado')
      and (p_ignorar_id is null or a.id <> p_ignorar_id)
      and (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int) < v_fim + v_buffer
      and v_ini < (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int + a.duracao_min + v_buffer);
    if v_conflitos is not null then
      raise exception 'SCHEDULE_CONFLICT' using errcode = 'HS409', detail = v_conflitos::text;
    end if;
  end if;

  insert into agendamentos (empresa_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min, valor_centavos, status, created_by)
  values (
    p_empresa_id, v_cli, v_prof, v_serv, v_data, v_hora, v_dur,
    coalesce(nullif(p_agendamento->>'valor_centavos', '')::int, 0),
    coalesce(nullif(p_agendamento->>'status', ''), 'agendado'),
    p_created_by
  )
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.agendamento_criar(uuid, jsonb, boolean, uuid, uuid) from public, anon, authenticated;
grant execute on function public.agendamento_criar(uuid, jsonb, boolean, uuid, uuid) to service_role;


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


COMMIT;
