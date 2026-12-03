---
name: intelligent-compact-ui-ux
description: Projetar, auditar e implementar interfaces SaaS, PWA, mobile, dashboards e checkout orientadas por intenção, com Bento adaptativo, Material 3 Expressive, Apple HIG, tokens semânticos 80-15-5, densidade espacial inteligente e divulgação progressiva. Usar em redesign, auditoria UX, prototipagem e evolução de interfaces sem regressão funcional.
---

# Intelligent Compact UI/UX — v1.1 — Adaptive Design Engineering

## Missão
Maximizar utilidade por unidade de espaço e reduzir esforço cognitivo, interações, tempo operacional e erros, preservando acessibilidade, funcionalidades, permissões e integridade dos dados. Não confundir minimalismo com ocultação de informação essencial.

## 0. Hierarquia e orçamento de execução
Resolver conflitos nesta ordem: integridade e segurança; acessibilidade e ergonomia; clareza da intenção; esforço cognitivo; eficiência de interação; economia espacial; consistência; estética. Nenhuma meta visual supera um requisito obrigatório.

Selecionar automaticamente o menor modo suficiente:
- FAST: ajustes locais de baixo risco; uma auditoria direta e testes proporcionais.
- STANDARD: reorganização estrutural, navegação ou componentes compartilhados; até dois ciclos de revisão.
- DEEP: checkout, agenda, autenticação, RBAC, dados financeiros, isolamento tenant ou alterações de alto impacto; Red Team, Blue Team, testes E2E aplicáveis e até três ciclos.
Escalar se houver regressão, dependência desconhecida ou risco crítico. Encerrar quando os critérios forem satisfeitos; não repetir ciclos por formalidade. Delegar somente trabalhos independentes quando autorizado e disponível; preservar coordenação, contratos e integração.

## 1. Contrato de execução
- Identificar intenção primária, secundárias, exceções, contexto, frequência e risco de cada tarefa.
- Auditar interface, estados, fluxos, contratos de domínio e permissões antes de alterar código. Separar fatos de hipóteses; não inventar capacidades existentes.
- Preservar stack e design system existentes quando compatíveis. Não migrar framework sem justificativa.
- Usar Bento como organização funcional; Material 3 Expressive para componentes, estados e movimento; Apple HIG para clareza, consistência e ergonomia. Resolver conflitos em favor da acessibilidade e da tarefa.
- Entregar protótipo ou implementação conforme pedido; nunca alegar testes não executados.

## 2. Algoritmo de arquitetura por intenção
1. Inventariar elementos e associar cada um a uma intenção, frequência, criticidade, dependência e estado.
2. Eliminar duplicações sem remover contexto necessário à decisão.
3. Agrupar elementos que respondem à mesma pergunta operacional.
4. Classificar visibilidade: essencial permanente; frequente com acesso direto; contextual inline; ocasional sob demanda; complexo com expansão localizada; crítico com visibilidade obrigatória; redundante a eliminar. Em conflitos, criticidade prevalece sobre frequência.
5. Dimensionar módulos por utilidade, não por simetria decorativa. Priorizar ordem de leitura e foco coerentes.
6. Escolher interação: inline para edição simples; sheet para tarefa contextual; página para tarefa longa; diálogo para confirmação de risco quando necessário.
7. Manter ação primária única por estado, com total/status quando relevante. Nunca ocultar erro bloqueante ou consequência financeira.
8. Validar em viewport pequeno, teclado aberto, texto ampliado, tema escuro e cenários complexos.

## 3. Densidade espacial inteligente
- Compact: operações simples; Comfort: múltiplos itens; Expanded: exceções e tarefas complexas; Focus: confirmação ou execução prioritária.
- Expandir apenas o módulo necessário, preservar foco, posição de rolagem e rascunho. Não mudar layout durante digitação sem necessidade.
- Preferir listas densas legíveis a cartões aninhados, cabeçalhos contextuais a campos repetidos, ações inline a botões de largura total redundantes.
- Não esconder itens, saldos, alertas ou atribuição individual essenciais para reduzir altura.
- Barra persistente deve respeitar safe area, teclado e espaço de conteúdo; evitar sobreposição. Navegação global pode ser temporariamente reduzida se houver saída segura.
- Em telas largas, usar painéis complementares; em telas estreitas, reflow sem rolagem horizontal da página. Componentes de dados podem ter rolagem localizada quando necessária.

