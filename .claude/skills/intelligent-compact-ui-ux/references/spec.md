# Especificação detalhada — Intelligent Compact UI/UX

Carregar sob demanda quando forem necessários algoritmo de arquitetura, parâmetros, cálculo cromático, padrões detalhados ou protocolo de medição. O contrato obrigatório e os gates resumidos ficam em `../SKILL.md`.

## Arquitetura por intenção
1. Inventariar elementos e associá-los a intenção, frequência, criticidade, dependência e estado.
2. Eliminar duplicações sem retirar contexto necessário à decisão.
3. Agrupar elementos que respondam à mesma pergunta operacional.
4. Classificar visibilidade: essencial permanente; frequente com acesso direto; contextual inline; ocasional sob demanda; complexo com expansão localizada; crítico sempre visível; redundante a eliminar. Criticidade prevalece sobre frequência.
5. Dimensionar módulos por utilidade, não simetria; ordenar leitura e foco.
6. Escolher interação: inline para edição simples, sheet para tarefa contextual, página para tarefa longa, diálogo para confirmação de risco.
7. Manter uma ação primária por estado; exibir total/status quando relevante. Nunca ocultar erro bloqueante ou consequência financeira.
8. Validar viewport pequeno, teclado aberto, texto ampliado, tema escuro e cenários complexos.

## Tokens dimensionais iniciais
| Token | Valor |
|---|---:|
| `space.micro` | 4px |
| `space.inline` | 8px |
| `space.component` | 12px |
| `space.section` | 16px |
| `surface.padding.compact` | 12px |
| `surface.radius` | 16px |
| `control.touch.min` | 48px |
| `typography.caption` | 12px |
| `typography.body` | 14–16px |
| `typography.total` | 28–32px |
| `motion.standard` | 150–250ms |

Valores são defaults ajustáveis, não metas universais. Não reduza área de toque para economizar espaço. Meça toques adicionados por menus/sheets e deixe ações frequentes acessíveis. Evite cartões sem função semântica.

## Tokens cromáticos iniciais
| Token | Claro | Escuro |
|---|---|---|
| `surface.canvas` | `#F5F5F7` | `#09090B` |
| `surface.card` | `#FFFFFF` | `#18181B` |
| `surface.subtle` | `#F4F4F5` | `#27272A` |
| `surface.border` | `#E4E4E7` | `#3F3F46` |
| `text.primary` | `#18181B` | `#FAFAFA` |
| `text.secondary` | `#52525B` | `#A1A1AA` |
| `action.primary` | `#6D28D9` | `#A78BFA` |
| `status.success` | `#15803D` | `#86EFAC` |
| `status.pending` | `#B45309` | `#FCD34D` |
| `status.danger` | `#B91C1C` | `#FCA5A5` |
| `status.info` | `#1D4ED8` | `#93C5FD` |
| `status.neutral` | `#52525B` | `#A1A1AA` |

Paleta inicial não é certificada. Gerar/testar pares foreground, container, on-container, border, pressed, focus e disabled para tema e estado. Resolver transparências sobre superfície efetiva. Tokens de marca podem ser parametrizados; não altere tokens de status por tenant.

## Contraste dinâmico sRGB e white-label
Aceitar apenas cores válidas. Para cada canal sRGB normalizado `c`, linearizar por `c/12.92` se `c <= 0.04045`; caso contrário, `((c+0.055)/1.055)^2.4`. Calcular luminância relativa `L = 0.2126R + 0.7152G + 0.0722B` usando canais linearizados. Contraste = `(LmaisClara+0.05)/(LmaisEscura+0.05)`.

Para `action.primary` opaco, testar preto e branco como `on-primary`; escolher o maior contraste e exigir >=4,5:1. Se fundo, estado ou contexto falhar nos demais critérios, ajustar a cor ou aplicar fallback seguro validado. Verificar limites do controle contra superfícies adjacentes, foco, hover, pressed e temas; contraste de texto não certifica o componente inteiro. Se marca coincidir com cor de estado, diferenciar com rótulo, forma e contexto; nunca comunicar estado só por cor.

## Padrões por domínio — detalhes
### Checkout e comanda
Contexto compacto, consumo unificado, pagamento adaptativo e ação persistente. Catálogo contextual; profissional identificado por item; benefícios elegíveis; gorjeta e desconto separados; saldo residual explícito. Preservar motores de domínio, permissões, idempotência, concorrência, estoque, comissão e estorno. Offline não significa pagamento confirmado. Nunca ocultar total, erro bloqueante ou consequência financeira.

### Microcard: dado de apoio dentro de uma tarefa
Uma linha com nome, valor e no máximo uma ação. O detalhe abre ao tocar.

**Onde vale:** dado que a pessoa não foi procurar, mas que muda a decisão em curso (saldo ou fiado do cliente na comanda, por exemplo).

**Onde não vale:** tela aberta para consultar aquele dado, lista, busca, total a pagar, caixa do dia e indicador do Painel. Ali o zero é resposta: mostre-o ou use o estado vazio com explicação.

