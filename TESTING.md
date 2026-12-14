# Testes do KortexOS

Use Node **22**, na versão definida em .node-version e rode os comandos da raiz do repositório, a menos que o comando indique outro diretório. Consulte o [estado canônico](docs/PROJECT_STATE.md#m26-handoff) para os resultados da revisão M26.

## QA focal
Use o contrato de AGENTS.md. `npm run test:ai -- <alias>` valida dinamicamente aliases `test:*` offline de `backend/package.json` (excluindo `test:gate`, `test:offline`, `test:tenant-boundary`, `test:e2e*` e `test:sql*`).
Para spec node:test, use node --test --test-reporter=dot <spec>; scripts com runner próprio seguem seu comando real.
Guarde saída completa e exit code; mostre até 15 linhas úteis. Duas tentativas com evidência nova no máximo.
Os gates de integração abaixo continuam exigidos no respectivo ambiente e escopo.

## Gate local reproduzível

```bash
npm run setup
npm test
```

| Comando | Cobertura |
|---|---|
| `npm test` ou `npm run test:gate` | Gate de arquitetura, suíte offline do backend, finance e product com catálogo sintético versionado. O script usa variáveis de teste fictícias e roda sem Supabase ou `data/*.json`. |
| `npm run test:architecture` | Testes do build e dos limites de publicação, inventário de testes, projeção gerada e trava das migrations. |
| `npm run test:inventory` | Classificação dos testes do backend entre locais e de integração. Um teste órfão ou script ausente falha no gate. |
| `npm run compat:check` | Confere conjunto e bytes da projeção gerada na raiz. Depois de editar fontes, rode `npm run compat:sync` antes de verificar. |
| `npm --prefix backend run test:gate` | Agregado histórico do backend, com gate tenant que precisa de um Supabase externo ao processo. Use ambiente descartável, pois há escrita de dados. Este comando fica fora do gate local e do CI. |

Para rodar apenas o offline histórico, o comando é `API_ACCESS_TOKEN=ci-dummy-token SUPABASE_URL=https://example.invalid SUPABASE_SECRET_KEY=ci-dummy-key npm --prefix backend run test:offline`. Para reproduzir as configurações completas de teste da raiz, use [`scripts/run-offline-gate.mjs`](scripts/run-offline-gate.mjs).

## E2E de navegador

O runner gera os artefatos necessários e serve `dist/legacy` com a CSP de [`render.yaml`](render.yaml) na porta **5599** e sobe uma API de memória nova na **3399** para cada roteiro. O caso `monorepo` sobe também os artefatos isolados Business e Cliente em **5601** e **5602**. Encerre seus servidores de desenvolvimento com `Ctrl+C` antes de rodar a suíte. Se alguma porta continuar ocupada, confira qual processo a usa e encerre somente o servidor que você iniciou.

Instale o Playwright **1.56.1** e o Chromium à parte, como no CI. Em Linux, instale também as dependências do Chromium requeridas pelo Playwright (`--with-deps` no CI).

```bash
PLAYWRIGHT_TEST_DIR=$(mktemp -d)
npm --prefix "$PLAYWRIGHT_TEST_DIR" install --no-audit --no-fund playwright@1.56.1
"$PLAYWRIGHT_TEST_DIR/node_modules/.bin/playwright" install chromium
export NODE_PATH="$PLAYWRIGHT_TEST_DIR/node_modules"

npm run test:e2e
npm run test:e2e -- monorepo
```

Sem filtro, o runner lista **79 roteiros** em `CASOS` de [`backend/tests/e2e/run-all.js`](backend/tests/e2e/run-all.js) (com seleção cirúrgica por impacto via `select-cases.js` em PRs). O smoke M26 verifica os artefatos em origens separadas, prefixos, links com query e fragmento, fronteira do app Cliente e atualização da PWA. Evidência de resultado deve incluir revisão, comando e saída.

Em ambiente Cloud com proxy, o cliente de rede do Playwright e o Chromium precisam usar o proxy configurado, respeitar `NO_PROXY` para as APIs locais e acessar o armazenamento de confiança com a CA fornecida pelo executor. Falhas de certificado ou conexão de fontes externas são falhas de ambiente que devem ser diagnosticadas e registradas. Mantenha a validação TLS ativa. O CI padrão não precisa de adaptação de proxy.

## Integração tenant

`npm run test:integration` roda unicamente `test:tenant-boundary` do backend. Prepare um **Supabase local, isolado e descartável** com schema e dados sintéticos para a empresa de teste. Configure `KORTEX_TEST_DB_DISPOSABLE=true`, `SUPABASE_URL` HTTP(S) loopback (`localhost`, `127.0.0.1` ou `[::1]`), `SUPABASE_SECRET_KEY` ou `SUPABASE_SERVICE_ROLE_KEY`, um JWT de usuário local vigente em `KORTEX_TEST_USER_JWT` e o UUID da empresa sintética em `KORTEX_TEST_EMPRESA_ID`. O usuário da fixture deve ter membership ativa de admin nessa empresa. O gate escreve dados. Use credenciais exclusivas dessa instância e autorização de escrita nesse ambiente.

O runner rejeita URLs fora de loopback e força o token legado apenas para esse gate. A validação do guard local e a cobertura offline não constituem uma execução tenant contra Supabase. O resultado da integração pertence ao [estado canônico](docs/PROJECT_STATE.md#m26-handoff).

## Gates SQL

```bash
bash supabase/tests/check_migrations.sh
WITH_ROLLBACK=1 supabase/tests/run.sh
```

Aponte `PGHOST`, `PGPORT`, `PGUSER` e a autenticação local para um **Postgres 16 descartável**. `run.sh` derruba e recria o banco `TEST_DB` (padrão `hopeos_migrations_test`). Exercita migrations 001–042, gates, concorrência, controles negativos, backfills, backup e restauração, rollback 007–042 e reaplicação. A 042 exige três disputas concorrentes com um vencedor por cenário (espera × espera, espera × link público comum e disputa de recurso físico entre dois profissionais), com a mensagem `Horário não está mais disponível` para os perdedores. O script também cobre escritores diretos pela RPC legada e por `INSERT`, como provas adicionais do guard no banco. Split-Time e ofertas automáticas continuam desligados na aplicação. O shim local exercita PostgreSQL e não fornece um Supabase completo para o gate tenant. [Procedimento do banco](supabase/README.md)

Os jobs `Gates offline`, `E2E da PWA` e `Migrations + gates SQL` estão em [`.github/workflows/ci.yml`](.github/workflows/ci.yml). Registre os resultados contra o SHA testado e use o [estado do projeto](docs/PROJECT_STATE.md) para provas externas e pendências.

## Prontidão da saída App Barber (local, sem migration)

`node scripts/check-saida-readiness.mjs --json --check-parity` lê somente o lock/arquivos locais e executa a fixture D-137 no modo alvo, em diretório temporário vazio e com ambiente controlado. Não consulta produção nem aplica SQL. Exits: 1 bloqueado, 2 uso inválido, 3 desconhecido/infra, 0 apenas PARCIAL local; nenhum exit libera pagamentos. Na base 6efb412, exit 1 é esperado (045 ausente e leitores divergentes).

`node --test --test-reporter=dot tests/saida-readiness.test.mjs` comprova o contrato e controles negativos; a suíte da raiz já integra `npm run test:architecture`. Hashes UP/DOWN corretos não certificam semântica SQL ou aplicação remota. Snapshot identifica commit base e árvore limpa/alterada. Saída bruta do processo filho não é publicada.
