// Desempenho do salão, D-070. As vendas permanecem na data da comanda e as
// reversões na data do estorno. Devolver dinheiro não desfaz uma visita.
const { sumCents } = require('../money');
const { itensNegativos } = require('../EstornoEngine');
const { cascataFinanceira, ticketDoPeriodo, ocupacaoPorProfissionalDia, somarOcupacao } = require('./metricasPeriodo');
const { atendimentosDe, ATENDIDO, FIDELIDADE_JANELA_DIAS, FIDELIDADE_VISITAS } = require('./piloto');
const { addDays, isClosedCommand } = require('./retention');

function computeDesempenhoSalao({ inicio, fim, comandos, comandoItens, estornos, estornoItens, agendamentos, profissionais, empresa, producao }) {
  const noPeriodo = r => r.data >= inicio && r.data <= fim;
  const fechadas = comandos.filter(isClosedCommand);
  const vendas = fechadas.filter(noPeriodo);
  const devolucoes = estornos.filter(noPeriodo);
  const idsVendas = new Set(vendas.map(c => c.id));
  // Ticket da coorte (D-071): estorno de venda de outro período não muda o ticket deste.
  const ticket = ticketDoPeriodo({ comandos: vendas, estornos: devolucoes }, inicio, fim);
  // Cascata financeira (D-101; fonte única na D-105): a mesma da Saúde financeira.
  const cascata = cascataFinanceira({ comandos: vendas, estornos: devolucoes, estornoItens }, inicio, fim);
  const { faturamentoCentavos } = cascata;

  const itens = comandoItens.filter(i => idsVendas.has(i.comando_id))
    .concat(itensNegativos({ estornos: devolucoes, estornoItens, comandoItens }));
  const parteSalaoServicosCentavos = sumCents(itens.filter(i => i.tipo === 'servico'), 'receita_empresa_centavos');
  const produtosUnidades = sumCents(itens.filter(i => i.tipo === 'produto'), 'quantidade');
  const comServico = new Set(comandoItens.filter(i => i.tipo === 'servico').map(i => i.comando_id));
  const comandasServico = fechadas.filter(c => comServico.has(c.id));
  const visitas = atendimentosDe(agendamentos, comandasServico, []);
  const visitasPeriodo = visitas.filter(noPeriodo);
  const clientes = new Set(visitasPeriodo.map(v => v.clienteId));
  const limite = addDays(fim, -FIDELIDADE_JANELA_DIAS);
  const diasPorCliente = new Map();
  for (const v of visitas) {
    if (clientes.has(v.clienteId) && v.data > limite && v.data <= fim) {
      diasPorCliente.set(v.clienteId, (diasPorCliente.get(v.clienteId) || 0) + 1);
    }
  }
  const agendaPeriodo = agendamentos.filter(noPeriodo);
  const atendimentosSemCliente = agendaPeriodo.some(a => !a.cliente_id && ATENDIDO.includes(a.status))
    || comandasServico.some(c => !c.cliente_id && noPeriodo(c));
  const linhasOcupacao = ocupacaoPorProfissionalDia({ ...(producao || { agendamentos, comandos, comandoItens }), profissionais, empresa }, inicio, fim);
  const ocupacao = somarOcupacao(linhasOcupacao);
  const { minutosDisponiveis } = ocupacao;
  // P4 (D-107), experimental: contribuição (parte do salão nas comandas) por hora disponível, no MESMO escopo nos
  // dois lados (I-06): só a parte do salão dos itens de quem teve capacidade no período. A venda de quem não tem
  // escala aparece à parte, fora da conta. Sem capacidade: null com motivo.
  const comCapacidade = new Set(linhasOcupacao.filter(l => l.minutosDisponiveis > 0).map(l => l.profissionalId));
  const parteDoEscopo = sumCents(itens.filter(i => comCapacidade.has(i.profissional_id)), 'receita_empresa_centavos');
  const parteFora = sumCents(itens.filter(i => !comCapacidade.has(i.profissional_id)), 'receita_empresa_centavos');
  const contribuicaoPorHoraDisponivel = {
    experimental: true,
    centavosPorHora: minutosDisponiveis ? Math.round(parteDoEscopo * 60 / minutosDisponiveis) : null,
    parteSalaoNoEscopoCentavos: parteDoEscopo, parteSalaoForaDoEscopoCentavos: parteFora,
    horasDisponiveis: Math.round((minutosDisponiveis / 60) * 10) / 10, profissionaisNoEscopo: comCapacidade.size,
    escalaEstimada: ocupacao.capacidadeHistoricaEstimada,
    motivo: minutosDisponiveis ? null : 'Sem horas disponíveis na escala do período.'
  };
  return {
    inicio, fim, faturamentoCentavos, comandas: ticket.comandas, ticketMedioCentavos: ticket.ticketMedioCentavos,
    estornosVendasAnterioresCentavos: ticket.estornosVendasAnterioresCentavos,
    visitasIdentificadas: visitasPeriodo.length, atendimentosSemCliente, produtosUnidades, ...ocupacao,
    clientesIdentificados: clientes.size, clientesFieis: [...diasPorCliente.values()].filter(n => n >= FIDELIDADE_VISITAS).length,
    parteSalaoServicosCentavos,
    parteSalaoServicosPorHoraCentavos: minutosDisponiveis ? Math.round(parteSalaoServicosCentavos * 60 / minutosDisponiveis) : null,
    contribuicaoPorHoraDisponivel,
    resultadoFinanceiro: {
      faturamentoCentavos, parteSalaoCentavos: cascata.parteSalaoCentavos, comissoesCentavos: cascata.comissoesCentavos, taxasItensCentavos: cascata.taxasItensCentavos,
      custoProdutosVendidosCentavos: cascata.custoProdutosVendidosCentavos, diferencaConciliacaoCentavos: cascata.diferencaConciliacaoCentavos,
      taxaGorjetaEstornadaCentavos: cascata.taxaGorjetaEstornadaCentavos, outraDiferencaCentavos: cascata.outraDiferencaCentavos
    }
  };
}

module.exports = { computeDesempenhoSalao };
