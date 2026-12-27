# HOPE-CLIENTES (LAB-01 e 02) — coortes 30/60/90 e frequentes ausentes

**Status:** laboratório. Não é runtime: sem rota, UI, SQL ou regra financeira; nenhum arquivo do produto importa esta pasta (teste L01). Definições na [SPEC §2](../../docs/planning/ANALITICO_PENDENCIAS_SPEC_DRAFT.md#2-clientes-e-fidelidade).

**Por que fora de `backend/src`:** o M28.2 está `BLOQUEADO` pelo congelamento P1 e o D-028 fixa as janelas 60/90/120. `computePiloto` e `GET /relatorios/piloto` não mudaram.

## Contrato
`computeClientesLeitura({ empresaId, unidadeId, agendamentos, comandos, comandoItens, hoje, cobertura })`

| Entrada | Regra |
|---|---|
| linhas | todas com `empresa_id === empresaId`; uma linha divergente derruba a leitura |
| `unidadeId` | só `null` (empresa inteira). Outro valor = tudo `indisponivel`: a comanda não tem `unidade_id` |
| datas | `data` civil `AAAA-MM-DD`; sem fallback para `created_at` |
| `hoje` | dia do corte, injetado pelo chamador no fuso da empresa |
| `cobertura.desde` | 1º dia comprovado do histórico; sem ele, coortes e ausentes `indisponivel`. Ausentes exigem que ele cubra os 365 dias |
| `cobertura.historicoCompleto` | `true` só se nada existiu antes de `desde`; senão `novos: null` e coortes `parcial` |
| `cobertura.truncado` | precisa ser `false`; qualquer outro valor = tudo `indisponivel` |
| `cobertura.agendaFuturaCarregada` | `true` para separar quem tem agenda; senão `null` |

## Definições
- **Visita:** cliente x dia; agendamento `concluido`/`fechado` ou comanda fechada com item de serviço (`atendimentosDe`). Estorno não desfaz visita (D-013).
- **Coorte:** mês civil da 1ª visita registrada, a partir de `desde`. `primeirosRegistrados` conta todos; `novos` só com histórico completo. Retorno em N = outra visita em (1ª, 1ª+N].
- **Censura:** `taxa` só quando último dia do mês + N <= hoje. Antes disso: `estado: aberta`, `taxa: null`. `elegiveis` é o denominador; `emMaturacao` fica fora.
- **Zero x ausente:** `0` é medido; `null` é sem denominador, aberto ou indisponível.
- **Frequente:** >= 3 dias distintos de visita nos 365 dias que terminam em `hoje`, inclusive.
- **Ausente:** frequente com última visita há mais de 45 dias. Agenda futura não exclui; separa o subconjunto a reativar (`semAgendaFutura`) de quem já marcou (`comAgendaFutura`).
- **Agenda futura:** data >= hoje com status `agendado`, `confirmado`, `aguardando` ou `em_atendimento`.

## Delta se for promovido
| Ponto | Hoje (`piloto.js`) | Laboratório |
|---|---|---|
| Janelas | 60/90/120 | 30/60/90 por mês de entrada |
| Comanda sem serviço (só produto ou sem itens) | conta como visita | não conta (como `desempenhoSalao.js`) |
| Maturação | por cliente | por cliente no denominador, taxa retida até a coorte fechar |
| Início do histórico | implícito | declarado em `cobertura.desde` |
| Ausentes > 45 dias | não existe | contagem agregada |

## Limites
- Status são os atuais: um corte passado não reconstrói a agenda daquele dia.
- `desde`, `historicoCompleto`, `truncado` e `agendaFuturaCarregada` são declarações do chamador; o motor não as verifica. Quem promover precisa definir de onde vêm.
- Cliente antigo sem registro anterior a `desde` entra como primeiro registrado, sobretudo nos primeiros meses.
- Atendimento sem cliente não entra; `semCliente` conta registros (agendamento e comanda podem ser o mesmo atendimento, não somar) nos 365 dias. Isso pode inflar "não voltou" e "ausente".
- Comanda fechada sem nenhum item não é visita; `comandasSemItens` > 0 indica possível falha na carga dos itens.
- Cadastro duplicado infla "novo" e "não voltou".
- Origem do cliente: `indisponivel` (não há coluna).

## Prova
```bash
node --test labs/clientes-leitura/metricas.test.cjs
```
- 25 testes, fixtures sintéticas, Node 22. `tests/clientes-leitura-lab.test.mjs` os leva ao `npm run test:architecture`, que o CI oficial executa no job "Gates offline".
- Controle negativo dirigido (mutar, ver falhar, restaurar): 45d inclusivo → A01; 365d inclusivo → A02; dia N exclusivo → C01, P01; sem censura → C02; ignorar truncamento → C06; sem guarda de empresa → T01; comanda de produto como visita → A04; primeiro registrado como novo → C08; cobertura curta aceita → C07; unidade ignorada → U01.
- **Gaps:** sem banco, `memoryBackend`, RBAC em execução (não há rota) ou dado real.

## Rollback
`git revert` do commit, ou remover `labs/clientes-leitura/` e `tests/clientes-leitura-lab.test.mjs`.

## Promoção (exige autorização)
1. Fim do congelamento ou exceção do Owner, e decisão D-xxx sobre janela 30 e "ausente".
2. Mover para `backend/src/engines/insights/`, gate em `backend/tests/` registrado em `test:offline` e `test:gate`.
3. Rota `painel:financeiro`, tenant de `req.auth.empresa_id`, uma leitura por conjunto (sem consulta por cliente), paginada até o fim, que declare `truncado`. Usuário restrito a unidade não recebe o agregado da empresa.
