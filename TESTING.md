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

Sem filtro, o runner lista **93 roteiros** em `CASOS` de [`backend/tests/e2e/run-all.js`](backend/tests/e2e/run-all.js) (com seleção cirúrgica por impacto via `select-cases.js` em PRs). O smoke M26 verifica os artefatos em origens separadas, prefixos, links com query e fragmento, fronteira do app Cliente e atualização da PWA. Evidência de resultado deve incluir revisão, comando e saída.

Em ambiente Cloud com proxy, o cliente de rede do Playwright e o Chromium precisam usar o proxy configurado, respeitar `NO_PROXY` para as APIs locais e acessar o armazenamento de confiança com a CA fornecida pelo executor. Falhas de certificado ou conexão de fontes externas são falhas de ambiente que devem ser diagnosticadas e registradas. Mantenha a validação TLS ativa. O CI padrão não precisa de adaptação de proxy.

## Integração tenant

`npm run test:integration` roda unicamente `test:tenant-boundary` do backend. Prepare um **Supabase local, isolado e descartável** com schema e dados sintéticos para a empresa de teste. Configure `KORTEX_TEST_DB_DISPOSABLE=true`, `SUPABASE_URL` HTTP(S) loopback (`localhost`, `127.0.0.1` ou `[::1]`), `SUPABASE_SECRET_KEY` ou `SUPABASE_SERVICE_ROLE_KEY`, um JWT de usuário local vigente em `KORTEX_TEST_USER_JWT` e o UUID da empresa sintética em `KORTEX_TEST_EMPRESA_ID`. O usuário da fixture deve ter membership ativa de admin nessa empresa. O gate escreve dados. Use credenciais exclusivas dessa instância e autorização de escrita nesse ambiente.

