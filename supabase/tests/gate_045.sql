-- Gate 045 (D-140): schema de pagamento, sem executar liquidação na aplicação.
-- Cada falha exige SQLSTATE conhecido; fixtures são revertidas integralmente.
begin;

create function pg_temp.falha_045(comando text, estados text[], rotulo text)
returns void language plpgsql as $$
begin
  begin
    execute comando;
  exception when others then
    if not (sqlstate = any(estados)) then
      raise exception '045 %: SQLSTATE inesperado %: %', rotulo, sqlstate, sqlerrm;
    end if;
    return;
  end;
  raise exception 'FALHOU: aceitou 045 %', rotulo;
end $$;

-- Controle negativo do helper: sintaxe inválida não passa por CHECK esperado.
select pg_temp.falha_045(
 $q$select pg_temp.falha_045('select from ???',array['23514'],'controle sintaxe')$q$,
 array['P0001'],'helper rejeita SQLSTATE não esperado');

insert into public.empresas(id,nome) values
 ('90450000-0000-4000-8000-000000000001','Gate 045 A'),
 ('90450000-0000-4000-8000-000000000002','Gate 045 B');
insert into public.unidades(id,empresa_id,nome) values
 ('90450000-0000-4000-8000-000000000011','90450000-0000-4000-8000-000000000001','A1'),
 ('90450000-0000-4000-8000-000000000012','90450000-0000-4000-8000-000000000001','A2'),
 ('90450000-0000-4000-8000-000000000021','90450000-0000-4000-8000-000000000002','B1');
insert into public.profissionais(id,empresa_id,nome) values
 ('90450000-0000-4000-8000-000000000031','90450000-0000-4000-8000-000000000001','Pessoa A'),
 ('90450000-0000-4000-8000-000000000032','90450000-0000-4000-8000-000000000001','Pessoa B'),
 ('90450000-0000-4000-8000-000000000033','90450000-0000-4000-8000-000000000002','Pessoa C');
insert into auth.users(id,email) values
 ('90450000-0000-4000-8000-000000000040','gate045@example.invalid'),
 ('90450000-0000-4000-8000-000000000042','gate045-b@example.invalid');
insert into public.empresa_memberships(id,empresa_id,user_id,role) values
 ('90450000-0000-4000-8000-000000000041','90450000-0000-4000-8000-000000000001','90450000-0000-4000-8000-000000000040','recepcao'),
 ('90450000-0000-4000-8000-000000000043','90450000-0000-4000-8000-000000000002','90450000-0000-4000-8000-000000000042','admin');
insert into public.membership_units(membership_id,unit_id) values
 ('90450000-0000-4000-8000-000000000041','90450000-0000-4000-8000-000000000011');

create function pg_temp.lote_045(chave text, inicio date, fim date,
 unidade uuid default '90450000-0000-4000-8000-000000000011',
 profissional uuid default '90450000-0000-4000-8000-000000000031',
 empresa uuid default '90450000-0000-4000-8000-000000000001',
 estado text default 'draft', caixa uuid default null,
 pagador uuid default null, pago_em timestamptz default null)
returns uuid language sql as $$
 insert into public.professional_settlement_batches(
   empresa_id,unidade_id,professional_id,period_start,period_end,
   pure_commission_cents,net_payout_cents,idempotency_key,status,
   cash_flow_entry_id,paid_by_user_id,paid_at)
 values(empresa,unidade,profissional,inicio,fim,1000,1000,chave,estado,
   caixa,pagador,pago_em) returning id;
$$;
create function pg_temp.entrada_045(chave text, classe text, valor bigint,
 lote uuid default null, referencia uuid default null,
 unidade uuid default '90450000-0000-4000-8000-000000000011',
 profissional uuid default '90450000-0000-4000-8000-000000000031',
 empresa uuid default '90450000-0000-4000-8000-000000000001')
