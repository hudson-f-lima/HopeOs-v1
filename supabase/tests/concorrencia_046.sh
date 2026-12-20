#!/usr/bin/env bash
# Cada execução disputa em um clone descartável do banco preparado por run.sh.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
db="hopeos_concorrencia_046_$$"
tmp=$(mktemp -d)
createdb --template="${TEST_DB:-hopeos_migrations_test}" "$db"
trap 'dropdb --if-exists --force "$db"; rm -rf -- "$tmp"' EXIT
q() { psql -X -qAt -v ON_ERROR_STOP=1 -d "$db" "$@"; }
spec="$root/docs/planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md"
awk '/^<!-- fixture -->$/{fixture=1;next} fixture && /^\x60\x60\x60sql$/{next} fixture && /^\x60\x60\x60$/{exit} fixture' "$spec" | q
mode=${1:-normal}
case "$mode" in
  normal) ;;
  sem-pk|sem-cota)
    # Na cópia sem PK, ON CONFLICT (colunas) perderia o índice árbitro.
    # Use a mesma operação sem alvo para medir a duplicação, não um erro de sintaxe.
    if [[ $mode == sem-pk ]]; then
      q -c 'alter table checkout_agendamentos_046 drop constraint checkout_agendamentos_046_pkey'
      fn='public.checkout_vincular_046(public.comandos,boolean)'
      old='ON CONFLICT (empresa_id,agendamento_id) DO NOTHING'
      new='ON CONFLICT DO NOTHING'
    else
      fn='public.checkout_close_assinatura(uuid,jsonb,jsonb,jsonb,uuid,uuid)'
      old='or v_qtd >= v_regra.limite_por_ciclo'
      new='or false'
    fi
    q -v fn="$fn" -v old="$old" -v new="$new" <<'SQL'
select replace(pg_get_functiondef(:'fn'::regprocedure), :'old', :'new') where strpos(pg_get_functiondef(:'fn'::regprocedure), :'old') > 0
\gexec
SQL
    ;;
  *) exit 2 ;;
esac

race() {
  local scenario=$1 a=$2 b=$3 finish=$4 expected=$5
  local first="a046_$$" second="b046_$$" locked=0 rc=0
  # A aguarda um comando explícito pelo FIFO. B usa conexão independente.
  mkfifo "$tmp/input"
  PGAPPNAME="$first" q <"$tmp/input" >"$tmp/a" 2>&1 & local pa=$!
  exec 8>"$tmp/input"
  printf 'begin; select prova046.fechar(%s);\n\\! touch %s/ready\n' "$a" "$tmp" >&8
  for ((i=0;i<250;i++)); do [[ -f "$tmp/ready" ]] && break; sleep .02; done
  [[ -f "$tmp/ready" ]] || { cat "$tmp/a"; return 1; }
  PGAPPNAME="$second" q -v VERBOSITY=verbose -c "select prova046.fechar($b)" >"$tmp/b" 2>&1 & local pb=$!
  for ((i=0;i<120;i++)); do
    if [[ $(q -c "select count(*) from pg_stat_activity a,pg_stat_activity b where a.application_name='$first' and b.application_name='$second' and a.pid=any(pg_blocking_pids(b.pid))") == 1 ]]; then locked=1; break; fi
    kill -0 "$pb" 2>/dev/null || break
    sleep .02
  done
  printf '%s;\n' "$finish" >&8
  exec 8>&-
  wait "$pa"
  wait "$pb" || rc=$?
  rm "$tmp/input" "$tmp/ready"
  if [[ $expected && $rc == 0 ]]; then
    # Identifica especificamente o defeito observado. Erro de infraestrutura não serve de controle.
    local n
    if [[ $scenario == agenda ]]; then
      n=$(q -c 'select count(distinct comando_id) from checkout_agendamentos_046 where agendamento_id=prova046.id(17)')
    else
      n=$(q -c "select count(*) from assinatura_usos where assinatura_id=prova046.id(8) and ciclo_inicio='2026-12-01'")
    fi
    [[ $scenario == agenda && $n == 2 || $scenario == cota && $n == 3 ]] || return 1
    echo "VIOLACAO_046 $scenario"
    return 3
  fi
  [[ $locked == 1 ]]
  if [[ $expected ]]; then
    [[ $rc != 0 ]]
    grep -Fq "P0001: $expected" "$tmp/b"
  else
    [[ $rc == 0 ]]
  fi
  echo "OK disputa $scenario: bloqueador observado, $finish"
}

race agenda "200,15,false,'2026-12-20',null,array[17,15]" "201,16,false,'2026-12-20',null,array[16,17]" commit AGENDAMENTO_COMANDA_JA_FECHADA
[[ $(q -c "select count(*) from comandos where idempotency_key='fixture-046-201'") == 0 ]]
[[ $(q -c 'select count(*) from checkout_agendamentos_046 where agendamento_id in (prova046.id(15),prova046.id(17))') == 2 ]]
race desistência '202,18,true' '203,19,true' rollback ''
[[ $(q -c "select count(*) from assinatura_usos where assinatura_id=prova046.id(8) and ciclo_inicio='2026-12-01'") == 1 ]]
q -c 'update assinatura_plano_itens set limite_por_ciclo=2 where plano_id=prova046.id(7)'
race cota '204,18,true' '205,20,true' commit ASSINATURA_REGRA_ALTERADA
[[ $(q -c "select count(*) from assinatura_usos where assinatura_id=prova046.id(8) and ciclo_inicio='2026-12-01'") == 2 ]]
[[ $(q -c "select count(*) from comandos where idempotency_key='fixture-046-205'") == 0 ]]
