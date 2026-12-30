# KortexOS / HOPE OS — Índice documental

Este arquivo é só índice. O estado operacional está em [`PROJECT_STATE.md`](PROJECT_STATE.md). Atualizado em 2026-12-27.

## 1. Comece por aqui (ordem de leitura)
1. [`../AGENTS.md`](../AGENTS.md): contrato canônico permanente para agentes (boot, orçamento, bloqueios, segurança, QA, classificação de achados e formato de saída).
2. [`../CLAUDE.md`](../CLAUDE.md) e [`../CODEX.md`](../CODEX.md): ponteiros mínimos de entrada que delegam ao `AGENTS.md` e às skills sob demanda (autorizações e hashes das migrations vivem em [`DECISIONS.md`](DECISIONS.md) e [`../supabase/migrations.lock`](../supabase/migrations.lock)).
3. [`PROJECT_STATE.md`](PROJECT_STATE.md): leia só a seção **Estado atual**: uso real, publicação, PRs retidos, prioridade e como conferir. Única fonte de estado; o resto do arquivo é histórico.
4. [`../README.md`](../README.md) para instalação e estrutura do repositório.
5. [`../HANDOFF.md`](../HANDOFF.md) e [`../TASKS.md`](../TASKS.md) levam à seção Estado atual.

## 2. Decisões e histórico de entregas
- [`DECISIONS_INDICE.yaml`](DECISIONS_INDICE.yaml): qual decisão ainda vale, o que caiu e quem mudou, uma linha por decisão. Consulte com `rg` antes de abrir o texto.
- [`DECISIONS.md`](DECISIONS.md): decisões D-001 em diante (a mais recente no fim do arquivo), cada uma com autorização, escopo e evidência.
- [`../CHANGELOG.md`](../CHANGELOG.md): entregas concluídas, da mais nova para a mais antiga.
- [`adr/ADR-005-identity-tenant-rbac-actor.md`](adr/ADR-005-identity-tenant-rbac-actor.md): identidade, tenant, RBAC e autoria (aprovada e implementada).

## 3. Contratos e referência técnica
- [`../ARCHITECTURE.md`](../ARCHITECTURE.md) documenta fronteiras, fluxos e domínios do monorepo.
- [`../TESTING.md`](../TESTING.md) detalha o gate local, E2E, integração tenant e SQL.
- [`ROTAS.md`](ROTAS.md): **todas as rotas da API com a permissão de cada uma** (gerado do código; regenerar ao mudar rotas).
- [`API_CONTRACT.md`](API_CONTRACT.md): formato das respostas, validações e erros por área.
- [`METRICAS_DASHBOARD.md`](METRICAS_DASHBOARD.md): definições, origem, acesso e testes dos indicadores.
- [`PERMISSOES.md`](PERMISSOES.md): matriz de permissões por papel (gerada de `backend/src/auth/permissoes.js`; conferida pelo gate).
- [`DATA_CONTRACT.md`](DATA_CONTRACT.md): campos financeiros autoritativos e regra do checkout; a pasta `data/` não é versionada.
- [`SECURITY_PII_POLICY.md`](SECURITY_PII_POLICY.md): nenhum dado pessoal no Git; histórico da limpeza de julho.
- [`../supabase/README.md`](../supabase/README.md): migrations, rollbacks, gates SQL e o que fazer se a integração falhar no merge.
- [`README.md`](README.md): estrutura da pasta `docs/` e fatos de fundação.
- [`../frontend/README_FRONTEND_PATCH.md`](../frontend/README_FRONTEND_PATCH.md): a pasta `frontend/` guarda protótipos históricos. As fontes vigentes estão em `apps/`.

