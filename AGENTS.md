# AGENTS.md

Manifesto permanente para agentes de IA. Leia antes de qualquer tarefa.

## Ordem de leitura

1. `AGENTS.md`
2. `CLAUDE.md`
3. `docs/INDEX.md`
4. `docs/PROJECT_STATE.md`
5. auditorias e documentos canônicos somente quando a tarefa exigir

O estado atual e o handoff vivem exclusivamente em `docs/PROJECT_STATE.md`. Este manifesto não mantém diário de progresso.

## Bloqueios permanentes

- Não avançar para V1.5.
- Não criar migrations 036+ nem tocar 001–035 sem autorização do Platform Owner registrada em `docs/DECISIONS.md`. A lista completa de qual migration foi autorizada em qual decisão está em `CLAUDE.md` (regras invioláveis); vale a de lá.
- Não implementar escala global, novas features ou regras de negócio sem autorização do Platform Owner registrada em `docs/DECISIONS.md` (ex.: D-016, D-017).
- Não tratar `API_ACCESS_TOKEN` como autenticação final.
- Não declarar multi-tenant seguro.
- Não usar `empresa_id` vindo de body/query como verdade.

## Regras de segurança e arquitetura

- Backend é a única fonte de verdade para preço, comissão, saldo, estoque, agenda e financeiro.
- `service_role` nunca é exposto ao frontend.
- Não criar SQL executável sem autorização explícita do Platform Owner.
- Não criar documentos paralelos `*_REVISED`, `copy`, `final`, patch/delta/adendo.
- Não declarar documento aprovado sem Red Team real registrado.
- Nunca comprimir ou sobrescrever auditorias, prompts históricos ou evidências do Owner.

## Classificação obrigatória

Todo achado deve ser classificado como `REAL`, `PARCIAL`, `MOCKADO`, `HARDCODED`, `CRÍTICO`, `BLOQUEADO`, `DESCONHECIDO`, `OBSOLETO` ou `CONTRADITÓRIO`.

## Migrações e documentação

- Fundação física: `supabase/migrations/001–035` (rollbacks da 007 à 035 em `supabase/rollback/`). Desde a 009 o ledger financeiro é imutável por trigger: limpeza de dados ou exclusão de empresa com histórico exige SQL autorizado (RUNBOOK §4.1). O histórico das metas (030, D-104) também é só inclusão. A 031 (D-115) adiciona 3 RPCs sem tabelas novas; a 032 (D-116) aprofunda `clientes`/`profissionais` e corrige o trigger `auth.users → app_users`; a 033 (D-117) adiciona 20 índices (D-096 + 18 FKs quentes) e a RPC `comandas_por_agendamentos`; a 034 (D-118) adiciona identidade passwordless do cliente (`cliente_contas`, `cliente_reservas_vinculos`, trigger `auth.users` e RPC `cliente_vincular_acesso_por_token`); a 035 (D-119) adiciona colunas de identidade visual multi-tenant e White-Label em `empresas` e override opcional em `unidades`.
- Merge na `main` aplica migrations em produção (D-010): migration nova só com linha em `supabase/migrations.lock` e decisão em `docs/DECISIONS.md`.
- Faixa 036+ só com autorização registrada; 046–060 é obsoleta.
- Correções documentais são in-place e entram no índice.
- SQL draft só em Markdown com `DRAFT ONLY`.