returns uuid language sql as $$
 insert into public.professional_wallet_ledger(
   empresa_id,unidade_id,professional_id,source_type,source_id,
   gross_cents,gateway_fee_cents,supply_cost_cents,net_cents,
   balance_after_cents,status,tax_classification,idempotency_key,
   settlement_batch_id,reference_ledger_id)
 values(empresa,unidade,profissional,'gate_045',chave,
   1000,0,0,valor,0,'posted',classe,chave,lote,referencia) returning id;
$$;

-- Contratos antigos continuam válidos; novas classes não substituem as cinco publicadas.
do $$
declare classe text;
begin
 foreach classe in array array['partner_quota','tip_exempt','indemnity_no_show','advance_offset','bonus'] loop
   perform pg_temp.entrada_045('045-antigo-'||classe,classe,100);
 end loop;
 -- Uma abertura por conta empresa/unidade/profissional; sinal livre; outra unidade é outra conta.
 perform pg_temp.entrada_045('045-abertura-positiva','opening_balance',200);
 perform pg_temp.falha_045($q$select pg_temp.entrada_045('045-abertura-segunda','opening_balance',-50)$q$,
   array['23505'],'segunda abertura na mesma conta');
 perform pg_temp.entrada_045('045-abertura-negativa','opening_balance',-200,
   unidade => '90450000-0000-4000-8000-000000000012');
 perform pg_temp.entrada_045('045-abertura-zero','opening_balance',0,
   profissional => '90450000-0000-4000-8000-000000000032');
 perform pg_temp.falha_045($q$select pg_temp.entrada_045('045-abertura-zero','opening_balance',1,
   unidade => '90450000-0000-4000-8000-000000000021',
   profissional => '90450000-0000-4000-8000-000000000033',
   empresa => '90450000-0000-4000-8000-000000000002')$q$,
   array['23505'],'idempotency_key continua única');
 perform pg_temp.falha_045($q$select pg_temp.entrada_045('045-invalida','classe_inexistente',100)$q$,
   array['23514'],'classe desconhecida');
end $$;

-- O período é inclusivo: 07/01 pertence ao primeiro lote, 08/01 é adjacente válido.
do $$
declare
 lote uuid;
 pagamento uuid;
 origem uuid;
 lote_fk uuid;
