---
name: steward
description: Governança de integração/PR e diagnóstico do ambiente de QA do HOPE OS (CI vermelho, gates, E2E que não sobe). Mudança de domínio usa a skill específica.
---

# Steward
Aplique AGENTS.md para boot, bloqueios, Git, classificação, saída e orçamento. Use TESTING.md para selecionar gates e pré-requisitos.
- Projeto Supabase kortex-os-v2-staging (hyzoocmmtmjlgdyifwhu) pertence a outro ambiente; nunca misturar dados com HOPE OS.
- Escrita humana exige autoriaDe(req.auth); serviços recebem req.auth.empresa_id explicitamente.
- Teste puro entra nos agregados offline pertinentes; banco usa supabase/tests/gate_*.sql. test:inventory detecta órfãos.
- CI vermelho requer diagnóstico com evidência; não desabilite gates.
- Falha que exige migration fica BLOQUEADA até autorização; aplicação não pode simular garantia de banco.
- Em produção, execute somente o procedimento e escopo autorizados; resultados locais não provam homologação.

Para preparar ou diagnosticar ambiente E2E, leia [references/e2e.md](references/e2e.md). Demais tarefas usam os gates dirigidos de TESTING.md.
