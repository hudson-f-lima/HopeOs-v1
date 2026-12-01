# P0 · Capacidade e metas (Blueprint E04, E07, §15, §22, §23)

Branch `ccr-9854814d-ialzxj-p0-capacidade` (commit `6dc704a`, a partir de `d3c2847`). Só testes novos; nenhum cálculo, rota, `js/`, migration ou `package.json` alterado.
Testes: `backend/tests/p0-capacidade-metricas.test.js` (28) e `backend/tests/p0-capacidade-metas-ritmo.test.js` (20). Resultado: `node --test` 48/48 verdes. Mutação (6 mutantes no motor): cada um derruba pelo menos um teste (script em `p0/mutacoes_capacidade.py`).
Classificações: existente validado (EV) · existente não validado (ENV) · parcial (P) · inconsistente (I) · ausente (A) · não verificável (NV).

## 1. Requisito do Blueprint → classificação → evidência → teste

| Requisito | Classe | Evidência | Teste |
|---|---|---|---|
| `capacidade.ocupacao_realizada` (intensidade, pode passar de 100%) | EV | `ocupacaoRealizada.js:12,145` (`Σ duração ÷ Σ capacidade`, soma antes de dividir). Duração vem de `eventosProducao.js` (item da comanda > agenda). | C01 (133,3%), C02 (300%), C02b (200 sorteios: intensidade ≥ preenchimento), gates D-071 existentes |
| `capacidade.preenchimento_realizado` (união na escala, 0–100%) | EV | `ocupacaoRealizada.js:59,142` (`intersecao(executados, disponiveis)`), campos legados `ocupacaoPct`/`minutosOcupados` (L150–151) | C01, C02, C02b |
| `capacidade.utilizacao_prevista` | EV (motor) / P (nome) | `occupancy.js:290–299` `previsaoDaGrade`; devolvida como `ocupacaoPrevistaPct`, `minutosPrevistos`, `minutosDisponiveisPrevistos` por `GET /insights/occupancy` (`InsightsService.js:63`). O ID `utilizacao_prevista` só existe em `docs/METRICAS_DASHBOARD.md`; o campo da API tem outro nome | C04, C04b, C04c, C04d, C10 |
| Não colapsar em um percentual | I | três nomes de campo para três coisas, mas `ocupacaoPct` e `preenchimentoGradePct` mudam de sentido conforme o objeto (ver I-03) | C07, C10b |
| Capacidade zero → indisponível | EV | `percentual()` devolve `null` com base 0 (L12); `previsaoDaGrade` idem; `parteSalaoServicosPorHoraCentavos` idem (`desempenhoSalao.js:105`) | C03, C03b, C03d, C03e, C04b, C10b |
| Denominador = minutos-profissional disponíveis, fonte da escala | EV | `DisponibilidadeEngine.disponibilidadeDoDia` (013: semanal ∩ unidade − bloqueios); legado `periodosDoDia` sem a 013 (`ocupacaoRealizada.js:23–31`) | gates D-071 e C01–C03 |
| Reconstrução histórica da escala explícita, com cobertura | I | só existe a escala de hoje; `capacidadeHistoricaEstimada` é constante `true` (L148) | C03c, C05, C05b, C05c |
| Escopo e período do denominador = os da contribuição | I | numerador inclui venda de quem não tem escala (I-06) | C08c |
| Capacity Yield (contribuição ÷ horas disponíveis) | A | nenhum campo, motor ou rota. Aproximação: `parteSalaoServicosPorHoraCentavos` (cota-parte do salão em serviços × 60 ÷ min. disponíveis) | C08, C08b |
| Receita por hora disponível (§15, §23) | I/P | `parteSalaoServicosPorHoraCentavos` é cota-parte de serviços, não receita-base. O Cockpit tem `receitaPorMinuto` por minuto REALIZADO (I-07) | C08b, C08d |
| Contribuição = receita-base − custos/despesas variáveis atribuíveis | A (como número único) | só as peças em `resultadoFinanceiro` (parte do salão, comissões, taxas, custo de produto, diferença). Sem despesas variáveis nem atribuição | C08 |
| Recursos compartilhados não somados indiscriminadamente | A | não há modelo de recurso (cadeira, sala): capacidade = minutos de profissional. Nenhuma tabela em `supabase/migrations/` | busca |
| Demanda reprimida só com evidência | P | única evidência gravada: `lista_espera` (001:237), digitada pela equipe (`espera:gerir`). Link público recusado (`HORARIO_OCUPADO` 409) não grava nada. Sem timestamp de resolução (sem `updated_at`) | C09, C09b, C09c |
| Metas: normalizadas por escala/capacidade | A | `metas` (011) é valor mensal fixo por profissional; ritmo conta dias, não minutos | G07, G12 |
| Meta do salão | P | derivada por soma, em três definições diferentes (I-01) | G01, G02, H01 |
| Ritmo / meta dinâmica D-094 | EV | `ritmoDia.js`; gate `ritmo-dia` R01–R14 | G05–G08, H03 |
| Série acumulada realizado + meta (gráfico de duas linhas) | A | nenhuma rota devolve série; o ponto por dia é calculável com `financeiroDoIntervalo` | G09, G10, H03, H04 |
| Realizado pode cair por estorno | EV (motor) | `financeiroDoIntervalo` põe o estorno no dia dele | G09 |
| Projeção separada e identificada | P | `cockpit.faturamento.projecaoCentavos` + `projecaoNota`; `executivo.projecao_linear` no registro. Linear em dias corridos | G11, H04 |
| Ranking normalizado por escala, complexidade e elegibilidade | A (escala, complexidade) / P (elegibilidade só `ativo`) | `gamificacao.js:121–180`, `composicaoReceita.js:104` | G12–G15 |
| Preservar ticket-alvo D-091 e indisponibilidade | EV | `calcularAlvoTicket` devolve `null` + motivo com <2 elegíveis | G15 (controle) + gate `composicao-receita` |

