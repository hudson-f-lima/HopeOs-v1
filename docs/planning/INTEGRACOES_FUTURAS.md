# Integrações e extensões futuras — encaminhamento (D-016)

**Estado (atualizado em 2026-11-30):** registro único de integrações encaminhadas (sem código stub, sem rota 501, sem variável sem uso e sem migration `031+`).
- **Implementados:** §4 e §5 (D-017, migration `010`); parte **manual** do clube de assinatura (D-042 a D-045, migrations `021`, `022`, `029`); lembrete por push no código (D-041, migration `020`, desligado sem VAPID); contrato de canais `whatsapp`/`sms` pré-configurado e desligado em `backend/src/notifications/canais.js`.
- **Parciais:** §6 (monitor básico no ar; rastreio 5xx ausente) e §7 (flags de auth/SMTP no código, sem provedor validado).
- **Encaminhados (pendentes de autorização, migration `031+` e/ou fornecedor):** §1 (Pagamentos B2C — preferência inicial do dono: **Asaas**, com camada desacoplada), §2 (NFS-e), §3 (WhatsApp API e SMS), §8 (Cobrança SaaS B2B), §9 (Fila assíncrona / outbox) e §10 (Calendário bidirecional e ERP externo).

> **Atualização de 2026-12-26.** O schema e os serviços internos avançaram depois deste registro; as linhas "Falta" e "migration `031+`" abaixo devem ser lidas com isto:
> - **§1:** intenções de pagamento e inbox de webhook (`038`) e sinal (`040`) existem. Faltam o adaptador Asaas, o valor `asaas` nos CHECKs do banco e a rota de webhook. Asaas confirmado na D-144.
> - **§3:** consentimento e opt-out existem em `clientes` (`032`, D-116) e `podeContatar()` já os respeita. Falta o fornecedor.
> - **§8:** planos, assinatura do salão, carteira e inadimplência existem (`039`, D-123). A cobrança segue bloqueada.
> - **§9:** `domain_events` (`038`) e `OutboxWorker` existem; o worker não é iniciado pelo servidor.

Origem: `docs/audit/AUDITORIA_E_BENCHMARK_2026-11-10.md` e revisão estratégica de 2026-11-30.

---

## 0. Arquitetura comum de desacoplamento (Portas & Adaptadores)

Nenhuma regra de negócio do HOPE OS pode conhecer o formato de API, payload ou nome de status de um fornecedor específico. Toda integração nasce atrás de um **contrato interno (porta)** com adaptadores substituíveis — o mesmo padrão já adotado em `backend/src/notifications/canais.js` (`registrarProvedor`).

### Regras invioláveis herdadas por todas as integrações
- **Backend é fonte única de verdade:** preço, comissão, estoque, agenda, ciclo de assinatura e ledger continuam calculados só no servidor. O fornecedor informa um evento; quem grava é a RPC.
- **Zero segredo no cliente ou no Git:** chaves de fornecedor vivem apenas nas variáveis de ambiente do Render. Nenhum dado de cartão passa pelo HOPE OS (uso de checkout/link hospedado mantém o sistema fora do escopo PCI e preserva a CSP restritiva de `agendar.html`).
- **Nasce desligada (fail-closed):** sem variável de ambiente e adaptador registrado, a rota responde `404` e o agendador não tenta envio (mesmo padrão de `PUBLIC_BOOKING_LINKS` e `canais.js`).
- **Webhook é entrada não confiável:** assinatura/token conferidos, limite de tamanho de corpo, inbox imutável por `(fornecedor, id_evento)` (idempotência no banco), valor reconferido contra o esperado no backend e reconsulta na API do fornecedor em caso de dúvida.
- **Ledger imutável (`009`):** chargeback, estorno e devolução geram lançamento inverso; nunca `UPDATE`/`DELETE` em registros financeiros.
- **Migrations `031+`:** qualquer tabela/coluna nova exige autorização explícita do Platform Owner em `docs/DECISIONS.md`, linha em `supabase/migrations.lock`, gate SQL, rollback e Red Team na superfície nova antes de ligar em produção.
- **Sem código morto:** não criar pastas vazias, stubs ou rotas `501` antes da autorização da onda correspondente.

### Mapa de portas planejadas (somente desenho — implementar quando cada onda for autorizada)