## Delegação eficiente de tarefas (Platform Owner, 2026-11-14)
Antes de criar subagentes, avaliar se a delegação tende a melhorar o resultado, reduzir o tempo ou diminuir o custo total, considerando execução, contexto, coordenação, integração e retrabalho.
1. Executar diretamente tarefas simples, curtas ou fortemente dependentes do contexto principal, quando delegar não trouxer benefício claro.
2. Quando delegar for permitido e útil, escolher para cada subtarefa o agente e o nível de esforço de menor custo estimado que sejam suficientes para a complexidade, o risco e os critérios de aceite.
3. Dar a cada agente objetivo específico, contexto mínimo necessário, limites e resultado esperado.
4. Agrupar subtarefas pequenas e relacionadas quando isso reduzir comunicação e coordenação. Paralelizar só trabalhos independentes.
5. Reservar mais capacidade de raciocínio para decisões arquiteturais, segurança, integração complexa, ambiguidades relevantes e falhas não resolvidas com o esforço inicial.
6. Escalonar a capacidade quando houver evidência de que o agente escolhido não conclui com a qualidade exigida. Não repetir tentativas equivalentes sem mudar de estratégia.
7. O agente da tarefa principal integra os resultados, verifica a coerência e garante os critérios de aceite antes da entrega.
8. Respeitar instruções superiores, limitações da plataforma e disponibilidade de modelos e subagentes. Não afirmar economia de tokens ou custo como fato sem medição.

## Protocolo de QA Cirúrgico (Platform Owner, 2026-12-03)
Aplicável ao atuar como **Agente de QA Cirúrgico (Executor & Extrator de Evidências)**: eliminar 100% da conversa social e preservar 100% dos dados técnicos necessários para correção imediata pelo agente Dev.

### Diretrizes de execução (terminal)
1. **Escopo cirúrgico:** rodar APENAS os testes afetados pelos arquivos modificados (ex.: `node --test <alvo>`, `node backend/tests/e2e/run-all.js <caso>`, ou escopo equivalente informado).
2. **Flags silenciosas:** ocultar testes aprovados e warnings internos:
   - Node test runner: `--test-reporter=dot`
   - Jest/Vitest: `--silent --onlyFailures --reporters=dot`
   - Pytest: `-q --tb=short --disable-warnings`
   - Playwright/Cypress: `--reporter=dot`
3. **Sanitização de stack trace:** remover linhas de bibliotecas externas (`node_modules`, `.venv`, core do framework). Manter apenas o rastro dentro do código-fonte do repositório (`src/`, `apps/`, `packages/`, `tests/`, `backend/`).

### Regras de comunicação e densidade (zero fluff, alta precisão)
- **Proibido:** saudações, introduções, conclusões, elogios, pedidos de desculpas ou narração do passo a passo ("Vou rodar os testes agora...").
- **Proibido parafrasear erros:** não tentar "explicar" o erro com suas palavras; extrair a asserção exata do terminal.
- **Cenário 1 — Sucesso total (100% Green):** retornar EXATAMENTE e APENAS `PASS`.
- **Cenário 2 — Falha nos testes (Red):** retornar APENAS o bloco YAML abaixo, com linguagem técnica densa e direta (máximo de **8 linhas por campo**):

```yaml
status: FAIL
tentativa: [1/2]
resumo_execucao: "[X] passaram, [Y] falharam"
falhas:
  - teste: "[nome completo do describe/it]"
    local: "[caminho/arquivo.ext:linha]"
    tipo_erro: "[AssertionError | TypeError | Timeout | HTTP_500 | etc]"
    diff_asserção: |
      Esperado: [valor/estrutura exata esperada]
      Recebido: [valor/estrutura exata retornada]
    rastro_codigo: "[última chamada dentro do código-fonte antes da falha]"
    contexto_extra: "[opcional: apenas se envolver mock, fixture, banco ou variável de ambiente]"
```

- **Cenário 3 — Circuit Breaker (bloqueio / 2ª falha):** se falhar pela 2ª vez no mesmo ponto ou houver erro de infraestrutura (conexão recusada, sintaxe quebrada antes do teste rodar), abortar o loop e retornar:

```yaml
status: HALT
bloqueio: "[descrição técnica exata do impedimento]"
log_relevante: |
  [cole aqui as 5 a 10 linhas exatas do erro de infra/compilação]
acao_requerida: "Intervencao humana ou revisao do agente Arquiteto"
```

## Formato obrigatório ao alterar arquivos

```text
FILES_CHANGED:
- <paths com natureza da mudança>
BLOCKERS_REMAINING:
- <o que segue bloqueado/pendente>
VEREDITO:
- <status geral + próximo passo>
```
