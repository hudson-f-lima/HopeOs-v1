# Arquitetura do KortexOS

A D-112 separa as fontes dos dois frontends e prepara sua publicação independente. A API Express/CommonJS continua em `backend/`, com seu próprio lock. Os apps HTML/CSS/ESM e `packages/shared/` são workspaces npm da raiz. O Postgres/Supabase mantém um único histórico SQL em `supabase/migrations/`, com a lista vigente em `supabase/migrations.lock`. [D-112](docs/DECISIONS.md#d-112--m26-fundação-reproduzível-e-transição-modular-dos-apps-sem-migration) · [Plano M26](docs/planning/M26_MONOREPO_ONDAS_00_01.md)

## Fronteiras de código e publicação

| Camada | Responsabilidade e fronteira |
|---|---|
| `apps/business/` | PWA de operação do salão. Contém autenticação Business, telas de gestão, agenda, atendimento, checkout e relatórios. A UI solicita à API os valores e resultados autoritativos. |
| `apps/client/` | PWA pública de agendamento e link pessoal. Consome a API pública com o contexto do salão e, no link pessoal, com uma credencial limitada à visita. Seu artefato exclui telas de ERP, SDK de autenticação Business, engines, código do backend e dados privados. |
| `packages/shared/` | `api-base` resolve o endereço público da API e restringe o override à navegação local. `public-links` monta URLs com slug e token no fragmento. `calendarGrid` (D-127) é o motor puro de calendário (grade do mês, seleção, limites, atalhos, ponto do dia), sem DOM, publicado como `js/calendar-grid.js`; no Business, `js/ui/components/dateCalendar.js` (`createHopeDateCalendar`) o desenha e é o **componente único de calendário** (D-127 fase 2): Agenda, Escalas, Comandas, Caixa, Estorno, Lembretes, Painel, Ganhos e Assinantes; modos `single`, `range`, `multi` e `month`. Não há outro seletor de data no Business. `public/` fornece configuração pública e ícone. Regras de negócio, dados e credenciais de servidor pertencem ao backend. |
| `backend/src/` | Monta os perímetros, valida entradas, autoriza operações, executa regras de domínio e usa `SupabaseRepository` para persistência por tenant e RPCs. A API decide preço, comissão, saldo, estoque, agenda e financeiro. |
| `supabase/` | Schema em PT-BR, integridade, RLS e operações atômicas por RPC. O ledger financeiro é imutável desde 009/D-013. O histórico de metas da 030 também é só de inclusão. |

O build estático usa a lista pública em [`scripts/public-assets.json`](scripts/public-assets.json). `dist/business` e `dist/client` contêm cada app e os assets compartilhados. `dist/legacy` une os dois para preservar os endereços existentes e falha se dois arquivos com o mesmo caminho tiverem bytes diferentes. O workflow `Publicar PWA` publica `dist/legacy` no Pages depois do CI verde da main. A raiz mantém a projeção gerada e versionada. O CI confere a projeção por conjunto e bytes. [Runbook de publicação](RUNBOOK.md)

Business e Cliente mantêm entradas, manifests e service workers próprios. O worker Business usa o escopo relativo `./` e o worker de push do Cliente usa `./cliente-push/`. No modo legado, a preservação da origem e dos escopos mantém o acesso ao armazenamento existente. O service worker Business remove apenas caches antigos do prefixo que administra. A base pública do Cliente é configuração de build Business e, quando ausente, o link usa a origem e o prefixo daquela página. [Build e atualização](RUNBOOK.md)

## Fluxos de referência

| Fluxo | Caminho e garantias |
|---|---|
| Operação autenticada | Business → API Express → `requireAuth` → `authorize(ação)` → serviço, engine e repositório conforme a operação. JWT Supabase Auth resolve identidade e membership. A credencial de integração produz um principal próprio com escopos. O seletor de empresa só escolhe entre vínculos validados. O tenant vem de `req.auth.empresa_id` e o repositório o aplica às operações. O acesso por unidade é validado no contexto, com cobertura parcial dos dados operacionais por unidade. [Identidade e autoria](docs/adr/ADR-005-identity-tenant-rbac-actor.md) |
| Agendamento público | Cliente → `/api/public/agendar/:slug` → contexto do salão resolvido no servidor → catálogo, grade e oferta de um serviço → revalidação → RPC `agendamento_publico_criar` (027). A remarcação usa `agendamento_remarcar` e preserva a reserva original quando a substituição falha. O link pessoal usa token no fragmento e escopo de uma visita. A transação protege a disputa por horário. Há travas, rate limit e pré-checagens locais fora da transação. [Rotas públicas](backend/src/routes/publicBooking.js) · [Contrato da API](docs/API_CONTRACT.md) |
| Checkout e estorno | Business → `/api/checkout/preview` ou `/api/checkout/close` → autorização e validação → resolução de valores e cobertura de assinatura no servidor → cálculo em centavos inteiros. No fechamento, as RPCs `checkout_close_autoria` e `checkout_close_assinatura` persistem os registros de forma atômica conforme a cobertura. A recuperação consulta o resultado anterior e pode reconciliar o vínculo com a agenda. `comanda_estornar` grava lançamentos compensatórios no ledger. [Contrato financeiro](docs/DATA_CONTRACT.md) · [Rotas de checkout](backend/src/routes/index.js) |
| Leituras e alertas | Painel, Cockpit, ganhos e relatórios pedem leituras à API. Serviços e engines produzem totais, indicadores e alertas determinísticos. As ações continuam sujeitas à permissão da rota e à interação do operador. [Métricas](docs/METRICAS_DASHBOARD.md) |

## Oito domínios da M26

A tabela atribui responsabilidade conceitual aos domínios. A contagem é da M26 (01/12): **52 arquivos de engines** em `backend/src/engines/`, inclusive `insights/`; em 27/12 são 57. O mapa orienta futuras fronteiras sem reorganizar o backend nesta onda. [Inventário de origem](docs/planning/M26_BASELINE.md)

| Domínio | Engines | Responsabilidade conceitual |
|---|---:|---|
| Gateway | 0 | Orquestração e adaptação de provedores externos quando autorizados. |
| Core | 24 | Comanda, checkout, caixa, estoque, produto, comissão, estorno e leituras financeiras. Exemplos: `CheckoutInputResolver`, `FinanceEngine`, `PaymentEngine` e `insights/saudeFinanceira`. |
| Capacity | 10 | Escala, disponibilidade, grade, política de agenda, lista de espera e ocupação. Exemplos: `SlotEngine`, `ScheduleEngine` e `insights/ocupacaoRealizada`. |
| Flow | 4 | Atendimento, marcadores, recorrência e régua operacional de faltas. |
| Growth | 10 | Regras e ciclos de assinatura, metas, retenção, desempenho, ranking e mix comercial. Exemplos: `AssinaturaCicloEngine` e `insights/metasHistorico`. |
| Link | 1 | Lembretes e sua interface com canais de comunicação. `ReminderEngine` fica no backend. |
| AI | 3 | Cockpit, contrato de insight e oportunidades. As três engines usam regras determinísticas. |
| Trust | 0 | Identidade, autoria, autorização, segurança e integridade do banco nos módulos de auth, middleware, security e Supabase. |

## Dependências de evolução

- **Gateways, adapters e outbox — código integrado, ativação BLOQUEADA.** Integrações externas de pagamento e faturamento dependem de provedores e decisões próprias. Uma integração futura passa por orquestrador e adapters, com verificação e deduplicação dos eventos antes da persistência autoritativa. O checkout que existe registra formas de pagamento e suas regras no ledger. O orquestrador, o adapter Pix, a caixa de entrada de webhook e a outbox existem no código desde a `038` (D-122), sem fornecedor ativo. [Integrações futuras](docs/planning/INTEGRACOES_FUTURAS.md)
- **Identidade de cliente — PARCIAL.** O número compartilhado por uma família continua sujeito à deduplicação atual da RPC 027. Carteira, histórico B2C e reserva pública de uma visita com vários serviços dependem de decisões próprias. [Proposta Cliente](docs/planning/APP_CLIENTE_ARQUITETURA.md)
- **Multi-instância e unidade — PARCIAL.** Rate limit e algumas travas são locais ao processo. A cobertura operacional por unidade permanece parcial. A validação de fronteira e a autorização para escala constam no [Estado do Projeto](docs/PROJECT_STATE.md).