| Porta interna | 1º adaptador previsto | Alternativas compatíveis sem mudar o core | Padrão no código atual |
| :--- | :--- | :--- | :--- |
| `PagamentoB2CPort` (§1) | **Asaas** | Efí Bank (Pix barato em sinais < R\$ 50), Celcoin/`cel_cash` (ex-GalaxPay), Pagar.me | Evolui §6 de `docs/planning/ASSINATURAS_DESENHO.md` |
| `FiscalPort` (§2) | **Asaas NFS-e** ou Focus NFe / PlugNotas | Emissor Nacional, eNotas | Reusa `GET /api/relatorios/servicos-prestados` e `cotaParte.js` |
| `MensageriaPort` (§3) | **WhatsApp Cloud API (Meta)** + **SMS** (Zenvia / Twilio / AWS SNS) | 360dialog, Gupshup, Comtele | **Já desenhada em `backend/src/notifications/canais.js`** |
| `EmailPort` (§7) | Resend / Postmark / AWS SES | SMTP dedicado | Flags `AUTH_*_ENABLED` (`planning/AUTH_PWA_IMPLEMENTACAO.md`) |
| `BillingB2BPort` (§8) | **Asaas** (mesmo fornecedor, adaptador isolado) | Stripe Billing, Pagar.me, Iugu | Separado do B2C; só após Red Team multi-tenant |
| `ObservabilidadePort` (§6) | GlitchTip / Sentry / BetterStack | Datadog, Grafana Cloud | `X-Request-Id` e log sanitizado (D-100) |

---

## 1. Pagamento B2C: sinal, Pix, Pix Automático e clube de assinatura (Onda C / B)

**Direção do Platform Owner (2026-11-30):** iniciar pelo **Asaas** como 1º adaptador, mantendo a camada desacoplada para permitir troca de fornecedor ou roteamento por meio/ticket no futuro (ex.: Efí Bank para sinais pequenos via Pix caso a taxa fixa de R\$ 1,99 pese abaixo de R\$ 50). Antes da contratação final, confirmar na Celcoin/`cel_cash` (ex-GalaxPay) se há preservação de cartões dos assinantes atuais do piloto (`ASSINATURAS_DESENHO.md` §6).

| Campo | Detalhe |
| :--- | :--- |
| **Já existe** | `formas_pagamento` com taxa e prazo; `checkout_close_autoria` atômico e idempotente; `AssinaturaCicloEngine`, `AssinaturaComissaoEngine`, `AssinaturaRegrasEngine` + tabelas `021`, `022`, `029` (cobrança manual); `NoShowLadder.js` (alerta `exigir_sinal`); `agendamento_publico_criar` atômico (`027`); principal `integration` (`auth/credentials.js`). |
| **Falta** | Tabelas de cobranças externas, vínculos de pagador/assinatura e inbox imutável de eventos (`pagamento_eventos`); adaptador `Asaas` atrás de `PagamentoB2CPort`; rotas autenticadas de criação/consulta/estorno e rota pública de webhook; tela "aguardando pagamento/sinal" e link de adesão/gestão do assinante. |
| **Exige** | Cotação final + conta sandbox Asaas; autorização da migration `031+`; revisão da CSP de `agendar.html` (se houver embed; checkout hospedado em link externo reduz impacto); aviso de privacidade atualizado (LGPD); validação contábil/jurídica para cancelamento/CDC e, no futuro (V1.5, D-073), subcontas/split multi-CNPJ; Red Team da rota de webhook. |
| **Contrato `PagamentoB2CPort`** | `criarPagador(cliente)` · `criarCobrancaAvulsa({ valorCentavos, metodo, expiraEm, referencia })` · `criarAssinatura({ plano, pagador, metodo })` → `linkDeAdesao` · `pausar(ref)` / `retomar(ref)` / `cancelar(ref, quando)` · `consultarCobranca(ref)` · `estornar(ref, valorCentavos)` · `validarWebhook(headers, rawBody)` · `traduzirEvento(payload)` → `{ cobranca_paga, cobranca_falhou, cobranca_estornada, cobranca_vencida, assinatura_cancelada, mandato_pix_autorizado, mandato_pix_revogado }`. |
| **Rotas propostas** | `POST /api/pagamentos/cobrancas` (cria cobrança/link Pix ou cartão; escopo `empresa_id` de `req.auth`) · `POST /api/assinantes/:id/link-adesao` · `POST /api/webhooks/pagamento/:fornecedor` (pública, assinada, rate-limited, idempotente; responde `200` enxuto sem vazar estado interno). |
| **Regra de negócio BR** | O Banco Central exige **CNPJ ativo há ≥ 6 meses** para receber via **Pix Automático**; o fluxo sempre oferece **Cartão recorrente + Pix avulso + Pix Automático** conforme elegibilidade da empresa. No estágio V1, cobrança no escopo de `empresa_id`; subcontas white-label e split por `unidade_id` ficam sob **D-073 (V1.5)**. |
| **Schema (`DRAFT ONLY`)** | `pagamento_clientes` (`empresa_id`, `cliente_id`, `fornecedor`, `ref_externa`); `pagamento_cobrancas` (`empresa_id`, `unidade_id` nullable p/ D-073, `origem` `sinal\|assinatura\|avulso`, `origem_id`, `fornecedor`, `ref_externa`, `metodo`, `valor_centavos`, `taxa_prevista_centavos`, `status`, `expira_em`, `idempotency_key`); `pagamento_eventos` (imutável, `UNIQUE (fornecedor, id_evento)`, `assinatura_valida`, `payload_sanitizado`, `processado_em`, `erro`). |
| **Aceite** | Gate em sandbox cobrindo: (1) sinal pago entra no caixa do dia do pagamento e confirma agendamento; (2) assinatura paga grava ciclo + regra da `029` e ativa uso; (3) webhook repetido é no-op idempotente; (4) assinatura inválida retorna `401` e registra auditoria; (5) valor divergente do esperado é recusado sem gravar no caixa; (6) chargeback/estorno cria lançamento inverso no ledger imutável e suspende assinatura sem apagar histórico. |
| **Decisão do dono** | Confirmar cotação Asaas (vs. preservação de cartões na Celcoin/`cel_cash`); definir se sinal no agendamento online vale só para risco (`NoShowLadder`, recomendado) ou para todos; autorizar o desenho DRAFT da migration `031+`. |

