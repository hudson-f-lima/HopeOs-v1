# SPEC — Saída App Barber v5: contratos e preparação sem migration

Estado: **SPEC de implementação; 045 (D-140, 14/12) e 046 (D-141, 22/12) integradas e aplicadas em produção; 048 (Pacotes) e 049 (Contas a Pagar) DRAFT ONLY.** Base auditada: `origin/main@6efb412c473f0694f5de1a1f00321f51d8aea7bb`. As escolhas operacionais do blueprint são preservadas; formalização documental não reabre escolhas do Owner.

## 1. Estado e autoridade

> Os itens abaixo descrevem a base auditada de 13/12. Atualização de 26/12: PRs #199, #202, #205, #206, #207 e #210 integrados. Estado vigente em [PROJECT_STATE](../PROJECT_STATE.md#estado-atual-e-retomada).

- D-137 está em `docs/DECISIONS.md`. D-138/D-139 aparecem como propostas DRAFT nos PRDs; D-140 registra a preparação da 045 em PR draft, sem autorizar merge ou aplicação remota.
- Na base auditada, o lock terminava em 044. A preparação D-140 acrescenta a 045 localmente; aplicação remota não verificada. Nenhuma enumeração nova pode ser usada em produção antes da promoção correspondente.
- O gate D-137 padrão constata divergência conhecida. O alvo executável usa `D137_ENFORCE_PARITY=1`; passar o modo padrão não libera pagamento ou cutover.
- PR #199 está aberto em draft no snapshot. Seu código não integra esta base por aprovação ou CI verde isolados.
- Evidências de produção são distintas de código integrado, CI, testes em memória e relatório de prontidão.

Fontes do snapshot: `supabase/migrations/038_flow_outbox_foundation.sql:105–150`, `041_ecossistema_financeiro_contas.sql:93–117`, `backend/tests/d137-paridade-saldo-equipe.test.js:182–197`, `docs/DECISIONS.md:2604–2616`.

## 2. Fatia 0 autorizada agora — preparação sem DDL

Entregável: `scripts/check-saida-readiness.mjs`, coberto por `tests/saida-readiness.test.mjs` no agregado de arquitetura da raiz. O verificador é **somente leitura** e não implementa pagamento, estorno financeiro, backfill, deploy, cutover ou autenticação de produção.

Contrato:

1. Ler o lock e os artefatos locais de preparação. Diferenciar presença de migration no repositório de aplicação real no banco.
2. Sem 045, retornar `BLOQUEADO` para a preparação do pagamento M16. Não criar aliases de `payout` em `bonus` ou `partner_quota` para contornar o CHECK publicado.
3. `--check-parity` executa o gate D-137 com `D137_ENFORCE_PARITY=1`, captura o resultado e apresenta classificação sanitizada. O erro conhecido de paridade não pode ser convertido em sucesso por usar o modo diagnóstico padrão.
4. Nunca emitir `APTO` para produção, nunca liberar pagamentos e nunca inferir autorização do Owner de um exit code. Quando faltar evidência remota, declarar `DESCONHECIDO`; sucesso em uma verificação local não remove essa lacuna.
5. Saída identifica o snapshot com `{commit_base, arvore}`; `arvore` informa `LIMPA` ou `ALTERADA`. Distinguir verificações feitas, pendentes e bloqueios. Mesmo se as verificações locais passarem, uma árvore alterada impede associar essa prova integralmente ao commit: um resultado que seria `PARCIAL` passa a `DESCONHECIDO`. Bloqueios comprovados continuam explícitos. Logs não incluem linhas de clientes, tokens, cabeçalhos, credenciais ou saída bruta do processo filho.
6. Não consultar banco remoto, carregar dump, abrir servidor de produção, aplicar SQL ou modificar arquivos do repositório durante a execução. Eventual consulta de Git local é somente leitura.

Gates mínimos da fatia: 045 ausente bloqueia; paridade forçada falha permanece bloqueada; evidência remota ausente não recebe aprovação; execução não altera schema/lock; erro de processo ou dependência é desconhecido/erro explícito; controle negativo mostra que confundir gate diagnóstico com paridade seria detectado.

## 3. Contratos transversais dos próximos PRs

### 3.1 Escopo e acesso

`empresa_id` vem exclusivamente da sessão autenticada. `unidade_id` operacional deve pertencer à empresa e às unidades autorizadas do requisitante. IDs enviados no body/query selecionam um recurso, não conferem autoridade. Validar todas as FKs no mesmo escopo; nunca aceitar lote de outra unidade ou profissional de outra empresa.

