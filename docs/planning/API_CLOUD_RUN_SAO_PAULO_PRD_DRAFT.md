# PRD — API no Cloud Run em São Paulo, cobrança por requisição (DRAFT)

> **Estado: DRAFT, em homologação.** E0 a E3 feitas (projeto GCP e deploy de homologação em São Paulo, §0). Produção continua no Render; o corte (E4) não está autorizado.
> Decisão proposta: **D-139** (conferir contra a `main` na promoção). Base: `main` em `a1fafc9`.
> Escolha do Platform Owner em 2026-12-12: **cenário B**, cobrado por requisição, ~152 mil requisições/mês.

## 0. Estado e ordem (atualizado em 2026-12-13)
| Item | Estado |
|---|---|
| Decisão proposta | **D-139** (a D-137 foi ocupada na `main` pelo ledger M16; D-138 está reservada ao PRD da Cloudflare). Conferir de novo na promoção |
| Etapa E0, suspender `hopeos-v1-dw8b` | **FEITA** em 2026-12-12 15:02 UTC (Render API: `suspended`, `suspenders: user`; `/api/health` → 503). Excluído pelo dono em 2026-12-13 |
| Etapa E0, linha de base de latência | **FEITA** em 2026-12-13 no Render (Oregon): catálogo público p50 ≈ 490 ms / p95 ≈ 1294 ms; `slots` p50 ≈ 955 ms / p95 ≈ 1135 ms; banco ≈ 93–99 % do tempo do servidor (7–11 chamadas ao Supabase por requisição). Flag desligada de novo |
| Etapa E1, PR de código | **FEITA**: PRs #195 e #192 integrados na `main` |
| Etapa E2, projeto Google | **FEITA** pelo dono em 2026-12-13; detalhe e evidência em [`../RUNBOOK_CLOUD_RUN_DEPLOY.md`](../RUNBOOK_CLOUD_RUN_DEPLOY.md) |
| Etapa E3, deploy de homologação | **FEITA** em 2026-12-13 (workflow #2, commit `a0ee528`): `hopeos-api` (público) e `hopeos-lembretes` (privado) no ar em `southamerica-east1`. Falha da execução #1 (delimitador `@` do `gcloud` com `VAPID_SUBJECT` mailto) corrigida no PR #197. `smoke.js` APTO (9 OK, 0 FAIL); `doctor.js` **DESCONHECIDO** (exige segredos que o agente não recebe). Medição abaixo |
| Medição em SP (2026-12-13, 20 chamadas, `Server-Timing`) | Catálogo p50 93 / p95 231 ms (Render: 490 / 1294); `slots` p50 121 / p95 141 ms (Render: 955 / 1135). Metas (<100 e <150 ms) atingidas. Mede só o tempo do servidor; rede celular→SP não medida |
| Partida a frio | 1 amostra após 22 min ocioso: 4,5 s total (servidor 1318 ms, banco 1220 ms); chamadas seguintes 100–150 ms. Decisão: seguir sem `min-instances`; o monitor "Banco" do UptimeRobot (5 min) mantém o serviço aquecido após o corte; revisar após 7 dias (>1 % de partidas a frio → recalcular custo da instância mínima) |
| Cloud Scheduler | Job `hopeos-lembretes-rodada` criado **PAUSADO** (agenda inofensiva `0 3 1 1 *`, sem retentativas, OIDC `hopeos-scheduler`, `run.invoker` só em `hopeos-lembretes`). O teste real de rodada fica para o corte, no mesmo passo que desliga o agendador do Render, para não haver lembrete em dobro |
| Backup do banco (`backup.js` + `restore-check.js`) | Pendente, executado pelo dono; **independe** deste plano e vem antes do corte |
| Lembretes em produção | Confirmado no log da API ativa (`HopeOs-v1`, `srv-d95c…`): `[lembretes] agendador ligado (a cada 60 s)`, VAPID ativo. A migração dos lembretes (§4) é, portanto, real, não teórica |
| Ordem entre os PRDs | **1) este (velocidade), 2) Cloudflare (segurança; obrigatória antes de cliente pagante).** O backup local roda já |
| Cloud Run MCP | Existe (oficial, local, com credencial do dono). **Fora do plano**: o deploy é pelo GitHub Actions com WIF e aprovação. Só avaliar depois, com conta de serviço **somente leitura** |
| Custo (calculadora oficial, SP) | 152.083 req/mês = US$ 2,15; 250.000 = US$ 3,54; ≈ US$ 1,40 por 100 mil req. Cenário A (sempre ligada) = US$ 32,36 com CUD de 3 anos pré-selecionado (≈ US$ 60 sem); **não** usar CUD |

