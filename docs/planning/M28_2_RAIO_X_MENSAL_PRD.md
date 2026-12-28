# [PRD] M28.2 — Raio-x Mensal: substituição progressiva do Painel (DRAFT)

- **Status:** `BLOQUEADO` pela P1 (congelamento aprovado pelo Platform Owner em 2026-12-15). Iniciar somente após: (1) quadro de corte conferido pelo Owner, (2) `opening_balance` lançado, (3) PR #207 (D-137) mergeado e (4) P1.6 registrada com dados reais.
- **Condições em 2026-12-26:** (2) e (3) cumpridas em 17/12; (1) o corte registrou `diferenca = 0`, mas não há registro da conferência do quadro pelo Owner; (4) aberta. Segue `BLOQUEADO`. O PR #245 já entregou uma primeira fatia de Raio-X na lente Financeiro: recortar o escopo antes de iniciar.
- **Base:** `origin/main@ed92cb4`. Zero migration. Execução em 3 PRs `--draft`.
- **Origem:** PRD do Platform Owner (2026-12-16), corrigido pela auditoria de planejamento da mesma data (erros E1–E16, resumo no fim). Documento de planejamento: não autoriza código, migration nem ativação.
- **Verificações do Passo 0 já resolvidas nesta revisão** (`origin/main@ed92cb4`):
  - Tabelas canônicas: `comandos`, `comando_itens`, `comando_pagamentos` (001) — não `comandas`/`orders`/`order_items`/`order_payments`.
  - Assinatura fora do faturamento bruto: D-044 (comissão de assinatura) e D-089 (frase da Folha Dinheiro: "não soma com a receita do Cockpit").
  - `transaction_margin_snapshots`: nenhuma migration cria a tabela (`DESCONHECIDO`); não usar como fonte.