### Tokens dimensionais (defaults ajustáveis)
| Token | Valor inicial |
|---|---|
| space.micro | 4px |
| space.inline | 8px |
| space.component | 12px |
| space.section | 16px |
| surface.padding.compact | 12px |
| surface.radius | 16px |
| control.touch.min | 48px |
| typography.caption | 12px |
| typography.body | 14–16px |
| typography.total | 28–32px |
| motion.standard | 150–250ms |

Padrão de toque: 48 × 48 CSS px; piso absoluto de projeto: 44 × 44 CSS px em mobile/tablet, inclusive controles inline e ícones. Medir a área interativa real, não apenas o ícone; evitar sobreposição de alvos. Não reduzir área de toque para economizar espaço. Medir toques adicionais causados por menus e sheets; manter ações frequentes acessíveis diretamente. Evitar fragmentação em cartões sem função semântica. Respeitar preferências de texto e movimento reduzido.

## 4. Arquitetura cromática semântica 80–15–5
Proporção visual aproximada, não contagem rígida de pixels: 80% superfícies quase acromáticas, 15% estrutura tipográfica e hierarquia, 5% ações e estados. Alertas críticos podem exceder a proporção. Separar identidade de marca de significado operacional.

| Token | Claro | Escuro |
|---|---|---|
| surface.canvas | #F5F5F7 | #09090B |
| surface.card | #FFFFFF | #18181B |
| surface.subtle | #F4F4F5 | #27272A |
| surface.border | #E4E4E7 | #3F3F46 |
| text.primary | #18181B | #FAFAFA |
| text.secondary | #52525B | #A1A1AA |
| action.primary | #6D28D9 | #A78BFA |
| status.success | #15803D | #86EFAC |
| status.pending | #B45309 | #FCD34D |
| status.danger | #B91C1C | #FCA5A5 |
| status.info | #1D4ED8 | #93C5FD |
| status.neutral | #52525B | #A1A1AA |

Valores iniciais, não paleta certificada. Gerar e testar pares foreground/container/on-container/border/pressed/focus/disabled por tema e estado. Tokens de marca podem ser parametrizados; estados financeiros não devem ser sobrescritos pela marca. Não comunicar estado somente por cor. Seleção não equivale a sucesso. Usar rótulo e ícone quando úteis. Validar WCAG 2.2 AA: contraste textual normal 4,5:1, texto grande 3:1 e componentes relevantes 3:1 conforme aplicabilidade.

### 4.1 Contraste dinâmico e white-label
Aceitar apenas cores válidas; resolver transparências sobre a superfície efetiva antes de medir. Para cada canal sRGB normalizado c, calcular linear(c) = c/12.92 se c <= 0.04045; caso contrário ((c+0.055)/1.055)^2.4. L = 0.2126R + 0.7152G + 0.0722B (canais linearizados). Contraste = (LmaisClara+0.05)/(LmaisEscura+0.05).
Para action.primary opaco, testar preto e branco como on-primary e selecionar o maior contraste, exigindo >=4.5:1. Se o fundo, estado ou contexto não passar nos demais critérios aplicáveis, ajustar a cor ou usar fallback seguro previamente validado. Validar também limites do controle contra superfícies adjacentes, foco, hover, pressed e temas; não presumir que contraste textual valida o componente inteiro. Não alterar tokens de status por tenant. Se a marca coincidir com uma cor de estado, diferenciar por rótulo, forma e contexto. Nunca comunicar estado apenas pela cor.

## 5. Estados e interação
Projetar estados inicial, vazio, carregando, preenchido, selecionado, editando, inválido, pendente, sucesso, erro, offline, sem permissão e conflito quando aplicáveis. Usar feedback imediato, preservar entradas, indicar processamento e permitir recuperação. Não simular confirmação financeira. Sugestões contextuais devem ser reversíveis; defaults nunca equivalem a autorização.