## 1. Problema (fatos, 2026-12-12)
| # | Fato | Fonte | Classificação |
|---|---|---|---|
| F1 | API em **Oregon** (Render Free); banco Supabase em **`sa-east-1`** (São Paulo) | Render API `get_service`; Supabase `get_project` | REAL |
| F2 | Toda consulta da API ao banco cruza EUA ↔ Brasil; latência por consulta estimada em ~120–180 ms | Inferência por distância; não medida | HIPÓTESE (confiança média) |
| F3 | Render Free dorme ocioso: 1º acesso medido em **16,7 s** no serviço duplicado | `curl` em 2026-12-12 | REAL |
| F4 | Render não tem região na América do Sul; região não muda em serviço existente | render.com/docs/regions | REAL |
| F5 | Fly.io fecha `gru` (São Paulo) até mar/2027 | fly.io changelog 2026-12-10 | REAL → descartado |
| F6 | Serviço duplicado `hopeos-v1-dw8b` (`srv-dc80…`) ativo, com auto-deploy da `main`; push desligado | Render API + log | CONTRADITÓRIO com `PROJECT_STATE.md` |

## 2. Objetivo
Reduzir a latência percebida da API (rede usuário→API e API→banco) e eliminar a espera do primeiro acesso, sem reescrever a API, com custo ≈ US$ 2–5/mês.

**Não objetivos:** reescrever Express; trocar banco; mudar regra de negócio, preço, ledger, RBAC ou migrations; usar compromisso de uso (CUD).

## 3. Custo (calculadora oficial, `southamerica-east1`, 2026-12-12)
| Cenário | Configuração | US$/mês |
|---|---|---|
| **B (escolhido)** | Service, cobrança por requisição, 1 vCPU, 512 MiB, 400 ms/req, concorrência 20, mín. 0, tráfego constante, **152.083 req/mês** | **2,15** |
| B com folga | idem, 250.000 req/mês | 3,54 |
| A | Cobrança por instância (sempre ligada) | 32,36 **com CUD 3 anos** pré-selecionado; ≈ 60 sem (a confirmar) |

Não incluído: egress (estimado < US$ 1), Cloud Scheduler (1 job; provável franquia), Artifact Registry (imagem pequena), Secret Manager (poucos acessos). Escala ≈ US$ 1,40 por 100 mil requisições.

## 4. Inventário do que roda fora de requisição (código em `a1fafc9`)
| Item | Onde | Comportamento hoje | No cenário B |
|---|---|---|---|
| Agendador de lembretes (`setInterval` 60 s) | `backend/src/notifications/agendador.js`, iniciado em `server.js` | Roda dentro do processo | **Não funciona**: CPU limitada fora de requisição. Precisa virar chamada externa |
| Idempotência dos lembretes | `ServicoLembretes.js` (linha única em `agendamento_lembretes` = trava) | Várias instâncias/rodadas não duplicam envio | Mantida |
| `OutboxWorker.runOnce` | `backend/src/workers/OutboxWorker.js` | Execução finita; **não está ligado** a nenhum agendador | Pode usar o mesmo gatilho no futuro (fora de escopo) |
| Trava de série em memória (`comTrava`) | `routes/series.js` | Serializa por instância; entre instâncias o banco protege (`agendamento_criar`) | OK; o comentário já prevê várias instâncias |
| Cache do painel em memória | `middleware/painelCache.js` | Por instância | Com >1 instância pode servir dado desatualizado → **máx. 1 instância** na 1ª fase |
| Limites em memória (`recusasCegas`, `verificacoesEmCurso`) | `financeiroOps.js`, `middleware/auth.js` | Por instância | Mais fracos com >1 instância → **máx. 1 instância** na 1ª fase |
| Pool Postgres direto (`DATABASE_URL`) | `db/postgresPool.js` | Opcional | Usar o **pooler** do Supabase (porta 6543), nunca conexão direta, por causa de instâncias que sobem e descem |

