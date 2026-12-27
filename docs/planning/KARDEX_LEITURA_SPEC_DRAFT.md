# HOPE-KARDEX-01: Kardex de leitura por produto (SPEC DRAFT)

**Status: proposta. Nenhuma rota, tela, SQL ou regra ativa.** Detalha a §3 de [ANALITICO_PENDENCIAS_SPEC_DRAFT.md](ANALITICO_PENDENCIAS_SPEC_DRAFT.md). Base: `663cd3c`.

## Hoje
- Ledger: `produto_estoque_movimentos` (001; `devolucao` na 009; autoria na 007; imutável na 009; índice `(empresa_id, produto_id, created_at)`). Gravam: `checkout_close` (venda), `produto_estoque_ajuste` (entrada/ajuste/perda), `produto_criar_com_estoque` (entrada) e o estorno (devolução).
- Kardex: não existe. `GET /snapshot` (`painel:financeiro`) devolve os movimentos crus da empresa toda, sem filtro por produto, ordem, página ou conferência de saldo; o JS do Business não o consome.

## Contrato proposto
`GET /api/produtos/:id/estoque/movimentos?limite=50&cursor=…`

| Item | Regra |
|---|---|
| Autorização | `authorize('estoque:ajustar')`, a permissão de estoque vigente (gestão). |
| Escopo | Empresa só de `req.auth`; `:id` UUID e produto da empresa, senão 404 `PRODUCT_NOT_FOUND`. O ledger não tem unidade: estoque é da empresa. |
| Ordem | `created_at` crescente; no mesmo instante, a cadeia de saldo (a cabeça primeiro; entre cabeças, a que continua o saldo); por fim `id`. |
| Página | `limite` 1–100 (padrão 50). `corte` fixado na 1ª página; cursor opaco `{corte, último id}`; inválido = 422 `INVALID_CURSOR`. |
| Continuidade | `inicial` (saldo de abertura pode não ser zero), `ok` ou `quebra` + `saldoEsperado`. Nada é corrigido. |
| Conferência | `saldoConfere`: posterior − anterior = sinal do tipo × quantidade. |
| Custo | `custoUnitarioCentavos` inteiro > 0; ausente, zero ou negativo = `null`. |
| Vínculo | Devolução é lançamento próprio, com `comandoId` e `comandoItemId`. |
| Falha | Lançamento sem data legível = erro `STOCK_LEDGER_UNREADABLE`, nunca omissão. |
| Escrita | Nenhuma. |

Resposta: `{ corte, proximoCursor, itens: [{ id, criadoEm, tipo, quantidade, saldoAnterior, saldoPosterior, continuidade, saldoEsperado?, saldoConfere, custoUnitarioCentavos, comandoId, comandoItemId, motivo }] }`.

Referência executável: `labs/kardex-leitura/` (fixtures sintéticas; roda no `npm test`). Não é o motor de produção.

## Limites (o dado atual não resolve)
1. `created_at` é o início da transação, não a ordem de gravação do saldo. Vendas concorrentes podem aparecer como `quebra` sem perda real: a tela deve dizer "descontinuidade na ordem registrada".
2. O `corte` não é foto do banco: transação confirmada depois da 1ª página, com `created_at` anterior, pode ficar fora das páginas seguintes. O relógio da API (`corte`) e o do banco (`created_at`) também podem divergir.
3. A devolução não guarda o id do estorno. `comanda_estornos` e o movimento nascem na mesma transação, com o mesmo `created_at` por padrão, então `(empresa, comanda, created_at)` o identifica na prática; nenhuma constraint garante. O contrato proposto entrega só o vínculo gravado (comanda e item).
4. Cada página lê o histórico inteiro do produto para encadear saldos.

Resolver 1 e 2 exige coluna de sequência: migration, fora deste contrato. Expor `estornoId` pela correlação do item 3 não exige migration, mas é decisão à parte.

## Antes da rota
- Paridade do `memoryBackend`: ajuste e estoque inicial não gravam movimento; a venda não grava custo nem `created_at`.
- `motivo` é texto livre: `escapeHtml` em qualquer tela.

## Decisão do dono
Aprovar o contrato? Recomendação: sim, só a rota de leitura, reutilizando `estoque:ajustar`. Criar uma permissão somente de ver estoque seria regra nova.
