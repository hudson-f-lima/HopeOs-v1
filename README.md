# HOPE OS → KortexOS™

Sistema operacional para beauty tech com agenda, comandas e caixa, assinaturas, comissões, cockpit do gestor e cadastros. A API usa Node.js 22 e Express, o banco é Supabase/Postgres e as PWAs usam HTML, CSS e JavaScript ESM.

**Em desenvolvimento e teste, sem uso real.** O estado operacional está em [Estado do projeto](docs/PROJECT_STATE.md#estado-atual). Os guias de trabalho e as decisões estão no [Índice documental](docs/INDEX.md).

## Estrutura do repositório

| Caminho | Conteúdo |
|---|---|
| `apps/business/` | Fontes da PWA de operação do salão, incluindo `index.html`, `js/ui/` e `service-worker.js` |
| `apps/client/` | Fontes do agendamento público (`agendar.html`) e do link pessoal (`meu-horario.html`) |
| `packages/shared/` | Resolução de base da API, construção de links e assets públicos compartilhados, como configuração e ícone |
| `backend/` | API Express, regras de negócio, testes offline, E2E e scripts operacionais |
| `supabase/` | Migrations versionadas (inventário e hashes em `supabase/migrations.lock`), rollbacks, gates SQL e testes de concorrência |
| `docs/` e `frontend/` | Documentação vigente e histórico, incluindo protótipos na pasta `frontend/` |

Os assets da PWA versionados na raiz formam uma projeção gerada. O Pages publica `dist/legacy` pelo workflow `Publicar PWA`. Edite as fontes em `apps/` ou `packages/shared/` e execute `npm run compat:sync`. O CI usa `npm run compat:check` para conferir o conjunto de arquivos e seus bytes. [Arquitetura](ARCHITECTURE.md) · [D-112](docs/DECISIONS.md#d-112--m26-fundação-reproduzível-e-transição-modular-dos-apps-sem-migration)

## Desenvolvimento local

Use o Node 22 fixado em [`.node-version`](.node-version) (faixa aceita em `engines` do `package.json`), npm e Python 3 para servir a PWA localmente. Execute na raiz:

```bash
npm run setup
npm test
npm run build
```

`setup` roda `npm ci` na raiz para os workspaces dos apps e do shared e `npm --prefix backend ci` para o backend, cada um com seu lock. O gate local roda sem segredos, Supabase ou `data/*.json`. O build gera `dist/business`, `dist/client` e `dist/legacy`. Para construir um alvo, use `npm run build:business`, `npm run build:client` ou `npm run build:legacy`. [Testes](TESTING.md)

Para navegar localmente, execute `npm run dev:api` e `npm run dev:web` em terminais separados. A API de memória escuta na porta **3399**. O servidor local gera os artefatos e serve `dist/legacy` na porta **5599**, com a mesma CSP declarada em `render.yaml`.

- [Business local](http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api). Contas de dev `admin@dev.local`, `recepcao@dev.local` e `profissional@dev.local`, com senha `dev12345`.
- [Agendamento local](http://127.0.0.1:5599/agendar.html?s=salao-dev&apiBase=http://127.0.0.1:3399/api). Inicie a API com `DEV_PUBLIC_SLUG=salao-dev npm run dev:api` para habilitar o salão sintético.

A API conectada a um banco usa `npm --prefix backend start` e lê as variáveis de [`backend/src/config/env.js`](backend/src/config/env.js). Use credenciais exclusivas do ambiente de desenvolvimento.

## Segurança e banco

- A API resolve o tenant autenticado em `req.auth.empresa_id` e valida permissões por rota. `empresa_id` vindo da query ou do corpo não determina o tenant.
- O frontend recebe somente configuração pública. Credenciais Supabase com privilégios de servidor ficam no backend.
- JWT do Supabase Auth é o fluxo de sessão. A autenticação pelo token legado `API_ACCESS_TOKEN` foi removida: um valor ainda configurado é recusado (`LEGACY_AUTH_DISABLED`), e a flag `LEGACY_TOKEN_AUTH_ENABLED` é ignorada.
- O agendamento pelo link público depende de habilitação, aviso de privacidade aprovado e Red Team conforme D-014.
- A integração Supabase aplica as migrations autorizadas no merge na `main` (D-010). Cada migration exige decisão do Platform Owner e linha em `supabase/migrations.lock`. [Banco e migrations](supabase/README.md) · [Estado em produção](docs/PROJECT_STATE.md)
