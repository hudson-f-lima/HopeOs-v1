-- Migration 042 (D-129) — capacidade e confirmação transacional de espera.
BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

ALTER TABLE public.servicos
  ADD COLUMN has_interleave_pause boolean NOT NULL DEFAULT false,
  ADD COLUMN pause_start_offset_min integer,
  ADD COLUMN pause_duration_min integer,
  ADD CONSTRAINT servicos_empresa_id_id_042 UNIQUE (empresa_id, id),
  ADD CONSTRAINT servicos_interleave_pause_valid CHECK (
    (NOT has_interleave_pause AND pause_start_offset_min IS NULL AND pause_duration_min IS NULL)
    OR (has_interleave_pause
      AND pause_start_offset_min IS NOT NULL AND pause_duration_min IS NOT NULL
      AND pause_start_offset_min >= 0 AND pause_duration_min > 0
      AND pause_start_offset_min::bigint + pause_duration_min::bigint < duracao_min::bigint)
  );

CREATE TABLE public.unit_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL,
  unidade_id uuid NOT NULL,
  nome text NOT NULL CHECK (length(btrim(nome)) > 0),
  ativo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT unit_resources_scope_042 UNIQUE (empresa_id, unidade_id, id),
  CONSTRAINT unit_resources_unit_042 FOREIGN KEY (empresa_id, unidade_id)
    REFERENCES public.unidades(empresa_id, id)
);

ALTER TABLE public.agendamentos
  ADD CONSTRAINT agendamentos_scope_042 UNIQUE (empresa_id, unidade_id, id),
  ADD COLUMN is_flexible_pro boolean NOT NULL DEFAULT false,
  ADD COLUMN resource_id uuid DEFAULT NULL,
  ADD CONSTRAINT agendamentos_resource_unit_042 CHECK (resource_id IS NULL OR unidade_id IS NOT NULL),
  ADD CONSTRAINT agendamentos_resource_scope_042 FOREIGN KEY (empresa_id, unidade_id, resource_id)
    REFERENCES public.unit_resources(empresa_id, unidade_id, id);

CREATE TABLE public.waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL,
  unidade_id uuid NOT NULL,
  cliente_id uuid NOT NULL,
  servico_id uuid NOT NULL,
  profissional_id uuid,
  janela_inicio timestamptz NOT NULL,
  janela_fim timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'atendida', 'cancelada', 'expirada')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waitlist_entries_scope_042 UNIQUE (empresa_id, unidade_id, id),
  CONSTRAINT waitlist_entries_window_042 CHECK (janela_fim > janela_inicio),
  CONSTRAINT waitlist_entries_unit_042 FOREIGN KEY (empresa_id, unidade_id)
    REFERENCES public.unidades(empresa_id, id),
  CONSTRAINT waitlist_entries_client_042 FOREIGN KEY (empresa_id, cliente_id)
    REFERENCES public.clientes(empresa_id, id),
  CONSTRAINT waitlist_entries_service_042 FOREIGN KEY (empresa_id, servico_id)
    REFERENCES public.servicos(empresa_id, id),
  CONSTRAINT waitlist_entries_professional_042 FOREIGN KEY (empresa_id, profissional_id)
    REFERENCES public.profissionais(empresa_id, id)
);

CREATE TABLE public.gap_fill_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL,
  unidade_id uuid NOT NULL,
  waitlist_entry_id uuid NOT NULL,
  slot_token text NOT NULL DEFAULT encode(gen_random_bytes(32), 'hex') UNIQUE CHECK (length(slot_token) >= 32),
  profissional_id uuid NOT NULL,
  data date NOT NULL,
  horario time NOT NULL,
  duracao_min integer NOT NULL CHECK (duracao_min > 0 AND duracao_min <= 480),
  resource_id uuid,
  disp_versao bigint NOT NULL CHECK (disp_versao >= 0),
  claimed_agendamento_id uuid UNIQUE,
  claimed_at timestamptz,
  CONSTRAINT gap_fill_offers_prof_042 FOREIGN KEY (empresa_id, profissional_id)
    REFERENCES public.profissionais(empresa_id, id),
  CONSTRAINT gap_fill_offers_resource_042 FOREIGN KEY (empresa_id, unidade_id, resource_id)
    REFERENCES public.unit_resources(empresa_id, unidade_id, id),
  CONSTRAINT gap_fill_offers_booking_042 FOREIGN KEY (empresa_id, unidade_id, claimed_agendamento_id)
    REFERENCES public.agendamentos(empresa_id, unidade_id, id),
  CONSTRAINT gap_fill_offers_claim_042 CHECK (
    (status = 'claimed' AND claimed_agendamento_id IS NOT NULL AND claimed_at IS NOT NULL)
    OR (status <> 'claimed' AND claimed_agendamento_id IS NULL AND claimed_at IS NULL)),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'claimed', 'expired', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gap_fill_offers_expiry_042 CHECK (expires_at > created_at),
  CONSTRAINT gap_fill_offers_unit_042 FOREIGN KEY (empresa_id, unidade_id)
    REFERENCES public.unidades(empresa_id, id),
  CONSTRAINT gap_fill_offers_entry_042 FOREIGN KEY (empresa_id, unidade_id, waitlist_entry_id)
    REFERENCES public.waitlist_entries(empresa_id, unidade_id, id)
);
CREATE INDEX waitlist_entries_active_042 ON public.waitlist_entries(empresa_id, unidade_id, janela_inicio)
  WHERE status = 'ativa';
