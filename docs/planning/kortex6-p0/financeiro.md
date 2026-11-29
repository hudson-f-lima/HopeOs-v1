# P0 · Auditoria financeira (Blueprint 6.0 E02, E04, E05, E06; seções 10–13, 16, 17, 23, 24)

Branch `ccr-9854814d-ialzxj-p0-financeiro`, commit `480a643`, criado sobre `d3c2847`. Só há testes novos e nenhum cálculo mudou.
Testes: `node --test backend/tests/p0-financeiro-*.test.js` passa **39/39**. São 21 de reconciliação, 11 de extratos e 7 de rotas. 12 estão marcados `[INCONSISTENTE]`.
Fixture: `backend/tests/p0-financeiro-fixture.js`. O ledger é gravado pelos **motores reais** (`previewCheckout` e `calcularEstorno`), com as colunas das RPCs 002 e 009. As contas feitas à mão estão no cabeçalho da fixture.

## 1. Mapa semântico das bases

| Base | Fórmula atual (evidência) | Regime / data | Inclui | Exclui | Permissão | Bate com METRICAS_DASHBOARD? | Teste |
|---|---|---|---|---|---|---|---|
| `financeiro.faturamento_periodo` | Soma de `itens_liquidos` das comandas fechadas na janela, menos `itens_centavos` dos estornos com data na janela (`metricasPeriodo.js:16-24`) | Data da venda e data do estorno, ou seja, "caixa de movimento" | Desconto já abatido, estorno de venda anterior | Gorjeta, assinatura | `painel:financeiro` | Sim | F02, F03 (validado) |
| Faturamento do Cockpit | Mesma função, de 1º do mês até hoje (`cockpit.js:29-52`). A projeção é linear a partir do 7º dia | Idem | Idem | Idem | `painel:financeiro` | Sim | F18 e cockpit-gate |
| Parte do salão / margem do Cockpit | Soma de `receita_empresa` das vendas menos a dos estornos (`metricasPeriodo.js:20`, `cockpit.js:54`) | Idem | Já descontados comissão, taxa dos itens e custo do produto. A taxa da gorjeta devolvida é perda do salão | Assinatura (o uso coberto vale 0 na comanda) | `painel:financeiro` | **Parcial**: o registro diz "antes de despesas" mas não diz que exclui assinatura | F04, F18 |
| Composição (`resultadoFinanceiro`) | faturamento − comissões − `taxa_servico` das vendas − `total_custo_produtos` das vendas − diferença = parte do salão (`desempenhoSalao.js:23-35`) | Idem | A diferença se divide em taxa da gorjeta devolvida e "outra" | — | `painel:financeiro` | Sim | F04, F05, H06 |
| `financeiro.composicao_receita` | Assinatura = líquido de taxa por `pago_em`. Avulso e produtos = itens do mês menos itens estornados no mês (`composicaoReceita.js:96-205`) | **Mistura** caixa (assinatura) com data de venda (comandas) | Assinatura líquida da taxa da forma de pagamento | Taxa da maquininha das comandas | `painel:financeiro` | Sim (o registro já avisa) | F08, F16 |
| `salao.conciliacaoCockpit` | Diferença = (avulso + produtos) − Cockpit. É 0 num banco íntegro | — | — | — | idem | Sim | F08 |
| `financeiro.parte_salao` × cota-parte | `cotaParte.js` soma a `receita_empresa` dos **itens** estornados; o Painel soma a do **cabeçalho** | Mês da venda e mês do estorno | — | Gorjeta, assinatura | `painel:financeiro` | **Diverge**: são 4.256 contra 4.241 | F09 |
| Margem (`margin.js`) | Por serviço, profissional, produto e forma, sobre itens com linhas negativas de estorno | Data da venda e do estorno | — | — | `painel:financeiro` | Fora do registro | F12, F13 |
| Recebíveis (`cashflow.js`) | Pagamento + `dias_recebimento` **atual** da forma. Reembolso entra negativo na mesma regra. Mostra só o que liquida entre hoje e hoje + N | Liquidação prevista | Gorjeta (que é dinheiro de terceiro) | **Cobrança de assinatura**, saldo de caixa, comissão a pagar | `painel:financeiro` | Fora do registro | F14 |
| `FinanceReadModel` | Tudo desde o início, sem período (`FinanceReadModel.js:7`) | — | Repasses = comissão + gorjeta | Comissão de assinatura | `painel:financeiro` (resumo e `/dashboard?visao=painel`) | O registro não cobre | F11, F20 |
| Ganhos (`ganhos.js`, `ganhosLinhas.js`) | Comissão de serviço + comissão de produto + assinatura liberada + gorjeta líquida − estornos (comissão e gorjeta somadas) | Venda no mês da venda; estorno no mês do estorno; assinatura no mês em que é liberada | — | Assinatura prevista (aparece só como "a liberar") | `ganhos:ver` (o profissional vê o próprio) | Fora do registro | X01, X02, F10 |
| Comissão (`CommissionEngine`, `CommissionResolver`) | Por item: `bruto_salao`, `dividido` ou `bruto_staff`, com `Math.round`. Ordem do percentual: override > cargo/categoria > serviço. Percentual e valor ficam gravados no item | Snapshot no item (imutável, 009) | — | — | — | — | X07, X08, F21 |
| `AssinaturaComissaoEngine` | Cada ciclo pago é uma unidade. Regra rateio, tabela ou fixo. É liberada em máx(fim do ciclo + 1, pagamento + prazo da forma) | **Recalcula na leitura** com o plano e a forma **atuais** | — | Uso estornado e uso fora da regra | — | — | F17, F20, F21 |
| Pagamento de comissão (`ComissaoPagamentos`, 010) | Saldo = ganho de todo o histórico − (pagamentos + vales − estornos de pagamento) | Data do lançamento. **`referencia_mes` não é lido** | — | — | `ganhos:ver` / `comissoes:pagar` | — | X04, X05, X06 |
| MRR (`cockpit.recorrencia`) | Soma de `preco_centavos ÷ meses` do plano **atual**, para assinaturas com `podeUsar` (inclui as atrasadas dentro da tolerância) | Fotografia do dia | — | — | `painel:financeiro` | Sim (nominal) | F18 |