- Leitura própria de ganhos: profissional recebe somente sua linha/extrato. Gestão financeira obedece `ganhos:ver`/`painel:financeiro` conforme a rota existente.
- Vale, pagamento, reversão e fechamento: `comissoes:pagar`, ator humano identificado e trava `financeiro:proprio` preservada. Sem permissão, API responde 403 antes de devolver informação restrita ou gravar.
- RLS e privilégios devem ser testados em banco real para tabelas novas; mocks não constituem prova de isolamento em produção.
- Leitura de preparação não muda conta, saldo ou lote. Abertura de drawer e preview não executam comandos financeiros.

### 3.2 Dinheiro e tempo

No banco, valores monetários são `bigint`; na aplicação financeira, trabalhar com inteiros exatos/BigInt e serializar centavos como strings decimais em JSON. Não converter um saldo arbitrário para `Number` sem limite seguro explícito. Frontend apenas formata valores oficiais; não recalcula comissão, cotas, receita ou passivo.

Períodos comerciais são datas civis em `APP_TIMEZONE`, com início/fim inclusivos declarados. Instantes de pagamento são `timestamptz`; a data de caixa deriva do instante real e do fuso aplicado, não da competência do lote. A comparação de intervalos inclui ambas as extremidades: semanas que compartilham um mesmo dia se sobrepõem.

### 3.3 Idempotência, concorrência e compensação

Uma chave idempotente identifica um comando lógico e o mesmo payload canônico. Replay devolve os mesmos IDs e valores, sem nova movimentação; chave reutilizada com payload/escopo diferente retorna conflito. Chaves duráveis devem ser namespaced para evitar colisão entre operações/empresas, respeitando os UNIQUE globais já publicados.

A validação final acontece dentro da mesma transação que grava. Toda disputa do mesmo profissional/unidade precisa de serialização no banco antes de ler o saldo autoritativo. `SUM(net_cents)` deve ser relido sob essa proteção; snapshot cacheado de conta não substitui o ledger. Não implementar apenas um mutex por processo da API: Cloud Run pode ter processos ou instâncias distintos.

Todos os efeitos de um comando financeiro confirmam juntos ou nenhum confirma. Em memória, a unidade de trabalho deve reproduzir atomicidade e exclusão de concorrência; não compartilhar estado parcial após erro. Reversão é outro comando idempotente e compensatório, com referência ao original, ator e motivo. Nunca apagar ou editar um lançamento histórico para corrigir valor.

## 4. M16 — pagamento da equipe (045 / D-140; serviço futuro)

### 4.1 Evolução de schema preparada para revisão

Na 045 autorizada para preparação em draft: ampliar classificação com `payout`, `payout_reversal`, `opening_balance` e `tip_reversal`; acrescentar campos de pagamento e referência ao caixa no lote; permitir estado terminal `reversed`. Migrations 001–044 e seus hashes permanecem imutáveis.

`uq_payout_per_batch` protege um payout lógico por lote. `uq_active_settlement_batch_period` protege a repetição do mesmo período ativo, mas **não** impede intervalos diferentes que se cruzam. A 045 deve também garantir não-sobreposição por empresa/unidade/profissional, por exclusão de intervalos ou serialização transacional equivalente comprovada no PostgreSQL. Uma consulta de overlap sem trava não atende o contrato.

`uq_opening_balance_per_account` garante um único `opening_balance` por conta empresa/unidade/profissional, materializando a regra de persistir a abertura uma vez (§4.3).

A D-140 registra que o contrato `tip_reversal` do blueprint sucede a proposta anterior de D-137 (`tip_exempt` negativo), preservando referência ao lançamento original e conciliação. Não introduzir a classificação nova no código antes do schema correspondente.

### 4.2 Serviço único e transação

Rotas planejadas: `POST /contas/equipe/:id/pagamentos` e `POST /contas/equipe/pagamentos`. Ambas chamam a mesma função de domínio com uma lista de profissionais. A confirmação em lote tem atomicidade **tudo ou nada** como escolha técnica desta SPEC; a prévia deve mostrar exceções antes da confirmação. Não marcar toda a equipe como paga após sucesso parcial.

Sequência da confirmação:

