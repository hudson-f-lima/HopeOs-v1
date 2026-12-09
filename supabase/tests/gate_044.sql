-- Gate 044 (D-131) — auditoria da carteira e recebimentos avulsos no caixa. Fixtures revertidas ao final.
begin;

insert into auth.users(id, email) values ('aaaaaaaa-0000-4000-8000-000000000001', 'gate044@example.invalid');
insert into public.empresas (id, nome) values ('eeeeeeee-0000-4000-8000-000000000001', 'E1'), ('eeeeeeee-0000-4000-8000-000000000002', 'E2');
insert into public.unidades (id, empresa_id, nome) values
  ('bbbbbbbb-0000-4000-8000-000000000001', 'eeeeeeee-0000-4000-8000-000000000001', 'U1'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'eeeeeeee-0000-4000-8000-000000000001', 'U2');
insert into public.clientes (id, empresa_id, nome) values
  ('cccccccc-0000-4000-8000-000000000001', 'eeeeeeee-0000-4000-8000-000000000001', 'Cliente 1'),
  ('cccccccc-0000-4000-8000-000000000002', 'eeeeeeee-0000-4000-8000-000000000001', 'Cliente 2');
insert into public.formas_pagamento (empresa_id, code, label) values ('eeeeeeee-0000-4000-8000-000000000001', 'pix', 'PIX')
  on conflict do nothing;

create or replace function pg_temp.deve_falhar(sql text, rotulo text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'OK recusado: % (%)', rotulo, sqlstate; return; end;
  raise exception 'FALHOU: aceitou %', rotulo;
end $$;

-- 1) Lançamento automático antigo continua válido sem autor/motivo.
insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key)
values ('eeeeeeee-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000001',
  'overpayment_credit', 'free_credit_non_expiring', 500, 500, 'auto-1');