## 2. Contratos existentes (para P1+)

**Capacidade**
- Motor: `metricasPeriodo.ocupacaoDoPeriodo|ocupacaoPorProfissionalDia|somarOcupacao(entrada, de, ate)`; `entrada = {agendamentos, comandos, comandoItens, profissionais, empresa(com disponibilidade)}`. Linha por profissional×dia: `minutosRealizados, minutosDisponiveis, minutosPreenchidos, minutosSobrepostos, minutosForaDaEscala, minutosAntes/AposExpediente, minutosSemExpediente, minutosEmPausasBloqueios, minutosSemHorario, minutosDuracaoPrevista, servicosSemDuracao, pendenciasVinculo`. Soma: `ocupacaoRealizadaPct`, `preenchimentoGradePct`, `coberturaParcial`, `capacidadeHistoricaEstimada`, mais aliases PWA `ocupacaoPct` (= preenchimento por execução) e `minutosOcupados`.
- `GET /api/insights/occupancy?from&to` (`painel:operacional`, até 366 dias, `INVALID_DATES` 400): `{realizada: {de, ate, …somarOcupacao}|null, rangePrevisto, minutosDisponiveisPrevistos, minutosPrevistos, ocupacaoPrevistaPct, preenchimentoGradePct (grade c/ reservas), loadFactorPct (legado), minutosVendidos, minutosDisponiveis, porProfissional[], heatmap[], buracos[], faixas[]}`.
- `GET /api/cockpit` (`painel:financeiro`): `ocupacao` (28 dias até ontem; inclui `porDia[7]`, `ocupacaoPct` = grade com reservas), `ocupacaoMes` (mês até hoje, hoje inteiro), `equipe[]`, `simulador.receitaPorMinutoCentavos`.
- `GET /api/cockpit/desempenho` → `parteSalaoServicosCentavos`, `parteSalaoServicosPorHoraCentavos`, `minutosDisponiveis` e `resultadoFinanceiro`.
- Escala: `disponibilidade_semanal` (sem vigência) + `disponibilidade_excecoes` (por data) + `profissionais.escala_publicada_em`. Há trilha imutável encadeada por hash `disponibilidade_eventos` (013/023: `semanal_definir`, `excecao_criar`, `excecao_remover`, com `antes`/`depois`), hoje usada só para aceite/auditoria, não para reconstruir a escala por data.

**Metas e ritmo**
- `metas` (011): `{empresa_id, profissional_id NOT NULL, mes 'AAAA-MM', tipo ∈ faturamento|atendimentos|produtos, valor_alvo int>0}`, único por (empresa, profissional, mês, tipo). Sem versão, sem ledger; `PUT /api/metas` (`metas:definir`) sobrescreve no mês atual e nos futuros; mês fechado é recusado com 422 `MES_FECHADO` desde a D-103 (H02). `GET /api/metas?mes` (`metas:ver`), `GET /api/gamificacao/meta-salao?mes`, `GET /api/gamificacao/ranking?mes&criterio`.
- `GET /api/cockpit/ritmo?data` (`painel:financeiro`): `{data, mes, estimativa, salao:{meta:{metaMesCentavos, realizadoAteOntemCentavos, diasRestantes, metaDiaCentavos, feitoHojeCentavos, jaNaAgendaCentavos, faltaCentavos, clientesRestantesHoje, faltaPorClienteCentavos, estimativa}|null, motivo, nota, fonteDias}, profissionais[]}`. Aceita data passada ou futura (H03). Nenhum vetor.
- `GET /api/cockpit` → `faturamento: {realizadoCentavos, metaCentavos, metaPct, projecaoCentavos, projecaoNota, mesmoPeriodoAnteriorCentavos, variacaoPct, comandas}`.

