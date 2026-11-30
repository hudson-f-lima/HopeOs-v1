# PROJECT STATE — KortexOS / HOPE OS

**Atualizado:** 2026-11-24 · base do PR #63 em `ec19f15` (PR #62). **Fonte canônica do estado operacional.**
Este arquivo guarda o estado, as pendências e o handoff do ciclo atual. A cronologia das decisões (D-001 a D-072) está em [`DECISIONS.md`](DECISIONS.md); o histórico de entregas, em [`../CHANGELOG.md`](../CHANGELOG.md).

## 1. Identificação e produção (conferido em 2026-11-23, só leitura)

| Item | Estado | Evidência |
|---|---|---|
| Banco | Supabase **`hopeos-v1`** (`gsttjozcmdvgstcpadiq`, sa-east-1, Postgres 17), `ACTIVE_HEALTHY` | `list_projects` |
| Migrations em produção | **001–028 todas aplicadas** (a 028 `agenda_usa_chegada` entrou no merge do PR #81, em 26/11; coluna conferida: boolean, not null, padrão true) | `list_migrations` |
| API | Render, serviço `HopeOs-v1`, deploy **live no commit `3358bf8`** desde 2026-11-22 11:26 UTC | `list_deploys` |
| Saúde | `GET /api/health` 200 · `GET /api/health/banco` 200 `banco: ok` · PWA 200 | requisições de 2026-11-23 |
| PWA | GitHub Pages: `https://hudson-f-lima.github.io/HopeOs-v1/` | — |
| Monitoramento | UptimeRobot: API (KeepAlive), app (PWA) e banco (D-059). Chave da API do UptimeRobot trocada pelo dono em 2026-11-22 | D-059 |
| Dados reais | 1 empresa, 8 clientes ativos, 0 telefones duplicados (consulta agregada de 2026-11-22). Contagem de dados de teste: **não executada** | — |

- **Fundação física:** `supabase/migrations/001–029` aplicadas (029 conferida em 29/11); **030 (D-104) na branch, aplicada só no merge** (rollbacks 007–030). **031+ não autorizada.** Merge na `main` aplica migrations em produção (D-010); toda migration exige linha em `supabase/migrations.lock` e decisão em `DECISIONS.md`. A lista de qual decisão autorizou cada migration está em [`../CLAUDE.md`](../CLAUDE.md).
- **Não misturar:** o projeto `kortex-os-v2-staging` (`hyzoocmmtmjlgdyifwhu`) é de OUTRO projeto. Nunca aplicar migrations, SQL ou configuração do HOPE OS nele (Platform Owner, 2026-10-16).
- **V1.5 e escala global:** BLOQUEADAS. Não avançar com P0 aberto.
- **Agendamento pelo link público:** vem **desligado** (`PUBLIC_BOOKING_LINKS` ausente no `render.yaml`). Ligar exige aviso de privacidade do cliente aprovado, dados do salão no aviso e Red Team com o link ligado (D-014, D-037).

## 2. Estado confirmado

- **D-072 · Inteligência do Painel e Desempenho:** branch isolada sobre `f5d38dc` (PR #63). Gráficos de ocupação e composição financeira, seleção do mês anterior, proteção dos dados econômicos em retenção e simulador com cenários independentes. [Registro de métricas](METRICAS_DASHBOARD.md). Sem migration. Produção e piloto humano pendentes.
- **D-071 · Painel com uma definição por métrica (PR rascunho):** o Painel e o Desempenho distinguem produção realizada, preenchimento da grade e compromissos futuros. Serviços fora do expediente e encaixes contam na produção. Recepção lê os status da agenda para montar o resumo operacional. O ticket da coorte distingue ausência de comandas e valor zero. A publicação e a validação do app instalado em produção seguem pendentes. Sem migration.
  - **Verificação sintética:** PostgreSQL 16.15 e PostgREST 12.2.12 com as 27 migrations. Dez cenários de ocupação, dois fechamentos pela RPC e reenvio idempotente. Permissões de API testadas com autenticação simulada.
  - **Medição HTTP local:** 5.600 agendamentos e 4.200 comandas em memória. Para o gestor, os corpos das chamadas automáticas do Painel passaram de 7.255.204 para 49.563 bytes e a mediana de 1.025 para 777 ms. Para a recepção, de 24.713 para 25.889 bytes e de 632 para 572 ms. Doze rodadas por papel, após três aquecimentos. Na consulta isolada de Desempenho mensal, a mediana passou de 23,27 para 49,82 ms (30 rodadas após cinco aquecimentos); os novos diagnósticos elevaram o custo. Tempo até pintar a tela e custo físico do banco em produção seguem desconhecidos.
- **D-070 · Desempenho do salão:** implementação no Painel e em `GET /api/cockpit/desempenho`. Base de integração `184b3fa` (PR #61). Validação de implantação em produção pendente.

| Área | Estado | Evidência |
|---|---|---|
| Autenticação por usuário (JWT Supabase Auth) | **REAL em produção** (login, `/me`, catálogo validados em 2026-11-10; sem revalidação completa depois) | `routes/auth.js`, identity-gate, `smoke.js` |
| Token legado `API_ACCESS_TOKEN` | **Informado desligado** em produção (`LEGACY_TOKEN_AUTH_ENABLED=false`, Platform Owner, 2026-11-22). NÃO verificado por requisição | `render.yaml`, identity-gate C01/C03 |
| Login social, por link e por código (D-056) | REAL no código, **atrás de flags `AUTH_*_ENABLED`**, desligadas até haver prova externa. Provedores e SMTP reais **NÃO validados**; nenhuma aprovação de produção ou multi-tenant decorre dele | `planning/AUTH_PWA_IMPLEMENTACAO.md` |
| Trigger `auth.users → app_users` (007) | **PARCIAL**: espelha o usuário (caminho feliz coberto pelo gate), mas **falha ao recriar uma conta com e-mail já usado** por um usuário removido do Auth (REAL no Postgres local; Supabase real DESCONHECIDO). Correção exige migration 030+, não autorizada | `audit/TRIGGER_AUTH_USERS_2026-11-23.md` |
| Principal de integração (credencial, scopes, rotação, auditoria) | REAL no código; uso em produção DESCONHECIDO | `auth/credentials.js`, identity-gate I01–I10 |
| RBAC (4 papéis) + permissões individuais (012) | REAL — `authorize()` em toda rota de negócio | `auth/rbac.js`, `docs/PERMISSOES.md`, gates S04/C05 |
| Tenant por identidade (membership; `X-Empresa-Id` só seletor) | REAL no código | identity-gate U06–U08 |
| **Multi-tenant seguro** | **BLOQUEADO**: falta Red Team em produção com mais de uma empresa | `AGENTS.md` |
| Unidades | PARCIAL: acesso por unidade resolvido e fail-closed; dados de negócio ainda sem `unit_id` | ADR-005 |
| Agenda sem corrida | REAL: horário duplicado fechado no banco (007); escala × reserva (026); link público e remarcação atômicos (027) | `concurrency_*.sh`, `gate_026/027.sql` |
| Disponibilidade, escalas, regras e política de horários | REAL (013–015, 023–025) | gates SQL, E2E `escalas`, `agenda-politica-espera` |
| Atendimento com vários serviços, recorrência, link pessoal do cliente | REAL (017–019) | gates, E2E |
| Lista de espera compatível e baixa atômica (opção C) | REAL (025, D-060) | `agenda-confiavel-gate` 19/19 |
| Comanda, caixa, estorno com ledger imutável, comissão paga, caixa salvo | REAL no código e nas migrations (009–010). Em produção, só **leituras** validadas (2026-11-10); escrita real não registrada | gates, `smoke.js` |
| Metas e ranking | REAL (011) | gate_011 |
| Assinaturas: planos, assinantes, cobrança **manual**, uso na comanda, comissão e margem por plano | REAL (021–022, D-044/045). **Cobrança recorrente automática: AUSENTE** (exige fornecedor de pagamento) | D-042..045 |
| **Cockpit do gestor** (`/api/cockpit`) | REAL (D-064): faturamento × meta, margem, ocupação, recorrência, alertas com porquê e ação | `cockpit-gate` 12/12, E2E `cockpit` |
| Painel sem número inventado | REAL (D-065): sem score, sem ações de enchimento, sem faixas de mercado não verificadas | `correcoes-gate` J14/J14b |
| Lembretes por push | REAL no código (020); **desligado**: faltam as chaves VAPID no Render | D-041 |
| WhatsApp e SMS automáticos | **AUSENTE**: canais pré-configurados e desligados; faltam fornecedor e o campo "não quero receber mensagens" (migration) | `notifications/canais.js` |
| Cobrança de sinal, Pix, cashback, NFS-e | **AUSENTE**: exigem gateway, contador e parecer jurídico | `planning/INTEGRACOES_FUTURAS.md` |
| `DEFAULT_EMPRESA_ID` | HARDCODED: usado só pelo principal legado | `middleware/auth.js` |
| `doctor.js` (ferramenta de ops) | PARCIAL: verifica só as tabelas das migrations 001–009; não conhece 010–027. Use `list_migrations` | `backend/scripts/ops/doctor.js` |
| `test:gate` integrado (Supabase real) | DESCONHECIDO: não roda no CI; último resultado registrado é de 2026-07-12, anterior à 007 | — |
| Backup automático em produção | **AUSENTE**: ferramentas e teste de restauração existem (D-021); a rotina diária foi adiada pelo dono | `RUNBOOK_BACKUP.md` |

## 3. Entregas recentes (detalhe em `DECISIONS.md`)
- **D-104 (30/11, branch `ccr-9854814d-ialzxj-metas-historico`, migration 030):** histórico das metas. Tabela `metas_historico` só de inclusão (gatilho barra update/delete/truncate), preenchida por um gatilho em `metas` (toda mudança, inclusive SQL direto) e pela RPC `meta_definir` (meta, motivo e autor numa transação). Meta original = primeiro registro; tela mostra "Meta revisada · original R$ X" e "Histórico das alterações" com autor, motivo e redução depois do corte. Dia de corte configurável (`empresas.metas_dia_corte`, 1–28, padrão 10): depois dele, mudar a meta do mês atual exige motivo (422 `MOTIVO_OBRIGATORIO`). Backfill: base `migracao_030` com o valor de hoje; alterações anteriores não recuperáveis.
- **D-103 (30/11, branch `ccr-9854814d-ialzxj-metas-mes-fechado`, sem migration):** meta de mês fechado não muda. `PUT /api/metas` recusa mês anterior ao atual (fuso do salão) com 422 `MES_FECHADO`; `GET /api/metas` devolve `mesFechado` e a tela fica só leitura. H02 da P0 trocado. Histórico de alterações no mês atual: D-104 (migration 030).
- **D-102 (30/11, branch `ccr-9854814d-ialzxj-p1-dinheiro`, sem migration):** P1 Dinheiro. `GET /api/cockpit/dinheiro?mes=` (`painel:financeiro`) e bloco "Realizado × meta acumulada" na folha Dinheiro: série diária do faturamento (base única D-071/D-101), meta acumulada pelos minutos da escala (E04), categorias que somam (serviços, produtos, estornos) e ao lado (assinatura recebida, MRR só no mês corrente, pacotes e taxa do cliente indisponíveis). Gate `dinheiro-mes` D01–D13 e E2E `painel-dinheiro`. **E04 "meta acumulada / série diária" e "meta ponderada por escala" da P0: resolvidos pela D-102**, com o limite I-10 declarado (a linha usa a escala de hoje). Ver `DECISIONS.md` D-102.
- **D-101 (29/11, branch local `ccr-9854814d-ialzxj-meta-parte-salao`, sem migration):** meta do salão única (`metaDoSalao`: metas `faturamento` + `produtos` de todos, inclusive inativos, contra serviços + produtos do mês) em `/gamificacao/meta-salao`, `/cockpit` e `/cockpit/ritmo`; parte do salão única pelos itens estornados (`parteSalaoEstornadaDosItens`) no Desempenho, na margem do Cockpit, no resumo do Painel e na cota-parte. Fixture P0: 56,3% nas três rotas; Painel = contador = 4.256. A taxa da gorjeta devolvida segue na ponte como linha explicada (R-08). **E04 "meta única" e E02 "parte do salão" da P0: resolvidos pela D-101.** R-07: percentual de meses passados muda (nota na tela).
- **D-098 (29/11, branch local `ccr-9854814d-ialzxj-cobranca-regra`, migration 029):** a cobrança paga da assinatura grava a regra de comissão do plano e a taxa da forma do momento do pagamento (gatilho no banco; imutável depois de paga; backfill das pagas com o cadastro atual, `regra_origem = migracao_029`). Os motores usam a regra da cobrança; sem ela, o cadastro atual com `regraProvisoria: true`. **E06 da P0 (F21, F21b): resolvido pela D-098 (após merge).** Limitação: o backfill não recupera regra editada antes da 029; `dias_recebimento` ainda vem da forma atual.
- **D-100 (30/11, branch local `ccr-9854814d-ialzxj-p0-1-seguranca`, sem migration):** P0.1. O log de erro 5xx grava só req id, método, rota, status, `code`, `name` e frames da pilha (sem mensagem, `detail` nem `hint` do Postgres); `23505`/`23514` sem tratamento viram 409 `REGISTRO_DUPLICADO` / 422 `DADO_INVALIDO` genéricos (M13/U17 resolvidos). `/insights/occupancy` e `/insights/margin` limitam a 92 dias com 422 `RANGE_TOO_LONG`, como Comandas e caixa (eram 366, 400). RT-13 reconhece `titulo/porque/botao/quem/rotulo/detalhe/erro` (sem achado real; exceções justificadas no teste). `METRICAS_DASHBOARD.md` explica `ocupacaoPct` por objeto (C07). Falta ligar ao PR e conferir o CI. Ver `DECISIONS.md` D-100.
- **D-099 (29/11, branch local `ccr-9854814d-ialzxj-caixa-cego`, sem migration):** contagem cega do caixa para a recepção. Sem `painel:financeiro`, `GET /caixa/fechamento` não traz esperado, diferença, totais por forma nem líquido antes do fechamento; depois, o resultado gravado. `/caixa/periodo` só para a gestão. Diferença ≠ 0 exige justificativa (`observacao`) e vira alerta do Cockpit (Precisa de você) com quem fechou, valor e justificativa. **E10 da P0: resolvido pela D-099.** PARCIAL: o limite de recusas sem justificativa (3 por pessoa e dia) fica em memória. Fora: tolerância por salão (exige migration).
- **KortexOS 6.0 · P0 (29/11, PR #102, mesclado):** auditoria sem mudança de produto. Baseline: offline 641/641, SQL OK, E2E 68/68. 119 testes de caracterização (`npm run test:p0`), 12 `[INCONSISTENTE]`. Bloqueiam a P1/P2 até decisão do dono: meta do salão (três definições), parte do salão (duas bases), assinatura recalculada com o cadastro atual. Ver [`planning/kortex6-p0/P0_INVENTARIO.md`](planning/kortex6-p0/P0_INVENTARIO.md).
- **D-097 (29/11, branch local sobre a D-096):** a ocupação lê as comandas fora do período uma vez só.
  - Uma leitura de `id` e do vínculo do snapshot, com teto de 20.000 linhas, e vínculo resolvido em memória com `Map`. Acima do teto, volta à leitura em lotes de antes. A regra da D-071 não muda.
  - Gate `ocupacao-leitura`: mesmo sha256 do código anterior na ocupação e no Desempenho do salão, mesma ordem das fontes, cobertura da fixture e controles negativos.
  - Postgres local, ocupação do mês: banco de 3.085 para 75 ms e de 52 para 25 consultas. Em memória, a rota foi de 227 para 31 ms.
  - Acima do teto fica 10% pior. A correção para esses salões segue sendo o índice da proposta DRAFT da D-096 (030+ não autorizada; a 029 virou a D-098).
  - Sem migration. Produção não medida.
- **D-096 (29/11, branch local sobre a main com D-092 e D-093):** desempenho da abertura do Painel.
  - Causa raiz medida por perfil de CPU: o rebooking era quadrático (comandas × agendamentos) e recriava um `Intl.DateTimeFormat` por chamada; o ranking RFM era quadrático; e a retenção era calculada duas vezes por abertura.
  - Os motores foram corrigidos sem mudar resultado: gate `painel-desempenho` com a impressão do JSON do código anterior numa fixture de 6.000 comandas.
  - Rota nova `GET /painel/resumo`, que junta retenção e oportunidades e calcula a retenção uma vez.
  - Medição local (mesmo script, mesmo volume), mediana até o Painel ficar pronto: gestor de 1.954 para 560 ms; recepção de 2.119 para 531 ms.
  - **Pendente (CRÍTICO de desempenho, DESCONHECIDO em produção):** no Postgres local, a ocupação gasta cerca de 3,4 s de banco em 30 lotes de `ilike` sobre o snapshot. A correção precisa de índice ou RPC (proposta DRAFT na D-096, migration 030+ não autorizada; a 029 virou a D-098). **Atualização:** a D-097 tirou os lotes até 20.000 comandas fora do período.
  - Sem migration.
- **D-093 (29/11, branch local sobre a D-092):** Painel sob demanda. A abertura busca só as rotas das faces; o detalhe das folhas Dinheiro e Clientes é buscado ao abrir e fica guardado até o período mudar ou o Painel recarregar, com carregando e erro na folha (`painelSobDemanda.js`). Medição local (`backend/scripts/medir-painel.js`, 5.600 agendamentos e 4.200 comandas em memória, 12 rodadas após 3 aquecimentos), mediana do tempo até o Painel ficar pronto:
  - gestor: de 13 para 7 requisições e de 22.173 para 14.048 bytes; de 2.019 para 1.873 ms;
  - recepção: de 5 para 4 requisições; de 1.732 para 1.856 ms, dentro da variação.
  Produção não medida. E2E `painel-sob-demanda`. Sem migration.
- **D-092 (29/11, branch local):** período único no topo do Painel (`painelPeriodo.js`, seletor da D-088, padrão "Este mês"). Ocupação, Margem e piloto recebem o mesmo início e fim. Cockpit, composição e cota-parte usam o mês do fim, com aviso; o que é de hoje continua de hoje. `GET /cockpit?mes=` novo (mesmo motor; gate K12 com controle negativo). E2E `painel-periodo`. Sem migration.
- **D-094 parte 2 (29/11, PR rascunho):** tela do Ritmo de hoje: bloco "Ritmo de hoje" (barra feito/na agenda, meta, feito, agenda, falta, por cliente como estimativa, por profissional) nas folhas Dinheiro e Caixa e linha "Falta R$ W" na face do cartão Caixa; sem meta mostra o motivo e leva a Metas; só com `painel:financeiro` (a recepção não chama a rota). Módulo `js/ui/painelRitmo.js`, E2E `painel-ritmo` com controles negativos. Sem migration.
- **D-090 parte 2 (29/11, PR rascunho):** tela do Precisa de você: lista única (ações do Painel + alertas do Cockpit, ordem por nível e impacto, um item por tema) e seção Oportunidades de hoje (recompra e sem horário, WhatsApp só com número, preço e soma só no JSON do gestor). Módulo `painelPrecisa.js`, E2E `painel-precisa`. Sem migration, sem mudança de cálculo.
- **D-091, parte 2 (29/11, PR rascunho):** tela da composição: barra segmentada assinatura / avulso / produtos no cartão Dinheiro e na folha ("De onde veio o dinheiro", com a explicação de que a assinatura não soma com o Cockpit), ranking da equipe na folha Equipe (lista ordenada, barra na escala do maior, ticket médio e selo de texto abaixo/perto/no alvo) e "N no alvo de M" no cartão Equipe. Só tela, módulo novo `painelComposicao.js`; a recepção não consulta a rota. E2E `painel-composicao` (62 checagens, controle negativo). Sem migration.
- **D-089 (29/11, PR rascunho):** Painel em grade bento por intenção (8 cartões com containers tonais, celular primeiro); cada cartão abre uma folha com os blocos de antes, ids preservados; sai o botão "Atualizar dashboard"; recepção sem Dinheiro, Equipe e Simulador. Só tela: nenhum cálculo novo. E2E novo `painel-bento`. Sem migration.
- **D-095 (29/11, PR rascunho):** Ganhos por linha: `GET /relatorios/meus-ganhos` passa a trazer linhas (serviços, produtos, assinatura liberada, gorjetas, estornos, vales, pagamentos), assinatura prevista à parte, mês anterior com variação, evolução de 3 meses, saldo e etapas Em aberto → Pago; tela com total em destaque e mini barras. Reaproveita `computeGanhos` e `computeSaldoComissao`. Nota e Pix fora. Sem migration.
- **D-094 parte 1 (29/11, PR rascunho):** Ritmo do dia (pace): motor `insights/ritmoDia.js` e `GET /cockpit/ritmo?data=` (`painel:financeiro`): meta do dia = (meta do mês − realizado até ontem) ÷ dias de trabalho restantes, feito hoje, já na agenda, falta e falta por cliente (estimativa), por salão e por profissional com meta; sem meta, "Cadastre a meta do mês". Gate `ritmo-dia` (14 testes, controle negativo). A tela vem depois da D-089. Sem migration.
- **D-091, parte 1 (29/11, PR rascunho):** `GET /api/cockpit/composicao` (`painel:financeiro`): receita do mês em assinatura (cobrança paga, líquida de taxa) / avulso / produtos, no salão e por profissional, e ticket médio contra o alvo (média dos 5 de maior total no mês anterior; faixas 85% e 100%). Só dados: a tela vem depois da D-089. Sem migration.
- **D-090, parte 1 (29/11, PR rascunho):** `GET /api/insights/oportunidades`: recompra vencida de quem vem hoje (intervalo do cliente, senão do salão; estorno não conta) e atrasados sem horário (`quemChamar`), preço só com `painel:financeiro` e WhatsApp só com `clientes:contato`. Só servidor; a unificação do "Precisa de você" na tela vem depois da D-089. Sem migration.
- **D-088 (27/11, PR #85 e PR rascunho):** seletor de período reutilizável (passado e futuro, limite de 92 dias); Estornos (PR #85), Caixa por período (PR #86; `GET /caixa/periodo`, só leitura; fechar continua de um dia), escala em lote, data especial e Lembretes (PR #87), Ganhos e Assinantes com escolha de mês (PR rascunho). Os 7 campos aprovados ficam no mesmo componente. Sem migration.
- **D-087 (27/11, PR #84):** a agenda pergunta antes de recusar: encaixe ao soltar card em horário ocupado, horário que outro aparelho ocupou (remarcar e criar) e duração além da escala (alça e modal). Botão "Encaixar" só para quem tem a permissão. Sem migration.
- **D-086 (27/11, PR #83):** segurar e arrastar no espaço vazio escolhe início e duração (agendar com `duracaoMin` ou bloquear o trecho), com a mesma dinâmica do arraste do card. Sem migration.
- **D-085 (27/11, PR #82):** atendimentos ao mesmo tempo ficam lado a lado na agenda, dividindo a largura da coluna; com 3 ou mais, cada card mostra horário e iniciais. Sem chave, sempre ligado. Sem migration.
- **D-084 (26/11, PR #81, migration 028 aplicada em produção em 26/11):** "Cliente chegou" vira opção do salão em Regras da agenda. Desligado: card e tela Agora oferecem "Iniciar atendimento" direto e o aviso de atraso some. Corrige também as regras do salão que nunca chegavam à tela da recepção e do profissional.
- **D-083 (26/11, PR #80):** Gestão em 8 grupos por intenção (busca acha pelos nomes antigos) e grupo novo "Como a agenda aparece", com zoom da grade e passo do arraste por aparelho. "Cliente chegou" como opção do salão veio na D-084. Sem migration.
- **D-082 (26/11, PR #79):** Comandas › Histórico por período: atalhos (Hoje, Ontem, Esta semana, Este mês, Mês anterior) e calendário de dois toques, resumo do servidor (recebido e estornado) e lista por dia; `GET /comandas?inicio=&fim=` (até 92 dias). Sem migration.
- **D-081 (26/11, PR #78):** alças de cima (início com fim parado) e de baixo (fim) no card, etiqueta "início–fim (duração)" nos três gestos, Esc cancela, passo de 10 min por aparelho; remarcação aceita `novaDuracaoMin`. Sem migration.
- **D-080 (26/11, PR #77):** legenda dos ícones no modal do card (fechada por padrão), estrela amarela, "$" verde do pago e agenda com 2 profissionais por vez no celular (o resto ao deslizar de lado). Sem migration.
- **D-079 (25/11, PR #75):** a lista de horários livres do app (recepção e profissional) passa a usar a grade por duração do link (D-069), sem a grade do salão + bordas. Corrige também "1 faltas seguidas". Sem migration.
- **D-078 (25/11, PR #74):** arrastar e soltar da agenda (cards etapa 3): card inteiro como alça, prévia com início–fim e profissional, ocupado não muda nada e diz por quem, desfazer por 8 s no servidor, teclado e rolagem na borda. Passo do salão fica pendente. Sem migration.
- **D-077 (25/11, PR #73):** card novo da agenda (cards etapa 2): 7 ícones calculados no servidor (`GET /agenda?marcadores=1`), situação no canto, concluído e pago acinzentado + chanfro, cor suave. Sem migration.
- **D-076 (25/11, PR #69):** recorrência com encaixe fora da escala para quem tem agenda:encaixar (conflito continua de fora). Substitui em parte a D-039. Sem migration.
- **D-074 (25/11, PR #66):** agenda com grade do tamanho do dia (encaixe às 07:00 ou depois das 20:00 aparece) e selo "N fora da escala". Etapa 1 do projeto dos cards. Sem migration.
- **D-069 (23/11, PR #61):** no link público (reserva e remarcação), a grade parte do início de cada janela livre e anda pela duração efetiva do serviço; a recepção mantém a grade do salão. Interpretação da D-054 registrada. Sem migration.
- **D-068 (23/11, PR #60):** no link público, o cliente revisa fim, duração, preço e prazo de cancelamento antes de confirmar; se algo mudar até o envio, `OFERTA_ALTERADA` sem gravar; envio travado contra toque duplo. Sem migration.
- **D-067 (23/11):** os 41 documentos históricos de julho foram movidos para `docs/historico/` sem alterar um byte; PR #15 (rascunho de julho da 007) fechado; achado do trigger `auth.users` registrado (P2, abaixo).
- **D-066 (23/11):** revisão semântica de toda a documentação (este arquivo reescrito, `CODEX.md`, `INDEX.md`, `ROTAS.md` gerado, 12 arquivos obsoletos removidos).
- **D-065 (23/11):** Painel sem número inventado; `kpis.ocupacaoPct` virou `realizadosPct`.
- **D-064 (22/11):** Cockpit do gestor.
- **D-063 (22/11):** migration 027, agendamento público e remarcação atômicos; HS412 de `agendamento_criar` passou a responder 409 em vez de 500.
- **D-062 (22/11):** senha até 72 bytes, teto diário do link só do dia, aviso de nome parecido no cadastro.
- **D-056 (17/11):** correção de identidade e sessão da PWA (login social/link/código por flag, SDK oficial, prova recente para trocar senha). Detalhe e provas em `planning/AUTH_PWA_IMPLEMENTACAO.md`.
- **D-061 (22/11):** E2E com navegação comum (`backend/tests/e2e/navegacao.js`).
- **D-060 (21/11):** lista de espera, opção C. **D-059:** saúde do banco. **D-058:** migration 026. **D-054..D-057:** política de horários, agenda confiável, comandas.
- Anteriores (D-016 a D-053): comissão, assinaturas, escalas, regras da agenda, link do cliente, permissões, estorno, metas. Ver `DECISIONS.md`.

## 4. Evidências de produção datadas
- **2026-11-08:** migrations 001–008 aplicadas pela integração GitHub no merge do PR #16; verificação do runbook 12/12 `true`; advisor de segurança só com INFO "RLS sem policy" (deny-all intencional).
- **2026-11-10:** produção publicada e validada por `smoke.js`, leituras reais da API e Playwright (login, assistente, dashboard, comandas/estorno, lembretes, logout; zero erro de console).
- **2026-11-15:** migrations 012 e 013 aplicadas no merge do PR #29 (a do PR #28 falhou antes de executar SQL, por timeout da API do Supabase). Conferido: histórico 001–013, unidade ter–sex 09–12/13–19 e sáb 08–12/13–18, 3 profissionais com escala publicada, tabelas e funções sem acesso de `anon`/`authenticated`. O WARN de `search_path` em duas funções da 013 foi corrigido pela 014 (D-034).
- **2026-11-16:** Red Team em produção da C1 (link online por salão), com o link desligado: nenhum achado crítico ou alto. RTP-01 corrigido (limite por IPv4 `/24`). Ver `audit/RED_TEAM_2026-11-16_PRODUCAO_C1.md`.
- **2026-11-23:** 001–027 aplicadas; API, banco e PWA respondem 200.

## 5. Riscos aceitos (Platform Owner)
- **PWA no GitHub Pages:** CSP no `<meta>` desde D-052, mas sem cabeçalhos HTTP de segurança; o Pages publica o repositório inteiro. Aceito no piloto. Migrar para o site estático do Render (CSP do `render.yaml`) **antes de clientes pagantes**: muda URL do app, CORS e Redirect URL do Supabase.
- **Infra gratuita:** Supabase Free pausa após ~7 dias sem atividade e não tem backup baixável; Render Free dorme quando ocioso. Resolver antes do primeiro cliente pagante.
- **Risco trabalhista** de metas, ranking e indicadores por colaborador aceito pelo dono sem parecer jurídico (D-019, D-029). Prêmio em dinheiro, ligas e distribuição de clientes por desempenho seguem fora.
- **Node:** `engines.node = 22.x` (igual ao CI). Confirmar no log do próximo deploy que o Render usa Node 22.

## 6. Bloqueadores e pendências
- **P0:** nenhum conhecido no código.
- **P1 (dono, no GitHub):** tornar os três checks de CI obrigatórios na proteção da `main` (**aprovado em 2026-11-22; configuração não confirmada**). Sem isso, a trava de migrations só avisa. Checks: `Gates offline (sem Supabase)`, `E2E da PWA (Playwright + CSP do render.yaml)`, `Migrations + gates SQL (Postgres 16)`.
- **P1 (dono, no Supabase):** ligar a proteção contra senhas vazadas (advisor WARN).
- **P1 (dono, no Render):** chaves VAPID para o lembrete por push; decidir sobre os serviços duplicados suspensos (`hopeos-v1-rvo9`, `hopeos-v1-frontend`, `Kortex_*`); `NODE_ENV=production` em minúsculas (HSTS) e `APP_PUBLIC_URL` (status destes dois itens não verificado nesta revisão).
- **P1:** trocar a senha do AppBarber (o dono mantém até terminar a leitura dos cadastros).
- **P1:** teste de ponta a ponta com dado real em produção (cliente → agendamento → comanda → caixa → ganhos → estorno → CSV). Escrita real em produção nunca foi registrada como exercitada.
- **P2:** 41 FKs sem índice (INFO); unidades sem particionar dados; autoria de integração em estado mutável; `doctor.js` sem as migrations 010–027; **trigger `auth.users → app_users` falha ao recriar e-mail já usado** (mitigação: desativar usuários pelo app, não excluir no painel do Supabase Auth; ver `audit/TRIGGER_AUTH_USERS_2026-11-23.md`).
- **BLOQUEADO — rede de unidades (D-073).** Direção aprovada: uma empresa (rede) com várias unidades, cada uma podendo ter CNPJ próprio, e assinatura "multi" válida em qualquer unidade. Fica para a V1.5. Antes: regra de repasse entre CNPJs com o contador e validação jurídica do aviso de privacidade por unidade. Desde já, tabela nova de operação prevê `unidade_id`.
- **BLOQUEADO — comandas abertas e venda interna persistentes (D-057).** Contrato proposto para revisão: criação retorna ID, versão, empresa, unidade, autor e tipo de comprador (cliente ou profissional). Listagem autorizada inclui abertas de dias anteriores; detalhe carrega os itens e a revisão. Edição envia a revisão que o operador viu, conflito preserva as duas intenções para conferência. Fechamento transacional consome uma única revisão, usa chave por operação e grava o vínculo com a venda. Comprador, profissional executor, vendedor e operador têm identidades separadas. Regras de acesso, cancelamento, preços e eventual liquidação interna exigem decisão do proprietário. Persistência depende de autorização específica para a migration. A UI atual oferece somente fluxo de cliente e dados já registrados. Rascunho do editor vive na aba e o journal persiste tentativas de fechamento incertas.
- **Decisões abertas (dono):** fornecedor de pagamento da assinatura (GalaxPay ou outro); fornecedor de WhatsApp; migration 030 (campo "não quero receber mensagens" e aniversário; a 028 virou "Cliente chegou", D-084, e a 029 virou a regra gravada da assinatura, D-098); ficha do cliente; leitura dos cadastros do AppBarber (capturas de tela); parecer jurídico para dado de saúde antes de guardar alergia ou anamnese; infra paga antes do primeiro cliente.
- **PRs abertos:** #59 (esta documentação) e #53 (agendamento online, grade por duração, rascunho). O #15 (rascunho de julho sobre a migration 007) foi **fechado em 2026-11-23** (D-067); a branch `codex/fase1-identidade-minima` foi mantida.
- NFS-e é obrigatória para ME/EPP do Simples desde 2026-11-01: o salão piloto precisa do contador emitindo (o CSV do Painel é o apoio).

## 7. Gates (como verificar; os números vêm do CI do último commit)
| Gate | Comando | Observação |
|---|---|---|
| Suíte offline | `cd backend && API_ACCESS_TOKEN=x SUPABASE_URL=https://example.invalid SUPABASE_SECRET_KEY=x npm run test:offline` | Sem Supabase. Os três valores fictícios são exigidos (sem eles, o auth-gate dá 503). CI: "Gates offline" |
| E2E da PWA | `NODE_PATH=$(npm root -g) node backend/tests/e2e/run-all.js` | 42 roteiros sob a CSP de produção, zero erro de console. CI: "E2E da PWA" |
| Migrations + gates SQL | `su postgres -c "cd <repo> && WITH_ROLLBACK=1 supabase/tests/run.sh"` | Postgres 16 limpo: 001–028, gates `gate_007..028`, concorrência (agenda, estorno, atendimento, link público), controles negativos, ciclo de rollback. CI: "Migrations + gates SQL" |
| Trava de migrations | `bash supabase/tests/check_migrations.sh` | Lock confere 001–028; reprova migration editada, apagada ou não autorizada |
| `npm audit --omit=dev` | `cd backend && npm audit --omit=dev` | 0 vulnerabilidades em 2026-11-08 (D-011). `xlsx` com HIGH sem correção, só em scripts locais |

## 8. Handoff (ciclo de 2026-11-21 a 2026-11-23)
- **Concluído:** migrations 025–027; agenda confiável (D-055, D-058, D-060); saúde do banco e monitores (D-059); E2E com navegação comum (D-061); Onda 1 e Onda 2 do Blueprint v2 (D-062, D-063); Cockpit (D-064); Painel sem número inventado (D-065); revisão semântica da documentação (este ciclo).
- **Para o próximo agente:** leia `AGENTS.md`, `CLAUDE.md`, `docs/INDEX.md` e este arquivo. Para código, leia também `CODEX.md`. Uma prioridade por vez.
- **Não fazer:** migration 030+ sem autorização registrada; tocar 001–029; executar SQL em produção; declarar produção aprovada sem Red Team; apagar auditorias, prompts históricos ou evidências do dono (regra do `AGENTS.md`); colocar segredos, credenciais do AppBarber ou dado pessoal em arquivo, commit ou PR.
- **Ordem recomendada do que vem:** painel e cockpit já estão no ar → chaves VAPID e lembrete por push → migration 030 (consentimento e aniversário) → WhatsApp automático (fornecedor) → cobrança recorrente da assinatura (fornecedor + Red Team + período em paralelo).
