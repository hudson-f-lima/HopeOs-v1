# Runbook — deploy da API no Cloud Run (D-139, DRAFT)

## Estado
Etapas E2 e E3 feitas em 2026-12-13: os dois serviços estão no ar em homologação (workflow `deploy-cloud-run`, execução #2, commit `a0ee528`). **A produção continua no Render**; nada aponta para o Cloud Run. Este runbook cobre o workflow manual `.github/workflows/deploy-cloud-run.yml`. Decisão D-139 segue DRAFT em [`planning/API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md`](planning/API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md).

## Recursos criados (E2, `REAL` por captura de tela/terminal do dono em 2026-12-13)
| Recurso | Valor |
|---|---|
| Projeto | `hopeos-prod` (nº 384275462053), dedicado, sem organização |
| Região | `southamerica-east1` |
| Contas de serviço (sem chave JSON) | `hopeos-api-run`, `hopeos-lembretes-run`, `hopeos-scheduler`, `hopeos-deploy` |
| Segredos (Secret Manager) | `DATABASE_URL` (só `hopeos-api-run`), `SUPABASE_SECRET_KEY` e `VAPID_PRIVATE_KEY` (as duas contas de execução) |
| Artifact Registry | repositório Docker `hopeos`, tags imutáveis |
| WIF | pool `github`, provedor `github-actions`; condição: `repository_id` numérico + `sub` = `environment:production` do repositório |
| `hopeos-deploy` | `artifactregistry.writer` no repositório, `run.developer` no projeto, `iam.serviceAccountUser` só nas duas contas de execução, `workloadIdentityUser` para o repositório |
| Orçamento | "HopeOs limite" R$ 20/mês, alertas 50/100/200 %. **Só alerta; não corta o gasto** |
| Conta de serviço padrão do Compute | papel Editor removido |
| GitHub Environment | `production`: revisor obrigatório, só a branch `main`. Regra do revisor `DESCONHECIDO` até o 1º deploy (ver abaixo) |

## Retomada E3/E4 — 2026-12-30 (sem autorização de despesa implícita)
- A última prova de homologação E3 é histórica (13/12); não equivale a versão atual. Render permanece produção até E4.
- Pré-checagem gratuita: confirmar existência de serviços, região, configuração e IAM pelo console somente leitura; não imprimir valores de segredos. Confrontar apenas nomes e requisitos do Render com variáveis/Secret Manager/WIF vigentes. Acesso indisponível = lacuna, não autorização para ampliar IAM.
- Identidade de build: `HOPEOS_BUILD_SHA` provém de `GITHUB_SHA` na imagem; `/api/health.commit_sha` deve coincidir com a revisão exata, ou `null` em ausência/divergência. Não confundir saúde HTTP com publicação comprovada. Render continua usando `RENDER_GIT_COMMIT`.
- Antes do workflow manual, registrar orçamento e projeção atualizados (incl. Registry, Scheduler, Secret Manager, egress, logs e franquias). Alertas financeiros **não** constituem teto; respeitar política de consumo e solicitar aceite do Owner a qualquer custo novo, inclusive deploy de homologação. Manter min 0/máx 1 nesta fase; nenhuma compra/renovação automática.
- No laboratório, usar ambiente descartável/dados sintéticos; Scheduler pausado, nenhuma chamada que produza notificações reais. Comparar mesma versão e rotas de leitura, p50/p95 e partida fria. Validar saúde/SHA, conexão, login, agenda, checkout, CORS/CSP, idempotência e recuperação. Sem executar tráfego real antes do aceite e prova recente de backup/restauração.
- No corte, seguir E4 abaixo; preservar configuração do Render para retorno. Verificar agendamento em um único serviço e nenhuma duplicidade; manter `SERVER_TIMING_ENABLED` desligado no tráfego real.

## Antes do primeiro deploy (dono)
1. No GitHub: Settings → Environments → `production` → Environment variables. Cadastrar **variáveis** (não segredos): `SUPABASE_URL`, `CORS_ORIGIN` (sem barra final), `APP_PUBLIC_URL`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT`. Valores iguais aos do Render (feito em 2026-12-13). `DEFAULT_EMPRESA_ID` é **opcional**: o Render de produção não a define, e o workflow só a envia se existir. Nunca o `hyzoocmmtmjlgdyifwhu` (staging).
2. Não copiar `API_ACCESS_TOKEN` nem o token legado: não migram.
3. Atenção: `SERVER_TIMING_ENABLED=true` é ligado só para a homologação (medição). Desligar antes de tráfego real (E4).

## Primeiro deploy (E3, exige autorização expressa)
1. Actions → `deploy-cloud-run` → Run workflow (branch `main`).
2. **Prova da regra do revisor:** o job deve parar em "Waiting for review". Se rodar sem pedir aprovação, cancelar e avisar: a proteção não está valendo.
3. Aprovar. O workflow constrói a imagem (tag = SHA completo), publica e implanta `hopeos-api` e `hopeos-lembretes` (máx. 1 instância cada, mín. 0). O resumo do job mostra as URLs `run.app`.
4. Se faltar permissão, o erro do `gcloud` indica qual; corrigir **só** o papel apontado, nunca ampliar.

## Depois do deploy (dono, uma vez cada)
| Passo | O quê |
|---|---|
| Acesso público da API | Conceder `allUsers` → `roles/run.invoker` somente em `hopeos-api` (o workflow não mexe em IAM, de propósito). Redeploys preservam |
| Agendador | Criar job do Cloud Scheduler a cada minuto, `POST /interno/lembretes/rodada` em `hopeos-lembretes`, com token OIDC de `hopeos-scheduler`, que recebe `roles/run.invoker` só nesse serviço. Ingress do serviço de lembretes fica `all` (o IAM protege) |
| Verificação | `GET /api/health` na URL nova; `doctor.js`/`smoke.js`; rota `/interno/lembretes/rodada` sem token → 403; log do Scheduler mostra rodada |
| Medição | Mesmo método de 20 chamadas usado no Render (catálogo público e `slots`), mais partida a frio após 20 min parado. Metas: `slots` p50 < 150 ms, catálogo < 100 ms |

## Rollback
- Deploy ruim: Cloud Console → Cloud Run → serviço → Revisões → direcionar 100 % para a revisão anterior; ou apagar os serviços (nada de produção aponta para eles antes da E4).
- Credencial suspeita: desabilitar o provedor `github-actions` no pool WIF; revogar acesso aos segredos.
- Projeto inteiro: apagar `hopeos-prod` (E2 é reversível).

## Fora deste workflow
Virada da PWA (`apiBase`, `connect-src`, `CORS_ORIGIN`), desligar o agendador do Render e qualquer mudança de DNS são a etapa E4, com autorização própria. O backup do banco (`RUNBOOK_BACKUP.md`) é independente e vem antes do corte.

## Lacunas conhecidas
- ~~Imagem nunca construída~~ e digest da base: o build do CI passou (2026-12-13).
- SHAs das ações do workflow resolvidos pela API pública do GitHub por um agente auxiliar: conferir na revisão do PR.
- Partida a frio: 1 amostra (4,5 s); ver PRD.
- ~~Regra do revisor~~: provada, o job parou em "Waiting for review" na execução #1.
- 1ª execução do workflow (2026-12-13): build e envio da imagem funcionaram (tag = SHA `0b4a79f…`); `hopeos-api` falhou no parser do `gcloud` porque `VAPID_SUBJECT` (`mailto:…@…`) contém `@`, o delimitador das variáveis. Corrigido com delimitador `;;` e gate que proíbe `^@^`. Mostra que o ciclo no CI revela erros que o teste estático não pega.

## Estado da homologação (2026-12-13)
| Item | Estado |
|---|---|
| `hopeos-api` | Público (`allUsers` → `run.invoker`, concedido pelo dono no console). `/api/health` 200; `POST /interno/lembretes/rodada` 404 |
| `hopeos-lembretes` | Privado (403 sem credencial) |
| `smoke.js` na URL nova | APTO: 9 OK, 1 WARN (sem `--pwa`), 0 FAIL |
| CORS da PWA | Preflight de `https://hudson-f-lima.github.io` liberado |
| Cloud Scheduler | `hopeos-lembretes-rodada` **PAUSADO**, agenda `0 3 1 1 *`, sem retentativas |
| `doctor.js` | `DESCONHECIDO` (exige `SUPABASE_URL` e chave secreta) |

## Passos do corte (E4, exigem autorização expressa)
1. Backup do banco concluído e Red Team da rota interna, IAM e CORS.
2. No mesmo passo: Render `LEMBRETES_INTERVALO_MS=0`; Scheduler `gcloud scheduler jobs update http hopeos-lembretes-rodada --location=southamerica-east1 --schedule="* * * * *"` e `gcloud scheduler jobs resume …`; conferir uma rodada no log do `hopeos-lembretes`.
3. PWA: `apiBase`, `connect-src` da CSP, `CORS_ORIGIN`, `SHELL_ASSETS`/`CACHE_NAME`, `compat:sync` e `compat:check`; E2E; `smoke.js --pwa`.
4. Desligar `SERVER_TIMING_ENABLED` no Cloud Run.
5. UptimeRobot: monitor "Banco" passa a apontar para a API nova; pausar o KeepAlive do Render.
6. Rollback: reverter `apiBase`, pausar o job do Scheduler e religar `LEMBRETES_INTERVALO_MS` no Render.