| Situação | O que fazer |
|---|---|
| Zero confirmado pelo servidor | Não renderizar, nem deixar espaço vazio. |
| A favor | Uma linha com nome, valor e ação. |
| Em aberto ou pendente | A mesma linha com destaque, antes das outras. O estado vai no texto ("Deve"), não só na cor. |
| Carregando | Nunca tratar como zero. Passando de 1 s, mostrar "Consultando…". |
| Falha ou sem internet | Dizer que não foi possível consultar e oferecer nova tentativa quando ela puder funcionar. Só uma sugestão opcional pode falhar em silêncio. |
| Sem permissão | Não mostrar valor nem zero. |

- **Sem salto:** surgir ou sumir não pode deslocar botão. Ancore onde o crescimento não move alvos (acima do total, na barra fixa) ou reserve a linha durante a consulta.
- **Caminho no zero:** a função continua em lugar fixo. Exemplo: o primeiro crédito é lançado na ficha do cliente, em Conta.
- **Leitor de tela:** região `role="status"` fixa no DOM. Anuncie quando houver algo a apresentar ou falha, não o zero.
- **Limite:** dados do mesmo assunto dividem uma linha. No máximo dois microcards por tela; o restante vai para o detalhe.

**Certo:** `Deve R$ 40,00 · Receber junto`. Cliente sem saldo e sem fiado: nada aparece.
**Errado:** cartão fixo com `Disponível: R$ 0,00`, `Fiado: R$ 0,00` e `Extrato (0)`, ou esconder a linha porque a consulta falhou.

### Dashboard
Agrupar por perguntas de negócio; mostrar período, unidade e contexto de KPI. Detalhe sob demanda, métricas críticas visíveis e sem gráficos decorativos.

### Agenda
Manter contexto temporal, disponibilidade, ações rápidas e exceções visíveis. Editar contextualmente sem perder posição de rolagem.

### Formulário
Preenchimento contextual, validação inline, campos condicionais e rascunho; evitar passos artificiais.

### Gestão
Busca/filtros por intenção, operações em lote com escopo explícito e confirmação proporcional ao risco.

## Métricas comparáveis
Comparar antes/depois no mesmo dispositivo, viewport e cenário. Registrar altura total, distância de rolagem, decisões simultâneas, número de ações/toques, tempo de conclusão, erros, retrabalho e taxa de conclusão. Redução = `(baseline - novo)/baseline`. Tarefas com operadores são preferíveis quando disponíveis; separar medição automatizada, inspeção e observação humana. Não inferir ganho sem evidência.

Checkout simples: metas iniciais de redução de altura de 50–65%, até 3 ações e até 15s somente em cenário pré-preenchido, sem espera externa. Calibrar depois de medir baseline; não sacrificar segurança para atingir a meta.

## Revisão completa
1. Diagnosticar e inventariar funcionalidades.
2. Propor arquitetura e protótipo com estados críticos.
3. Red Team: procurar informação oculta, toques extras, sobreposição, ambiguidade, falhas de teclado/foco, regressão e erros de domínio.
4. Blue Team: corrigir, testar e comparar com baseline.
5. Respeitar orçamento do modo; corrigir primeiro falhas eliminatórias e depois dimensões inferiores. Interromper se bloqueado e registrar pendências. Anotar evidência, cenário e método de cada nota; não pontuar dimensão não validada.

## Piloto HopeOs-v1
Baseline e proposta de Checkout/Comanda devem usar o mesmo viewport e cobrir cenário simples, múltiplos profissionais, assinatura, pagamento dividido, falha de rede e permissões distintas. Medir tarefas com operadores quando possível. Calibrar pesos e metas com evidências; registrar versão, decisões, regressões e riscos residuais antes de tornar o padrão obrigatório em todo o app.


## Estados, ergonomia e aceite completo
- Projetar estados inicial, vazio, carregando, preenchido, selecionado, editando, inválido, pendente, sucesso, erro, offline, sem permissão e conflito quando aplicáveis. Dar feedback imediato e indicar processamento; preservar entradas e permitir recuperação. Sugestões contextuais devem ser reversíveis; seleção não equivale a sucesso e defaults não autorizam ações.
- Não mudar layout durante digitação sem necessidade. Barras persistentes não podem sobrepor conteúdo; reduzir navegação global só com saída segura. Em telas largas, usar painéis complementares; dados podem ter rolagem localizada quando necessária.
- Verificar contraste, toque, teclado, leitor de tela e texto ampliado conforme ambiente; testar fluxos simples/complexos e estados aplicáveis. Preservar funcionalidades, permissões e regras na fonte de verdade. Usar tokens semânticos reutilizáveis, sem cores arbitrárias nos componentes.
- Scorecard: notas de 0 a 10; 0 ausente, 5 parcial, 8 adequado com evidência, 10 excelente validado. A dimensão de 5% cobre responsividade **e desempenho**. Sem evidência, marcar não avaliado e não declarar nota final completa. Falha crítica de integridade, segurança, RLS/isolamento, permissão ou acessibilidade obrigatória bloqueia aprovação independentemente da nota.
- Entregáveis proporcionais: diagnóstico, mapa de intenções, arquitetura da informação, tokens, wireframe/protótipo ou código solicitado, matriz de estados, testes/scorecard, decisões e limitações; implementação registra arquivos alterados e testes reais.
