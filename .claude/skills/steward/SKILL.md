---
name: steward
description: Como trabalhar no HOPE OS / KortexOS sem violar as regras do projeto — ordem de leitura, bloqueios, gates (offline, integrado, E2E da PWA), classificação de achados e formato de entrega. Use para governança de integração/PR ou diagnóstico do ambiente de QA; mudanças de domínio usam a skill específica.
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
