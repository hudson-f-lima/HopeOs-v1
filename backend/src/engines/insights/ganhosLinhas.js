// Ganhos do profissional por linha (D-095): funções puras, centavos inteiros, sem I/O.
// Reaproveita computeGanhos (uma chamada por mês, em memória, sobre as coleções já lidas uma vez)
// e resumirPagamentos (010). Nada é gravado nem estimado.
// Saldo vigente (D-137, PR 5): SUM(net_cents) do professional_wallet_ledger, lido pela rota e recebido pronto
// (saldoLedgerCentavos). comissao_pagamentos fica só como histórico do mês (linhas de vales e pagamentos).
// Linhas do GANHO (somam o total do mês): serviços, produtos, assinatura liberada, gorjetas e estornos (negativo).
// Linhas do RECEBIDO (reduzem o que falta receber): vales e pagamentos do mês (negativos) e estornos de pagamento.
// Mês de um lançamento (D-106): o `referencia_mes` gravado no pagamento; sem ele (vale, pagamento sem referência),
// o mês da data. O estorno de pagamento segue o mês do pagamento que ele desfaz.
// Estornos de comandas (D-106): comissão e gorjeta em linhas separadas (antes vinham somadas).
// A assinatura PREVISTA não entra em total nenhum: vai à parte, como "a liberar".
const { computeGanhos } = require('./ganhos');
const { resumirPagamentos } = require('../ComissaoPagamentos');

const n = v => Number(v || 0);

const ROTULOS = {
  servicos: 'Serviços (comissão)', produtos: 'Produtos (comissão)', assinatura: 'Assinaturas (liberada)', gorjetas: 'Gorjetas (líquido)',
  estornos: 'Estornos de comandas (comissão)', estornosGorjeta: 'Gorjetas estornadas', vales: 'Vales', pagamentos: 'Pagamentos deste mês', estornoPagamentos: 'Estornos de pagamentos'
};
const GRUPO = { servicos: 'ganho', produtos: 'ganho', assinatura: 'ganho', gorjetas: 'ganho', estornos: 'ganho', estornosGorjeta: 'ganho', vales: 'recebido', pagamentos: 'recebido', estornoPagamentos: 'recebido' };
const ORDEM = Object.keys(ROTULOS);
const CHAVES_GANHO = ORDEM.filter(k => GRUPO[k] === 'ganho');

