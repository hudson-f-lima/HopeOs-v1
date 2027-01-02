# Changelog

## Caixa abre e fecha quando a pessoa quiser

- O caixa vale da abertura ao fechamento: vários turnos no mesmo dia, ou aberto na terça e fechado no sábado. O fundo é o contado ao abrir; ninguém digita fundo ao fechar.
- Com o caixa fechado, comanda, devolução e recebimento não entram. A comanda oferece abrir ali mesmo e continua de onde estava.
- Retirar e Colocar têm motivo pronto e podem ser desfeitos, com registro. Conferir não fecha.
- Se não bater, conta de novo e depois escreve o motivo. A recepção continua sem ver o esperado antes de fechar. Reabrir é só da gestão.
- Se a resposta do fechamento não chegar, a tela diz que não sabe e confere com o mesmo pedido.
- Nada muda até o primeiro caixa ser aberto. Depende da migration 049.

## Agenda: "Trazer para hoje"

- O horário de outro dia, que não fecha a comanda, ganha o botão "Trazer para hoje". Ele remarca para a hora de agora com o mesmo profissional e serviço, a tela vai para o dia de hoje e o aviso oferece Desfazer.
- Valem as regras de sempre da agenda: fora da escala, horário ocupado e exceções perguntam antes, e tudo fica no histórico.
- Se outra pessoa entra no app no meio de uma remarcação, a pergunta e o Desfazer não gravam no nome dela. Vale também para o arraste.
- Não aparece em atendimento com vários serviços, em horário com sinal, em quem já está na cadeira nem para quem não pode editar a agenda.
- Só tela. Sem mudança nas regras da agenda, no servidor ou migration.

## Preço combinado e cortesia na tela da comanda

- Tocar no serviço permite combinar outro preço, para mais ou para menos. Zero entra como cortesia, sem comissão, e o botão diz isso antes de confirmar.
- O item mostra o preço de tabela riscado ao lado do que vale. Um toque volta à tabela. Trocar o serviço, ou o cliente por outro, também volta, e a tela avisa.
- Enquanto a consulta do plano do cliente não responde, o campo do preço espera. Se ela falhar, o preço só abre depois de escolher não usar o plano.
- Quem não foi liberado pelo proprietário vê o preço, sem o campo.
- Em Comandas, o detalhe da venda diz quem combinou o preço ou deu a cortesia. Sem migration.

## Novo agendamento em cartões

- A janela troca seis campos abertos por cartões de Quando, Colaborador, Cliente e Serviço, com o mesmo desenho da comanda. Um botão só: ele diz o que falta ou agenda.
- Cliente escolhido traz o que costuma fazer, o próximo horário e as faltas seguidas. Agendar sem cliente continua possível, por escolha.
- Sem horário escolhido, a tela oferece os três primeiros livres. O botão + deixa de sugerir a próxima meia hora.
- Vários serviços mostram a hora de cada um antes de gravar. Ocupado ou fora da escala aparece antes do toque, e o encaixe fica num botão separado.
- Quando a pessoa escolhida não pode, a tela oferece outra livre na mesma hora e troca só quem não pode, também com vários serviços. Se ninguém pode, ela diz.
- Sem hora escolhida, mostra quem atende antes. No dia sem vaga, a janela Quando mostra quem mais atende.
- Se a resposta se perde, a tela diz que não sabe se gravou e confere na agenda antes de deixar agendar de novo. Resposta atrasada não fecha o agendamento seguinte, e só quem abriu a janela grava. Fechar a janela antes do envio não grava, e a tela diz isso. Combinação ou prévia que chega atrasada não entra em outro pedido.
- A janela de confirmação do app, como "Fora do horário", abre no meio da tela. Antes ficava presa no canto.
- Só tela. Sem mudança nas regras da agenda, no servidor ou migration.

## Assinantes: a busca não perde letra no teclado do celular

- O campo de busca não é mais recriado a cada letra; só a lista e o resumo mudam. Antes, o teclado do celular podia perder ou repetir letras no meio da palavra.
- A forma de pagamento escolhida no cartão do assinante não volta mais para a primeira da lista quando o resumo do mês chega ou a busca muda. Antes, o pagamento podia ser gravado na forma errada, sem aviso.
- Só tela. Sem mudança de conta, servidor ou migration.

## Assinantes: a busca não perde o cursor

- Quando a lista ou o resumo do mês chega depois, o campo em uso continua com o cursor e o texto. Antes, quem digitava rápido perdia as letras seguintes.
- Só tela. Sem mudança de conta, servidor ou migration.

## Carteira: quatro ajustes do teste no celular

- Quando o que entra não é o total, a barra da comanda diz "Recebe agora" e mostra o total. A tela "Comanda fechada" mostra o total da comanda e, embaixo, quanto entrou.
- Fiado só depois que o crédito do cliente na unidade acaba. A tela oferece usar o crédito com um toque, e o servidor recusa o fiado enquanto houver crédito.
- O caixa do dia mostra a taxa do crédito avulso, da quitação e do troco recebidos no cartão, pela taxa atual do cadastro. Nenhum total muda.
- O recibo em Comandas mostra o troco guardado, e o estorno avisa que ele não é desfeito. O extrato do cliente diz quando o crédito foi usado na comanda.
- Sem migration.

## Extrato do colaborador explica cada valor

- O extrato abre no resumo: um total para comissões, gorjetas, estornos, vales e pagamentos, até o saldo. Um toque no grupo mostra os lançamentos dele. O total do grupo é sempre a soma das linhas.
- Cada lançamento diz o serviço, a comanda e, no estorno, o motivo. O estorno aparece como "Corte estornado", e não mais como comissão negativa.
- O período vem inteiro, sem parar em 25 linhas. O que está zerado ou repetido não aparece; regime, garantia e limite de vale ficam em "Detalhes da conta".
- O dia segue São Paulo: lançamento depois das 21h não aparece mais no dia seguinte.
- Sem mudança de cálculo, permissão ou migration.

## Comanda: volta sozinha para a tela de origem

- Depois de fechar, "Nova comanda" dá lugar a "Fechar sem reagendar": um toque volta para a Agenda, no mesmo dia e altura, ou para a lista de Comandas, na venda que acabou de fechar.
- Marcar o retorno também volta sozinho, com "Retorno marcado" e Desfazer na chegada. Sem retorno a oferecer, o botão diz só "Fechar".
- Se a resposta da agenda se perde, a tela não volta sozinha: primeiro a pessoa confere.
- O Desfazer da chegada envia um pedido só, e apenas para quem marcou: se outra pessoa entrou neste navegador, nada é gravado e a tela avisa.
- "Voltar", no alto da comanda, segue a mesma regra. Se a origem se perdeu, como ao recarregar, a volta é para Comandas.
- Só tela. Sem mudança de conta, servidor ou migration.

## Comanda de horário futuro não fecha

- A comanda só fecha no dia do atendimento ou depois, pelo dia do salão. O servidor recusa a conferência e o fechamento de horário de amanhã em diante, e nada é gravado (D-152). Antes, a venda entrava hoje e o horário futuro virava concluído.
- Na Agenda e em Comandas, o horário futuro não oferece fechar e diz o motivo. Sai o "Cobrar adiantado".
- Repetir uma comanda já gravada responde igual. Sem migration.

## Novo agendamento: três erros da janela

