---
name: steward
description: Como trabalhar no HOPE OS / KortexOS sem violar as regras do projeto — ordem de leitura, bloqueios, gates (offline, integrado, E2E da PWA), classificação de achados e formato de entrega. Use antes de qualquer mudança de código, ao conduzir PRs e ao validar a PWA.
---

# Steward — HOPE OS / KortexOS

## 1. Antes de mexer
1. Ler `AGENTS.md`, os índices `TASKS.md` e `HANDOFF.md` e a seção ativa de `docs/PROJECT_STATE.md`. Estado e handoff vivem **só** no `PROJECT_STATE.md`.
2. Conferir em `docs/DECISIONS.md` se a mudança já tem decisão (D-00x). Feature nova sem decisão registrada = parar e registrar a autorização do Platform Owner primeiro (ver D-006).
3. Fontes autorais da PWA: `apps/business/`, `apps/client/` e `packages/shared/` (D-112). A raiz pública é projeção gerada: editar a fonte, atualizar `scripts/public-assets.json` se houver novo asset e executar `npm run compat:sync`. Não editar a projeção diretamente. Consulte `ARCHITECTURE.md` e `TESTING.md`.

## 2. Bloqueios que nenhuma autonomia genérica libera
Exigem autorização **explícita e específica** do Platform Owner:
- Criar migration 036+ ou tocar 001–035 (qual decisão autorizou cada migration está em `supabase/migrations.lock`); executar SQL em qualquer banco. SQL de rascunho só em Markdown marcado `DRAFT ONLY`.
- Usar o projeto Supabase `kortex-os-v2-staging` (`hyzoocmmtmjlgdyifwhu`): é OUTRO projeto, não misturar com o HOPE OS.
- Mesclar na `main` qualquer mudança em `supabase/migrations/` sem autorização: o merge executa SQL em produção (integração GitHub do Supabase, D-010). Migration nova exige linha em `supabase/migrations.lock` citando a decisão; `supabase/tests/check_migrations.sh` reprova o resto.
- Declarar multi-tenant seguro ou tratar `API_ACCESS_TOKEN` como auth final.
- Avançar V1.5.

Sempre: backend é a fonte de verdade (preço, comissão, estoque, agenda, financeiro); `empresa_id` só de `req.auth`; `service_role` nunca no frontend.
Rota nova de negócio: `authorize('<ação>')` de `src/auth/rbac.js` (o identity-gate C05 falha sem isso); escrita humana usa `autoriaDe(req.auth)`; serviço/repositório sempre recebe `req.auth.empresa_id` explícito.

## 3. Gates
| Gate | Comando | Precisa |
|---|---|---|
| Gate local (CI) | na raiz: `npm test` | `npm run setup`; Node da `.node-version`; sem credenciais reais |
| Trava de migrations (CI) | `supabase/tests/check_migrations.sh` | nenhum |
| Migrations + SQL (CI) | `PGHOST=... PGPORT=... PGUSER=postgres supabase/tests/run.sh` (shim Supabase, 001–035, `gate_*.sql`, concorrência da agenda, do estorno, do atendimento e do link público, controles negativos da 009, rollback) | Postgres 16 limpo |
| Integração tenant | na raiz: `npm run test:integration` | Supabase local descartável e autorização de escrita; variáveis e guard em `TESTING.md`; nunca produção |
| Uma suíte | em `backend/`: `node tests/<nome>.test.js` | ambiente da suíte; ver `TESTING.md` |

- O CI (`.github/workflows/ci.yml`) roda três jobs: gates offline, E2E da PWA e migrations + gates SQL. Nunca declarar "gate verde" citando o integrado sem tê-lo rodado; registrar como DESCONHECIDO.
- Teste novo puro → entra em `test:offline` **e** em `test:gate`. Teste de banco → `supabase/tests/gate_*.sql` (transação com rollback no fim).
- Os dois scripts acima são de `backend/package.json`; `npm run test:inventory` na raiz detecta órfãos. O antigo `backend test:gate` é agregado histórico, inclui integração externa e não é o comando local padrão. Finance/Product usam catálogo sintético versionado.
- Datas em teste: nunca depender de `new Date()` contra fixture com data fixa (o insights-gate quebrou assim). Injetar "agora".
- Postgres local na sessão: `initdb`/`pg_ctl` de `/usr/lib/postgresql/16/bin` como usuário `postgres` em `/var/tmp/...` (o scratchpad não é acessível a esse usuário).
- Prove que o teste pega a regressão: mutação (remover a regra) ou controle negativo (ex.: concorrência sem o lock grava 2).

## 4. E2E da PWA sem Supabase
```bash
npm run dev:api                                       # terminal 1: API real + banco e Supabase Auth em memória
npm run dev:web                                       # terminal 2: build e servidor com CSP sobre dist/legacy
# abrir: http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api
# logins (senha dev12345): admin@dev.local, recepcao@dev.local, profissional@dev.local, novo@dev.local (sem vínculo)
# modo legado: acrescentar &apiToken=dev
```
- **Jeito oficial:** `npm run test:e2e -- [nomes...]` constrói os artefatos e sobe servidor com CSP e API de memória nova por roteiro; sem nomes roda todos. Lista em `CASOS` de `backend/tests/e2e/run-all.js`. Portas 5599/3399 livres; o smoke monorepo usa também 5601/5602. Não matar processos de outra tarefa. Para ir a Gestão ou à Conta num teste novo, use `backend/tests/e2e/navegacao.js` (D-061).
- Roteiro isolado, com a API recém-iniciada: `NODE_PATH=$(npm root -g) node backend/tests/e2e/<nome>.e2e.js`.
- Links de convite/recuperação do dev aparecem no console da API e em `GET /__links`; estado em `GET /__db/<tabela>`.
- Playwright/Chromium: usar instalação disponível e configuração descrita em `TESTING.md`; os caminhos dependem do executor.
- Autocomplete (`FuzzyField`): `page.locator('#<input> ~ div [data-value]').first().click()` — teclado não seleciona. Avisos de sucesso são toast (ler `body`, não `#banner`).
- Mudou JS/CSS da PWA → subir `CACHE_NAME` em `apps/business/service-worker.js` (e listar arquivo novo em `SHELL_ASSETS`), depois `npm run compat:sync`. Preservar o filtro de caches próprios e o escopo existente.
- Parar servidores pelo PID lendo `/proc/*/cmdline` num script; `pkill -f`/`pgrep -f` com padrão presente na própria linha de comando mata o shell.

## 5. Classificação e entrega
- Todo achado: `REAL`, `PARCIAL`, `MOCKADO`, `HARDCODED`, `CRÍTICO`, `BLOQUEADO`, `DESCONHECIDO`, `OBSOLETO` ou `CONTRADITÓRIO`.
- Ao alterar arquivos, fechar com:
```text
FILES_CHANGED:
BLOCKERS_REMAINING:
VEREDITO:
```
- Atualizar `PROJECT_STATE.md` (tabela + handoff), `CHANGELOG.md` e, se for contrato, `docs/API_CONTRACT.md`. Correções documentais in-place; nada de `*_REVISED`/`final`.

## 6. PRs
- Commits pequenos por intenção (fix / feat / ci / docs), mensagem em português.
- CI vermelho num PR próprio é trabalho imediato; nunca pular/desabilitar teste para ficar verde.
- Achado que só se resolve com migration → registrar como P1/BLOQUEADO no `PROJECT_STATE`, não contornar na aplicação fingindo garantia.
