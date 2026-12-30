# Migrations pendentes — inventário para a campanha única

**Situação em 2026-12-27: a `047` foi aplicada em produção em 26/12 (D-143, PR #232); em 30/12 o Owner autorizou a preparação da guarda, caixa por período, pacotes flexíveis, contas a pagar, conciliação de estornos e Asaas. O merge de cada migration exige homologação específica (D-154).** Os itens abaixo são o inventário de 23/12. O Owner decidiu não criar SQL agora e reunir as
pendências numa campanha futura (D-144). Este documento lista e ordena; não contém SQL nem autoriza nada.
Última publicada: `047` (D-143).

## Forma recomendada
Uma campanha, **vários arquivos pequenos**, e não um arquivo único. Pela D-010, o merge na `main` aplica o SQL em
produção. Num arquivo só, um erro em qualquer item bloqueia todos, o rollback desfaz também o que deu certo e a
trava das tabelas dura a soma dos passos. Em arquivos separados, cada um tem rollback, gate e decisão próprios,
e ainda assim podem ser aplicados na mesma janela.

## Inventário
Os números a partir da 048 são reserva; o definitivo sai no PR.

| Ordem | Pendência | Estado do desenho | O que falta antes do SQL | Fonte |
|---|---|---|---|---|
| 1 | Fim da leitura direta das tabelas da 040 e índices de agenda e caixa (`047`) | **FEITO** em 26/12 (D-143, PR #232) | Nada | `LEITURA_DIRETA_E_INDICES_047_DRAFT.md` |
| 2 | Pacotes flexíveis (reserva histórica 048, renumerar após caixa) | Especificado, sem DDL | Destino das sessões vencidas e equivalência de serviços | `SAIDA_APPBARBER_V5_SPEC.md` §6 |
| 3 | Contas a pagar (reserva histórica 049, renumerar após caixa) | Especificado, sem DDL | Autorização | `SAIDA_APPBARBER_V5_SPEC.md` |
| 4 | Asaas como provedor | Contrato pronto; o banco recusa o valor `asaas` (CHECK em 038–040) | Sandbox, cotação, desenho da DDL e Red Team do webhook | `INTEGRACOES_FUTURAS.md` §1 e §8 |
| 5 | Fila de conciliação do estorno | Regra aprovada na D-142 | O schema não comporta fila com estado e responsável. Até lá, o cashback gasto sai do crédito restante e o que faltar fica em evento (D-148). O fiado com vários lançamentos deixou de depender da fila (D-147) | D-142, D-146, D-147 |
| 6 | Fim da gravação dupla de `comando_gorjetas` | Bloqueado (046+) | Confirmar que nenhum leitor usa o legado | `PROJECT_STATE.md`, M16 PR 5 |
| 7 | Comanda aberta e venda interna persistentes | Contrato proposto | Regras de acesso, cancelamento e preço | D-057 |
| 8 | Consentimento e opt-out de mensagens | Colunas já existem em `clientes` desde a `032` (D-116) | Fornecedor de WhatsApp ou SMS; conferir se sobra alguma necessidade de SQL (cota, inbox) | `INTEGRACOES_FUTURAS.md` §3 |
| 9 | Autocadastro de salão | Sem desenho | Decidir se vai existir; conferir se exige SQL | D-144 |
| 10 | `unidade_id` em disponibilidade e em `atendimento_criar`; rede de unidades | Direção aprovada, **bloqueado até a V1.5** | Contador, jurídico e autorização da V1.5 | D-073 |
| 11 | Guarda do fechamento de caixa: efetivar ou cancelar uma tentativa | 048 preparada, ainda não aplicada | CI, auditoria, backup e autorização de promoção; rota e tela depois do #235 | `CAIXA_GUARDA_FECHAMENTO_DRAFT.md` (D-145) |
| 12 | Caixa por período: abrir, conferir, fechar e reabrir | SQL em rascunho com prova local; desenho adotado pelo Owner em 28/12 | Autorização da migration e número; preservar a guarda do #236 para o legado e provar composição | `CAIXA_PERIODO_DRAFT.md` |

Itens menores para avaliar junto, sem prioridade: chaves estrangeiras restantes sem índice, limite de tolerância
do caixa por salão, taxa por número de parcelas, escala histórica e anamnese (dado de saúde: exige parecer jurídico).
Fontes: `PROJECT_STATE.md` §6, `DECISIONS.md` e `DESEMPENHO_MARGEM_ANALISE.md`. O estado de cada um deve ser reconferido
no schema na abertura da campanha.

## Portões da campanha
1. 046 confirmada em produção (feito em 22/12) e provada com comanda sintética vinda da agenda (feito em 26/12).
2. Backup restaurado e conferido no mesmo dia.
3. Decisões da coluna "O que falta" fechadas. Item sem decisão sai da janela, sem segurar os outros.
4. Por arquivo: decisão em `DECISIONS.md`, rollback, hash no lock, gate SQL com controle negativo, prova em PG17 e Red Team.
5. Aplicar em ordem, conferindo cada uma antes da seguinte.

## Risco de esperar (texto de 23/12, resolvido com a 047 em 26/12)
O item 1 corrige segurança: hoje qualquer papel da empresa, inclusive o profissional, pode ler quatro tabelas
(como depósitos e assinaturas de clientes) direto no banco, sem passar pelas permissões da API. A política da 040
limita ao vínculo ativo, então não há evidência de leitura entre empresas. Não depende de nenhuma feature.
Recomendação: aplicá-lo assim que for autorizado, sem aguardar o restante.
