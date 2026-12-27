---
name: fechar-pendencias
description: Triar e ordenar as tarefas em aberto do HOPE OS / KortexOS e levar cada uma a um PR rascunho que se mescla sem conflito — classificar (livre, precisa de autorização, precisa de migration, bloqueado), escolher a de maior impacto, um PR por decisão a partir da main, numeração D-xxx, pontos de conflito entre PRs paralelos e o que nunca fazer sem ordem. Use quando o usuário disser "iniciar pendências", "tarefas em aberto", "o que falta", "seguir a decisão mais inteligente" ou ao terminar uma entrega e escolher a próxima.
---

# Fechar pendências — HOPE OS / KortexOS

Aplique AGENTS.md para boot, Git, orçamento, QA e saída. Preserve abaixo as regras específicas desta skill.

A triagem seleciona uma tarefa de implementação posterior conforme AGENTS.md.

## 1. Levantar o que está aberto (fatos, não memória)
- `docs/PROJECT_STATE.md`: a seção Estado atual. As linhas "pendente" do histórico podem já estar resolvidas; confira antes de listar.
- `docs/DECISIONS.md`: as linhas "Pendente:" das últimas D-xxx.
- PRs abertos: conector GitHub disponível ou `gh pr list --state open`. Um PR verde à espera do dono **não** é tarefa sua. Só o cite.
- `docs/planning/INTEGRACOES_FUTURAS.md`: o que já está encaminhado.

## 2. Classificar cada item
| Classe | Critério | O que fazer |
|---|---|---|
| LIVRE | Só código, testes ou docs. Sem coluna nova, sem fornecedor, sem produção | Pode começar |
| AUTORIZAÇÃO | Lê ou muda produção (SQL, deploy, Render, dados reais) | Pergunta objetiva ao Platform Owner. Não executar |
| MIGRATION | Coluna, tabela, RPC ou trigger novos (migration nova) | `integracao-futura` + pergunta. Não criar o arquivo |
| BLOQUEADO | Decisão do dono adia (ex.: D-073 até V1.5) ou há P0 aberto | Só registrar |
| DESCONHECIDO | Falta evidência para classificar | Investigar antes de prometer |

## 3. Escolher a próxima, nesta ordem
1. Erro de dado ou número errado na tela. Métrica que mente vem antes de visual.
2. P0/P1 de segurança ou de integridade (financeiro, agenda, ledger).
3. Lacuna que destrava outras (ex.: card etapa 2 antes do arraste da etapa 3).
4. Teste que falta numa entrega já feita (E2E não coberto).
5. Polimento visual.

Uma prioridade por vez. Se duas são LIVRES e independentes, podem ir em PRs separados. Não junte as duas no mesmo PR.

## 5. Pontos de conflito entre PRs paralelos (já pagos)
| Arquivo | Como evitar |
|---|---|
| `apps/business/service-worker.js` `CACHE_NAME` | Não alterar: a publicação gera a versão pelo conteúdo. No conflito, fica a linha da main; regenerar a projeção com `npm run compat:sync` |
| `docs/DECISIONS.md` | Acrescentar a decisão no fim. No conflito, mantenha as duas |
| `CHANGELOG.md` | Linha própria por PR. No conflito, mantenha as duas |
| `docs/PROJECT_STATE.md` | Corrigir a seção Estado atual no lugar. No conflito, fica a conferência mais recente |
| `backend/tests/e2e/run-all.js` `CASOS` | Um caso por linha. No conflito, mantenha os dois roteiros (lição dos PRs #60/#61) |
| `backend/package.json` `test:offline` | Idem. Confira que os dois gates continuam na lista |

Resolva com merge da main no ramo, nunca com rebase ou force-push em ramo de outra pessoa. Depois de resolver, rode os três gates.

## QA
Selecione o gate do domínio conforme AGENTS.md e TESTING.md; preserve os gates de integração requeridos para o escopo.

## Integração
Não feche PR alheio sem autorização. Para cada PR, registre o CI e os bloqueios no contrato de AGENTS.md.
