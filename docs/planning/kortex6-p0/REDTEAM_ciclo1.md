# Red Team independente: P0 do Blueprint 6.0 (KortexOS / HOPE OS)

**Data:** 2026-11-29 · **Branch auditada:** `origin/ccr-9854814d-ialzxj-p0-inventario` (`a27e76d`, base `main` `d3c2847`) · **Revisor:** agente separado. Não participei da auditoria e não corrigi nada no repositório.
**Escopo lido:** Blueprint E01–E12 e §33–35; `P0_INVENTARIO.md`; anexos (parte); `p0-financeiro-fixture.js`; `p0-financeiro-reconciliacao.test.js` (inteiro); trechos dos outros 6 testes; motores, rotas e migrations citados abaixo.
**Limitação declarada (§33):** não rodei E2E, SQL (`supabase/tests/run.sh`) nem `check_migrations.sh`. Os números deles na P0 ficam **DESCONHECIDO** para este Red Team.

## BLUF
- **O núcleo numérico se sustenta.** Os testes usam os motores de produção (`previewCheckout`, `calcularEstorno`, `financeiroDoIntervalo`, `computeCotaParte`, `computeCockpit`, `unidadesDeComissao`) e o `app` HTTP real sobre o banco em memória. Não há cópia nem mock do cálculo.
- **Conferi 8 números do BLUF e do §2 e todos batem:** 4.241 × 4.256, 615 × 578, MRR 20.000, 129.700, `pctDaReceita` 181,8%, 30% × 56,3%, pool 3.880 → 4.850 e 119 testes.
- A diferença de 15 entre as duas "partes do salão" é real em produção. A RPC 009 grava no cabeçalho `v_receita + (gorjeta_bruta − gorjeta_liquida)` (`009_estorno_comanda.sql`, bloco 4, `v_receita + (v_gorjeta_bruta - v_gorjeta_liquida)`). No item, grava só `valor − comissão`.
- **8 mutações no código de produção: 8 derrubadas pelos testes `p0`.** São 2 no financeiro, 2 na capacidade, 2 em permissão e 2 em tenant. Os controles negativos funcionam.
- **Mas o documento tem erros e lacunas:**
  - a contagem `[INCONSISTENTE]` está errada: são 33, não 12;
  - o baseline offline não se reproduz como escrito;
  - não há baseline de performance, que o E10 exige;
  - uma classificação está errada: "série diária ausente";
  - um risco de pagamento foi subestimado: a assinatura reescreve a comissão já **liberada**;
  - a Opção A da meta reescreve o histórico de reconhecimento.
- **Quality Gate: 74/100. Nenhuma falha CRÍTICA encontrada.** Veredito: **BLOQUEADA para o aceite da P0**, pela nota abaixo de 95 e por 3 achados ALTO. A maior parte da correção é documentação e teste, sem migration.

## 1. Afirmações numéricas conferidas

| Afirmação (P0_INVENTARIO.md) | Onde o número nasce | Motor real? | Resultado |
|---|---|---|---|
| Painel 4.241 × cota-parte 4.256 | F02, F04, F09 (`p0-financeiro-reconciliacao.test.js:61,77,115`) | Sim: `financeiroDoIntervalo`, `computeCotaParte`. Ledger gravado por `previewCheckout`/`calcularEstorno` | **Confere.** A diferença de 15 vem do SQL da RPC 009 (cabeçalho com a taxa da gorjeta; item sem ela) |
| Taxas 615 × 578 | F02, F06 | Sim | **Confere.** 450 + 0 + 165 = 615; 428 + 0 + 150 = 578 |
| MRR 20.000; composição 129.700; `pctDaReceita` 181,8% | F16, F18 | Sim: `computeCockpit`, `computeComposicaoReceita` | **Confere.** 20.000 ÷ 11.000 = 181,8% |
| Assinatura 40 → 50% reescreve | F21:271 | Sim: `unidadesDeComissao` | **Confere, mas o teste prova menos do que o texto diz.** Ver R-03 |
| Meta 30% × 56,3% | G01:48, H01:322 (motor e HTTP) | Sim: `computeMetaSalao`, `computeCockpit`, `/api/gamificacao/meta-salao`, `/api/cockpit` | **Confere** |
| 119 testes | `npm run -s test:p0` → `# tests 119 # pass 119 # fail 0` | — | **Confere**: 14 + 18 + 20 + 28 + 11 + 21 + 7 |
| "12 deles `[INCONSISTENTE]`" (linha 14) | `grep -c "^test('[^ ]* \[INCONSISTENTE\]"` | — | **ERRADO: são 33.** Por arquivo: 4 + 1 + 8 + 8 + 3 + 8 + 1 |
| Offline "641/641 em 43 suítes; node:test 146" (linha 20) | Comando reexecutado | — | **node:test confere** (265 − 119 = 146). **Gates não conferem**: 46 linhas `N/N verdes` somando 661 ou 676, conforme se conte o Insights como 58 ou 73. Não é 641/43 |