- Nome de cliente digitado e não escolhido na lista, ou cliente novo não salvo, não grava mais o horário sem cliente: a janela avisa e continua aberta. Com o campo vazio, agendar sem cliente segue permitido.
- Serviço extra, repetição e cadastro de cliente deixados pela metade não passam para o próximo agendamento.
- Se o cadastro de cliente demora a responder, o cliente novo não entra no lugar de quem já foi escolhido em outro agendamento. A tela avisa.
- O botão + sugere a próxima meia hora, e não a hora cheia que já passou. Depois das 22h30, o horário fica em branco para a pessoa escolher.
- Só tela. Sem migration.

## Agenda recusa data que não existe

- Marcar, remarcar, criar série, atendimento com vários serviços e lista de espera recusam uma data como 30/02 ou fora dos anos 1900 a 2199, com aviso, e nada é gravado. Antes, uns davam "Erro interno" e a série empurrava o início para março.
- Sem mudança de tela e sem migration.

## Comanda: horários do cliente sem repetição

- Sai o quadro que repetia, embaixo dos itens, os horários do cliente no dia. Cada horário entra e sai com o item dele.
- Horário aberto do cliente que não está em nenhum item aparece sozinho, com "Incluir", também quando é um só. Remover um item deixa o horário aberto na agenda. O mesmo serviço já lançado à mão, com a mesma pessoa, vira o do horário, sem cobrar de novo.
- Dois itens com o mesmo serviço e a mesma pessoa mostram a hora.
- Só tela. Sem mudança de conta, servidor ou migration.

## Preço combinado e cortesia por serviço, no servidor

- O fechamento aceita preço combinado ou cortesia em cada serviço. A comissão segue o combinado, e na cortesia o colaborador não recebe comissão.
- O recibo guarda o preço de tabela, o preço cobrado e quem fechou.
- Preço combinado, cortesia e desconto pedem uma permissão nova. Só o proprietário começa com ela e libera por pessoa, inclusive profissional, que muda só as próprias comandas.
- A tela ainda não mostra a opção. Sem migration.

## Comandas em linha do tempo

- As duas listas de dentro de Comandas viram uma: a faixa de dias leva ao que foi recebido, à esquerda, e ao que falta cobrar, à direita. A tela Agenda não muda.
- O que passou da hora sem cobrança nos últimos 7 dias fica no topo, com Cobrar. "Cliente faltou" e "Estornar" saem do detalhe, para quem já tinha a permissão.
- O resumo mostra Recebido líquido e A cobrar, e filtra ao toque.
- Buscar um cliente responde a última vez, a próxima vez e de quantos em quantos dias costuma voltar.
- Sem migration e sem rota nova.

## Comanda: montar e fechar em blocos

- A tela de montar segue o protótipo aprovado: cliente e colaborador lado a lado, itens, pagamento e gorjeta em um botão cada, e o total com o valor recebido. O lápis marca o que muda com um toque, e cada escolha abre uma janela.
- O pagamento já vem em cartão de crédito, com a taxa à vista, e o botão repete o valor e a forma: "Fechar R$ 60,00 no crédito".
- O total é conferido no servidor assim que a comanda fica completa. "Simular" sai da tela; fechar continua sendo um toque, e só do total conferido. Depois de erro, recusa ou preço do plano que mudou, a conferência espera a pessoa.
- Uma busca só acha serviço e produto. Quem fez aparece só entre quem faz o serviço: até 6 pessoas em botões, acima disso por busca. Sem ninguém na comanda, a tela pergunta.
- Trocar o cliente mantém os itens. Se havia horário da agenda, a tela pergunta, a comanda segue sem ele e o horário continua aberto. Saldo usado e valor recebido não passam para o outro cliente.
- Se o total muda depois de informado o valor recebido, a tela pede o valor de novo, para não criar fiado ou crédito por engano.
- O valor recebido vale só para o total em que foi informado, também depois de recarregar. Se a comanda muda, a tela pede a confirmação, mesmo quando o plano ou o crédito zera a conta: a pessoa diz se não entrou nada ou se o dinheiro vira crédito do cliente. Quem nunca informou valor não vê pergunta.
- Comanda guardada com "trocar ou somar" em aberto volta com a pergunta. Trocar o cliente refaz os horários do dia e a cobertura do plano.
- O preço mostrado é o de quem fez; quando depende da pessoa e ela falta, aparece "A confirmar".
- Só tela. As contas, o pedido enviado e o servidor não mudam. Sem migration. Preço combinado, cortesia e gorjeta em percentual ficam para depois.

## Limite de fiado na ficha do cliente

- A gestão define, na aba Conta da ficha, até quanto o cliente pode ficar devendo. Antes, todo cliente nascia com limite zero e nenhuma tela mudava isso: o fiado era sempre recusado.
- Vale para fiado novo, em todas as unidades. Baixar o limite não muda a dívida. Quem mudou, e de quanto para quanto, fica registrado.
- Sem migration.

## Agenda avisa quando a duração bate com outro atendimento

- Esticar a duração por cima do próximo cliente responde "Horário ocupado", e nada muda. Antes, o banco já impedia, mas a tela mostrava "Erro interno".
- Sem mudança de tela e sem migration.

## Estorno: cashback que o cliente já gastou

- Ao estornar uma comanda que gerou cashback, a parte que o cliente já gastou sai do crédito que ele ainda tiver: primeiro cashback a vencer, depois crédito livre.
- Nunca vira fiado e não mexe na gaveta. Sem crédito suficiente, a tela avisa quanto ficou sem cobrir.
- Sem migration.

## Agenda confere se o profissional faz o serviço

- Marcar, trocar o profissional ou o serviço e criar série seguem a mesma regra do fechamento: o servidor recusa serviço que o profissional não faz, e nada é gravado. Antes, o horário entrava e a comanda não fechava.
- Um horário antigo continua podendo mudar de dia ou hora, mesmo que o vínculo tenha saído do cadastro.
- Sem mudança de tela e sem migration.

## Retorno do cliente: resposta perdida não vira segunda reserva

- Se a internet cai depois de o servidor gravar o retorno, a tela confere a agenda do dia e mostra a reserva que ficou. Antes, oferecia outro horário, e o segundo toque reservava de novo para o mesmo cliente.
- "Desfazer" só aparece quando o servidor confirmou a reserva a esta tela. A que foi achada na agenda pode ser de outra pessoa: cancela-se pela Agenda.
- Pedido sem resposta fica avisado na tela e é conferido de novo antes de outro envio, porque pode chegar atrasado. Se a agenda não responde, só resta "Conferir agora".
- Limite: recarregar ou fechar a tela esquece o pedido sem resposta, e dois envios ao mesmo tempo ainda podem reservar dois horários. A garantia completa pede uma chave de repetição na agenda, no servidor.
- Só o app muda. Sem migration e sem mudança no servidor.

## Fiado, troco e estorno: o que faltava

- O estorno de fiado funciona também quando o cliente tem vários fiados e pagou uma parte: abate primeiro o que ele ainda deve e só o que passar disso volta como crédito.
- O troco guardado numa comanda vai até R$ 200. Acima disso, a comanda avisa e não fecha.
- Sem migration.

## Fechamento confere forma, cliente e chave

- O servidor recusa forma de pagamento desativada e cliente que não está no cadastro da empresa, na prévia e no fechamento. Nada é gravado.
- Todo fechamento precisa da chave que impede a mesma comanda de ser gravada duas vezes. O app já envia.
- Sem mudança de tela e sem migration.

