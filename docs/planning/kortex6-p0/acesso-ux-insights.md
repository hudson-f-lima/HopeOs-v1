# P0 — Acesso, UX existente e inteligência (Blueprint E03, E08, E10; seções 06, 07, 21, 25, 26, 29, 30)

Branch `ccr-9854814d-ialzxj-p0-acesso`. Testes: `backend/tests/p0-acesso-matriz.test.js` (14, M00–M13) e `backend/tests/p0-acesso-ux-insights.test.js` (18, U01–U17). Resultado: 32/32 verdes (`node --test`). Nenhum código de produto alterado. Sem E2E.

## 1. Requisito → classificação → evidência → teste

| Requisito | Classe | Evidência | Teste |
|---|---|---|---|
| Papéis nas rotas do Painel (29 rotas × admin, gestor, recepção, recepção+financeiro, profissional, sem token) | existente validado | `auth/permissoes.js`, `rbac.js`, `docs/ROTAS.md` | M01, M02 (controle negativo) |
| Tenant só de `req.auth`; `empresa_id`/`empresaId`/`tenant_id` de query ignorado | existente validado (nas 29 rotas, 2 empresas) | `middleware/auth.js` | M04, M05 (controle: dado de B existe), M06 |
| Recepção sem campo monetário nas rotas operacionais | existente validado | `RetentionService`, `oportunidades.js` (flags), `/dashboard` (`indicadoresOperacionais`) | M07, M08 |
| WhatsApp só com `clientes:contato` | existente validado | `index.js:1300-1355`, `/clientes` | M11 |
| Profissional só o próprio (query ignorada) | existente validado | `req.authz.own` | M03 |
| 8 cartões, folhas, role=dialog, aria-modal | existente validado (E2E `painel-bento`) + estático | `painelBento.js`, `index.html` | U01, U01b |
| Esc, toque fora, retorno ao cartão, foco preso, inert | existente validado só no E2E; offline só prova a presença do código | `painelBento.js`, `utils.js:125` | U02 |
| Período compartilhado | existente não validado offline; escopo em 5 dos 8 cartões | `painelPeriodo.js` | U04 |
| Carregamento sob demanda | existente não validado offline | `painelSobDemanda.js`, `dashboard.js:596-600` | U05 |
| Resumo (`/painel/resumo`) | existente validado (`painel-desempenho-gate` R02/R03) | `painelResumo.js` | U06 |
| Acessibilidade e redução de movimento | parcial | CSS `app.css:1794`; sem `aria-live` nas faces | U07 |
| Preferência de intenção, fixar, resetar | ausente (P6) | só 7 arquivos usam `localStorage`; nenhum do Painel além de `hopeos.retornoDias` | U08 |
| Última sincronização (seção 29) | parcial/inconsistente | selo `dashUpdatedAt` só com a hora, sem rótulo, só após ocupação+retenção | U09 |
| Contrato de insight (11 campos) | parcial | ver §2 | U10, U12, U13 |
| Aprovação humana antes de executar | existente (nada executa sozinho) | sem POST nos arquivos de tela; rotas de insight só GET | U11, U15 |
| Simulador | parcial | conta só no cliente, "estimativa", sem confiança | U14 |
| Escape em templates novos | existente (varredura estendida limpa); RT-13 tem ponto cego | `redteam-gate` `CAMPO_LIVRE` | U16 |
| PII em logs | parcial | ver §3 | U17, M13 |

## 2. Contrato de insight, campo a campo (chaves estruturadas; texto livre não conta)

| Campo | Alerta do Cockpit | Recompra (oportunidades) | Quem chamar / sem horário | Item "Precisa de você" (Painel) |
|---|---|---|---|---|
| ID | tem (`id` do TIPO, não da ocorrência) | falta | falta (clienteId) | tem (`id`) |
| Evidência | só texto (`porque`) | números soltos (`diasDesdeUltimaCompra`, `intervaloDias`) | números soltos | só texto (`meta`) |
| Recorte | falta (dentro do texto) | falta (só `hoje` no envelope) | falta | falta |
| Impacto | `impactoCentavos`, nulo sem base | `precoAtualCentavos` só com financeiro | `valor180dCentavos` só com financeiro | `null` fixo |
| Urgência | `nivel` | falta | `risco`, `prioridade` (financeiro) | mapa fixo no cliente |
| Confiança | falta | só proxy `origemIntervalo` (cliente ou salão) | falta (`base` interno não sai) | falta |
| Ação | `acao{rotulo,destino}` (só navegação) | falta (link WhatsApp montado no cliente) | falta | `botao`+`tab`/`folha` |
| Autorização | falta (implícita na rota) | idem | idem | idem |
| Validade | falta (só "hoje") | falta | falta | falta |
| Deduplicação | só no cliente (`TEMA_DO_ALERTA`, `unificar`) | falta | só o filtro do tema `chamar` | idem |
| Métrica de sucesso | falta | falta | falta | falta |

