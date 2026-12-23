#!/usr/bin/env bash
# D-141: todos os bancos deste gate são descartáveis e contêm apenas fixtures.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
base="hopeos_carga046_base_$$"
db="hopeos_carga046_caso_$$"
cleanup() {
  dropdb --if-exists "$db"
  dropdb --if-exists "$base"
  rm -rf -- "$tmp"
}
trap cleanup EXIT

spec=docs/planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md
for bloco in fixture inventario vinculo-up; do
  awk -v marcador="<!-- $bloco -->" '
    $0 == marcador { getline; if ($0 != "```sql") exit 1; lendo=1; next }
    lendo && $0 == "```" { completo=1; exit }
    lendo { print }
    END { if (!completo) exit 1 }
  ' "$spec" > "$tmp/$bloco.sql"
done
q() { psql -X -qAt -v ON_ERROR_STOP=1 -d "$db" "$@"; }
createdb "$base"
for f in supabase/tests/supabase_shim.sql supabase/migrations/0[0-4][0-9]_*.sql; do
  [[ "${f##*/}" < 046_ ]] || [[ "$f" == supabase/tests/supabase_shim.sql ]] || continue
  psql -X -q -v ON_ERROR_STOP=1 -d "$base" -f "$f"
done
psql -X -q -v ON_ERROR_STOP=1 -d "$base" -f "$tmp/fixture.sql"
psql -X -q -v ON_ERROR_STOP=1 -d "$base" <<'SQL'
select prova046.fechar(150,14), prova046.fechar(151,null);
-- ID histórico produzido pelo backend para a agenda prova046.id(21).
select prova046.fechar(152,null,legado=>'e6d2d171-4637-8e48-8a00-b73e270190c1');
SQL

recusar() {
  local caso=$1 dado=$2 esperado=$3
  createdb --template="$base" "$db"
  q -c "select prova046.fechar(153,null,$dado)" >/dev/null
  if q --single-transaction -v VERBOSITY=verbose -f "$tmp/vinculo-up.sql" >"$tmp/resultado" 2>&1; then
    echo "FALHA: carga aceitou $caso"; exit 1
  fi
  grep -F "$esperado" "$tmp/resultado" >/dev/null
  [[ $(q -c "select to_regclass('public.checkout_agendamentos_046') is null and to_regprocedure('public.checkout_uuid_046(uuid,uuid)') is null and (select count(*) from comandos)=4") == t ]]
  dropdb "$db"
  echo "PASS carga recusada integralmente: $caso"
}
recusar orfao "dados_raw=>jsonb_build_object('agendamentoId',prova046.id(999))" 'P0001: AGENDAMENTO_ESCOPO_INVALIDO'
recusar uuid_invalido "dados_raw=>jsonb_build_object('agendamentoId','invalido')" '22P02:'
recusar origem_divergente "dados_raw=>jsonb_build_object('agendamentoId',prova046.id(12),'unidadeOrigemId',prova046.id(9))" 'P0001: AGENDAMENTO_ESCOPO_INVALIDO'
recusar duplicata "dados_raw=>jsonb_build_object('agendamentoId',prova046.id(14))" 'P0001: AGENDAMENTO_COMANDA_JA_FECHADA'
recusar v8_sem_correspondencia "legado=>'04600000-0000-8000-8000-000000000999'" 'P0001: AGENDAMENTO_LEGADO_AMBIGUO'

createdb --template="$base" "$db"
inventario=$(q -c 'begin read only' -f "$tmp/inventario.sql" -c rollback)
[[ "$inventario" == '3|2|0|0|0|0|0|0|0' ]]
IFS='|' read -r _ previstos _ <<< "$inventario"
q --single-transaction -f "$tmp/vinculo-up.sql"
[[ $(q -c 'select count(*) from checkout_agendamentos_046') == "$previstos" ]]
[[ $(q -c "select comando_id from checkout_agendamentos_046 where agendamento_id=prova046.id(21)") == e6d2d171-4637-8e48-8a00-b73e270190c1 ]]
echo "PASS inventário e carga histórica coincidem: $previstos vínculos"