### Notas técnicas do adaptador Asaas v3 (documentação oficial verificada em 2026-12-01)
- **Ambientes e chaves:** Sandbox `https://api-sandbox.asaas.com/v3` (chave inicia com `$aact_hmlg_`) e Produção `https://api.asaas.com/v3` (chave inicia com `$aact_prod_`). O prefixo `$` exige cuidado em arquivos `.env`/shell para não ser expandido como variável; validar na subida que o prefixo da chave corresponde ao ambiente configurado.
- **Headers obrigatórios:** `access_token`, `Content-Type: application/json` e **`User-Agent`** (obrigatório em contas novas criadas a partir de 13/06/2024, ex.: `HopeOs-v1/1.0`). TLS 1.2/1.3 obrigatório.
- **Webhooks (`asaas-access-token`):** validar o header `asaas-access-token` em tempo constante (`crypto.timingSafeEqual`). Entrega é *at least once* e **sem garantia de ordem**: persistir o evento primeiro na inbox imutável (`pagamento_eventos`) usando `event.id` e responder `HTTP 200` rapidamente. **Atenção operacional:** após **15 falhas consecutivas**, o Asaas pausa a fila do webhook (eventos ficam retidos por até **14 dias**); configurar apenas os eventos necessários (limite de 10 webhooks por conta).
- **Pix Automático em assinaturas (`POST /v3/subscriptions`, Jornada 4 — produção desde 29/10/2026):**
  - **Não enviar `pixAutomaticAuthorizationMode: "OPTIONAL"` explicitamente** em contas que podem não ser elegíveis (retorna `400 invalid_object` e falha a criação). Omitindo o campo, contas elegíveis geram a oferta automaticamente e contas inelegíveis (ex.: CNPJ < 6 meses) criam a assinatura normal sem erro; ler `pixAutomaticAuthorizationMode` na resposta.
  - Condições para gerar a oferta: `billingType` ∈ `{PIX, BOLETO, UNDEFINED}`, `cycle` ∈ `{WEEKLY, MONTHLY, QUARTERLY, SEMIANNUALLY, YEARLY}` (exclui `BIWEEKLY`/`BIMONTHLY`) e **sem `discount`** configurado na assinatura.
  - **QR Code composto:** repassar exatamente o payload retornado por `GET /v3/payments/{id}/pixQrCode` sem validar tamanho ou estrutura interna.
  - **Correlação e armadilha de edição:** armazenar `subscriptionId ↔ authorization.id` (`GET /v3/pix/automatic/authorizations?subscriptionId=`). Alterar `value`, `cycle`, `nextDueDate`, `billingType` (exceto `UNDEFINED → PIX`) ou desativar a assinatura com autorização `CREATED`/`ACTIVE` **cancela a autorização do Pix Automático**.
  - **Fato financeiro autoritativo:** nunca condicionar a ativação do plano à aprovação do Pix Automático (o cliente que paga sem autorizar está adimplente). Confirmação financeira vem de `PAYMENT_CONFIRMED` / `PAYMENT_RECEIVED`; na Jornada 4 não há retentativa automática (`retryPolicy = NOT_ALLOWED`), então `PIX_AUTOMATIC_RECURRING_PAYMENT_INSTRUCTION_REFUSED` deixa a cobrança pendente para pagamento avulso.

