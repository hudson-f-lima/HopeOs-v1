begin;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.comandos, public.agendamentos IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.checkout_agendamentos_046 (
  empresa_id uuid NOT NULL,
  agendamento_id uuid NOT NULL,
  comando_id uuid NOT NULL,
  unidade_id uuid,
  PRIMARY KEY (empresa_id, agendamento_id),
  FOREIGN KEY (empresa_id, comando_id) REFERENCES public.comandos (empresa_id, id),
  FOREIGN KEY (empresa_id, agendamento_id) REFERENCES public.agendamentos (empresa_id, id),
  FOREIGN KEY (empresa_id, unidade_id, agendamento_id)
    REFERENCES public.agendamentos (empresa_id, unidade_id, id)
);
CREATE INDEX checkout_agendamentos_comando_046
  ON public.checkout_agendamentos_046 (empresa_id, comando_id);
ALTER TABLE public.checkout_agendamentos_046 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.checkout_agendamentos_046 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.checkout_agendamentos_046 TO service_role;
CREATE TRIGGER checkout_vinculo_imutavel_046
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.checkout_agendamentos_046
  FOR EACH STATEMENT EXECUTE FUNCTION public.flow_ledger_imutavel_038();

CREATE FUNCTION public.checkout_uuid_046(e uuid, a uuid) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT encode(set_byte(set_byte(b,6,(get_byte(b,6) & 15) | 128),
                           8,(get_byte(b,8) & 63) | 128),'hex')::uuid
  FROM (SELECT substring(sha256(convert_to('checkout-agendamento:v1:' || e::text ||
                ':' || a::text, 'UTF8')) FROM 1 FOR 16) AS b) dados
$$;

CREATE FUNCTION public.checkout_vincular_046(c public.comandos, historico boolean)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  bruto jsonb := c.snapshot #> '{request,raw}';
  lista jsonb := coalesce(nullif(bruto->'agendamentoIds', 'null'::jsonb), '[]'::jsonb);
  ids uuid[];
  agenda uuid;
  origem uuid;
  unidade uuid;
BEGIN
  IF jsonb_typeof(lista) <> 'array' THEN RAISE EXCEPTION 'AGENDAMENTO_LISTA_INVALIDA'; END IF;
  SELECT array_agg(DISTINCT id ORDER BY id) INTO ids
    FROM (SELECT btrim(v)::uuid id
          FROM jsonb_array_elements_text(jsonb_build_array(bruto->'agendamentoId') || lista) AS j(v)
          WHERE v IS NOT NULL AND v <> '') normalizados;
  IF substr(c.id::text,15,1) = '8' THEN
    IF ids IS NULL AND historico THEN
      SELECT array_agg(a.id) INTO ids FROM public.agendamentos a
        WHERE a.empresa_id = c.empresa_id AND public.checkout_uuid_046(a.empresa_id,a.id) = c.id;
      IF cardinality(ids) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'AGENDAMENTO_LEGADO_AMBIGUO'; END IF;
    END IF;
    IF public.checkout_uuid_046(c.empresa_id,ids[1]) IS DISTINCT FROM c.id THEN
      RAISE EXCEPTION 'AGENDAMENTO_CHAVE_INVALIDA';
    END IF;
  END IF;
  IF ids IS NULL THEN RETURN; END IF;
  IF cardinality(ids) > 20 THEN RAISE EXCEPTION 'AGENDAMENTO_LISTA_INVALIDA'; END IF;
  origem := (bruto->>'unidadeOrigemId')::uuid;
  IF origem IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.unidades WHERE empresa_id = c.empresa_id AND id = origem
  ) THEN RAISE EXCEPTION 'AGENDAMENTO_ESCOPO_INVALIDO'; END IF;

  FOREACH agenda IN ARRAY ids LOOP
    SELECT a.unidade_id INTO unidade FROM public.agendamentos a
      WHERE a.empresa_id = c.empresa_id AND a.id = agenda FOR SHARE;
    IF NOT FOUND OR (origem IS NOT NULL AND unidade IS NOT NULL AND unidade <> origem) THEN
      RAISE EXCEPTION 'AGENDAMENTO_ESCOPO_INVALIDO';
    END IF;
    origem := coalesce(origem, unidade);
    INSERT INTO public.checkout_agendamentos_046 (empresa_id,agendamento_id,comando_id,unidade_id)
      VALUES (c.empresa_id,agenda,c.id,unidade)
      ON CONFLICT (empresa_id,agendamento_id) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'AGENDAMENTO_COMANDA_JA_FECHADA'; END IF;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.checkout_uuid_046(uuid,uuid),
  public.checkout_vincular_046(public.comandos,boolean) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE recibo public.comandos;
