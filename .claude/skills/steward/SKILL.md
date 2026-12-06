---
name: steward
description: Como trabalhar no HOPE OS / KortexOS sem violar as regras do projeto — ordem de leitura, bloqueios, gates (offline, integrado, E2E da PWA), classificação de achados e formato de entrega. Use antes de qualquer mudança de código, ao conduzir PRs e ao validar a PWA.
---

# Steward
Aplique AGENTS.md para boot, bloqueios, Git, classificação, saída e orçamento. Use TESTING.md para selecionar gates e pré-requisitos.
- Projeto Supabase kortex-os-v2-staging (hyzoocmmtmjlgdyifwhu) pertence a outro ambiente; nunca misturar dados com HOPE OS.
- Escrita humana exige autoriaDe(req.auth); serviços recebem req.auth.empresa_id explicitamente.
- Teste puro entra nos agregados offline pertinentes; banco usa supabase/tests/gate_*.sql. test:inventory detecta órfãos.
- CI vermelho requer diagnóstico com evidência; não desabilite gates.
- Falha que exige migration fica BLOQUEADA até autorização; aplicação não pode simular garantia de banco.
- Em produção, execute somente o procedimento e escopo autorizados; resultados locais não provam homologação.

## 4. E2E da PWA sem Supabase
```bash
npm run dev:api                                       # terminal 1: API real + banco e Supabase Auth em memória
npm run dev:web                                       # terminal 2: build e servidor com CSP sobre dist/legacy
# abrir: http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api
# logins (senha dev12345): admin@dev.local, recepcao@dev.local, profissional@dev.local, novo@dev.local (sem vínculo)
```
- **Jeito oficial:** `npm run test:e2e -- [nomes...]` constrói os artefatos e sobe servidor com CSP e API de memória nova por roteiro; sem nomes roda todos. Lista em `CASOS` de `backend/tests/e2e/run-all.js`. Portas 5599/3399 livres; o smoke monorepo usa também 5601/5602. Não matar processos de outra tarefa. Para ir a Gestão ou à Conta num teste novo, use `backend/tests/e2e/navegacao.js` (D-061).
- Roteiro isolado, com a API recém-iniciada: `NODE_PATH=$(npm root -g) node backend/tests/e2e/<nome>.e2e.js`.
- Links de convite/recuperação do dev aparecem no console da API e em `GET /__links`; estado em `GET /__db/<tabela>`.
- Playwright/Chromium: usar instalação disponível e configuração descrita em `TESTING.md`; os caminhos dependem do executor.
- Autocomplete (`FuzzyField`): `page.locator('#<input> ~ div [data-value]').first().click()` — teclado não seleciona. Avisos de sucesso são toast (ler `body`, não `#banner`).
- Mudou JS/CSS da PWA → subir `CACHE_NAME` em `apps/business/service-worker.js` (e listar arquivo novo em `SHELL_ASSETS`), depois `npm run compat:sync`. Preservar o filtro de caches próprios e o escopo existente.
- Parar servidores pelo PID lendo `/proc/*/cmdline` num script; `pkill -f`/`pgrep -f` com padrão presente na própria linha de comando mata o shell.
