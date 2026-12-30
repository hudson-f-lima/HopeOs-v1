# Autorização gerencial por exceção — DRAFT ONLY
**Owner 30/12 05h49–05h52 BRT · issue #344.** Minimalismo atômico, confiança P0, autonomia no caminho feliz. Aprovação do desenho e de preparar migrations se necessárias; não altera o RBAC nem autoriza aplicar SQL real neste documento. Baseline 25cce104.

## Contrato
- **Operação normal:** agendar, montar/editar rascunho ainda não pago, receber e fechar nos limites efetivos do operador. Não pedir PIN em ações sem efeito sensível. Ação vedada não ganha acesso por este fluxo.
- **Exceção:** estornar comanda, corrigir venda paga, reabrir caixa fechado e sangria sensível precisam da autorização gerencial. Operador prepara e não executa sozinho. Gerente confirma impacto; quem já está logado como gerente também confirma a exceção. O PIN é pessoal, independente do login e não muda a sessão do operador.
- **Alçada:** gerente efetivo da empresa/unidade com permissão da ação, acesso ativo e regra de próprio dinheiro preservada. O proprietário tem hoje acesso por padrão; decisão sobre autorizar proprietário sem ser gerente está pendente. Até isso ser resolvido não promover alteração de permissões.
- **Vínculo:** a confirmação vale para a intenção e os valores/itens/versão apresentados. Expira rapidamente, não é acesso geral, não serve para outra empresa/unidade/caixa/item/operador. Mudança do conteúdo, revogação, perda de identidade ou ciclo do caixa exige nova confirmação. Repetição de uma operação já confirmada retorna o resultado original, sem nova movimentação. Nenhuma decisão financeira offline.
- **Segurança:** reaproveitar identidade Supabase e RBAC atuais, não criar autenticação concorrente, não expor PIN em URL, log, cache, front, relatório, telemetria ou exportação. PIN individual com armazenamento protegido, política de tentativas e revogação; nenhuma credencial legível ou compartilhada. NFC comum só identificação auxiliar, nunca prova isolada. Passkey/biometria no dispositivo do gerente como evolução opcional, não requisito V1 nem nova compra.
- **Auditoria:** preservar operador solicitante, aprovador, ação, escopo, motivo, momento, item, antes/depois, ID de operação, resultado; sem registrar credencial. Não permitir autorização para alterar registro original/ledger ou contornar guardas já existentes. PIN não supera regra de integridade, permissão, período, limites ou saldo.
- **Correção ≠ estorno:** consulta e edição de proposta não alteram fatos. Corrigir paga: somente caixa original aberto e ciclo comprovado; aplicar diferença compensatória em transação, sem nova cobrança integral. Estorno: item/quantidade e destino financeiro explicitamente selecionados, eventual crédito ou devolução, comissão e estoque quando aplicáveis, conforme contrato aprovado; sem política financeira nova por inferência.
- **UX:** no card pago, Consultar/ Corrigir/ Estornar quando elegível; tocar abre folha existente. Exceção tem prévia sintética de cliente/colaborador/caixa/estoque, motivo, PIN protegido e uma confirmação. Sem logout, sem modal para editar rascunho normal. Sem autorização mostra bloqueio. Após sucesso, retomar mesma posição na agenda e revalidar telas afetadas.

## Trabalho mínimo em fatias
| Fatia | Arquivos/contrato | Prova exigida |
|---|---|---|
| A · consulta zero SQL | #344, routes/index.js, agenda.js, comandas.js, vínculo 046; reutilizar histórico e RBAC | Data venda≠agenda, grupo, falta de vínculo, retorno à posição, nenhum efeito financeiro. Independente de B/C |
| B · prova de autorização | auth/rbac.js, auth/permissoes.js, auth/provider.js, middleware e rotas de caixa/estorno atuais; inventariar armazenamento/limites antes de optar por schema | Fixture operador/gerente, confirmação específica, recusa fora da alçada, segredo ausente de logs e respostas. Se nenhum mecanismo de credencial e auditoria existentes atender integralmente, preparar migration aditiva numerada só após 048 e demais dependências; política de promoção e backup conforme AGENTS.md |
| C · caixa efetivo e correção/estorno | #343→#238→#312 real, 046, EstornoEngine, D-137, carteira e estoque #336, assinatura #333 | Composição PG17, perda de resposta, autorização revogada, duas telas, ciclo fechado, efeito único e conciliação. Não promover correção enquanto contrato de delta e destinos financeiros não homologado |
| D · interface | agenda.js, comandas.js, checkout.js, caixa.js, estorno.js, permissões UI; componentes existentes | Roteiro E2E em 390×844 e desktop; PIN só no caminho excepcional; teclado, contraste, foco, acessibilidade e recuperação. Nenhuma credencial persistida client-side |

## Cenários de aceite do agente (reusar gate de cada domínio, sem criar gate global)
1. Recepção remove item não recebido no rascunho; nenhuma autorização extra nem ledger.
2. Recepção solicita estorno, gerente não confirma: zero mutação; após confirmar, um único efeito com autoria dupla.
3. Gerente de outra unidade, revogado, sem alçada ou operação de próprio dinheiro proibida: recusar mesmo se PIN correto.
4. Se itens/totais/ciclo/operador mudarem após confirmação, nova aprovação; se resposta perder, conciliar com mesma intenção no servidor.
5. Sem conexão, não aprovar nem afirmar estorno/reabertura; preservar proposta recuperável. Se sessão troca, descartar autorização e reler.
6. Estorno parcial/total, devolução em dinheiro/conta corrente, débito profissional/absorção pelo salão, produto com baixa histórica ou consumido, uso de assinatura/pacote e fiado: só caminhos autorizados; provar que os efeitos não excedem o original nem duplicam.
7. Corrigir serviço R$100 para R$120: delta R$20 quando confirmado, sem segunda venda do agendamento. Só uma ação principal; nenhum PIN em consulta.

**Fontes do benchmark:** Shopify POS [permissões](https://help.shopify.com/en/manual/your-account/users/roles/permissions/pos-permissions), Toast [autorização e relatório](https://support.toasttab.com/en/article/Using-the-Sales-Exception-Report-to-Identify-Voided-Payments-and-Items-for-Re-Opened-Checks), Square [PIN individual](https://squareup.com/help/us/en/article/8357-require-passcodes-at-point-of-sale), Oracle [credenciais de autorização](https://docs.oracle.com/en/industries/food-beverage/simphony/19.7/simcg/c_peripherals_fingerprint_scanning.htm), [Web NFC](https://developer.chrome.com/docs/capabilities/nfc). Referências de processo, não certificação do HopeOs.

## Estado
SPEC de produto, não prova de engenharia. Sem código, DDL, segredo, alteração de autorização real, custos, deploy ou efeito financeiro. Testes do produto/política e revisão cruzada independente ainda pendentes. Reutilizar a fila existente #344, sem segundo motor ou worker.