## 5. Arquitetura proposta (segurança máxima)
Mesma imagem, **dois serviços Cloud Run** em `southamerica-east1`:
1. **`hopeos-api`** (público): Express atual, `LEMBRETES_INTERVALO_MS=0` (agendador interno desligado), mín. 0, **máx. 1** instância, concorrência 20.
2. **`hopeos-lembretes`** (privado): mesma imagem, expõe só `POST /interno/lembretes/rodada`, **sem acesso público** (`--no-allow-unauthenticated`); só a conta de serviço do Cloud Scheduler tem `roles/run.invoker`. O Cloud Scheduler chama a cada 1 min com token OIDC.

Por que dois serviços e não uma rota no público: a autenticação fica no IAM do Google (fora do código), a rota não existe na internet e um bug no Express não a expõe. Custo extra desprezível (~43 mil req/mês).

Trade-off aceito: o serviço público pode "esfriar" após ociosidade (partida a frio do Node no Cloud Run estimada em 1–3 s, a medir), bem abaixo dos ~17–60 s do Render Free. Se a medição reprovar, alternativa reversível: `min-instances=1` no público (recalcular custo na calculadora antes).

### Requisitos de segurança
- R1: projeto GCP dedicado ao HopeOs; dono com 2FA (chave física); sem chaves JSON de conta de serviço baixadas.
- R2: deploy pelo GitHub Actions com **Workload Identity Federation** (sem chave de longa duração), em Environment `production` com aprovação manual; nada roda em `pull_request`.
- R3: segredos (`SUPABASE_SECRET_KEY`, VAPID, `DATABASE_URL`) só no **Secret Manager**, montados no serviço; nunca em variável de build, imagem, log ou repositório.
- R4: conta de serviço de execução própria por serviço, com o mínimo (`secretmanager.secretAccessor` apenas nos segredos usados).
- R5: imagem com `npm ci --omit=dev`, usuário não root, base fixada por digest; Artifact Registry na mesma região.
- R6: `CORS_ORIGIN` com origens exatas (sem `*`/`null`); CSP da PWA (`connect-src`) atualizada para a nova URL da API no corte.
- R7: alerta de orçamento (Billing → Budget) em US$ 10/mês.
- R8: o serviço privado recusa qualquer chamada sem token válido (teste negativo obrigatório: 403 sem token, 403 com token de outra conta).

## 6. Mudanças de código (PR separado, sem deploy)
> Implementado no PR #195 (branch `feat/api-cloud-run-prep`, sem deploy). Desvio do desenho inicial: entrypoint separado em vez de `MODO_SERVICO`.
1. Rota interna `POST /interno/lembretes/rodada` (`backend/src/lembretesApp.js`) que chama `executar()` e **aguarda** o fim antes de responder (CPU só existe durante a requisição). Trava contra rodadas sobrepostas; erro devolve só `RODADA_FALHOU`, sem mensagem interna.
2. `backend/src/servidorLembretes.js`: entrypoint próprio do serviço privado (`node src/servidorLembretes.js`, command override no Cloud Run). Não carrega `src/app.js`; a rota **não existe** no app público (teste: 404 na API).
3. `Dockerfile` em `backend/` (Node 22.23.5 conforme `.node-version`, digest fixado, `USER node`) e `.dockerignore`.
4. Cabeçalho `Server-Timing` (`total` e `db`) opt-in via `SERVER_TIMING_ENABLED=true`, desligado por padrão — sem PII.
5. `ROTAS_SEM_RBAC`: **não se aplica**, porque a rota não está no app público. A autenticação é por IAM do Cloud Run (R8), não por JWT; o serviço não monta body parser nem rotas de negócio.