## 2. Testes que testam? (mutações)
Script em `/tmp/claude-0/-home-user-HopeOs-v1/1977bfa0-8b9c-589c-b9e3-384983de445c/scratchpad/mut.sh`. Ele aplica a mutação, roda `npm run -s test:p0` e restaura o arquivo. `git status` ficou limpo no fim.

| ID | Mutação (produção) | Testes `p0` que caíram |
|---|---|---|
| FIN-A | `metricasPeriodo.js:22` `taxa_total_centavos` → `taxa_servico_centavos` | 2 (F02, F06) |
| FIN-B | `cotaParte.js:38` receita do item estornado → 0 | 2 (F09, H06) |
| CAP-A | `ocupacaoRealizada.js:59` preenchimento sem interseção com a escala | 3 (C02b, C03, C10) |
| CAP-B | `ocupacaoRealizada.js:12` base zero → `0` em vez de `null` | 4 (C03, C03b, C03d, C05c) |
| PERM-A | `routes/cockpit.js:138` `/cockpit/ritmo` com `painel:operacional` | 4 (M01, M02, H01, H05) |
| PERM-B | `routes/index.js:1304` retenção com `financeiro: true` | 4 (M07, M08, M09, M11) |
| TEN-A | `middleware/auth.js:101` `empresa_id` vindo de `req.query.empresa_id` | 3 (M04, M05, H04) |
| TEN-B | `middleware/auth.js:67` `X-Empresa-Id` fora das memberships aceito | 1 (M06) |

- **Asserções vazias ou tautológicas:** nenhuma encontrada (`grep "assert.ok(true"` etc.).
- **Fixture:** o "esperado" do cabeçalho é calculado à mão e bate com o motor em F01. Não é cópia da saída.
- **Ponto fraco:** o "controle negativo" de F21 (`:278-279`) só relê `comissao_pct`/`comissao_centavos` que a própria fixture gravou. Não reprova nada. Ver R-09.
- **Sondagem extra (arquivo temporário, já apagado):** juntei todos os números das respostas 200 da recepção que coincidem com valores da fixture. **Só `/caixa/fechamento` e `/caixa/periodo` aparecem**, que é a exceção declarada. M07 se sustenta mesmo sem o filtro por nome de chave.

## 3. Achados

