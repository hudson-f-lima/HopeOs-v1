#!/usr/bin/env bash
# D-140: rollback com dados e promoção sobre legado incompatível falham fechados.
set -euo pipefail
cd "$(dirname "$0")/../.."
SOURCE_DB=${TEST_DB:-hopeos_migrations_test}
DB045="hopeos_negativo_045_$$"
TMP045=$(mktemp -d)
cleanup() { dropdb --if-exists --force "$DB045" >/dev/null; rm -rf -- "$TMP045"; }
trap cleanup EXIT
q() { psql -X -v ON_ERROR_STOP=1 -qAt -d "$DB045" "$@"; }
clone() { dropdb --if-exists --force "$DB045" >/dev/null; createdb --template="$SOURCE_DB" "$DB045"; }
recusa() {
  local file=$1 message=$2
  if q -v VERBOSITY=verbose -f "$file" >"$TMP045/erro" 2>&1; then
    echo "FALHOU: $file aceitou $message"; exit 1
  fi
  grep -F 'ERROR:  P0001:' "$TMP045/erro" >/dev/null
  grep -F "$message" "$TMP045/erro" >/dev/null
}
seed() {
  q <<'SQL'
insert into empresas(id,nome) values ('e4520000-0000-4000-8000-000000000001','Fixture negativa045');
insert into unidades(id,empresa_id,nome) values ('b4520000-0000-4000-8000-000000000001','e4520000-0000-4000-8000-000000000001','U045');
insert into profissionais(id,empresa_id,nome) values ('a4520000-0000-4000-8000-000000000001','e4520000-0000-4000-8000-000000000001','P045');
SQL
}
clone
seed
q <<'SQL'
insert into professional_wallet_ledger(empresa_id,unidade_id,professional_id,source_type,source_id,gross_cents,gateway_fee_cents,supply_cost_cents,net_cents,balance_after_cents,status,tax_classification,idempotency_key)
values ('e4520000-0000-4000-8000-000000000001','b4520000-0000-4000-8000-000000000001','a4520000-0000-4000-8000-000000000001','fixture','opening',123,0,0,123,123,'settled','opening_balance','neg045-opening');
SQL
recusa supabase/rollback/045_down.sql '045: dados operacionais presentes'
[ "$(q -c "select count(*) from professional_wallet_ledger where idempotency_key='neg045-opening' and net_cents=123")" = 1 ]
[ "$(q -c "select count(*) from information_schema.columns where table_schema='public' and table_name='professional_wallet_ledger' and column_name='settlement_batch_id'")" = 1 ]
echo 'OK controle_negativo_045: rollback recusado e dado/schema preservados'

# Sem a exclusão de intervalos, o gate deve denunciar exatamente o overlap aceito.
clone
q -c 'alter table professional_settlement_batches drop constraint excl_active_settlement_batch_period_045' >/dev/null
if q -f supabase/tests/gate_045.sql >"$TMP045/gate" 2>&1; then
  echo 'FALHOU: gate045 passou sem exclusão de intervalos'; exit 1
fi
grep -F 'FALHOU: aceitou 045 último dia compartilhado' "$TMP045/gate" >/dev/null
echo 'OK controle_negativo_045: gate detectou proteção de overlap removida'

# Sem o índice de abertura única, o gate deve denunciar a segunda abertura na mesma conta.
clone
q -c 'drop index uq_opening_balance_per_account' >/dev/null
if q -f supabase/tests/gate_045.sql >"$TMP045/gate" 2>&1; then
  echo 'FALHOU: gate045 passou sem abertura única'; exit 1
fi
grep -F 'FALHOU: aceitou 045 segunda abertura na mesma conta' "$TMP045/gate" >/dev/null
echo 'OK controle_negativo_045: gate detectou abertura única removida'

# Sem a regra de preenchimento único, o gate deve denunciar a sobrescrita da NFSe em lote paid.
clone
q <<'SQL' >/dev/null
create or replace function public.settlement_batch_preservar_045() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if tg_op = 'DELETE' then
    if old.status in ('paid', 'reversed') then raise exception '045: lote liquidado imutável'; end if;
    return old;
  end if;
  if old.status = 'reversed' and new is distinct from old then raise exception '045: lote reversed é terminal'; end if;
  if old.status = 'paid' and (new.status not in ('paid', 'reversed')
    or (to_jsonb(new) - 'status' - 'nfse_reference') is distinct from (to_jsonb(old) - 'status' - 'nfse_reference')) then
    raise exception '045: snapshot de lote paid é imutável';
  end if;
  return new;
end $$;
SQL
if q -f supabase/tests/gate_045.sql >"$TMP045/gate" 2>&1; then
  echo 'FALHOU: gate045 passou sem preenchimento único de NFSe'; exit 1
fi
grep -F 'FALHOU: aceitou 045 nfse vazia em lote paid' "$TMP045/gate" >/dev/null
echo 'OK controle_negativo_045: gate detectou NFSe pós-paid sem preenchimento único'

# A 045 não fabrica auditoria para paid antigo nem apaga rascunhos conflitantes.
clone
q -f supabase/rollback/045_down.sql >/dev/null
seed
q <<'SQL'
insert into professional_settlement_batches(empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,status,idempotency_key)
values ('e4520000-0000-4000-8000-000000000001','b4520000-0000-4000-8000-000000000001','a4520000-0000-4000-8000-000000000001','2027-01-01','2027-01-07',100,100,'paid','neg045-paid');
SQL
recusa supabase/migrations/045_equipe_payout_ledger.sql '045: lote paid legado sem auditoria'
[ "$(q -c "select count(*) from professional_settlement_batches where status='paid' and idempotency_key='neg045-paid'")" = 1 ]
q -c "update professional_settlement_batches set status='draft' where idempotency_key='neg045-paid'" >/dev/null
q <<'SQL'
insert into professional_settlement_batches(empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,idempotency_key)
values ('e4520000-0000-4000-8000-000000000001','b4520000-0000-4000-8000-000000000001','a4520000-0000-4000-8000-000000000001','2027-01-05','2027-01-12',100,100,'neg045-overlap');
SQL
recusa supabase/migrations/045_equipe_payout_ledger.sql '045: lotes ativos sobrepostos'
[ "$(q -c "select count(*) from professional_settlement_batches where empresa_id='e4520000-0000-4000-8000-000000000001'")" = 2 ]
echo 'OK controle_negativo_045: preflight paid/overlap recusado sem reescrever legado'
