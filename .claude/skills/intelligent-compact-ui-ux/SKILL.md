---
name: intelligent-compact-ui-ux
description: Projetar, auditar e implementar interfaces SaaS, PWA, mobile, dashboards e checkout orientadas por intenção, com Bento adaptativo, Material 3 Expressive, Apple HIG, tokens semânticos 80-15-5, densidade espacial inteligente e divulgação progressiva. Usar em redesign, auditoria UX, prototipagem e evolução de interfaces sem regressão funcional.
---

# Intelligent Compact UI/UX — HopeOs-v1

Reduza esforço, erros e espaço sem ocultar informação nem regredir domínio. Git/QA/terminal: [AGENTS.md](../../../AGENTS.md). Detalhes sob demanda: [references/spec.md](references/spec.md).

## Prioridade e execução
Conflitos: integridade/segurança > acessibilidade/ergonomia > clareza > esforço cognitivo > eficiência > espaço > consistência > estética; requisitos obrigatórios prevalecem.
- **FAST:** ajuste local; intenção, ação, estados e validação focal.
- **STANDARD:** fluxo/navegação/componentes compartilhados; mapear dependências, permissões, estados, viewport e QA proporcional.
- **DEEP:** checkout, agenda, auth, RBAC, financeiro, multi-tenant; um ciclo no diff e dependências diretas, Red/Blue Team P0/P1 e QA focal. Máximo 2 ciclos só para fechar bloqueio P0, cada um com evidência nova; sem progresso: HALT. Sem varredura global.

Identifique intenção, frequência, criticidade e contexto; separe fatos de hipóteses. Preserve stack/design system. Use Bento (organização), Material 3 Expressive (componentes/estados) e Apple HIG (clareza/ergonomia), subordinados à hierarquia. Não alegue validação não feita.

## Densidade e ergonomia
Quatro modos: **Compact** (simples), **Comfort** (múltiplos itens), **Expanded** (complexidade/exceções), **Focus** (ação prioritária/confirmação). Expanda só o necessário; preserve foco, scroll e rascunho. Alvo interativo 48×48 CSS px; piso absoluto 44×44; meça área real e não sobreponha alvos. Nunca esconda saldos, alertas, conteúdo crítico ou atribuição profissional. Respeite safe area, teclado, texto ampliado e movimento reduzido; viewport estreito sem scroll horizontal de página. Tokens: `references/spec.md`.

## Cor, acessibilidade e estados
Cromática semântica **80–15–5** (superfícies/hierarquia/ações e estados; alertas podem exceder). WCAG 2.2 AA: >=4,5:1 texto normal, >=3:1 texto grande e componentes aplicáveis. Marca não sobrescreve status financeiro; estado não depende só da cor. Cálculo sRGB/white-label: `references/spec.md`.

Cubra estados aplicáveis: vazio, carregando, erro, offline, conflito, sem permissão, pendente, sucesso e inválido. Preserve entrada, informe recuperação; nunca simule pagamento confirmado. Sugestão reversível; default não autoriza. Estados/aceite: `references/spec.md`.

## Padrões de domínio
- **Checkout/comanda:** profissional por item, benefícios elegíveis, gorjeta/desconto separados, saldo residual; preservar permissão, idempotência, concorrência, estoque, comissão, preço cheio e estorno. Offline não confirma pagamento.
- **Agenda:** tempo, disponibilidade, ações rápidas e exceções visíveis; editar sem perder posição.
- **Dashboard:** KPI com período/unidade/contexto, detalhe sob demanda, métricas críticas visíveis.
- **Formulário:** contexto, validação inline, condicionais e rascunho; sem passos artificiais.
- **Gestão:** busca/filtros por intenção, lote de escopo claro, confirmação proporcional ao risco.
- **Microcard:** dado de apoio que muda a decisão da tarefa (saldo, dívida, pendência) ocupa uma linha e só aparece quando há algo a apresentar. Zero confirmado some; falha de consulta nunca some. Não vale para tela de consulta, total nem indicador. Regra completa: `references/spec.md`.
Algoritmo e padrões completos: `references/spec.md`.

## Scorecard e gate
Evidencie cada dimensão; sem prova, “não avaliado”. Nota = soma(nota × peso/100); meta >=8,5/10 e nenhuma dimensão <7. Falha crítica de integridade/segurança/RLS/isolamento/permissão/acessibilidade bloqueia aprovação.
```yaml
scorecard:
  intencao: 15%
  cognitivo: 20%
  espaco: 15%
  interacao: 20%
  acessibilidade: 15%
  semantica: 10%
  responsividade_desempenho: 5%
  meta: ">=8.5/10; nenhuma dimensao <7"
  bloqueio: "falha critica de integridade/seguranca/RLS/permissao/acessibilidade"
```

## Homologação piloto — HopeOs-v1
Antes da exigência em todo app, comparar baseline e proposta no mesmo viewport em **Checkout/Comanda**; só após homologar ampliar. Cobrir cenário simples, múltiplos profissionais, assinatura, pagamento dividido, falha de rede e permissões distintas; distinguir teste, inspeção e observação humana. Não alegue ganhos sem medição; método: `references/spec.md`.

Entregue intenção, estados, código/protótipo, scorecard, evidências e riscos. Não aprove dimensão sem prova.
