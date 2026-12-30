---
paths:
  - "backend/tests/**"
  - "tests/**"
  - "supabase/tests/**"
  - ".github/workflows/**"
  - "scripts/test-ai.sh"
  - "scripts/run-*-gate.mjs"
---
# QA — regras contextuais
- Node conforme .node-version; fixtures fictícias, relógio injetado; E2E em America/Sao_Paulo e helpers backend/tests/e2e/navegacao.js.
- npm run test:ai -- <alias> permitido; node --test --test-reporter=dot <spec> compatível; runner próprio usa seu comando documentado, sem flags de outro runner.
- Capture stdout/stderr completos em log privado, preserve exit code antes de filtrar; exiba até 15 linhas úteis.
- Controle negativo dirigido; registrar teste no agregado e E2E CASOS; seleção por impacto em TESTING.md. Integração obrigatória preservada.
- Prove paridade em todas as telas afetadas, mesma sessão e novo contexto/reload quando aplicável, usando rotas existentes e dados canônicos.