-- 2) Manual sem autor/motivo: recusado. Motivo em branco: recusado.
select pg_temp.deve_falhar($q$insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','manual_adjust','free_credit_non_expiring',-100,400,'man-1')$q$, 'manual sem autor e motivo');
select pg_temp.deve_falhar($q$insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key, created_by_user_id, reason)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','manual_adjust','free_credit_non_expiring',-100,400,'man-2','aaaaaaaa-0000-4000-8000-000000000001','   ')$q$, 'motivo em branco');
-- 3) Manual com autor e motivo: aceito.
insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key, created_by_user_id, reason)
values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','manual_adjust','free_credit_non_expiring',-100,400,'man-3','aaaaaaaa-0000-4000-8000-000000000001','Crédito lançado em dobro');
-- 4) Recebimento: soma errada, depósito com quitação, forma fora do cadastro, unidade de outra empresa: recusados.
select pg_temp.deve_falhar($q$insert into public.caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, debt_settled_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','2026-12-09','debt_settlement','pix',1000,600,300,'r-soma','aaaaaaaa-0000-4000-8000-000000000001','Quitação')$q$, 'soma diferente do valor');
select pg_temp.deve_falhar($q$insert into public.caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, debt_settled_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','2026-12-09','credit_deposit','pix',1000,400,600,'r-dep','aaaaaaaa-0000-4000-8000-000000000001','Depósito')$q$, 'crédito avulso quitando fiado');
select pg_temp.deve_falhar($q$insert into public.caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, debt_settled_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','2026-12-09','credit_deposit','boleto',1000,0,1000,'r-forma','aaaaaaaa-0000-4000-8000-000000000001','Depósito')$q$, 'forma fora do cadastro');
select pg_temp.deve_falhar($q$insert into public.caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, debt_settled_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
  values ('eeeeeeee-0000-4000-8000-000000000002','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','2026-12-09','credit_deposit','pix',1000,0,1000,'r-tenant','aaaaaaaa-0000-4000-8000-000000000001','Depósito')$q$, 'unidade/cliente de outra empresa');
select pg_temp.deve_falhar($q$insert into public.caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, debt_settled_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','2026-12-09','credit_deposit','pix',1000,0,1000,'r-sem-motivo','aaaaaaaa-0000-4000-8000-000000000001',' ')$q$, 'recebimento sem motivo');
-- 5) Quitação com excedente (600 de fiado + 400 de crédito): aceita, com os dois lançamentos ligados.
insert into public.caixa_recebimentos_carteira (id, empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, debt_settled_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
values ('dddddddd-0000-4000-8000-000000000001','eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','2026-12-09','debt_settlement','pix',1000,600,400,'r-ok','aaaaaaaa-0000-4000-8000-000000000001','Quitação do fiado de novembro');
insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key, created_by_user_id, reason, cash_receipt_id) values
 ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','debt_settled_manual','debt_ledger',600,0,'l-quita','aaaaaaaa-0000-4000-8000-000000000001','Quitação do fiado de novembro','dddddddd-0000-4000-8000-000000000001'),
 ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','manual_credit_deposit','free_credit_non_expiring',400,800,'l-cred','aaaaaaaa-0000-4000-8000-000000000001','Quitação do fiado de novembro','dddddddd-0000-4000-8000-000000000001');
-- 6) Ligação com recebimento de outro cliente ou outra unidade: recusada. Tipo automático com recebimento: recusado.
select pg_temp.deve_falhar($q$insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key, created_by_user_id, reason, cash_receipt_id)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000002','manual_credit_deposit','free_credit_non_expiring',400,400,'l-x-cli','aaaaaaaa-0000-4000-8000-000000000001','x motivo','dddddddd-0000-4000-8000-000000000001')$q$, 'recebimento de outro cliente');
select pg_temp.deve_falhar($q$insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key, created_by_user_id, reason, cash_receipt_id)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000002','cccccccc-0000-4000-8000-000000000001','manual_credit_deposit','free_credit_non_expiring',400,400,'l-x-uni','aaaaaaaa-0000-4000-8000-000000000001','x motivo','dddddddd-0000-4000-8000-000000000001')$q$, 'recebimento de outra unidade');
select pg_temp.deve_falhar($q$insert into public.client_wallet_ledger (empresa_id, unidade_id, cliente_id, tx_type, bucket_type, amount_cents, balance_after_cents, idempotency_key, cash_receipt_id)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','overpayment_credit','free_credit_non_expiring',400,400,'l-x-tipo','dddddddd-0000-4000-8000-000000000001')$q$, 'tipo automático ligado a recebimento');
-- 7) Idempotência e append-only.
select pg_temp.deve_falhar($q$insert into public.caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, debt_settled_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
  values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','2026-12-09','credit_deposit','pix',50,0,50,'r-ok','aaaaaaaa-0000-4000-8000-000000000001','Repetida')$q$, 'idempotency_key repetida');
select pg_temp.deve_falhar($q$update public.caixa_recebimentos_carteira set reason = 'trocado'$q$, 'UPDATE no recebimento');
select pg_temp.deve_falhar($q$delete from public.caixa_recebimentos_carteira$q$, 'DELETE no recebimento');
select pg_temp.deve_falhar($q$truncate public.caixa_recebimentos_carteira cascade$q$, 'TRUNCATE no recebimento');
select pg_temp.deve_falhar($q$update public.client_wallet_ledger set reason = 'trocado'$q$, 'UPDATE no ledger (038 intacto)');
-- 8) RLS e privilégios.
do $$
declare rls boolean; pol int; upd boolean; ins boolean;
begin
  select relrowsecurity into rls from pg_class where oid = 'public.caixa_recebimentos_carteira'::regclass;
  select count(*) into pol from pg_policies where schemaname='public' and tablename='caixa_recebimentos_carteira' and policyname='escopo_de_leitura' and cmd='SELECT';
  select has_table_privilege('service_role','public.caixa_recebimentos_carteira','UPDATE') into upd;
  select has_table_privilege('service_role','public.caixa_recebimentos_carteira','INSERT') into ins;
  if not rls or pol <> 1 or upd or not ins then raise exception 'FALHOU RLS/privilégios: rls=% pol=% update=% insert=%', rls, pol, upd, ins; end if;
  if has_table_privilege('anon','public.caixa_recebimentos_carteira','SELECT') or has_table_privilege('authenticated','public.caixa_recebimentos_carteira','INSERT') then
    raise exception 'FALHOU: anon lê ou authenticated grava';
  end if;
  raise notice 'OK RLS ligada, leitura por escopo, service_role só select/insert, anon sem acesso';
end $$;

-- 9) RLS por unidade: a recepção ligada só à U1 lê só o recebimento da U1.
insert into public.caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, credit_added_cents, idempotency_key, created_by_user_id, reason)
values ('eeeeeeee-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000002','cccccccc-0000-4000-8000-000000000001','2026-12-09','credit_deposit','pix',700,700,'r-u2','aaaaaaaa-0000-4000-8000-000000000001','Crédito na U2');
insert into auth.users(id, email) values ('aaaaaaaa-0000-4000-8000-000000000002', 'gate044-recepcao@example.invalid');
insert into public.empresa_memberships(id, empresa_id, user_id, role) values
  ('aaaaaaaa-0000-4000-8000-000000000041', 'eeeeeeee-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'recepcao');
insert into public.membership_units values ('aaaaaaaa-0000-4000-8000-000000000041', 'bbbbbbbb-0000-4000-8000-000000000001');
grant select on public.caixa_recebimentos_carteira to authenticated;
set local role authenticated;
set local "request.jwt.claim.sub" = 'aaaaaaaa-0000-4000-8000-000000000002';
do $$
begin
  if (select count(*) from public.caixa_recebimentos_carteira) <> 1
    or exists (select 1 from public.caixa_recebimentos_carteira where unidade_id <> 'bbbbbbbb-0000-4000-8000-000000000001') then
    raise exception 'RLS deveria mostrar só o recebimento da unidade autorizada';
  end if;
  raise notice 'OK RLS: recepção da U1 lê 1 recebimento, nenhum da U2';
end $$;
reset role;

rollback;
