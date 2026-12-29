# [SPEC + PROMPT_DEV] Frentes analíticas que dependem de decisão — DRAFT

**Status:** DRAFT (2026-12-26). Não autoriza código, migration, regra financeira nem operação real. Base `origin/main@0985728`. O estado continua em [PROJECT_STATE](../PROJECT_STATE.md#estado-atual).

## Já coberto (não refazer)
- Capacidade: `capacityHistory` e `GET /insights/capacity-history`; partição ocupado/bloqueado/livre em HOPE-CAPACITY-DECOMP-01 (PR #268, integrado em 26/12).
- Agenda: leitura de cancelamento, remarcação e falta em HOPE-AGENDA-EVENTOS-01 (PR #269, integrado em 26/12, sem rota).
- Retorno de clientes novos (60/90/120 dias, com maturação) e fidelização ≥3 visitas em 365 dias: `insights/piloto.js`, D-028, `GET /relatorios/piloto` (`painel:financeiro`).

## 1. M28.2 Raio-X mensal — preparação autorizada; ativação bloqueada
Vale o [PRD v2.6](M28_2_RAIO_X_MENSAL_PRD.md): Owner autorizou preparação e provas isoladas antes da P1.6 em 28/12 às 13h40. Ativação ainda depende de (1) quadro de corte conferido, (2) `opening_balance` lançado, (3) PR #207 integrado e (4) P1.6 registrada. O testemunho sintético (#257) não conta.

**PROMPT_DEV vigente:** seguir entregas incrementais do PRD v2.6; ocupação vem de `capacityHistory.decomposicao`, sem segundo motor. Não promover coortes/Kardex ou outras lacunas por herança.

## 2. Clientes e fidelidade
| Item | Hoje | Falta | Decisão do Owner |
|---|---|---|---|
| Coorte 30 dias | janelas aceitas: 60/90/120 (D-028) | janela 30 e visão por mês de entrada | definida (27/12); ativação bloqueada |
| Coorte 60/90 | existe para o período escolhido | agrupar por mês da 1ª visita | nenhuma |
| Ausente > 45 dias | não existe (45 é só o intervalo padrão do motor de risco) | contagem agregada | definida (27/12); ativação bloqueada |
| ≥3 visitas em 365 dias | existe | nada | — |
| Origem do cliente | sem coluna; `origem` de evento é do agendamento | campo na criação do cliente | exige migration; até lá `indisponível` |

**Definições do Owner (27/12).** Valem para SPEC e prova isolada; não autorizam rota, tela ou mudança do D-028. A ativação do M28.2 segue bloqueada pelo [PRD](M28_2_RAIO_X_MENSAL_PRD.md); a preparação isolada foi autorizada separadamente.

- **Visita realizada:** cliente × dia civil, com agendamento `concluido`/`fechado` ou comanda fechada com serviço. Três serviços no mesmo dia são uma visita. Produto avulso não é atendimento.
- **Ausente frequente:** 3 ou mais dias distintos de visita nos 365 dias móveis que terminam no corte, inclusive, e última visita há **mais de** 45 dias. Corte 24/12/2026: última em 08/11 (46 dias) entra; em 09/11 (45 dias), não.
- **Agenda futura válida** (`agendado`, `confirmado`, `aguardando`, `em_atendimento`, a partir do corte): só separa o subconjunto a reativar. Não tira ninguém do histórico.
- **Coorte:** mês civil da 1ª visita realizada. Retorno em N (30/60/90) = nova visita em (1ª, 1ª+N].
- **Maturação:** o denominador conta só quem completou N dias; os demais ficam em observação. Corte 24/12: 1ª em 24/11 com retorno em 24/12 conta; 1ª em 25/11 está em observação; retorno no dia 31 não entra na janela de 30. A taxa do mês só sai com a coorte fechada.
- **Cobertura:** precisa ser comprovada e autorizada. Sem o primeiro dia comprovado, coortes e ausentes ficam indisponíveis; com menos de 365 dias, ausentes ficam indisponíveis. Nunca inferir zero.
- **Primeiro registrado ≠ novo:** só é cliente novo com histórico completo comprovado. Sem isso, a coorte sai como `parcial`, sem contagem de novos: a taxa é retorno após o primeiro registro, não retorno de cliente novo.
- **Escopo:** empresa inteira. Recorte por unidade fica indisponível, porque a comanda não tem `unidade_id`; usuário restrito a unidade não recebe o agregado da empresa.

**Diferença para o `piloto.js`:** o motor oficial conta como visita a comanda fechada sem serviço (só produto ou sem itens), usa 60/90/120 e não separa a coorte por mês. Ele não muda aqui. A prova em [`labs/clientes-leitura`](../../labs/clientes-leitura/README.md) reusa `atendimentosDe` e filtra antes as comandas sem serviço; em 60 e 90 dias, o resultado bate com `computePiloto` quando não há comanda desse tipo. Comandas sem itens são contadas à parte, como sinal de carga incompleta.

**Risco:** base importada ou cadastro duplicado infla "novo" e "não voltou". Probabilidade: média. Impacto: decisão comercial errada.

**PROMPT_DEV (após liberar a ativação):** promover a prova reusando `atendimentosDe`, sem segundo motor de visita; leitura por conjunto (sem consulta por cliente), paginada até o fim; saída só com contagens (sem nome, telefone ou id); `painel:financeiro`; tenant de `req.auth`; relógio injetado; testes de censura, borda do dia N, duas empresas e controle negativo. Zero migration.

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
2. Coorte 30 dias e "ausente > 45 dias": definições dadas em 27/12; falta liberar a ativação (P1/M28.2).
3. Custo médio, g/ml e ficha técnica: entram na campanha de migrations (D-144) ou ficam no backlog?
