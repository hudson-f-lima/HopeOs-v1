# PRD — Migração segura da PWA para a Cloudflare e backup fora do Supabase (DRAFT)

> **Estado: DRAFT ONLY.** Nenhuma decisão registrada; nenhum deploy, SQL, conta, segredo ou DNS alterado.
> Decisão proposta: **D-138** (a confirmar contra a `main` no momento da promoção).
> Base: `main` em `a1fafc9` (2026-12-11). Perfil: **segurança máxima** (menor superfície, menor privilégio, reversível por etapa).

> **Escopo de desempenho (2026-12-12):** esta migração é por **segurança**, não por velocidade. A PWA já sai por CDN no GitHub Pages (~0,14 s medido); o gargalo é a API em Oregon com banco em São Paulo — ver [`API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md`](API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md). A CSP (`connect-src`) definida aqui precisa receber a nova URL da API quando aquele corte acontecer.

## 0. Estado e ordem (atualizado em 2026-12-13)
| Item | Estado |
|---|---|
| Decisão proposta | **D-138** (a D-137 foi ocupada na `main` pelo ledger M16). Conferir de novo na promoção |
| Prioridade | **Segunda**, depois da API em São Paulo ([`API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md`](API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md), D-139). Motivo: o objetivo do dono é velocidade e a PWA já sai por CDN (~0,14 s medido). Continua **obrigatória antes de cliente pagante** (`PROJECT_STATE.md`) |
| E0 (backup) | Pendente, executado pelo dono; **independe de qualquer provedor** e não deve esperar este plano |
| Custo estimado | PWA em Workers Static Assets: pedidos a arquivos estáticos **gratuitos e ilimitados**, sem custo de armazenamento (docs Cloudflare, `static-assets/billing-and-limitations`). R2: 10 GB-mês, 1 mi de gravações e 10 mi de leituras grátis, sem cobrança de saída (`r2/pricing`). Total esperado ≈ **US$ 0**; tamanho real do backup **desconhecido** até E0 |
| Cloud Run | Esta migração precisa receber a nova URL da API em `connect-src` (CSP) e em `CORS_ORIGIN` quando o corte da API acontecer |

## 1. Problema
| # | Fato (fonte) | Classificação |
|---|---|---|
| P1 | PWA servida pelo GitHub Pages: publica o repositório inteiro e não envia cabeçalhos HTTP de segurança; CSP só via `<meta>` (`PROJECT_STATE.md` §riscos; D-052) | CRÍTICO antes de cliente pagante |
| P2 | Sem backup automático; Supabase Free sem backup baixável; rotina diária adiada em 2026-11-11 com risco aceito (`RUNBOOK_BACKUP.md`, D-021) | CRÍTICO |
| P3 | Opção "rotina no GitHub" rejeitada: repositório público + chave secreta no GitHub (`RUNBOOK_BACKUP.md`) | BLOQUEADO |
| P4 | `backup.js` não cobre o schema `auth` (logins) | PARCIAL |

## 2. Objetivo e não objetivos
**Objetivo:** servir a PWA (Business + Cliente) a partir de Cloudflare Workers Static Assets, sem código de servidor, com cabeçalhos HTTP de segurança iguais ou mais fortes que o `render.yaml`; e ter cópia de backup criptografada, imutável e fora do Supabase.

**Não objetivos (fora de escopo, decisão explícita):**
- API Express continua no Render. Migrar para Workers = reescrita, e o agendador de lembretes (intervalo de 60 s em processo) não roda em Workers.
- Banco continua no Supabase. D1 quebraria RLS, RPCs, Auth e `supabase/migrations.lock`.
- Nenhuma migration, nenhuma mudança de regra de negócio, preço, ledger ou RBAC.
- Nenhum Worker com código (`main`) nesta fase: só assets. Motivo: `_headers` não se aplica a respostas geradas por Worker, e sem código não há superfície de execução.

