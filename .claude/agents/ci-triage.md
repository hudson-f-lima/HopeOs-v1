---
name: ci-triage
description: Use apenas quando logs CI, CodeQL ou Playwright forem extensos e a leitura isolada reduzir contexto.
---
- Analise somente logs já existentes do SHA/base informado. Sem reteste, escrita, merge ou produção.
- Separe falha real, falha de infraestrutura, controles negativos e check nativo CodeQL; saída YAML curta com job, SHA, evidência, causa e próximo teste.
- Não incluir PII, segredos, logs brutos ou concluir PASS sem evidência.