CREATE INDEX gap_fill_offers_pending_042 ON public.gap_fill_offers(empresa_id, unidade_id, expires_at)
  WHERE status = 'open';

ALTER TABLE public.unit_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waitlist_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gap_fill_offers ENABLE ROW LEVEL SECURITY;
CREATE POLICY unit_resources_scope ON public.unit_resources TO authenticated
  USING (public.flow_escopo_permitido_038(empresa_id, unidade_id))
  WITH CHECK (public.flow_escopo_permitido_038(empresa_id, unidade_id));
CREATE POLICY waitlist_entries_scope ON public.waitlist_entries TO authenticated
  USING (public.flow_escopo_permitido_038(empresa_id, unidade_id))
  WITH CHECK (public.flow_escopo_permitido_038(empresa_id, unidade_id));
CREATE POLICY gap_fill_offers_scope ON public.gap_fill_offers TO authenticated
  USING (public.flow_escopo_permitido_038(empresa_id, unidade_id))
  WITH CHECK (public.flow_escopo_permitido_038(empresa_id, unidade_id));
REVOKE ALL ON public.unit_resources, public.waitlist_entries, public.gap_fill_offers
  FROM PUBLIC, anon, authenticated;
-- Sem acesso direto do cliente nesta proposta. Qualquer concessão futura exige gates de RLS.
-- service_role tem bypass de RLS e exige autorização e escopo explícitos na API/RPC futura.


-- A exclusão é física e cobre também UPDATE e INSERT fora das RPCs.
-- O profissional mantém o encaixe forçado da D-007 e a trava comum das RPCs existentes.
ALTER TABLE public.agendamentos ADD CONSTRAINT agendamentos_resource_no_overlap_042
  EXCLUDE USING gist (
    empresa_id WITH =, resource_id WITH =,
    tsrange(data + horario, data + horario + duracao_min * interval '1 minute', '[)') WITH &&
  ) WHERE (resource_id IS NOT NULL AND status NOT IN ('cancelado', 'no_show', 'reagendado'));


CREATE FUNCTION public.agendamento_capacity_guard_042() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_buffer integer;
  v_ignorar uuid[] := ARRAY[]::uuid[];
  v_forcado boolean := false;
  v_contexto_confiavel boolean;
  v_inicio timestamp := NEW.data + NEW.horario;
  v_fim timestamp := NEW.data + NEW.horario + NEW.duracao_min * interval '1 minute';
