# Contrato dos agentes do HopeOs®

## Boot e orçamento
- Leia este contrato uma vez. Em seguida leia só a seção Estado atual de docs/PROJECT_STATE.md: é a única fonte do status (uso real, publicação, PRs retidos, prioridade) e diz como conferir se ainda vale. O resto daquele arquivo é histórico; TASKS.md e HANDOFF.md são índices.
- Antes de seguir uma decisão D-xxx, confira em docs/DECISIONS_INDICE.yaml, com rg por número ou tema, se ela ainda vale; depois abra só a seção dela em DECISIONS.md.
- Consulte docs/INDEX.md para localizar um documento. Não leia integralmente DECISIONS.md, PROJECT_STATE.md, CHANGELOG.md, lockfiles de dependências ou arquivos maiores que 20 KB.
- Use git ls-files, rg/AST e sed -n em trechos de até 80 linhas. Sem varredura global por padrão. CodeGraph é opcional em análise de dependências/impacto: índice fresco no SHA correto, reutilizado no mesmo ambiente; se faltar, volte à busca dirigida. MCP por runtime com acesso existente, sem novos segredos. SpannerCG só após ganho comprovado e autorização de custo/privacidade.
- Carregue no máximo uma skill por tarefa. Não siga encadeamentos automáticos para outras skills; aplique as invariantes deste core e consulte referências do domínio apenas quando necessárias.
- .claudeignore registra exclusões pretendidas; suporte nativo NÃO VERIFICADO. Delimite buscas explicitamente, independentemente desse arquivo. Exclusão de busca não proíbe leitura dirigida de documento canônico.
- Ao alterar código, consulte apenas as seções pertinentes de ARCHITECTURE.md. Ao selecionar gates, consulte TESTING.md. SQL exige autorização e leitura dirigida do contrato vigente.