begin
 lote := pg_temp.lote_045('045-lote-base','2026-01-01','2026-01-07');
 perform pg_temp.lote_045('045-lote-adjacente','2026-01-08','2026-01-14');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-lote-duplicado','2026-01-01','2026-01-07')$q$,
   array['23505','23P01'],'período ativo duplicado');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-lote-cruzado','2026-01-07','2026-01-10')$q$,
   array['23P01'],'último dia compartilhado');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-lote-contido','2026-01-02','2026-01-03')$q$,
   array['23P01'],'período contido');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-lote-invertido','2026-02-02','2026-02-01')$q$,
   array['23514','22000'],'período invertido');
 -- Mesmo período em outra unidade, profissional ou empresa é independente.
 perform pg_temp.lote_045('045-lote-u2','2026-01-01','2026-01-07','90450000-0000-4000-8000-000000000012');
 perform pg_temp.lote_045('045-lote-p2','2026-01-01','2026-01-07',
   '90450000-0000-4000-8000-000000000011','90450000-0000-4000-8000-000000000032');
 perform pg_temp.lote_045('045-lote-e2','2026-01-01','2026-01-07',
   '90450000-0000-4000-8000-000000000021','90450000-0000-4000-8000-000000000033',
   '90450000-0000-4000-8000-000000000002');
 pagamento := pg_temp.entrada_045('045-payout','payout',-1000,lote);
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-1000,%L)',
   '045-payout-duplo','payout',lote),array['23505'],'um payout por lote');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,1000,%L)',
   '045-payout-positivo','payout',lote),array['23514'],'payout negativo');
 perform pg_temp.falha_045($q$select pg_temp.entrada_045('045-payout-sem-lote','payout',-1000)$q$,
   array['23514'],'payout exige lote');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-1000,%L,%L)',
   '045-payout-com-ref','payout',lote,pagamento),array['23514'],'payout não referencia estorno');
 perform pg_temp.entrada_045('045-payout-reversal','payout_reversal',1000,lote,pagamento);
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,1000,%L,%L)',
   '045-reversal-duplo','payout_reversal',lote,pagamento),array['23505'],'um estorno por payout');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-1000,%L,%L)',
   '045-reversal-negativo','payout_reversal',lote,pagamento),array['23514'],'reversal positivo');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,1000,%L)',
   '045-reversal-sem-ref','payout_reversal',lote),array['23514'],'reversal exige origem');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,1000,null,%L)',
   '045-reversal-sem-lote','payout_reversal',pagamento),array['23514'],'reversal exige lote');
 origem := pg_temp.entrada_045('045-gorjeta','tip_exempt',500);
 perform pg_temp.entrada_045('045-tip-reversal','tip_reversal',-500,null,origem);
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,500,null,%L)',
   '045-tip-positivo','tip_reversal',origem),array['23514'],'tip_reversal negativo');
 perform pg_temp.falha_045($q$select pg_temp.entrada_045('045-tip-sem-ref','tip_reversal',-500)$q$,
   array['23514'],'tip_reversal exige origem');
 -- FK do lote exige os três escopos; FK da referência preexistente também permanece.
 lote_fk := pg_temp.lote_045('045-lote-fk','2026-04-01','2026-04-07');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-100,%L,null,%L)',
   '045-lote-cross-unit','payout',lote_fk,'90450000-0000-4000-8000-000000000012'),array['23503'],'lote de outra unidade');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-100,%L,null,%L,%L)',
   '045-lote-cross-prof','payout',lote_fk,'90450000-0000-4000-8000-000000000011',
   '90450000-0000-4000-8000-000000000032'),array['23503'],'lote de outro profissional');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-100,%L,null,%L,%L,%L)',
   '045-lote-cross-empresa','payout',lote_fk,'90450000-0000-4000-8000-000000000021',
   '90450000-0000-4000-8000-000000000033','90450000-0000-4000-8000-000000000002'),
   array['23503'],'lote de outra empresa');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-100,null,%L,%L)',
   '045-ref-cross-unit','tip_reversal',origem,'90450000-0000-4000-8000-000000000012'),
   array['23503'],'referência de outra unidade');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-100,null,%L,%L,%L)',
   '045-ref-cross-prof','tip_reversal',origem,'90450000-0000-4000-8000-000000000011',
   '90450000-0000-4000-8000-000000000032'),array['23503'],'referência de outro profissional');
 perform pg_temp.falha_045(format('select pg_temp.entrada_045(%L,%L,-100,null,%L,%L,%L,%L)',
   '045-ref-cross-empresa','tip_reversal',origem,'90450000-0000-4000-8000-000000000021',
   '90450000-0000-4000-8000-000000000033','90450000-0000-4000-8000-000000000002'),
   array['23503'],'referência de outra empresa');
 perform pg_temp.entrada_045('045-ledger-u2','bonus',100,null,null,'90450000-0000-4000-8000-000000000012');
 perform pg_temp.entrada_045('045-ledger-e2','bonus',100,null,null,
   '90450000-0000-4000-8000-000000000021','90450000-0000-4000-8000-000000000033',
   '90450000-0000-4000-8000-000000000002');
 perform pg_temp.falha_045($q$update public.professional_wallet_ledger set net_cents=0$q$,
   array['55000'],'ledger continua append-only UPDATE');
 perform pg_temp.falha_045($q$delete from public.professional_wallet_ledger$q$,
   array['55000'],'ledger continua append-only DELETE');
end $$;

insert into public.cash_flow_ledger(id,empresa_id,unidade_id,settlement_date,direction,
 gross_cents,mdr_fee_cents,net_cents,status,idempotency_key) values
 ('90450000-0000-4000-8000-000000000051','90450000-0000-4000-8000-000000000001',
  '90450000-0000-4000-8000-000000000011','2026-02-08','outflow',1000,0,1000,'settled','045-caixa-1'),
 ('90450000-0000-4000-8000-000000000052','90450000-0000-4000-8000-000000000001',
  '90450000-0000-4000-8000-000000000012','2026-02-08','outflow',1000,0,1000,'settled','045-caixa-2'),
 ('90450000-0000-4000-8000-000000000053','90450000-0000-4000-8000-000000000002',
  '90450000-0000-4000-8000-000000000021','2026-02-08','outflow',1000,0,1000,'settled','045-caixa-3'),
 ('90450000-0000-4000-8000-000000000054','90450000-0000-4000-8000-000000000001',
  '90450000-0000-4000-8000-000000000011','2026-05-08','outflow',1000,0,1000,'settled','045-caixa-4');