| # | Achado | Sev. | Prova | Correção proposta |
|---|---|---|---|---|
| R-01 | **Não há baseline de performance.** O E10 exige "medir consultas, payload, latência e renderização antes/depois". A P0 não mede nada disso, e o E12 pede baseline no relatório | **ALTO** | `grep -i "latênc\|payload\|renderiza" docs/planning/kortex6-p0/*.md` → nenhum resultado. Tabela §1 de `P0_INVENTARIO.md:17-26` | Medir as rotas do Painel (consultas por rota com contador no `SupabaseRepository`, bytes do JSON, p50/p95 no banco em memória e tempo de renderização no E2E). Registrar antes da P1 |
| R-02 | **"Recepção sem financeiro" está mais fraco do que o texto diz.** `/caixa/periodo` entrega à recepção bruto, taxas, líquido e saldo **por dia e no total, em até 92 dias**. Na prática é o faturamento de caixa do salão. O fixture "recepção sem acesso financeiro" do E10 **não passa**: a linha "Validado nas rotas do Painel" deveria ser "Inconsistente até decisão" | **ALTO** | `routes/caixa.js:68` (`MAX_DIAS_PERIODO = 92`), `:69` (`caixa:conferir`); `auth/permissoes.js:71` (OPERACAO). Sondagem: `/caixa/periodo .totais.totalBrutoCentavos=8000`, `.dias[].saldoDoDiaCentavos=8000` com papel recepção | Classificar como inconsistente no §2. Se o dono mantiver `caixa:conferir` para a recepção, limitar `/caixa/periodo` a ela, ou exigir `painel:financeiro` para o período, deixando à operação só o dia. É mudança de rota, sem migration |
| R-03 | **Assinatura: o risco foi subestimado.** O teste F21 usa um ciclo `prevista` (01/11, ainda aberto em 29/11). Reproduzi com o ciclo **liberado**: com `hoje` = 20/12 e o ciclo liberado em 03/12, o pool passa de 3.880 para 4.850 com estado `liberada`. Se a comissão já foi paga, o saldo a pagar ganha 970 depois de editar o plano, o que é **risco de pagamento a maior**. A recomendação 2B ("mostrar como provisório") não cobre o saldo pagável | **ALTO** | `node -e` com `unidadesDeComissao` → `40 liberada 2026-12-03 3880 3880` / `50 liberada 2026-12-03 4850 4850`. `022_assinatura_assinantes.sql:41-58`: a cobrança não guarda % nem taxa. `AssinaturaComissaoEngine.js:65` lê `plano.comissao_percentual` atual | Corrigir o §2 ("reescreve ciclo **liberado e pagável**"). Acrescentar mitigação sem migration: o servidor recusa editar `comissao_percentual`/`comissao_regra` de plano com ciclo pago, e a taxa de forma usada em cobrança paga, até existir o snapshot (029). Adicionar um teste com o ciclo liberado |
| R-04 | **A contagem de `[INCONSISTENTE]` está errada no BLUF:** 12 declarados, 33 reais. Isso subestima em quase 3× o número de comportamentos errados fixados | MÉDIO | `P0_INVENTARIO.md:14`; `grep -c "^test('[^ ]* \[INCONSISTENTE\]" backend/tests/p0-*.test.js` → 4/1/8/8/3/8/1 | Corrigir para 33 e listar os IDs |
| R-05 | **O baseline offline não se reproduz como escrito** ("641/641 em 43 suítes"). Hoje são 46 gates com 661 ou 676 checks. O BLUF diz que "só valem os números reproduzidos agora" | MÉDIO | Reexecutei o comando de `P0_INVENTARIO.md:20` → exit 0. `grep -E "N/N (checks\|testes\|verdes)"` dá 46 linhas | Registrar o número exato e o método de contagem (script que soma), ou a saída bruta anexada |
| R-06 | **Classificação errada: "série diária ausente; nenhuma rota devolve série".** `/caixa/periodo` já devolve `dias[]` com bruto, líquido e saldo por dia, em base de caixa, via `resumoCaixaPeriodo`. É série de outra base, mas é reutilizável (E01: "ausência em busca textual não prova inexistência") | MÉDIO | `P0_INVENTARIO.md:37`, `capacidade.md:27`; `routes/caixa.js:69-80`; sondagem `/caixa/periodo .dias[].totalBrutoCentavos` | Reclassificar como **Parcial**: há série diária de caixa, mas não de faturamento nem de meta. Citar como candidata a reuso na P1, sem somar bases diferentes |
| R-07 | **A Opção A da meta (recomendada) reescreve o histórico.** Mudar `computeMetas`/ranking para "faturamento = serviço + produto" muda o percentual e o `reconhecida` (D-027) dos meses passados, sem marca. O E02 manda "não alterar histórico silenciosamente". A opção também não resolve a meta de profissional **inativo** (Cockpit soma, meta-salão exclui, G01) | MÉDIO | `P0_INVENTARIO.md:57-59`; G01/G02 (`p0-capacidade-metas-ritmo.test.js:48,69`) | Explicitar na Opção A: vigência a partir de um mês (mês corrente em diante, ou só exibição), regra para inativos e um teste de que o mês fechado não muda |
| R-08 | **A recomendação 3 ("itens") é uma decisão fiscal tratada como de produto.** A própria P0 diz que a escolha da parte do salão é do contador (`financeiro.md:128`). Escolher "itens" tira da parte do salão a taxa da gorjeta que o salão absorve (009), e ela precisa continuar visível | MÉDIO | `P0_INVENTARIO.md:63-65` × `financeiro.md:128`; SQL da 009, bloco 4 | Condicionar ao parecer do contador e manter os 15 como linha visível da ponte (E02: "diferenças permanecem visíveis") |
| R-09 | O controle negativo de F21 é **autorreferente**: compara a fixture com ela mesma e não prova que a comanda não relê cadastro | BAIXO | `p0-financeiro-reconciliacao.test.js:278-279` | Mudar o cadastro (% do serviço ou taxa da forma) e reler a comissão da comanda pelo motor de leitura (`computeGanhos`), mostrando que ela não muda |
| R-10 | **A matriz cobre só as rotas GET do Painel.** M00 diz cobrir "caixa, estorno", mas a lista é escrita à mão e deixa de fora: `GET /metas` (folha Equipe), `POST /caixa/ajustes`, `POST /caixa/fechamentos`, `POST /comandas/:id/estorno`, `POST /comissoes/pagamentos` e o estorno do pagamento. As escritas têm gate próprio (`financeiro-ops-gate`, `permissoes-gate`), que a P0 não cita | BAIXO | `p0-acesso-matriz.test.js:251-256`; `js/ui/caixa.js:161,182`, `estorno.js:107`, `comissoes.js:101`, `metasEquipe.js:35`; `routes/financeiroOps.js:101,126,156,173`; `routes/index.js:1234` | Gerar a lista do M00 por varredura de `api(` nos arquivos do Painel e citar os gates que cobrem as escritas |
| R-11 | **"PII em log": correto no mérito, mas a prova é artificial.** M13 injeta um `duplicate key` num `list`, o que não acontece numa leitura. O vetor real é **global e de escrita**: `errors.js:25-34` só mapeia `P0001`. Um `23505`/`23514` do PostgREST (`details` com `Key (whatsapp)=…` ou "Failing row contains …") vira 500 e é logado inteiro por `app.js:115` | BAIXO | `src/errors.js:25,33`; `src/app.js:115`; M13 (`p0-acesso-matriz.test.js:508`) | Manter MÉDIO, mas descrever o vetor de escrita e testar com `POST` real. A correção é logar só `code`/`message` sanitizados |
| R-12 | **Token legado: a verificação era possível pelo código e não foi citada.** `LEGACY_TOKEN_AUTH_ENABLED` tem padrão `false` em produção (`env.js:39`) e o `render.yaml` fixa `"false"`. O risco restante é só uma sobrescrita no painel do Render | BAIXO | `backend/src/config/env.js:39`; `render.yaml:41-42`; `middleware/auth.js:160,177` | Citar a evidência. A decisão 5 vira "conferir a variável no Render e fazer uma requisição com o token esperando 401" |
| R-13 | **Roadmap: P1 não depende de fechar o "CRÍTICO não verificado" de produção** (§5). Pelo `CLAUDE.md` e pelo E09, o deploy dos PRs #89–#101 deveria ser conferido antes de evoluir o Dinheiro | BAIXO | `P0_INVENTARIO.md:78,86` | Pôr "conferir produção (deploy + token legado)" como dependência da linha 2 do §4 |
| R-14 | **O E12 pede rollback e lista de arquivos no BLUF; faltam.** A branch também mudou `backend/package.json`, pondo `test:p0`, que fixa comportamentos errados, dentro de `test:offline`. Isso torna o CI vermelho em qualquer correção. A P0 diz isso em §5, mas não lista o arquivo | BAIXO | `git diff --stat origin/main...HEAD` → 15 arquivos, incluindo `backend/package.json` (+2/−1) | Seção de arquivos e rollback (reverter o commit; não há migration nem dado). Considerar `test:p0` fora do gate até as decisões |
| R-15 | **E10 pede "semântica de fotografias MRR/estoque/caixa futuro".** Estoque não tem teste de fotografia | BAIXO | Os testes cobrem MRR (F18) e recebíveis (F14). Nenhum teste lê `estoque_atual` como fotografia | Acrescentar o caso ou declará-lo fora da P0 |

