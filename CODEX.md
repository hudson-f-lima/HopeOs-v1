# CODEX.md — Guia para agentes de código

Para quem escreve código neste repositório (Claude Code, Codex/GPT, Cursor, Copilot). Leia **antes**, nesta ordem: `AGENTS.md`, `CLAUDE.md`, `docs/INDEX.md`, `docs/PROJECT_STATE.md`. Este guia não guarda estado; o estado vive só no `PROJECT_STATE.md`. Atualizado em 2026-12-01.

## Stack e estrutura
- A API usa Node 22.22.0 e Express (`backend/src/`), com lock próprio. O banco é Supabase/Postgres (`supabase/migrations/001–030`). As fontes das PWAs HTML/CSS/ESM estão em `apps/business/` e `apps/client/`, com contratos públicos em `packages/shared/`. O build estático gera `dist/business`, `dist/client` e `dist/legacy`. [Arquitetura](ARCHITECTURE.md)
- **Regra-mãe:** o backend é a fonte de verdade para dinheiro, comissão, estoque, agenda e ledger. O frontend nunca calcula taxa, comissão, gorjeta ou líquido: pede prévia ao backend.
- A projeção gerada na raiz preserva o Pages legado (`main:/`). Edite as fontes em `apps/` ou `packages/shared/` e gere a projeção com `npm run compat:sync`. A integração Supabase aplica as migrations autorizadas no merge na `main` (D-010). [Publicação e reversão](RUNBOOK.md) · [Estado em produção](docs/PROJECT_STATE.md)

## Como rodar e testar

Na raiz e com o Node definido em `.node-version`:

```bash
npm run setup
npm test
npm run build
```

