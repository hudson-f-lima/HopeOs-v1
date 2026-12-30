begin;
set local lock_timeout = '5s';
lock table public.caixa_fechamentos, public.caixa_intencoes in access exclusive mode;
do $$
begin
  if pg_catalog.to_regclass('public.caixa_periodos') is not null then
    raise exception 'DOWN_RECUSADO: reverta primeiro o caixa por periodo' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.caixa_intencoes where estado = 'CANCELADA') then
    raise exception 'DOWN_RECUSADO: há cancelamentos gravados; a guarda precisa continuar' using errcode = 'P0001';
  end if;
end $$;
drop function public.caixa_fechamento_cancelar(uuid, uuid, text, date, int, int, text);
drop trigger trg_caixa_fechamento_efetivar on public.caixa_fechamentos;
drop function public.caixa_fechamento_efetivar();
drop table public.caixa_intencoes;
drop function public.caixa_pedido_hash(date, int, int, text);
commit;