## 2. Ponte de reconciliação (fixture, novembro de 2026)

As comandas K1 a K4 estão descritas na fixture. K1 tem pagamento misto, desconto, gorjeta, dois profissionais e um produto. K2 é uma venda de outubro estornada em novembro. K3 é um produto estornado e devolvido ao estoque. K4 tem gorjeta estornada.

```
itens líquidos das vendas do mês                     26.000  (K1 19.000 + K3 2.000 + K4 5.000)
− estornos lançados no mês (inclui venda de out.)  −15.000  (K2 8.000 + K3 2.000 + K4 5.000)
= faturamento                                       11.000
− comissões líquidas de estorno                     −3.766  (9.591 − 5.825)
− taxas dos itens (só das vendas)                     −578  (a taxa da gorjeta, 37, fica de fora: é paga pelo profissional)
− custo dos produtos (só das vendas)                −2.400  (inclui os 800 de K3, que voltou ao estoque)
− diferença conciliatória                              −15  (= taxa da gorjeta devolvida em K4; "outra" = 0)
= parte do salão (Painel)                            4.241
  cota-parte do salão (contador)                     4.256  (+15: soma os itens, não o cabeçalho)
+ assinatura (composição, por pago_em)            +129.700  (fora da parte do salão: ela não tem receita de comanda)
  MRR (fotografia)                                  20.000
gorjetas líquidas (P1 624, P2 839), fora de tudo acima; estorno de gorjeta −485
```

**Onde há risco de dedução dupla (E02/E05):**
1. A parte do salão já está líquida de comissão, taxa e custo. Deduzir de novo dá −2.503 em vez de 4.241 (F05).
2. "Taxas" tem duas bases: 615 no Cockpit e 578 na composição. A diferença de 37 é a taxa da gorjeta. Os 15 da gorjeta devolvida estão **também** na diferença conciliatória, então somar "taxas do Cockpit + diferença" conta 15 duas vezes (F06).
3. A assinatura entra na composição **já líquida de taxa**. Abater de novo a taxa da forma de pagamento duplica.
4. O custo do produto devolvido ao estoque continua deduzido: a parte do salão fica em −800 enquanto o estoque recupera o item (F07).
5. Vale não é despesa. O ganho do mês continua 1.604 depois de vale e pagamento (X04). Se um card de despesas somar `comissao_pagamentos`, conta a comissão duas vezes.

## 3. Inventário das fontes pedidas pelo Blueprint