O runner rejeita URLs fora de loopback e força o token legado apenas para esse gate. A validação do guard local e a cobertura offline não constituem uma execução tenant contra Supabase. O resultado da integração pertence ao [estado canônico](docs/PROJECT_STATE.md#m26-handoff).

## Integração financeira em PostgreSQL 17

O job **Integração Financeira (Postgres 17)** prepara um banco descartável com o shim e as migrations 001–047 (036 inexistente) e roda `node scripts/run-onda05-postgres-gate.mjs`. Para repetir localmente, prepare o mesmo schema e configure `KORTEX_TEST_DATABASE_URL` com uma URL PostgreSQL em loopback e `KORTEX_TEST_DB_DISPOSABLE=1`. O runner confirma a versão 17 antes de iniciar as duas specs e as fixtures escrevem apenas nesse banco.

`tenant-boundary-gate.test.js` permanece no gate tenant porque requer Supabase Auth/PostgREST e um JWT local.

## Gates SQL

```bash
bash supabase/tests/check_migrations.sh
WITH_ROLLBACK=1 supabase/tests/run.sh
```

Aponte `PGHOST`, `PGPORT`, `PGUSER` e a autenticação local para um **Postgres 16 descartável**. `run.sh` derruba e recria o banco `TEST_DB` (padrão `hopeos_migrations_test`). Exercita migrations 001–047 (036 inexistente), gates, concorrência, controles negativos, backfills, backup e restauração, rollback 007–045 e reaplicação. A 042 exige três disputas concorrentes com um vencedor por cenário (espera × espera, espera × link público comum e disputa de recurso físico entre dois profissionais), com a mensagem `Horário não está mais disponível` para os perdedores. O script também cobre escritores diretos pela RPC legada e por `INSERT`, como provas adicionais do guard no banco. Split-Time não é habilitado por estes gates. O shim local exercita PostgreSQL e não fornece um Supabase completo para o gate tenant. [Procedimento do banco](supabase/README.md)

A preparação 045/D-140 não ativa pagamentos. O mesmo ciclo deve passar também em **PostgreSQL 17 descartável** para compatibilidade com a versão de produção informada pelo Owner. `concorrencia_045.sh` disputa intervalos cruzados, intervalo exato e payout duplicado em sessões reais: observa espera por lock, SQLSTATE específico e exatamente um vencedor. Usa clone efêmero removido via trap para não deixar ledger imutável no banco do rollback. `controle_negativo_045.sh` prova rollback recusado sem perda de dados, gate falhando ao remover exclusão, o índice de abertura única ou o preenchimento único da NFSe pós-`paid`, e preflight recusando paid/overlap legados. O gate 038 remove FKs dependentes somente dentro da subtransação de teste revertida por erro, isolando o trigger de imutabilidade sem confundir bloqueio de FK com D-013. O shim não valida Supabase remoto, e nenhum destes comandos deve apontar para produção.

PR 3 (pagamento/estorno da equipe, zero migration): `node --test backend/tests/pr3-equipe-pagamentos-estorno-gate.test.js` (no agregado `scripts/run-offline-gate.mjs`) prova pagamento individual e da equipe com saída de caixa 1:1, recusa de segundo pagamento, plano alterado e saldo insuficiente (tudo ou nada), estorno único com entrada inversa, novo lote após `reversed`, NFSe de preenchimento único, RBAC/próprio dinheiro/isolamento e o espelho da 045 em memória. Controles negativos dirigidos: sem a checagem de saldo, sem o tudo ou nada, com o filtro de período antigo, sem o espelho do trigger da NFSe, sem o espelho 045 do ledger ou com o motivo livre de volta no payload do outbox, o gate falha.

PR 4 (assinatura no ledger e saldo de abertura, zero migration): `node --test backend/tests/pr4-assinatura-e-abertura-ledger-gate.test.js` (no agregado `scripts/run-offline-gate.mjs`) prova que só ciclo liberado entra no ledger com o valor do motor, sem zero e sem duplicar; compensação após uso estornado; exceção para regra provisória e para empresa multiunidade; quadro de corte somente leitura e sem PII; abertura única por conta, idempotente e auditada sem texto livre; absorção de ciclo liberado antes do corte; RBAC/próprio dinheiro/isolamento. Controles negativos dirigidos: postar ciclo previsto, sem compensação de quem saiu do rateio, sem a checagem de unidade, sem a absorção, com texto livre no payload ou com ciclo provisório, o gate falha.

PR 5 (virada de leitura D-137, zero migration): `node --test backend/tests/pr5-d137-virada-leitura-410-gate.test.js` (no agregado `scripts/run-offline-gate.mjs`) prova `POST /comissoes/pagamentos` → 410 depois do RBAC e sem gravar (GET segue histórico); `/relatorios/meus-ganhos` com o `SUM(net_cents)` do ledger; estorno total de comanda com `partner_quota` negativa e `tip_reversal` referenciando a `tip_exempt` original, atômico e idempotente; comanda histórica (gorjeta só no legado) compensada sem referência e com a FK da 009 preservada; RBAC/próprio dinheiro/isolamento e unidade exigida antes da RPC; outbox sem texto livre. Controles negativos dirigidos: L1 sem ledger, sem 410, estorno sem ledger, gorjeta sem `tip_reversal`, sem referência, texto livre no payload ou unidade resolvida depois da RPC, o gate falha.

Leitura paginada estável (zero migration): `node --test backend/tests/paginacao-estavel-gate.test.js` (no agregado `scripts/run-offline-gate.mjs`) prova que uma gravação entre páginas não perde nem repete linhas, que a lista de uma página mantém a ordem do banco com uma consulta só e que `CHAVES_SEM_ID` acompanha as migrations; o C302 de `meu-agendamento-gate` prova que `/agenda/online-novos` não lê cadastros sem evento novo. Controles negativos dirigidos: sem o recomeço pela chave primária, sem uma tabela no mapa ou lendo cadastros inteiros, o gate falha.

Recuperação do caixa (zero migration): `node --test backend/tests/caixa-recuperacao-gate.test.js` (no agregado) usa a tela e a rota reais com falhas de rede injetadas e prova um efeito por intenção; `node backend/tests/e2e/run-all.js caixa-recuperacao` repete resposta perdida e recarga com IndexedDB real. Controles negativos dirigidos: soltar a chave por status, ignorar envios incertos, liberar por tempo com consulta negativa, repetir o POST sozinho após 401, prender o dia de hoje pela pendência de ontem, ignorar o registro do formato anterior, reenviar sozinho na recarga, comparar sem motivo, observação ou autor, lançar em outro dia e tirar a unicidade da chave fazem o gate falhar.

Cancelar uma tentativa de fechamento (depende do rascunho do PR #236): R22 a R39 do mesmo gate usam o dublê; `node backend/tests/e2e/run-all.js caixa-cancelar-tentativa` cobre a tela. Com Docker, `node scripts/prova-caixa-cancelamento.mjs` lê o SQL do #236 no SHA fixado e compara PostgreSQL 17 e PostgREST reais com o dublê, além das APIs antigas e das duas ordens de corrida; é prova local e não roda no CI. Controles negativos dirigidos: aceitar o desfecho sem conferir pedido, pessoa ou empresa, soltar pela recusa do reenvio, soltar também em EFETIVADA, apagar outras pendências, não guardar a opção na recarga, aceitar estado incompleto, revelar chave alheia, expor o esperado, cancelar sem o dia e gravar sem a guarda fazem o gate falhar. R34 a R39 cobrem cancelar um dia com outro na tela: ignorar a diferença de dia, levar os valores digitados para o dia da tentativa, omitir o dia no diálogo final, oferecer a troca a quem só fecha hoje e não conferir a sessão na troca também fazem o gate falhar.

Limite das rotas de tentativa do caixa: R40 a R47 do mesmo gate provam teto, janela, isolamento por pessoa, empresa e rota, 200 pedidos simultâneos, retomada na tela após o 429 e o ritmo legítimo. Controles negativos dirigidos: tirar o limite de cada rota, dividir o teto entre rotas, contar só por empresa ou só por pessoa, aceitar um pedido a mais e pôr o limite depois da leitura fazem o gate falhar.

Decomposição da jornada (HOPE-CAPACITY-DECOMP-01, zero migration): `node --test backend/tests/capacity-history-gate.test.js backend/tests/capacity-history-endpoint-gate.test.js` (no agregado `test:cockpit`) prova ocupado + bloqueado + livre = jornada em 200 cenários com semente fixa, sobreposição (agenda e execução) e compromissos fora da disponibilidade efetiva à parte, razão de overbooking sobre minutos únicos da agenda, `null` por fonte incompleta, sem base ou no recorte por unidade, e independência do fuso do processo. Controles negativos dirigidos: bloqueio zerado, G somando minutos brutos, sem base ou incompleto virando percentual, percentuais sem ajuste de arredondamento, sobreposição de agenda zerada, fora da escala só com execução ou unidade afirmada (motor e endpoint), extra somado apesar da fonte incompleta (diário, agregado ou faixa), razão sobre o bruto, profissional sem grade virando 0 ou sem base apagando sobreposição medida, o gate falha.

Eventos analíticos da agenda (HOPE-AGENDA-EVENTOS-01, zero migration): `node --test backend/tests/agenda-eventos-analiticos-gate.test.js` (no agregado `test:cockpit`) prova categorias exclusivas, remarcação só com vínculo, data do evento no fuso do salão, limites inclusivos e retorno em 14 dias sem causalidade, com censura. Controles negativos dirigidos: confirmar sem vínculo, contar correção de cliente, vaga repassada ou desfazer de sistema como cancelado, limite exclusivo, data em UTC, `updated_at` como data do evento ou retorno anterior/futuro, janela errada, caso censurado no denominador, volta ignorada, destino ambíguo confirmado, zero afirmado sem data ou data inexistente aceita, o gate falha.

Registro histórico (a 045 foi aplicada em 14/12). Preflight **somente leitura**, em ambiente autorizado antes da promoção da 045: ambas as contagens precisam ser zero. Qualquer resultado diferente bloqueia a promoção e exige plano de reconciliação próprio; não apagar lotes nem fabricar auditoria. Não executado remotamente nesta preparação.

```sql
select count(*) as lotes_paid_legados from public.professional_settlement_batches where status='paid';
select count(*) as pares_ativos_sobrepostos
from public.professional_settlement_batches a join public.professional_settlement_batches b
  on a.id<b.id and a.empresa_id=b.empresa_id and a.unidade_id=b.unidade_id
  and a.professional_id=b.professional_id
  and a.period_start<=b.period_end and b.period_start<=a.period_end
where a.status<>'reversed' and b.status<>'reversed';
```

Os jobs `Gates offline`, `E2E da PWA` e `Migrations + gates SQL` estão em [`.github/workflows/ci.yml`](.github/workflows/ci.yml). Registre os resultados contra o SHA testado e use o [estado do projeto](docs/PROJECT_STATE.md) para provas externas e pendências. No PR, confira separadamente o workflow CodeQL e **GitHub Advanced Security / Code scanning results** (check-run no SHA final): workflow verde não comprova ausência de alertas. Registre o link do check nativo, o SHA e o estado real; indisponível ou falho bloqueia promoção. Para revisão cruzada e reuso, siga [AGENTS.md](AGENTS.md#evidência-e-colaboração); isso não configura um novo check obrigatório.

## Prontidão da saída App Barber (local, sem migration)

`node scripts/check-saida-readiness.mjs --json --check-parity` lê somente o lock/arquivos locais e executa a fixture D-137 no modo alvo, em diretório temporário vazio e com ambiente controlado. Não consulta produção nem aplica SQL. Exits: 1 bloqueado, 2 uso inválido, 3 desconhecido/infra, 0 apenas PARCIAL local; nenhum exit libera pagamentos. Na base 6efb412 (13/12), exit 1 era esperado, com a 045 ausente e os leitores divergentes. Desde o PR 5 a fixture `d137-paridade-saldo-equipe.test.js` exige a paridade por padrão (sem `D137_ENFORCE_PARITY`) e o readiness deve ler `paridade_d137: PASS`; `liberacao_pagamentos` ficou `false` até o PR 6, integrado em 18/12; ligar os pagamentos continua sendo decisão do Owner.

`node --test --test-reporter=dot tests/saida-readiness.test.mjs` comprova o contrato e controles negativos; a suíte da raiz já integra `npm run test:architecture`. Hashes UP/DOWN corretos não certificam semântica SQL ou aplicação remota. Snapshot identifica commit base e árvore limpa/alterada. Saída bruta do processo filho não é publicada.

## Gate de risco em sombra (local, sem migration)

`node --test tests/cd-risk-gate.test.mjs` (já em `npm run test:architecture`) prova a classificação com a API do GitHub simulada; `node scripts/cd-risk-gate.mjs --pr <n>` lê o PR real. O resultado nunca autoriza merge. Controle negativo: retirar uma regra por vez do script faz a suíte falhar (78 de 78 mutações em 23/12, na versão `88196ac`; 22 de 22 nas regras da RED-02 e 57 de 57 nas classes por efeito, em 24/12). [Matriz e limites](docs/planning/CD_GATE_RISCO_DRAFT.md)
