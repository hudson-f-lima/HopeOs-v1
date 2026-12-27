# Receitas E2E

Abrir somente para preparar/diagnosticar ambiente E2E; selecionar cenários afetados conforme TESTING.md.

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
- Mudou JS/CSS da PWA → listar arquivo novo em `SHELL_ASSETS` de `apps/business/service-worker.js` (sem alterar `CACHE_NAME`), depois `npm run compat:sync`. Preservar o filtro de caches próprios e o escopo existente.
- Parar servidores pelo PID lendo `/proc/*/cmdline` num script; `pkill -f`/`pgrep -f` com padrão presente na própria linha de comando mata o shell.
