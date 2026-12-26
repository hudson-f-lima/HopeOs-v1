# HOPE-CLIENTES-LEITURA-LAB-01 — coortes 30/60/90 e frequentes ausentes

**Status:** laboratório local. Não é runtime: sem rota, UI, SQL ou regra financeira; nenhum arquivo do produto importa esta pasta. Base `origin/main@0985728`.

**Por que fora de `backend/src`:** o M28.2 está `BLOQUEADO` pelo congelamento P1 e o D-028 fixa as janelas 60/90/120. `computePiloto` e `GET /relatorios/piloto` não mudaram.

## Contrato
`computeClientesLeitura({ empresaId, agendamentos, comandos, comandoItens, hoje, cobertura })`

| Entrada | Regra |
|---|---|
| linhas | todas com `empresa_id === empresaId`; uma linha divergente derruba a leitura |
| datas | `data` civil `AAAA-MM-DD`; sem fallback para `created_at` |
| `hoje` | injetado pelo chamador, no fuso da empresa |
| `cobertura.desde` | 1º dia comprovado do histórico; ausente = coortes `indisponivel`, ausentes `parcial` |
| `cobertura.truncado` | precisa ser `false`; qualquer outro valor = tudo `indisponivel` |
| `cobertura.agendaFuturaCarregada` | `true` para separar quem tem agenda; senão `null` |

## Definições
- **Visita:** cliente x dia; agendamento `concluido`/`fechado` ou comanda fechada com item de serviço (`atendimentosDe`). Estorno não desfaz visita (D-070).
- **Coorte:** mês civil da 1ª visita observada, a partir de `desde`. Retorno em N = outra visita em (1ª, 1ª+N].
- **Censura:** `taxa` só quando último dia do mês + N <= hoje. Antes disso: `estado: aberta`, `taxa: null`. `elegiveis` é o denominador; `emMaturacao` fica fora.
- **Zero x ausente:** `0` é medido; `null` é sem denominador, aberto ou indisponível.
- **Frequente:** >= 3 dias de visita em (hoje-365, hoje].
- **Ausente:** frequente com última visita há mais de 45 dias. Agenda futura não exclui; vem em `comAgendaFutura` / `semAgendaFutura`.
- **Agenda futura:** data >= hoje com status `agendado`, `confirmado`, `aguardando` ou `em_atendimento`.

## Delta se for promovido
| Ponto | Hoje (`piloto.js`) | Laboratório |
|---|---|---|
| Janelas | 60/90/120 | 30/60/90 por mês de entrada |
| Comanda só de produto | conta como visita | não conta (como `desempenhoSalao.js`) |
| Maturação | por cliente | por cliente no denominador, taxa retida até a coorte fechar |
| Início do histórico | implícito | declarado em `cobertura.desde` |
| Ausentes > 45 dias | não existe | contagem agregada |

A SPEC do PR #270 propõe "ausente" com >= 1 visita e sem agendamento futuro; este laboratório segue o pedido do Owner (>= 3, agenda separada). Alinhar a SPEC antes de promover.

## Limites
- `desde`, `truncado` e `agendaFuturaCarregada` são declarações do chamador; o motor não as verifica. Quem promover precisa definir de onde vêm.
- Cliente antigo sem registro anterior a `desde` aparece como novo, sobretudo nos primeiros meses.
- Atendimento sem cliente não entra; `semCliente` conta registros (agendamento e comanda podem ser o mesmo atendimento, não somar) nos 365 dias. Isso pode inflar "não voltou" e "ausente".
- Cadastro duplicado infla "novo" e "não voltou".
- Origem do cliente: `indisponivel` (não há coluna).

## Prova
```bash
node --test labs/clientes-leitura/metricas.test.cjs
```
- 17 testes, fixtures sintéticas, Node 22.
- Controle negativo dirigido (mutar, ver falhar, restaurar): 45d inclusivo → A01; 365d inclusivo → A02; dia N exclusivo → C01, P01; sem censura → C02; ignorar truncamento → C06; sem guarda de empresa → T01; comanda de produto como visita → A04.
- **Gaps:** fora do CI (nenhum runner inclui `labs/`); sem banco, `memoryBackend` ou dado real.

## Rollback
`git revert` do commit, ou remover `labs/clientes-leitura/`. Nada mais referencia a pasta.

## Promoção (exige autorização)
1. Fim do congelamento ou exceção do Owner, e decisão D-xxx sobre janela 30 e "ausente".
2. Mover para `backend/src/engines/insights/`, gate em `backend/tests/` registrado em `test:offline` e `test:gate`.
3. Rota `painel:financeiro`, tenant de `req.auth.empresa_id`, leitura paginada completa que declare `truncado`.
