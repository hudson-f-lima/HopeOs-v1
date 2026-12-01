# M26 — baseline e fronteiras certificadas

**Data:** 2026-12-01. **Revisão de origem:** `51e6804199210da85f53d19ac97e022598a30d76`.
**REAL:** inventário derivado da árvore Git dessa revisão. **Estado corrente:** [PROJECT_STATE.md](../PROJECT_STATE.md). Este registro preserva a baseline; a implementação está no [plano das ondas](M26_MONOREPO_ONDAS_00_01.md).

## Tabela 1 — inventário e gates na baseline

| Diretório | Arquivos | Observação |
|---|---:|---|
| `backend/src/engines/` | 52 | Engines |
| `backend/src/routes/` | 19 | Routes |
| `js/ui/` | 48 | UI Business |
| `backend/tests/` | 158 | Tests backend |
| `supabase/migrations/` | 30 | Migrations |
| `backend/scripts/ops/` | 6 | Ops |
| `.claude/skills/` | 11 | Skills locais |

São **52 engines**, sendo 29 na raiz e 23 em insights, e **30 migrations**. As premissas anteriores de 47 engines e 001–028 não representam a baseline. São 19 arquivos de rotas, 65 arquivos em `js/` (48 UI), seis CSS, 15 scripts backend (seis ops), 35 arquivos de teste Supabase e 24 rollbacks. Os 158 arquivos de testes backend incluem 79 `*.test.js` diretos e 72 casos E2E.

| Execução anterior | Cobertura | Diagnóstico |
|---|---|---|
| `backend test:gate` | 50 scripts, 57 arquivos de teste | Não era o gate do CI; finance/product dependiam de `data/*.json`, tenant exigia Supabase |
| `backend test:offline` | 63 scripts, 76 arquivos de teste | CI offline; fora dele finance/product/tenant |
| União | 79 arquivos de teste | Nenhum órfão direto; sem trava que detectasse órfãos novos |
| CI SQL | 001–030, gates, concorrência, backup e rollback | Banco local Postgres 16 |
| CI E2E | 72 roteiros | API em memória, Playwright 1.56.1, CSP de Render |

A Onda 00 adiciona gate local raiz (78 arquivos backend), inventário recursivo com controles negativos e classificação explícita do tenant como integração. A Onda 01 acrescenta um roteiro E2E das fronteiras. Os resultados executados ficam no handoff canônico, não nesta fotografia.

## Tabela 2 — riscos de negócio preservados fora da transição

| Classe / prioridade | Evidência da baseline | Impacto e tratamento |
|---|---|---|
| PARCIAL / P1; P0 antes de conta B2C | `027_agendamento_atomico.sql`, resolução por telefone quando cliente_id nulo; `publicBooking.js`, clientesDoNumero/resolução | Escolhe primeiro cliente ativo do número; família pode compartilhar identidade. Decisão de identidade necessária antes de carteira/histórico B2C |
| PARCIAL / P1 | `publicBooking.js`, criarLimitador/comTrava e pré-checagens maxFuturos/teto | Maps são locais à instância; RPC 027 protege reserva/cliente em transação, mas não torna todas as políticas prévias atômicas. Não escalar replicas com essa premissa |
| PARCIAL / P1 | `publicBooking.js` resolução de clientes e `disponibilidade.js` afetados/mes | Leituras de todo tenant e filtros em memória. Paginação do repositório acumula tudo; filtros de período devem preceder a materialização em trabalho próprio |
| PARCIAL / P1 | `middleware/auth.js`, migrations 007/013 | Unidade resolvida na identidade, sem unidade em toda operação. Não afirmar isolamento operacional completo |
| PARCIAL / P1 | RLS da 007 e repositório service_role | RLS fecha anon/authenticated; service_role bypass exige perímetro correto. Não declarar multi-tenant seguro |
| DESCONHECIDO / P1 | `config/env.js`, `render.yaml` | LEGACY_TOKEN_AUTH_ENABLED tem padrão ativo fora de production e manifesto false. Valor efetivo em produção não foi medido nesta implementação |
| REAL / P1 de migração | Pages legacy main:/ e SW scope ./ | Mover apenas fontes quebra publicação. Tratado pela projeção gerada e verificada; caches Business passam a respeitar prefixo próprio |