| Fonte | Estado | Evidência | Precisa de migration? |
|---|---|---|---|
| Pacotes | **Ausente** | Não há tabela. O item da comanda só aceita `servico` ou `produto` (001) | Sim, e uma política de reconhecimento e consumo |
| Taxa cobrada do cliente | **Ausente** | Não há campo. Um acréscimo pago pelo cliente dá `PAYMENT_TOTAL_MISMATCH` (X11) | Sim |
| Despesas fixas e variáveis | **Ausente** | Só existem sangria e suprimento (`caixa_ajustes`) | Sim |
| Tributos | **Ausente** | Há `empresas.cnpj` e `salao_parceiro` (008), sem alíquota | Sim, mais contador |
| Contas a pagar e a receber | **Ausente**. Os recebíveis são só uma projeção dos pagamentos de comanda | `cashflow.js` | Sim |
| Saldo de caixa | **Parcial**: existe a gaveta do dia (fundo, contado, diferença), sem saldo bancário | `CaixaEngine`, 010 | Sim, para o saldo |
| Bônus | **Ausente** | — | Sim |
| Garantia mínima | **Ausente** | — | Sim |
| Descontos autorizados | **Parcial**: o desconto da comanda é rateado e validado, mas não registra quem autorizou nem desconto no repasse | `CheckoutInputResolver.js:121` | Sim, para desconto no repasse |
| Divisão entre vários profissionais | **Parcial**: divide por item, a gorjeta em 70/30 e o rateio da assinatura por uso. Não há dois profissionais no mesmo item | 001 check, X09 | Sim |
| Vigência e snapshot da regra de comissão | **Parcial**: a comanda guarda o snapshot no item. A assinatura é recalculada com o plano e a forma atuais, sem vigência | F21 | Sim (vigência ou snapshot da assinatura) |
| Arredondamento | **Existe**: `Math.round` por item; rateio por maior resto, sem sobra; estorno parcial trunca e a última parcela fecha; MRR arredonda plano a plano | X07 | Não |

## 4. Fixtures pedidas no E10

| Caso | Teste | Estado |
|---|---|---|
| Estorno de venda anterior | F02, F03, X01 | Validado |
| Pagamento misto | F01, F02, F15 | Validado |
| Assinatura paga sem uso | F17 | Validado |
| Divisão provisória de ciclo | F19 | Inconsistente |
| Pacote parcial | X10 (prova de ausência) | Ausente |
| Taxa de gorjeta | F01, F04, F06 | Validado, com inconsistência F06 |
| Diferença conciliatória | F04, F05 | Validado |
| Vale e liquidação parcial | X04, X05, X06 | Validado, com inconsistência X05 |
| Extrato sintético = soma analítica | X01 (comissão bate), X02, X03 | Parcial |
| Isolamento entre empresas | H04 | Validado |
| Recepção sem acesso financeiro | H01, H02, H03 | Validado |

## 5. Inconsistências e riscos

- **ALTO · F09:** a cota-parte do salão (enviada ao contador) difere da parte do salão do Painel sempre que há estorno com gorjeta. Duas verdades para "parte do salão".
- **ALTO · F21:** o resultado de assinatura é recalculado na leitura. Editar o percentual do plano ou a taxa da forma reescreve meses fechados (pool de 3.880 para 4.850; composição de 129.700 para 129.500). Contraria E02 ("não alterar histórico silenciosamente").
- **ALTO · F18 e lacuna de assinatura:** a assinatura tem quatro bases diferentes. MRR 20.000; composição 129.700 pelo `pago_em`; parte do salão 0; recebíveis e caixa 0. `pctDaReceita` = 181,8%, porque divide MRR pelo faturamento de comandas. A cobrança de assinatura **não entra no caixa nem nos recebíveis**.
- **MÉDIO · F19:** um uso de dezembro muda a divisão de novembro por profissional, e a resposta não traz marca de provisório.
- **MÉDIO · X02/X03:** o analítico do contador não tem gorjeta nem assinatura. A linha `estornos` dos ganhos soma comissão e gorjeta. O profissional aparece pelo **nome**, então homônimos se fundem. Por isso sintético = analítico só vale para a comissão.
- **MÉDIO · X05:** `referencia_mes` não é lido. Um pagamento de outubro feito em novembro deixa o "líquido" de novembro em −1.396, e não existe vínculo entre pagamento e extrato.
- **MÉDIO · F06 e F07:** as duas bases de taxas (item 2 da ponte) e o custo de produto devolvido que continua deduzido.
- **MÉDIO · H07:** o banco em memória não grava `taxa_servico`, `taxa_gorjeta`, `total_custo_produtos` nem `desconto` no cabeçalho. Um gate que passe pelo `/checkout/close` em memória vê uma diferença conciliatória que não existe com a RPC.
- **BAIXO · F12/F13:** a margem de produto usa a venda bruta antes do desconto, e depois de um estorno total sobra o valor do desconto. Margem e markup sem base dão 0% em vez de indisponível (D-065). Em `margin.js:47` o nome do profissional cai para a descrição do serviço quando falta; a tela contorna isso.
- **BAIXO · H03/H05:** a recepção vê recebido e taxas no caixa do dia (`caixa:conferir`, por desenho). O id de outro profissional na query de `meus-ganhos` é ignorado sem erro: devolve os próprios dados, não dá 403.
- **Fora dos testes:** a comissão paga em dinheiro não sai da gaveta automaticamente (só por sangria manual). Os recebíveis usam o prazo atual da forma, não o da venda.

