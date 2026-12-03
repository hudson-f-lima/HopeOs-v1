# HOPE OS / KortexOS — contexto permanente

Leia [`docs/PROJECT_STATE.md`](docs/PROJECT_STATE.md) para o estado atual. Este arquivo não mantém diário de progresso.

## Regras invioláveis
- Backend é a fonte de verdade para financeiro, comissão, estoque, agenda e ledger.
- Não tratar `API_ACCESS_TOKEN` como autenticação final ou declarar multi-tenant seguro.
- Não usar `empresa_id` vindo de body/query como verdade.
- Não criar migrations 036+, não tocar 001–035 e não executar SQL sem autorização do Platform Owner (007 em D-007, 008 em D-009, 009 em D-013, 010 em D-017, 011 em D-019, 012 em D-032, 013 em D-033, 014 em D-034, 015 em D-035, 016 em D-037, 017 em D-038, 018 em D-039, 019 em D-040, 020 em D-041, 021 em D-042 = Onda A da assinatura, fase 1; 022 em D-043 = fase 2; 023 em D-047 = prova de autonomia do profissional; 024 em D-049 = regras da agenda; 025 em D-054 = política de sugestão de horários e faixa da lista de espera; 026 em D-058 = escala e reserva sem corrida; 027 em D-063 = agendamento público e remarcação atômicos; 028 em D-084 = "Cliente chegou" como opção do salão; 029 em D-098 = regra de comissão e taxa gravadas na cobrança paga da assinatura; 030 em D-104 = histórico das metas e dia de corte; 031 em D-115 = múltiplos serviços no App Cliente e gestão atômica de grupo; 032 em D-116 = cadastros profundos de clientes/colaboradores, LGPD opt-out, foto segura e fix trigger `auth.users`; 033 em D-117 = D-096 índices/RPC `comandas_por_agendamentos` + 18 índices seletivos de FKs quentes; 034 em D-118 = identidade passwordless do cliente `cliente_contas` + `cliente_reservas_vinculos` + RPC `cliente_vincular_acesso_por_token`; 035 em D-119 = identidade visual multi-tenant e White-Label em `empresas` + override opcional em `unidades`).
- Não avançar para V1.5, escala global ou novas features com P0 aberto.
- Não expor `service_role` ao frontend.
- Classificar achados como REAL, PARCIAL, MOCKADO, HARDCODED, CRÍTICO, BLOQUEADO ou DESCONHECIDO.
- Não declarar produção aprovada sem evidência e Red Team quando aplicável.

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

## Fundação
- Node 22.22.0, Express, Supabase/Postgres e PWAs em HTML/CSS/JavaScript ESM. A raiz instala workspaces de `apps/` e `packages/shared/`. O backend usa instalação e lock próprios.
- Fontes dos apps em `apps/business/` e `apps/client/`. Configuração, ícone e módulos públicos compartilhados em `packages/shared/`. A raiz da PWA é projeção gerada para o Pages legado. Faça alterações nas fontes canônicas, execute `npm run compat:sync` e revise o diff da projeção. [Arquitetura](ARCHITECTURE.md)
- Migrations físicas **001–035**, com rollbacks de 007 a 035. A 009 tornou o ledger financeiro imutável por trigger (D-013). Limpeza de dados ou exclusão de empresa com histórico exige SQL autorizado no [RUNBOOK §4.1](docs/RUNBOOK_MIGRATION_007.md#41-migration-009--estorno-de-comanda-d-013). Desde a 030, `metas_historico` também é só inclusão (D-104). A 031 (D-115) adiciona 3 funções RPC sem tabelas novas; a 032 (D-116) aprofunda `clientes`/`profissionais` e corrige o trigger `auth.users → app_users`; a 033 (D-117) adiciona 20 índices (D-096 + 18 FKs quentes) e a RPC `comandas_por_agendamentos`; a 034 (D-118) adiciona identidade passwordless do cliente (`cliente_contas`, `cliente_reservas_vinculos`, trigger `auth.users` e RPC `cliente_vincular_acesso_por_token`); a 035 (D-119) adiciona colunas de identidade visual multi-tenant e White-Label em `empresas` e override opcional em `unidades`.
- **Merge na `main` aplica `supabase/migrations` em produção** pela integração GitHub do Supabase (D-010). Toda migration precisa de linha em `supabase/migrations.lock`. O gate local roda `check_migrations.sh`.
- Execute `npm run setup` e `npm test` na raiz. O [guia de testes](TESTING.md) detalha build, E2E, integração tenant e SQL. Para evidências e pendências, consulte o [Estado do Projeto](docs/PROJECT_STATE.md). [Índice documental](docs/INDEX.md)
