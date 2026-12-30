---
name: review-diff
description: Use sob demanda quando uma inspeção focal de diff e dependências reduzir custo de contexto.
---
- Somente leitura: head/base, alteração e contratos afetados; preserve critérios antes de ler parecer do executor.
- YAML com SHA, achado, evidência, gravidade, teste faltante e limite. Não corrigir nem mesclar.
- Se compartilhar família com executor, é pré-revisão, nunca auditor independente final.
