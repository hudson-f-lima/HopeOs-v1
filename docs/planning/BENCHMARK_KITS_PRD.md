# PRD — Aproveitamento do benchmark de kits SaaS (2026-12-23)

Contrato técnico: [SPEC](BENCHMARK_KITS_SPEC.md). Execução: [PROMPT_DEV](BENCHMARK_KITS_PROMPT_DEV.md).
Base: `origin/main@37f6668`. Zero migration, zero fornecedor, zero regra financeira nova.

## Problema
Seis kits foram comparados por leitura de código (nada foi executado): JDIZM/supabase-express-api,
KhaledSaeed18/node-express-boilerplate, makeitcount/saas-express-starter-kit,
Edraid/nextjs-supabase-saas-starter, Saas-Starter-Kit/Saas-Kit-supabase e wasp-lang/open-saas.
Nenhum justifica troca de stack. As lacunas reais do HopeOS são de operação, não de arquitetura.

## Objetivos e métricas
| # | Objetivo | Métrica de aceite |
|---|---|---|
| O1 | Achar no log a requisição que o usuário informou ao suporte | 100% das linhas de acesso com o mesmo valor de `X-Request-Id` |
| O2 | Detectar vulnerabilidade no código e dependência desatualizada sem ação manual | CodeQL executado em PR; Dependabot configurado |
| O3 | Conter um cliente autenticado em laço, sem bloquear os colegas | N+1 → 429 só para o mesmo ator; desligado por padrão |
| O4 | Provar que cliques simultâneos geram um só efeito onde ainda não havia prova | Gate de corrida com controle negativo |

## Situação dos itens avaliados
| Item | Situação | Destino |
|---|---|---|
| ID da requisição na linha de acesso | PARCIAL: só saía nas linhas de erro | Esta entrega |
| CodeQL / Dependabot | AUSENTE (`npm audit` já roda no CI) | Esta entrega |
| Limite de uso autenticado | PARCIAL: só login, agendamento público e portal | Esta entrega, desligado |
| Chave de idempotência do caixa na PWA | Defeito achado pelo Red Team: 401, 408, 425 e 429 descartavam a chave e permitiam lançamento em dobro | Corrigido nesta entrega |
| Testes de corrida | PARCIAL: checkout, estorno, série, inbox e carteira já têm | Esta entrega, só o que falta |
| Checagem de RBAC no boot | REAL no CI (RT-20) | Rejeitada: duplicaria a prova e um falso positivo derrubaria a API |
| Catálogo de ações de auditoria | Sem textos dispersos que o justifiquem | Rejeitada |
| Interface de provedor de cobrança | REAL: `PaymentOrchestrator`, `StripeAdapter`, `PixAdapter` | Nada a criar |
| Rota HTTP de webhook, billing e worker do outbox | BLOQUEADO (`PROJECT_STATE.md`, Pagamentos) | Depende do fornecedor e de Red Team próprio |
| E-mail transacional | AUSENTE | Depende de fornecedor (SMTP) |
| Autocadastro de salão | AUSENTE | Decisão do Owner e provável migration |

## Fora do escopo
TypeScript, Prisma, Drizzle, Zod, Next, Wasp, Redis/Bull, CSRF por cookie (a API usa Bearer),
tenant por cabeçalho e políticas RLS para acesso direto do cliente ao banco.

## Riscos
| Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|
| Limite baixo demais trava a recepção em dia cheio | média | alto | Desligado por padrão; ligar só após medir o pico por usuário |
| Limite em memória não vale entre instâncias | certa | baixo hoje | Limitação registrada; revisar ao escalar |
| Alertas antigos do CodeQL geram ruído | média | baixo | Triagem fora deste PR; o check não é obrigatório |
| PRs do Dependabot consomem CI | média | baixo | Mensal, agrupado, no máximo 2 abertos por ecossistema |

## Decisões do Owner (D-144, 2026-12-23)
1. Cobrança: Asaas. A ativação espera sandbox, migration e Red Team.
2. `API_RATE_LIMIT_MAX`: desligado até medir o pico por usuário.
3. E-mail e autocadastro: aguardar; escolher por custo-benefício. Sem migration por enquanto
   ([inventário](MIGRACOES_PENDENTES.md)).