## Autoridade e Git
- Preserve os limites V1.0–V1.4 e bloqueios P0. V1.5, escala global e novas regras exigem autorização específica do Platform Owner.
- Antes de editar: git status -s. Preserve mudanças preexistentes e trabalho alheio. Nunca faça commit ou push direto na main.
- Fluxo trunk-based: git fetch origin → branch nova feat/* ou chore/* a partir de origin/main → commit atômico → push da branch → PR rascunho → CI → merge autorizado pelo Owner.
- Confira sobreposição de PRs e IDs D-xxx contra a main antes de integrar. Nunca rebase/force-push em branch alheia. Preserve ambas as entradas documentais em conflitos; na seção Estado atual, fica a conferência mais recente.
- SQL remoto, dados reais, deploy e operação de produção exigem autorização expressa. Merge de migrations autorizadas na main pode aplicar SQL em produção (D-010).
- Autorizações já concedidas valem para seu escopo. Não transforme regras de procedimento em nova exigência de aprovação.

## Segurança e integridade
- empresa_id equivale a tenant_id; unidade_id equivale a unit_id. Preserve nomes canônicos PT-BR.
- Em rotas autenticadas, tenant vem exclusivamente de req.auth.empresa_id. Body/query não conferem autoridade; valide pertencimento de unidade e de todas as FKs.
- Exija RLS em tabelas novas com isolamento por empresa e, quando aplicável, unidade. Não declare multi-tenant seguro sem prova específica do ambiente.
- Toda rota de negócio declara authorize com a ação correta. Exceção pública exige justificativa em ROTAS_SEM_RBAC; confirme ordem de montagem e alcance das guardas.
- Autorizações gerenciais por exceção (estorno, correção de paga, caixa fechado, sangria): consultar [contrato DRAFT #344](docs/planning/AUTORIZACAO_GERENCIAL_DRAFT.md) antes de projetar/implementar. Não tratar a aprovação do desenho como alçada ativa; manter a decisão no servidor e o caminho normal sem novos passos.
- JWT é o fluxo de sessão. Não reintroduza autenticação por API_ACCESS_TOKEN. service_role, chaves privadas e credenciais ficam no backend.
- Backend é a autoridade de preço, comissão, taxa, gorjeta, líquido, saldo, estoque e agenda. Motores puros, sem I/O; valores monetários em centavos inteiros.
- Preserve preço cheio, Lei do Salão-Parceiro, cotaParte.js e transaction_margin_snapshots. D-013: histórico financeiro e ledger são imutáveis; correções por estorno/novo lançamento compensatório.
- Eventos de agenda são imutáveis; metas_historico é append-only desde 030. Não confirme pagamento por resposta do frontend; preserve idempotência e atomicidade.
- Escape texto livre com escapeHtml ao compor HTML. Logs 4xx em uma linha, sem PII ou tokens. Traduza erros RPC no repositório e prove paridade banco/memoryBackend.
- Em testes, injete relógio; fixtures não dependem da data real. E2E usa America/Sao_Paulo e helpers de backend/tests/e2e/navegacao.js.
- Todas as migrations publicadas são imutáveis; supabase/migrations.lock é o contrato de hashes, sem faixas fixas neste core. Não editar arquivo publicado para corrigir schema.
- SQL proposto fica em Markdown DRAFT ONLY. Promoção de migration nova, rollback e atualização do lock exigem autorização específica e decisão em docs/DECISIONS.md; validar hashes e ciclo SQL.
- Nenhum segredo, .env, data/*.json ou dado pessoal em commit, PR ou documento.

## Evidência e colaboração
- Classificações: REAL, PARCIAL, MOCKADO, HARDCODED, CRÍTICO, BLOQUEADO, DESCONHECIDO, OBSOLETO e CONTRADITÓRIO.
- Aprovação documental e evidência de produção são distintas. Produção aprovada exige prova do ambiente e Red Team quando aplicável.
- Corrija documentação in-place. Preserve auditorias, prompts históricos e evidências do Owner; não criar cópias *_REVISED/final.
- Delegue apenas com ganho concreto, responsabilidade por arquivo, contexto mínimo e integração pelo coordenador. Paralelize frentes independentes com isolamento de branch. Ao terminar ou bloquear, encaminhe a próxima tarefa elegível; redistribua por capacidade/cota real, sem duplicar trabalho.
- Use menor capacidade suficiente; escale por risco ou evidência nova. Sugestão de roteamento: Reasoning para segurança/fiscal/SQL; Fast para inventário/extração. Disponibilidade e temperatura dependem do runtime.
- Auto-QA é do executor; a revisão independente já exigida deve ser feita por outra família de modelo, em sessão separada (Claude/GPT/Gemini), independentemente da plataforma. Aplique critérios e diff antes de ler o veredito do executor. **Quem corrige não certifica a própria correção:** falha simples volta ao autor; se o auditor editar, outra família independente dos autores do conteúdo revalida a versão final. Revise o delta e dependências afetadas; amplie se o efeito não for comprovadamente idêntico. Sem auditor compatível, mantenha o rascunho e siga tarefas independentes.
- Rodízio dinâmico Lean: eventos primeiro, CI e revisão em paralelo após QA focal; indisponibilidade/cota transfere apenas a etapa pendente, sem releitura integral, nova compra ou renovação automática. Sem evento disponível, piloto de coleta em 3–5 min e uma contingência se necessário; registre despacho, conclusão (se observável), coleta e merge. Piloto das próximas cinco entregas autorizado em [#331](https://github.com/hudson-f-lima/HopeOs-v1/pull/331#issuecomment-8192034886), não homologação automática.
- Registre no PR: executor/revisor (identidade e família/modelo efetivo), base/head SHA, achados, evidência verificável e PASS/FAIL. Identidade e autoria declaradas não provam independência; lacuna = DESCONHECIDO. CI/CodeQL, Code scanning results (check nativo distinto) e recuperação continuam obrigatórios conforme [TESTING.md](TESTING.md); reuso exige árvore, dependências e base idênticas ou equivalência do delta demonstrada; SHA final sempre testado. Sem promoção automática fora da política homologada e da autorização vigente.
- Alegações de economia exigem medição; inventário em disco não prova impacto de boot. Meça por função e risco: acerto na primeira tentativa, achados confirmados/falsos PASS, autonomia útil, retrabalho, espera/handoff, regressão e tokens/custo reais por entrega aceita. Não invente dados ou ranking; uma hipótese Kaizen por vez, antes/depois. CodeGraph não substitui testes nem comprova economia só por reduzir bytes.

## QA e publicação
- Node 22 conforme .node-version. Execute da raiz ou resolva a raiz no runner; use ambiente offline com fixtures fictícias e sem credenciais reais.
- QA focal: npm run test:ai -- <alias> somente para aliases permitidos; node --test <spec> somente para specs compatíveis. Scripts próprios usam o comando real documentado.
- node:test suporta --test-reporter=dot. Não passe flags de outro runner. Capture stdout/stderr completos em log privado, preserve exit code antes de filtrar e exiba até 15 linhas úteis.
- Máximo de duas tentativas totais (a inicial e uma correção focal com evidência nova); skills podem impor limite mais restrito. Sem progresso ou falha de infraestrutura → HALT da frente; prossiga nas independentes. Não repita CI/revisão sem mudança ou necessidade comprovada; gates finais continuam obrigatórios.
- Teste focal não substitui build, compatibilidade, gates SQL ou suítes exigidas pelo CI. Registre comando, SHA e exit code; nunca declare PASS para etapa não executada.
- Para mudanças funcionais, prove o teste com controle negativo dirigido e registre-o no agregado correspondente. Registre E2E em CASOS; selecione cenários afetados conforme TESTING.md.
- Mutação que afeta mais de uma tela: prove escrita canônica → releitura pela rota existente → paridade nas telas afetadas, na mesma sessão e em novo contexto/reload quando aplicável → retry/estorno sem dupla gravação. Falha ou indisponibilidade nunca parece dado saudável. RED/GREEN na suíte existente.
- Fontes canônicas: apps/business/, apps/client/ e packages/shared/. scripts/public-assets.json identifica espelhos publicados. Edite fontes e execute compat:sync quando mudarem.
- Shell Business: revise SHELL_ASSETS e preserve o escopo dos caches. Não altere CACHE_NAME: a publicação gera a versão pelo conteúdo. Em conflito nessa linha, fica a da main. Confira compat:check após sincronizar.
- Nunca matar processos de outra tarefa nem enfraquecer CSP, gates, isolamento ou regra fiscal para obter sucesso.

## Contrato de saída
- Sem saudações, narração de rotina ou conclusões. Sucesso: PASS. Falha: YAML de até oito linhas totais com status, arquivo/linha, erro, comando, exit_code e log quando disponíveis.
- Contratos estruturados expressamente pedidos e contratos especializados de Red Team, Blue Team e design prevalecem sobre a saída genérica.
- Mantenha log completo fora do resumo. Ausência de infraestrutura é DESCONHECIDO/HALT, nunca PASS.
- No PR, registre arquivos alterados, bloqueios, testes executados e gaps, vinculados ao SHA. Estado e handoff só no PROJECT_STATE.md, atualizado quando a frente mudar.
