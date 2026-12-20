begin;
SET LOCAL lock_timeout = '5s';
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
begin
  if jsonb_typeof(coalesce(p_usos, '[]'::jsonb)) <> 'array' then
    raise exception 'checkout_close_assinatura: p_usos deve ser uma lista' using errcode = '22023';
  end if;
  v_res := public.checkout_close_autoria(p_empresa_id, p_payload, p_preview, p_actor_id, p_integration_id);
  if coalesce((v_res->>'idempotent')::boolean, false) then
    return v_res;
  end if;
  v_comando_id := (v_res->>'comandoId')::uuid;
  select data into v_data from public.comandos where id = v_comando_id and empresa_id = p_empresa_id;
  for v_uso in select * from jsonb_array_elements(coalesce(p_usos, '[]'::jsonb)) loop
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
    values (p_empresa_id, (v_uso->>'assinaturaId')::uuid, (v_uso->>'cicloInicio')::date, v_comando_id, v_item_id,
      (v_uso->>'servicoId')::uuid, (v_uso->>'profissionalId')::uuid, v_data,
      v_uso->>'tipo', (v_uso->>'consomeUso')::boolean, (v_uso->>'valorTabelaCentavos')::int, (v_uso->>'valorCobradoCentavos')::int,
      nullif(v_uso->>'acao', ''), coalesce(v_uso->'motivos', '[]'::jsonb), nullif(v_uso->>'aprovadoPor', '')::uuid, p_actor_id);
  end loop;
  return v_res;
end $$;
LOCK TABLE public.comandos IN SHARE ROW EXCLUSIVE MODE;
DROP TRIGGER checkout_origem_imutavel_046 ON public.comandos;
DROP TRIGGER checkout_vincular_046 ON public.comandos;
DROP FUNCTION public.checkout_inserido_046();
DROP FUNCTION public.checkout_vincular_046(public.comandos,boolean);
DROP FUNCTION public.checkout_uuid_046(uuid,uuid);
DROP TABLE public.checkout_agendamentos_046;
commit;
