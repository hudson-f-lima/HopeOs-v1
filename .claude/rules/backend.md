---
paths:
  - "backend/src/**"
---
# Backend — regras contextuais
- Não reintroduzir API_ACCESS_TOKEN; JWT é o fluxo de sessão, segredos ficam no backend.
- Logs 4xx em uma linha, sem PII ou tokens.
- Traduza erros RPC no repositório; prove paridade PostgreSQL/memoryBackend.
- Confira ordem e alcance das guardas, validação de unidade/FKs e limite de requisições de novas rotas; as invariantes de AGENTS.md continuam obrigatórias.
