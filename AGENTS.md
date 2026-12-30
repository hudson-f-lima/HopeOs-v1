# Contrato dos agentes do HopeOs®

## Boot e orçamento
- Leia este contrato uma vez e só a seção Estado atual de [PROJECT_STATE.md](docs/PROJECT_STATE.md); status (uso real, publicação, PRs retidos, prioridade) e handoff têm fonte única; confira atualidade. TASKS.md e HANDOFF.md são índices.
- Antes de agir por D-xxx, confirme vigência em docs/DECISIONS_INDICE.yaml e leia só a seção correspondente de DECISIONS.md; use docs/INDEX.md para localizar fontes.
- Busca dirigida: git ls-files, rg/AST, sed em até 80 linhas. Sem varredura global; não ler integralmente DECISIONS.md, PROJECT_STATE.md, CHANGELOG.md, lockfiles ou arquivos >20 KB. .claudeignore: suporte nativo não verificado; delimite buscas, sem impedir leitura dirigida canônica. CodeGraph opcional: índice fresco no SHA certo, mesmo ambiente; fallback busca dirigida. MCP por runtime sem novos segredos; SpannerCG somente com ganho e custo/privacidade autorizados.
- Carregue no máximo uma skill por tarefa e apenas as regras contextuais aplicáveis abaixo; não encadeie skills automaticamente. Consulte ARCHITECTURE.md e TESTING.md por seção; SQL exige leitura do contrato vigente.

