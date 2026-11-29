# KortexOS 6.0 — P0: inventário, baseline, reconciliação e contratos

**Data:** 2026-11-29 · **Base:** `main` em `d3c2847` (PRs #89–#101) · **Especificação:** Master Blueprint 6.0 (E01–E12), aprovado pelo Platform Owner como vinculante.
**Natureza:** auditoria. Nenhum cálculo, rota ou tela foi mudado. Sem migration e sem SQL de produção.
**Anexos (evidência linha a linha):** [`financeiro.md`](financeiro.md) · [`capacidade.md`](capacidade.md) · [`acesso-ux-insights.md`](acesso-ux-insights.md).

## BLUF
- **Veredito da P0: PARCIAL → decisões bloqueantes tomadas em 29/11 (ver §3).** O gate de saída (E09: "bases financeiras explicadas, fixtures e permissões verificadas") está atendido quanto a **explicar e fixar**.
- Esta auditoria encontrou divergências que **bloqueiam a P1 (Dinheiro com meta acumulada) e a P2 (Saúde financeira) até decisão do dono**:
  - três definições de meta do salão;
  - duas "partes do salão";
  - assinatura reescrita por mudança de cadastro.
- Isolamento entre empresas e permissões: **sólidos**. Há duas exceções que pedem decisão.
- **119 testes de caracterização** fixam o comportamento atual; 12 deles estão marcados `[INCONSISTENTE]`.
- Production, fiscal/contábil (Salão-Parceiro) e cobertura histórica de escala: **não verificáveis** daqui.

## 1. Baseline reproduzido (E10)
| Suíte | Comando | Resultado |
|---|---|---|
| Offline (gates) | `cd backend && API_ACCESS_TOKEN=ci-dummy-token SUPABASE_URL=https://example.invalid SUPABASE_SECRET_KEY=ci-dummy-key npm run -s test:offline` | 641/641 em 43 suítes; `node:test` 146 pass, 0 fail (147 com 1 ignorado) |
| Migrations | `bash supabase/tests/check_migrations.sh` | OK (001–028 conferem com o lock) |
| SQL | `sudo -u postgres env PGHOST=/var/run/postgresql bash supabase/tests/run.sh` (Postgres 16 local) | OK, até `gate_028` |
| E2E da PWA | `node backend/tests/e2e/run-all.js` (Playwright + CSP do `render.yaml`) | 68/68 |
| Ambiente | Node 22.23.4, contêiner Linux, banco em memória para E2E | — |
| **P0 (novo)** | `npm run -s test:p0` | 119/119, inclusive os 12 `[INCONSISTENTE]` |

Referências do CHANGELOG não contam como baseline: só valem os números acima, reproduzidos agora.

## 2. Inventário por exigência do Blueprint
| Exigência | Situação | Evidência | Fase |
|---|---|---|---|
| E02 bases financeiras distintas e explicadas | **Inconsistente**: duas "partes do salão" (Painel 4.241 × cota-parte 4.256), diferença na taxa da gorjeta estornada | financeiro F09 | bloqueia P2 |
| E02 assinatura: contratado × reconhecido × recebido | **Inconsistente**: MRR 20.000; composição 129.700 (pagamento); parte do salão 0; caixa 0; `pctDaReceita` 181,8% | financeiro F18 | bloqueia P1/P2 |
| E06 snapshot de regra histórica | **Parcial**: comanda grava; assinatura recalcula com cadastro atual (40→50% reescreve ciclo fechado) | financeiro F19, F21 | exige migration 029+ |
| E05 evitar dedução dupla | **Risco confirmado**: parte do salão já líquida de comissão, taxa e custo; "taxas" com duas bases (615 × 578) | financeiro F05–F07 | regra de contrato P2 |
| E06 sintético = analítico | **Parcial**: comissão bate; contador sem gorjeta/assinatura; `referencia_mes` de pagamento ignorado; nome funde homônimos | financeiro X01–X05, H07 | P3 |
| E04 meta acumulada / série diária | **Ausente**: nenhuma rota devolve série; meta é dinâmica (D-094) e instável se projetada | capacidade G07–G11 | P1 |
| E04 meta única do salão | **Inconsistente**: três metas (30% × 56,3% × soma do ritmo); "faturamento" = só serviço em metas, serviço+produto no ritmo/Cockpit | capacidade G01, G02, H01 | **bloqueia P1** |
| E04 meta ponderada por escala | **Ausente**: ritmo conta dias, não minutos | capacidade G07 | P1 |
| E07 três ocupações distintas | **Existente validado** no motor; **inconsistente** no nome: `ocupacaoPct` muda de sentido por objeto; alertas usam o inflado por reservas | capacidade C07, C10b | P4 |
| E07 capacidade zero = indisponível | **Existente validado** (`null`, nunca 0/∞) | capacidade C03* | — |
| E07 escala histórica | **Parcial**: escala atual aplicada ao passado; capacidade retroativa para quem entrou depois; trilha `disponibilidade_eventos` permite reconstruir sem migration | capacidade C05, C08c/d | P4 |
| §22 Capacity Yield | **Ausente** (sem contribuição nem denominador de mesmo escopo) | capacidade C03c | P4 |
| §15 demanda reprimida | **Parcial**: só lista de espera; link público recusado não grava | capacidade C09 | P4 |
| E03 permissões / isolamento | **Existente validado**: 29 rotas × papéis; `empresa_id` da query ignorado; header alheio 403 | acesso M00–M13 | — |
| E10 recepção sem financeiro | **Validado nas rotas do Painel**; **exceção**: `/caixa/fechamento` e `/caixa/periodo` mostram dinheiro (`caixa:conferir` é da operação) | acesso M07, M10 | **decisão do dono** |
| Token legado | **Inconsistente**: recebe financeiro e WhatsApp em quase toda a matriz (informado desligado em produção, não verificado por requisição) | acesso M12 | decisão / verificação |
| §29/30 PII em log | **Risco MÉDIO**: erro 500 autenticado grava a exceção inteira (`app.js:115`, `routes/index.js:1334`) | acesso M13, U17 | correção pequena |
| E08 contrato de insight | **Parcial**: Cockpit 4/11 campos; oportunidades 1–2; deduplicação só no cliente; nenhuma ação automática (bom) | acesso U10–U15 | P5 |
| E03 preferências (fixar/resetar) | **Ausente** | acesso U08 | P6 |
| §29 última sincronização | **Parcial**: selo sem rótulo, só ocupação/retenção | acesso U09 | P1/P5 |
| Fontes: pacotes, taxa cobrada, despesas, tributos, contas a pagar/receber, bônus, garantia | **Ausentes** no schema 001–028 | financeiro X10, X11 | **migration 029+** |
| Arredondamento | **Existente validado** | financeiro X07 | — |

## 3. Decisões do Platform Owner (bloqueantes, por ordem)
1. **Meta do salão — DECIDIDO (Platform Owner, 29/11): opção A.**
   - Uma só definição: a soma das metas de faturamento + produtos de cada profissional.
   - "Faturamento" significa serviço + produto em todas as telas (metas, ranking, ritmo, Cockpit).
   - Sem migration. Muda `computeMetas`/ranking, com o teste G01 trocado no mesmo PR.
2. **Assinatura — DECIDIDO: opção B agora.**
   - Valores de assinatura de ciclos passados aparecem como "recalculado com o cadastro atual" e não entram em série histórica.
   - O snapshot da regra no pagamento (opção A) fica para quando a migration 029 for autorizada.
3. **Parte do salão única — DECIDIDO: base pelos itens estornados.**
   - É a base que bate linha a linha com o contador.
   - O Painel passa a usá-la. O teste F09 muda no mesmo PR.

4. **Caixa para a recepção — DECIDIDO (Platform Owner, 29/11):** a recepção **vê os valores do caixa**. É exceção aprovada à regra "recepção sem financeiro" (E10), porque conferir o caixa é operação. O teste M10 fixa esse comportamento.
5. **Token legado — CONFIRMADO desabilitado em produção pelo Platform Owner (29/11).** Não verificado por requisição: este ambiente não tem o token. O teste M12 continua mostrando o alcance do token, caso alguém o religue.
6. **Fiscal/contábil — APROVADO pelo Platform Owner (29/11)** o tratamento proposto: onde o número depender de regra fiscal/contábil (Salão-Parceiro, tributos), a P2 mostra "indisponível" com o motivo. Isto **não** registra validação dos números por contador.

## 4. Reavaliação do roadmap (E09: "reavaliar prioridade após P0")
| Ordem | Entrega | Sem migration? | Depende de |
|---|---|---|---|
| 1 | **P0.1 — correções pequenas e seguras**: PII nos logs de erro 500; `ocupacaoPct` renomeado/explicado nos contratos (sem mudar valor); RT-13 cobrindo `titulo/porque/botao/quem`; limite de 92 dias também nas rotas `/insights/*` | Sim | — |
| 2 | **P1 — Dinheiro**: série diária do faturamento de comandas (base única), realizado acumulado × meta acumulada, categorias que somam (avulso, produtos, estornos) e as que ficam ao lado (assinatura recebida, MRR como fotografia, pacotes/taxas "indisponível" com motivo) | Sim | decisões 1 e 2 |
| 3 | **P2 — Saúde financeira** partindo da parte do salão sem nova dedução; taxas separadas por quem paga; despesas/tributos "indisponível" | Sim, para o que existe | decisão 3; despesas exigem migration |
| 4 | P3 extratos unificados (gorjeta e assinatura no analítico; `referencia_mes`; id em vez de nome) | Sim | — |
| 5 | P4 capacidade (escala histórica pela trilha, Yield experimental) | Sim | P2 (contribuição) |
| 6 | P5 contrato de insight no servidor | Sim | — |
| 7 | P6 preferências por intenção | Sim (localStorage) ou migration (servidor) | decisão |

## 5. Riscos
- **CRÍTICO não verificado:** produção. O deploy dos PRs #89–#101 e o comportamento com dados reais não foram conferidos.
- Testes de caracterização fixam também comportamentos errados (`[INCONSISTENTE]`). Ao corrigir, o teste muda de propósito e precisa estar no mesmo PR que a correção.
- O banco em memória não grava 4 colunas do cabeçalho que a RPC 002 grava. Testes que passam pelo fechamento em memória podem ver uma diferença que não existe em produção (financeiro §7).

## 6. Revisão independente (E11/§33)
Ver seção "Red Team" no PR desta P0: revisão separada, feita por outro agente, sobre este documento e os testes, com até três ciclos.
