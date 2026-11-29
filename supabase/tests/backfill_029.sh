#!/usr/bin/env bash
# Backfill da 029 (D-098) sobre dados anteriores a ela: num banco DESCARTÁVEL (<TEST_DB>_029) aplica
# 001–028, grava cobranças como a 022 gravava (sem regra), aplica a 029 e confere que só as pagas
# receberam o cadastro atual com regra_origem = 'migracao_029'.
# Uso: PGHOST=... PGPORT=... PGUSER=postgres supabase/tests/backfill_029.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
B=${TEST_DB:-hopeos_migrations_test}_029
trap 'psql -qX -d postgres -c "drop database if exists $B" >/dev/null 2>&1 || true' EXIT
psql -v ON_ERROR_STOP=1 -qX -d postgres -c "drop database if exists $B" -c "create database $B" >/dev/null
q() { psql -v ON_ERROR_STOP=1 -qX -d "$B" "$@"; }
q -f supabase/tests/supabase_shim.sql >/dev/null
for f in supabase/migrations/[0-9][0-9][0-9]_*.sql; do
  n=$(basename "$f" | cut -c1-3)
  if [ "$((10#$n))" -lt 29 ]; then q -f "$f" >/dev/null; fi
done
q >/dev/null <<'SQL'
insert into empresas (id, nome) values ('e2910000-0000-4000-8000-00000000000a', 'A');
insert into clientes (id, empresa_id, nome) values ('d2910000-0000-4000-8000-0000000000a1', 'e2910000-0000-4000-8000-00000000000a', 'Cli');
insert into formas_pagamento (empresa_id, code, label, taxa_pct, taxa_fixa_centavos) values ('e2910000-0000-4000-8000-00000000000a', 'credito', 'Crédito', 3, 10);
insert into assinatura_planos (id, empresa_id, nome, preco_centavos, comissao_regra, comissao_percentual) values
  ('f2910000-0000-4000-8000-0000000000a1', 'e2910000-0000-4000-8000-00000000000a', 'P', 10000, 'rateio', 40);
insert into assinaturas (id, empresa_id, cliente_id, plano_id, inicio) values
  ('a2910000-0000-4000-8000-0000000000a1', 'e2910000-0000-4000-8000-00000000000a', 'd2910000-0000-4000-8000-0000000000a1', 'f2910000-0000-4000-8000-0000000000a1', current_date - 90);
insert into assinatura_cobrancas (id, empresa_id, assinatura_id, ciclo_inicio, vencimento, valor_centavos, estado, pago_em, forma) values
  ('c2910000-0000-4000-8000-000000000001', 'e2910000-0000-4000-8000-00000000000a', 'a2910000-0000-4000-8000-0000000000a1', current_date - 90, current_date - 90, 10000, 'paga', current_date - 90, 'credito'),
  ('c2910000-0000-4000-8000-000000000002', 'e2910000-0000-4000-8000-00000000000a', 'a2910000-0000-4000-8000-0000000000a1', current_date - 60, current_date - 60, 10000, 'paga', current_date - 60, 'cheque'),
  ('c2910000-0000-4000-8000-000000000003', 'e2910000-0000-4000-8000-00000000000a', 'a2910000-0000-4000-8000-0000000000a1', current_date - 30, current_date - 30, 0, 'cancelada', null, null);
SQL
q -f supabase/migrations/029_assinatura_cobranca_regra.sql >/dev/null
out=$(q -tA -F'|' -c "select id, coalesce(comissao_regra,'-'), coalesce(comissao_percentual::text,'-'), coalesce(taxa_pct::text,'-'), coalesce(taxa_fixa_centavos::text,'-'), coalesce(regra_origem,'-'), (regra_gravada_em is not null) from assinatura_cobrancas order by id")
esperado="c2910000-0000-4000-8000-000000000001|rateio|40.00|3.0000|10|migracao_029|t
c2910000-0000-4000-8000-000000000002|rateio|40.00|-|-|migracao_029|t
c2910000-0000-4000-8000-000000000003|-|-|-|-|-|f"
if [ "$out" != "$esperado" ]; then echo "FALHA backfill_029:"; echo "$out"; exit 1; fi
# Depois do backfill a regra gravada é imutável.
set +e; err=$(q -c "update assinatura_cobrancas set comissao_percentual = 50 where id = 'c2910000-0000-4000-8000-000000000001'" 2>&1); rc=$?; set -e
if [ "$rc" -eq 0 ] || ! grep -q "não muda" <<<"$err"; then echo "FALHA backfill_029: regra do backfill editável"; exit 1; fi
echo "OK backfill_029: pagas com o cadastro atual (migracao_029), forma sem cadastro sem taxa, cancelada sem regra, imutável"
