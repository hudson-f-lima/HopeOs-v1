# [SPEC + PROMPT_DEV] Frentes analíticas que dependem de decisão — DRAFT

**Status:** DRAFT (2026-12-26). Não autoriza código, migration, regra financeira nem operação real. Base `origin/main@0985728`. O estado continua em [PROJECT_STATE](../PROJECT_STATE.md#estado-atual).

## Já coberto (não refazer)
- Capacidade: `capacityHistory` e `GET /insights/capacity-history`; partição ocupado/bloqueado/livre em HOPE-CAPACITY-DECOMP-01 (PR #268, draft).
- Agenda: leitura de cancelamento, remarcação e falta em HOPE-AGENDA-EVENTOS-01 (PR #269, draft, sem rota).
- Retorno de clientes novos (60/90/120 dias, com maturação) e fidelização ≥3 visitas em 365 dias: `insights/piloto.js`, D-028, `GET /relatorios/piloto` (`painel:financeiro`).

## 1. M28.2 Raio-X mensal — bloqueado
Vale o [PRD](M28_2_RAIO_X_MENSAL_PRD.md): só começa com (1) quadro de corte conferido, (2) `opening_balance` lançado, (3) PR #207 integrado e (4) P1.6 registrada com dados reais. O testemunho sintético (#257) não conta.

**PROMPT_DEV (após os 4):** conferir cada condição com evidência datada; executar os 3 PRs do PRD; ocupação vem de `capacityHistory.decomposicao`, sem segundo motor.

## 2. Clientes e fidelidade
| Item | Hoje | Falta | Decisão do Owner |
|---|---|---|---|
| Coorte 30 dias | janelas aceitas: 60/90/120 (D-028) | janela 30 e visão por mês de entrada | aprovar a janela 30 |
| Coorte 60/90 | existe para o período escolhido | agrupar por mês da 1ª visita | nenhuma |
| Ausente > 45 dias | não existe (45 é só o intervalo padrão do motor de risco) | contagem agregada | aprovar definição |
| ≥3 visitas em 365 dias | existe | nada | — |
| Origem do cliente | sem coluna; `origem` de evento é do agendamento | campo na criação do cliente | exige migration; até lá `indisponível` |

Definições propostas (não aprovadas): coorte = mês civil da 1ª visita registrada; retorno em N = nova visita em (1ª, 1ª+N]; coorte com janela aberta é censurada e fica fora do denominador; ausente = última visita há mais de 45 dias, entre clientes com ao menos 1 visita, sem agendamento futuro. Cobertura obrigatória: atendimentos sem cliente e data do primeiro registro do sistema (antes dela, "cliente novo" não é comprovável).

**Risco:** base importada ou cadastro duplicado infla "novo" e "não voltou". Probabilidade: média. Impacto: decisão comercial errada.

**PROMPT_DEV (após aprovação):** estender `computePiloto`/`atendimentosDe`, sem motor novo; saída só com contagens (sem nome, telefone ou id); `painel:financeiro`; tenant de `req.auth`; relógio injetado; testes de censura, borda do dia N, duas empresas e controle negativo. Zero migration.

## 3. Estoque: ficha técnica, g/ml, custo médio, Kardex
| Capacidade | Hoje | Lacuna | Exige |
|---|---|---|---|
| Movimentos com comanda, saldo antes/depois e custo | `produto_estoque_movimentos` (001), `devolucao` (009) | — | — |
| Kardex de leitura por produto | dados existem | rota/consulta paginada | aprovação do contrato; sem migration |
| Custo médio | entrada grava custo no movimento e não altera `produtos.custo_centavos` (006) | regra de média móvel | regra financeira + migration |
| g/ml e fracionado | quantidades inteiras, sem unidade | unidade e escala inteira (ex.: mg/µl) | migration |
| Ficha técnica e baixa por serviço | não existe (fora do escopo no D-013) | cadastro e baixa na comanda | autorização nova + migration |
| Conciliação / NFSe | — | backlog | sem operação real |

**Recomendação:** primeiro só o Kardex de leitura. É o único reversível, sem regra nova, e mostra se os dados de movimento são confiáveis antes de basear custo médio neles.

**Gates mínimos do Kardex:** saldo encadeado (`saldo_anterior` de cada linha = `saldo_posterior` da anterior; quebra é reportada, não corrigida); estorno aparece como lançamento próprio ligado à comanda; paginação estável; isolamento por empresa; custo ausente/zero = desconhecido; nenhuma escrita.

**PROMPT_DEV (após aprovação):** rota GET somente leitura sobre o ledger, `authorize` da ação de estoque vigente, tenant de `req.auth`, produto validado na empresa, paridade memoryBackend. Sem tocar RPC, comanda, custo ou SQL.

## Decisões pendentes (uma por linha)
1. Kardex de leitura: aprovar?
2. Coorte 30 dias e "ausente > 45 dias": aprovar as definições acima?
3. Custo médio, g/ml e ficha técnica: entram na campanha de migrations (D-144) ou ficam no backlog?
