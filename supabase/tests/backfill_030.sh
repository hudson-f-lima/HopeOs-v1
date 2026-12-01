#!/usr/bin/env bash
# Backfill da 030 (D-104) sobre metas anteriores a ela: num banco DESCARTÁVEL (<TEST_DB>_030) aplica
# 001–029, grava metas como a 011 gravava, aplica a 030 e confere que cada meta ganhou um registro
# 'migracao_030' com o valor de hoje, e que a mudança seguinte já entra no histórico.
# Uso: PGHOST=... PGPORT=... PGUSER=postgres supabase/tests/backfill_030.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
B=${TEST_DB:-hopeos_migrations_test}_030
trap 'psql -qX -d postgres -c "drop database if exists $B" >/dev/null 2>&1 || true' EXIT
psql -v ON_ERROR_STOP=1 -qX -d postgres -c "drop database if exists $B" -c "create database $B" >/dev/null
q() { psql -v ON_ERROR_STOP=1 -qX -d "$B" "$@"; }
q -f supabase/tests/supabase_shim.sql >/dev/null
for f in supabase/migrations/[0-9][0-9][0-9]_*.sql; do
  n=$(basename "$f" | cut -c1-3)
  if [ "$((10#$n))" -lt 30 ]; then q -f "$f" >/dev/null; fi
done
q >/dev/null <<'SQL'
insert into empresas (id, nome) values ('e3010000-0000-4000-8000-00000000000a', 'A');
insert into profissionais (id, empresa_id, nome) values ('a3010000-0000-4000-8000-0000000000a1', 'e3010000-0000-4000-8000-00000000000a', 'Ana');
insert into metas (id, empresa_id, profissional_id, mes, tipo, valor_alvo, updated_at) values
  ('b3010000-0000-4000-8000-000000000001', 'e3010000-0000-4000-8000-00000000000a', 'a3010000-0000-4000-8000-0000000000a1', '2026-10', 'faturamento', 90000, '2026-10-02'),
  ('b3010000-0000-4000-8000-000000000002', 'e3010000-0000-4000-8000-00000000000a', 'a3010000-0000-4000-8000-0000000000a1', '2026-11', 'produtos', 3000, '2026-11-03');
SQL
q -f supabase/migrations/030_metas_historico.sql >/dev/null
out=$(q -tA -F'|' -c "select meta_id, acao, coalesce(valor_anterior::text,'-'), valor_novo, pelo_app, created_at::date from metas_historico order by meta_id")
esperado="b3010000-0000-4000-8000-000000000001|migracao_030|-|90000|f|2026-10-02
b3010000-0000-4000-8000-000000000002|migracao_030|-|3000|f|2026-11-03"
if [ "$out" != "$esperado" ]; then echo "FALHA backfill_030:"; echo "$out"; exit 1; fi
# Reaplicar a 030 não duplica a base; a mudança seguinte entra como alteração a partir do valor de base.
q -f supabase/migrations/030_metas_historico.sql >/dev/null
q -c "update metas set valor_alvo = 4000 where id = 'b3010000-0000-4000-8000-000000000002'" >/dev/null
out=$(q -tA -F'|' -c "select acao, coalesce(valor_anterior::text,'-'), valor_novo from metas_historico where meta_id = 'b3010000-0000-4000-8000-000000000002' order by created_at")
esperado="migracao_030|-|3000
alteracao|3000|4000"
if [ "$out" != "$esperado" ]; then echo "FALHA backfill_030 (depois):"; echo "$out"; exit 1; fi
test "$(q -tA -c "select metas_dia_corte from empresas")" = 10 || { echo "FALHA backfill_030: corte padrão"; exit 1; }
echo "OK backfill_030: metas anteriores com registro de base (migracao_030), sem duplicar ao reaplicar; corte padrão 10"