-- Metadados completos, caixa 1:1, pagador da empresa e transições terminais.
do $$
declare lote uuid; transicao uuid;
begin
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-paid-sem-meta','2026-02-01','2026-02-07',
  estado=>'paid')$q$,array['23514'],'paid exige metadados');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-meta-parcial','2026-02-01','2026-02-07',
  estado=>'paid',pago_em=>now())$q$,array['23514'],'paid não aceita metadados parciais');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-draft-com-meta','2026-02-01','2026-02-07',
  pago_em=>now())$q$,array['23514'],'draft não tem metadados de pagamento');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-paid-caixa-u2','2026-02-01','2026-02-07',
  estado=>'paid',caixa=>'90450000-0000-4000-8000-000000000052',
  pagador=>'90450000-0000-4000-8000-000000000040',pago_em=>now())$q$,
  array['23503'],'caixa de outra unidade');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-paid-caixa-e2','2026-02-01','2026-02-07',
  estado=>'paid',caixa=>'90450000-0000-4000-8000-000000000053',
  pagador=>'90450000-0000-4000-8000-000000000040',pago_em=>now())$q$,
  array['23503'],'caixa de outra empresa');
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-paid-pagador-e2','2026-02-01','2026-02-07',
  estado=>'paid',caixa=>'90450000-0000-4000-8000-000000000051',
  pagador=>'90450000-0000-4000-8000-000000000042',pago_em=>now())$q$,
  array['23503'],'pagador de outra empresa');
 lote := pg_temp.lote_045('045-lote-paid','2026-02-01','2026-02-07',estado=>'paid',
  caixa=>'90450000-0000-4000-8000-000000000051',
  pagador=>'90450000-0000-4000-8000-000000000040',pago_em=>now());
 perform pg_temp.falha_045($q$select pg_temp.lote_045('045-caixa-reutilizado','2026-03-01','2026-03-07',
  estado=>'paid',caixa=>'90450000-0000-4000-8000-000000000051',
  pagador=>'90450000-0000-4000-8000-000000000040',pago_em=>now())$q$,
  array['23505'],'uma saída de caixa por lote');
 -- NFSe: preenchimento único NULL -> valor após paid; vazio, sobrescrita e limpeza recusados.
 perform pg_temp.falha_045(format('update public.professional_settlement_batches set nfse_reference=%L where id=%L',
  '  ',lote),array['P0001'],'nfse vazia em lote paid');
 update public.professional_settlement_batches set nfse_reference='NFSE-045-1' where id=lote;
 if not exists(select 1 from public.professional_settlement_batches where id=lote
   and status='paid' and nfse_reference='NFSE-045-1') then
   raise exception '045 preenchimento único de nfse_reference em paid falhou';
 end if;
 perform pg_temp.falha_045(format('update public.professional_settlement_batches set nfse_reference=%L where id=%L',
  'alterada',lote),array['P0001'],'sobrescrever nfse_reference de lote paid');
 perform pg_temp.falha_045(format('update public.professional_settlement_batches set nfse_reference=null where id=%L',
  lote),array['P0001'],'limpar nfse_reference de lote paid');
 perform pg_temp.falha_045(format('update public.professional_settlement_batches set period_end=%L where id=%L',
  '2026-02-08',lote),array['P0001'],'paid não pode ser reescrito');
 perform pg_temp.falha_045(format('update public.professional_settlement_batches set status=%L where id=%L',
  'draft',lote),array['P0001'],'paid não reabre como draft');
 perform pg_temp.falha_045(format('delete from public.professional_settlement_batches where id=%L',lote),
  array['P0001'],'paid não pode ser apagado');
 update public.professional_settlement_batches set status='reversed' where id=lote;
 perform pg_temp.falha_045(format('update public.professional_settlement_batches set status=%L where id=%L',
  'paid',lote),array['P0001'],'reversed terminal');
 perform pg_temp.falha_045(format('delete from public.professional_settlement_batches where id=%L',lote),
  array['P0001'],'reversed não pode ser apagado');
 transicao := pg_temp.lote_045('045-transicao','2026-05-01','2026-05-07');
 update public.professional_settlement_batches set status='approved',nfse_reference='GATE-045' where id=transicao;
 update public.professional_settlement_batches set status='paid',paid_at=now(),
   paid_by_user_id='90450000-0000-4000-8000-000000000040',
   cash_flow_entry_id='90450000-0000-4000-8000-000000000054' where id=transicao;
 if not exists(select 1 from public.professional_settlement_batches where id=transicao
   and status='paid' and nfse_reference='GATE-045') then
   raise exception '045 transição draft/approved/paid falhou';
 end if;
 perform pg_temp.falha_045($q$truncate public.professional_settlement_batches cascade$q$,
   array['55000'],'TRUNCATE não apaga lotes');
 -- Estornado libera o período, mantendo a trilha original.
 perform pg_temp.lote_045('045-lote-reaberto','2026-02-01','2026-02-07');
 if not exists(select 1 from public.professional_settlement_batches where id=lote and status='reversed'
   and paid_at is not null and cash_flow_entry_id='90450000-0000-4000-8000-000000000051') then
   raise exception '045 reversão perdeu metadados originais';
 end if;