## 7. Etapas (cada uma reversível)
| Etapa | Entrega | Quem | Autorização | Validação | Rollback |
|---|---|---|---|---|---|
| E0 | ~~Suspender `hopeos-v1-dw8b`~~ **FEITO 2026-12-12**; ~~linha de base com `Server-Timing`~~ **FEITA 2026-12-13** | Dono + agente | Sim (produção) | p50/p95 por rota a partir do Brasil registrados | Reativar serviço (*Resume*) |
| E1 | PR de código (§6) + testes e controles negativos | Agente | Não (sem deploy) | CI verde | Fechar PR |
| E2 | ~~Projeto GCP, contas de serviço, Secret Manager, WIF, orçamento~~ **FEITO 2026-12-13** | Dono | Sim (conta/custo) | Checklist R1–R7; regra do revisor do Environment só se prova no 1º deploy | Apagar projeto |
| E3 | Deploy dos dois serviços **sem tráfego real** (URL `run.app`) | CI aprovado | Sim (deploy) | `doctor.js` e `smoke.js` APTO na URL nova; R8 provado; Scheduler executa e o log mostra rodada | Apagar serviços |
| E4 | Corte: `apiBase` da PWA, `connect-src` da CSP, `CORS_ORIGIN`; **desligar o agendador do Render** (`LEMBRETES_INTERVALO_MS=0`) no mesmo passo | Dono + agente | Sim (produção) | Login, agenda, checkout E2E; lembrete chega; p95 menor que E0 | Reverter `apiBase`; religar agendador no Render |
| E5 | Após 7 dias estáveis: suspender Render; registrar D-139; atualizar `PROJECT_STATE.md` | Dono + agente | Sim | Sem erro em 7 dias | Reativar Render |

## 8. Riscos
| Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|
| Lembrete duplicado na transição (Render + Cloud Run) | Média | Baixo | Trava no banco já impede; ainda assim desligar o Render em E4 |
| Lembrete perdido (Scheduler falha) | Baixa | Médio | Alerta de falha do job; janelas largas dos lembretes (`agendador.js`) |
| Partida a frio maior que o esperado | Média | Médio | Medir em E3; alternativa `min-instances=1` com custo recalculado |
| Cache/limites inconsistentes com várias instâncias | Média se escalar | Médio | Máx. 1 instância; ampliar só após mover estado para o banco |
| Custo fugir do previsto | Baixa | Baixo | Orçamento com alerta em US$ 10 |
| Vazamento de segredo | Baixa | Crítico | Secret Manager, WIF, sem chave JSON, logs sem segredo |

## 9. Critérios de aceite
1. p95 da API medido do Brasil **menor que a linha de base E0** e 1º acesso após ociosidade < 3 s (medido).
2. Lembretes: 7 dias sem perda nem duplicidade (contagem em `agendamento_lembretes`).
3. R8 provado (403 sem token / token errado); rota interna inexistente no serviço público (404).
4. `doctor.js`/`smoke.js` APTO; E2E dos cenários afetados por origem/CORS verdes.
5. Custo real do mês ≤ US$ 10.

## 10. Lacunas
- Volume real de requisições desconhecido até E0; 152 mil/mês é premissa do dono.
- Preços de São Paulo vieram da calculadora; egress e serviços auxiliares não somados.
- Red Team obrigatório antes de declarar produção aprovada (rota interna + IAM + CORS).
