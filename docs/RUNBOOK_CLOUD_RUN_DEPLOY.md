# Runbook — deploy da API no Cloud Run (D-139, DRAFT)

## Estado
Etapa E2 feita pelo dono (projeto, contas, segredos, WIF, orçamento). **Nenhum deploy foi executado** e a produção continua só no Render. Este runbook cobre o workflow manual `.github/workflows/deploy-cloud-run.yml` (E3). Decisão D-139 segue DRAFT em [`planning/API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md`](planning/API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md).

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
- Imagem nunca construída; digest da imagem base (`node:22.23.5-slim`) a reconferir no primeiro build.
- SHAs das ações do workflow resolvidos pela API pública do GitHub por um agente auxiliar: conferir na revisão do PR.
- Partida a frio no Cloud Run não medida.
- Regra do revisor do Environment salva, mas não provada por API.
- 1ª execução do workflow (2026-12-13): build e envio da imagem funcionaram (tag = SHA `0b4a79f…`); `hopeos-api` falhou no parser do `gcloud` porque `VAPID_SUBJECT` (`mailto:…@…`) contém `@`, o delimitador das variáveis. Corrigido com delimitador `;;` e gate que proíbe `^@^`. Mostra que o ciclo no CI revela erros que o teste estático não pega.