**Classificações conferidas e corretas:**
- Pacotes, despesas, tributos, contas a pagar/receber, bônus e garantia estão ausentes. Busquei `create table` e termos em `supabase/migrations/001–028`: só existem `caixa_ajustes` (sangria/suprimento) e `comissao_pagamentos` (`pagamento/vale/estorno`), e o anexo cita os dois.
- Taxa cobrada do cliente: ausente (X11 prova o `PAYMENT_TOTAL_MISMATCH`).
- Preferências fixar/resetar: ausente. Nenhuma chave do Painel em `localStorage` além de `hopeos.retornoDias`.
- Capacidade zero = `null`: existente validado (CAP-B derrubou 4 testes).

**Risco CRÍTICO omitido: nenhum encontrado.**
- Isolamento: TEN-A e TEN-B foram detectadas.
- Não há uso de `getById` sem escopo em `src/`. O banco em memória reproduz os filtros do `SupabaseRepository.list` (`memoryBackend.js:39-45` × `SupabaseRepository.js:22-34`).
- Limitação: o banco em memória substitui `listPagamentosDasComandas`/`listDasComandas` com o filtro de empresa embutido. Se esse filtro sumisse no código de produção (`SupabaseRepository.js:82,96`), os testes não perceberiam. RLS e produção continuam não verificáveis daqui, como a P0 declara.