BEGIN
  FOR recibo IN SELECT * FROM public.comandos ORDER BY empresa_id, id LOOP
    PERFORM public.checkout_vincular_046(recibo,true);
  END LOOP;
END $$;

CREATE FUNCTION public.checkout_inserido_046() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM public.checkout_vincular_046(NEW,false);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.checkout_inserido_046() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER checkout_vincular_046 AFTER INSERT ON public.comandos
  FOR EACH ROW EXECUTE FUNCTION public.checkout_inserido_046();
CREATE TRIGGER checkout_origem_imutavel_046 BEFORE UPDATE ON public.comandos
  FOR EACH ROW WHEN (OLD.snapshot IS DISTINCT FROM NEW.snapshot)
  EXECUTE FUNCTION public.flow_ledger_imutavel_038();
create or replace function public.checkout_close_assinatura(
  p_empresa_id uuid, p_payload jsonb, p_preview jsonb, p_usos jsonb,
  p_actor_id uuid default null, p_integration_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_res jsonb;
  v_comando_id uuid;
  v_uso jsonb;
  v_item_id uuid;
  v_data date;
  v_cliente uuid;
  v_dia_agenda date;
  v_grupo_valido boolean;
  v_ass uuid;
  v_serv uuid;
  v_ciclo date;
  v_regra record;
  v_passos int;
  v_meses int;
  v_qtd bigint;
  v_fora bigint;
  v_ultimo date;
begin
  if jsonb_typeof(coalesce(p_usos, '[]'::jsonb)) <> 'array' then
    raise exception 'checkout_close_assinatura: p_usos deve ser uma lista' using errcode = '22023';
  end if;
  v_res := public.checkout_close_autoria(p_empresa_id, p_payload, p_preview, p_actor_id, p_integration_id);
  if coalesce((v_res->>'idempotent')::boolean, false) then
    return v_res;
  end if;
  v_comando_id := (v_res->>'comandoId')::uuid;
  -- A recontagem após a espera precisa de uma nova visão dos usos confirmados.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'ASSINATURA_REQUER_READ_COMMITTED' using errcode = '0A000';
  end if;
  select c.cliente_id, c.data into strict v_cliente, v_data
    from public.comandos c where c.id = v_comando_id and c.empresa_id = p_empresa_id;
  -- Inclui o formato com apenas a lista. O vínculo já reteve as agendas FOR SHARE.
  select min(ag.data), count(distinct ag.data) = 1
      and bool_and(ag.cliente_id is not distinct from v_cliente and ag.data is not null)
    into v_dia_agenda, v_grupo_valido
    from public.checkout_agendamentos_046 x
    join public.agendamentos ag on ag.empresa_id=x.empresa_id and ag.id=x.agendamento_id
    where x.empresa_id=p_empresa_id and x.comando_id=v_comando_id;
  if v_dia_agenda is not null then
    if not v_grupo_valido then
      raise exception 'ASSINATURA_REGRA_ALTERADA' using errcode = 'P0001';
    end if;
    v_data := v_dia_agenda;
  end if;

  -- A assinatura, inclusive em agenda de outra unidade da empresa, consome uma só cota.
  perform a.id from public.assinaturas a
    where a.empresa_id = p_empresa_id and a.cliente_id = v_cliente
      and a.id in (select (x->>'assinaturaId')::uuid from jsonb_array_elements(p_usos) x)
    order by a.id for no key update;
  for v_uso in select * from jsonb_array_elements(p_usos) loop
    v_ass := (v_uso->>'assinaturaId')::uuid;
    v_serv := (v_uso->>'servicoId')::uuid;
    select a.inicio, p.periodicidade, p.fora_regra_acao, p.fora_regra_teto_ciclo,
           i.limite_por_ciclo, i.intervalo_min_dias
      into v_regra
      from public.assinaturas a
      join public.assinatura_planos p on p.id = a.plano_id and p.empresa_id = a.empresa_id
      join public.assinatura_plano_itens i on i.plano_id = p.id and i.empresa_id = a.empresa_id
      where a.id = v_ass and a.empresa_id = p_empresa_id and a.cliente_id = v_cliente
        and i.servico_id = v_serv and a.inicio <= v_data
        and (a.status = 'ativa' or (a.status = 'cancelada' and
          (v_data < a.cancelada_em or (a.cancelar_no_fim_do_ciclo and v_data = a.cancelada_em))))
      for share of p, i;
    if not found then
      raise exception 'ASSINATURA_REGRA_ALTERADA' using errcode = 'P0001';
    end if;

    -- Cada ciclo parte da contratação, inclusive se fevereiro encurtou o ciclo anterior.
    v_passos := case v_regra.periodicidade when 'anual' then 12 when 'semestral' then 6
                   when 'trimestral' then 3 else 1 end;
    v_meses := (extract(year from v_data) - extract(year from v_regra.inicio))::int * 12
             + (extract(month from v_data) - extract(month from v_regra.inicio))::int;
    v_meses := (v_meses / v_passos) * v_passos;
    v_ciclo := (v_regra.inicio + make_interval(months => v_meses))::date;
    if v_ciclo > v_data then
      v_ciclo := (v_regra.inicio + make_interval(months => v_meses - v_passos))::date;
    end if;
    select count(*) filter (where u.servico_id = v_serv and u.ciclo_inicio = v_ciclo and u.consome_uso),
           count(*) filter (where u.ciclo_inicio = v_ciclo and u.tipo = 'fora_da_regra'),
           max(u.data) filter (where u.servico_id = v_serv)
      into v_qtd, v_fora, v_ultimo
      from public.assinatura_usos u
      where u.empresa_id = p_empresa_id and u.assinatura_id = v_ass
        and not exists (select 1 from public.assinatura_usos_estornos e
                        where e.empresa_id = p_empresa_id and e.uso_id = u.id);

    if (v_uso->>'cicloInicio')::date is distinct from v_ciclo
       or v_qtd >= v_regra.limite_por_ciclo
       or (v_uso->>'tipo' = 'coberto' and
         (v_data - v_ultimo < v_regra.intervalo_min_dias or (v_uso->>'consomeUso')::boolean is not true))
       or (v_uso->>'tipo' = 'fora_da_regra' and
         (v_fora >= v_regra.fora_regra_teto_ciclo or v_regra.fora_regra_acao = 'bloquear'
          or v_regra.fora_regra_acao is distinct from (v_uso->>'acao')
          or (v_uso->>'consomeUso')::boolean is distinct from
             (v_regra.fora_regra_acao <> 'cobrar_percentual_sem_consumir'))) then
      raise exception 'ASSINATURA_REGRA_ALTERADA' using errcode = 'P0001';
    end if;
    select i.id into v_item_id
    from public.comando_itens i
    where i.comando_id = v_comando_id and i.empresa_id = p_empresa_id and i.tipo = 'servico'
      and i.servico_id = (v_uso->>'servicoId')::uuid and i.profissional_id = (v_uso->>'profissionalId')::uuid
      and i.preco_unitario_centavos = (v_uso->>'precoUnitarioCentavos')::int
      and not exists (select 1 from public.assinatura_usos u where u.comando_item_id = i.id)
    order by i.id
    limit 1;
    if v_item_id is null then
      raise exception 'checkout_close_assinatura: item da comanda não encontrado para o uso do plano' using errcode = 'P0002';
    end if;
    insert into public.assinatura_usos (empresa_id, assinatura_id, ciclo_inicio, comando_id, comando_item_id, servico_id, profissional_id, data,
      tipo, consome_uso, valor_tabela_centavos, valor_cobrado_centavos, acao, motivos, aprovado_por, created_by)
    values (p_empresa_id, v_ass, v_ciclo, v_comando_id, v_item_id,
      (v_uso->>'servicoId')::uuid, (v_uso->>'profissionalId')::uuid, v_data,
      v_uso->>'tipo', (v_uso->>'consomeUso')::boolean, (v_uso->>'valorTabelaCentavos')::int, (v_uso->>'valorCobradoCentavos')::int,
      nullif(v_uso->>'acao', ''), coalesce(v_uso->'motivos', '[]'::jsonb), nullif(v_uso->>'aprovadoPor', '')::uuid, p_actor_id);
  end loop;
  return v_res;
end $$;
commit;