## 6. Decisões de reutilização

- **Reutilizar:**
  - `financeiroDoIntervalo` como faturamento;
  - `computeDesempenhoSalao.resultadoFinanceiro` como a cascata da Saúde financeira, que já fecha com a diferença identificada;
  - `computeComposicaoReceita` para as categorias;
  - `computeGanhos` e `computeGanhosLinhas` com `computeSaldoComissao` para os extratos;
  - `unidadesDeComissao` para assinatura;
  - `allocateProportional` para os rateios.
- **Não criar outra fórmula.**
- **O que de fato falta:** uma base de assinatura reconhecida por competência (ou por uso), recebíveis de assinatura, a classificação das taxas por pagador, o vínculo entre pagamento e mês, e um analítico com gorjeta, assinatura e `profissionalId`.

## 7. Contrato reconciliado recomendado para a P1 (card Dinheiro)

1. **Uma série base por dia:** `movimentado` = faturamento de comandas, a mesma conta de `financeiroDoIntervalo`. O realizado acumulado e a meta acumulada (D-094) usam essa série. Pode cair com estorno, e cada ponto traz `estornosVendasAnterioresCentavos`.
2. **Categorias de mesma base, que somam o movimentado:** `avulso`, `produtos` e `estornos` (este separado em "do período" e "de vendas anteriores").
3. **Categorias de outra base, mostradas ao lado e sem somar:**
   - `assinatura_recebida` (por `pago_em`, líquida de taxa);
   - `mrr_nominal`, como fotografia;
   - `pacotes`, `taxas_cobradas` e `ocupação` como `indisponivel`, com o motivo.
   - A ponte é `total_composicao = movimentado + assinatura_recebida + diferença`, devolvida como linhas.
4. **Cada linha traz** `id`, `base` (`movimento` | `caixa_assinatura` | `fotografia`), `regime`, `definicao`, `recorte`, `provisorio` (verdadeiro na atribuição de ciclo aberto) e `disponivel` com `motivo`.
5. **A Saúde financeira (P2)** parte da parte do salão **sem** deduzir de novo comissão, taxa e custo. As taxas são separadas por pagador (salão × gorjeta). A assinatura entra com taxa e comissão próprias, e o caixa nunca é rotulado como lucro.
6. **Antes de expor números de assinatura como histórico,** decidir entre snapshot e vigência da regra de assinatura (migration 029+).

## 8. Exige migration, fornecedor, contador ou decisão do dono

- **Migration 029+ (não autorizada):** pacotes, taxa cobrada do cliente, despesas, tributos, contas a pagar e a receber, saldo bancário, bônus, garantia, desconto no repasse, coexecução no mesmo item, snapshot ou vigência da regra de assinatura, estorno de cobrança de assinatura.
- **Contador ou jurídico:** enquadramento da cota-parte do Salão-Parceiro (inclusive qual das duas parte do salão vale), reconhecimento de assinatura e pacote, tributos.
- **Decisão do dono:**
  - regime da assinatura no Dinheiro (pagamento × competência × uso);
  - se a taxa da gorjeta devolvida é custo do salão;
  - se a recepção deve ver as taxas no caixa;
  - se o custo do produto devolvido deve ser creditado;
  - se o vínculo entre pagamento e mês deve ser obrigatório.
- **Não verificável localmente:** os dados de produção, a RPC real (comparada só pelo texto da 002/009) e o Salão-Parceiro.