Execução automática: nenhuma. `executarAcaoCockpit` só navega ou abre folha; WhatsApp é link clicado. O agendador de lembretes por push (`notifications/agendador.js`) dispara por tempo e não importa nenhum motor de insight.

## 3. Inconsistências e riscos

| Sev. | Achado | Prova |
|---|---|---|
| MÉDIO → **resolvido (D-100)** | Log 5xx gravava a exceção inteira (`app.js:115`, `index.js:1334`). Se o erro do Postgres repete o WhatsApp (ex.: unicidade), o número vai para o log. O RT-10 só cobre o agendamento público. | M13 |
| MÉDIO | Token legado (`API_ACCESS_TOKEN`) recebe financeiro e WhatsApp e abre toda a matriz (só `desempenho` o recusa). Já conhecido; desligado em produção. | M12 |
| MÉDIO | Recepção recebe dinheiro em `/caixa/fechamento` e `/caixa/periodo` (`caixa:conferir` é da operação). Única exceção ao "recepção sem financeiro" do E10; precisa de decisão do dono se o E10 valer ao pé da letra. | M10 |
| BAIXO | Ordem de "quem chamar" muda com o papel (atraso para recepção, valor × risco para financeiro): o mesmo cartão mostra listas diferentes. | M09 |
| BAIXO | "Última sincronização": selo sem rótulo, não cobre Cockpit, caixa, ritmo; SW nunca guarda `/api`, então offline não há dado nem indicação. | U09 |
| BAIXO → **resolvido (D-100)** | RT-13 só reconhecia campos `nome, label, icon, code, motivo, descricao, observ`; `titulo`, `porque`, `botao`, `quem` ficam de fora. A varredura estendida está limpa hoje. | U16 |
| BAIXO | Painel sem `aria-live`: faces mudam de "Carregando…" para o valor sem anúncio. | U07 |
| BAIXO → **resolvido (D-100)** | Seletor de período limita a 92 dias; `/insights/occupancy` e `/margin` aceitavam 366 (agora 422 `RANGE_TOO_LONG`) (cliente mais restritivo que o servidor, sem teste). | `periodo.js`, `index.js:1256` |
| INFO | Meta do salão entrega ao profissional `metaCentavos` e `realizadoCentavos` totais (decisão D-027, sem valor por pessoa). | M03 |
| INFO | Integração só com `relatorios:operacional` recebe o Painel sem WhatsApp nem financeiro; o ramo "sem contato" só é alcançável por integração (nenhum papel humano tem `painel:operacional` sem `clientes:contato`). | M11 |

Campos considerados financeiros (pinados em M08): `valor180dCentavos`, `prioridade`, `segmentos[]`, `assinaturaCandidatos[]` (`gastoMensalMedioCentavos`), `precoAtualCentavos`, `somaEstimadaCentavos`, `estimativa`; mais a regra por nome de chave (`centavos|preco|valor|receita|faturamento|margem|comissao|ticket|saldo|gorjeta|taxa|mrr|ganho`).

## 4. Reutilizar e o que falta

Reutilizar: `unificar`/`TEMA_DO_ALERTA` (deduplicação), `nivel`+`impactoCentavos` (urgência/impacto), `origemIntervalo` e `base` do churn (confiança), flags `financeiro`/`contato` nos motores, `/painel/resumo` como envelope. Falta: ID por ocorrência, `evidencia` estruturada, `recorte`, `confianca`, `autorizacao`, `validade`, `metricaSucesso` e registro de execução (um adaptador comum sobre os três motores, sem motor novo); preferência/fixar/resetar (P6); rótulo e cobertura da sincronização; `aria-live`.

## 5. Exige decisão, migration ou terceiros

- Decisão do dono: caixa para a recepção sob o E10; sanitizar o log 5xx (feito na D-100, sem migration).
- Migration: só se a P6 guardar preferência no servidor; `localStorage` não precisa. Registro de execução/medição de sucesso de insight exige tabela nova (029+ não autorizada).
- Fornecedor/contador/jurídico: nada nesta frente. Não verificável localmente: RLS e comportamento em produção.