A RPC 027 usa advisory lock transacional por empresa+número e faz reserva e evento em uma transação. Remarcação trava o original e efetua o novo horário e o status em conjunto. Índice de telefone normalizado por expressão é não único. A coluna física `whatsapp_normalizado` não existe na baseline e esta entrega não a inventa nem renomeia `whatsapp`.

## Tabela 3 — mapa de migração

| De | Fonte canônica | Publicação compatível |
|---|---|---|
| `index.html`, manifest.json, service-worker.js, JS ERP e cinco CSS | `apps/business/` | Mesmo nome e caminho em dist/business e dist/legacy |
| `agendar.html`, `meu-horario.html`, manifesto/worker Cliente, quatro JS Cliente e agendar.css | `apps/client/` | Mesmo nome e caminho em dist/client e dist/legacy |
| `js/api-base.js` | `packages/shared/src/api-base.js` | Materializado em js/api-base.js; wrappers nas apps permitem importação direta |
| config.json, icon.svg, .nojekyll | `packages/shared/public/` | Cópias públicas determinísticas nos artefatos |
| Links entre apps | `packages/shared/src/public-links.js` e adaptador Business | Base Cliente configurável somente no build Business |
| `backend/`, `supabase/` | Mesmos caminhos | Sem mudança de motores ou schema |
| `frontend/`, backup HTML antigo | Histórico preservado no Git | Ausente dos artefatos dist; Pages legacy ainda serve árvore até corte próprio |

O mapeamento exato de cada recurso público é o [contrato do build](../../scripts/public-assets.json). Os dois scripts `api-base.js` das apps são aliases, não cópias autorais da lógica. O pacote shared não contém fórmulas de comissão, ledger, credenciais ou SDK Business.

## Lista de arquivos da baseline

### Engines — 52

```text
AgendaPoliticaEngine.js
AssinaturaCicloEngine.js
AssinaturaComissaoEngine.js
AssinaturaRegrasEngine.js
AtendimentoEngine.js
CaixaEngine.js
CheckoutInputResolver.js
ComissaoPagamentos.js
CommissionEngine.js
CommissionResolver.js
DisponibilidadeEngine.js
EstornoEngine.js
FinanceEngine.js
InventoryEngine.js
ListaEsperaEngine.js
MarcadoresAgendaEngine.js
NoShowLadder.js
PaymentEngine.js
ProductEngine.js
RecorrenciaEngine.js
ReminderEngine.js
ScheduleEngine.js
SlotEngine.js
TipSplitEngine.js
allocation.js
disponibilidadeLegado.js
escalaHistorica.js
insights/cashflow.js
insights/cockpit.js
insights/composicaoReceita.js
insights/contratoInsight.js
insights/cotaParte.js
insights/desempenhoIndividual.js
insights/desempenhoSalao.js
insights/dinheiroMes.js
insights/eventosProducao.js
insights/gamificacao.js
insights/ganhos.js
insights/ganhosLinhas.js
insights/maisVendidos.js
insights/margin.js
insights/metasHistorico.js
insights/metricasPeriodo.js
insights/occupancy.js
insights/ocupacaoRealizada.js
insights/oportunidades.js
insights/piloto.js
insights/retention.js
insights/ritmoDia.js
insights/saudeFinanceira.js
money.js
taxaEfetiva.js
```

### Routes — 19

```text
admin.js
assinantes.js
assinaturas.js
atendimento.js
auth.js
caixa.js
cockpit.js
desempenho.js
disponibilidade.js
estrutura.js
financeiroOps.js
gamificacao.js
index.js
onboarding.js
permissoes.js
piloto.js
publicBooking.js
relatorios.js
series.js
```

### UI Business — 48

