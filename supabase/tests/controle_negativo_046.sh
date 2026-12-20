#!/usr/bin/env bash
set -euo pipefail
runner="$(dirname "$0")/concorrencia_046.sh"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
for mode in sem-pk sem-cota; do
  rc=0
  bash "$runner" "$mode" >"$tmp" 2>&1 || rc=$?
  scenario=agenda
  [[ $mode != sem-cota ]] || scenario=cota
  if [[ $rc != 3 ]] || ! grep -Fxq "VIOLACAO_046 $scenario" "$tmp"; then
    cat "$tmp"
    echo "FALHOU controle negativo $mode" >&2
    exit 1
  fi
  echo "OK $mode: disputa aceitou dois vencedores"
done