## 3. Decisões do Platform Owner (bloqueantes)
| ID | Pergunta | Recomendação | Por quê |
|---|---|---|---|
| O1 | Domínio próprio para a PWA? | **Sim** (ex.: `app.<dominio>`) | Permite HSTS com preload, DNSSEC, CAA, desligar `workers.dev`; URL estável se o provedor mudar de novo |
| O2 | Backup do provedor: Supabase Pro? | **Sim** (opção A do RUNBOOK) | Única opção que cobre o schema `auth`; nenhum dado sai do provedor |
| O3 | Cópia externa em R2 com retenção imutável? | **Sim, enviada do computador do dono** | Mantém a chave secreta do Supabase fora da Cloudflare e do GitHub |
| O4 | Quem faz o deploy da PWA? | **GitHub Actions com Environment protegido + aprovação manual** | Rastreável por SHA; token restrito; sem deploy por PR |
| O5 | Data de desligar o GitHub Pages | Após 7 dias estáveis na origem nova | Pages publica o repositório inteiro; duas origens = duas superfícies |

## 4. Requisitos de segurança (obrigatórios)
### 4.1 Conta Cloudflare
- R-CF1: 2FA com chave física (WebAuthn) no dono; nenhum membro extra sem necessidade.
- R-CF2: proibido usar a Global API Key. Token de deploy com escopo mínimo: **Account › Workers Scripts: Edit**, só esta conta, com IP de origem restrito quando possível e validade definida (≤ 90 dias, rotação registrada).
- R-CF3: token de R2 separado, **Object Write** em um único bucket, sem leitura nem exclusão.
- R-CF4: Audit Log da conta revisado a cada corte e a cada rotação.
- R-CF5: alerta de gasto/limite configurado (Workers e R2).

### 4.2 Worker da PWA (só assets)
- R-W1: `wrangler.jsonc` sem `main`; `assets.directory = dist/legacy`; `not_found_handling = "single-page-application"`.
- R-W2: `preview_urls = false`. Com domínio próprio (O1): `workers_dev = false` após o corte.
- R-W3: versão do `wrangler` fixada em `devDependencies` + lockfile; sem `npx` de versão flutuante no CI.
- R-W4: artefato publicado contém **somente** os arquivos de `scripts/public-assets.json` + `_headers`. Gate de CI reprova qualquer arquivo extra (`.md`, `.env`, `backend/`, `supabase/`, `data/`).

### 4.3 Cabeçalhos HTTP (`_headers`, gerado na build)
Mínimo = o bloco `headers` do `render.yaml`, com estes ajustes:
- R-H1: CSP sem `localhost`/`127.0.0.1` (a meta tag do `index.html` os permite para dev; o cabeçalho HTTP restringe, e o navegador aplica as duas).
- R-H2: `connect-src` só `'self'`, a API e o Supabase de produção (`gsttjozcmdvgstcpadiq`). Nunca o staging `hyzoocmmtmjlgdyifwhu`.
- R-H3: adicionar `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` (só com domínio próprio, O1), `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`.
- R-H4: `Cache-Control: no-cache` em `/service-worker.js`, `/sw-cliente.js`, `/manifest.json`, `/manifest-cliente.json`, `/config.json`.
- R-H5: fonte única: o `_headers` é gerado a partir do `render.yaml` (ou o inverso) por script; teste reprova divergência. Linha ≤ 2.000 caracteres, ≤ 100 regras (limite da plataforma).

### 4.4 Backend, Auth e CORS (Render/Supabase)
- R-B1: `CORS_ORIGIN` com origens exatas, separadas por vírgula; proibido `*` e `null` em produção (o código aceita ambos).
- R-B2: Supabase Auth: Site URL e Redirect URLs com a URL exata da nova origem; sem curingas.
- R-B3: depois de desligar o Pages (O5), remover `GITHUB_PAGES_ORIGIN` fixo em `backend/src/app.js` e `backend/src/routes/clientePortal.js` (PR separado, com teste de CORS negativo).
- R-B4: `APP_PUBLIC_URL` aponta para a nova origem só no corte.

### 4.5 Backup
- R-BK1: antes de qualquer etapa de corte: `backup.js` + `restore-check.js` com sucesso, rodados pelo dono no próprio computador.
- R-BK2: criptografia **assimétrica** antes de sair da máquina (`age -r <chave pública>`); chave privada offline, fora de nuvem sincronizada. Quem envia não consegue ler.
- R-BK3: bucket R2 privado, sem acesso público nem domínio, com **Bucket Lock** (retenção mínima de 30 dias) para que nem o token de escrita apague ou sobrescreva.
- R-BK4: arquivo nomeado por data + SHA-256 do texto cifrado; hash registrado no log de operação (sem dados pessoais).
- R-BK5: exportar a lista de usuários do Auth (sem senhas) junto, até O2 ser resolvida.
- R-BK6: nunca: backup em repositório, artefato de CI, chat, `data/*.json` ou pasta sincronizada.

