-- Rollback da Migration 037 (D-121). Preserva histórico e a extensão compartilhada.
begin;
lock table public.clientes, public.client_merge_audit in access exclusive mode;
do $$ begin
  if exists (select from public.client_merge_audit)
     or exists (select from public.clientes where shared_phone_family
                or merged_into_client_id is not null or name_phonetic_key is not null) then
    raise exception 'Rollback 037 bloqueado: existem dados de identidade ou auditoria';
  end if;
end $$;

drop function public.clientes_desfazer_mescla(uuid,uuid,uuid);
drop function public.clientes_mesclar(uuid,uuid,uuid,uuid,text,real);
drop function public.agendamento_publico_atendimento_criar_identidade(uuid,text,uuid,jsonb,date,jsonb,bigint,jsonb);
drop function public.agendamento_publico_criar_identidade(uuid,text,uuid,jsonb,jsonb,jsonb);
drop function public.cliente_resolver_reserva_037(uuid,text,uuid,jsonb);
drop table public.client_merge_audit;
drop index public.clientes_nome_trgm_037, public.clientes_numero_titular_037;
alter table public.clientes drop constraint clientes_destino_empresa_037,
  drop constraint clientes_destino_distinto_037, drop constraint clientes_empresa_id_id_037,
  drop column merged_into_client_id, drop column shared_phone_family, drop column name_phonetic_key;
alter table public.unidades drop constraint unidades_empresa_id_id_037;
commit;