**Resposta à P1 (gráfico de duas linhas):** NÃO existe série diária acumulada de realizado nem de meta. Realizado: reutilizar `financeiroDoIntervalo(comandos, estornos, 1º, d)` por dia (G09; cai com estorno, como o Blueprint pede). Meta acumulada: não há trajetória planejada. O que existe é a meta DINÂMICA D-094, derivada, não gravada; replay dia a dia é possível chamando `computeRitmoDia` com `hoje = d` (G10), mas usa escala e metas de hoje. Linha de meta ponderada por escala exige definir a ponderação (minutos de escala, não dias) e persistir/derivar a escala histórica.

## 3. Inconsistências e riscos

| # | Severidade | Achado | Prova |
|---|---|---|---|
| I-01 | ALTO | Três definições de "meta do salão" no mesmo mês: `meta-salao` = só `faturamento`, só ativos com meta, realizado = serviço desses profissionais (30%); Cockpit e ritmo = `faturamento`+`produtos` de TODOS com meta (inclusive inativo) contra a receita de TODAS as comandas (56,3%); a soma das metas dos profissionais no ritmo (só ativos) ≠ meta do salão. Viola "uma definição por métrica" (D-071) | G01, H01 |
| I-02 | ALTO | `faturamento` da meta = só serviço em `computeMetas`/ranking/`equipe.metaPct`, mas serviço+produto no ritmo e em `faturamento.metaCentavos`. A mesma Ana aparece com 30% (metas), 30% (equipe do Cockpit) e 33,3% (ritmo) | G02 |
| I-03 | ALTO | Nomes iguais, definições diferentes: `ocupacaoPct` = preenchimento por execução em `ocupacaoMes`/`somarOcupacao` e = grade com reservas em `ocupacao`, `ocupacao.porDia[]` e `equipe[]`; `preenchimentoGradePct` no topo de `/insights/occupancy` ≠ o de `realizada`. Reservas não executadas (confirmado que ficou para trás) inflam a "ocupação" do alerta de gargalo e de saturação. Risco direto para "não colapsar em um percentual" | C07, C10b |
| I-04 | ALTO | Escala histórica: a escala de HOJE é aplicada a qualquer data passada (sem vigência); profissional admitido depois do período recebe capacidade retroativa (`created_at` e `escala_publicada_em` não são comparados à data); `capacidadeHistoricaEstimada` é `true` sempre, então não mede cobertura. Denominador de Capacity Yield histórico não é confiável. Mitigação possível sem migration: a trilha `disponibilidade_eventos` tem `antes`/`depois` | C03c, C05, C05b, C05c |
| I-05 | MÉDIO | O dia corrente entra inteiro na capacidade do mês (e em `realizada` do `/insights/occupancy`): às 09:30, 30 min feitos de 60 dão 50%, e só 30 min haviam passado | C06 |
| I-06 | MÉDIO | Receita por hora disponível: numerador (cota-parte de quem vendeu, mesmo sem escala) e denominador (só quem tem escala) têm escopos diferentes; produção de profissional sem capacidade soma no numerador da intensidade da equipe (C10: 56,3% com Bia sem escala) | C08c, C10 |
| I-07 | MÉDIO | `simulador.receitaPorMinutoCentavos` = receita ÷ minuto REALIZADO, usada para "valer uma hora livre" e impacto dos alertas; o Blueprint pede receita ÷ hora DISPONÍVEL (500/min = 30000/h contra 7500/h no exemplo) | C08d |
| I-08 | MÉDIO | Ritmo: cada dia de trabalho pesa 1, independente dos minutos da escala; meta do dia idêntica com 600 ou 120 min de capacidade. Meta "ponderada por escala" (E04) não existe | G07 |
| I-09 | MÉDIO | Ritmo sem dia de trabalho restante (unidade sem expediente, ou último dia do mês fechado) devolve `metaDia = 0` e `falta = 0` com a meta longe de batida; `0` lido como "meta cumprida". A `nota` diz, o número não | G06, G08 |
| I-10 | MÉDIO | Meta do dia passada não é estável: depende do cadastro de hoje (meta, escala); fechar os sábados muda a "meta de 03/11" de 9584 para 11500. Sem snapshot, a meta acumulada histórica não é auditável | G10 |
| I-11 | MÉDIO | Projeção linear em dias corridos: ignora escala/folgas (mesma projeção com ou sem domingo; o ritmo vê 18 ou 21 dias), conta o dia corrente inteiro (270000 contra 300000 até ontem) e só aparece a partir do 7º dia; duas estimativas de fim de mês com bases diferentes | G11 |
| I-12 | MÉDIO | Ranking cego à escala e à complexidade: posição por R$ bruto; desempate por nº de atendimentos premia muitos serviços curtos; elegibilidade só `ativo` (inativo some do ranking mas segue no faturamento do salão; ausente ativo aparece com 0) | G12–G14 |
| I-13 | MÉDIO | Alvo de ticket D-091: 1 comanda torna o profissional elegível; com poucos elegíveis uma venda isolada puxa o alvo (54000 contra ticket de 8000) | G15 |
| I-14 | BAIXO | `computeDesempenho` (ranking/metas) não filtra o status da comanda; ritmo e Cockpit filtram `isClosedCommand`. Latente: comandas só nascem fechadas (migration 002) | G04 |
| I-15 | BAIXO | Registro de métricas (`docs/METRICAS_DASHBOARD.md`) usa `capacidade.utilizacao_prevista`, mas a API devolve `ocupacaoPrevistaPct`; não há ID de registro para `receita_por_hora`, nem para `capacity_yield` | C04 |
| NV-1 | — | Volume, tempo de resposta e cobertura da trilha `disponibilidade_eventos` em produção (1 empresa); a 013 converteu o legado sem eventos anteriores | sem acesso a produção |