---

## 2. NFS-e (`FiscalPort`)

| Campo | Detalhe |
| :--- | :--- |
| **Já existe** | Dados fiscais da empresa (CNPJ validado, razão social, salão-parceiro, `008`); cota-parte do mês (`engines/insights/cotaParte.js`); **CSV de serviços prestados para o contador** (`GET /api/relatorios/servicos-prestados`). |
| **Falta** | Emissão assíncrona, cancelamento, consulta de protocolo e guarda do número/chave/PDF da nota por comanda ou assinatura; configuração fiscal por município (código de serviço, alíquota ISS, regime). |
| **Exige** | Escolha do adaptador (**Asaas NFS-e** reaproveitando o mesmo fornecedor, ou **Focus NFe / PlugNotas / Emissor Nacional**); certificado digital A1 ou credencial municipal; definição do **contador** sobre dedução da cota-parte (Lei 13.352/2016) na base da nota; migration `031+`; fila assíncrona (§9). |
| **Contrato `FiscalPort`** | `emitirNota({ comanda, tomador, itens, deducaoParceiro })` · `consultarNota(ref)` · `cancelarNota(ref, motivo)` · `validarWebhook(headers, rawBody)`. Emissão sempre assíncrona após o fechamento da comanda (nunca bloqueia o balcão); estorno de comanda aciona cancelamento ou nota de ajuste conforme regra municipal. |
| **Aceite** | Toda comanda fechada tem nota emitida ou motivo explícito de não emissão/rejeição visível para a gestão; soma mensal das notas autorizadas bate com o CSV do contador e respeita estornos. |
| **Decisão do dono** | No piloto: manter o contador emitindo pelo CSV (recomendado). Para automação: validar com o contador se Asaas NFS-e atende o município e o regime Salão-Parceiro antes de contratar outro emissor. |

---

## 3. Mensagens automáticas: WhatsApp API e SMS (`MensageriaPort`)

### Arquitetura já preparada no código (`REAL`, desligada)
O backend já possui o desacoplamento em `backend/src/notifications/canais.js`:
- Interface de canal: `{ nome, ativo(), podeContatar(cliente), enviar({ telefone, mensagem }) }` + `registrarProvedor(canal, impl)`.
- `push`: implementado (`020`, D-041), desligado apenas pela ausência das chaves `VAPID_*` no Render.
- `whatsapp` e `sms`: já declarados em `criarCanais()`, com **duas travas de segurança fechadas de propósito**:
  1. flag de ambiente (`WHATSAPP_ENABLED=true` / `SMS_ENABLED=true`) + provedor registrado;
  2. `podeContatar(cliente)` retorna `false` até existir coluna de consentimento/opt-out LGPD em `clientes` (migration `031+`).
- Idempotência já garantida no banco por `UNIQUE (agendamento_id, tipo, canal)` em `agendamento_lembretes` (`ServicoLembretes.js`).

### Política de roteamento inteligente (menor custo primeiro)
1. **Push (R\$ 0):** sempre preferencial quando o cliente ativou no link `meu-horario.html`.
2. **WhatsApp oficial:** quando o cliente consentiu, para lembrete (D-1 / H-2), confirmação interativa ("Sim/Não"), vaga de lista de espera e link de pagamento/assinatura.
3. **SMS:** fallback transacional curto (sem WhatsApp, falha de entrega ou código OTP crítico), com **teto diário por empresa** para impedir explosão de custo por abuso.