end $$;

-- Preservar RLS e privilégios de clientes; índices precisam estar válidos.
do $$
declare tabela text; indice text;
begin
 foreach tabela in array array['professional_wallet_ledger','professional_settlement_batches'] loop
   if not (select relrowsecurity from pg_class where oid=to_regclass('public.'||tabela))
      or has_table_privilege('anon','public.'||tabela,'select')
      or has_table_privilege('authenticated','public.'||tabela,'insert')
      or not has_table_privilege('service_role','public.'||tabela,'insert') then
     raise exception '045 RLS/grants alterados em %',tabela;
   end if;
 end loop;
 if not has_column_privilege('service_role','public.professional_settlement_batches','paid_at','UPDATE')
   or has_column_privilege('authenticated','public.professional_settlement_batches','paid_at','UPDATE')
   or has_column_privilege('anon','public.professional_settlement_batches','paid_at','UPDATE') then
   raise exception '045 metadados de pagamento devem ser exclusivos do serviço';
 end if;
 foreach indice in array array['uq_payout_per_batch','uq_payout_reversal_per_entry','uq_active_settlement_batch_period'] loop
   if not exists(select 1 from pg_index where indexrelid=to_regclass('public.'||indice)
     and indisunique and indisvalid) then
     raise exception '045 índice único ausente/inválido: %',indice;
   end if;
 end loop;
end $$;

-- Leitura RLS efetiva: recepção só enxerga sua unidade, sem outra unidade/empresa.
-- SELECT temporário permite exercer a policy sem alterar grants publicados (rollback final).
grant select on public.professional_wallet_ledger,public.professional_settlement_batches to authenticated;
set local role authenticated;
set local "request.jwt.claim.sub" = '90450000-0000-4000-8000-000000000040';
do $$
begin
 if not exists(select 1 from public.professional_settlement_batches)
   or exists(select 1 from public.professional_settlement_batches
     where empresa_id<>'90450000-0000-4000-8000-000000000001'
        or unidade_id<>'90450000-0000-4000-8000-000000000011')
   or exists(select 1 from public.professional_wallet_ledger
     where empresa_id<>'90450000-0000-4000-8000-000000000001'
        or unidade_id<>'90450000-0000-4000-8000-000000000011') then
   raise exception '045 RLS não isolou empresa/unidade';
 end if;
end $$;
reset role;
rollback;