```text
agenda.js
agendaBloqueio.js
agendaCard.js
agendaMes.js
agendamentoOnline.js
agora.js
assinantes.js
atendimento.js
cadastros.js
caixa.js
calendarioMes.js
checkout.js
clienteRapido.js
cockpit.js
comandas.js
comissoes.js
dashboard.js
desempenho.js
desempenhoSalao.js
equipe.js
escalas.js
estorno.js
ganhos.js
ganhosLinhas.js
graficoComposicao.js
lembretes.js
metas.js
metasEquipe.js
ocupacao.js
onboarding.js
onlineNovos.js
painelBento.js
painelComposicao.js
painelDinheiro.js
painelPeriodo.js
painelPrecisa.js
painelPreferencias.js
painelResumo.js
painelRitmo.js
painelSaude.js
painelSobDemanda.js
periodo.js
permissoes.js
planos.js
regrasAgenda.js
series.js
tema.js
toast.js
```

### Tests backend — 158

```text
agenda-confiavel-gate.test.js
agenda-politica-gate.test.js
agenda-regras-gate.test.js
agendamento-atomico-gate.test.js
agendamento-online-config-gate.test.js
agendamento-publico-gate.test.js
assinantes-gate.test.js
assinatura-comissao-gate.test.js
assinatura-planos-gate.test.js
atendimento-gate.test.js
auth-gate.test.js
auth-hardening-gate.test.js
cadastros-reais-gate.test.js
caixa-cego-gate.test.js
caixa-gate.test.js
caixa-periodo-gate.test.js
checkout-recovery-gate.test.js
checkout-replay-gate.test.js
cockpit-gate.test.js
comandas-list-gate.test.js
comandas-periodo-gate.test.js
composicao-receita-gate.test.js
context-local-gate.test.js
contrato-insight-gate.test.js
correcoes-gate.test.js
dashboard-capacidade-gate.test.js
dashboard-composicao-gate.test.js
dinheiro-mes-gate.test.js
disponibilidade-gate.test.js
e2e/agenda-alcas.e2e.js
e2e/agenda-arrastar-vazio.e2e.js
e2e/agenda-arraste.e2e.js
e2e/agenda-bloqueio.e2e.js
e2e/agenda-cards.e2e.js
e2e/agenda-colunas.e2e.js
e2e/agenda-confiavel.e2e.js
e2e/agenda-grade-dinamica.e2e.js
e2e/agenda-inteligente.e2e.js
e2e/agenda-lado-a-lado.e2e.js
e2e/agenda-mes.e2e.js
e2e/agenda-politica-espera.e2e.js
e2e/agendar-oferta.e2e.js
e2e/agendar.e2e.js
e2e/agora.e2e.js
e2e/assinantes.e2e.js
e2e/assinatura-comanda.e2e.js
e2e/atendimento.e2e.js
e2e/auth-social.e2e.js
e2e/caixa-cego.e2e.js
e2e/caixa-periodo.e2e.js
e2e/caixa.e2e.js
e2e/card-agendamento.e2e.js
e2e/checkout-retomada.e2e.js
e2e/chegada-salao.e2e.js
e2e/cockpit.e2e.js
e2e/comanda.e2e.js
e2e/comandas-navegacao.e2e.js
e2e/comandas-periodo.e2e.js
e2e/convite.e2e.js
e2e/csp.e2e.js
e2e/dashboard.e2e.js
e2e/desempenho-salao.e2e.js
e2e/encaixe-perguntar.e2e.js
e2e/equipe.e2e.js
e2e/escalas.e2e.js
e2e/estorno-periodo.e2e.js
e2e/estorno.e2e.js
e2e/finops.e2e.js
e2e/ganhos.e2e.js
e2e/gestao-aparencia.e2e.js
e2e/gestao-navegacao.e2e.js
e2e/grade-link.e2e.js
e2e/lembretes.e2e.js
e2e/link-online.e2e.js
e2e/link-pessoal.e2e.js
e2e/login.e2e.js
e2e/metas.e2e.js
e2e/navegacao.js
e2e/ocupacao-realizada.e2e.js
e2e/onboarding.e2e.js
e2e/onda-b.e2e.js
e2e/painel-bento.e2e.js
e2e/painel-composicao.e2e.js
e2e/painel-dinheiro.e2e.js
e2e/painel-periodo.e2e.js
e2e/painel-precisa.e2e.js
e2e/painel-preferencias.e2e.js
e2e/painel-resumo.e2e.js
e2e/painel-ritmo.e2e.js
e2e/painel-saude.e2e.js
e2e/painel-sob-demanda.e2e.js
e2e/periodo-escala.e2e.js
e2e/periodo-mes.e2e.js
e2e/permissoes.e2e.js
e2e/planos.e2e.js
e2e/presenca.e2e.js
e2e/push-cliente.e2e.js
e2e/regras-agenda.e2e.js
e2e/run-all.js
e2e/seguranca-pwa.e2e.js
e2e/series.e2e.js
e2e/slots.e2e.js
e2e/split.e2e.js
e2e/static-server.py
escala-historica-gate.test.js
estorno-gate.test.js
eventos-producao-gate.test.js
finance-engine-smoke.js
finance-gate-v1.test.js
financeiro-ops-gate.test.js
gamificacao-gate.test.js
ganhos-gate.test.js
ganhos-linhas-gate.test.js
historico-gate.test.js
identity-exact-gate.test.js
identity-gate.test.js
insights-gate.test.js
lembretes-gate.test.js
lembretes-push-gate.test.js
marcadores-gate.test.js
metas-historico-gate.test.js
meu-agendamento-gate.test.js
ocupacao-grade-gate.test.js
ocupacao-leitura-fixture.js
ocupacao-leitura-gate.test.js
ocupacao-realizada-gate.test.js
onboarding-gate.test.js
onda-b-gate.test.js
oportunidades-gate.test.js
ops-gate.test.js
p0-acesso-matriz.test.js
p0-acesso-ux-insights.test.js
p0-capacidade-metas-ritmo.test.js
p0-capacidade-metricas.test.js
p0-financeiro-extratos.test.js
p0-financeiro-fixture.js
p0-financeiro-reconciliacao.test.js
p0-financeiro-rotas.test.js
painel-desempenho-fixture.js
painel-desempenho-gate.test.js
periodo-seletor-gate.test.js
permissoes-gate.test.js
piloto-gate.test.js
privacidade-gate.test.js
product-foundation-gate.test.js
redteam-gate.test.js
retencao-painel-gate.test.js
ritmo-dia-gate.test.js
rpc-permission-lock.test.js
saude-banco-gate.test.js
saude-financeira-gate.test.js
schedule-slots-gate.test.js
schema-polymorphic-gate.test.js
security-headers-gate.test.js
series-gate.test.js
service-worker-gate.test.js
session-lifecycle-gate.test.js
tenant-boundary-gate.test.js
```