### 3A. WhatsApp API
| Campo | Detalhe |
| :--- | :--- |
| **Já existe** | `ReminderEngine.js` (texto e link `wa.me` manual); `notifications/canais.js` (`whatsapp`); `ServicoLembretes.js`; `agendamento_lembretes` (`020`); candidatos de lista de espera (`ListaEsperaEngine.js`) e segmentos de retenção (`/insights/retention`). |
| **Falta** | Adaptador de provedor oficial (recomendado: **WhatsApp Cloud API oficial da Meta** para evitar risco de banimento de APIs não oficiais e custo de intermediário; alternativas BSP: 360dialog, Twilio, Zenvia); webhook de status de entrega e de resposta do cliente ("confirmar/cancelar"); campo de consentimento/opt-out LGPD em `clientes`; tela de status de envio e reenvio manual para a recepção. |
| **Exige** | Conta Meta Business verificada + número dedicado; templates pré-aprovados (utilidade/serviço); migration `031+` (`clientes.aceita_mensagens`, `opt_out_em`, `opt_out_origem` + log de entregas); atualização do aviso de privacidade; Red Team no webhook de entrada. |
| **Contrato proposto** | `registrarProvedor('whatsapp', impl)` com `enviarTemplate({ telefone, templateId, parametros, idempotencyKey })`; `POST /api/webhooks/mensagens/whatsapp` (assinatura `X-Hub-Signature-256` validada); resposta positiva do cliente confirma agendamento com autoria `cliente` em `agendamento_eventos`. |
| **Aceite** | Cliente com opt-out nunca recebe disparo; envio duplicado é bloqueado pela `UNIQUE`; falha de entrega fica visível para a recepção; resposta inválida nunca altera status da agenda. |
| **Decisão do dono** | Ligar primeiro as chaves VAPID do Push (custo zero) e medir a taxa de falta no piloto; só contratar WhatsApp Cloud API se a redução de no-show justificar o custo por conversa. |

### 3B. SMS Transacional
| Campo | Detalhe |
| :--- | :--- |
| **Já existe** | `notifications/canais.js` (`sms` pré-configurado e desligado); normalização de celular BR (`chave_numero_br`, `027`). |
| **Falta** | Adaptador de provedor (**Zenvia, Twilio, AWS SNS ou Comtele**); suporte a fila/retentativa (§9); controle de cota/teto diário por empresa; mesma trava de consentimento/opt-out LGPD em `clientes` (exceto OTP explicitamente solicitado pelo usuário). |
| **Exige** | Fornecedor contratado com rota curta/corporativa BR (evitar bloqueio de operadoras); migration `031+` (opt-out + cota/consumo por empresa); rate limit estrito por número e IP (evitar SMS pumping em fluxos públicos/OTP). |
| **Contrato proposto** | `registrarProvedor('sms', impl)` com `enviar({ telefone, textoCurto, idempotencyKey })` (limite 160 chars GSM / sem PII sensível no corpo); webhook opcional de DLR (status de entrega). |
| **Aceite** | Nenhum SMS sai sem opt-in (ou ação direta de OTP); estouro do teto diário degrada sem quebrar o agendamento; ataque de SMS pumping é barrado por rate limit + cooldown por telefone. |
| **Decisão do dono** | Manter SMS como **fallback opcional** (ou desativado no piloto), ativando primeiro Push + WhatsApp. |

---

## 4. Pagamento de comissão — **IMPLEMENTADO em D-017 (migration 010)**
Pagamento, vale, estorno e saldo estão em `routes/financeiroOps.js` e na aba Ganhos (extratos unificados na D-106). O quadro abaixo fica como registro do desenho. Em aberto: trava do teto no banco e parecer trabalhista.

| | |
|---|---|
| Já existe | Cálculo por item no checkout; cota-parte do mês; **extrato por profissional** (`GET /api/relatorios/meus-ganhos`, aba Ganhos) |
| Falta | Registrar que foi pago: período, valor, vale ou adiantamento, quem pagou; saldo a pagar |
| Exige | Migration 010 (tabela de pagamentos de comissão, imutável como o ledger); parecer trabalhista se envolver meta ou piso |
| Aceite | Saldo = ganhos − pagamentos; pagamento não se edita, só se estorna; profissional vê o próprio saldo |