## 4. Runbooks
- [`../RUNBOOK.md`](../RUNBOOK.md) cobre preparação, publicação e reversão dos artefatos da PWA.
- [`RUNBOOK_MIGRATION_007.md`](RUNBOOK_MIGRATION_007.md): 007 já aplicada; mantém a verificação (§4) e a limpeza de dados (§4.1).
- [`RUNBOOK_BACKUP.md`](RUNBOOK_BACKUP.md): backup e teste de restauração; a rotina diária está adiada pelo dono.
- [`RUNBOOK_CLOUD_RUN_DEPLOY.md`](RUNBOOK_CLOUD_RUN_DEPLOY.md): recursos do Google (E2), deploy manual no Cloud Run (E3), passos do dono e rollback; D-139 DRAFT, nada implantado.
- Skills (18) em [`../.claude/skills/`](../.claude/skills/): `provar-draft-pg17` (provas de rascunhos em banco descartável), `hopeos-release-readiness`, `steward` (governança de integração e QA), `completar-lacuna`, `red-team` (auditoria focal de P0/P1 no diff), `blue-team` (remediação dirigida de findings com regressão), `deploy-producao`, `auditoria-estado`, `avaliar-proposta`, `integracao-futura`, `usabilidade-pwa` (testar e revisar tela pronta), `agendamento-inteligente`, `agenda-cards` (grade, cards e arraste da agenda), `fechar-pendencias` (triar e ordenar o que está em aberto), `orquestracao-multiagente` (motor DAG/tiers/privacidade/consolidação), `migration-segura` (ciclo completo de migrations autorizadas; base em `supabase/migrations.lock`), `app-cliente-multiservico` (evolução pública de `apps/client/` + `publicBooking.js`) e `intelligent-compact-ui-ux` (criar ou mudar tela; `references/spec.md` é a fonte única das regras de tela).

## 5. Planejamento e análises

