-- Execute exclusivamente num PG17 descartável, com todas as migrations.
-- Deve falhar antes do DRAFT e passar depois. Todo dado é sintético, rollback final.
\set ON_ERROR_STOP 1
begin;
set local client_min_messages = warning;
create function pg_temp.pedido(chave text, tipo text, extra jsonb default '{}'::jsonb)
returns jsonb language sql as $$
  select jsonb_build_object('idempotencyKey',chave,'tipo',tipo,'data',current_date,
  'motivoCodigo','erro_lancamento','motivo','Teste isolado de estoque histórico') || extra
$$;
create function pg_temp.venda(e uuid, ator uuid, p uuid, q integer) returns uuid language plpgsql as $$
declare c uuid := gen_random_uuid(); r jsonb;
begin
  r := public.checkout_close_autoria(e,jsonb_build_object('id',c,'data',current_date,'idempotencyKey',c::text),
    jsonb_build_object('totals',jsonb_build_object('itensLiquidosCentavos',q*1000,'totalRecebidoCentavos',q*1000,
      'produtosLiquidosCentavos',q*1000,'receitaEmpresaCentavos',q*1000,'totalCustoProdutosCentavos',q*200),
    'payments',jsonb_build_array(jsonb_build_object('formaCode','pix','valorCentavos',q*1000)),
    'itens',jsonb_build_array(jsonb_build_object('tipo','produto','produtoId',p,'quantidade',q,
      'precoUnitarioCentavos',1000,'custoUnitarioCentavos',200,'valorBrutoCentavos',q*1000,
      'valorLiquidoCentavos',q*1000,'totalVendaCentavos',q*1000,'totalCustoCentavos',q*200,
      'receitaEmpresaCentavos',q*1000))),ator,null);
  assert (r->>'comandoId')::uuid=c, 'checkout não fechou';
  return c;
end $$;
do $$
declare e uuid := gen_random_uuid(); ator uuid := gen_random_uuid(); p_off uuid := gen_random_uuid();
  p_on uuid := gen_random_uuid(); c_off uuid; c_on uuid; outro uuid; i_off uuid; i_on uuid; r jsonb; p jsonb;
begin
  insert into empresas(id,nome) values (e,'Empresa Sintética Histórico Estoque');
  insert into app_users(id,email,nome) values (ator,ator::text||'@teste.invalid','Admin sintético');
  insert into empresa_memberships(empresa_id,user_id,role) values(e,ator,'admin');
  insert into produtos(id,empresa_id,nome,estoque_atual,controla_estoque,custo_centavos,preco_venda_centavos)
    values(p_off,e,'OFF',10,false,200,1000),(p_on,e,'ON',10,true,200,1000);
  c_off := pg_temp.venda(e,ator,p_off,3);
  select id into strict i_off from comando_itens where comando_id=c_off;
  assert not exists(select 1 from produto_estoque_movimentos where comando_item_id=i_off),'OFF gerou baixa';
  update produtos set controla_estoque=true where id=p_off;
  perform public.produto_estoque_ajuste_autoria(e,p_off,'entrada',2,200,'Ajuste sintético de estoque',ator,null);
  outro := pg_temp.venda(e,ator,p_off,1);
  assert (select estoque_atual from produtos where id=p_off)=11,'saldo após ajuste e outra venda';
  p := pg_temp.pedido('historico-off','total');
  r := public.comanda_estornar(e,c_off,p,ator);
  assert (r->>'reembolsoCentavos')::int=3000,'OFF perdeu reembolso';
  assert (select estoque_atual from produtos where id=p_off)=11,'OFF→ON inventou estoque';
  assert not exists(select 1 from produto_estoque_movimentos where comando_item_id=i_off),'OFF criou movimento';
  assert not (r->'itens'->0->>'devolveEstoque')::boolean,'OFF flag incorreta';
  r := public.comanda_estornar(e,c_off,p,ator);
  assert (r->>'idempotent')::boolean,'OFF replay';
  assert (select estoque_atual from produtos where id=p_off)=11,'OFF replay alterou estoque';
  c_on := pg_temp.venda(e,ator,p_on,3);
  select id into strict i_on from comando_itens where comando_id=c_on;
  assert (select estoque_atual from produtos where id=p_on)=7,'ON sem baixa';
  assert (select count(*) from produto_estoque_movimentos where comando_item_id=i_on and tipo='venda' and quantidade=3)=1,'baixa não vinculada';
  update produtos set controla_estoque=false where id=p_on;
  p := pg_temp.pedido('historico-on-p1','parcial',jsonb_build_object('itens',jsonb_build_array(jsonb_build_object('comandoItemId',i_on,'quantidade',1))));
  r := public.comanda_estornar(e,c_on,p,ator);
  assert (r->>'reembolsoCentavos')::int=1000,'ON parcial mudou valor';
  assert (r->'itens'->0->>'devolveEstoque')::boolean,'ON flag falsa';
  assert (select estoque_atual from produtos where id=p_on)=8,'ON→OFF não restituiu baixa';
  r := public.comanda_estornar(e,c_on,p,ator);
  assert (r->>'idempotent')::boolean,'ON replay';
  assert (select estoque_atual from produtos where id=p_on)=8,'ON replay duplicou';
  r := public.comanda_estornar(e,c_on,pg_temp.pedido('historico-on-p2','parcial',
       jsonb_build_object('itens',jsonb_build_array(jsonb_build_object('comandoItemId',i_on,'quantidade',1,'devolveEstoque',false)))),ator);
  assert not (r->'itens'->0->>'devolveEstoque')::boolean,'renúncia ignorada';
  assert (select estoque_atual from produtos where id=p_on)=8,'renúncia alterou estoque';
  update produtos set controla_estoque=true where id=p_on;
  r := public.comanda_estornar(e,c_on,pg_temp.pedido('historico-on-total','total'),ator);
  assert (select estoque_atual from produtos where id=p_on)=9,'parciais + total excederam baixa/restituição';
  assert (select sum(quantidade) from produto_estoque_movimentos where comando_item_id=i_on and tipo='devolucao')=2,'quantidade física divergente';
  assert (select sum(valor_centavos) from comanda_estorno_pagamentos where comando_id=c_on)=3000,'reembolso total divergente';
  assert (select sum(custo_centavos) from comanda_estorno_itens where comando_id=c_on)=600,'custo mudou';
end $$;
rollback;
