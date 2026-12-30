---
paths:
  - "apps/**"
  - "packages/shared/**"
  - "scripts/public-assets.json"
---
# PWA — regras contextuais
- Escape texto livre com escapeHtml; não mudar CSP.
- Edite apenas fontes canônicas e sincronize espelhos por compat:sync; confirme compat:check.
- Shell Business: revise SHELL_ASSETS e preserve escopo dos caches; não altere CACHE_NAME (gerado por conteúdo). Em conflito nessa linha, preserve main.
- Reutilize skill de UI/UX ou QA conforme intenção, sem carregar ambas por padrão.