- `npm run setup` instala workspaces da raiz e backend com `npm ci` separados. `npm test` chama o gate local da raiz, que roda arquitetura, suíte offline, finance e product com fixture sintética.
- Para navegar com a API e banco em memória, use `npm run dev:api` (3399) e `npm run dev:web` (5599) em terminais separados. O web serve `dist/legacy`. [Logins e links locais](README.md#desenvolvimento-local)
- Para E2E, instale Playwright 1.56.1 e Chromium à parte e exporte `NODE_PATH` como no CI. Rode `npm run test:e2e` ou `npm run test:e2e -- monorepo`. Encerre seus servidores de dev antes da suíte. [Testes](TESTING.md#e2e-de-navegador)
- Integração tenant (`npm run test:integration`) exige Supabase loopback isolado, descartável e com dados de teste. O agregado legado `npm --prefix backend run test:gate` depende de Supabase externo ao processo e fica fora do CI. [Integração](TESTING.md#integração-tenant)
- `bash supabase/tests/check_migrations.sh` confere a trava SQL e integra o gate local. O ciclo SQL completo exige Postgres 16 descartável. [Gates SQL](TESTING.md#gates-sql)
- O CI roda gates offline, E2E da PWA e migrations + gates SQL. Atribua resultados à revisão que executou cada comando. `monitor.yml` mantém as verificações agendadas de produção.

## Onde mexer
| Área | Local |
|---|---|
| Rotas (uma por área) | `backend/src/routes/<area>.js`; as mais antigas ficam em `routes/index.js`. Montagem em `backend/src/app.js` |
| Permissão de cada rota | `authorize('<ação>')` do `backend/src/auth/rbac.js`; catálogo fino em `auth/permissoes.js` |
| Regras de negócio puras | `backend/src/engines/` (sem I/O, dinheiro em **centavos inteiros**) |
| Validação de entrada | `backend/src/validators/` |
| Banco (acesso) | `backend/src/repositories/SupabaseRepository.js` e o espelho em memória `backend/src/dev/memoryBackend.js` |
| Migrations | `supabase/migrations/` (**exige autorização**); rollback em `supabase/rollback/`; gate em `supabase/tests/gate_NNN.sql` |
| Business | Em `apps/business/`: telas em `js/ui/<tela>.js`, estado em `js/state.js`, chamadas em `js/api.js` e utilitários em `js/utils.js` |
| Cliente | `apps/client/` contém `agendar.html`, `meu-horario.html` e seus módulos ESM |
| Módulos e assets públicos | `packages/shared/src/` e `packages/shared/public/`; publicação em `scripts/public-assets.json` |
| Service workers | `apps/business/service-worker.js` (atualize `SHELL_ASSETS` e `CACHE_NAME` ao mudar o shell) e `apps/client/sw-cliente.js` |
| Testes | `backend/tests/*.test.js` (gates), `backend/tests/e2e/*.e2e.js` (PWA), `supabase/tests/` (SQL) |

## Onde NÃO mexer
| Área | Motivo |
|---|---|
| Projeção estática gerada na raiz | Altere a fonte e rode `npm run compat:sync` |
| `supabase/migrations/001–030` | O CI reprova arquivo editado ou apagado |
| Migration **031+** | Só com autorização do Platform Owner registrada em `docs/DECISIONS.md`, linha em `supabase/migrations.lock` e decisão própria |
| Cálculo financeiro no frontend | Regra-mãe: backend é a verdade |
| `service_role` / `SUPABASE_SECRET_KEY` no frontend | Nunca |
| `empresa_id` vindo de body ou query | O tenant vem só de `req.auth.empresa_id` |
| `docs/historico/`, `docs/audit/`, prompts históricos | Evidência do dono (`AGENTS.md`): não sobrescrever nem comprimir. `docs/historico/` **não representa o estado atual** |
| Banco de produção | Sem SQL, dado ou deploy sem autorização explícita |

## Como entregar uma funcionalidade (modelo: Cockpit, D-064)
1. **Motor puro** em `engines/` (testável sem banco). 2. **Rota** com `authorize(...)`; `empresa_id` só do token. 3. **Gate** em `backend/tests/<nome>-gate.test.js`, com números calculados à mão e **controle negativo** (quebre a regra, veja o teste cair, restaure); registre em `package.json` do backend no script `test:<nome>` e no agregado adequado ao ambiente. 4. **Tela Business** em `apps/business/js/ui/`, com `init...()` em `apps/business/js/app.js`. 5. **Assets publicados** na lista pública, shell Business no service worker (`SHELL_ASSETS` + `CACHE_NAME`) e projeção gerada com `npm run compat:sync`. 6. **E2E** em `backend/tests/e2e/` e entrada em `CASOS` de `run-all.js`. 7. **Docs:** `DECISIONS.md` (novo `D-0xx`), `PROJECT_STATE.md`, `CHANGELOG.md`, `API_CONTRACT.md` e `node backend/scripts/docs/gerar-indice-rotas.js > docs/ROTAS.md`.

## Armadilhas que o projeto já pagou
- **Toda rota precisa de `authorize`** (RT-20 reprova). Rota pública entra na lista `ROTAS_SEM_RBAC` do `redteam-gate`, com justificativa.
- **Nada de `${nome}` em HTML** sem `escapeHtml`, e nomes vindos do servidor em mensagens usam concatenação (RT-13 varre o `js/`).
- **Log de erro 4xx em uma linha, sem dado pessoal** (RT-10): mascare telefone e nome.
- **Data em teste:** nunca dependa de `new Date()` contra fixture fixa; injete o relógio (`config/clock.js`). Nos E2E o navegador roda em `America/Sao_Paulo`.
- **Segunda/domingo:** teste de agenda que assume dia útil quebra aos domingos; defina escala para os sete dias.
- **Navegação nos E2E:** use `backend/tests/e2e/navegacao.js` (`irParaGestao`, `irParaConta`, `sairDaConta`); mudança de menu ajusta um arquivo só (D-061).
- **Erro de RPC do banco:** traduza no repositório (`erroDaAgenda`). Antes de D-063, o HS412 saía como 500 no banco real porque só o espelho em memória traduzia: **teste sempre também contra o comportamento do banco real**, não só do espelho.
- **Evento de agenda, dinheiro e ledger são imutáveis.** Corrija com estorno ou evento novo, nunca com `UPDATE` em linha financeira.
- **Dois agentes em paralelo:** cada um no seu branch, e `main` é a fonte. O **número `D-0xx` colide** quando dois branches criam decisão ao mesmo tempo (aconteceu com D-056/D-057): antes de mesclar, confira o último `D-` da `main`, renomeie o seu e, se uma migration cita o número no cabeçalho, atualize o sha em `supabase/migrations.lock`. Conflito em `PROJECT_STATE.md`/`DECISIONS.md`: junte as duas entradas, não escolha uma. Em branch alheio, faça merge, nunca rebase nem force-push.

## Commits e PR
- Mensagem curta e descritiva, em português, citando a decisão: `Cockpit do gestor orientado a decisão (D-064, sem migration)`. Prefixos `docs:` e `fix(escopo):` são aceitos. Sem segredo, credencial, dado pessoal ou nome de cliente em commit, PR ou documento.
- PR como **rascunho**, com o que mudou, o que foi testado (e como) e o que **não** foi verificado. O merge é decisão do Platform Owner; nunca mescle por conta própria.
- Antes de pedir revisão, execute o gate da raiz e o E2E, registre a revisão e os resultados e confira o diff. Exclua `.env` e `data/*.json` do commit. Alterações em `supabase/migrations/` exigem autorização registrada.

## Variáveis de ambiente (nomes; valores só no Render ou em `.env` local, nunca no Git)
`PORT` (padrão 3333), `NODE_ENV`, `APP_TIMEZONE`, `APP_PUBLIC_URL`, `CORS_ORIGIN`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (ou `SUPABASE_SERVICE_ROLE_KEY`), `SUPABASE_PUBLISHABLE_KEY`, `DEFAULT_EMPRESA_ID`, `API_ACCESS_TOKEN` e `LEGACY_TOKEN_AUTH_ENABLED` (legado, controle por flag), `AUTH_*_ENABLED` (login social, link e código: desligados até prova externa), `PUBLIC_BOOKING_*` (agendamento pelo link: ausente = desligado), `VAPID_*` (lembrete por push), `WHATSAPP_ENABLED`, `SMS_ENABLED`. A lista completa e os padrões da API estão em `backend/src/config/env.js`. Para `KORTEX_CLIENT_PUBLIC_URL`, configuração pública apenas do alvo Business, consulte o [runbook](RUNBOOK.md#publicação-e-compatibilidade).

## Estado e continuidade

Use o [Estado do Projeto](docs/PROJECT_STATE.md) para bloqueios, validações em produção e handoff. [Handoff M26](HANDOFF.md) · [Tarefas M26](TASKS.md)
