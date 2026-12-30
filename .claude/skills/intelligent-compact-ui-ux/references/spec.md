# Regras de tela do HopeOs

Fonte única das regras de tela: `intelligent-compact-ui-ux` cria com elas, `usabilidade-pwa` revisa contra elas. Mude a regra aqui, nunca nas skills.

## Toque, leitura e acesso
- Alvo abaixo de 44×44 px reprova (`--tap-min` no Business); 48×48 é a meta para tela nova. Meça a área real; alvos não se sobrepõem e nada depende de hover.
- WCAG 2.2 AA: 4,5:1 em texto normal, 3:1 em texto grande e componente. Estado nunca só pela cor.
- Botão real, `<label>` em todo campo, foco visível e em ordem de leitura.
- Em 360 e 390 px, sem rolagem horizontal da página. Respeite safe area, teclado aberto e texto ampliado: barra fixa não cobre conteúdo. Tela usada na recepção ou na gestão também precisa funcionar em 820 e 1280 px, com painéis lado a lado quando ajudar. Sempre nos temas claro e escuro.
- Não mude o layout enquanto a pessoa digita. Editar preserva foco, rolagem e rascunho.

## Hierarquia e interação
- Total, saldo devido, alerta, erro bloqueante, consequência financeira e atribuição profissional nunca ficam escondidos.
- Uma ação principal por estado.
- Edição simples é inline; tarefa contextual abre gaveta; tarefa longa, página; risco pede diálogo de confirmação.

## Matriz de estados
Para microcard, vale a tabela dele.

| Estado | A tela deve |
|---|---|
| Vazio | Dizer o que fazer (no Business, `.empty-state`), nunca área em branco. |
| Carregando | Mostrar esqueleto ou "Carregando…" e nunca zero. Botão com rede fica desabilitado, contra toque duplo. |
| Inválido | Avisar no campo, em português, e manter o que foi digitado. |
| Erro | Dizer no lugar o que houve e o que fazer, em português e com a mensagem do backend, sem código cru, "Error" ou "updated"; em 5xx, o código `X-Request-Id`. Preservar a entrada. |
| Sem internet | Avisar, desabilitar o que precisa de rede e guardar o rascunho. Nunca confirmar pagamento. |
| Resposta incerta | Não dizer que deu certo nem que falhou. Repetir só com a mesma chave de idempotência, ou depois de consultar o servidor; nunca com chave nova. |
| Conflito | Mostrar o que mudou e pedir nova confirmação. |
| Sem permissão | Não mostrar o controle nem fazer a chamada. |
| Depois de concluir | Só após o servidor confirmar: o formulário sai, entra o resumo com os valores do servidor e uma próxima ação. O rascunho do que foi enviado é apagado, outra comanda aberta fica, e o foco vai ao título. |
| Parte falhou depois de concluir | Manter o aviso visível, com reparo que repete só a parte que faltou. |

Sugestão é reversível e valor padrão não autoriza ação.

## Padrões por domínio
### Checkout e comanda
Consumo em uma lista só, com o profissional em cada item. Benefício só quando elegível; gorjeta e desconto separados; saldo que resta sempre explícito. Total e ação principal persistentes. Preservar motores de domínio, permissões, idempotência, concorrência, estoque, comissão, preço cheio e estorno. Prove em: um item, vários profissionais, assinatura, pagamento dividido, falha de rede e cada papel.

Para exceções financeiras, a regra de interface é uma prévia de impacto e uma confirmação gerencial no contexto da mesma comanda, sem trocar a sessão do operador. Não pedir PIN no caminho normal, nem expor ações sem elegibilidade. Ver o [contrato DRAFT vigente](../../../../docs/planning/AUTORIZACAO_GERENCIAL_DRAFT.md) e seus estados; não ativar autorização por decisão visual.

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

### Painel
Agrupar por pergunta de negócio. Todo indicador traz período, unidade e contexto; detalhe sob demanda, métrica crítica sempre visível, sem gráfico decorativo.

### Agenda
Tempo, disponibilidade e exceções visíveis. Data sugerida só em dia e hora em que o salão atende. Grade e cards: regras em `agenda-cards`.

### Formulário
Contexto já preenchido, validação no campo, campo condicional e rascunho; sem passo artificial.

### Gestão
Busca e filtro por intenção. Lote mostra o escopo antes de aplicar; a confirmação é proporcional ao risco.

## Tokens
Os valores vivem no código, não neste arquivo: `:root` de `apps/business/css/app.css` (Business) e de `apps/client/css/agendar.css` (Cliente), nos temas claro e escuro. Leia lá o nome e o valor, porque os nomes mudam de um app para o outro; em código novo, não escreva cor, espaço ou raio direto no componente.

- **Texto de estado:** no Business, `--success`, `--error`, `--warning` e `--info`; no Cliente, `--ok` e `--erro` (não há token de aviso nem de espaço: siga o padrão vizinho). Os `--status-*` servem para ponto, borda e preenchimento, sempre com rótulo: no tema claro não têm contraste para texto.
- **Marca:** cor do salão só entra por `packages/shared/src/brand-theme.js`, que calcula o contraste. Marca nunca altera cor de estado.
- **Proporção 80-15-5:** superfície, hierarquia, ação e estado. Alerta pode exceder.
- **Movimento:** 150 a 250 ms, desligado para quem pede menos movimento.

## Medir antes e depois
Mesmo aparelho, viewport e cenário: toques, campos, altura e rolagem, erros. Separe medição automática, inspeção e observação humana. Meta de espaço nunca justifica esconder dado crítico.