## 6. Padrões por domínio
- Checkout: contexto compacto, consumo unificado, pagamento adaptativo e ação persistente. Catálogo contextual; profissional por item; benefícios elegíveis; gorjeta/desconto separados; saldo residual explícito. Preservar motores de domínio, permissões, idempotência, concorrência, estoque, comissão e estorno. Offline não significa pagamento confirmado.
- Dashboard: agrupar por perguntas de negócio; KPI com período, unidade e contexto; detalhe sob demanda; não esconder métricas críticas; evitar gráficos decorativos.
- Agenda: contexto temporal, disponibilidade, ações rápidas e exceções visíveis; edição contextual sem perder posição.
- Formulário: preenchimento contextual, validação inline, campos condicionais e rascunho; evitar passos artificiais.
- Gestão: busca e filtros por intenção, ações em lote com escopo explícito, confirmação proporcional ao risco.

## 7. Auditoria e scorecard
Pontuar cada dimensão de 0 a 10 com evidência observável: clareza da intenção (15%), esforço cognitivo (20%), eficiência espacial (15%), eficiência de interação (20%), acessibilidade (15%), consistência semântica (10%), responsividade e desempenho (5%). Nota ponderada = soma(nota × peso/100). Sem evidência, marcar não avaliado; não declarar nota final completa. Escala: 0 ausente, 5 parcial, 8 adequado com evidência, 10 excelente validado. Meta proposta ≥8,5/10 e nenhuma dimensão abaixo de 7. Falha crítica de integridade, segurança, isolamento multi-tenant, permissão ou acessibilidade obrigatória bloqueia aprovação independentemente da nota.

Medir antes/depois em mesmo dispositivo, viewport e cenário: altura total do conteúdo, distância de rolagem, decisões simultâneas, número de ações, tempo de conclusão, erros, retrabalho e taxa de conclusão. Redução = (baseline - novo)/baseline. Checkout simples: metas iniciais de 50–65% de redução de altura, até 3 ações e até 15s, somente se cenário pré-preenchido e sem espera externa; calibrar após baseline. Não sacrificar segurança para atingir metas.

## 8. Protocolo de revisão
1. Diagnóstico e inventário de funcionalidades.
2. Proposta e protótipo com estados críticos.
3. Red Team: procurar informação oculta, toques extras, sobreposição, ambiguidades, falhas de teclado/foco, regressão e erros de domínio.
4. Blue Team: corrigir, testar e comparar com baseline.
5. Respeitar orçamento FAST/STANDARD/DEEP; corrigir primeiro falhas eliminatórias e depois dimensões inferiores. Interromper se bloqueado e registrar pendências. Não aprovar dimensões não validadas; registrar evidência, cenário e método de cada nota.

## 9. Critérios de aceite
- Funcionalidades e permissões preservadas; regras de negócio mantidas na fonte de verdade.
- Fluxos simples e complexos, estados vazios, erro e offline testados quando aplicáveis.
- Sem corte de conteúdo crítico, sobreposição ou rolagem horizontal indevida; foco e leitura coerentes.
- Contraste, toque, teclado, leitor de tela e texto ampliado verificados conforme ambiente.
- Tokens semânticos reutilizáveis, sem cores arbitrárias nos componentes.
- Métricas comparáveis e evidências de teste; riscos residuais declarados.

## 10. Entregáveis
Diagnóstico, mapa de intenções, arquitetura de informação, tokens, wireframe/protótipo ou código solicitado, matriz de estados, testes e scorecard, decisões assumidas e limitações. Para tarefas simples, entregar apenas o necessário. Para implementação, documentar arquivos alterados e testes reais. Delegar apenas tarefas independentes se houver ferramentas e autorização; coordenador mantém integração e aceite.

## 11. Homologação piloto e governança
Antes de tornar a skill obrigatória em todo o KortexOS, aplicar em Checkout/Comanda. Registrar baseline e proposta no mesmo viewport, com cenários simples, múltiplos profissionais, assinatura, pagamento dividido, falha de rede e permissões distintas. Medir tarefas com operadores quando possível; distinguir testes automatizados, inspeção e observação humana. Calibrar pesos e metas com evidências; não alegar ganhos sem medição. Registrar versão, decisões, regressões e riscos residuais.
