# PROMPT_DEV — Aproveitamento do benchmark de kits SaaS

## Objetivo e autorização
Implementar S1 a S4 da [SPEC](BENCHMARK_KITS_SPEC.md). O Owner pediu o planejamento e a implementação
em sequência em 2026-12-23. Merge, deploy, SQL remoto e ativação do limite em produção não estão incluídos.

## Frentes
| Frente | Arquivos exclusivos | Depende de |
|---|---|---|
| A. Log e limite | `backend/src/app.js`, `backend/src/config/env.js`, `backend/.env.example`, `backend/src/middleware/limiteUso.js`, `backend/tests/observabilidade-limite-gate.test.js` | — |
| B. CI de segurança | `.github/workflows/codeql.yml`, `.github/dependabot.yml` | — |
| C. Corridas | `backend/tests/corridas-gate.test.js` | — |
| D. Red Team | nenhum (só leitura) | A, B, C |
| E. Integração | `backend/package.json`, documentos | A a D |

## Regras
- Teste primeiro; controle negativo em cada proteção; relógio injetado.
- Se C revelar um defeito de produção, relatar com reprodução antes de alterar o código.
- Não alterar `supabase/`, motores financeiros, `backend/src/webhooks/`, `backend/src/saas/`
  nem `backend/src/workers/`.
- Em `apps/`, só a correção da chave do caixa apontada pelo Red Team (`js/ui/caixa.js`) e a versão do cache.
- Não criar dependência npm.

## Conclusão
Gates focais e agregado com exit 0, achados do Red Team tratados, PR rascunho com CI verde.