// 'YYYY-MM' deslocado em `delta` meses (negativo = passado); cruza a virada de ano.
function somarMeses(mes, delta) {
  const [a, m] = String(mes).split('-').map(Number);
  const idx = a * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String(idx % 12 + 1).padStart(2, '0')}`;
}

// Mês a que o lançamento pertence (D-106).
function mesDoLancamento(p, porId) {
  if (p.tipo === 'estorno' && p.estorna_id && porId.has(p.estorna_id)) return mesDoLancamento(porId.get(p.estorna_id), porId);
  const ref = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(p.referencia_mes || '')) ? String(p.referencia_mes) : null;
  return ref || String(p.data).slice(0, 7);
}

// Valores assinados por linha do mês. Pagamento e vale saem como negativos (reduzem); estorno de pagamento, positivo.
function valoresDoMes({ dados, pagamentos, profissionalId, mes }) {
  const g = computeGanhos({ ...dados, profissionalId, mes });
  const porId = new Map(pagamentos.map(p => [p.id, p]));
  const rec = resumirPagamentos(pagamentos.filter(p => mesDoLancamento(p, porId) === mes), profissionalId);
  const valores = {
    servicos: g.comissaoServicosCentavos, produtos: g.comissaoProdutosCentavos, assinatura: g.assinaturaCentavos,
    gorjetas: g.gorjetaLiquidaCentavos, estornos: -g.estornos.comissaoCentavos, estornosGorjeta: -g.estornos.gorjetaCentavos,
    vales: -rec.valesCentavos, pagamentos: -rec.pagamentosCentavos, estornoPagamentos: rec.estornadoCentavos
  };
  for (const k of Object.keys(valores)) valores[k] = valores[k] || 0; // sem −0 na resposta
  const temDados = g.atendimentos > 0 || Object.values(valores).some(v => v !== 0);
  return {
    valores, totalCentavos: g.totalCentavos, recebidoCentavos: rec.recebidoCentavos, temDados,
    assinaturaPrevistaCentavos: g.assinaturaPrevistaCentavos, assinaturaAguardando: g.assinaturaAtendimentosAguardandoPagamento
  };
}

// Variação contra o mês anterior, sobre o valor assinado. Sem mês anterior: null (a tela não mostra seta).
// Anterior zerado: só a diferença em R$ (percentual null: não existe base de comparação).
function variacao(atual, anterior) {
  if (anterior === null || anterior === undefined) return null;
  const delta = n(atual) - n(anterior);
  const percentual = n(anterior) === 0 ? null : Math.round((delta / Math.abs(n(anterior))) * 1000) / 10;
  return { deltaCentavos: delta, percentual, sentido: delta > 0 ? 'alta' : delta < 0 ? 'queda' : 'estavel' };
}

// Serviços sempre aparece; as demais só se houver valor no mês ou no anterior.
function montarLinhas(atual, anterior) {
  return ORDEM.filter(k => k === 'servicos' || atual.valores[k] !== 0 || (anterior && anterior.valores[k] !== 0))
    .map(k => ({ codigo: k, rotulo: ROTULOS[k], grupo: GRUPO[k], valorCentavos: atual.valores[k], anteriorCentavos: anterior ? anterior.valores[k] : null, variacao: anterior ? variacao(atual.valores[k], anterior.valores[k]) : null }));
}

// Etapas simples "Em aberto → Pago": em aberto = saldo a pagar (histórico inteiro; adiantado não é "em aberto");
// pago = o recebido no mês (pagamentos + vales − estornos de pagamento). Nota e Pix não existem aqui.
function etapasDoPagamento({ saldoCentavos, recebidoMesCentavos }) {
  return [
    { codigo: 'aberto', rotulo: 'Em aberto', valorCentavos: Math.max(0, n(saldoCentavos)), atual: n(saldoCentavos) > 0 },
    { codigo: 'pago', rotulo: 'Pago', valorCentavos: n(recebidoMesCentavos), atual: n(saldoCentavos) <= 0 }
  ];
}

// colecoes: as de computeGanhos já filtradas pela empresa (lidas UMA vez); pagamentos: comissao_pagamentos da empresa.
function computeGanhosLinhas({ pagamentos = [], assinatura = null, profissionalId, mes, saldoLedgerCentavos = null, ...colecoes }) {
  const dados = { ...colecoes, assinatura };
  const atual = valoresDoMes({ dados, pagamentos, profissionalId, mes });
  const mesAnterior = somarMeses(mes, -1);
  const ant = valoresDoMes({ dados, pagamentos, profissionalId, mes: mesAnterior });
  const anteriorComDados = ant.temDados ? ant : null;
  // Evolução: total dos 3 meses fechados antes do escolhido, do mais antigo para o mais recente.
  const evolucao = [-3, -2, -1].map(d => {
    const m = somarMeses(mes, d);
    const v = d === -1 ? ant : valoresDoMes({ dados, pagamentos, profissionalId, mes: m });
    return { mes: m, totalCentavos: v.totalCentavos, temDados: v.temDados };
  });
  // Sem ledger lido (fluxo financeiro inativo ou unidade não resolvida): saldo desconhecido, nunca o legado.
  const saldo = { saldoCentavos: saldoLedgerCentavos === null || saldoLedgerCentavos === undefined ? null : n(saldoLedgerCentavos), fonte: 'ledger' };
  return {
    mes,
    totalCentavos: atual.totalCentavos,
    linhas: montarLinhas(atual, anteriorComDados),
    // Ganho do mês − o que já saiu no mês (vales e pagamentos) + estornos de pagamento.
    liquidoCentavos: atual.totalCentavos + atual.valores.vales + atual.valores.pagamentos + atual.valores.estornoPagamentos,
    aLiberar: { assinaturaPrevistaCentavos: atual.assinaturaPrevistaCentavos, atendimentosAguardandoPagamento: atual.assinaturaAguardando },
    anterior: {
      mes: mesAnterior, temDados: ant.temDados, totalCentavos: ant.totalCentavos,
      linhas: montarLinhas(ant, null).map(l => ({ codigo: l.codigo, rotulo: l.rotulo, grupo: l.grupo, valorCentavos: l.valorCentavos }))
    },
    variacaoTotal: anteriorComDados ? variacao(atual.totalCentavos, ant.totalCentavos) : null,
    evolucao,
    saldo,
    etapas: etapasDoPagamento({ saldoCentavos: saldo.saldoCentavos, recebidoMesCentavos: atual.recebidoCentavos })
  };
}

module.exports = { computeGanhosLinhas, somarMeses, variacao, etapasDoPagamento, valoresDoMes, mesDoLancamento, CHAVES_GANHO, ROTULOS };