## 4. Decisões e roadmap × Blueprint e `CLAUDE.md`
- **Migrations:** nenhuma recomendação aplica a 029+. Tudo que precisa de schema está marcado "exige migration / não autorizada". **Conforme.**
- **Backend como fonte de verdade:** P1–P5 calculam no servidor. A P6 pode usar `localStorage`, o que é aceitável para preferência visual. **Conforme.**
- **"Não avançar com P0 aberto":** a P0 se declara PARCIAL e faz a P1 depender das decisões 1 e 2. Falta fazer a P1 depender também da verificação de produção (R-13) e do baseline de performance (R-01).
- **E09:** "reavaliar prioridade após P0" foi feito (§4). "Fatias pequenas" está ok (P0.1 primeiro).
- **E02:** R-07 (Opção A muda o histórico) e R-08 (base fiscal) contrariam o E02 se aplicados como estão.

## 5. Quality Gate (§35): só com evidência

| Critério | Peso | Nota | Evidência / motivo do desconto |
|---|---:|---:|---|
| Integridade financeira | 20 | 16 | **A favor:** F01–F21 com motores reais; SQL da 009 conferido; FIN-A e FIN-B detectadas. **Desconto:** R-03 (risco de pagamento a maior subestimado), R-08 |
| Segurança e isolamento | 20 | 16 | **A favor:** PERM-A/B e TEN-A/B detectadas; a sondagem de campos confirma M07. **Desconto:** R-02 (E10 não cumprido em `/caixa/periodo`), R-10, R-11; RLS e produção não verificadas |
| Funcionalidade (entregáveis da P0) | 15 | 12 | **A favor:** inventário, fixtures e decisões entregues. **Desconto:** R-04, R-06, R-14 |
| UX e acessibilidade | 15 | 10 | **A favor:** U01–U09 são verificação estática. **Desconto:** E2E 68/68 não reproduzido por mim (DESCONHECIDO); nenhuma medição de acessibilidade |
| Dados e métricas | 10 | 8 | **A favor:** semântica bem separada (MRR fotografia × caixa × competência). **Desconto:** R-15, R-07 |
| Arquitetura e manutenção | 10 | 8 | **A favor:** nada de produto mudou; reuso apontado. **Desconto:** `test:p0` no `test:offline` amarra o CI a comportamento errado (R-14) |
| Performance | 5 | 1 | R-01: nenhuma medição |
| Eficiência de execução | 5 | 3 | Sem medição de custo; não afirmo economia. Nota neutra-baixa |
| **Total** | 100 | **74** | |

**Veredito: BLOQUEADA** para o aceite da P0.
- Nenhuma falha CRÍTICA foi encontrada.
- O bloqueio vem da nota 74 < 95 (E11/§35) e dos três ALTO (R-01, R-02, R-03).
- O conteúdo técnico é sólido e os testes têm poder real de detecção (8/8 mutações).
- Para reapresentar, basta:
  - corrigir R-04 a R-08 e R-12 a R-14 no documento;
  - medir o baseline de performance (R-01);
  - decidir ou classificar R-02;
  - acrescentar o teste e a mitigação sem migration de R-03.
- Nada disso exige migration.

## 6. Comandos usados (reprodução)
- `git fetch origin ccr-9854814d-ialzxj-p0-inventario && git checkout -b redteam-p0 origin/ccr-9854814d-ialzxj-p0-inventario`
- `ln -sfn /home/user/HopeOs-v1/backend/node_modules backend/node_modules && cd backend && npm run -s test:p0` → 119/119
- `API_ACCESS_TOKEN=ci-dummy-token SUPABASE_URL=https://example.invalid SUPABASE_SECRET_KEY=ci-dummy-key npm run -s test:offline` → exit 0. Log em `/tmp/claude-0/-home-user-HopeOs-v1/1977bfa0-8b9c-589c-b9e3-384983de445c/scratchpad/offline.log`
- `bash /tmp/claude-0/-home-user-HopeOs-v1/1977bfa0-8b9c-589c-b9e3-384983de445c/scratchpad/mut.sh <ID> <arquivo> <sed>` para cada linha da §2
- A sondagem de campos da recepção foi um arquivo temporário `tests/zz-redteam-probe.test.js` (matriz + `probe-append.js`), apagado depois de rodar