## Comandas: recebido líquido e linha completa no histórico

- O resumo do histórico mostra o recebido já sem os estornos ("Recebido líquido"), com o estornado ao lado. O caixa não muda: nele, o estorno continua saindo no dia em que é feito.
- Cada lista guarda a sua data: escolher um dia futuro na agenda não muda mais o histórico.
- A linha do histórico mostra serviço, profissional e forma de pagamento, sem abrir a comanda.
- Só tela. Sem mudança no servidor e sem migration.

## Uma busca só em todo o app

- Cliente, serviço, produto, profissional, assinante, agenda da semana e atalhos da Gestão usam a mesma busca.
- Acha com letra trocada, faltando, sobrando ou invertida, escrito como se fala, em qualquer ordem, por apelido e por pedaço do WhatsApp.
- O que só parece com o digitado vem depois, no grupo "Parecidos, confira".
- Em Assinantes, a busca passa a aceitar o espaço entre nome e sobrenome.
- Tudo roda no aparelho, sobre o que a tela já carregou. Sem migration e sem mudança de permissão.

## Depois de fechar a comanda: resultado simples e retorno em dia aberto

- Fechou, o formulário sai da tela. Fica o valor, a forma, o cliente e o recibo num toque; "Nova comanda" traz o formulário de volta.
- Um bloco só para marcar o retorno, no lugar dos dois de antes: 15, 21 ou 30 dias, com até três horários livres em dias abertos, de quem atendeu, somando os serviços da comanda. Marcar é um toque e dá para desfazer.
- Antes, a data era hoje mais 15 ou 21 dias, sem olhar se o salão abria, e só o primeiro serviço entrava.
- Sem internet, "Simular" espera a conexão, e abrir o app diz que falta internet em vez de "Acesso indisponível".
- Sem migration, sem mudança em cálculo, caixa ou servidor.

## Crédito, fiado e troco no próprio fechamento (D-146)

- A comanda fecha num pedido só, com o dinheiro que entrou separado do crédito usado, do fiado e do troco guardado. Se o saldo ou o limite não dá, nada é gravado.
- Caixa, Comandas e relatórios mostram o vendido e o recebido. Fiado entra no caixa quando é pago.
- O estorno devolve cada parte para onde ela veio: dinheiro, crédito ou dívida.
- Nova permissão "Lançar fiado, crédito e troco", que começa só com a gestão.
- Sem migration.

## Fundação reproduzível e apps modulares (D-112)