## 5. Fechamento de caixa salvo — **IMPLEMENTADO em D-017 (migration 010)**
Fundo de troco, sangria, suprimento, fechamento gravado e contagem cega para recepção (D-099). Em aberto: travar o dia fechado (hoje só avisa "desatualizado").

| | |
|---|---|
| Já existe | Conferência do dia na tela (`CaixaEngine.js`): por forma, dinheiro esperado, diferença |
| Falta | Abertura com fundo de troco, sangria, suprimento, quem fechou e quando, trava do dia fechado |
| Exige | Migration |
| Aceite | Dia fechado guarda o valor contado e a diferença; reabrir exige gestão e fica registrado |
| Referência | PDV de restaurante: relatório Z, contagem da gaveta contra o relatório, nada entra no dia depois do fechamento |

## 6. Alertas e observabilidade de produção — **PARCIAL em D-017 / D-059 / D-100**
`.github/workflows/monitor.yml` e UptimeRobot (D-059) verificam API, banco e PWA; D-100 sanitizou o log 5xx sem vazar erro interno do Postgres. Em aberto: rastreio individual de erro 5xx e latência real em produção.

| | |
|---|---|
| Já existe | `X-Request-Id` em toda resposta e no log sanitizado (D-100); `GET /api/health` e `GET /api/health/banco`; `smoke.js`; UptimeRobot |
| Falta | Agregador de exceções 5xx e métricas de latência p95 por rota com alerta imediato (`ObservabilidadePort`: GlitchTip, Sentry ou BetterStack) |
| Exige | Fornecedor (há planos gratuitos/self-hosted) + variável de ambiente no Render + conferência de que nenhum PII/token vai nos breadcrumbs |
| Aceite | Erro 5xx em produção gera alerta em até 5 minutos com `X-Request-Id`, rota e stack sem PII |

---

## 7. E-mail transacional e autenticação sem senha (`EmailPort` — PARCIAL D-056)

| Campo | Detalhe |
| :--- | :--- |
| **Já existe** | Fluxos de login por link/código atrás das flags `AUTH_*_ENABLED` (`docs/planning/AUTH_PWA_IMPLEMENTACAO.md`) e convites via Supabase Auth. |
| **Falta** | Provedor SMTP/API real (**Resend, Postmark ou AWS SES**), domínio próprio autenticado (SPF, DKIM, DMARC) e testes reais de entregabilidade + comprovantes/alertas de cobrança por e-mail. |
| **Exige** | Domínio de e-mail configurado no Supabase Auth e no Render; validação de taxa de entrega e limite anti-abuso antes de ligar `AUTH_*_ENABLED`. |
| **Aceite** | E-mails de convite, recuperação e recibo chegam na caixa principal (sem cair em spam) e respeitam cooldown por endereço. |
| **Decisão do dono** | Configurar antes de migrar a PWA do GitHub Pages para domínio próprio e abrir para clientes pagantes. |

---

## 8. Monetização SaaS B2B (cobrança dos salões pela plataforma — `BLOQUEADO`)

| Campo | Detalhe |
| :--- | :--- |
| **Já existe** | Multi-empresa no banco (`empresas`, `empresa_memberships`, `007`). **Não confundir** com `routes/onboarding.js` (setup interno do salão) nem `routes/estrutura.js` (cargos/categorias). |
| **Falta** | Planos SaaS da plataforma, tabela de assinatura B2B por `empresa_id`, adaptador `BillingB2BPort` (**Asaas** como opção natural para manter 1 fornecedor, ou Stripe Billing/Pagar.me), ciclo de trial/inadimplência/bloqueio suave (somente leitura antes de bloquear acesso) e webhook próprio. |
| **Exige** | **Pré-requisitos bloqueantes:** (1) Red Team multi-tenant em produção com ≥ 2 empresas; (2) saída da infra gratuita (Supabase/Render pagos) + migração da PWA do GitHub Pages + backup automático; (3) migration `031+`; (4) se envolver cobrança por `unidade_id` extra, depende da **D-073 (V1.5)**. |
| **Contrato proposto** | `BillingB2BPort` isolado de `PagamentoB2CPort` (contas/chaves distintas para nunca misturar receita da plataforma com dinheiro dos salões); webhook `POST /api/webhooks/billing-b2b/:fornecedor`. |
| **Aceite** | Salão inadimplente entra em aviso → somente leitura → bloqueio controlado sem perder dados; webhook repetido não duplica fatura; nunca vaza dado entre empresas. |
| **Decisão do dono** | Manter bloqueado até fechar o piloto e o Red Team multi-tenant; começar cobrando no nível de `empresa_id` (sem `unidade_id`). |

