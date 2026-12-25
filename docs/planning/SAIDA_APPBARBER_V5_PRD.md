# PRD — Saída do App Barber e infraestrutura SP · HopeOs® v5

**Estado:** plano executável; primeira fatia autorizada sem migration. Este documento não promove DDL, não muda decisões operacionais do Owner e não autoriza corte de produção.

**Base auditada:** `origin/main@6efb412c473f0694f5de1a1f00321f51d8aea7bb` (PR #200). Contexto: blueprint v5 fornecido pelo Owner e auditoria da mesma base. Revalidar SHA, PRs e lock antes de cada implementação.

## 1. Problema, objetivo e resultado

O salão precisa encerrar o retrabalho entre HopeOs e App Barber com uma única operação de pagamento de equipe, despesas recorrentes, pacotes e DRE auditável. A integração atual ainda tem duas fontes de saldo, lotes calculados sem o novo fluxo de pagamento e lacunas de caixa/competência. A infraestrutura SP tem homologação de desempenho documentada; produção continua no Render até E4.

Resultado de negócio: operar 30 dias corridos somente no HopeOs, com App Barber em leitura e quatro sábados de conferência com diferença de **zero centavos**. Tempo/toques são metas a provar por E2E e observação do Owner, não resultados certificados por este PRD.

## 2. Estado comprovado e limites da evidência

| Frente | Fato na base | Consequência |
|---|---|---|
| Código | #192–#198 e #200 integrados; #199 aberto em draft no snapshot auditado, com CI verde | Aprovação externa do #199 não implica integração na main |
| Banco publicado | Lock 001–035 e 037–044; 045, 048 e 049 ausentes | Nenhum fluxo pode depender desses objetos antes da promoção específica |
| D-137 | Registro canônico determina ledger único; gate padrão comprova divergência conhecida | CI verde padrão não certifica paridade alvo |
| Leituras M16 | Relatórios/ganhosLinhas usam legado; metas/alertas usam ledger | Converter leitores e validar igualdade antes da liberação operacional |
| Infra | Homologação SP documentada, Scheduler pausado, doctor desconhecido | E4 segue condicionado a evidência e autorização operacionais |
| Decisões | D-137 registrada; D-138/139 ainda aparecem DRAFT e D-140 não está registrada na base | Registrar a direção aprovada no momento da promoção; não reabrir escolha de provedor |

Referências internas: [D-137](../DECISIONS.md#d-137--ledger-m16-como-fonte-única-do-saldo-da-equipe-registro-em-2026-12-12-sem-migration-neste-pr), [lock](../../supabase/migrations.lock), [runbook SP](../RUNBOOK_CLOUD_RUN_DEPLOY.md), [backup](../RUNBOOK_BACKUP.md), [gate de paridade](../../backend/tests/d137-paridade-saldo-equipe.test.js).

O gate D-137 da base usa fixture: legado 4800 centavos versus ledger 2900. Com `D137_ENFORCE_PARITY=1`, exige igualdade. Esses valores são sintéticos e não devem ser apresentados como saldo atual de produção.

## 3. Invariantes e limites

- Branch efêmera de origin/main, PR draft, zero push/commit direto na main. Branch developer não é requisito.
- Publicadas 001–044 e respectivos rollbacks/hashes são imutáveis. DDL futura somente em promoção autorizada e decisão própria; primeira fatia não cria nem altera SQL.
- `cotaParte.js`, `FinanceEngine.js`, `CaixaEngine.js` e `EstornoEngine.js` preservados; não converter o núcleo inteiro para outro modelo aritmético nesta frente.
- Banco e novos valores de ledger em centavos inteiros bigint; transporte JSON de valores que excedam Number seguro como strings decimais. Sem cálculo financeiro autoritativo na UI.
- D-013 append-only: estorno é contrapartida referenciada; nenhuma reescrita de histórico para fazer o saldo bater.
- `empresa_id` autoriza o tenant; `unidade_id` delimita operação financeira. Body/query nunca conferem escopo. RLS, FKs compostas e RBAC são comprovados por testes negativos específicos.
- Conta SaaS, mensageria Waterfall, gateway recorrente/conciliação, CRM/merge, bônus, Cloudflare e Opção C permanecem nas fronteiras definidas pelo Owner. Cloudflare pós-saída não elimina a trava existente antes de cliente SaaS pagante.
- Tráfego real, Scheduler, segredos, banco remoto e apiBase/CSP de produção não são alterados pela entrega inicial.

## 4. Abordagem escolhida e alternativas

**Escolha técnica nesta tarefa:** começar por verificação de prontidão sem DDL e separar cada capacidade em contrato + serviço + prova + ativação. O usuário autorizou iniciar implementação sem migration; essa direção usa o backlog já fornecido.

| Alternativa | Ganho | Custo/limite | Decisão |
|---|---|---|---|
| Verificador de prontidão somente leitura | Torna bloqueios observáveis e evita confundir CI de diagnóstico com aceite | Não executa pagamento nem completa E4 | Primeira fatia |
| Liberar pagamentos sobre 038/041 sem 045 | Anteciparia a tela | Falta contrato publicado de payout, reversão e concorrência; risco de semântica fiscal incorreta | Não adotar |
| Executar E4 como primeiro efeito automático | Anteciparia a latência de SP | Exige backup, restauração, segurança, Scheduler e autorização operacionais | Execução separada e manualmente autorizada |

### Fatia zero-DDL inicial

Entregar ferramenta de diagnóstico executável, read-only e sem credenciais de produção obrigatórias. Ela identifica a base local, a publicação do contrato de payout e o estado de paridade observável pelos gates. O relatório deve indicar a origem/escopo da evidência e razões de bloqueio sem PII. Ausência de evidência permanece desconhecida; não recebe valor positivo inventado.

Critérios de aceite:

1. A base 001–044 não recebe classificação de liberação de pagamento do novo contrato.
2. O modo alvo da paridade é distinguido do modo diagnóstico que aceita a divergência histórica.
3. Falha de execução/dependência não se converte em PASS de negócio.
4. Comando não cria SQL, não grava dados operacionais, não chama pagamento, não toca Scheduler e não muda API base.
5. Saída estruturada e código de processo permitem uso por pessoa ou automação; testes incluem controles negativos contra falso verde.
6. Mesmo uma verificação local positiva não certifica produção, RLS remota ou os 30 dias de uso.

## 5. Blocos e sequência

| Etapa | Entrega | Schema | Aceite operacional |
|---|---|---|---|
| E4 | Backup/restauração, Red Team, mudança coordenada de agendador e PWA | Zero | doctor/smoke --pwa válidos, uma rodada sem duplicação e rollback praticável |
| PR 2 | Contrato M16 payout, reversão, abertura e lotes | 045/D-140 futura | Lock/up/down/gates e concorrência real PG16; verificação da aplicação no PG17 remoto |
| PRs 3–5 | Serviço/rotas, assinatura, abertura, leitores únicos, estorno de gorjeta e 410 legado | Zero após 045 | Igualdade obrigatória dos quatro leitores e validação de idempotência/escopo |
| PR 6 | Tela Pagar a equipe | Zero | Até 3 toques individual e 4 equipe; um sábado paralelo com zero centavos de diferença |
| PRs 7–9 | Contas a Pagar e recorrência financeira | 049 futura | Último dia útil em 12 meses; sete recorrentes sem redigitação |
| PRs 10–12 | Pacotes, venda/dívida, consumo e aberturas | 048 futura | Inventário 1:1, motivo Conrado, comissão correta, nenhuma visita coberta como Dinheiro |
| PR 13 | DRE competência/caixa, ponte e drill-down | Zero após dependências | Mês completo de AP e 100% de concordância com conferência manual |
| Cutover | App Barber em leitura, HopeOs como operação única | Zero | 30 dias contínuos, quatro sábados de diferença zero, assinantes sem dupla cobrança |

Implementar serviço em PR 3 não autoriza seu uso antes do corte de saldo e da paridade dos PRs seguintes. Preparar endpoint e liberar operação são critérios distintos. Sábado paralelo significa conferir as duas origens, sem executar duas liquidações para a mesma obrigação.

### M16 — Pagar equipe

Uma função de domínio atende pessoa ou equipe, com escopo por unidade, idempotência e transação contendo payout e saída correspondente de caixa. Repetir a mesma intenção não duplica; payload divergente para a mesma chave é recusado. Pagamento acima do saldo é bloqueado sobre saldo autoritativo sob trava, não apenas valor previamente exibido.

- Saldo dos quatro leitores = SUM(net_cents) do ledger no mesmo recorte definido pelo contrato. Extratos e saldos atuais devem ser rotulados para não confundir saldo histórico com ganho do período.
- `opening_balance = legado − ledger` no instante do corte, por profissional/unidade, com trilha de origem e idempotência; prévia não liquida valores. Não incluir novamente vendas que o Hotfix H já espelhou.
- Assinatura liberada entra uma vez por `subscription_cycle`, com referência ao ciclo e à regra oficial existente.
- Convenção proposta para formalizar na SPEC/045: payout negativo no ledger da equipe, payout_reversal positivo, tip_reversal negativo referenciando a gorjeta original e opening_balance assinado. No cash_flow_ledger o valor permanece não negativo e direction informa inflow/outflow; não aplicar o sinal duas vezes.
- Reversão cria payout_reversal + entrada inversa no caixa; lote terminal reversed não volta a paid. Novo pagamento usa novo lote vinculado ao histórico.
- Contrato pretendido do blueprint usa `tip_reversal`; D-140 deve explicitar a substituição da proposta anterior de tip_exempt negativo em D-137. Não editar 038 para permitir o novo tipo.
- Manter compatibilidade da FK 009 até os testes de estorno provarem o substituto. Desativação da escrita legada, migração dos leitores e HTTP 410 entram coordenados.
- UNIQUE por período exato não garante ausência de períodos sobrepostos: 045 deve ter exclusão de intervalos ou serialização equivalente comprovada por disputa real.

### M29 — Contas a Pagar

Plano A–H e códigos aprovados preservados; A2 é transitória e não entra como despesa. Fornecedor livre vira cadastro no gesto de salvar. Estado pago é derivado das baixas; descontos/juros exigem valores inteiros, motivo e vínculo de estorno. Conta a_confirmar fica fora do total fechado.

A recorrência financeira oferece prévia de seis parcelas, último dia útil e desvio de ±20% como alerta explicável, sem baixar automaticamente. O RecorrenciaEngine atual pertence à agenda; não substituir esse contrato por regras financeiras.

Cada baixa gera saída de caixa 1:1 atomicamente, e a inversa é compensatória. Reclassificação posterior guarda antes/depois, autor e motivo. Formular com três campos obrigatórios e já pago no mesmo gesto, sem esconder saldo ou contexto.

### M30 — Pacotes

Venda grava snapshot imutável do modelo e obrigação/passivo; receita/comissão nascem no consumo pelo valor reconhecido da sessão. Sessões são ledger append-only (+n, −1, transferência, expiração, estorno). Sinal entra no caixa; dívida remanescente precisa reconciliar fiado global e ledger de unidade.

Preço total superior à soma avulsa vigente exige motivo explícito. Checkout sugere cobertura automaticamente, com valor pago zero e valor reconhecido visível, forma pacote. Cobertura não força remanejamento de profissional, preço ou forma de pagamento. Meta de consumo: zero toques adicionais no caminho elegível; usuário pode revisar antes da confirmação autoritativa.

### M29 — DRE

Motor puro lê os fatos autorizados por empresa/unidade; competência e caixa lado a lado com IDs de origem e ponte de diferenças de timing. Excluir da receita/despesa operacional o vale A2, recebimento de carteira e pacote não consumido; não excluir a entrada efetiva dessas operações da visão de caixa. Exportação usa exatamente os dados e filtros apresentados. Remover o aviso de ausência de pacotes apenas depois de existir fonte real.

## 6. Contratos ainda a fechar, sem reabrir decisões de operação

| Quando | Lacuna | Tratamento |
|---|---|---|
| Antes da 045 | Tip reversal e períodos sobrepostos | Formalizar tipo novo, referência e trava de intervalo em D-140; provar concorrência |
| Antes de ativar pagamento | Quatro leitores, aberturas e assinatura | Fazer paridade obrigatória e impedir liberação por gate diagnóstico |
| Antes da 049 | Geral admite unidade NULL, mas cash_flow_ledger exige unidade | Distinguir unidade de alocação/custo de unidade/conta pagadora; refletir em contrato da 049 |
| Antes do PR 7 | Conta bancária por filial ou rede | Decisão explícita do Owner, sem default inferido |
| Antes do PR 11 | Pacote vencido e equivalência | Owner define destino de sessões e se equivalência entra em P0/P1 |
| Antes de dívida de pacote | debt_ledger é bucket; fiado atual vem de clientes.debt_balance_cents por empresa | Provar atualização atômica/reconciliação ou migrar leitores para fonte única |
| Antes do cutover | Assinantes, auxiliar/rodízio/pontos | Confirmar regra operacional e assegurar ausência de cobrança dupla |

Essas lacunas não bloqueiam a ferramenta read-only, nem devem ser convertidas em escolhas implícitas feitas pela IA.

## 7. Benchmark inteligente e cross-industry

Fontes oficiais abaixo responderam HTTP 200 nesta tarefa. A verificação confirma acesso e conteúdo pertinente, não homologa HopeOs. Nenhum ganho percentual, custo de operação ou limite de toques foi importado de outro produto.

| Fonte oficial / fato publicado | Transferência proposta para HopeOs | Limite da analogia |
|---|---|---|
| [Stripe — idempotent requests](https://docs.stripe.com/api/idempotent_requests): repetição com chave de idempotência recebe o resultado guardado; parâmetros diferentes são checados | Pagamento/baixa/venda de pacote usa chave da intenção e rejeita reuso incompatível | Não copiar a janela de retenção de um gateway para o ledger imutável local |
| [PostgreSQL 17 — range constraints](https://www.postgresql.org/docs/17/rangetypes.html#RANGETYPES-CONSTRAINT): exclusão pode impedir intervalos sobrepostos; exemplo de reservas de salas | Aplicar a mesma defesa de reserva de recurso ao período de lote por empresa/unidade/profissional | Índice de igualdade não substitui trava de intervalo; PG16/PG17 e concorrência precisam de prova |
| [AWS — transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html): resolve a inconsistência entre escrita no banco e notificação, requer consumidor idempotente | Persistir fato de pagamento e evento na mesma transação quando mensageria for ativada; sem disparar mensagem nesta fatia | Não exige criar dispatch_queue agora, nem promete exactly-once de rede |
| [Google SRE — canarying releases](https://sre.google/workbook/canarying-releases/): exposição limitada, sinais e decisão de avanço/reversão reduzem risco de release | Separar implantação de ativação, comparar sábados e definir rollback/gates antes do cutover | Uma amostra de homologação não substitui os 30 dias aprovados pelo Owner |
| [IFRS Foundation — IFRS 15](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-15-revenue-from-contracts-with-customers/): reconhecimento ligado à satisfação da obrigação de desempenho | Modelo de serviço pré-pago para pacote: distinguir recebimento, obrigação e consumo | Analogia contábil para o produto, não parecer fiscal; tratamento de vencimento segue decisão do Owner e contador |
| [Google Cloud Run — rollouts/rollback](https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration): revisões permitem migração gradual e retorno do tráfego | E4 com revisão identificada, passos explícitos, observabilidade e reversão | Split de tráfego não impede dois agendadores; Render e Scheduler precisam de coordenação específica |

As analogias cobrem pagamentos, reservas de recursos, integração assíncrona, operação SRE e obrigações de serviço pré-pago. São recomendações de engenharia para preencher lacunas; não alteram as decisões comerciais já dadas. Os p50 93/121 ms e estimativa US$ 2–4 continuam evidências/estimativas do runbook interno; não foram revalidados por esta pesquisa.

## 8. Dados, privacidade e experiência

- Dados globais de catálogo/CRM pertencem à empresa; saldo de crédito, sessões consumidas, repasse e saída financeira preservam unidade. IDs do request não substituem autorização.
- Operador vê período, unidade, saldo e situação de cada item antes da ação irreversível. Um drawer detalha composição, origem e histórico; nenhuma otimização remove devedor, profissional ou saldo.
- Barbeiro recebe apenas dados próprios autorizados; pagar/estornar exige comissoes:pagar e a trava de próprio dinheiro existente. Recepção não recebe saldos financeiros restritos.
- Preferir contexto persistente, atualização em eventos e erros recuperáveis. Tentativa repetida não duplica a operação. Falha de rede não mostra pagamento confirmado.
- Tokens 80–15–5, tabular-nums, piso de toque 44 px, foco/teclado, contraste AA e movimento reduzido. Nova UI/CSS exige leitura da skill homologada; a primeira fatia não cria UI.
- Logs e evidências não contêm nomes de cliente, telefones, documentos, tokens ou chaves. Comparativos reais são agregados/identificados por referências adequadas ao operador autorizado.

## 9. Gate de pronto por camada

| Camada | Prova exigida |
|---|---|
| Função pura | Casos positivos, insuficiência de evidência, negativos e controle negativo dirigido |
| SQL futura | Up/down, guarda de perda operacional, RLS/FKs/GRANTs, lock SHA-256 e concorrência real; nenhuma edição retroativa |
| Repositório | Paridade Postgres/Memory; mesmo sinal, escopo e idempotência |
| API | RBAC 403, isolamento cross-tenant/unidade, limites, resposta determinística de conflito e replay |
| UI futura | Toques com início/fim explícitos, teclado, erro/retentativa, viewport 390×844, valores idênticos à API |
| Infra E4 | Backup cifrado guardado/hash conferido, remoção segura do aberto, restauração do arquivo real, doctor/smoke --pwa, Red Team IAM/CORS/rota interna e uma rodada sem lembrete duplicado |
| Negócio | Quatro sábados e 30 dias com dados conciliados; somente Owner declara saída operacional |

A matriz de testes da SPEC e o PROMPT_DEV devem referenciar este PRD sem transformar um teste sintético em certificado de produção. O CI de diagnóstico só fica verde por reconhecer o bloqueio correto; a operação nova permanece bloqueada até todos os critérios da sua fase serem comprovados.

## 10. Plano de release e reversibilidade

1. Entregar primeira fatia zero-DDL com ferramenta, contratos, habilidade local, testes e PR draft. Publicar evidência do SHA testado; sem ativação financeira.
2. E4 é conduzido pelo Owner com gates do runbook. Desligar SERVER_TIMING antes de tráfego real; coordenar agendador, API base, CORS/CSP e monitores. Não desligar Render antes de poder reverter.
3. Promover 045 apenas com autorização específica e D-140 formalizada; desenvolver restantes em PRs pequenos com testes de integração.
4. Gerar prévia de abertura e validar referências antes de gravar; corrigir divergência por lançamentos compensatórios. Não aplicar saldo de abertura por observação desatualizada.
5. Somente após paridade real liberar pagamento; fazer sábado paralelo e manter plano de reversão operacional sem apagar fatos pagos.
6. Adicionar AP, pacotes e DRE na ordem das dependências. Dados de abertura são reconciliados por unidade e origem.
7. Iniciar janela de 30 dias quando a operação completa estiver apta. Uma falha que exija voltar ao App Barber para operar invalida a continuidade a ser atestada; o Owner registra causa, correção e nova janela.

**Não é rollback financeiro:** reverter binário não apaga pagamentos/baixas consumadas. Fluxos compensatórios continuam disponíveis e auditáveis. Nenhum script de readiness deve executar compensação ou forçar estado para fazer um gate passar.

## Apêndice A — Evolução por intenção e Kaizen (24/12/2026)

**Base auditada:** `main@df4d4bbafd0e41760b27875b6a4118107b679c98`. **Status:** recomendações de produto aprovadas pelo Owner; contratos abaixo são planejamento, não ordem para ativar, alterar regras financeiras/fiscais, promover migrations ou operar dados reais. Em conflito, decisão vigente e estado verificado prevalecem.

| Prioridade | Entrega / reutilização | Gate de avanço |
|---|---|---|
| P0 | #244 integrado e PWA publicada; 046 aplicada segundo estado registrado | Testemunho agenda→comanda→caixa→Ganhos→estorno/CSV; vínculo, cobertura, concorrência e reversão sem duplicidade |
| P0 | D-137/#207 integrado em `7cbd54c`; #235–238/047 conforme dependências | Paridade por profissional/unidade e proteções vigentes; não liberar pagamentos por CI isolado |
| P1 | #245 Raio-X (`65d0bc1`); #246 capacidade histórica (`8dd2e40`), ambos draft na base histórica acima | CI SHA final, revisão independente, recuperação; proveniência da unidade e completude por faixa; nenhum KPI inventado |
| P1 | Fechamento de sábado, assinaturas/pacotes, contas a pagar | Reutilizar M16, 048/049 e extratos; ciclo liberado ≠ previsto; quatro sábados e 30 dias para saída operacional |
| P1 paralelo | Checkout feliz, jornada cliente e demo isolada | Medir toques reais, preservar validações; sem desviar a estabilização |
| P2 | Estoque, DRE/sócios, yield e retenção | Contratos/finanças comprovados, nenhuma ativação automática; P3 Hope Fiscal e expansão |

### Experiência: um fato, uma intenção
- **Checkout:** meta de 2 toques do atendimento já preenchido até confirmar, Pix sugerido (não presumido). Preservar prévia/revalidação, cobertura, preço por profissional, gorjeta/produto/divisão, permissão, idempotência e tratamento de exceções. Nunca fechar no carregamento pendente.
- **Cliente:** meta de 3 toques até revisão, confirmação à parte; sem preferência e melhores horários, múltiplos serviços sequenciais, duração correta, dia fechado distinto de lotado, preço revisado e reserva atômica. Medir cenário equivalente, não omitir passos de identificação.
- **Demo pública:** sem cadastro; mesma UI, motores e contratos, tenant/sandbox por sessão, fixtures fictícias de 45 dias com exceções, reset por sessão/expiração, quotas; nenhum acesso a produção, PII, PSP, mensagens, NFS-e, chaves ou egress a provedores. Não criar motor paralelo. Provar isolamento e ausência de efeitos reais.
- **Cadastro 5S:** rascunho permitido; bloquear só ação dependente de dado obrigatório; foto/EAN não devem impedir operação válida sem necessidade. Sinalizar lacuna e causa raiz.

### Financeiro/fiscal — somente propostas
- **DRE/sócios:** pergunta “Quanto posso retirar sem comprometer minha empresa?”; lucro por competência, liquidação/caixa, obrigações futuras, reserva gerencial e participação/retiradas segregadas. Distribuição ≠ pró-labore ≠ comissão/cota-parte. Dados insuficientes → indisponível; não confundir contribuição com lucro. Regras contábeis, disponibilidade distribuível, percentuais e autorização de retirada exigem validação do Owner/contador.
- **Estoque:** custo médio histórico de entradas, snapshot de custo no consumo/venda/estorno, unidade/grama/ml e conversões comprovadas; compra→entrada→obrigação/baixa por referência única, reutilizando 049 (048 é pacotes). Não deduzir compra novamente como CMV; uso interno/perda distinto. Auditar motores atuais primeiro.
- **PIX:** candidatos por nome/valor/horário não são prova. Baixa apenas com evidência transacional inequívoca (E2EId/txid ou evidência equivalente), correspondência única, liquidação comprovada e deduplicação. Parcelas/excedentes/estornos com trilha; ambiguidade → exceção. Cartão por valor/horário isolados jamais confirma.
- **Cota-parte:** todas as formas de recebimento, competência, natureza, estornos e escopo profissional/unidade/CNPJ; separar receita reconhecida, recebido e repasse e preservar `cotaParte.js`/ledger. Nunca excluir dinheiro por meio de pagamento. [Lei do Salão-Parceiro](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2016/lei/l13352.htm) e [IN SF/SUREM 11/2025](https://legislacao.prefeitura.sp.gov.br/instrucao-normativa-secretaria-municipal-da-fazenda-sf-surem-11-de-24-de-setembro-de-2025); validação fiscal por contador. Hope Fiscal permanece planejamento, emissão não autorizada.
- **Assinatura:** valor por ciclo pago/liberado e usos válidos; provisório identificado, não receita duplicada em checkout. Dunning B2C gentil e configurável, sem recobrança/cancelamento não autorizados; distinguir B2B existente.
- **Yield:** um fluxo modular M11 + capacidade da #246 + política/sinal existentes. Essencial configurável; Inteligente opt-in somente com escopo/amostra/custos comprovados. Limites de cashback/premium/depósito, margem conservadora, budget e preço congelado; preservar cota-parte, sem canibalizar demanda natural. PSP/concorrência/estornos precisam de prova; política financeira específica ainda pendente.

### Evidência do benchmark e melhoria contínua
- [BarbeVia demo](https://barbevia.com.br/demo) (24/12, dados fictícios): acesso 1 clique, checkout 2 cliques com lançamento vinculado no caixa, DRE competência e reserva, custo médio/histórico e compras a prazo, prévia de comissão e jornada 3 toques até revisão. **Não copiar:** duas origens manuais de venda sem prova de unicidade, fechado rotulado lotado, 60 min ofertado em passos de 30 min; bases DRE/comissão tiveram diferença não explicada na tela. Não se inferem garantias internas do concorrente.
- PDCA de negócio quinzenal: hipótese Pareto → baseline → fatia autorizada → métricas → manter/ajustar/retirar. Medir toques, tempo utilizável p50/p95, erros/retrabalho, ocupação incremental, margem e divergências em centavos. Não atrasar gate técnico crítico por prazo arbitrário.
- Gates por fatia: controle negativo, paridade API/UI, RBAC e isolamento, concorrência/retry/estorno quando aplicável, mobile/teclado/44px/AA, build/compat/gate focal e CI obrigatório, revisão independente, recuperação verificada. Demo: zero efeito externo/reset. Financeiro: reconciliação integral e validação contábil.
- Consultar `AGENTS.md`, seção ativa de `PROJECT_STATE.md`, `SAIDA_APPBARBER_V5_SPEC.md`, `MIGRACOES_PENDENTES.md`, 046/047 e `TESTING.md`. Registrar existente/reutilizado/alterado/prova; não duplicar tarefa, regra, engine ou migration. Este apêndice não modifica autorização vigente.

## Apêndice B — Benchmark ampliado e integrações (24/12/2026)

**Base verificada:** `main@9976d7d78e9768b6a978a4854d329c74c6e3052f`; direção aprovada pelo Owner, planejamento somente. Complementa o apêndice A sem substituir regras. #223/#244 e #245/#246/#249/#250/#251/#253 integrados; #251 é simulação, #253 não prova cobertura por unidade. Na base histórica, #256 premium/sinal e #257–259 provas P1.6 estavam draft; #232 (047) bloqueado. **Atualização 25/12, `main@1443da53`:** #260 integrado; #256 e #257 permanecem draft; #258/#259/#261 encerrados sem merge. [Laboratório #261](https://github.com/hudson-f-lima/HopeOs-v1/actions/runs/51752789929) PASS (Auth/PostgREST/RLS real local, navegador/CSV antes e após estorno da mesma comanda, controle A1/A2); não comprova primeira comanda operacional 046 nem libera #232/047. Reconsultar SHA e lacunas antes de executar. Não confundir merge/CI com homologação operacional.

- Benchmark: AppBarber (somente leitura), BarbeVia (demo) e Barbeiro.app (trial com dados fictícios) explorados diretamente. Barbeiro.app: 14 integrações listadas, 18 relatórios catalogados, 17 pontos de atenção; recorrência de 2 datas criada/cancelada, custo médio 2×10 + 2×20 = 4×15 e reversão observados. Inconsistências de caixa, custo histórico, comissão desatualizada, reabertura e rótulo de quantidade/data não devem ser copiadas. Cobranças, NFS-e, mensagens, renovação de planos, concorrência e providers não homologados. Cash Barber, BarberCode, Trinks, Booksy, Fresha, Mangomint e Zenoti são referências de documentação pública, não testes. Cinco intenções: Atender / Receber / Pagar equipe / Gerenciar e crescer / Estoque e fiscal; Essencial, Inteligente e Redes compartilham o mesmo motor, sem funcionalidades duplicadas.
- **I1 — Banco Inter:** priorizar consulta de extrato/PIX, por identidade e escopo, em sandbox; sem transferência ou baixa real. [Documentação Inter](https://developers.inter.co/docs/introducao/nossas-apis). Conciliar txid/E2EId, valor, conta, data e unicidade; evidência incompleta → exceção. Não criar outro ledger.
- **I2 — Asaas:** D-144 já elegeu Asaas para cobrança (`BENCHMARK_KITS_PRD.md`); não repetir escolha. Reutilizar `PaymentOrchestrator`, `PixAdapter`, `WebhookInboxService`, `BookingDepositService`, `BookingDepositReservation`, `FlowStore` e `LedgerService` (038/040/041), mantendo `PaymentEngine` para regras de liquidação/taxas no checkout. `server.js` injeta `adapters: {}` por padrão e não configura booking: porta existe, transporte real não. Em `INTEGRACOES_FUTURAS.md` há contrato D-016 e notas Asaas; reconciliar com código atual, não copiar esquema de 031 proposto. Avaliar lacunas reais antes de migration; 047 continua separada.
- **Primeira fatia técnica proposta, não executada:** transporte sandbox isolado por dependência injetada para PIX sinal, consulta de estado e instrução PIX; sem SDK desnecessário, sem rotas/flags de produção, sem credenciais reais. Verificação do token `asaas-access-token` conforme contrato oficial, não presumir o HMAC sintético `x-pix-signature` atual; mapear conta/empresa/unidade e resposta. Eventos de pagamento duplicado, atrasado e fora de ordem; distinguir confirmação de liquidação e taxa desconhecida; consulta após timeout/antes de retry (a proteção de 23h atual é específica de Stripe, não garantia do Asaas). Tratar webhook anterior ao vínculo de `provider_intent_id` com recuperação comprovada, nunca baixa por aproximação. `flow-orchestrator-gate`, `webhook-inbox-gate` e `b2c-deposit-flow-gate` já cobrem cenários offline/memória; faltam os testes específicos do PSP, PostgreSQL isolado e E2E da composição. [Asaas sandbox](https://docs.asaas.com/docs/sandbox), [idempotência de webhook](https://docs.asaas.com/docs/como-implementar-idempotencia-em-webhooks). Sem alteração de preços, comissões ou contratos de cortesia, e sem promoção de migration por este registro.
- **I3+ — Pareto:** comparar Mercado Pago/Stripe apenas pela necessidade, custos e elegibilidade; provider não define comissão. Evoluir Hope Fiscal por competência, parceiros primeiro/salão depois, XML e cota-parte conforme contrato e contador: [SEFIN/ADN restrita](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao). Google Search/Maps: link agendar primeiro, [Actions Center](https://developers.google.com/actions-center/verticals/appointments/redirect/overview) mediante elegibilidade. Marketing: Meta CAPI e Google [Data Manager](https://developers.google.com/data-manager/api/devguides) (novas conversões offline desde 15/06/2026), consentimento, identidade de evento, venda efetiva e dedup. WhatsApp, MCP leitura granular, fiscal e novos custos têm gates/autorizações próprios. Não trocar configuração do negócio real. Preço premium R$100+10%=R$110; sinal R$55 abate saldo, base de comissão R$110; opção futura de adicional separado em backlog, sem ativação. Cashback teto/margem/orçamento por unidade só com cobertura comprovada.
- **Aceite:** autorização vigente, gate P1.6 e dependências; eventos duplicados, conta cruzada, token inválido, timeout antes/depois da criação, webhook anterior ao vínculo, 2 eventos concorrentes, pagamento após expiração, estorno, taxa e conciliação em centavos. Testar em sandbox/PG separado; CI e revisão independente no SHA final; integração desligada por padrão; medir tempo de operação, latência, cliques e exceções. Nenhum pagamento, envio, emissão, custo, alteração de proteção/migration real ou promoção de risco por evidência documental.
