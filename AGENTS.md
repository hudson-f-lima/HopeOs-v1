# Contrato dos agentes do KortexOS

## Entrada dirigida
Leia TASKS.md e HANDOFF.md como índices. Abra em docs/PROJECT_STATE.md apenas a seção da frente ativa. O estado e as evidências de continuidade vivem nesse documento. Consulte docs/INDEX.md para localizar material adicional.
Para alterar rotas, motores, repositórios, PWAs ou publicação, abra ARCHITECTURE.md. Para selecionar ou interpretar gates, abra TESTING.md e .agents/rules/qa-e2e.md. Para qualquer tarefa de SQL, schema, rollback, limpeza ou migration, leia primeiro .agents/rules/migrations.md.

## Autoridade e limites
- Mantenha o limite V1.0–V1.4. V1.5 permanece bloqueada. Escala global, funcionalidades novas e regras de negócio exigem autorização específica do Platform Owner registrada em docs/DECISIONS.md. Respeite os bloqueios P0.
- Resolva o tenant autenticado exclusivamente por req.auth.empresa_id. Body e query não conferem autoridade. Exija evidência específica de isolamento antes de qualquer afirmação de segurança multi-tenant.
- JWT é o fluxo de sessão. API_ACCESS_TOKEN é transitório, sujeito ao corte por LEGACY_TOKEN_AUTH_ENABLED. service_role e chaves privadas ficam no backend.
- Toda rota de negócio declara authorize com a ação correspondente. Justifique cada rota pública na lista ROTAS_SEM_RBAC do gate Red Team.
- O backend determina preço, comissão, gorjeta, taxa, líquido, saldo, estoque e agenda. A tela pede a prévia. Use motores puros, valores monetários em centavos inteiros e respeite a cota-parte da Lei do Salão-Parceiro.
- Eventos da agenda e do ledger são imutáveis. Corrija com estorno ou novo evento. O ledger é protegido desde 009 e metas_historico é só inclusão desde 030.
- Escape texto livre com escapeHtml ao compor HTML. Logs de erro 4xx cabem em uma linha e omitem PII. Traduza erros RPC no repositório e confira a paridade do banco com memoryBackend.
- As migrations publicadas 001–035 são imutáveis. A faixa 036+ exige decisão específica e registro em supabase/migrations.lock. SQL de rascunho somente em Markdown marcado DRAFT ONLY. Qualquer SQL executável, operação de produção ou deploy exige autorização expressa.

## Documentação e evidências
Classifique achados como REAL, PARCIAL, MOCKADO, HARDCODED, CRÍTICO, BLOQUEADO, DESCONHECIDO, OBSOLETO ou CONTRADITÓRIO.
Faça correções documentais in-place e atualize o índice quando aplicável. Preserve auditorias, prompts históricos e evidências originais do Owner. Aprovação documental exige Red Team real registrado. Aprovação de produção exige evidência do ambiente e Red Team quando aplicável.

## Desenvolvimento e colaboração
Edite as fontes em apps/business, apps/client e packages/shared. Consulte scripts/public-assets.json para identificar os espelhos. Ao alterar o shell, revise SHELL_ASSETS e CACHE_NAME. Rode compat:sync quando uma fonte publicada mudar e confira a projeção com compat:check.
Delegue somente com ganho concreto. Prefira execução direta para tarefas curtas ou acopladas. Escolha o menor esforço suficiente, limite contexto, atribua dono por arquivo e paralelize apenas trabalhos independentes em branches isoladas. Escale por risco ou evidência nova. O agente principal integra e verifica o resultado.
Confira IDs de decisão contra a main antes de integrar branches. D-119 é a última decisão na base desta revisão. Registre decisões somente quando autorizado. Alegações de economia de tokens, tempo ou custo exigem medição.
Ao entregar funcionalidade, confira contrato da API, índice de rotas, documentação vigente e changelog pertinentes. Registre gates no agregado correto e roteiros E2E em CASOS.

## Entrega
Use commit curto e descritivo em português, com a decisão aplicável. Exclua segredos, dados pessoais, .env e data/*.json de commits e PRs. Abra PR em rascunho. O merge cabe exclusivamente ao Platform Owner.
Ao alterar arquivos, informe FILES_CHANGED, BLOCKERS_REMAINING, VEREDITO, TESTS_EXECUTED e GAPS. Vincule resultados ao SHA e indique o que depende de validação externa. Antes de pedir revisão, confira o diff, rode o gate da raiz e os E2E conforme TESTING.md.
