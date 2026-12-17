# Auditoria V2 × evolução da V1 — 2026-12-15

- **Pergunta do Platform Owner:** reescrever o HOPE OS do zero (V2) para evitar retrabalho, otimizar processos e desempenho, corrigir falhas de decisão e reduzir "migrações quebradas".
- **Base:** `main@d2f26cb`, somente leitura do repositório e do estado canônico (`docs/PROJECT_STATE.md`). Sem acesso remoto ao banco, sem benchmark de mercado nesta rodada.
- **Decisão do Owner (2026-12-15):** veredito aprovado — evoluir a V1, zero reescrita; P1 aprovada — congelar features novas até desligar o AppBarber e fechar a P1.6.
- **Fora do escopo deste documento:** alterar D-010, `supabase/`, `backend/src/`, `apps/` ou o corte D-137 (PR #207, prioridade máxima).

Legenda: **[F]** fato verificado no repositório; **[I]** inferência; **[H]** hipótese.

## 1. Veredito
Não reescrever. As dores relatadas são reais, mas a causa não está no código: está no processo de decisão (o que entra, o que é ativado, o que é removido). Uma V2 do zero preserva esse processo e descarta o que já funciona. Confiança: **alta**.

A premissa "excesso de migrações quebradas" **não se confirma** [F]: nenhuma das 44 migrations aparece como quebrada em `DECISIONS.md` ou `PROJECT_STATE.md`. O problema real é **acúmulo de modelos paralelos** (o novo entra antes de o antigo sair).

## 2. Fatos
| Item | Evidência | Classe |
|---|---|---|
| Migrations | 44 arquivos (001–045, sem 036), todas com rollback (007+), hash em `supabase/migrations.lock` e gate SQL no CI | REAL |
| Banco de produção | 84 tabelas, 1.233 linhas (backup de 13/12, `RUNBOOK_BACKUP.md`) | REAL |
| Decisões | D-001 a D-140; `DECISIONS.md` 427 KB; `PROJECT_STATE.md` 102 KB | REAL |
| Código e testes | `backend/src` 2,0 MB; `backend/tests` 3,3 MB; 222 arquivos de teste; CI com gates offline, SQL e 4 shards E2E + CSP | REAL |
| Modelo duplicado | `comando_gorjetas` e ledger com dual-write (D-137); divergência em 4 de 4 profissionais (−30.901 centavos) até o Hotfix H | CONTRADITÓRIO → em correção (#207) |
| Recurso construído e desligado | sinal B2C (040), lista de espera / split-time (042), rotas de pagamento da equipe (PR #205) | PARCIAL |
| Uso real | saída do AppBarber `BLOQUEADO`; P1.6 (ponta a ponta com dado real) ABERTO; infra Free (Render, Supabase) | BLOQUEADO |
| Versão do Postgres | CI em PG16, produção em PG17.11; 045 aplicada sem ciclo local em PG17 (gap aceito pelo Owner) | CONTRADITÓRIO → corrigido neste PR |
| Aplicação de SQL | merge na `main` aplica migrations em produção (D-010) | REAL |

## 3. Pontos fortes (preservar)
- Regras de negócio codificadas e testadas: preço cheio, Lei do Salão-Parceiro, `cotaParte.js`, ledger imutável (D-013), RLS e RBAC.
- Migrations imutáveis com hash, rollback e gate SQL.
- CI com controle negativo, E2E por shard e checagem de CSP.
- 140 decisões registradas: conhecimento de domínio que uma reescrita perderia ou reimplementaria com bugs novos.

## 4. Pontos cegos
1. **Escopo × uso invertido** [I, confiança alta]: 84 tabelas para 1.233 linhas, e o salão piloto ainda opera no AppBarber. O retrabalho nasce de construir antes de validar com uso.
2. **Custo de governança não medido** [I]: um registro de decisões de 427 KB não cabe no contexto de um agente; vira escrita sem leitura.
3. **Substituição de modelo termina em dual-write** [F]: os PRs de corte ficam para depois e a divergência aparece em produção (D-137).
4. **CI em PG16 com produção em PG17 e aplicação automática no merge** [H de risco, impacto alto]: vetor plausível da próxima "migration quebrada".

## 5. Causa raiz (5 porquês, resumido)
Retrabalho → modelos trocados com dual-write sem data de remoção → ondas aprovadas antes de o fluxo anterior estar em uso real → **não existe critério de "pronto = em uso por cliente real"**. A reescrita não toca nenhum desses elos.

## 6. Riscos de reescrever do zero
| Risco | Probabilidade | Impacto |
|---|---|---|
| Efeito segundo sistema: 6–12 meses sem entrega com o AppBarber em uso | Alta | Alto |
| Reimplementar regras fiscais e trabalhistas já cobertas por teste | Alta | Alto (dinheiro e lei) |
| Migrar dados de produção para schema novo | Média | Médio (volume pequeno; semântica do ledger não) |

## 7. Prioridade (aprovada)
**P1 — congelar features novas até desligar o AppBarber.** Critério de pronto: P1.6 executada em produção com dado real (cliente → agenda → comanda → caixa → ganhos → estorno → CSV). Caminho crítico atual: corte D-137 (PR #207).

## 8. Plano de consolidação (proposta; cada item exige autorização própria)
Ordem pela dependência mínima:

| # | Ação | Estado | Reversível | Exige |
|---|---|---|---|---|
| 1 | Encerrar dual-writes: concluir D-137 (PRs 5 e 6), parar a gravação em `comando_gorjetas` | Em andamento (#207) | Parcial | Fluxo já autorizado |
| 2a | CI SQL em PG17 | **Neste PR** | Sim (1 linha) | — |
| 2b | Renomear o job "(Postgres 16)" e atualizar a proteção da `main` | Proposto | Sim | Owner (check obrigatório) |
| 2c | Substituir a aplicação no merge (D-010) por promoção explícita: workflow manual com preflight e restore-check | Proposto | Sim | Decisão do Owner |
| 2d | `baseline` com squash de 001–045 **apenas** para ambientes novos; produção intocada | Proposto | Sim | Decisão do Owner |
| 3a | Arquivar decisões encerradas em `docs/historico/`; ativo com uma linha por decisão vigente | Proposto | Sim | Owner |
| 3b | Teto de ~15 KB para `PROJECT_STATE.md` | Proposto | Sim | Owner |
| 3c | Regra: recurso desligado por mais de 60 dias é ativado ou removido | Proposto | Sim | Owner |
| 4 | Remover espelhos legados da raiz (`js/`, `css/`, `*.html`, `compat:sync`) após tirar a PWA do GitHub Pages | Proposto | Sim | Risco aceito §5 do estado |
| 5 | Sair da infra Free antes do primeiro pagante (Cloud Run SP já em homologação, D-139) | Proposto | Sim | Custo — Owner |

## 9. Benchmark
Não executado: não altera a decisão V1 × V2. O que falta é uso real, não mais comparação.

## 10. Critérios de validação
- AppBarber desligado no salão piloto.
- P1.6 registrada com dado real em produção.
- Zero dual-write ativo.
- Gate SQL do CI verde em PG17.
- Em 30 dias: menos de 1 PR de correção por PR de feature (medir no `git log`).

Se o retrabalho continuar alto após esses critérios, a V2 volta a ser hipótese — com dados que hoje não existem.

## 11. Confiança
- Diagnóstico: **alta** (repositório e estado canônico).
- Taxa de retrabalho: **média** — não medida; o histórico Git local desta auditoria está truncado.
