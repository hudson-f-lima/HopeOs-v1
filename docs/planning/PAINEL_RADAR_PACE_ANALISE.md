# Painel por intenção + referências "Radar & Pace" — análise e plano (D-089 a D-095)

**Data:** 2026-11-29 · **Situação:** aprovado pelo Platform Owner em 29/11 ("Aprovado todas as recomendações"). Execução em PRs rascunho, um por decisão. **Sem migration.**
**Protótipo:** canvas "Painel por intenção" (Painel no celular, cada card aberto e a visão da recepção).

## 1. Entrada
- O dono pediu reorganizar o Painel por intenção, com cards e gráficos clicáveis (Bento 2.0 + Material 3 Expressive).
- Depois enviou prints de um concorrente (CashBarber) e um resumo de outra IA que propõe os blocos "Ritmo & Meta", "Radar de ação", "Ranking & Radar da equipe" e "Recorrência & contabilidade". O resumo também propõe reorganizar as Configurações em 4 grupos.
- O concorrente mostra estas ideias:
  - barra assinatura + avulso + produtos;
  - meta do dia com "já na agenda", "falta" e "pedir por cliente";
  - "oportunidades na mesa" (recompra vencida de quem vem hoje);
  - radar do ticket médio contra um alvo;
  - comissão por linha no app do profissional, com as etapas Recebido → Nota → Pix → Pago;
  - "Pulse & Reprice" dos planos de assinatura;
  - IA no WhatsApp.

## 2. Situação real no código (29/11)
| Item | Onde está | Classe | Migration | Fornecedor |
|---|---|---|---|---|
| Barra assinatura/avulso/produtos | Ranking em `js/ui/metas.js` (serviços · produtos · ticket). Assinatura por profissional calculada em `AssinaturaComissaoEngine`, fora do ranking | PARCIAL | não | não |
| Meta do dia / falta / por cliente | Metas mensais por profissional (011). O Cockpit soma as metas e projeta pelo ritmo (`insights/cockpit.js`). Não existe meta do salão nem meta do dia | PARCIAL | não (derivada) | não |
| Oportunidades de hoje | `RetentionService.quemChamar` (atraso pelo intervalo do próprio cliente) é REAL. Cruzar com quem vem hoje e a recompra de produto não existem | PARCIAL | não | não |
| Ticket médio × alvo | O ticket por profissional existe (`gamificacao.js`, `desempenhoIndividual.js`). O alvo não existe | PARCIAL | não | não |
| Ganhos por linha (profissional) | `computeGanhos`: serviços, assinatura liberada e prevista, gorjeta, estornos. Vales e pagamentos em `comissao_pagamentos` (010) | REAL (falta tela por linha e evolução) | não | não |
| Nota fiscal do parceiro e Pix automático | — | AUSENTE | sim | contador e gateway |
| Pulse (uso por plano) | Usos por ciclo e margem por plano (021/022, D-045) | PARCIAL | não | não |
| Reprice (aplicar reajuste) | — | DESCONHECIDO (contrato com o cliente) | talvez | não |
| Cota-parte e CSV para o contador | `dbCotaPartePanel` + `btnExportarContador` | REAL (efeito fiscal DESCONHECIDO) | não | contador |
| IA no WhatsApp | Canais desligados | AUSENTE | sim (opt-out) | sim |
| Ranking por loja ("Rede") | Unidades PARCIAL: os dados não têm `unit_id` | AUSENTE | sim | não |
| Configurações em 4 grupos | Contradiz a D-083 (Gestão em 8 grupos por intenção, 26/11) | CONTRADITÓRIO | — | — |

## 3. Red Team da proposta
1. **Produção tem 1 empresa e 8 clientes.** Os indicadores novos têm de dizer "sem base suficiente" em vez de mostrar ruído (D-065).
2. **"R$ 50 mil a mais" é marketing:** não se verifica e não é critério.
3. **"Pedir por cliente" é uma estimativa:** sempre marcada assim, e só aparece com meta cadastrada.
4. **Radar polar compara mal:** lista ordenada com a linha do alvo.
5. **A recepção precisa do caixa do dia:** o caixa não some do Painel dela.
6. **Nota, Pix, reajuste aplicado, WhatsApp automático e várias lojas** ficam fora (fornecedor, jurídico ou migration).

## 4. Decisões e especificação

Regras comuns:
- Nenhum número sem fonte. Sem dado, o card diz por quê.
- Cada cálculo novo tem gate com controle negativo.
- RBAC: `painel:financeiro` para o que é dinheiro. A recepção vê só o operacional.
- Ids que os E2E usam continuam existindo.
- Sem migration, sem SQL em produção. Português do Brasil na tela.

### D-089 — Esqueleto bento por intenção (só tela)
- O Painel (`#tab-dashboard`) vira uma grade bento de cards de resumo:
  - Precisa de você, Dinheiro, Caixa de hoje, Agenda, Clientes, Equipe, Comandas e estornos, Simulador.
