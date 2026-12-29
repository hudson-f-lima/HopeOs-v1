# DRAFT bloqueado — estorno de estoque por baixa histórica (P1)

Base auditada: b5ff6752b7dcc5fc8640313315af5296b93dab97.

## Fato reproduzido

A decisão do estorno usa a flag de catálogo vigente, não a baixa da venda. A venda sem controle seguida de ativação cria 3 unidades no estoque (10→13); a venda controlada (10→7) seguida da desativação não restitui 1 unidade (permanece 7). Ambas fecharam venda, alteraram catálogo e estornaram por HTTP real com memória isolada. Também reproduzimos ajuste manual + outra venda, movimento original inconsistente e teto físico já esgotado.

## Contrato proposto (a homologar)

* Repor somente se pedido autoriza (total devolverEstoque ou parcial devolveEstoque), produto existe no tenant, e a baixa: único movimento venda vinculado exatamente a tenant, comanda, item, produto, quantidade original e diferença de saldos igual à quantidade.
* Movimentos entrada, perda e ajuste, estoque inicial, outra comanda/item não são evidência da baixa. Quantidade física disponível = quantidade original comprovada - soma das devoluções físicas daquele item. Pedido que não cabe integralmente não gera reposição parcial silenciosa; o campo booleano atual não representa quantidade parcial.
* O histórico financeiro limita cada estorno independentemente; uma renúncia anterior não volta no estorno total posterior. A flag vigente não muda a origem física. Alterar flag não reinicializa saldo no endpoint atual.
* Sem prova ou movimento incompleto, não gerar estoque; preservar registros e reembolso, registrar devolve_estoque=false. Em legado importado sem baixa documentada não se pode distinguir OFF de perda de evidência. A política conservadora requer homologação; eventual correção de saldo é ajuste autorizado e auditado à parte, jamais backfill presumido. Uma contagem manual posterior pode fisicamente incorporar a devolução sem vínculo ao item: não inferível; revisar discrepâncias antes de promoção.
* O retorno existente contém devolveEstoque real; nenhuma mudança de contrato de valores/comissão/custo/caixa/carteira, RBAC, RLS ou ledger. Nenhuma reescrita de movimentos históricos. Locks da comanda e da linha de produto mantidos.
* Patch JS é espelho da RPC; nunca promover sozinho. A função SQL integral é nova migration a numerar após autorização (não é migration ativa). 009 imutável. A intenção de alteração de estoque em caso legado exige aprovação.

## Provas e recuperação

- Node 24, HTTP em 127.0.0.1, fixtures fictícias: RED 14/19 (H01–H05), GREEN 19/19; regressões carteira 65/65, equipe 7/7, checkout replay 17/17. H01/H02 percorrem endpoint checkout e PATCH; H03 percorre ajuste manual real + checkout de outra comanda; H04/H05 simulam evidência histórica inconsistente/limite em memória.
- PG17 **17.12 real local** (native PostgreSQL + Node pg, TCP 127.0.0.1:55440, cluster inédito UTF8/no-locale/sem socket Unix, banco descartado após testes). Shim e 46 migrations existentes aplicados com êxito (001–047, 036 ausente). Gate `ESTORNO_ESTOQUE_HISTORICO_PG17_GATE.sql`: RED antes do DRAFT, SQLSTATE P0004 “OFF→ON inventou estoque”; segundo controle RED omitiu exclusivamente o bloco OFF para comprovar “ON flag falsa”, também P0004. Após aplicar SQL DRAFT local: gate integral GREEN (venda, ajuste, outra venda, flags, parcial, renúncia, replay, total, reembolso, custo) e gate_009 GREEN (11 blocos). Node pg executou arquivos completos, excluindo exclusivamente metacomandos psql \set e \echo; cada caso SQL terminava em rollback (RED reverteu após assert). Migrations aplicadas não foram modificadas. Concorrência dedicada, run.sh completo, plano/índice, validação cruzada de permissão e prova de restauração ficam para promoção.
- Liberação: auditoria independente, prova PG17 completa de promoção, CI/CodeQL no SHA final, backup/restauração descartável, inventário dos movimentos inconsistentes por leitura autorizada e decisão do Owner sobre legado. Sem aplicação/merge automático.
- Recuperação: rollback de versão da API sozinho não é suficiente; versão SQL e espelho devem acompanhar. DDL CREATE OR REPLACE transacional: antes do commit uma falha reverte; após promoção, função anterior pode ser restaurada por nova migration aprovada se necessário, mas volta a reproduzir P1. Preferir roll-forward corrigido. Nunca restaurar nem apagar movimentos físicos ou financeiros já lançados; discrepâncias exigem conferência e ajuste auditado. Nenhuma restauração em produção autorizada.
