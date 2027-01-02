begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from public.caixa_periodos) then
    raise exception 'rollback recusado: já existe caixa aberto ou fechado por período';
  end if;
end $$;
drop trigger trg_caixa_periodo on public.comandos;
drop trigger trg_caixa_periodo on public.caixa_movimentos;
drop trigger trg_caixa_periodo on public.caixa_ajustes;
drop trigger trg_caixa_periodo on public.caixa_recebimentos_carteira;
drop trigger trg_caixa_fechar_por_periodo on public.caixa_fechamentos;
drop function public.caixa_reabrir(uuid, uuid, text, text, uuid);
drop function public.caixa_fechar(uuid, uuid, integer, integer, text, text, date, text, uuid, uuid);
drop function public.caixa_conferir(uuid, uuid, integer, text, uuid);
drop function public.caixa_abrir(uuid, uuid, integer, text, text, uuid);
drop function public.caixa_periodo_esperado(uuid, uuid);
drop function public.caixa_fechamento_exigir_periodo();
drop function public.caixa_periodo_carimbar();
drop function public.caixa_periodo_travar(uuid, uuid);
drop table public.caixa_reaberturas;
alter table public.caixa_recebimentos_carteira drop column caixa_periodo_id;
alter table public.caixa_ajustes drop column desfaz_id, drop column caixa_periodo_id, drop constraint caixa_ajustes_empresa_id;
alter table public.caixa_movimentos drop column caixa_periodo_id;
alter table public.comandos drop column caixa_periodo_id;
alter table public.caixa_fechamentos drop constraint caixa_fechamentos_periodo_check, drop column caixa_periodo_id,
  drop column primeira_contagem_centavos, drop column fica_centavos, drop column destino, drop constraint caixa_fechamentos_empresa_id;
drop table public.caixa_contagens;
drop table public.caixa_periodos;
drop function public.caixa_periodo_so_situacao();
commit;
