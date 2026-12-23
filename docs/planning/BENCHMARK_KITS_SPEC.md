# SPEC — Aproveitamento do benchmark de kits SaaS

Origem e prioridades: [PRD](BENCHMARK_KITS_PRD.md).

## S1. ID da requisição na linha de acesso
- `backend/src/app.js`: token `rid` do morgan lê `req.id`; formato
  `:method :url :status :response-time ms - :res[content-length] req=:rid`.
- `req.id` é gerado no servidor. Nunca aceitar `X-Request-Id` de entrada: permitiria forjar linhas de log.
- A query continua fora do log.

## S2. Análise estática e dependências
- `.github/workflows/codeql.yml`: `javascript-typescript`, em PR, push na `main` e semanal.
  `contents: read` no workflow; `security-events: write` só no job.
- `.github/dependabot.yml`: npm na raiz e em `/backend`, e GitHub Actions. Mensal, menores e
  correções agrupadas, versões maiores do npm ignoradas. Atualização nunca mescla sozinha.

## S3. Limite de uso autenticado
- `backend/src/middleware/limiteUso.js`, montado logo após `requireAuth`, reutiliza `criarLimitador`.
- Chave: tipo do principal, `empresa_id` e ator (`user_id` ou `credential_id`), só de `req.auth`.
  Por ator e não por empresa: um aparelho em laço não pode parar o salão inteiro.
- `API_RATE_LIMIT_MAX` (padrão `0` = desligado) e `API_RATE_LIMIT_WINDOW_SEC` (padrão `60`).
  Lidos a cada requisição. Valor inválido equivale ao padrão.
- Excesso: 429 `API_RATE_LIMITED`, cabeçalho `Retry-After`, sem executar a rota. A auditoria de
  integração continua registrando a chamada recusada.
- Não cobre: `/api/me`, `/api/auth/*`, `/api/cliente`, `/api/public`, credencial inválida, o custo da
  própria autenticação (a chave depende dela) nem várias instâncias (memória local).
- Pré-requisito na PWA: 401, 408, 425 e 429 mantêm a chave de idempotência do caixa. Descartá-la
  permitia lançar sangria ou fechamento em dobro após resposta perdida (`tests/pwa-caixa-chave.test.mjs`).
- `exposedHeaders` do CORS libera `X-Request-Id` e `Retry-After` para a PWA.

## S4. Provas de corrida
- `backend/tests/corridas-gate.test.js`, por HTTP, contra o backend em memória:
  mesmo horário e profissional em paralelo; convites paralelos ao mesmo e-mail.
- Conferir linhas persistidas, não só status HTTP. Um controle negativo deve mostrar que o detector falha
  quando a proteção é retirada.
- O backend em memória não prova o lock do PostgreSQL; essa prova segue nos gates SQL.

## Gates
`node --test backend/tests/observabilidade-limite-gate.test.js` e
`node --test backend/tests/corridas-gate.test.js`, incluídos em `test:offline` e `test:gate`;
agregado `npm run test:gate`.

## Reversão
S3: variável em `0`. S1, S2 e S4: reverter o commit. Nenhum dado ou schema envolvido.

## Bloqueado: contrato para quando houver fornecedor
Rota montada antes do `express.json` com `express.raw`; assinatura conferida pelo
`WebhookInboxService`; evento não suportado responde 2xx e é registrado; estado da assinatura
confirmado no provedor. Não copiar o "grava antes, apaga se falhar" do open-saas: uma queda no meio
perde o evento. O inbox atual grava e aplica na mesma transação.
