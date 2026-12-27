# Runbook operacional do KortexOS

## Preparar uma revisão

1. Confira a revisão atual, o alvo da mudança e os bloqueios no [Estado do Projeto](docs/PROJECT_STATE.md).
2. Para uma alteração de frontend, edite a fonte em `apps/` ou `packages/shared/`. Atualize a lista pública em [`scripts/public-assets.json`](scripts/public-assets.json) quando adicionar, remover ou renomear um asset. Para o shell da PWA Business, atualize o precache quando a lista de arquivos mudar. A versão do cache é gerada na publicação.
3. Execute `npm run setup`, `npm run compat:sync`, `npm test` e `npm run test:e2e`. Revise o diff da projeção e confira os nomes e os caminhos públicos. Gere os artefatos para publicação depois dos testes, com a configuração do destino aprovado. O gate local já executa `compat:check` e a trava de migrations. [Comandos e pré-requisitos](TESTING.md)

A árvore de projeção `js/**/*.js` e `css/**/*.css` é gerenciada pelo build: `compat:sync` remove arquivos públicos que sobraram fora da lista atual, inclusive um rascunho `.js` criado ali. Mantenha trabalho autoral nas apps e revise o diff antes de sincronizar. Uma sobra fora do contrato público, como `.md`, aborta a sincronização antes de alterar arquivos.

## Publicação e compatibilidade

O workflow `Publicar PWA` publica `dist/legacy` no Pages, com o prefixo `/HopeOs-v1/`, depois do CI verde da main, e confere a versão servida. A ponta da main e o CI são conferidos de novo dentro da fila, antes do deploy; revisão superada não vai ao ar. Se uma publicação falhar, acione `Publicar PWA` manualmente em vez de reexecutar a antiga. Requer Settings > Pages > Source = GitHub Actions. Os assets da raiz seguem versionados como projeção da D-112. O Blueprint em [`render.yaml`](render.yaml) prepara o estático para `npm ci && npm run build:legacy` e `dist/legacy`. Confira a revisão e a configuração efetivas antes de tratar o Blueprint como aplicado no serviço. [Estado em produção](docs/PROJECT_STATE.md)

| Alvo | Saída | Uso |
|---|---|---|
| `npm run build:business` | `dist/business` | PWA Business |
| `npm run build:client` | `dist/client` | Agendamento público e link pessoal |
| `npm run build:legacy` | `dist/legacy` | União compatível publicada nos endereços atuais, com a versão do cache derivada do conteúdo |
| `npm run build` | Os três diretórios | Desenvolvimento e E2E |

Em publicação **independente** autorizada, configure `KORTEX_CLIENT_PUBLIC_URL` somente em `npm run build:business`. Use uma URL absoluta HTTP(S) de diretório, por exemplo `https://cliente.example/agendamento/`, sem credenciais, query ou fragmento. Com a variável ausente, os links são resolvidos com a origem e o prefixo da página. Mantenha a variável ausente nos builds `all`, `client`, `legacy` e nos comandos da projeção. Sem autorização de corte, preserve as URLs, origens e escopos de service worker.

Antes de qualquer publicação autorizada, confira a CSP e, se houver nova origem, o CORS da API, os redirects de autenticação e a configuração do provedor. Valide o acesso pelos links antigos, o slug e o token no fragmento, o carregamento da PWA no prefixo existente e a recuperação de sessão e checkout. Não registre URLs com dados ou tokens reais no PR.

## Reverter código ou publicação

1. Confirme qual revisão foi publicada e qual revisão compatível deve restaurar o comportamento. Abra uma reversão Git que preserve alterações independentes. Inclua fontes, scripts de build e configuração de publicação que integravam a mudança. Preserve no service worker Business a limpeza restrita ao prefixo `hope-os-shell-`. O worker anterior à D-112 apagava caches vizinhos da mesma origem durante a ativação. Se a revisão base contiver esse worker antigo, leve a proteção à revisão de reversão e dê um identificador próprio ao cache do shell.
2. Gere os artefatos da revisão de reversão, sincronize a projeção, execute os gates e faça o smoke de navegação. Se a reversão integral voltar a uma revisão anterior à M26, os assets estáticos da raiz daquela revisão correspondem ao artefato e à projeção. Valide a raiz restaurada e o worker com a proteção preservada usando os comandos da revisão correspondente.
3. Após autorização, publique pelos mesmos endereços, com o prefixo e os escopos existentes. Confirme o HTML e o service worker recebidos em perfil novo e em perfil com versão instalada. Verifique também se o cache de outra PWA da mesma origem sobrevive à ativação. Preserve `localStorage`, `sessionStorage`, IndexedDB (inclusive checkout pendente) e caches. Deixe a ativação do service worker administrar apenas seus caches versionados. Limpeza geral de dados do navegador pode apagar sessão ou trabalho pendente.
4. Registre revisão, comandos de validação, superfície publicada e resultado no [Estado do Projeto](docs/PROJECT_STATE.md).

A reversão da D-112 é de código e artefatos. Este procedimento não autoriza rollback SQL, mudança de schema ou limpeza de dados. A execução de SQL operacional exige autorização própria do Platform Owner. [Migrations](supabase/README.md) · [Backup e restauração](docs/RUNBOOK_BACKUP.md) · [Limpeza autorizada de dados, §4.1](docs/RUNBOOK_MIGRATION_007.md#41-migration-009--estorno-de-comanda-d-013)