- As fontes da PWA do salão e do app Cliente passam para `apps/business/` e `apps/client/`. Os módulos públicos compartilhados ficam em `packages/shared/`.
- O build gera `dist/business`, `dist/client` e `dist/legacy`. A raiz recebe uma projeção gerada para preservar os caminhos do Pages legado. O Blueprint do Render prepara a publicação de `dist/legacy`.
- A raiz do repo ganha instalação reproduzível e gate local com inventário de testes, conferência da projeção e catálogo sintético para finance e product. O smoke `monorepo` cobre a publicação em origens distintas.
- Guias e skills ativas apontam para as fontes canônicas e os novos comandos; handoff e backlog permanecem centralizados em `docs/PROJECT_STATE.md`.
- A alteração é de repositório, sem migration, alteração nos 52 arquivos de engines ou publicação realizada nesta entrega. [Decisão D-112](docs/DECISIONS.md#d-112--m26-fundação-reproduzível-e-transição-modular-dos-apps-sem-migration) · [Handoff](HANDOFF.md)

## Painel do seu jeito (D-109)
- "Personalizar o Painel", abaixo dos cartões: esconder cartões, fixar no topo e voltar ao padrão.
- Fica guardado neste aparelho, para cada pessoa e salão. Trocar de celular ou limpar os dados do navegador volta ao padrão. Nada vai ao servidor.
- "Precisa de você" (onde ficam os alertas urgentes) é sempre o primeiro e não pode ser escondido.
- Esconder um cartão não tira acesso: os atalhos continuam abrindo o detalhe dele.
- Sem migration.
## Alertas num formato único (D-108)
- Os alertas do Cockpit e as oportunidades de hoje passam a sair do servidor num formato único: o que foi visto (números), o período, o impacto em R$ (só para a gestão), a urgência, a confiança, a ação, quem pode agir, até quando vale, o tema que junta repetidos e como saber se deu certo.
- A junção de alertas repetidos passa a ser feita no servidor; a tela usa o tema que vem de lá.
- Nada é executado sozinho: toda ação só leva a pessoa para a tela certa ou abre o WhatsApp pelo clique.
- A tela não muda. Sem migration.
## Ocupação de meses passados com a escala da época (D-107)
- A ocupação de datas passadas (Painel, Cockpit, Desempenho do salão) passa a usar a escala que valia naquela data, reconstruída pelo histórico de trocas de escala que o sistema já grava. Antes, a escala de hoje era aplicada ao passado: trocar a escala mudava a ocupação de meses já fechados.
- O aviso "a escala atual foi aplicada às datas passadas" só aparece quando alguma data é anterior ao histórico de escalas.
- Desempenho do salão: linha experimental com a parte do salão (serviços e produtos) por hora disponível, contando só quem tinha escala; a venda de quem não tinha escala aparece à parte.
- Sem migration.
## Extratos unificados (D-106)
- Na tela de Ganhos, "Ver extrato do mês" lista cada lançamento (comissão de cada serviço e produto, gorjeta de cada comanda, estornos e assinatura liberada). A soma do extrato é o total do mês, e o servidor confere.
- O estorno aparece separado: "Estornos de comandas (comissão)" e "Gorjetas estornadas" (antes vinham somados).
- O pagamento de comissão passa a contar no mês de referência dele: um pagamento de outubro feito em novembro aparece em outubro. Sem referência (como o vale), vale o mês da data. O saldo a pagar não muda.
- O arquivo do contador ganhou a coluna "ID do profissional": dois profissionais com o mesmo nome não se misturam mais.
- Sem migration.
## Saúde financeira do mês (D-105)
- Na folha Dinheiro do Painel, um bloco novo mostra o caminho do faturamento até a contribuição antes de despesas: faturamento das comandas, comissões, taxas pagas pelo salão, custo dos produtos, parte do salão, assinaturas recebidas e comissão das assinaturas.
- A parte do salão é a mesma do Desempenho do salão: nada é descontado duas vezes.
- A assinatura entra pela cobrança paga no mês, com a taxa e a comissão dela. Enquanto o ciclo está aberto, a comissão aparece como "provisório".
- Despesas, tributos e resultado (lucro) aparecem como "indisponível", com o motivo: o sistema não tem cadastro de despesas, e tributos dependem do contador.
- As taxas aparecem separadas por quem paga (salão ou profissional). O dinheiro recebido aparece à parte, com o aviso de que não é lucro.
- Só para a gestão. Carrega quando a folha abre. Sem migration.
## Histórico das metas e dia de corte (D-104, migration 030)
- Toda mudança de meta fica registrada: quem mudou, quando, de quanto para quanto e por quê. O registro não pode ser editado nem apagado.
- Depois do dia de corte (padrão dia 10, configurável pela gestão de 1 a 28), mudar a meta do mês atual exige um motivo.
- A meta revisada mostra a original ("Meta revisada no mês · original R$ X"). Retirar e recolocar a meta não muda a original.
- Na tela de metas, "Histórico das alterações" lista as mudanças do mês e marca a redução feita depois do dia de corte. O profissional vê só o histórico dele.
- As metas que já existiam ganham um registro de base com o valor de hoje. Mudanças anteriores a esta versão não foram registradas e não podem ser recuperadas.
- Só entra em produção no merge.
## Meta de mês fechado não muda mais (D-103)
- Virado o mês, a meta dele fica fixa: o servidor recusa alterar ou remover, e a tela de metas mostra o mês só para leitura, com o aviso "Mês fechado".
- O mês atual e os próximos continuam editáveis.
- Sem migration.
## Dinheiro do mês: realizado contra a meta acumulada (D-102)
- Na folha Dinheiro do Painel, um bloco novo mostra quanto o salão faturou no mês contra quanto já devia ter faturado para bater a meta, com um gráfico de duas linhas: o realizado (linha cheia) e a meta acumulada (tracejada).
- A meta acumulada anda pelos minutos de trabalho de cada dia, pela escala: um dia com mais gente trabalhando pesa mais; domingo fechado não anda.
- Abaixo: o que soma o faturamento (serviços, produtos e estornos) e o que fica ao lado sem somar (assinaturas recebidas, assinaturas ativas, pacotes e taxa do cliente, estes dois "indisponível" com o motivo).
- "Ver dia a dia" abre a tabela de cada dia. "Atualizado às HH:MM" diz a hora da leitura.
- Só para a gestão. Carrega quando a folha abre. Sem migration.
## Uma meta do salão e uma parte do salão (D-101)
- A meta do salão é uma só nas metas, no Cockpit e no ritmo do dia: soma das metas de faturamento e de produtos de toda a equipe, contra tudo o que o salão vendeu (serviços e produtos). Na fixture da P0, as três telas mostram 56,3% (antes 30%, 56,3% e 90.000 de 160.000).
- As metas de cada profissional não mudam: faturamento mede serviços e produtos mede produtos.
- O percentual da meta do salão em meses passados pode ter mudado. A tela de metas avisa.
- A parte do salão do Painel e do Cockpit passa a usar a mesma base da cota-parte do contador (os itens estornados). Na fixture, os dois mostram 4.256 (antes 4.241 no Painel).
- A taxa da gorjeta devolvida em estornos continua visível na conciliação do Desempenho, como linha à parte.
## Correções pequenas da P0 (D-100)
- O log de erro do servidor deixa de gravar o erro inteiro: sem o WhatsApp ou outro valor que o banco repete na mensagem. Fica só o pedido (id, método, rota, status), o código e o nome do erro.
- Cadastro duplicado ou dado fora da regra que o servidor não tratava (erros `23505` e `23514` do banco) agora responde 409 ou 422 com mensagem genérica, em vez de erro interno.
- Ocupação e margem do Painel aceitam até 92 dias, como Comandas e Caixa. Acima disso, o servidor responde 422 "Escolha um período de até 92 dias" (o seletor da tela já limitava a 92).
- O teste de segurança dos textos da tela passou a olhar também título, motivo, botão, quem, rótulo, detalhe e erro. Nenhum texto sem proteção foi encontrado.
- Documento de métricas explica o que cada "ocupação" mede e qual campo usar. Nenhum número mudou.

## Caixa: a recepção conta às cegas (D-099)
- A recepção abre o caixa, conta o dinheiro, digita o valor e fecha sem ver o esperado. Depois de fechar, vê "Conferido: diferença R$ X", com o esperado e o contado gravados.
- O servidor garante isso: sem a gestão do caixa (`painel:financeiro`), a conferência não traz esperado, diferença, totais por forma nem líquido enquanto o dia não foi fechado.
- O caixa por período passa a ser só da gestão. A recepção vê só o caixa de hoje.
- Fechar com diferença exige justificativa (até 500 caracteres), gravada no fechamento.
- A diferença aparece para o gestor em "Precisa de você", com quem fechou, o valor e a justificativa.
## Assinatura: mudar o plano ou a taxa não muda o passado (D-098, migration 029)
- Ao registrar o pagamento de um ciclo, a cobrança guarda a regra de comissão do plano (percentual ou valor fixo) e a taxa da forma de pagamento daquele momento. Editar o plano ou a forma depois só vale para os próximos pagamentos.
- Um ciclo já pago ou já liberado não muda mais de valor, e o saldo a pagar do profissional não sobe por edição do cadastro (E06 da P0, testes F21, F21b e F21c).
- As cobranças pagas antes da 029 recebem o cadastro atual no momento da migração (marcadas `migracao_029`); o valor anterior a uma edição feita antes dela não pode ser recuperado.
- Sem regra gravada, a conta usa o cadastro atual e vem marcada como provisória (`regraProvisoria`), para a tela poder avisar.
- Só entra em produção no merge.
## Ocupação do Painel mais rápida (D-097)
- A ocupação busca as comandas de fora do período numa leitura só, em vez de 30 buscas em sequência. Os números não mudam.
- No Postgres local, o tempo de banco da ocupação do mês caiu de 3,1 s para 75 ms. No banco em memória, a rota caiu de 227 ms para 31 ms.
## Painel abre mais rápido (D-096)
- Na medição local, o Painel ficou pronto em 560 ms para o gestor (antes 1.954 ms) e em 531 ms para a recepção (antes 2.119 ms).
- A conta de "clientes para chamar de volta" e do rebooking ficou muito mais rápida, com o mesmo resultado. Os números da tela não mudam.
- Os cartões Clientes e Precisa de você chegam numa consulta só.
- Se os clientes não carregarem, o cartão Clientes diz o motivo em vez de ficar em "Carregando…".
## Painel mais leve ao abrir (D-093)
- Ao abrir o Painel, só os números dos cartões são buscados. O detalhe de cada folha (margem, recebíveis, cota-parte, pagamentos e repasses, indicadores de clientes) é buscado quando a folha abre. Ele fica guardado até o período mudar ou o Painel recarregar.
- Enquanto carrega, a folha mostra o carregando. Se der erro, a folha diz o motivo e tenta de novo ao reabrir.
- Na medição local, o gestor passou de 13 para 7 consultas ao abrir o Painel, com 37% menos dados.
## Painel: um período para todos os cartões (D-092)
- No topo do Painel há um seletor de período: Hoje, Ontem, Esta semana, Este mês (o padrão), Mês anterior e Personalizado. Os cartões e as folhas passam a seguir esse período, sem recarregar a página.
- As contas que só existem por mês (Cockpit, composição da receita e cota-parte) usam o mês do fim do período e avisam: "Mostrando outubro de 2026 (esta conta é mensal)".
- O que é de hoje continua de hoje e diz isso: Precisa de você, Caixa de hoje, Ritmo de hoje, Oportunidades e quem chamar de volta.
- A ocupação do cartão Agenda e a Margem passam da semana da agenda para o período escolhido (padrão: o mês até hoje), como o Cockpit.
## Painel: ritmo de hoje nas folhas Dinheiro e Caixa (D-094, parte 2)
- Com a meta do mês cadastrada, as folhas Dinheiro e Caixa mostram o "Ritmo de hoje": a meta de hoje, o que já foi feito, o que já está na agenda e quanto falta, numa barra com as duas partes. Por cliente que ainda vem, o valor aparece como estimativa. Há também a lista "Por profissional".
- O cartão Caixa de hoje ganha a linha "Falta R$ ... para a meta de hoje".
- Sem meta, a tela diz "Cadastre a meta do mês" e leva para Metas. A recepção não vê o ritmo.
## Precisa de você numa lista só e Oportunidades de hoje (D-090, parte 2)
- Em Precisa de você, as ações do Painel e o "Decidir agora" viram uma lista única, com o urgente primeiro, o motivo e o botão de cada item. A recepção continua vendo só as ações do Painel.
- Nova seção "Oportunidades de hoje": clientes que vêm hoje com a recompra de um produto vencida e clientes sem horário marcado, com o botão WhatsApp quando há número. O preço e a soma estimada aparecem só para gestão e administração.
- O cartão Precisa de você mostra o total da lista e um resumo ("2 urgentes · 3 oportunidades hoje").
## Painel: de onde veio o dinheiro e ranking da equipe (D-091, parte 2)
- No cartão Dinheiro, uma barra mostra quanto do mês veio de assinatura, serviços avulsos e produtos. Ao abrir, "De onde veio o dinheiro" traz os valores e a porcentagem de cada parte e explica por que a assinatura não soma com a receita do Cockpit.
- Em Equipe, o ranking mostra quanto cada profissional trouxe, com a mesma barra, o ticket médio e se está abaixo, perto ou no alvo (a média dos que mais faturaram no mês anterior). Sem base para o alvo, a tela diz por quê.
- Só gestão e administração veem. A recepção não vê e não consulta.

## Painel em cartões (D-089)
- O Painel virou uma grade de cartões: Precisa de você, Dinheiro, Caixa de hoje, Agenda, Clientes, Equipe, Comandas e estornos e Simulador. Cada cartão mostra o número principal que o Painel já tinha.
- Toque num cartão para abrir o detalhe numa folha que sobe de baixo. Esc, o ✕ ou um toque fora fecham, e você volta ao cartão.
- O botão "Atualizar dashboard" saiu: o Painel se atualiza sozinho ao abrir a aba.
- A recepção vê Precisa de você, Caixa de hoje, Agenda e Clientes.
## Ganhos: total em destaque e uma linha por tipo de ganho (D-095)
- Em Meu mês / Ganhos e comissões: o total do mês aparece grande, com a variação contra o mês anterior (▲/▼ e %).
- A lista "Por linha" mostra serviços, produtos, assinaturas liberadas, gorjetas, estornos, vales e pagamentos, cada uma com a variação. A comissão de assinatura ainda não liberada aparece à parte, em "A liberar".
- Barras dos 3 meses anteriores e as etapas "Em aberto → Pago".
## Ritmo do dia: meta do dia, já na agenda e quanto falta (D-094, parte 1)
- Novo cálculo no servidor, ainda sem tela: com a meta do mês cadastrada, mostra a meta do dia, o que já foi feito, o que já está na agenda e quanto falta (e quanto por cliente que ainda vem). Vale para o salão e para cada profissional com meta. É uma estimativa e só aparece para quem vê o financeiro. Sem meta, diz "Cadastre a meta do mês".
## Painel: composição da receita e ticket contra o alvo, parte de dados (D-091)
- Nova consulta `GET /api/cockpit/composicao?mes=AAAA-MM` (gestão e admin): receita do mês dividida em assinatura, serviços avulsos e produtos, no salão e por profissional, e o ticket médio de cada um contra o alvo (média dos 5 que mais faturaram no mês anterior). Sem base suficiente, o alvo diz por quê. A tela vem depois da reorganização do Painel (D-089).
## Oportunidades de hoje: o servidor já calcula (D-090, parte 1)
- Novo `GET /api/insights/oportunidades`: clientes que vêm hoje e estão com a recompra de um produto vencida (pelo intervalo do próprio cliente ou, na falta, do salão) e clientes atrasados no retorno sem horário marcado, com o WhatsApp para quem pode ver contato. Preço e soma estimada só para quem vê o financeiro. A tela vem depois do novo Painel (D-089).

## Ganhos e Assinantes: escolha de mês com atalhos (D-088)
- Em Metas e ganhos e no Resumo do mês dos Assinantes, escolha "Este mês", "Mês anterior" ou toque em "Escolher mês" e no mês da grade.

## Escala, folga e lembretes com o mesmo seletor de datas (D-088)
- Data especial (folga, férias, bloqueio) e escala em lote: escolha Hoje, Amanhã, Esta semana, Próxima semana, Resto do mês, Próximo mês ou toque no primeiro e no último dia. Dias passados ficam desligados.
- Lembretes: Hoje, Amanhã ou um toque no dia.

## Painel: caixa por período (D-088)
- No Fechamento de caixa, escolha o período como na aba Comandas.
- Com um dia, tudo continua igual: confira a gaveta e feche o caixa.
- Com mais de um dia, a tela vira consulta: totais, formas de pagamento e cada dia com a situação do fechamento (fechado, com diferença, mudou depois ou sem fechar). Para fechar, escolha um dia.

## Painel: comandas e estorno por período (D-088)
- Em "Comandas e estorno", escolha o período como na aba Comandas: Hoje, Ontem, Esta semana, Este mês, Mês anterior ou Personalizado (toque no primeiro e no último dia).
- Com mais de um dia, cada comanda mostra a data.

## Agenda: pergunta antes de recusar (D-087)
- Soltar um card num horário ocupado agora pergunta "Encaixar mesmo assim?". Os dois ficam lado a lado e o encaixe fica no histórico. Antes, só avisava que nada tinha mudado.
- Também pergunta quando outro aparelho ocupou o horário antes e quando a duração passa do horário de trabalho.
- Quem não tem a permissão "Encaixar" vê o motivo, sem botão que daria erro.

## Agenda: segure no espaço vazio e arraste para escolher o horário (D-086)
- Segure um horário livre e arraste para cima ou para baixo: a etiqueta mostra "início–fim (duração)". O trecho para no próximo cliente ou bloqueio.
- Ao soltar, escolha Agendar ou Bloquear. Em Agendar, o horário e a duração já vêm escolhidos. Se quiser, use a duração do serviço.
- O toque curto continua igual.

## Agenda: atendimentos ao mesmo tempo lado a lado (D-085)
- Dois atendimentos no mesmo horário do mesmo profissional agora dividem a largura, em vez de um cobrir o outro.
- Com três ou mais ao mesmo tempo, cada card mostra o horário e as iniciais. Toque para ver tudo.

## "Cliente chegou" pode ser desligado no salão (D-084)
- Em Gestão › Regras da agenda, escolha se a recepção marca a chegada do cliente.
- Desligado, o card e a tela Agora oferecem "Iniciar atendimento" direto, e o aviso de atraso não aparece.
- Corrigido: a recepção e o profissional agora recebem as regras do salão (tolerância de atraso e prazo de cancelamento). Antes, a tela usava sempre o padrão.

## Gestão organizada pelo que você quer fazer (D-083)
- A aba Gestão agora tem 8 grupos: Como o salão funciona, Como a agenda aparece, Clientes que agendam sozinhos, Equipe, O que o salão vende, Clientes, Dinheiro e Primeiros passos.
- A busca continua achando pelos nomes antigos, como "financeiro" e "pessoas e acessos".
- Novo: zoom da grade (compacto, normal, largo) neste aparelho. O passo do arraste mudou para o mesmo lugar: Gestão › Como a agenda aparece. O (i) da agenda tem um atalho para lá.

## Comandas: histórico por período (D-082)
- No histórico de comandas, escolha o período com um toque: Hoje, Ontem, Esta semana, Este mês ou Mês anterior.
- Em "Personalizado", toque no primeiro dia e no último, como no extrato do banco.
- O topo mostra quantas comandas, o total recebido e, se houver, o estornado. A lista vem separada por dia.

## Agenda: alças de cima e de baixo e passo de 10 minutos (D-081)
- Segure a faixa de cima do card para mudar o início (o fim fica onde está); a de baixo muda o fim; o meio arrasta.
- Enquanto arrasta ou estica, uma etiqueta mostra "início–fim (duração)". Esc cancela.
- O passo agora é de 10 minutos. Para trocar neste aparelho: Agenda › (i) › Passo do arraste.

## Agenda: legenda dos ícones e 2 profissionais por vez no celular (D-080)
- Ao tocar no card, o campo "Ícones deste card" explica cada ícone. "Ver todos os ícones" mostra a legenda completa.
- Assinante em dia aparece com estrela amarela. Atendimento pago no caixa mostra um "$" verde no lugar do texto "PAGO".
- No celular, a agenda mostra 2 profissionais por vez, com mais espaço para ler. Deslize para o lado para ver os outros.

## Agenda: horários livres pela duração do serviço também no app (D-079)
- No novo agendamento, a lista de horários livres agora parte de cada espaço livre e anda pela duração do serviço, como no link do cliente. Não aparecem mais horários colados uns nos outros, como 14:20 e 14:30 para um serviço de 30 min.
- Um horário fora da lista ainda pode ser digitado à mão; o sistema confere conflito e escala ao gravar.
- O aviso de faltas diz "1 falta seguida" em vez de "1 faltas seguidas".
## Agenda: arrastar e soltar mais seguro (D-078)
- Dá para arrastar pelo card inteiro. No celular, segure o card por um instante; deslizar continua rolando a agenda.
- Antes de soltar, aparece o horário de início e fim e o profissional. Se o horário estiver ocupado, a tela diz por quem e nada muda.
- Depois de soltar, um aviso traz "Desfazer" por 8 segundos.
- Pelo teclado: Tab até o card, setas para cima e para baixo mudam o horário, para os lados mudam o profissional.
- Segurar o card perto da borda de cima ou de baixo rola a agenda.

## Agenda: card novo com ícones do cliente (D-077)
- O card mostra, sem abrir, se o cliente é assinante (ou está com a assinatura em atraso), se é a primeira visita, se o horário é recorrente, se veio pelo link ou da lista de espera e se tem histórico de faltas.
- A situação (agendado, confirmado, chegou, em atendimento, concluído, faltou) aparece num ícone no canto; a cor do card continua sendo a do serviço, agora em tom suave.
- O atendimento concluído e pago fica acinzentado, com o canto recortado e a marca "PAGO".

## Cockpit: alertas não contam trabalho fora da escala (teste)
- Um teste novo (K07b) garante que atendimentos fora da escala não geram o alerta "profissional saturado" nem escondem horas livres no alerta de gargalo. O comportamento já estava certo; agora ele é verificado. Nada mudou na tela.

## Recorrência: encaixe fora da escala (D-076)
- A série recorrente agora oferece encaixe para as datas fora da escala, como o agendamento avulso, para quem tem a permissão de encaixe.
- Horário já ocupado continua fora da série.

## Cockpit: preenchimento da grade no cartão de ocupação (D-075)
- O cartão "Ocupação realizada" mostra o preenchimento da grade na mesma tela, sem precisar abrir o detalhe.

## Agenda: nada fica fora da grade (D-074)
- A grade do dia cresce até o primeiro e o último atendimento. Um encaixe às 7h ou às 20h30 agora aparece e pode ser tocado.
- Um selo pequeno ao lado do total do dia mostra quantos atendimentos estão fora da escala; tocar leva ao primeiro.

## Painel: um número por indicador (D-071)
- O Painel distingue **ocupação realizada** (minutos de serviços concluídos por minuto de escala) de **preenchimento da grade** (quanto tempo da escala teve atendimento). A produção pode ultrapassar 100%. O detalhe informa minutos sobrepostos, fora da escala e sem horário conhecido.
- O gráfico, a equipe e os horários livres indicam a janela usada. A previsão considera os compromissos futuros. O ticket exibe “Sem comandas válidas” quando falta a base, e uma cortesia válida pode resultar em R$ 0,00.
- Ocupação, faturamento e ticket mostram o mesmo valor no Cockpit e no Desempenho do salão, com o período escrito ao lado.
- Saíram os cards que somavam todo o histórico com o rótulo "no período".
- O ticket médio não cai mais por causa de estorno de venda de outro mês; esse estorno aparece à parte.
- "Desempenho do salão" fica visível sem abrir "Análises".

## Análise de desempenho do salão (D-070)
- O gestor abre **Painel → Análises → Desempenho do salão** para consultar o faturamento, as visitas identificadas, os produtos vendidos, o ticket por comanda, a ocupação e a fidelização no mesmo período.
- O destaque mostra quanto fica para o salão em serviços por hora-profissional disponível. A composição financeira detalha o valor das vendas.

## Agendamento pelo link: horários em sequência (D-069)
- No link, os horários oferecidos começam logo depois de cada atendimento e seguem a duração do serviço (ex.: 09:35, 10:20, 11:05 para um serviço de 45 min), sem buracos entre um cliente e outro.
- Vale para agendar e para remarcar pelo link. A agenda da recepção continua igual.

## Agendamento pelo link: revisar antes de confirmar (D-068)
- Antes de confirmar, o cliente vê até que horas vai o atendimento, a duração, o preço e até quando pode cancelar.
- Se o salão mudar o preço ou a duração enquanto o cliente preenche, o app avisa, mostra os horários de novo e não grava nada até ele revisar.
- Tocar duas vezes em "Agendar" não cria dois horários.

## Documentação revisada de ponta a ponta (D-066)
- O estado do projeto, o guia para agentes de código e o índice foram reescritos a partir do que está de fato em produção (migrations 001–027 aplicadas).
- Nova lista de todas as rotas da API com a permissão de cada uma (`docs/ROTAS.md`, gerada do código).
- Removidos 12 arquivos de planos e checklists das versões antigas; documentos históricos ficam marcados como tal.

## Painel sem número inventado (D-065)
- Saíram o "score" calculado sem base e as frases automáticas como "Operação estável".
- Os indicadores do piloto não mostram mais faixas "de mercado" que nunca foram conferidas: a comparação é com o histórico do próprio salão.

## Cockpit do gestor (D-064)
- No topo do Painel (administração e gestão): faturamento do mês contra a meta e o ritmo, margem real, ocupação por dia da semana, assinaturas (receita mensal, atrasos, cancelamentos), a equipe e um simulador.
- "Decidir agora": o que pede ação, com o porquê e o valor em jogo. O botão leva direto à tela certa (agenda do dia ocioso, assinantes, escala, regras).
- Sem número inventado: o que não tem dado aparece como "—", com o motivo.

## Agendamento pelo link e remarcação sem meio-termo (D-063, migration 027)
- Agendamento pelo link: se o horário for tomado no último instante, não fica mais um cadastro de cliente sem horário; dois pedidos ao mesmo tempo do mesmo número criam um cliente só.
- Remarcação: se outra pessoa mudar o horário enquanto você remarca, o app avisa e nada é gravado (antes podiam ficar dois horários ativos).
- Corrigido: quando a escala mudava durante a gravação, o app mostrava erro interno em vez do aviso "a escala mudou".

## Senha, teto do link público e aviso de cliente parecido (D-062)
- Ao cadastrar um cliente com nome parecido com um já existente, o app avisa e oferece usar o cadastro existente.
- Senha com mais de 72 bytes é recusada com aviso claro, em vez de ser cortada sem avisar.
- O limite diário de agendamentos pelo link conta só os do dia, sem ler o histórico inteiro.
- Testes: gates S04b e P14b; E2E 41/41.

## Novo visual, modo escuro e tela "Agora" do profissional (D-022)
- Visual redesenhado: cores, tipografia (Inter), botões e campos maiores.
- **Modo escuro** automático, conforme o aparelho.
- **Profissional:** a Agenda abre com o atendimento do momento e um único botão para o próximo passo (cliente chegou, iniciar, concluir e abrir comanda), mais os próximos horários do dia.
- Testes: E2E 17/17 (novo: agora).

## Ferramentas de backup e teste de restauração (D-021)
- Ferramentas para exportar o banco e para provar que o arquivo restaura (contagem, ids e totais conferidos).
- **Ainda não há backup automático.** Onde a rotina diária vai rodar depende de decisão do dono (`docs/RUNBOOK_BACKUP.md`).

## Comanda com vários serviços, produtos e profissionais (D-020)
- **Checkout:** o botão "+ Adicionar à comanda" inclui quantos serviços e produtos forem necessários, cada um com o profissional que atendeu ou vendeu, e a quantidade de cada produto. A lista mostra os itens, o subtotal e permite remover.
- As abas "Serviços | Produtos" do checkout, que não funcionavam, foram removidas.
- **Metas e ranking** passam a incluir a venda de produtos: meta de produtos por profissional e ranking por serviços, por produtos ou pelo total.
- Campo de busca: apagar o texto desfaz a escolha.
- Testes: gamificação 14; E2E 16/16 (novo: comanda).

## Metas do mês e ranking (D-019, migration 011)
- **Gestão > Ganhos > Metas do mês:** a gestão define, para cada profissional, a meta de faturamento em serviços e de atendimentos. O progresso aparece em barra e é calculado das comandas fechadas, já descontados os estornos.
- **Ranking do mês:** a gestão vê a classificação com os valores. Uma chave liga o ranking para a equipe, que passa a ver a própria posição e a proporção em relação ao primeiro, sem o valor em reais dos colegas.
- Metas e ranking não alteram comissão, agenda nem distribuição de clientes, e não há prêmio.
- Testes: offline 23 suítes (nova: gamificação 11); SQL gate_011 com 6 blocos; E2E 15/15.

## Aviso de privacidade no primeiro acesso (D-018)
- Quem cria a conta ou entra pela primeira vez lê o aviso de privacidade e toca em "Li e aceito" para continuar. O aceite fica registrado com data e versão.
- Se o aviso mudar de versão, todos aceitam de novo no próximo acesso.
- Vale para a equipe. O agendamento online pelo cliente continua desligado e tem aviso próprio.
- Testes: offline 22 suítes (nova: privacidade 7); E2E 14/14 (roteiro do convite cobre recusa e aceite).

## Pagamento de comissão e fechamento de caixa salvo (D-017, migration 010)
- **Gestão > Ganhos:** saldo a pagar de cada profissional, com registro de **pagamento**, **vale** (adiantamento) e **estorno**. O profissional consulta o próprio saldo. Pagamento não passa do saldo; vale pode.
- **Fechamento de caixa:** fundo de troco, **sangria** e **suprimento** com motivo, e botão **"Fechar caixa do dia"**, que grava o valor contado e a diferença. Movimento depois do fechamento avisa para fechar de novo.
- Tudo é registro imutável com autor: corrige-se lançando o inverso ou fechando de novo.
- **Monitor de produção:** verificação automática a cada 30 minutos (API, login e site), com aviso por e-mail do GitHub em caso de falha.
- Testes: offline 21 suítes (nova: financeiro-ops 14); SQL gate_010 com 10 blocos, controles negativos e rollback; E2E 14/14.

## Ganhos do profissional, exportação para o contador e código de erro (D-016)
- **Gestão > Ganhos:** comissão, gorjeta e estornos do mês, dia a dia. O profissional vê só os seus; admin e gestão escolhem o profissional. O pagamento não é registrado.
- **Dashboard > "Exportar para o contador (CSV)":** uma linha por item vendido no mês e linha negativa por estorno, com a cota-parte do salão e do profissional. Abre no Excel em português. Não substitui a nota fiscal.
- **Código de erro:** toda resposta da API traz `X-Request-Id`; em erro interno o código aparece também no corpo, para informar ao suporte.
- **Erro interno sem detalhe técnico:** falha inesperada mostra texto genérico e o código; o detalhe fica no log do servidor.
- **Correção:** o app não tenta mais carregar a lista de espera para o profissional, e a aba "Espera" some para ele.
- Testes: offline 20 suítes (nova: ganhos 13); E2E 13/13 (novo: ganhos).

## Estorno de comanda, histórico da agenda e agendamento online (D-013, D-014)
- **Estorno de comanda (migration 009):**
  - total ou parcial, pelo botão "Estornar" em "Comandas do dia" no Dashboard (só gestão);
  - devolve estoque e reembolsa pela forma escolhida;
  - os relatórios descontam o estorno no dia e no mês em que ele acontece, então mês fechado não muda.
- **Histórico financeiro imutável no próprio banco:** nada do caixa, das comandas ou do estoque pode ser alterado ou apagado depois de gravado.
- **Histórico de cada horário da agenda:** criado, confirmado, chegou, na cadeira, cancelado, reagendado e concluído, com quem fez. A confirmação prévia do painel do piloto passa a ser medida no período.
- **Agendamento online pelo link do salão** (`agendar.html`), desligado até a configuração e as aprovações.
- Testes:
  - offline 16 suítes (novas: estorno 14, histórico 12, agendamento público 19);
  - SQL: gate_009 11 blocos, concorrência do estorno, controles negativos e rollback 009→007;
  - E2E 12/12.

## Blueprint Beauty & Wellness (D-012)
- Agenda com presença:
  - "Cliente chegou" e "Iniciar atendimento" na folha do horário;
  - quem já chegou não pode ser marcado como falta;
  - atendimento cancelado ou com falta não volta.
- Fechamento de caixa no Dashboard: total por forma de pagamento, taxa, líquido previsto, gorjetas e conferência do dinheiro contado (mostra falta ou sobra).
- Painel do piloto (gestão): taxa de falta, reagendamento no checkout, retorno do cliente novo e confirmação prévia, comparados com a referência de mercado, também por profissional.
- Correções:
  - gorjeta negativa (desconto escondido) e desconto acima do total agora são recusados;
  - a venda fechada depois das 21h de Brasília caía no dia seguinte, e agora a data da comanda é sempre a do servidor no fuso da empresa.
- Cancelamento tardio: com dados reais do banco (horário com segundos), cancelar no próprio dia nunca contava como tardio, e o horário era lido em UTC; agora conta certo, no fuso da empresa (afeta confiabilidade do cliente e o painel do piloto).
- Segurança: cabeçalhos próprios na API (nosniff, X-Frame-Options DENY, no-referrer, CORP same-site, HSTS em produção, sem X-Powered-By) e corpo JSON até 100 KB; CSP e cabeçalhos no site estático (`render.yaml`).
- CI: novo job `e2e-pwa` roda os 10 roteiros de navegador da PWA sob a CSP (falha com erro de console ou violação de CSP).
- Números com largura fixa em todo o app.
- Análise do blueprint e desenhos de estorno e agendamento online em `docs/planning/`.
- Testes: offline 11 suítes verdes (novas: caixa 7, piloto 10; lembretes 8; onda-b 10); 9 E2E sem erro de console.

## Auditoria, segurança e lembretes (D-011)
- Lembretes de confirmação: na Agenda, botão "Lembretes" lista os horários de amanhã (ou do dia escolhido) ainda não confirmados, com a mensagem pronta no WhatsApp do cliente e o botão "Confirmou".
- Segurança: dependências de produção sem vulnerabilidades conhecidas (antes: 1 crítica, 2 altas); CORS passa a comparar a origem exata.
- Agenda: atendimento já pago (concluído) ou reagendado não pode mais virar cancelado/falta.
- Auditoria de estado e benchmark de mercado em `docs/audit/AUDITORIA_E_BENCHMARK_2026-11.md`.
- lembretes-gate 7/7 (com controle negativo); offline 204/204; E2E dos lembretes.

## Produção do banco e trava de migrations (D-010)
- Banco `hopeos-v1` com 001–008 aplicadas pela integração GitHub do Supabase no merge do PR #16; verificação do runbook 12/12.
- `supabase/migrations.lock` + `check_migrations.sh` no CI: migration não autorizada, editada ou apagada reprova o PR, porque o merge na `main` agora executa SQL em produção.

## Onda B (D-009, migration 008)
- Empresa com CNPJ (dígito verificador), razão social e regime de salão-parceiro; relatório mensal de cota-parte (salão × profissionais) no Dashboard da gestão.
- Intervalo de higienização entre atendimentos (0/5/10/15 min), respeitado na sugestão de horários e na trava de agenda do banco.
- Cargos e categorias com herança da comissão: ajuste do profissional → cargo ou categoria → comissão do serviço. Serviços existentes não mudam (`FIXED_SERVICE`).
- Régua de faltas (só alerta): faltas seguidas recentes avisam ao agendar.
- Gestão → Comissões; assistente de configuração com cargos, buffer e dados fiscais.
- migration 008 + rollback; gate_008 com controle negativo; onda-b-gate 9/9; offline 197/197; E2E.

## Assistente de configuração (Onda A, D-008)
- Novo assistente em 6 fases para salão recém-criado: dados, horários, pagamentos, cardápio pronto por nicho, equipe com ajustes por serviço e simulação de atendimento sem gravar no caixa. Retoma de onde parou em qualquer aparelho.
- `GET/PATCH /api/empresa` (antes os dados e horários da empresa só mudavam por SQL) e rotas `/api/onboarding/*`.
- Runbook: o bootstrap do primeiro admin agora cria a empresa e a "Unidade principal" (num banco novo o passo antigo falhava por FK).
- onboarding-gate 9/9; offline 188/188; E2E do assistente.

## Identidade, RBAC e autoria (ADR-005, migration 007) — código pronto, produção pendente
- Migration 007: `app_users` (sincronizado de `auth.users`), `empresa_memberships` com papel fixo, `unidades`, `membership_units`, principal de integração (`integrations`, credenciais só em hash, scopes, auditoria), autoria em comandos/estoque/agenda/clientes, `agendamento_criar` atômico (fecha a corrida de double-booking) e RLS deny-all + revogação de `anon`/`authenticated` em todo `public`. Rollback em `supabase/rollback/007_down.sql`.
- Backend: três mecanismos de autenticação coexistentes (usuário JWT, integração `kxi_…`, legado desligável), RBAC em todas as rotas de negócio, escopo "Próprio" do profissional, autoria injetada pelo servidor, convite por e-mail, recuperação de senha, administração de equipe/unidades/integrações e métricas de adoção.
- CRÍTICO corrigido: dashboard, financeiro, snapshot e insights liam a empresa padrão em vez da empresa do usuário.
- PWA: login, "Defina sua senha" (convite/recuperação), "Esqueci minha senha", seleção de empresa, Gestão > Equipe, UI por papel; token legado continua funcionando.
- Testes: identity-gate 38/38, gate SQL da 007 + teste de concorrência real (com controle negativo) no CI em Postgres 16, E2E Playwright versionados.
- Produção: ver `docs/RUNBOOK_MIGRATION_007.md` (Supabase de produção fora do alcance desta sessão; Render suspenso).

## Agenda — slots-âncora (backend, sem migration)
- Novo `GET /api/agenda/slots?data=&profissionalId=&servicoId=[&duracaoMin=]`: sugere horários livres e marca `ancora`/`recomendado` (encaixes que encostam em abertura, fechamento, almoço ou outro atendimento e deixam a menor sobra inutilizável). Somente leitura; tenant vem de `req.auth`.
- Novo motor puro `backend/src/engines/SlotEngine.js`; aceita os dois formatos de horário existentes (`{seg:{ativo,inicio,fim}}` e `{1:{start,end}}`) e falha fechado sem horário configurado.
- `POST /agenda` passa a gravar a duração com o override do profissional por serviço (`overrides[servicoId].duracao_min`), a mesma regra usada para sugerir os slots.
- `APP_TIMEZONE` (padrão `America/Sao_Paulo`) evita sugerir horário passado e a virada de data UTC.
- Novo gate `schedule-slots-gate.test.js` (18/18) no `test:gate`.
- PWA: chips de encaixe ideal no modal de novo agendamento; prévia e conflito local usam a duração efetiva do backend.
- CI: `.github/workflows/ci.yml` com `npm run test:offline` (141 testes sem banco).
- Fix: acumulado D+N do fluxo de caixa (insights) passou a usar a data-base da curva em vez do relógio do servidor.
- Origem: revisão crítica de uma proposta externa (Gemini "Onda 1 Smart Slots"); schema, RPCs `SECURITY DEFINER` com tenant vindo do cliente e frontend React foram descartados.

## V1.4.2 (parcial)
- Introduzido `req.auth` no middleware de autenticação (empresa_id/user_id/actor_id/role/unit_ids), populado no backend, nunca a partir de claims do cliente.
- Corrigidos 4 pontos sem filtro de tenant (`GET /clientes`, `GET /agenda`, `PATCH /agenda/:id/duracao`, vínculo de agenda em `checkout/close`).
- Bloqueado `unit_id`/`unitId` nos validators de cadastro.
- `SupabaseRepository.insert()` não aceita mais `empresa_id`/`empresaId` do payload; grava sempre `this.empresaId` e falha fechado sem tenant válido.
- Adicionado gate `tenant-boundary-gate.test.js` (12/12) ao `test:gate`.
- `actor_id`, RBAC e tenant por identidade real permanecem BLOQUEADOS — exigem migration 007+ não autorizada.

## V1.4.1
- Implementado middleware de perímetro Bearer com fail-closed.
- Adicionado bootstrap de token e tratamento de erro de autenticação na PWA.
- Adicionados gates automatizados de autenticação.

## V1.4
- Entregues Dashboard Insights, split payment, rebooking, waitlist e melhorias de checkout.