1. Autorizar ator, escopo e própria remuneração; validar período e payload idempotente.
2. Adquirir proteção transacional dos profissionais em ordem determinística para reduzir deadlocks.
3. Revalidar idempotência, lotes ativos e intervalos. Reler saldo em `SUM(professional_wallet_ledger.net_cents)` no escopo.
4. Calcular o valor oficial do lote; exigir valor positivo, sem período cruzado e sem exceder saldo disponível. Não aumentar silenciosamente o valor que o usuário revisou: se o plano exibido mudar, retornar conflito e pedir revisão.
5. Criar payout com `net_cents` negativo no ledger profissional e saída de caixa com valor não negativo e `direction=outflow` no `cash_flow_ledger`, com vínculos auditáveis ao lote, na mesma transação. O sinal do caixa é representado pela direção; não gravar valor negativo em coluna que exige não negativo. Gravar `paid_at`, `paid_by_user_id`, `cash_flow_entry_id` e estado pago.
6. Responder somente após commit, incluindo IDs persistidos. Falha de caixa, constraint ou processo não deixa payout isolado.

Uma resposta perdida depois do commit deve ser recuperada por replay idempotente. Nunca repetir o comando com uma nova chave automaticamente para “resolver” timeout.

Estorno permitido uma vez por pagamento: `payout_reversal` com `net_cents` positivo, entrada inversa de caixa com valor não negativo e `direction=inflow`, e transição do lote a `reversed`, na mesma transação. Motivo/ator obrigatórios. O re-pagamento cria outro lote e outra chave; nunca reabre o lote revertido ou reutiliza seu payout.

### 4.3 Corte D-137 e assinatura

Antes da ativação operacional dos pagamentos:

- Identificar um instante de corte consistente e impedir corrida entre fotografia, backfill e novos fechamentos. Preservar o dual-write aprovado enquanto leitores legados ainda existirem.
- Calcular `opening_balance = legado − ledger` somente após comprovar a atribuição do saldo legado à unidade, incluindo a regra oficial de comissão de assinatura liberada. Um saldo legado empresarial nunca pode ser repetido integralmente em 413 e 419. Se o legado não identificar a unidade, bloquear o backfill até reconciliação documentada e homologada pelo Owner; não inferir alocação por escala atual, unidade selecionada ou rateio arbitrário. A soma das aberturas locais por profissional deve ser igual à diferença global comprovada entre o legado empresarial reconciliado e o ledger agregado das unidades; cada alocação deve ter evidência de origem. Persistir uma vez com chave determinística e fotografia do corte. Não somar o legado inteiro novamente.
- Inserir comissão de assinatura idempotente por `subscription_cycle`, somente quando liberada pelo motor oficial. Não substituir cotaParte.js ou inventar critério novo de liberação.
- Migrar os quatro leitores para a mesma fonte e tornar paridade obrigatória no CI. A fixture atual de divergência não pode continuar como o aceite definitivo.
- Antes de cessar `comando_gorjetas`, implementar `tip_reversal`, provar estorno de comanda com a FK 009 e preservar a referência histórica exigida. Descontinuar o POST legado com 410 no mesmo PR da troca definitiva, sem apagar histórico de leitura.

A implantação de rotas em PR anterior ao backfill não significa liberação para uso real. A ativação depende da conclusão desse corte e dos gates financeiros.

### 4.4 UX e prova

“Pagar a equipe” reutiliza HopeDateCalendar, período de semana fechada pré-selecionado e unidade sempre visível. Exceções ficam no topo. Meta de interação em caminho válido: pessoa → Pagar → Confirmar (até 3 toques); equipe → Selecionar todos → Revisar → Pagar → Confirmar (até 4). Contar desde a tela pronta até confirmação do servidor; correção de cadastro/exceções é cenário separado, também medido, sem esconder etapas no benchmark.

Não confirmar pagamento offline nem enviar fila financeira automaticamente depois de reconectar. Drawer mostra composição oficial, valor revisado e saldo. Após venda, estorno ou retorno à aba, revalidar; leitura em cache nunca autoriza escrita.

## 5. M29 — Contas a Pagar (049 futura; era 046 até 22/12/2026, número que passou ao checkout pela D-141)

Dados globais por empresa: grupos/categorias e fornecedores. Dados operacionais por unidade: contas, séries e baixas. `contas_pagar.unidade_id = NULL` significa **alocação Geral**, não autorização irrestrita e não unidade inexistente.

O caixa atual exige `unidade_id NOT NULL`. Separar, no contrato futuro, **unidade de alocação da despesa** de **unidade/conta pagadora real**. Toda baixa deve indicar uma origem de pagamento autorizada, mesmo com despesa Geral, e relacionar exatamente uma saída de caixa. A decisão de banco único/separado deve ser consolidada antes do PR 7; não alterar 038 para acomodar o Geral.

