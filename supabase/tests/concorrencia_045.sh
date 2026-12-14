#!/usr/bin/env bash
# D-140: concorrência REAL em conexões independentes, sem pagamentos de produção.
# Clona o banco efêmero do runner: inclusive o vencedor é descartado no trap.
set -euo pipefail
SOURCE_DB=${TEST_DB:-hopeos_migrations_test}
DB045="hopeos_concorrencia_045_$$"
TMP045=$(mktemp -d)
PA='' PB=''
cleanup() {
  [ -z "$PA" ] || wait "$PA" 2>/dev/null || true
  [ -z "$PB" ] || wait "$PB" 2>/dev/null || true
  dropdb --if-exists --force "$DB045" >/dev/null
  rm -rf -- "$TMP045"
}
trap cleanup EXIT
createdb --template="$SOURCE_DB" "$DB045"
q() { psql -X -v ON_ERROR_STOP=1 -qAt -d "$DB045" "$@"; }
E=e4510000-0000-4000-8000-000000000001
U=b4510000-0000-4000-8000-000000000001
P=a4510000-0000-4000-8000-000000000001
B=d4510000-0000-4000-8000-000000000001
q -c "insert into empresas(id,nome) values('$E','Fixture concorrência045');
insert into unidades(id,empresa_id,nome) values('$U','$E','U045');
insert into profissionais(id,empresa_id,nome) values('$P','$E','Fixture profissional045');" >/dev/null

batch() {
  printf "insert into professional_settlement_batches(empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,idempotency_key) values('%s','%s','%s','%s','%s',100,100,'%s');" "$E" "$U" "$P" "$1" "$2" "$3"
}
# A já inseriu, mas ainda não confirmou; B disputa enquanto o lock está vivo.
# Observa PgSleep e Lock no servidor: não depende apenas de um sleep no shell.
race() {
  local name=$1 insert_a=$2 insert_b=$3 expected=$4 verify=$5
  local app_a="conc045_${name}_a" app_b="conc045_${name}_b" ready=0 blocked=0 rc_a=0 rc_b=0
  PGAPPNAME="$app_a" q -v VERBOSITY=verbose -c "begin; $insert_a select pg_sleep(3); commit;" >"$TMP045/a" 2>&1 & PA=$!
  for ((i=0;i<100;i++)); do
    if [ "$(q -c "select count(*) from pg_stat_activity where application_name='$app_a' and wait_event='PgSleep'")" = 1 ]; then ready=1; break; fi
    sleep 0.02
  done
  [ "$ready" = 1 ] || { cat "$TMP045/a"; echo "FALHOU $name: A não segurou transação"; exit 1; }
  PGAPPNAME="$app_b" q -v VERBOSITY=verbose -c "$insert_b" >"$TMP045/b" 2>&1 & PB=$!
  for ((i=0;i<100;i++)); do
    if [ "$(q -c "select count(*) from pg_stat_activity where application_name='$app_b' and wait_event_type='Lock'")" = 1 ]; then blocked=1; break; fi
    sleep 0.02
  done
  wait "$PA" || rc_a=$?; PA=''
  wait "$PB" || rc_b=$?; PB=''
  [ "$rc_a" = 0 ] && [ "$rc_b" != 0 ] && [ "$blocked" = 1 ] || {
    cat "$TMP045/a" "$TMP045/b"; echo "FALHOU $name: vencedor=$rc_a perdedor=$rc_b lock=$blocked"; exit 1;
  }
  rg_fallback_pattern="ERROR:  ($expected):"
  grep -Eq "$rg_fallback_pattern" "$TMP045/b" || { cat "$TMP045/b"; echo "FALHOU $name: SQLSTATE inesperado"; exit 1; }
  [ "$(q -c "$verify")" = 1 ] || { echo "FALHOU $name: contagem final diferente de 1"; exit 1; }
  echo "OK concorrencia_045 $name: 1 vencedor, 1 conflito esperado; espera real por lock"
}

race overlap "$(batch 2027-01-01 2027-01-07 overlap-a)" "$(batch 2027-01-05 2027-01-12 overlap-b)" '23P01' \
  "select count(*) from professional_settlement_batches where empresa_id='$E' and period_start < '2027-02-01'"
race duplicate "$(batch 2027-02-01 2027-02-07 duplicate-a)" "$(batch 2027-02-01 2027-02-07 duplicate-b)" '23505|23P01' \
  "select count(*) from professional_settlement_batches where empresa_id='$E' and period_start = '2027-02-01'"

q -c "insert into professional_settlement_batches(id,empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,idempotency_key)
values('$B','$E','$U','$P','2027-03-01','2027-03-07',100,100,'payout-batch');" >/dev/null
payout() {
  printf "insert into professional_wallet_ledger(empresa_id,unidade_id,professional_id,source_type,source_id,gross_cents,gateway_fee_cents,supply_cost_cents,net_cents,balance_after_cents,status,tax_classification,idempotency_key,settlement_batch_id) values('%s','%s','%s','settlement_batch','%s',100,0,0,-100,0,'settled','payout','%s','%s');" "$E" "$U" "$P" "$B" "$1" "$B"
}
race payout "$(payout payout-a)" "$(payout payout-b)" '23505' \
  "select count(*) from professional_wallet_ledger where settlement_batch_id='$B' and tax_classification='payout'"

echo 'OK concorrencia_045: overlap, período duplicado e payout duplicado; fixtures descartadas'