## 5. Etapas (cada uma reversível; não pular)
| Etapa | Entrega | Quem | Autorização | Validação | Rollback |
|---|---|---|---|---|---|
| E0 | Backup + restore-check + hash + exportação de usuários; SHA `main` anotado | Dono | Já pedida ("fazer backup") — execução pelo dono | `restore-check` exit 0; hash registrado | n/a (só leitura) |
| E1 | PR: `wrangler.jsonc` só assets, gerador de `_headers`, gate de allowlist, testes | Agente | Não (sem deploy) | CI verde; controles negativos: arquivo extra reprovado, header divergente reprovado | Fechar PR |
| E2 | Conta, tokens, bucket R2 com Bucket Lock; primeira cópia cifrada enviada | Dono | Sim (conta/custo) | Objeto presente; tentativa de DELETE com o token falha | Apagar bucket vazio |
| E3 | Deploy em URL de validação (sem tráfego real) | CI com aprovação | Sim (deploy) | `smoke.js --pwa <url>` APTO; securityheaders = A+; nenhum arquivo fora da allowlist responde 200 | `wrangler delete` |
| E4 | Corte: `CORS_ORIGIN` (acrescenta), Redirect URL, `APP_PUBLIC_URL`; registrar D-138 | Dono | Sim (produção) | Login ponta a ponta; `doctor.js` APTO; push de lembrete chega | Reverter as três variáveis; Pages ainda ativo |
| E5 | Desligar GitHub Pages; remover origem fixa no backend (R-B3) | Dono + agente | Sim | URL do Pages 404; CORS do Pages recusado (teste negativo) | Religar Pages e reverter PR |
| E6 | Rotina de cópia externa: script local agendado no computador do dono (E0 → age → R2) | Dono | Sim | 7 cópias diárias com hash; 1 restore-check mensal | Desligar agendamento |

## 6. Riscos
| Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|
| Usuários presos na origem antiga (PWA instalada + service worker) | Alta | Médio | Banner na versão do Pages apontando a nova URL durante E4–E5; troca de `CACHE_NAME` |
| CSP do cabeçalho bloqueia algo que a meta permitia | Média | Alto | E3 com E2E na URL de validação antes do corte |
| Token de deploy vazado | Baixa | Alto | Escopo mínimo, Environment com aprovação, validade curta, Audit Log |
| Chave privada do backup perdida | Baixa | Crítico | Duas cópias offline em locais físicos distintos; teste de decifrar mensal |
| Ataque à conta Cloudflare (troca da PWA por versão maliciosa) | Baixa | Crítico | WebAuthn, sem Global Key, R-W4, alerta de deploy |
| Expiração de backup antes da percepção da perda (Bucket Lock curto) | Baixa | Alto | Retenção ≥ 30 dias; restore-check mensal |

## 7. Critérios de aceite
1. Nenhum arquivo fora de `scripts/public-assets.json` acessível na nova origem (lista testada, controle negativo incluso).
2. Cabeçalhos ⊇ `render.yaml` + R-H3; CSP sem localhost; teste de paridade no CI.
3. `smoke.js` e `doctor.js` APTO com a nova origem; login, agenda e checkout E2E nos cenários de `TESTING.md` afetados por origem/CORS.
4. Backup: 1 cópia cifrada em R2 que não pode ser apagada pelo token de escrita; `restore-check` exit 0 a partir da cópia baixada e decifrada.
5. GitHub Pages desligado e origem fixa removida do backend (E5), com teste de CORS negativo.
6. D-138 registrada em `docs/DECISIONS.md`; `PROJECT_STATE.md` atualizado na troca de frente.

## 8. Lacunas conhecidas
- Schema `auth` só fica coberto com O2 (Supabase Pro). Até lá, perda total exige reconvidar a equipe.
- Esta migração não resolve o Render Free dormir quando ocioso (fora de escopo).
- "Produção aprovada" exige Red Team de E3/E4; `smoke`/`doctor` provam configuração, não segurança.