- Tocar num card abre uma folha de baixo para cima com os blocos de hoje movidos para dentro, ids preservados:

| Card | Blocos que entram na folha |
|---|---|
| Dinheiro | Cockpit faturamento × meta e margem, `dbMoneyWidget`, `dbMarginWidget`, `dbCotaPartePanel` (com o CSV), Pagamentos por forma, atalho para Desempenho do salão |
| Caixa de hoje | `cardCaixa` |
| Agenda | `dbOccupancyWidget`, ocupação por dia da semana do Cockpit |
| Clientes | `dbPilotoPanel`, `dbPeopleWidget` |
| Equipe | equipe do Cockpit e atalho para Metas e ganhos |
| Comandas e estornos | `cardComandasEstorno` |
| Simulador | bloco do simulador, marcado "estimativa" |
| Precisa de você | a faixa de ações e o "Decidir agora" (a D-090 unifica) |

- A face do card mostra 1–2 números que a tela já carrega hoje e um gráfico pequeno quando o dado já existe.
- Sai o botão "Atualizar dashboard": atualiza ao abrir a aba.
- Cada card respeita as permissões que os blocos já têm.
- **Aceite:**
  - nenhum cálculo muda;
  - o E2E do Painel passa com os cards abertos;
  - a recepção não vê Dinheiro, Equipe nem Simulador;
  - contraste AA.

### D-090 — "Precisa de você" único + Oportunidades de hoje
- Uma lista só, que junta a faixa de ações e os alertas do Cockpit, ordenada por urgência e impacto. Cada item tem motivo e ação.
- **Oportunidades de hoje (novo, sem migration):**
  - **(a) Recompra de produto vencida** de clientes com agendamento hoje. O intervalo vem do histórico de compras do cliente; sem histórico, da mediana do produto no salão; sem base, o produto não entra.
  - **(b) Clientes atrasados no retorno sem horário marcado** (`quemChamar`), com link `wa.me` quando há WhatsApp e a permissão de contato.
  - A soma estimada só aparece para quem tem `painel:financeiro`.
- **Aceite:** gate com controle negativo (cliente sem agendamento hoje não entra em (a); compra recente não entra; estorno não conta como compra).

### D-091 — Gráficos nos cards
- **Barra segmentada** assinatura / avulso / produtos: no card Dinheiro (salão, mês) e no ranking da Equipe (por profissional).
  - A parte de assinatura por profissional é o líquido do ciclo dividido pelos usos, como em `AssinaturaComissaoEngine`.
- **Ticket médio × alvo**, em lista e não em radar:
  - o alvo é a média do ticket dos 5 profissionais que mais faturaram no mês anterior (ou o salão, se houver menos de 5);
  - faixas: abaixo de 85%, de 85% a 100%, no alvo ou acima.
- Anel da meta, linha do faturamento acumulado e barras da equipe usam os dados das rotas atuais.
- O mapa da semana fica por dia da semana (o turno não tem dado pronto).

### D-092 — Período único no topo
- O seletor da D-088 (tipo passado) no topo do Painel controla todos os cards.
- Cada rota recebe o mesmo início e fim. O que só existe por mês mostra o mês do fim do período e diz isso.

### D-093 — Carregar sob demanda e medir
- O resumo carrega na abertura; cada folha consulta ao abrir.
- Medir bytes e tempo antes e depois com o mesmo método da D-071.

### D-094 — Ritmo do dia (pace)
- **Meta do dia derivada:**
  - meta do mês = soma das metas de faturamento + produtos do mês (a mesma definição do Cockpit);
  - meta do dia = (meta do mês − realizado até ontem) ÷ dias de trabalho restantes, contando hoje.
- Também mostra: **feito hoje**, **já na agenda** (preço dos agendamentos de hoje ainda não fechados), **falta**, e **falta por cliente** (falta ÷ clientes que ainda vêm hoje), marcado como estimativa.
- Por salão e por profissional (com as metas de cada um).
- Sem meta cadastrada, diz "Cadastre a meta do mês" e não mostra número.
- Permissão `painel:financeiro`. Aparece nos cards Dinheiro e Caixa.

### D-095 — Ganhos do profissional por linha
- Na tela Ganhos:
  - total do mês em destaque;
  - linhas: serviços, assinatura (liberada e prevista), produtos se houver comissão separada, gorjetas, vales, estornos e pagamentos;
  - variação de cada linha contra o mês anterior;
  - evolução dos últimos 3 meses.
- As etapas mostradas vão até "Pago" (`comissao_pagamentos`). Nota e Pix ficam fora.
- O profissional vê só os próprios ganhos (regra atual).

### Fora deste plano
Nota fiscal do parceiro, Pix automático, aplicar reajuste de plano, IA no WhatsApp, ranking por loja e nova reorganização das Configurações (fica a D-083).
"Pulse por plano" (uso médio × franquia × margem, só leitura) entra como sugestão depois da D-091, se o dono pedir.