Baixa suporta desconto, juros e motivo; quantia paga deriva de principal, desconto e acréscimos oficiais. Status pago deriva das baixas válidas, não de checkbox persistido sem lançamento. Estorno da baixa gera compensação de caixa, sem apagar original. Conta `a_confirmar` fica fora dos totais fechados e deve aparecer separada para conferência. A2 é adiantamento transitório e fica fora da despesa/DRE.

Recorrência financeira deve ser separada do contrato do `RecorrenciaEngine` já usado pela agenda. A prévia de seis parcelas não grava nada; “último dia útil” exige calendário definido. Como detalhe técnico proposto, considerar segunda–sexta e calendário de feriados versionado por jurisdição; sem calendário aplicável, marcar prévia não validada, sem declarar “dia útil” certificado. Antes do PR financeiro, conferir o calendário efetivamente usado pela Pró-Beleza.

Fornecedor digitado livre deve ser resolvido/criado na mesma operação autorizada, por empresa, com deduplicação normalizada e tratamento de concorrência. Categorias obrigatórias seguem o plano aprovado; não criar fallback “Sem categoria”. Alerta ±20% precisa de base comparável definida e identificada; sem histórico, “Sem base”. Reclassificação após baixa produz evento de auditoria sem reescrever caixa.

## 6. M30 — Pacotes flexíveis (048 futura; era 047 até 22/12/2026, número que passou a `LEITURA_DIRETA_E_INDICES_047_DRAFT.md`)

O modelo é empresarial; a venda é da unidade e contém cópia imutável do modelo/preço/regras. Entrada pela venda gera caixa e obrigação; receita operacional nasce no consumo. O ledger de sessões é append-only e distingue concessão `+n`, consumo `-1`, transferência, expiração e reversão, com referências e chaves idempotentes.

Na venda com sinal, a parcela recebida movimenta caixa e a diferença vira dívida no bucket `debt_ledger` do `client_wallet_ledger`. Esse nome é um bucket, não tabela separada. A leitura atual de fiado usa saldo no cliente por empresa; a implementação deve reconciliar esse saldo global atomica e idempotentemente ou migrar os leitores para fonte única antes de ativar o fluxo. Crédito/cashback e sessões permanecem isolados por unidade conforme os contratos de origem.

Preço acima da soma avulsa vigente exige motivo confirmado, sem “corrigir” preço silenciosamente. O checkout reconhece o valor da sessão e a comissão oficial, aplica forma `pacote`, e apresenta R$ 0,00 recebido quando não há outro pagamento. Não representar consumo por Dinheiro ou somar novamente a venda à receita. Última sessão disputada em dois checkouts deve produzir exatamente um consumo confirmado; cancelamento/estorno libera a sessão por compensação, respeitando a política do pacote.

**Trava de paridade (aceite antes de promover 048):** agenda, comanda, saldo/extrato de sessões e histórico devem refletir os mesmos vínculos e estados confirmados pela fonte canônica do pacote, no escopo autorizado. Rascunho/sugestão não equivale a consumo; enquanto não houver confirmação, mostrar estado pendente ou indisponível, sem apresentar saldo ou cobertura como efetivados. Depois de confirmar, trocar ou remover cobertura conforme as regras autorizadas, ou estornar, invalidar projeções defasadas e reler os vínculos e o saldo da fonte, sem reescrever o histórico original. Não somar a venda ao faturamento do consumo nem representar sessão coberta em Dinheiro.

Provas obrigatórias em ambiente isolado, com registros sintéticos:

- **Paridade em dois aparelhos:** revisar e confirmar a cobertura em A, reler agenda/comanda/extrato em B e após recarregar A; comparar IDs de venda, sessão e atendimento/item, saldo e estado. Trocar/remover cobertura antes do fechamento não consome sessão; depois da confirmação não permitir que projeção antiga seja exibida como atual.
- **Resposta perdida e disputa:** simular perda de resposta após confirmação, recuperar a tentativa pela mesma chave e recarregar ambas as sessões; comprovar um único consumo, uma única comissão e reconhecimento por sessão, com o mesmo resultado persistido. Disputar a última sessão em dois aparelhos: exatamente um consumo confirmado, outro sem efeito; conferir registros persistidos, saldo e projeções, não somente HTTP.
- **Cancelamento/estorno:** repetir a compensação autorizada com a mesma chave; conferir saldo, histórico, agenda, comanda e financeiro em A/B. Preservar evento original e referência da compensação, sem dupla restituição de sessão ou dupla reversão financeira.
- **Fonte ausente/defasada:** antes de 048, ou sem leitura canônica disponível no escopo e período, manter `null` com motivo, sem inventar zero, cobertura, saldo ou receita. Com dado válido, reler e comparar com a fonte; zero confirmado é distinto de indisponível. Injetar resposta antiga/retorno tardio como controle negativo para que o teste detecte divergência de projeções.