BEGIN
  IF NEW.status IN ('cancelado', 'no_show', 'reagendado') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status NOT IN ('cancelado', 'no_show', 'reagendado')
    AND ROW(OLD.empresa_id,OLD.profissional_id,OLD.resource_id,OLD.data,OLD.horario,OLD.duracao_min)
      IS NOT DISTINCT FROM ROW(NEW.empresa_id,NEW.profissional_id,NEW.resource_id,NEW.data,NEW.horario,NEW.duracao_min)
    THEN RETURN NEW;
  END IF;
  -- GUC sozinha não confere autoridade. Somente a role backend ou sessão superuser
  -- pode usar a exceção legada da RPC, que restaura o contexto antes de retornar.
  v_contexto_confiavel := current_setting('role', true) = 'service_role'
    OR (current_setting('role', true) = 'none'
      AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper));
  IF v_contexto_confiavel THEN
    v_forcado := coalesce(current_setting('hopeos.forcado_042', true), '') = 'true';
    v_ignorar := string_to_array(nullif(current_setting('hopeos.ignorados_042', true), ''), ',')::uuid[];
  END IF;
  SELECT coalesce(buffer_min,0) INTO v_buffer FROM public.empresas WHERE id=NEW.empresa_id;
  -- Serializa escritas da empresa antes de capturar profissionais/recursos.
  -- Visitas de dias distintos podem listar profissionais em ordem inversa.
  PERFORM pg_advisory_xact_lock(hashtextextended('capacity_empresa_042:' || NEW.empresa_id, 0));
  IF NEW.profissional_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.profissionais WHERE id=NEW.profissional_id AND empresa_id=NEW.empresa_id) THEN
      RAISE EXCEPTION 'profissional fora da empresa' USING ERRCODE='23503';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('capacity_prof_042:' || NEW.empresa_id || ':' || NEW.profissional_id, 0));
    IF NOT v_forcado AND EXISTS (
      SELECT 1 FROM public.agendamentos a
      WHERE a.empresa_id=NEW.empresa_id AND a.profissional_id=NEW.profissional_id AND a.id<>NEW.id
        AND NOT (a.id = ANY(coalesce(v_ignorar, ARRAY[]::uuid[])))
        AND a.status NOT IN ('cancelado','no_show','reagendado')
        AND a.data+a.horario < v_fim +
          CASE WHEN a.grupo_id IS NOT NULL AND a.grupo_id=NEW.grupo_id THEN interval '0' ELSE v_buffer*interval '1 minute' END
        AND v_inicio < a.data+a.horario+a.duracao_min*interval '1 minute' +
          CASE WHEN a.grupo_id IS NOT NULL AND a.grupo_id=NEW.grupo_id THEN interval '0' ELSE v_buffer*interval '1 minute' END
    ) THEN RAISE EXCEPTION 'SCHEDULE_CONFLICT: Horário não está mais disponível' USING ERRCODE='HS409'; END IF;
  END IF;
  IF NEW.resource_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('capacity_resource_042:' || NEW.empresa_id || ':' || NEW.resource_id,0));
    IF NOT EXISTS (SELECT 1 FROM public.unit_resources
      WHERE id=NEW.resource_id AND empresa_id=NEW.empresa_id AND unidade_id=NEW.unidade_id AND ativo) THEN
      RAISE EXCEPTION 'recurso inválido no escopo' USING ERRCODE='23503';
    END IF;
    IF EXISTS (SELECT 1 FROM public.agendamentos a
      WHERE a.empresa_id=NEW.empresa_id AND a.resource_id=NEW.resource_id AND a.id<>NEW.id
        AND a.status NOT IN ('cancelado','no_show','reagendado')
        AND a.data+a.horario < v_fim AND v_inicio < a.data+a.horario+a.duracao_min*interval '1 minute'
    ) THEN RAISE EXCEPTION 'SCHEDULE_CONFLICT: Horário não está mais disponível' USING ERRCODE='HS409'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.agendamento_capacity_guard_042() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER agendamento_capacity_guard_042 BEFORE INSERT OR UPDATE ON public.agendamentos
FOR EACH ROW EXECUTE FUNCTION public.agendamento_capacity_guard_042();

