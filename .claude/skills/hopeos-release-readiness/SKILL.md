---
name: hopeos-release-readiness
description: Preparar e revisar a saída do App Barber no HopeOs, separando evidência local, contrato financeiro e liberação de produção. Usar em readiness, PRs M16/M29/M30 e planejamento do corte; não executa migrations nem autoriza pagamentos.
---

# HopeOs — readiness da saída do App Barber

Transforme o blueprint em entregas verificáveis sem confundir código integrado com operação aprovada. Esta habilidade orienta a revisão; não concede autorização operacional e não altera AGENTS.md.

## Acionamento e limites
- Ler o contexto do pedido e AGENTS.md uma vez. No máximo uma skill carregada por tarefa; não encadear skills automaticamente. Referências do domínio podem ser consultadas por trechos.
- Reutilizar os contratos publicados. D-137 e D-140 estão registradas em DECISIONS.md (migration `045` aplicada; isso não libera pagamento). D-138/D-139 são propostas DRAFT. Conferir os IDs na ponta atual antes de registrar decisões futuras.
- Autorizações já concedidas pelo Owner persistem para o respectivo escopo. Não pedir novamente por procedimento. Se a autorização não cobre SQL, deploy, dados reais ou corte, preparar resultado revisável e deixar essa operação pendente.
- Sem autorização específica, não aplicar schema, restaurar backup real, ativar Scheduler, desligar Render, mudar apiBase/CSP de produção, emitir pagamento ou enviar mensagens.
- Não abrir nova frente para SaaS, mensageria, gateway, bônus ou CRM congelados. Delegar apenas quando o pedido ou instrução aplicável autorizar, com responsabilidade por arquivo e sem colisão de edições.

## Antes de concluir qualquer gate
1. Fixar SHA, branch e comando. Ler por `rg -n` e `sed -n` de até 80 linhas; estado e handoff pertencem a docs/PROJECT_STATE.md.
2. Identificar fonte: código/SQL versionado, teste sintético, evidência operacional datada ou medição real. Uma observação não substitui outra.
3. Classificar: REAL, PARCIAL, MOCKADO, BLOQUEADO ou DESCONHECIDO. Usar CONTRADITÓRIO quando o documento divergir do código; explicar a divergência com referência.
4. Preservar stdout/stderr completo em log privado e capturar exit code antes de resumir. Nunca imprimir env, tokens, cookies, PII ou conteúdo de backups.
5. Executar controle negativo dirigido para mudança funcional. Falha de infraestrutura ou evidência ausente não recebe PASS. Não repetir tentativas sem progresso; aplicar os limites de AGENTS.md.

## Contrato financeiro e escopo
- `empresa_id`: catálogo/CRM, memberships, metas e fiado/limite atuais. `unidade_id`: operação, carteiras/lotes profissionais, créditos/lotes B2C e movimentos locais. Escopo da rota vem de req.auth, nunca do body/query como autoridade.
- Saldo-alvo M16 é `SUM(net_cents)` do professional_wallet_ledger, por empresa/unidade/profissional, em centavos inteiros. Não somar fontes legadas com o ledger nem inventar saldo de abertura.
- O gate `d137-paridade-saldo-equipe.test.js` exige por padrão que os quatro leitores devolvam o saldo do ledger (PR 5, #207). Falha nele é regressão, não autorização para alterar saldos. A fixture não comprova o saldo do ambiente publicado.
- Novos pagamentos dependem de schema e contrato próprios, atomicidade com cash_flow_ledger, idempotência, saldo sob trava, proteção contra sobreposição e estorno compensatório. Não simular essas garantias em memória como prova do Postgres.
- `debt_ledger` é bucket de client_wallet_ledger. O fiado exibido atualmente vem de clientes por empresa; novo débito de pacote exige reconciliação explícita dessa fonte.
- `unidade_id NULL = Geral` em AP futuro não equivale a permissão para inserir NULL no cash_flow_ledger atual. Distinguir alocação da despesa e unidade/conta pagadora.
- Preservar cotaParte.js, FinanceEngine.js, CaixaEngine.js e EstornoEngine.js. Ledgers append-only; correções por compensação, nunca reescrita.

## Portões de liberação
| Portão | Evidência mínima | O que não prova |
|---|---|---|
| Local sem DDL | testes determinísticos, controles negativos, arquitetura/inventário, diff protegido | produção pronta, SQL aplicado ou saldo real correto |
| Schema futuro | autorização Owner já conferida, decisão canônica, migration nova + rollback + lock, ciclo SQL e concorrência | que o banco remoto recebeu a migration |
| E4 | backup cifrado guardado e restauração conferida; Red Team IAM/CORS/rota; doctor/smoke adequados | que um smoke sem PWA cobre a PWA |
| Operação M16 | abertura reconciliada, assinatura no ledger, paridade obrigatória, legado encerrado na etapa prevista | que aprovação de lote já é pagamento realizado |
| Cutover | 30 dias e quatro sábados com R$ 0,00 de diferença, sem cobrança/lembrete duplo | garantia jurídica ou financeira genérica |

## Publicação
Trabalhar em branch efêmera de origin/main, commit atômico, árvore limpa, push e PR draft. Nunca commitar/push direto na main; merge somente no escopo autorizado. Relatar fontes, SHA, comandos, exit codes, limitações e próxima entrega. Benchmark deve citar fonte primária e separar observação de analogia e recomendação; custo estimado e teste sintético não viram métricas de produção.