Pendentes do Owner antes do PR 11: destino das sessões vencidas e equivalência de serviços. Não assumir expiração como receita nem carteira automaticamente. Antes da carga inicial, reconciliar inventário App Barber 1:1 e fixar o instante de abertura para impedir consumo duplicado entre sistemas.

## 7. DRE Competência × Caixa (PR 13, sem nova DDL)

Motor puro, somente leitura, com entradas previamente filtradas por empresa/unidade e alocação Geral. Entregar duas bases separadas, IDs de origem em cada célula e ponte temporal explicada. Comissão reconhecida e repasse pago em meses diferentes devem aparecer nas bases corretas; gorjeta isenta não é receita do salão.

Excluir do resultado vales A2, recebimento de carteira e venda de pacote ainda não consumida. Não confundir exclusão da DRE com ausência do fluxo de caixa: o dinheiro recebido existe e precisa ser reconciliável. Exportar as mesmas linhas/valores do relatório exibido, com escopo, período e versão de regra. Remover o aviso de ausência de pacotes apenas quando a fonte 048 e seus leitores estiverem operacionais.

## 8. Gates de aceitação por ambiente

| Gate | Evidência exigida | Bloqueio |
|---|---|---|
| Fatia 0 | testes da CLI, modo D137 forçado, controle negativo, zero escrita/DDL e saída sanitizada | ausência da 045 e paridade não atingida continuam visíveis |
| 045 | lock/up/down novos, rollback com guarda de dados, RLS/FKs, PG16 no runner oficial; compatibilidade real PG17 antes de promoção remota | hash ou histórico publicado alterado; rollback destrutivo |
| Concorrência M16 | duas sessões independentes para mesmo lote; períodos cruzados; individual × equipe; replay após commit; falha entre payout/caixa; duas reversões | mais de um efeito lógico ou saldo indevidamente negativo |
| Paridade D-137 | quatro leitores, assinatura, gorjeta/estorno, saldo de abertura, múltiplas unidades e inativo com saldo | qualquer diferença em centavos, inclusive quando CI diagnóstico passa |
| 049 | 12 meses do último dia útil, feriado e mudança de ano; 7 recorrentes; Geral pago por origem autorizada; desconto/juros/estorno; duplicidade de fornecedor e baixa | caixa sem vínculo 1:1, A2 como despesa ou `a_confirmar` incluído em fechado |
| 048 | inventário 1:1, sinal/dívida, última sessão concorrente, consumo/estorno, trava de preço, nenhuma sessão em Dinheiro e paridade multiaparelho/retry/fonte indisponível (§6) | receita antecipada, dupla comissão, saldo de sessões negativo ou divergência entre fonte e projeções |
| DRE | mês completo, origem por célula, ponte competência/caixa, exportação idêntica e Geral sem duplicação | diferença da conferência manual |
| E4 | restore-check do backup real, eliminação do aberto, hash da cópia SP, Red Team IAM/rota/CORS, doctor e smoke --pwa, uma rodada sem lembrete duplo | Scheduler e Render ativos simultaneamente sem prova de unicidade |
| Cutover | 30 dias contínuos, quatro sábados com R$ 0,00 de diferença e nenhuma cobrança dupla de assinatura | CI/merge isolados usados como substituto de prova operacional |

Concurrency gates devem conferir linhas persistidas, relações e totais, não só HTTP 200. Controles negativos devem retirar a trava/idempotência no ambiente de teste e demonstrar que o detector falha. Logs de produção nunca carregam PII no repositório; registrar contagens, hashes e evidências minimizadas.

## 9. Limites desta SPEC

Não há autorização operacional implícita para aplicar 045, 048 ou 049, executar abertura de saldo, pagar equipe, alterar agendador, DNS, bucket ou apiBase. O início autorizado sem migration entrega preparação executável; E4 e DDL seguem seus atos concretos de liberação. M06, mensageria comercial, novos gateways, bônus e Opção C permanecem fora desta fatia. O corte não ganha status pronto até os gates do ambiente correspondente serem comprovados.