## Escopo de dados
- Exclusivamente `empresa_id` (D-071). Rede/seletor de unidade `BLOQUEADO` para V1.5 (D-073).
- Fontes de leitura: `comandos`, `comando_itens` (comissão, taxa e modelo gravados por item), `comando_pagamentos`, `comanda_estornos*`, `order_tips` (gorjeta isenta), `agendamentos` (incl. `cancelado`, `no_show` e `reagendado` da 005), disponibilidade da empresa, `metricasPeriodo.js` (M13), `decisionCardM24.js` (M24), `AssinaturaComissaoEngine`, `insights/cotaParte.js` e `professional_wallet_ledger` (pós-#207).
- `supabase/**` (001–045, rollback, `migrations.lock`) intocado. Vencimentos (049, antes 046) e Pacotes (048, antes 047) fora do escopo, sem espaço reservado na tela.

## Regras e fórmulas
- **Fonte única e cache:** 100% no backend, centavos inteiros; zero recálculo no frontend; manter `painelCache.js` (30 s, mutável), sem cache novo de mês fechado.
- **Comissão gravada (E2):** soma da comissão já gravada por item no fechamento (`bruto_salao`, `dividido`, `bruto_staff`, `CommissionEngine.js`); proibido recalcular; preserva preço cheio e `insights/cotaParte.js`.
- **MDR do colaborador (E3, confirmada pelo Owner):** leitura da taxa já rateada por item — `mdr_gerado_cents` = soma das taxas dos itens; `mdr_descontado_pro_cents` = `bruto_staff` 100%, `dividido` taxa × %, `bruto_salao` 0; `mdr_absorvido_salao_cents` = gerado − descontado.
- **Receita:** serviços, produtos e gorjetas (`order_tips`, à parte); assinatura nunca no faturamento bruto (D-044/D-089); sem bloco de pacotes.
- **Agenda:** ocupação sobre a escala ativa excluindo dias fechados (M24); cancelados, `no_show` e `reagendado` pelo status da 005; ocupação sem bloqueios só se `metricasPeriodo.js` já fornecer, senão `null`.
- **Operação e saldo:** ticket por comanda; ticket por cliente único (faturamento ÷ clientes distintos, aviso em período parcial); volume (comandas × atendimentos); saldo a pagar do `professional_wallet_ledger` somente pós-#207 (`null` antes).
- **Assinaturas:** valor real por atendimento (ciclos fechados), extra do assinante (serviço × produto), risco de churn (0 usos no ciclo vigente; uso intenso ≥ 4).
- **Ações, LGPD e Shapley (E16, confirmada):** Faixa M24 (top 3 por impacto em centavos) e lembrete `wa.me` (D-011) com `auto_executavel: false`; Modo Compartilhar (`.hope-switch`) oculta cancelamentos/vales e mascara nomes de assinantes; Ponte Shapley fora do escopo (`null`).

## Fluxo UX
- **Topo fixo:** últimos 3 meses + `HopeDateCalendar` + Modo Compartilhar; sem seletor de unidade.
- **Canvas:** Faixa M24 (silenciosa sem exceção) + 7 blocos — Receita, Ocupação/Agenda, Operação/Tickets, Ranking ordenável, Valor Real Assinatura, Extra do Assinante, Risco de Churn — + saldo semanal se #207 mergeado.
- **Painel do colaborador (Eixo Z):** bottom sheet 390×844 / slide-over desktop: composição de receita, comissão gravada, gorjetas, MDR por modelo, agendamentos e ocupação (sem Shapley).
- **Transição:** PR (b) desligado por padrão em Preferências do Painel; PR (c) ativa por padrão, redireciona Desempenho do Salão e remove o legado só após homologação do Owner em aparelho real.

---

# [PROMPT_DEV] M28.2

## Objetivo
Implementar o M28.2 em 3 PRs `--draft`, zero migration, sobre `origin/main` pós-#207/P1.6: (a) motor puro + rota RBAC + gate offline; (b) UI + Eixo Z desligada por padrão + E2E 390×844; (c) ativação padrão e remoção segura do legado após homologação do Owner.

## Restrições e governança
- **Pré-condição bloqueante (P1):** antes de qualquer branch ou edição, confirmar com o Owner os 4 itens do Status. Faltando qualquer um: parar com `status: BLOQUEADO`.
- **Git (AGENTS.md):** nada direto na `main`; 1 branch por PR a partir de `origin/main` atualizada; PR `--draft`.
- **Leitura:** `rg -n` → `sed -n` (≤ 80 linhas). Skill única `intelligent-compact-ui-ux`, só nos PRs (b) e (c).
- **Intocáveis:** `supabase/**`, `backend/src/engines/insights/cotaParte.js`, `CommissionEngine.js`, `FinanceEngine.js`, `CaixaEngine.js`, `EstornoEngine.js`, `SlotEngine.js`, `apps/business/css/app.css`, `.github/workflows/ci.yml`, `backend/package.json`, `scripts/build-apps.mjs`.
- **Tenant e RBAC:** escopo só por `req.auth.empresa_id` (D-071); `body`/`query` sem autoridade; sem seletor de unidade (D-073); `authorize('painel:financeiro')` (`permissoes.js:83`).
- **Travas confirmadas:** E3 (MDR pelo modelo gravado; proibido recalcular comissão ou taxa); E16 (Shapley `null`); campo sem fonte = `null`; toda ação com `auto_executavel: false`; `painelCache.js` mantido.

## PR (a) · `feat/m28-2-raio-x-motor` — motor, rota e gate (sem UI)
0. **Passo 0** (restante): inspecionar `metricasPeriodo.js`, `decisionCardM24.js`, `AssinaturaComissaoEngine`, `routes/desempenho.js`, `routes/cockpit.js` e as colunas de comissão/taxa/modelo de `comando_itens`; confirmar se há ocupação sem bloqueios (senão `null`).
1. **Motor** `backend/src/engines/insights/raioXMensal.js`: puro, centavos inteiros, compondo M13, M24, `AssinaturaComissaoEngine` e ledger (pós-#207); soma a comissão gravada e calcula o MDR pelo modelo do item (E3); gorjeta fora da base; assinatura fora do bruto; `reagendado` pelo status 005. Contrato:

```yaml
raio_x_mensal:
  mes: "YYYY-MM"
  periodo: { inicio: "YYYY-MM-DD", fim: "YYYY-MM-DD", label: "string", parcial: true }
  escopo: "empresa"
  m24_cockpit: { estado: "SILENCIOSO | ATENCAO | CRITICO | DADOS_INSUFICIENTES", excecoes_top3: [] }
  receita: { total_cents: 0, servicos_cents: 0, produtos_cents: 0, gorjetas_exempt_cents: 0 }
  agenda: { ocupacao_com_bloqueios_pct: 0, ocupacao_sem_bloqueios_pct: null, cancelamentos: 0, no_show: 0, reagendados: 0 }
  operacao: { ticket_comanda_cents: 0, ticket_cliente_unico_cents: 0, clientes_unicos: 0, comandas: 0, atendimentos: 0, saldo_pagar_semanal: [] }
  equipe: [] # resumo + eixo_z (receita_composicao, comissao_gravada_cents, gorjetas_exempt_cents, saldo_a_pagar_cents, mdr_colaborador, agendamentos, ocupacao, assinatura_desempenho, shapley_delta: null)
  assinaturas: { valor_real_cents: 0, tendencia_3m: [], extra_assinante: {}, uso_e_risco: {} }
```

2. **Rota** `GET /api/desempenho/raio-x-mensal?mes=YYYY-MM` em `routes/desempenho.js`, com `authorize('painel:financeiro')` e `cachePainel.leitura`; rotas antigas intocadas.
3. **Gate** `backend/tests/m28-2-raio-x-mensal-gate.test.js`, registrado em `scripts/run-offline-gate.mjs` (0 órfãos em `check-test-inventory.mjs`), provando: paridade exata com `metricasPeriodo.js`; gorjeta fora da base e assinatura fora do bruto; comissão = soma gravada (controle negativo: alterar o modelo de 1 item altera o esperado); MDR nos 3 modelos; `reagendado` pela 005 e `shapley_delta === null`; 403 sem `painel:financeiro`; `empresa_id` de outro tenant ignorado; `auto_executavel === false` em toda ação.

## PR (b) · `feat/m28-2-raio-x-ui` — tela desligada por padrão + E2E
- Carregar `intelligent-compact-ui-ux`. Criar `apps/business/js/ui/raioXMensal.js` e `apps/business/css/raio-x-mensal.css`, ativados em Preferências do Painel (desligado por padrão).
- Layout conforme o Fluxo UX acima (link `wa.me` D-011 com `auto_executavel: false`).
- CSP e assets: zero `<script>`/`onclick` inline, zero lib de gráfico, contraste ≥ 4,5:1, alvos ≥ 44 px, `tabular-nums`; registrar em `scripts/public-assets.json`, `SHELL_ASSETS` e `apps/business/index.html`; incrementar `CACHE_NAME`; `npm run compat:sync` e `npm run compat:check`.
- E2E `backend/tests/e2e/raio-x-mensal.e2e.js` em CASOS, com relógio injetado (não repetir a dependência de data real de `cockpit.e2e.js:32`): desktop e 390×844 sem overflow horizontal, Eixo Z, Modo Compartilhar (máscara LGPD) e CSP limpa.

## PR (c) · `chore/m28-2-aposenta-painel-legado` — após homologação do Owner em aparelho real
- Ligar o M28.2 por padrão em `#tab-dashboard` e redirecionar Desempenho do Salão.
- Migrar seletores dos E2E legados (nunca apagar seletor usado por E2E); remover `cockpit.js`, `painelDinheiro.js`, `desempenhoSalao.js`, `decisaoRendimento.js` e `painel*.js` só com `rg -n` = 0 referências.

## Validação e saída
```bash
node --test --test-reporter=dot backend/tests/m28-2-raio-x-mensal-gate.test.js backend/tests/m13-metricas-paridade-gate.test.js backend/tests/m24-decision-card-gate.test.js \
  && npm run test:ai -- test:auth && npm run test:ai -- test:cockpit && npm test && npm run build && git diff --check
node backend/tests/e2e/run-all.js --mode=surgical   # PRs (b) e (c)
```
Saída: `PASS` + URL do PR, ou YAML de erro (≤ 8 linhas: status, file, line, error, command, exit_code, log).

---

## Anexo — auditoria do planejamento original (2026-12-16)
| # | Erro no PRD original | Correção |
|---|---|---|
| E1 | Feature nova durante o congelamento P1 | Status `BLOQUEADO` até P1.6 |
| E2 | Comissão recalculada como (Fat − Taxas) × % | Soma da comissão gravada por item |
| E3 | MDR rateado por `unit_price / items_subtotal` | MDR pelo modelo de comissão do item |
| E4 | Tabelas `order_items`/`order_payments` | `comandos`/`comando_itens`/`comando_pagamentos` |
| E5 | `transaction_margin_snapshots` como fonte | Tabela inexistente nas migrations; não usar |
| E6 | Reagendamento "sem coluna nativa" | Status `reagendado` desde a 005 |
| E7 | Seletor Unidade \| Consolidado | Removido (D-071, D-073) |
| E8 | Saldo pelo ledger antes do corte | Só pós-#207; `null` antes |
| E9 | Caminho `engines/cotaParte.js` | `engines/insights/cotaParte.js` |
| E10 | UI `decisionCardM24.js`/`dinheiroMes.js`/`desempenhoIndividual.js` | Inexistentes; UI real listada no PR (c) |
| E11 | Modal W4B | Link `wa.me` (D-011) |
| E12 | Slots 048/049 na tela | Fora do escopo |
| E13 | PR único backend+UI+remoção | 3 PRs sequenciais |
| E14 | ID M28 já usado (lentes, D-135) | M28.2 |
| E15 | "Proibido cache imutável" | Manter `painelCache.js` (30 s) |
| E16 | Ponte Shapley sem motor | Fora do escopo (`null`) |