- [PRD saída App Barber v5](planning/SAIDA_APPBARBER_V5_PRD.md): objetivos, benchmarks e ondas.
- [SPEC saída App Barber v5](planning/SAIDA_APPBARBER_V5_SPEC.md): contratos e invariantes DRAFT, sem DDL aplicada.
- [PROMPT_DEV fatia zero](planning/SAIDA_APPBARBER_V5_PROMPT_DEV.md): execução sem migration e diagnóstico local.
- Benchmark de kits SaaS (2026-12-23): [PRD](planning/BENCHMARK_KITS_PRD.md), [SPEC](planning/BENCHMARK_KITS_SPEC.md) e [PROMPT_DEV](planning/BENCHMARK_KITS_PROMPT_DEV.md): log rastreável, limite de uso, análise estática e corridas; sem migration.
- [Analítico: pendências de decisão](planning/ANALITICO_PENDENCIAS_SPEC_DRAFT.md) (26/12, **DRAFT**): M28.2, coortes de clientes e estoque; SPEC e PROMPT_DEV sem autorização de código.
- [Kardex de leitura](planning/KARDEX_LEITURA_SPEC_DRAFT.md) (27/12, **DRAFT**): contrato proposto da leitura do ledger de estoque; prova em `labs/kardex-leitura/`; sem rota.
- [Produção contínua por risco](planning/CD_GATE_RISCO_DRAFT.md) (23/12, **DRAFT**, modo sombra): matriz, certificado por SHA, pilotos e lacunas; nada ativado.
- [Migrations pendentes](planning/MIGRACOES_PENDENTES.md): inventário e ordem da campanha futura (D-144); nenhuma autorizada.
- [Migration 045 / D-140](DECISIONS.md#d-140--preparação-da-045-ledger-de-pagamento-da-equipe-m16): integrada e aplicada em produção em 14/12 (PR #202); ativação dos pagamentos é decisão separada; [UP](../supabase/migrations/045_equipe_payout_ledger.sql), [rollback](../supabase/rollback/045_down.sql) e [testes](../TESTING.md#gates-sql).
- [Skill de prontidão](../.claude/skills/hopeos-release-readiness/SKILL.md): evidência, isolamento e liberação condicionada.

SQL dentro destes documentos é **DRAFT ONLY**: o schema real está em `supabase/migrations/`. O status de cada um está no cabeçalho do próprio documento.

| Documento | Situação (revisada em 2026-12-26; 047 em 27/12) |
|---|---|
| [`planning/CAIXA_PERIODO_DRAFT.md`](planning/CAIXA_PERIODO_DRAFT.md) | **DRAFT ONLY** (28/12): caixa da abertura ao fechamento, comanda só com caixa aberto. SQL, contrato e prova; migration não autorizada. |
| [`planning/AUTORIZACAO_GERENCIAL_DRAFT.md`](planning/AUTORIZACAO_GERENCIAL_DRAFT.md) | **DRAFT ONLY** (30/12): autorização gerencial por exceção, PIN pessoal, consulta e correção compensatória no #344. |
| [`planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md`](planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md) | **PROMOVIDA — D-141** (22/12, PR #223): vínculo permanente da agenda e uso de assinatura, migration **`046`**. O documento guarda o desenho e as provas PG17. |
| [`planning/LEITURA_DIRETA_E_INDICES_047_DRAFT.md`](planning/LEITURA_DIRETA_E_INDICES_047_DRAFT.md) | **PROMOVIDA — D-143** (26/12, PR #232): fim da leitura direta das quatro tabelas da 040 e índices de agenda e caixa, migration **`047`**, aplicada em produção. O documento guarda o desenho e as provas. |
| [`planning/API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md`](planning/API_CLOUD_RUN_SAO_PAULO_PRD_DRAFT.md) | **DRAFT** (12/12): PRD da API no Cloud Run em São Paulo (cobrança por requisição, ~US$ 2/mês), lembretes via Cloud Scheduler em serviço privado; decisão proposta D-139, 1ª na ordem proposta em 13/12 (velocidade); a prioridade vigente está no Estado atual. E0 a E3 feitas, em homologação; produção continua no Render e o corte (E4) exige autorização |
| [`planning/MIGRACAO_CLOUDFLARE_PRD_DRAFT.md`](planning/MIGRACAO_CLOUDFLARE_PRD_DRAFT.md) | **DRAFT** (11/12): PRD da migração da PWA para Cloudflare Workers (só assets) e backup cifrado imutável em R2; API no Render e banco no Supabase ficam; decisão proposta D-138, 2ª na mesma ordem proposta (segurança; obrigatória antes de cliente pagante), sem deploy |
| [`planning/ONDA06_CAPACITY_DECISION_DRAFT.md`](planning/ONDA06_CAPACITY_DECISION_DRAFT.md) | **PROMOTED — D-129** (06/12): capacidade M21, migration **`042`**, rollback, gates e concorrência PostgreSQL 16. Split-Time e lista de espera automática permanecem desligados na aplicação. |
| [`planning/ONDA05_ECOSSISTEMA_FINANCEIRO_DRAFT.md`](planning/ONDA05_ECOSSISTEMA_FINANCEIRO_DRAFT.md) | **PROMOTED — D-128** (06/12): ecossistema financeiro Onda 05 (`M11`·`M14`·`M15`·`M16`), migration **`041`** + rollback + gate SQL e homologação piloto DEEP (`8,70/10`) de `intelligent-compact-ui-ux`. |
| [`planning/M26_BASELINE.md`](planning/M26_BASELINE.md) | Inventário de origem, mapa dos 52 engines por domínio, migrations e riscos da M26. |
| [`planning/M26_MONOREPO_ONDAS_00_01.md`](planning/M26_MONOREPO_ONDAS_00_01.md) | Plano de implementação e critérios de aceite da fundação reproduzível e da transição modular dos apps (D-112). |
| [`planning/APP_CLIENTE_ARQUITETURA.md`](planning/APP_CLIENTE_ARQUITETURA.md) | Proposta de produto de 25/11, revisada em 01/12 (D-111): organograma, contratos e protótipo simulado; integrações futuras não implementadas nem habilitadas por este documento |
| [`planning/APP_CLIENTE_MULTISERVICO_DRAFT.md`](planning/APP_CLIENTE_MULTISERVICO_DRAFT.md) | Desenho técnico aprovado na **D-115** (01/12): múltiplos serviços no App Cliente reusando `AtendimentoEngine` + `grupo_id` (`019`), zero tabela nova, 3 RPCs na migration **`031`** |
| [`planning/kortex6-p0/P0_INVENTARIO.md`](planning/kortex6-p0/P0_INVENTARIO.md) | KortexOS 6.0, fase P0 (29/11): baseline, inventário com evidência, 119 testes de caracterização, decisões bloqueantes do dono e roadmap reavaliado. **Roadmap itens 0 a 7 entregues (D-100 a D-109, 01/12)**; o inventário guarda o que cada decisão deixou de fora |
| [`planning/PAINEL_RADAR_PACE_ANALISE.md`](planning/PAINEL_RADAR_PACE_ANALISE.md) | Painel por intenção e referências "Radar & Pace" (29/11): situação real, Red Team e especificação aprovada das D-089 a D-095 (implementadas) |
| [`planning/M28_2_RAIO_X_MENSAL_PRD.md`](planning/M28_2_RAIO_X_MENSAL_PRD.md) | Raio-x Mensal M28.2 (16/12): PRD + PROMPT_DEV em 3 PRs, zero migration; **BLOQUEADO** pela P1 até a P1.6 com dado real (#207 integrado em 17/12) |
| [`planning/AGENDA_CARDS_ETAPA4.md`](planning/AGENDA_CARDS_ETAPA4.md) | Cards etapa 4 (26/11): legenda, estrelas, "$" do pago, alças de cima e de baixo, passo do arraste; ideias de baixo esforço cognitivo; decisões do dono pendentes |
| [`planning/INTELLIGENCE_DASHBOARD.md`](planning/INTELLIGENCE_DASHBOARD.md) | D-072: inventário, arquitetura, seleção de gráficos e critérios de validação |
| [`planning/BLUEPRINT_MASTER_V2_ANALISE.md`](planning/BLUEPRINT_MASTER_V2_ANALISE.md) | Ondas 1 e 2 feitas (D-062, D-063); decisões da Onda 3 pendentes |
| [`planning/CADASTROS_PROFUNDIDADE_ANALISE.md`](planning/CADASTROS_PROFUNDIDADE_ANALISE.md) | Análise; decisões do dono pendentes (ficha do cliente, leitura do AppBarber) |
| [`planning/ROADMAP_SUBSTITUIR_APPBARBER.md`](planning/ROADMAP_SUBSTITUIR_APPBARBER.md) | Planejamento; tabela de situação dos 9 itens no topo |
| [`planning/INTEGRACOES_FUTURAS.md`](planning/INTEGRACOES_FUTURAS.md) | Arquitetura desacoplada por Portas & Adaptadores (D-113): Asaas como 1º gateway B2C (§1 + notas v3), NFS-e (§2), WhatsApp/SMS sobre `canais.js` (§3), e-mail/OTP (§7), SaaS B2B (§8), outbox (§9) e calendário/ERP (§10); §4–5 implementados (D-017) |
| [`planning/ASSINATURAS_DESENHO.md`](planning/ASSINATURAS_DESENHO.md), [`ASSINATURAS_ONDA_A_PLANO.md`](planning/ASSINATURAS_ONDA_A_PLANO.md), [`ASSINATURAS_PACOTES_BENCHMARK_2026-11-16.md`](planning/ASSINATURAS_PACOTES_BENCHMARK_2026-11-16.md), [`APPBARBER_ASSINATURAS_PACOTES_LEITURA_2026-11-16.md`](planning/APPBARBER_ASSINATURAS_PACOTES_LEITURA_2026-11-16.md) | Onda A implementada (D-042 a D-045); cobrança recorrente pendente de fornecedor |
| [`planning/AGENDAMENTO_ONLINE_DRAFT.md`](planning/AGENDAMENTO_ONLINE_DRAFT.md), [`AGENDAMENTO_PONTA_A_PONTA_AUDITORIA.md`](planning/AGENDAMENTO_PONTA_A_PONTA_AUDITORIA.md), [`AVISO_PRIVACIDADE_AGENDAMENTO_DRAFT.md`](planning/AVISO_PRIVACIDADE_AGENDAMENTO_DRAFT.md) | Implementado (C1–C5); aviso operacional de piloto aprovado na versão `2026-12-01` (D-113, sem parecer jurídico); link desligado até Red Team "Link Ligado" |
| [`planning/AGENDAMENTO_INTELIGENTE_ANALISE.md`](planning/AGENDAMENTO_INTELIGENTE_ANALISE.md), [`DISPONIBILIDADE_ESCALAS.md`](planning/DISPONIBILIDADE_ESCALAS.md) | Implementados (D-033, D-035, D-040) |
| [`planning/ESTORNO_COMANDA_DRAFT.md`](planning/ESTORNO_COMANDA_DRAFT.md) | Implementado (009, D-013) |
| [`planning/ONBOARDING_SETUP_ANALISE.md`](planning/ONBOARDING_SETUP_ANALISE.md), [`DESEMPENHO_MARGEM_ANALISE.md`](planning/DESEMPENHO_MARGEM_ANALISE.md), [`BLUEPRINT_BEAUTY_WELLNESS_ANALISE.md`](planning/BLUEPRINT_BEAUTY_WELLNESS_ANALISE.md) | Análises de propostas externas; partes aproveitadas e implementadas (D-008, D-009, D-012, D-023) |
| [`planning/PERMISSOES_POR_PAPEL.md`](planning/PERMISSOES_POR_PAPEL.md) | Desenho original; implementado (D-032, migration 012) |
| [`planning/REDESIGN_PONTA_A_PONTA.md`](planning/REDESIGN_PONTA_A_PONTA.md) | Planejamento do redesign; fases 1 e 2 entregues (D-022) |
| [`planning/AUTH_PWA_IMPLEMENTACAO.md`](planning/AUTH_PWA_IMPLEMENTACAO.md) | D-056: login social, link e código atrás de flags; provedores e SMTP reais não validados |
| [`planning/CAIXA_GUARDA_FECHAMENTO_DRAFT.md`](planning/CAIXA_GUARDA_FECHAMENTO_DRAFT.md) | **DRAFT ONLY** (23/12) · guarda que efetiva ou cancela uma tentativa de fechamento de caixa. Preparação autorizada na D-145; promoção pendente de decisão do Owner. |

## 6. Auditorias e Red Team datados (evidência; não sobrescrever)
Cada um descreve o estado **na data do arquivo**. O estado de hoje vale em `PROJECT_STATE.md`.
- [`audit/AUDITORIA_V2_2026-12-15.md`](audit/AUDITORIA_V2_2026-12-15.md) (15/12, PR #208 `ed92cb4`): auditoria V2 × evolução da V1 (veredito: evoluir V1, P1 aprovada, CI SQL migrado para Postgres 17); corte de produção D-137 (`diferenca = 0`, 17/12) destravou a virada do PR #207 (ver `PROJECT_STATE.md`).
- [`audit/AUDITORIA_E_BENCHMARK_2026-11.md`](audit/AUDITORIA_E_BENCHMARK_2026-11.md) (08/11) e [`2026-11-10`](audit/AUDITORIA_E_BENCHMARK_2026-11-10.md): auditoria de estado e benchmark global.
- [`audit/RED_TEAM_2026-11.md`](audit/RED_TEAM_2026-11.md) (09/11) e [`RED_TEAM_2026-11-16_PRODUCAO_C1.md`](audit/RED_TEAM_2026-11-16_PRODUCAO_C1.md): Red Team do agendamento online, estorno, auth e PWA; C1 em produção.
- [`audit/AUDITORIA_RECORRENCIA_2026-11-16.md`](audit/AUDITORIA_RECORRENCIA_2026-11-16.md): recorrência que não aparecia na agenda.
- [`audit/COMANDAS_D057.md`](audit/COMANDAS_D057.md): evidências da revisão do checkout e das comandas (D-057).
- [`audit/TRIGGER_AUTH_USERS_2026-11-23.md`](audit/TRIGGER_AUTH_USERS_2026-11-23.md): trigger `auth.users → app_users` falha ao recriar e-mail já usado (P2; correção pendente de autorização).
- [`audit/MELHORES_PRATICAS_GLOBAIS_2026-11-10.md`](audit/MELHORES_PRATICAS_GLOBAIS_2026-11-10.md): práticas de outras disciplinas × HOPE OS.
- Pesquisa e justificativas: [`DILEMA_EXCLUIR_VS_DESATIVAR_SNAPSHOT.md`](DILEMA_EXCLUIR_VS_DESATIVAR_SNAPSHOT.md) (cadastro desativa, não apaga; é o que o sistema faz) e [`AI_MODEL_SELECTION_RATIONALE.md`](AI_MODEL_SELECTION_RATIONALE.md) (**histórico/legado** de jul/2026 — não representa a política atual de roteamento por capacidade/tiers em `AGENTS.md` e `orquestracao-multiagente`).
- [`promo/README.md`](promo/README.md): kit promocional (rascunho, fora do produto).

## 7. Histórico de julho de 2026 (V1.0–V1.4 e KortexOS 5.1): NÃO representa o estado atual
Tudo em [`historico/`](historico/) (41 arquivos, movidos sem alterar o conteúdo; ver [`historico/README.md`](historico/README.md)). É evidência preservada por regra do `AGENTS.md`: não sobrescrever auditorias, prompts históricos nem evidências do dono. **Afirmações como "base real 001–006", "faixa 007+ reservada ao KortexOS 5.1" e "projeto `qosioymzswhkqkziocas`" são do passado**: hoje a base versionada vai até a `047` (em `supabase/migrations.lock`) e a produção é o projeto `hopeos-v1`. O caminho do produto é evoluir o HOPE OS (D-021).
- [`historico/canon/`](historico/canon/) e [`historico/architecture/`](historico/architecture/): visão KortexOS 5.1 (Master Briefing, Benchmark, Proposal, Truth Map, Blueprint).
- [`historico/planning/KORTEXOS_5_1_MIGRATION_MAP.md`](historico/planning/KORTEXOS_5_1_MIGRATION_MAP.md), [`KORTEXOS_5_1_SQL_MASTER_PLANNING.md`](historico/planning/KORTEXOS_5_1_SQL_MASTER_PLANNING.md), [`KORTEXOS_5_1_SQL_MASTER_DRAFT.md`](historico/planning/KORTEXOS_5_1_SQL_MASTER_DRAFT.md): planejamento e SQL do 5.1 (DRAFT ONLY, **nunca executar**; a numeração 046–060 é obsoleta).
- [`historico/redteam/`](historico/redteam/) e [`historico/prompts/`](historico/prompts/): plano de correção e prompt de Red Team do 5.1.
- [`historico/audit_global/`](historico/audit_global/): auditoria global de julho (14 arquivos), incluindo checklists de produção da V1.4.1.
- [`historico/FRONTEND_V1_3_UI_UX_AUDIT.md`](historico/FRONTEND_V1_3_UI_UX_AUDIT.md), [`historico/FRONTEND_V1_3_ADVERSARIAL_AUDIT.md`](historico/FRONTEND_V1_3_ADVERSARIAL_AUDIT.md), [`historico/RENDER_DEPLOYMENT_VALIDATION.md`](historico/RENDER_DEPLOYMENT_VALIDATION.md): auditorias e validação de V1.3 e V1.4.1.
- [`historico/legacy/`](historico/legacy/) (SMART_FLOW 4.0, V1.0 e V1.1) e [`historico/archive/`](historico/archive/): referências históricas e arquivos arquivados.
