# Red Team independente da P0, ciclo 2

**Commit verificado:** `30526b9` (branch `origin/ccr-9854814d-ialzxj-p0-inventario`).

**O que o commit muda em relação a `a27e76d`:**
- `P0_INVENTARIO.md`;
- `REDTEAM_ciclo1.md`;
- F21 e F21b em `p0-financeiro-reconciliacao.test.js`.

Nenhum arquivo de produto mudou: o `git diff --stat a27e76d 30526b9` lista 3 arquivos, todos de documentação ou teste. Não alterei o repositório. O link `node_modules` foi recriado e apagado no fim, e o `git status` ficou limpo.

## BLUF
- **Os testes P0 passam.** `npm run -s test:p0` dá `# tests 120 # pass 120 # fail 0`.
- **O F21b reprova de verdade.** Fiz 3 mutações no `AssinaturaComissaoEngine.js` e as 3 derrubaram o F21b. O novo controle negativo do F21 também reprova uma mutação feita para ele.
- **Os 3 achados ALTO do ciclo 1 foram tratados no documento:**
  - R-01: há uma linha de base de desempenho, e eu reproduzi o modo `rotas`;
  - R-02: a exceção da recepção foi decidida pelo dono, com o alcance explicitado;
  - R-03: o F21b prova o risco, e a trava foi posta na P0.1, antes da P1.
- **Corrijo um erro meu do ciclo 1 (R-05).** O "641/641 em 43" estava certo. Eu tinha somado formatos diferentes de saída.
- **Achados novos: 4, todos BAIXO.** Nenhum é CRÍTICO.
- **Quality Gate: 84/100.** Não atinge a meta de 95.
- **Veredito: ACEITA COM RESSALVAS** como saída da P0 (E09: bases explicadas, fixtures e permissões verificadas). A nota de 95 **não** pode ser declarada.

## 1. Reverificação dos 15 achados