### Migrations — 30

```text
001_init.sql
002_checkout_close_rpc.sql
003_lock_rpc_permissions.sql
004_service_role_table_grants.sql
005_agenda_status_reagendado.sql
006_produto_estoque_ajuste_rpc.sql
007_identity_tenant_rbac_actor.sql
008_empresa_fiscal_buffer_cargos_categorias.sql
009_estorno_comanda.sql
010_comissao_pagamentos_caixa_fechamento.sql
011_metas_ranking.sql
012_permissoes_individuais.sql
013_disponibilidade_escalas.sql
014_disponibilidade_search_path.sql
015_escalas_lote_modelos.sql
016_agendamento_online_config.sql
017_agendamento_acessos.sql
018_agendamento_series.sql
019_atendimento_multiservico.sql
020_lembretes_push.sql
021_assinatura_planos.sql
022_assinatura_assinantes.sql
023_disponibilidade_prova_autonomia.sql
024_agenda_regras.sql
025_agenda_politica_espera.sql
026_escala_reserva_versao.sql
027_agendamento_atomico.sql
028_agenda_usa_chegada.sql
029_assinatura_cobranca_regra.sql
030_metas_historico.sql
```

### Ops — 6

```text
backup.js
bootstrap-admin.js
doctor.js
lib.js
restore-check.js
smoke.js
```

### Skills locais — 11

```text
agenda-cards/SKILL.md
agendamento-inteligente/SKILL.md
auditoria-estado/SKILL.md
avaliar-proposta/SKILL.md
completar-lacuna/SKILL.md
deploy-producao/SKILL.md
fechar-pendencias/SKILL.md
integracao-futura/SKILL.md
red-team/SKILL.md
steward/SKILL.md
usabilidade-pwa/SKILL.md
```