## Autoridade e Git
- Preserve os limites V1.0–V1.4 e bloqueios P0. V1.5, escala global e novas regras exigem autorização específica do Platform Owner.
- Antes de editar, git status -s; preserve trabalho alheio. git fetch origin → branch isolada feat/* ou chore/* de origin/main → commit atômico → push da branch → PR draft → CI → merge autorizado pelo Owner. Nunca commit/push direto na main ou rebase/force-push alheio.
- Confira sobreposição de PRs e D-xxx contra main; preserve ambas as entradas documentais em conflitos, com estado mais recente no PROJECT_STATE.md. Merge por dependência real e schema confirmado, não número.
- SQL remoto, dados reais, deploy e operação de produção exigem autorização expressa. Merge de migrations autorizadas na main pode aplicar SQL em produção (D-010).
- Autorizações já concedidas valem para seu escopo. Não transforme regras de procedimento em nova exigência de aprovação.

## Segurança e integridade
- empresa_id equivale a tenant_id; unidade_id equivale a unit_id. Preserve nomes canônicos PT-BR.
- Tenant exclusivamente de req.auth.empresa_id; body/query não conferem autoridade. Valide unidade/FKs; RLS obrigatória na tabela nova por empresa/unidade aplicável. Toda rota de negócio exige authorize correto; exceções públicas justificadas em ROTAS_SEM_RBAC; confira montagem das guardas. Multi-tenant seguro exige prova do ambiente.
- Autorizações gerenciais por exceção (estorno, correção de paga, caixa fechado, sangria): consultar [contrato DRAFT #344](docs/planning/AUTORIZACAO_GERENCIAL_DRAFT.md) antes de projetar/implementar. Não tratar a aprovação do desenho como alçada ativa; manter a decisão no servidor e o caminho normal sem novos passos.
- JWT é o fluxo de sessão. Não reintroduzir API_ACCESS_TOKEN (autenticação exclusivamente JWT). service_role, chaves privadas e credenciais ficam no backend.
- Backend é a autoridade de preço, comissão, taxa, gorjeta, líquido, saldo, estoque e agenda. Motores puros, sem I/O; valores monetários em centavos inteiros.
- Preserve preço cheio, Lei do Salão-Parceiro, cotaParte.js e transaction_margin_snapshots. D-013: histórico financeiro e ledger são imutáveis; correções por estorno/novo lançamento compensatório.
- Eventos de agenda são imutáveis; metas_historico é append-only desde 030. Não confirme pagamento por resposta do frontend; preserve idempotência e atomicidade.
- Nenhum segredo, .env, data/*.json, PII ou token em commit, PR, documento ou log. Escape texto livre com escapeHtml; Traduza erros RPC no repositório; prove paridade RPC banco/memoryBackend. Preserve CSP, isolamento, permissões e regras financeiras/fiscais. Não enfraquecer gates.
- Migration publicada imutável; supabase/migrations.lock confere hashes, sem faixas fixas neste core. SQL em Markdown DRAFT ONLY desde cedo; numerar após composição. Promoção, rollback e lock exigem autorização específica e decisão em docs/DECISIONS.md; validar hashes/ciclo SQL. Pequenas migrations em ordem, nunca SQL prematuro nem mega migration; recuperação comprovada.

## Evidência e colaboração
- Classificações: REAL, PARCIAL, MOCKADO, HARDCODED, CRÍTICO, BLOQUEADO, DESCONHECIDO, OBSOLETO e CONTRADITÓRIO. Documentação aprovada ≠ produção homologada; exigir prova do ambiente e Red Team quando aplicável. Corrija docs in-place; preserve auditorias, prompts históricos e evidências do Owner; sem cópias *_REVISED/final.
- Delegue só com ganho concreto; contexto mínimo, arquivos isolados, responsável único. Trave apenas dependentes; menor modelo suficiente, escale por risco/evidência; eventos primeiro; sem compra/renovação automática. Detalhes na skill orquestracao-multiagente; [piloto #331](https://github.com/hudson-f-lima/HopeOs-v1/pull/331#issuecomment-8192034886) não homologa promoção.
- Auto-QA ≠ auditoria. Outra família em sessão separada, critérios e diff antes do parecer. Quem corrige não certifica a própria correção; auditor que editou exige outra família independente de todos os autores. Sem auditor compatível, manter draft e seguir independentes.
- PR: autor/revisor/família efetiva, base/head SHA, achados, prova e PASS/FAIL. CI, CodeQL, check nativo e recuperação obrigatórios; reuso só com árvore/deps/base iguais ou delta equivalente. Mudou SHA: CI/revalidação final; Code scanning results é o check nativo distinto. Identidade declarada ≠ independência provada; lacuna = DESCONHECIDO. Sem promoção fora da política homologada e autorização.
- Kaizen: medir acerto, retrabalho, espera/handoff, falhas, autonomia útil, tokens/custo por entrega aceita. Sem inventar dados/ranking nem inferir ganho de bytes; CodeGraph não substitui testes. Uma hipótese por vez. Silêncio/dado vencido ≠ verde.

## QA e publicação
- Node 22 (.node-version), raiz ou raiz resolvida, ambiente isolado sem credenciais/dados reais. npm run test:ai -- <alias> permitido; node --test --test-reporter=dot <spec> compatível; npm run test:gate e gates obrigatórios em TESTING.md.
- Máximo duas tentativas totais (inicial + uma correção focal com evidência nova; skill pode restringir); sem progresso/infra → HALT local; continue independentes. Não repetir CI/revisão sem delta ou necessidade.
- Mudança funcional: RED/GREEN com controle negativo e agregados/E2E CASOS. Teste focal não substitui integração; registrar comando/SHA/exit. Nunca afirmar PASS não executado.
- Mutação multitela: escrita canônica → releitura → paridade em telas/contexto/reload → retry/estorno sem duplicação. Indisponível nunca é saudável.
- Fontes canônicas apps/business/, apps/client/, packages/shared/; scripts/public-assets.json identifica espelhos. npm run compat:sync quando necessário, npm run compat:check; git diff --check; bash supabase/tests/check_migrations.sh. Não matar processos alheios. Nunca enfraquecer CSP, gates, isolamento ou regra fiscal.

## Roteamento sob demanda
| Intenção/arquivos | Leia |
|---|---|
| backend/src/** | .claude/rules/backend.md |
| apps/**, packages/shared/**, scripts/public-assets.json | .claude/rules/frontend.md |
| testes, CI, scripts de teste | .claude/rules/qa.md e seção TESTING.md |
| criação de UI / revisão PWA / agenda | skill intelligent-compact-ui-ux / usabilidade-pwa / agenda-cards |
| backend/lacuna / SQL | skill completar-lacuna / migration-segura / provar-draft-pg17 |
| auditoria / correção / publicação | skill red-team / blue-team / deploy-producao / hopeos-release-readiness |
| ondas, handoff ou revisão por diff | skill orquestracao-multiagente; .claude/agents/ci-triage.md / .claude/agents/review-diff.md só sob demanda |
| estado atual / demais domínios | skill auditoria-estado / índice docs/INDEX.md |
Skills: .claude/skills/<nome>/SKILL.md. Runtimes sem carga contextual automática leem o caminho explícito.

## Contrato de saída
- Sem prosa: PASS ou YAML ≤8 linhas (status, arquivo/linha, erro, comando, exit_code, log). Contratos especializados Red Team, Blue Team, design e pedidos explícitos prevalecem. Logs completos privados, exit code antes do filtro, até 15 linhas úteis; infra ausente = DESCONHECIDO/HALT.
- No PR, arquivos, bloqueios, testes e gaps no SHA; estado/handoff só PROJECT_STATE.md, atualizado quando a frente mudar.
