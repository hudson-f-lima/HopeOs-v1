# KortexOS 6.0 — P0: inventário, baseline, reconciliação e contratos

**Data:** 2026-11-29 · **Base:** `main` em `d3c2847` (PRs #89–#101) · **Especificação:** Master Blueprint 6.0 (E01–E12), aprovado pelo Platform Owner como vinculante.
**Natureza:** auditoria. Nenhum cálculo, rota ou tela foi mudado. Sem migration e sem SQL de produção.
**Anexos (evidência linha a linha):** [`financeiro.md`](financeiro.md) · [`capacidade.md`](capacidade.md) · [`acesso-ux-insights.md`](acesso-ux-insights.md).

## BLUF
- **Veredito da P0: PARCIAL → decisões bloqueantes tomadas em 29/11 (ver §3).** O gate de saída (E09: "bases financeiras explicadas, fixtures e permissões verificadas") está atendido quanto a **explicar e fixar**.
- Esta auditoria encontrou divergências que **bloqueavam a P1 (Dinheiro com meta acumulada) e a P2 (Saúde financeira)**. As decisões foram tomadas pelo dono em 29/11 (§3):
  - três definições de meta do salão;
  - duas "partes do salão";
  - assinatura reescrita por mudança de cadastro.
- Isolamento entre empresas e permissões: **sólidos**. Há duas exceções que pedem decisão.
- **120 testes de caracterização** fixam o comportamento atual; 35 deles estão marcados `[INCONSISTENTE]` e 1 está marcado `[AUSENTE]` (contagem por `grep` nos títulos, na data da auditoria; a D-101 retirou a marca de G01, G02, H01 e F09).
- Production, fiscal/contábil (Salão-Parceiro) e cobertura histórica de escala: **não verificáveis** daqui.

## 1. Baseline reproduzido (E10)
| Suíte | Comando | Resultado |
|---|---|---|
| Offline (gates) | `cd backend && API_ACCESS_TOKEN=ci-dummy-token SUPABASE_URL=https://example.invalid SUPABASE_SECRET_KEY=ci-dummy-key npm run -s test:offline` | 641/641 somando as 43 linhas "N/N testes verdes" do log (outras suítes imprimem em formato próprio e não entram nessa soma); `node:test` 146 pass, 0 fail (147 com 1 ignorado) |
| Migrations | `bash supabase/tests/check_migrations.sh` | OK (001–028 conferem com o lock) |
| SQL | `sudo -u postgres env PGHOST=/var/run/postgresql bash supabase/tests/run.sh` (Postgres 16 local) | OK, até `gate_028` |
| E2E da PWA | `node backend/tests/e2e/run-all.js` (Playwright + CSP do `render.yaml`) | 68/68 |
| Ambiente | Node 22.23.4, contêiner Linux, banco em memória para E2E | — |
| **P0 (novo)** | `npm run -s test:p0` | 120/120, inclusive os 35 `[INCONSISTENTE]` |

**Linha de base de desempenho** (Red Team R-01), medida com `backend/scripts/medir-painel.js` sobre o banco em memória (5.600 agendamentos, 4.200 comandas, 800 clientes; 12 rodadas e 3 de aquecimento; Agenda → Painel a 390px, sob CSP):

| Papel | Requisições na abertura | Bytes | Mediana até o Painel pronto (p25–p75) |
|---|---|---|---|
| Gestor (admin) | 6 | 13.199 | 202 ms (152–215) |
| Recepção | 3 | 3.657 | 125 ms (108–132) |

Tempo por rota no servidor (modo `rotas`, mediana): `/insights/oportunidades` 60 ms · `/insights/retention` 52 ms (as duas fora da abertura desde a D-096, substituídas pelo resumo) · `/painel/resumo` 52 ms · `/insights/occupancy` 28 ms · `/cockpit` 24 ms · `/cockpit/composicao` 9 ms · `/cockpit/ritmo` 5 ms · `/caixa/fechamento` 3 ms.
Não foram medidos aqui: produção, tempo de primeira pintura e custo de banco no Postgres (este último está na D-097).

Referências do CHANGELOG não contam como baseline: só valem os números acima, reproduzidos agora.

## 2. Inventário por exigência do Blueprint
| Exigência | Situação | Evidência | Fase |
|---|---|---|---|
| E02 bases financeiras distintas e explicadas | **Resolvido pela D-101 (29/11):** uma parte do salão, pelos itens estornados. Painel, Cockpit e cota-parte dão 4.256; a taxa da gorjeta devolvida (15) fica na ponte como linha explicada (R-08). Antes: Painel 4.241 × cota-parte 4.256 | financeiro F09 | resolvido pela D-101 |
| E02 assinatura: contratado × reconhecido × recebido | **Inconsistente**: MRR 20.000; composição 129.700 (pagamento); parte do salão 0; caixa 0; `pctDaReceita` 181,8% | financeiro F18 | bloqueia P1/P2 |
| E06 snapshot de regra histórica | **Parcial**: comanda grava; assinatura recalcula com cadastro atual (40→50% reescreve o ciclo: aberto no F21, já liberado no F21b) | financeiro F19, F21, F21b, F21c | **resolvido pela D-098 (após merge)**: migration 029 grava a regra e a taxa na cobrança paga |
| E06 snapshot — **ciclo já liberado** (Red Team R-03) | **Inconsistente, risco ALTO de pagar a maior**: editar o % do plano reescreve o pool de um ciclo já `liberada` (48.000 → 60.000) e sobe o saldo a pagar do profissional em 12.000 | financeiro F21b | **resolvido pela D-098 (após merge)**: o ciclo pago guarda 40%; a edição não muda o pool nem o saldo |
| E05 evitar dedução dupla | **Risco confirmado**: parte do salão já líquida de comissão, taxa e custo; "taxas" com duas bases (615 × 578) | financeiro F05–F07 | regra de contrato P2 |
| E06 sintético = analítico | **Parcial**: comissão bate; contador sem gorjeta/assinatura; `referencia_mes` de pagamento ignorado; nome funde homônimos | financeiro X01–X05, H07 | P3 |
| E04 meta acumulada / série diária | **Parcial**: só `/caixa/periodo` devolve `dias[]`, em base de **caixa** (não de faturamento); nenhuma rota devolve série de faturamento nem de meta; meta é dinâmica (D-094) e instável se projetada | capacidade G07–G11 | P1 |
| E04 meta única do salão | **Resolvido pela D-101 (29/11):** uma função (`metaDoSalao`) em meta-salao, Cockpit e ritmo: 56,3% nas três. Metas individuais seguem `faturamento` = serviços e `produtos` = produtos (N-02). R-07: meses passados mudam (nota na tela). Antes: 30% × 56,3% × soma do ritmo | capacidade G01, G02, H01 | resolvido pela D-101 |
| E04 meta ponderada por escala | **Ausente**: ritmo conta dias, não minutos | capacidade G07 | P1 |
| E07 três ocupações distintas | **Existente validado** no motor; **inconsistente** no nome: `ocupacaoPct` muda de sentido por objeto; alertas usam o inflado por reservas. **Documentado na D-100** (`METRICAS_DASHBOARD.md`: significado por objeto e campo a usar); renomear fica para a P4 | capacidade C07, C10b | P4 (renomeação) |
| E07 capacidade zero = indisponível | **Existente validado** (`null`, nunca 0/∞) | capacidade C03* | — |
| E07 escala histórica | **Parcial**: escala atual aplicada ao passado; capacidade retroativa para quem entrou depois; trilha `disponibilidade_eventos` permite reconstruir sem migration | capacidade C05, C08c/d | P4 |
| §22 Capacity Yield | **Ausente** (sem contribuição nem denominador de mesmo escopo) | capacidade C03c | P4 |
| §15 demanda reprimida | **Parcial**: só lista de espera; link público recusado não grava | capacidade C09 | P4 |
| E03 permissões / isolamento | **Existente validado**: 29 rotas × papéis; `empresa_id` da query ignorado; header alheio 403 | acesso M00–M13 | — |
| E10 recepção sem financeiro | **Resolvido pela D-099 (29/11):** a recepção conta o caixa às cegas. Sem `painel:financeiro`, `/caixa/fechamento` não traz esperado, diferença, totais por forma nem líquido antes do fechamento (depois, só o resultado gravado) e `/caixa/periodo` responde 403. Fechar com diferença exige justificativa | acesso M07, M10; `caixa-cego-gate` | resolvido pela D-099 |
| Token legado | **Inconsistente no código, desligado por padrão**: quando ligado, recebe financeiro e WhatsApp em quase toda a matriz. O padrão é desligado (`env.js:39`, `render.yaml:41-42`), e o dono confirmou que está desligado em produção | acesso M12 | decisão / verificação |
| §29/30 PII em log | **Resolvido pela D-100 (30/11):** o log do 500 grava só req id, método, rota, status, `code`, `name` e frames da pilha (sem mensagem, `detail` nem `hint`); `23505`/`23514` sem tratamento viram 409/422 genéricos. Antes: erro 500 autenticado gravava a exceção inteira (`app.js:115`, `routes/index.js:1334`) | acesso M13, U17 | resolvido pela D-100 |
| E08 contrato de insight | **Parcial**: Cockpit 4/11 campos; oportunidades 1–2; deduplicação só no cliente; nenhuma ação automática (bom) | acesso U10–U15 | P5 |
| E03 preferências (fixar/resetar) | **Ausente** | acesso U08 | P6 |
| §29 última sincronização | **Parcial**: selo sem rótulo, só ocupação/retenção | acesso U09 | P1/P5 |
| Fontes: pacotes, taxa cobrada, despesas, tributos, contas a pagar/receber, bônus, garantia | **Ausentes** no schema 001–028 | financeiro X10, X11 | **migration 029+** |
| Arredondamento | **Existente validado** | financeiro X07 | — |

## 3. Decisões do Platform Owner (bloqueantes, por ordem)
1. **Meta do salão — DECIDIDO (Platform Owner, 29/11): opção A. Implementado na D-101.**
   - Uma só definição: a soma das metas de faturamento + produtos de cada profissional.
   - "Faturamento" significa serviço + produto em todas as telas (metas, ranking, ritmo, Cockpit).
   - Sem migration. Muda `computeMetas`/ranking, com o teste G01 trocado no mesmo PR.
   - **Ressalva (Red Team N-02):** na meta individual, o produto não pode contar duas vezes, como faturamento e de novo como produtos. A especificação da P1 define a regra antes do código.
   - **Ressalva (Red Team R-07):** a nova definição muda o percentual de meta exibido nos **meses passados**, porque o ranking passa a somar produtos. É informação gerencial, não ledger, mas a mudança deve ser anunciada na tela e na decisão. Profissional inativo: a meta dele continua somando na meta do salão, como já acontece no Cockpit. Se o dono preferir o contrário, decide na P1.
2. **Assinatura — DECIDIDO: opção B agora.**
   - **Ressalva (Red Team R-03):** marcar como "recalculado" **não protege o saldo a pagar**. Editar o % do plano depois de um ciclo liberado aumenta a comissão a pagar (teste F21b). A mitigação sem migration é uma trava no servidor: recusar a edição do % ou da regra de comissão de um plano que já tem ciclo pago, e orientar a criar um plano novo. Isso é mudança de produto e precisa de autorização: **proposta como primeiro item da P0.1**.
   - Valores de assinatura de ciclos passados aparecem como "recalculado com o cadastro atual" e não entram em série histórica.
   - O snapshot da regra no pagamento (opção A) fica para quando a migration 029 for autorizada.
3. **Parte do salão única — DECIDIDO: base pelos itens estornados. Implementado na D-101.**
   - É a base que bate linha a linha com o contador.
   - O Painel passa a usá-la. O teste F09 muda no mesmo PR.
   - **Ressalva (Red Team R-08):** os 15 centavos da taxa da gorjeta estornada continuam visíveis na ponte de conciliação. A escolha de base é gerencial. O enquadramento fiscal do Salão-Parceiro segue com o contador (item 6).

4. **Caixa para a recepção — DECIDIDO (Platform Owner, 29/11):** a recepção **vê os valores do caixa**. É exceção aprovada à regra "recepção sem financeiro" (E10), porque conferir o caixa é operação. O teste M10 fixa esse comportamento. **Atualizado pela D-099 (29/11):** contagem cega; a recepção vê o esperado e a diferença só depois de fechar, e o caixa por período é da gestão. O M10 fixa o novo comportamento.
5. **Token legado — CONFIRMADO desabilitado em produção pelo Platform Owner (29/11).** Não verificado por requisição: este ambiente não tem o token. O teste M12 continua mostrando o alcance do token, caso alguém o religue.
6. **Fiscal/contábil — APROVADO pelo Platform Owner (29/11)** o tratamento proposto: onde o número depender de regra fiscal/contábil (Salão-Parceiro, tributos), a P2 mostra "indisponível" com o motivo. Isto **não** registra validação dos números por contador.

7. **Regra de negócio — DECIDIDA pelo Platform Owner (29/11): "alterar comissões ou preços não altera o passado, só o futuro".**
   - **Comanda:** já cumpre. Preço, comissão e taxa ficam gravados no item no fechamento.
   - **Assinatura:** **não cumpre**. A comissão (percentual ou valor fixo do plano) e a taxa da forma de pagamento são relidas do cadastro atual (testes F21 e F21b). O banco não guarda histórico do plano, então a regra antiga não pode ser reconstruída.
   - **Opção A, recomendada:** migration 029, que grava a regra e a taxa na cobrança no momento do pagamento. **Autorizada em 29/11 ("Migração aprovada") e implementada na D-098; resolve o E06 após o merge.**
   - **Opção B:** trava sem migration. Cumpre a regra só em parte.

## 4. Reavaliação do roadmap (E09: "reavaliar prioridade após P0")
| Ordem | Entrega | Sem migration? | Depende de |
|---|---|---|---|
| 0 | **Conferência de produção** (Red Team R-13): o deploy dos PRs #89–#101 está no ar, `/api/health` responde 200, o PWA tem o cache atual e o Painel abre num celular real. **A P1 só começa depois disso.** Só leitura | Sim | — |
| 1 | **P0.1 — correções pequenas e seguras (D-100, 30/11: PII no log, 92 dias, RT-13 e doc do `ocupacaoPct` feitos; R-03 já resolvido pela D-098)**: (a) trava contra a edição do % de plano com ciclo pago (R-03, **precisa de autorização**); PII nos logs de erro 500; `ocupacaoPct` renomeado/explicado nos contratos (sem mudar valor); RT-13 cobrindo `titulo/porque/botao/quem`; limite de 92 dias também nas rotas `/insights/*` | Sim | — |
| 2 | **P1 — Dinheiro** (feito: D-102): série diária do faturamento de comandas (base única), realizado acumulado × meta acumulada, categorias que somam (avulso, produtos, estornos) e as que ficam ao lado (assinatura recebida, MRR como fotografia, pacotes/taxas "indisponível" com motivo) | Sim | decisões 1 e 2 |
| 3 | **P2 — Saúde financeira** (feito: D-105) partindo da parte do salão sem nova dedução; taxas separadas por quem paga; despesas/tributos "indisponível" | Sim, para o que existe | decisão 3; despesas exigem migration |
| 4 | P3 extratos unificados (feito: D-106) (gorjeta e assinatura no analítico; `referencia_mes`; id em vez de nome) | Sim | — |
| 5 | P4 capacidade (feito: D-107) (escala histórica pela trilha, Yield experimental) | Sim | P2 (contribuição) |
| 6 | P5 contrato de insight no servidor (feito: D-108) | Sim | — |
| 7 | P6 preferências por intenção (feito: D-109, opção A) | Sim (localStorage) ou migration (servidor) | decisão |

## 5. Arquivos desta entrega e rollback (E12)
- **Novos:**
  - `backend/tests/p0-financeiro-{fixture.js,reconciliacao,extratos,rotas}.test.js`
  - `backend/tests/p0-capacidade-{metricas,metas-ritmo}.test.js`
  - `backend/tests/p0-acesso-{matriz,ux-insights}.test.js`
  - `docs/planning/kortex6-p0/*.md`
- **Alterados:**
  - `backend/package.json`: script `test:p0`, incluído no `test:offline`;
  - `docs/INDEX.md`;
  - `docs/PROJECT_STATE.md`.
- **Nenhum arquivo de produto foi alterado.** Rollback: reverter o merge. Não há dado nem migration envolvidos.
- **Testes de caracterização dentro do `test:offline`:** isso é de propósito (Red Team R-14). Quem corrigir um comportamento `[INCONSISTENTE]` precisa trocar o teste no mesmo PR. O CI vermelho avisa que alguém mudou o comportamento sem decidir.

## 6. Pendências conhecidas (Red Team, BAIXO)
- **R-10:** a matriz de acesso cobre as rotas de **leitura** do Painel. As escritas (`/metas`, checkout, caixa, estorno) têm gates próprios: caixa no `financeiro-ops-gate`, metas no `gamificacao-gate` e no `permissoes-gate`, além do `identity-gate` e do `red-team-gate`, que não foram refeitos aqui.
- **R-15:** não há teste da "fotografia" de estoque, que é D08 e fica para a P7.

## 7. Riscos
- **CRÍTICO não verificado:** produção. O deploy dos PRs #89–#101 e o comportamento com dados reais não foram conferidos.
- Testes de caracterização fixam também comportamentos errados (`[INCONSISTENTE]`). Ao corrigir, o teste muda de propósito e precisa estar no mesmo PR que a correção.
- O banco em memória não grava 4 colunas do cabeçalho que a RPC 002 grava. Testes que passam pelo fechamento em memória podem ver uma diferença que não existe em produção (financeiro §7).

## 8. Revisão independente (E11/§33)
- **Ciclo 1:** Red Team feito por um agente separado, que não participou da auditoria. Relatório completo em [`REDTEAM_ciclo1.md`](REDTEAM_ciclo1.md).
  - **Veredito:** BLOQUEADA, Quality Gate 74/100, nenhuma falha CRÍTICA, 3 achados ALTO.
  - **O que ele confirmou:** 8 números conferidos contra o teste e o motor. 8 mutações no código de produção, todas derrubaram testes `p0`. Os testes usam o motor real, sem cópia nem mock.
- **Blue Team, ciclo 1:**
  - **R-01:** baseline de desempenho medido (§1).
  - **R-02:** alcance de `/caixa/periodo` explicitado; volta ao dono.
  - **R-03:** teste F21b e trava proposta na P0.1.
  - **R-04 a R-06:** contagens e classificação corrigidas.
  - **R-07 e R-08:** ressalvas registradas nas decisões.
  - **R-09:** controle negativo de F21 que agora reprova de verdade.
  - **R-11 e R-12:** vetor de PII e padrão do token corrigidos.
  - **R-13:** conferência de produção virou o item 0 do roadmap.
  - **R-14:** arquivos e rollback (§5).
  - **R-10 e R-15:** pendências declaradas (§6).
- **Ciclo 2:** o mesmo Red Team deu **ACEITA COM RESSALVAS, Quality Gate 84/100**, sem nenhuma falha crítica.
  - **R-03:** fechado no documento, mas o risco segue ativo em produção até a trava da P0.1 ser autorizada.
  - **R-05:** retirado pelo próprio revisor.
  - **Achados novos (N-01 a N-04, todos BAIXO):** corrigidos no ciclo 3.
  - **Por que a nota não chega a 95:** a produção não foi verificada, a trava não está autorizada e o E2E e o modo navegador não foram reproduzidos pelo revisor.
  - Relatório: [`REDTEAM_ciclo2.md`](REDTEAM_ciclo2.md).
- **Veredito da P0:** aceita com ressalvas. **Não** declara Quality Gate de 95. A P1 só começa depois de dois passos:
  1. a conferência de produção (item 0);
  2. a trava R-03 (P0.1).