---

## 9. Fila assíncrona / Outbox de integrações (`integracao_entregas`)

| Campo | Detalhe |
| :--- | :--- |
| **Já existe** | Agendador em processo (`backend/src/notifications/agendador.js`) com trava de idempotência no Postgres (`agendamento_lembretes`). |
| **Falta** | Tabela outbox persistente (`integracao_entregas`: `empresa_id`, `tipo`, `destino`, `payload`, `tentativas`, `proxima_tentativa_em`, `status` `pendente\|enviado\|falha_permanente`, `idempotency_key`) + worker com `FOR UPDATE SKIP LOCKED`, backoff exponencial e painel/alerta de dead-letter. |
| **Exige** | Migration `031+`; decisão sobre rodar no mesmo processo (baixo volume inicial) ou worker separado no Render (quando houver carga). |
| **Quando criar** | **Não criar antes da primeira integração externa ativa.** Nasce junto com a Onda de **Asaas (§1)** ou **WhatsApp/SMS (§3)** para garantir que falhas temporárias de rede não percam webhooks, mensagens ou notas fiscais. |
| **Aceite** | Queda simulada do fornecedor coloca o item em retry exponencial sem erro 5xx para o usuário; reprocessamento nunca duplica disparo no fornecedor; dead-letter dispara alerta (§6). |

---

## 10. Outras integrações encaminhadas (Calendário externo e Contabilidade/ERP)

| Integração | Mitigação já entregue hoje (custo zero) | O que faltaria se houver demanda real | Pré-requisitos |
| :--- | :--- | :--- | :--- |
| **Calendário externo (Google / Apple)** | Botões "Adicionar à agenda (.ics)" e link Google Agenda em `agendar.html` e `meu-horario.html` (`js/calendario-cliente.js`). | Sincronização bidirecional por profissional (OAuth Google Calendar + webhook de mudanças para bloquear horário automaticamente). | OAuth verificado no Google, migration para tokens criptografados por profissional e resolução de conflitos com a escala (`DisponibilidadeEngine`). |
| **Contabilidade / ERP / BI externo** | CSV de serviços prestados (`GET /api/relatorios/servicos-prestados`) + `cotaParte.js` + principal `integration` com escopos, rotação e auditoria (`auth/credentials.js`). | Webhooks de saída assinados (`comanda.fechada`, `comanda.estornada`, `caixa.fechado`) entregues via Outbox (§9). | Escopo dedicado no principal `integration`, segredo HMAC por endpoint e fila §9. |

---

## Ordem recomendada (alinhada ao `PROJECT_STATE.md`)

1. **Onda 0 (pré-requisito, sem fornecedor novo):** concluir escrita real em produção no piloto, confirmar checks obrigatórios da `main`, ligar chaves VAPID do **Push** (já pronto no código, custo R\$ 0) e migrar infra/PWA/backup antes do primeiro cliente pagante.
2. **Onda 1 — Pagamentos B2C com Asaas (§1) + Outbox mínima (§9):** cotação final (incluindo checagem GalaxPay/`cel_cash`) → autorização de migration `031+` → implementação atrás de `PagamentoB2CPort` (assinaturas com Cartão + Pix Automático + sinal) → Red Team de webhook em sandbox antes de ligar em produção.
3. **Onda 2 — Mensageria (§3 WhatsApp oficial + SMS fallback) e E-mail (§7):** só após medir a taxa de falta com Push + lembrete manual; exige migration de consentimento/opt-out LGPD em `clientes` para destravar `podeContatar()` em `canais.js`.
4. **Onda 3 — Monetização SaaS B2B (§8) e NFS-e (§2):** SaaS B2B somente após Red Team multi-tenant com ≥ 2 empresas; NFS-e (Asaas ou emissor dedicado) após validação com contador sobre Salão-Parceiro.
5. **Onda 4 — Expansões sob demanda (§10):** calendário bidirecional e webhooks de saída para ERP/contabilidade apenas se houver tração comprovada.