| # | Ciclo 1 | Situação no ciclo 2 | Prova |
|---|---|---|---|
| R-01 | ALTO: sem linha de base de desempenho | **Fechado com ressalva** | Vem do `backend/scripts/medir-painel.js`, que já estava na `main` (commit `3285f06`, D-096). Rodei `node backend/scripts/medir-painel.js rotas 6 2`, em mediana: `/painel/resumo` 59 ms (doc: 52), `/insights/occupancy` 27 (28), `/cockpit` 35 (24), `/cockpit/composicao` 10 (9), `/cockpit/ritmo` 5 (5), `/caixa/fechamento` 3 (3). Os valores batem na ordem de grandeza. **Ressalvas:** o doc omite `/insights/retention` (63 ms) e `/insights/oportunidades` (60 ms), que são mais lentas que o Cockpit. Não reproduzi o modo navegador (202/125 ms, porque exige Playwright), que fica DESCONHECIDO. O número de consultas por rota vai para a D-097 e não está na P0 |
| R-02 | ALTO: `/caixa/periodo` entrega à recepção o faturamento de 92 dias | **Fechado por decisão do dono** | `P0_INVENTARIO.md`, decisão 4, e linha E10 do §2, com `routes/caixa.js:68-69` citado. Sobra uma coluna desatualizada (N-01) |
| R-03 | ALTO: assinatura reescreve o ciclo liberado | **Fechado no documento; o risco continua ativo em produção até a trava** | O F21b mostra o pool de 48.000 → 60.000 com estado `liberada` e +12.000 no saldo a pagar. As mutações estão no §2. A trava está no item 1(a) do §4, **pendente de autorização**, e vem antes da P1 |
| R-04 | MÉDIO: 12 testes `[INCONSISTENTE]` declarados, 33 reais | **Fechado** | Hoje `grep -h "^test('" tests/p0-*.test.js \| grep -c "\[INCONSISTENTE\]"` dá 35, e `[AUSENTE]` dá 1. São os 33 do ciclo 1, mais o H01, que meu filtro do ciclo 1 não pegava, mais o F21b. O BLUF diz 35 e 1 |
| R-05 | MÉDIO: "641/641" não reproduzido | **Retirado (erro do Red Team)** | `grep -oE "[0-9]+/[0-9]+ testes verdes" offline.log` dá 43 linhas e 641/641. No ciclo 1, eu tinha somado também as linhas "checks verdes" (2) e o Insights Gate, que imprime em outro formato. O doc agora diz o método |
| R-06 | MÉDIO: "série diária ausente" | **Fechado** | Linha E04 do §2: "Parcial: só `/caixa/periodo` devolve `dias[]`, em base de caixa" |
| R-07 | MÉDIO: a Opção A da meta muda o histórico | **Fechado por decisão** | A ressalva está na decisão 1: a mudança é anunciada e não silenciosa (E02), e o inativo continua somando na meta. Ver N-02 |
| R-08 | MÉDIO: a base "itens" é uma decisão fiscal | **Fechado** | A decisão 3 mantém os 15 visíveis na ponte. A decisão 6 diz que isso não equivale a validação pelo contador |
| R-09 | BAIXO: o controle negativo do F21 é autorreferente | **Fechado** | Mutação F21-NEG (`AssinaturaComissaoEngine.js:65`, `plano.` → `planos[0].`) derruba F21 e F21b. A falha do F21 vem do novo controle "editar PM não muda A2" |
| R-10 | BAIXO: a matriz cobre só rotas de leitura | **Pendência declarada, com citação imprecisa** | O §6 diz que as escritas estão nos gates "identity, red-team, caixa e estorno". Pelo `grep`, `caixa/ajustes` e `caixa/fechamentos` estão no **`financeiro-ops-gate`**, e as escritas de `/metas` estão no `gamificacao-gate` e no `permissoes-gate`. Ver N-03 |
| R-11 | BAIXO: a prova de PII em log é artificial | **Fechado** | A linha §29/30 agora descreve o vetor de escrita (`23505`/`23514`) |
| R-12 | BAIXO: o padrão do token legado não foi citado | **Fechado** | A linha "Token legado" cita `env.js:39` e `render.yaml:41-42`. A decisão 5 diz que não houve verificação por requisição |
| R-13 | BAIXO: o roadmap não exige conferir a produção | **Fechado** | Item 0 do §4: "A P1 só começa depois disso" |
| R-14 | BAIXO: faltavam arquivos e rollback, e `test:p0` estava no CI | **Fechado** | O §5 lista arquivos e rollback. Manter `test:p0` no `test:offline` agora é intencional e justificado: aceito |
| R-15 | BAIXO: não há teste da fotografia de estoque | **Pendência declarada** (§6, adiada para a P7) | — |

## 2. Mutações deste ciclo
Usei o script `mut.sh`, que aplica a mutação, roda `test:p0` e restaura o arquivo.

| ID | Mutação em `src/engines/AssinaturaComissaoEngine.js` | Testes que caíram |
|---|---|---|
| F21b-A | `:78` estado `'liberada'` → `'paga_liberada'` | F20, F21b |
| F21b-B | `:78` `hoje >= liberaEm` → nunca libera (o ciclo fica `prevista`) | F20, F21b |
| F21b-C | `:65` % congelado em 40, simulando um snapshot | F21, F21b |
| F21-NEG | `:65` lê o % do primeiro plano para todos | F21 (novo controle), F21b |

## 3. O que as correções quebraram ou deixaram para trás (achados novos)

| # | Achado | Sev. | Prova | Correção |
|---|---|---|---|---|
| N-01 | Ficaram frases desatualizadas depois das decisões | BAIXO | Três trechos: (1) o BLUF ainda diz que as divergências "bloqueiam a P1 e a P2 até decisão do dono", mas a primeira linha diz que as decisões foram tomadas; (2) a coluna "Fase" da linha E10 ainda diz "**decisão do dono**"; (3) a linha "E06 snapshot" ainda diz "reescreve ciclo fechado" citando o F21, que usa um ciclo `prevista`. A prova do ciclo liberado é o F21b | Trocar por "decidido em 29/11", por "exceção aprovada (decisão 4)" e por "ciclo em aberto (F21); liberado (F21b)" |
| N-02 | Com a Opção A, "faturamento" passa a ser serviço + produto também na meta **individual** de faturamento, e a meta "produtos" continua separada. Num critério que some as duas (ranking `total`, ritmo individual), o produto pode contar duas vezes. Isso não foi especificado | BAIXO | Decisão 1 do §3; G02 (`p0-capacidade-metas-ritmo.test.js:69`) | Na spec da P1, definir se a meta de faturamento individual passa a incluir produto ou se o produto só entra pela meta "produtos". Testar com o produto vendido pelo próprio profissional |
| N-03 | A lista de gates que cobrem as escritas (§6) está imprecisa | BAIXO | `grep -l` nos `tests/*gate*.js`: caixa no `financeiro-ops-gate`; metas no `gamificacao-gate` e no `permissoes-gate`; estorno no `estorno-gate`, no `financeiro-ops-gate`, no `permissoes-gate` e no `redteam-gate` | Corrigir os nomes dos gates |
| N-04 | A linha de base de desempenho não lista as duas rotas de insight mais lentas da abertura, que o próprio script mede | BAIXO | Modo `rotas`: `/insights/retention` 63 ms e `/insights/oportunidades` 60 ms | Acrescentar as duas ao §1 |

