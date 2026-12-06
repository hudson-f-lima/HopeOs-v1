# Consulta dirigida de superfícies

Abra somente a linha da superfície afetada. Os caminhos da API na tabela são relativos a backend/src/. Não execute todas as técnicas em uma rodada focal.

## 2. Superfícies e técnicas
| Superfície | Onde | O que tentar |
|---|---|---|
| Agendamento público | `routes/publicBooking.js`, `apps/client/agendar.html`, `apps/client/js/agendar.js` | slug (maiúsculas, `%2F`, `__proto__`, uuid), enumeração de cliente (status/corpo/headers/tempo número novo × conhecido), rate limit (IPv6 no mesmo /64, `::ffff:`, `X-Forwarded-For`, formatos do WhatsApp incl. celular sem o 9), teto de memória do limitador, mass assignment, `__proto__`, `text/plain`, corpo grande/aninhado, datas (30/02, ISO com hora, dígitos não ASCII, fuso/DST), corrida de dedup e do limite de futuros, buffer/encaixe, `Cache-Control`, CORS, CSP da página, `?apiBase=` |
| Estorno | `routes/index.js` (`/comandas`), `EstornoEngine.js`, `dev/memoryBackend.js`, `supabase/migrations/009_estorno_comanda.sql` | IDOR entre empresas (com/sem `X-Empresa-Id`), papel (recepção, profissional, legado, integração com scope, multi-empresa, rebaixado), idempotência (mesma chave: outro payload, outra comanda, outra empresa), corrida de parciais (pelo **repositório**, o HTTP quase nunca intercala), centavos (propriedade com PRNG fixo), prazo na virada do fuso, relatórios do mês fechado e caixa no dia do estorno |
| Auth/RBAC | `middleware/auth.js`, `auth/rbac.js`, `app.js` | inventário de **todas** as rotas pelo `app._router.stack` (RT-20: `authorize()` marca `rbacAction`; exceções só na lista `ROTAS_SEM_RBAC`), rotas montadas antes do `requireAuth`, spray de e-mails no login, CORS com origens parecidas |
| PWA | `apps/**`, `packages/shared/**`, `render.yaml` e projeção gerada na raiz | todo `innerHTML`/template com nome/rótulo/ícone/código/motivo sem `escapeHtml` (RT-13 varre a projeção; exceção só com justificativa), componentes compartilhados (FuzzyField), `?apiBase=`/`?apiToken=` na URL, CSP do header × hospedagem sem header |
| Logs | `morgan('dev')`, `console.error` | capturar stdout/console (`capturarSaida`) e procurar token, WhatsApp, nome, `Key (…)=(…)` do Postgres |

Para importar módulo da PWA no Node, o helper existente `importarPwa('js/...')` lê a projeção (stubs de `window`/`document`/`localStorage`). Edite as fontes em `apps/`/`packages/shared/` e execute `npm run compat:sync` antes dos gates; o CI confere os bytes da projeção.
