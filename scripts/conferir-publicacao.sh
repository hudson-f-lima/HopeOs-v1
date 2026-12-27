#!/usr/bin/env bash
# Uso: conferir-publicacao.sh <sha>. Requer gh autenticado e GITHUB_REPOSITORY.
# 0 = é a ponta da main e tem CI verde; 3 = revisão superada; 1 = sem CI verde ou consulta sem resposta válida.
set -euo pipefail

revisao=$1
ponta=$(gh api "repos/${GITHUB_REPOSITORY}/commits/main" --jq .sha)
if ! [[ "$ponta" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Não foi possível ler a ponta da main; nada foi publicado."
  exit 1
fi
if [ "$revisao" != "$ponta" ]; then
  echo "::warning::A revisão ${revisao} foi superada por ${ponta}; não vai ao ar."
  exit 3
fi
verdes=$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?head_sha=${revisao}&branch=main&event=push&status=success" --jq .total_count)
if ! [[ "$verdes" =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::A revisão ${revisao} não tem CI verde na main; nada foi publicado."
  exit 1
fi