Não encontrei nada CRÍTICO. As mudanças não tocam o produto, e o `test:p0` passa 120/120.

## 4. Quality Gate (§35): nota só onde há evidência

| Critério | Peso | Ciclo 1 | Ciclo 2 | Evidência |
|---|---:|---:|---:|---|
| Integridade financeira | 20 | 16 | **18** | O F21b prova o risco do ciclo liberado (4 mutações detectadas). As decisões 2 e 3 têm ressalvas. **Desconto:** o risco de pagar a maior continua ativo até a trava, que ainda não foi autorizada |
| Segurança e isolamento | 20 | 16 | **17** | A exceção da recepção está decidida, e o token legado tem evidência no código. **Desconto:** R-10 é pendência; RLS e produção não foram verificadas (item 0 do roadmap) |
| Funcionalidade (entregáveis) | 15 | 12 | **14** | Contagens e classificação corretas, com arquivos e rollback. **Desconto:** N-01 |
| UX e acessibilidade | 15 | 10 | **10** | Sem mudança. Não reproduzi o E2E 68/68 nem o modo navegador do `medir-painel`: ficam DESCONHECIDO, e por isso não dou nota maior |
| Dados e métricas | 10 | 8 | **9** | Série de caixa classificada como Parcial. **Desconto:** N-02, R-15 |
| Arquitetura e manutenção | 10 | 8 | **9** | `test:p0` no CI por decisão justificada. **Desconto:** N-03 |
| Performance | 5 | 1 | **4** | Linha de base presente e modo `rotas` reproduzido. **Desconto:** sem contagem de consultas e N-04 |
| Eficiência de execução | 5 | 3 | **3** | Sem medição; não afirmo economia |
| **Total** | 100 | 74 | **84** | |

## 5. Veredito
**ACEITA COM RESSALVAS** como saída da P0. O critério do E09 é cumprido: as bases financeiras estão explicadas, as fixtures existem e as permissões foram verificadas, com provas executáveis e mutações detectadas.

**Por que mudou desde o ciclo 1:**
- o bloqueio vinha de três achados ALTO, e os três estão tratados;
- não há falha CRÍTICA.

**O que não pode ser declarado:**
- **A nota é 84, abaixo da meta de 95.** O mestre não pode declarar "Quality Gate 95 aprovado" (E11/§35).
- O que limita a nota é sobretudo evidência que este Red Team não reproduziu (E2E e o modo navegador) e o que depende de produção.

**Ressalvas que valem antes da P1:**
1. Item 0: conferir a produção.
2. Trava R-03: precisa de autorização. Até lá, o risco de pagar comissão de assinatura a maior está ativo.
3. Corrigir N-01 a N-04 no documento. Isso pode ir no PR da P0.1.

## 6. Comandos
- `git fetch origin ccr-9854814d-ialzxj-p0-inventario && git checkout 30526b9`
- `ln -sfn /home/user/HopeOs-v1/backend/node_modules backend/node_modules && cd backend && npm run -s test:p0`, que dá 120/120
- `node backend/scripts/medir-painel.js rotas 6 2`, com as medianas da §1
- `bash /tmp/claude-0/-home-user-HopeOs-v1/1977bfa0-8b9c-589c-b9e3-384983de445c/scratchpad/mut.sh <ID> src/engines/AssinaturaComissaoEngine.js '<sed>'`, com as mutações da §2