create or replace function public.agendamento_criar(
  p_empresa_id uuid,
  p_agendamento jsonb,
  p_permitir_conflito boolean default false,
  p_ignorar_id uuid default null,
  p_created_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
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
  v_forcado_anterior text := current_setting('hopeos.forcado_042', true);
  v_ignorados_anterior text := current_setting('hopeos.ignorados_042', true);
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
      raise exception 'SCHEDULE_CONFLICT: Horário não está mais disponível' using errcode = 'HS409', detail = v_conflitos::text;
    end if;
  end if;

  perform set_config('hopeos.forcado_042', p_permitir_conflito::text, true);
  perform set_config('hopeos.ignorados_042', coalesce(p_ignorar_id::text, ''), true);
  insert into agendamentos (empresa_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min, valor_centavos, status, created_by, unidade_id, resource_id)
  values (
    p_empresa_id, v_cli, v_prof, v_serv, v_data, v_hora, v_dur,
    coalesce(nullif(p_agendamento->>'valor_centavos', '')::int, 0),
    coalesce(nullif(p_agendamento->>'status', ''), 'agendado'),
    p_created_by,
    nullif(p_agendamento->>'unidade_id', '')::uuid,
    nullif(p_agendamento->>'resource_id', '')::uuid
  )
  returning * into v_row;

  perform set_config('hopeos.forcado_042', coalesce(v_forcado_anterior, ''), true);
  perform set_config('hopeos.ignorados_042', coalesce(v_ignorados_anterior, ''), true);
  return to_jsonb(v_row);
exception when exclusion_violation then
  raise exception 'SCHEDULE_CONFLICT: Horário não está mais disponível' using errcode = 'HS409';
end;
$$;

revoke all on function public.agendamento_criar(uuid, jsonb, boolean, uuid, uuid) from public, anon, authenticated;
grant execute on function public.agendamento_criar(uuid, jsonb, boolean, uuid, uuid) to service_role;


-- O token identifica um slot completo. Somente o backend confiável pode confirmar.
CREATE FUNCTION public.gap_fill_offer_claim(
  p_empresa_id uuid, p_unidade_id uuid, p_slot_token text, p_created_by uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  oferta public.gap_fill_offers%rowtype;
  espera public.waitlist_entries%rowtype;
  reserva jsonb;
  preco integer;
BEGIN
  SELECT * INTO oferta FROM public.gap_fill_offers
    WHERE empresa_id = p_empresa_id AND unidade_id = p_unidade_id AND slot_token = p_slot_token
    FOR UPDATE;
  IF NOT FOUND OR oferta.status <> 'open' OR oferta.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Horário não está mais disponível' USING ERRCODE = 'HS409';
  END IF;
  SELECT * INTO espera FROM public.waitlist_entries
    WHERE id = oferta.waitlist_entry_id AND empresa_id = p_empresa_id AND unidade_id = p_unidade_id
    FOR UPDATE;
  IF NOT FOUND OR espera.status <> 'ativa'
    OR (espera.profissional_id IS NOT NULL AND espera.profissional_id <> oferta.profissional_id)
    OR NOT EXISTS (SELECT 1 FROM public.profissionais WHERE id = oferta.profissional_id
      AND empresa_id = p_empresa_id AND ativo)
    OR NOT EXISTS (SELECT 1 FROM public.unidades WHERE id = p_unidade_id AND empresa_id = p_empresa_id AND ativo)
    OR (oferta.resource_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.unit_resources
      WHERE id = oferta.resource_id AND empresa_id = p_empresa_id AND unidade_id = p_unidade_id AND ativo))
    THEN RAISE EXCEPTION 'Horário não está mais disponível' USING ERRCODE = 'HS409';
  END IF;
  -- A agenda atual usa o fuso global America/Sao_Paulo; a janela é persistida por instante.
  IF (oferta.data + oferta.horario) AT TIME ZONE
      'America/Sao_Paulo'
      < espera.janela_inicio
    OR (oferta.data + oferta.horario + oferta.duracao_min * interval '1 minute') AT TIME ZONE
      'America/Sao_Paulo'
      > espera.janela_fim THEN
    RAISE EXCEPTION 'Horário não está mais disponível' USING ERRCODE = 'HS409';
  END IF;
  SELECT valor_centavos INTO preco FROM public.servicos
    WHERE id = espera.servico_id AND empresa_id = p_empresa_id AND ativo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Horário não está mais disponível' USING ERRCODE = 'HS409'; END IF;
  reserva := public.agendamento_criar(p_empresa_id, jsonb_build_object(
    'profissional_id', oferta.profissional_id, 'servico_id', espera.servico_id,
    'cliente_id', espera.cliente_id, 'data', oferta.data, 'horario', oferta.horario,
    'duracao_min', oferta.duracao_min, 'valor_centavos', preco,
    'unidade_id', p_unidade_id, 'resource_id', oferta.resource_id, 'disp_versao', oferta.disp_versao
  ), false, NULL, p_created_by);
  -- Revalidar após esperar pelas travas de agenda/recurso impede consumir oferta que expirou na fila.
  IF oferta.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Horário não está mais disponível' USING ERRCODE = 'HS409';
  END IF;
  UPDATE public.gap_fill_offers SET status = 'claimed', claimed_at = clock_timestamp(),
    claimed_agendamento_id = (reserva->>'id')::uuid WHERE id = oferta.id;
  UPDATE public.waitlist_entries SET status = 'atendida' WHERE id = espera.id;
  RETURN reserva;
EXCEPTION WHEN SQLSTATE 'HS409' OR SQLSTATE 'HS412' THEN
  RAISE EXCEPTION 'Horário não está mais disponível' USING ERRCODE = 'HS409';
END;
$$;
REVOKE ALL ON FUNCTION public.gap_fill_offer_claim(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gap_fill_offer_claim(uuid, uuid, text, uuid) TO service_role;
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
  v_ignorados_anterior text := current_setting('hopeos.ignorados_042', true);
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

  perform set_config('hopeos.ignorados_042', array_to_string(v_orig_ids, ','), true);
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

  perform set_config('hopeos.ignorados_042', coalesce(v_ignorados_anterior, ''), true);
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