Positivos validados: capacidade zero é `null` em todas as camadas (nunca 0, NaN ou Infinity: C03*, C02b); preenchimento nunca passa de 100% e utilização prevista nunca passa de 100% mesmo com reservas empilhadas ou fora da escala (C04b, C04d); falta, cancelado e concluído não contam como previsto (C04); a alta ocupação sozinha não vira "demanda reprimida", pois o alerta de saturação exige item aberto na lista de espera (C09b); RBAC e controle negativo (401/403) em ritmo, meta do salão e ocupação (H05, C10c).

## 4. O que a próxima fase deve reutilizar × o que falta

Reutilizar (não recriar): `ocupacaoPorProfissionalDia` (denominador por profissional×dia, com os diagnósticos de cobertura), `previsaoDaGrade`, `financeiroDoIntervalo` (realizado diário e estornos), `computeRitmoDia` (meta dinâmica D-094 e `fonteDias`), `calcularAlvoTicket` (D-091), `parteSalaoServicosCentavos` (numerador atual), `DisponibilidadeEngine`, trilha `disponibilidade_eventos`.

Falta de fato:
1. **Capacity Yield:** denominador `minutosDisponiveis ÷ 60` já existe por profissional×dia (por escopo e período iguais se filtrar o numerador pelos mesmos profissionais); falta a **contribuição**: receita-base − custos variáveis atribuíveis (taxas e custo de produto existem; despesas variáveis não). Marcar como experimental e indisponível sem capacidade ou contribuição válidas. Corrigir antes I-04 (escala histórica) e I-06 (escopo).
2. **Reconstrução histórica da escala + cobertura real** (substituir o `capacidadeHistoricaEstimada` constante por cobertura por data: escala na data, entrada do profissional, evento da trilha).
3. **Uma única definição de meta do salão** (I-01/I-02) antes de qualquer gráfico de meta; a definição é decisão do dono (serviço × serviço+produto; inclui ou não inativo e quem não tem meta).
4. **Série diária** (rota ou campo novo em `/cockpit/ritmo`): `realizadoAcumulado[d]` por `financeiroDoIntervalo`; meta acumulada linear por dias de trabalho ou ponderada por minutos de escala; projeção separada e identificada. Decidir entre meta planejada (precisa de snapshot) e dinâmica D-094 (não substituir silenciosamente).
5. **Normalização do ranking** por minutos de escala (`ocupacaoPorProfissionalDia` já os dá), complexidade (duração registrada) e elegibilidade (entrada, saída e ausência), sem alterar o critério atual por padrão.
6. **Receita por hora disponível** com o mesmo escopo no numerador e no denominador; renomear/desambiguar `ocupacaoPct`.
7. **Demanda reprimida:** ausente como evidência automática. Só a lista de espera manual existe. Registrar recusa do link público ou horário esgotado exige tabela/evento novo (migration).

## 5. Exige migration, fornecedor, contador/jurídico ou decisão do dono

- **Migration (029+ NÃO autorizada):** meta do salão ou por escopo (hoje `profissional_id NOT NULL`); snapshot/versão de meta e de meta do dia; recurso compartilhado (cadeira/sala); evento de demanda recusada no link público e `updated_at` na lista de espera; vigência da escala. A reconstrução da escala pela trilha e a série acumulada podem ser feitas sem migration.
- **Decisão do dono:** definição única de "meta do salão"/"faturamento da meta"; peso por escala na meta e no ranking; critérios de elegibilidade e complexidade; se o Capacity Yield nasce como indicador experimental e qual receita-base.
- **Contador/jurídico:** "contribuição" e custos variáveis atribuíveis (tratamento da cota-parte e de taxas); Salão-Parceiro. NV.
- **Fornecedor:** nenhum.
