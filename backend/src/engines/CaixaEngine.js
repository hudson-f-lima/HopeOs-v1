// Fechamento/conferência de caixa do dia (somente leitura).
// Função pura: recebe as linhas já escopadas à empresa do req.auth e devolve os
// totais em centavos inteiros. Fonte: o que o RPC checkout_close gravou
// (migrations 002/003/007) — comandos, comando_pagamentos e caixa_movimentos.
// Nada é estimado: campo sem dado gravado é omitido.
// Vendido × recebido (D-146): vendidoCentavos é o total das comandas; totalBrutoCentavos, porForma, estornos e
// saldo só têm dinheiro que entrou ou saiu. Crédito usado e fiado aparecem à parte, em `carteira`.
// Exceção: o recebimento de carteira não grava taxa, então `recebimentosCarteira.taxaCentavos` usa a taxa atual do
// cadastro (D-153). Ela é só informativa e não altera nenhum total.
const { roundCents, sumCents } = require('./money');
const { feeForPayment } = require('./PaymentEngine');
const { ehFormaCarteira, recebidos, partesDaCarteira } = require('./formasInternas');

const FORMA_DINHEIRO = 'dinheiro';
const TIPO_ENTRADA = 'entrada_pagamento';
// Estorno de comanda (D-013, migration 009): linha NEGATIVA no caixa do dia do estorno.
const TIPO_ESTORNO = 'estorno_pagamento';

function addDiasCorridos(data, dias) {
  const d = new Date(`${data}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function buildFechamentoCaixa({ data, comandos = [], pagamentos = [], movimentos = [], formasPagamento = [], contadoDinheiroCentavos } = {}) {
  const doDia = comandos.filter(c => String(c.data) === data && c.status === 'fechado');
  const idsDoDia = new Set(doDia.map(c => c.id));
  const pagsDoDia = pagamentos.filter(p => idsDoDia.has(p.comando_id));
  const formas = new Map(formasPagamento.map(f => [f.code, f]));

  const grupos = new Map();
  for (const p of pagsDoDia) {
    const g = grupos.get(p.forma_code) || { formaCode: p.forma_code, quantidadePagamentos: 0, valorCentavos: 0, taxaCentavos: 0 };
    g.quantidadePagamentos += 1;
    g.valorCentavos += roundCents(p.valor_centavos);
    g.taxaCentavos += roundCents(p.taxa_total_centavos);
    grupos.set(p.forma_code, g);
  }
  const porForma = [...grupos.values()].filter(g => !ehFormaCarteira(g.formaCode))
    .sort((a, b) => b.valorCentavos - a.valorCentavos || String(a.formaCode).localeCompare(String(b.formaCode)))
    .map(g => {
      const forma = formas.get(g.formaCode);
      const linha = { ...g, liquidoEsperadoCentavos: g.valorCentavos - g.taxaCentavos };
      if (forma) {
        linha.label = forma.label;
        // Prazo do cadastro ATUAL da forma (o checkout não guarda o prazo da venda).
        if (Number.isInteger(forma.dias_recebimento) && forma.dias_recebimento >= 0) {
          linha.diasRecebimento = forma.dias_recebimento;
          linha.dataRecebimentoPrevista = addDiasCorridos(data, forma.dias_recebimento);
        }
      }
      return linha;
    });

  // Ledger do caixa: entradas do dia gravadas na mesma transação do checkout.
  const entradas = movimentos.filter(m => String(m.data) === data && m.tipo === TIPO_ENTRADA);
  const ledgerPorForma = new Map();
  for (const m of entradas) ledgerPorForma.set(m.forma_code, (ledgerPorForma.get(m.forma_code) || 0) + roundCents(m.valor_centavos));
  const codigos = new Set([...grupos.keys(), ...ledgerPorForma.keys()]);
  const divergencias = [...codigos]
    .map(code => ({ formaCode: code, pagamentosCentavos: (grupos.get(code) || {}).valorCentavos || 0, caixaMovimentosCentavos: ledgerPorForma.get(code) || 0 }))
    .filter(d => d.pagamentosCentavos !== d.caixaMovimentosCentavos);

  const vendidoCentavos = sumCents(pagsDoDia, 'valor_centavos');
  const totalBrutoCentavos = sumCents(recebidos(pagsDoDia), 'valor_centavos');
  const taxaTotalCentavos = sumCents(pagsDoDia, 'taxa_total_centavos');
  // Estornos lançados neste dia (de comandas deste dia ou de dias anteriores).
  const estornosDoDia = movimentos.filter(m => String(m.data) === data && m.tipo === TIPO_ESTORNO);
  const saidas = recebidos(estornosDoDia);
  const usadoDaCarteira = partesDaCarteira(pagsDoDia);
  const devolvidoNaCarteira = partesDaCarteira(estornosDoDia);
  const estornoPorForma = new Map();
  for (const m of saidas) estornoPorForma.set(m.forma_code, (estornoPorForma.get(m.forma_code) || 0) + roundCents(m.valor_centavos));
  const estornosValor = sumCents(saidas, 'valor_centavos');
  // Dinheiro devolvido ao cliente sai da gaveta no dia do estorno.
  const esperadoDinheiro = (ledgerPorForma.get(FORMA_DINHEIRO) || 0) + (estornoPorForma.get(FORMA_DINHEIRO) || 0);
  const dinheiro = { formaCode: FORMA_DINHEIRO, esperadoCentavos: esperadoDinheiro };
  if (contadoDinheiroCentavos !== undefined && contadoDinheiroCentavos !== null) {
    dinheiro.contadoCentavos = contadoDinheiroCentavos;
    dinheiro.diferencaCentavos = contadoDinheiroCentavos - esperadoDinheiro;
  }

  return {
    data,
    quantidadeComandas: doDia.length,
    vendidoCentavos,
    carteira: {
      creditoUsadoCentavos: usadoDaCarteira.creditoUsadoCentavos,
      fiadoCentavos: usadoDaCarteira.fiadoCentavos,
      estornadoCentavos: devolvidoNaCarteira.totalCentavos
    },
    totalBrutoCentavos,
    taxaTotalCentavos,
    liquidoEsperadoCentavos: totalBrutoCentavos - taxaTotalCentavos,
    gorjetas: {
      brutaCentavos: sumCents(doDia, 'gorjeta_bruta_centavos'),
      liquidaCentavos: sumCents(doDia, 'total_gorjeta_liquida_centavos')
    },
    porForma,
    estornos: {
      quantidadeMovimentos: saidas.length,
      valorCentavos: estornosValor,
      porForma: [...estornoPorForma.entries()].map(([formaCode, valorCentavos]) => ({ formaCode, valorCentavos })).sort((a, b) => a.valorCentavos - b.valorCentavos || String(a.formaCode).localeCompare(String(b.formaCode)))
    },
    saldoDoDiaCentavos: totalBrutoCentavos + estornosValor,
    dinheiro,
    ledger: {
      caixaMovimentosCentavos: sumCents(entradas, 'valor_centavos'),
      consistente: divergencias.length === 0,
      divergencias
    },
    persistido: false
  };
}

// Recebimentos de carteira fora da comanda (D-131, migration 044): crédito avulso e quitação de fiado.
// Não são venda: ficam fora de totalBruto/porForma/cota-parte e aparecem numa seção própria, por forma.
// O que entra em dinheiro vai para a gaveta (esperado); as demais formas só se somam no total recebido.
function resumoRecebimentosCarteira(recebimentos, data, formasPagamento = []) {
  const doDia = recebimentos.filter(r => String(r.data).slice(0, 10) === data);
  const formas = new Map(formasPagamento.map(f => [f.code, f]));
  const porForma = new Map();
  let quitado = 0; let credito = 0;
  for (const r of doDia) {
    const valor = roundCents(Number(r.amount_cents));
    const g = porForma.get(r.forma_code) || { formaCode: r.forma_code, label: formas.get(r.forma_code)?.label || r.forma_code, quantidade: 0, valorCentavos: 0, taxaCentavos: 0 };
    g.quantidade += 1; g.valorCentavos += valor;
    // O troco veio no mesmo pagamento da comanda, que já pagou a taxa fixa.
    g.taxaCentavos += feeForPayment({ valorCentavos: valor }, r.troco ? { taxa_pct: formas.get(r.forma_code)?.taxa_pct } : formas.get(r.forma_code));
    porForma.set(r.forma_code, g);
    quitado += roundCents(Number(r.debt_settled_cents || 0));
    credito += roundCents(Number(r.credit_added_cents || 0));
  }
  const lista = [...porForma.values()].sort((a, b) => b.valorCentavos - a.valorCentavos || String(a.formaCode).localeCompare(String(b.formaCode)));
  return {
    quantidade: doDia.length,
    totalCentavos: lista.reduce((s, g) => s + g.valorCentavos, 0),
    taxaCentavos: lista.reduce((s, g) => s + g.taxaCentavos, 0),
    quitacaoFiadoCentavos: quitado,
    creditoAvulsoCentavos: credito,
    dinheiroCentavos: (porForma.get(FORMA_DINHEIRO) || { valorCentavos: 0 }).valorCentavos,
    porForma: lista
  };
}

// Gaveta do dia com fundo de troco, suprimentos e sangrias (D-017, migration 010).
// Recebe o resultado de buildFechamentoCaixa (sem contado) e devolve o esperado real:
// fundo + vendas em dinheiro − estornos em dinheiro + suprimentos − sangrias + recebimentos de carteira em dinheiro.
function aplicarAjustesCaixa(fechamento, { ajustes = [], fundoTrocoCentavos = 0, contadoDinheiroCentavos, recebimentos = [], formasPagamento = [] } = {}) {
  const doDia = ajustes.filter(a => String(a.data) === fechamento.data);
  const soma = tipo => doDia.filter(a => a.tipo === tipo).reduce((s, a) => s + roundCents(a.valor_centavos), 0);
  const sangrias = soma('sangria');
  const suprimentos = soma('suprimento');
  const vendas = fechamento.dinheiro.esperadoCentavos;
  const recebimentosCarteira = resumoRecebimentosCarteira(recebimentos, fechamento.data, formasPagamento);
  const esperado = fundoTrocoCentavos + vendas + suprimentos - sangrias + recebimentosCarteira.dinheiroCentavos;
  const dinheiro = { formaCode: FORMA_DINHEIRO, vendasCentavos: vendas, esperadoCentavos: esperado };
  if (contadoDinheiroCentavos !== undefined && contadoDinheiroCentavos !== null) {
    dinheiro.contadoCentavos = contadoDinheiroCentavos;
    dinheiro.diferencaCentavos = contadoDinheiroCentavos - esperado;
  }
  return {
    ...fechamento,
    fundoTrocoCentavos,
    ajustes: {
      sangriasCentavos: sangrias,
      suprimentosCentavos: suprimentos,
      itens: doDia.map(a => ({ id: a.id, tipo: a.tipo, valorCentavos: roundCents(a.valor_centavos), motivo: a.motivo, criadoEm: a.created_at || null, autorId: a.actor_id || null })).sort((a, b) => String(a.criadoEm).localeCompare(String(b.criadoEm)))
    },
    recebimentosCarteira,
    dinheiro
  };
}

// Caixa por período (D-088): só leitura. Cada dia é calculado pela mesma conta do fechamento do dia
// (buildFechamentoCaixa + aplicarAjustesCaixa); o período soma os dias. Fechar continua sendo de um dia.
// `fechamentos` = caixa_fechamentos do período; vale o mais recente de cada dia, e ele fica
// "desatualizado" se houve movimento depois (mesma regra de GET /caixa/fechamento).
function resumoCaixaPeriodo({ inicio, fim, comandos = [], pagamentos = [], movimentos = [], formasPagamento = [], ajustes = [], fechamentos = [], recebimentos = [] }) {
  const datas = new Set([...comandos, ...movimentos, ...ajustes, ...fechamentos, ...recebimentos].map(x => String(x.data).slice(0, 10)).filter(d => d >= inicio && d <= fim));
  const ultimoDoDia = new Map();
  for (const f of fechamentos) {
    const d = String(f.data).slice(0, 10);
    const u = ultimoDoDia.get(d);
    if (!u || String(f.created_at || '') >= String(u.created_at || '')) ultimoDoDia.set(d, f);
  }
  const dias = [...datas].sort().map(data => {
    const base = buildFechamentoCaixa({ data, comandos, pagamentos, movimentos, formasPagamento });
    const u = ultimoDoDia.get(data);
    let fechamento = null;
    if (u) {
      const agora = aplicarAjustesCaixa(base, { ajustes, fundoTrocoCentavos: u.fundo_troco_centavos || 0, recebimentos, formasPagamento });
      fechamento = {
        diferencaCentavos: u.diferenca_centavos,
        desatualizado: agora.dinheiro.esperadoCentavos !== u.esperado_dinheiro_centavos || base.totalBrutoCentavos !== u.total_bruto_centavos
      };
    }
    const comAjustes = aplicarAjustesCaixa(base, { ajustes, recebimentos, formasPagamento });
    return {
      data,
      quantidadeComandas: base.quantidadeComandas,
      vendidoCentavos: base.vendidoCentavos,
      creditoUsadoCentavos: base.carteira.creditoUsadoCentavos,
      fiadoCentavos: base.carteira.fiadoCentavos,
      estornadoCarteiraCentavos: base.carteira.estornadoCentavos,
      totalBrutoCentavos: base.totalBrutoCentavos,
      liquidoEsperadoCentavos: base.liquidoEsperadoCentavos,
      estornosCentavos: base.estornos.valorCentavos,
      saldoDoDiaCentavos: base.saldoDoDiaCentavos,
      sangriasCentavos: comAjustes.ajustes.sangriasCentavos,
      suprimentosCentavos: comAjustes.ajustes.suprimentosCentavos,
      recebimentosCarteiraCentavos: comAjustes.recebimentosCarteira.totalCentavos,
      ledgerConsistente: base.ledger.consistente,
      porForma: base.porForma,
      gorjetaBrutaCentavos: base.gorjetas.brutaCentavos,
      taxaTotalCentavos: base.taxaTotalCentavos,
      fechamento
    };
  });
  const soma = campo => dias.reduce((s, d) => s + d[campo], 0);
  const formas = new Map();
  for (const d of dias) for (const p of d.porForma) {
    const g = formas.get(p.formaCode) || { formaCode: p.formaCode, label: p.label, quantidadePagamentos: 0, valorCentavos: 0, taxaCentavos: 0 };
    g.quantidadePagamentos += p.quantidadePagamentos; g.valorCentavos += p.valorCentavos; g.taxaCentavos += p.taxaCentavos;
    formas.set(p.formaCode, g);
  }
  const comVenda = dias.filter(d => d.quantidadeComandas > 0);
  return {
    inicio, fim,
    totais: {
      quantidadeComandas: soma('quantidadeComandas'),
      vendidoCentavos: soma('vendidoCentavos'),
      creditoUsadoCentavos: soma('creditoUsadoCentavos'),
      fiadoCentavos: soma('fiadoCentavos'),
      estornadoCarteiraCentavos: soma('estornadoCarteiraCentavos'),
      totalBrutoCentavos: soma('totalBrutoCentavos'),
      taxaTotalCentavos: soma('taxaTotalCentavos'),
      liquidoEsperadoCentavos: soma('liquidoEsperadoCentavos'),
      gorjetaBrutaCentavos: soma('gorjetaBrutaCentavos'),
      estornosCentavos: soma('estornosCentavos'),
      saldoCentavos: soma('saldoDoDiaCentavos'),
      sangriasCentavos: soma('sangriasCentavos'),
      suprimentosCentavos: soma('suprimentosCentavos'),
      recebimentosCarteiraCentavos: soma('recebimentosCarteiraCentavos'),
      porForma: [...formas.values()].map(g => ({ ...g, liquidoEsperadoCentavos: g.valorCentavos - g.taxaCentavos }))
        .sort((a, b) => b.valorCentavos - a.valorCentavos || String(a.formaCode).localeCompare(String(b.formaCode))),
      diasComVenda: comVenda.length,
      diasComVendaSemFechar: comVenda.filter(d => !d.fechamento).length,
      diasFechadosDesatualizados: dias.filter(d => d.fechamento && d.fechamento.desatualizado).length,
      ledgerConsistente: dias.every(d => d.ledgerConsistente)
    },
    dias: dias.map(({ porForma, gorjetaBrutaCentavos, taxaTotalCentavos, ...d }) => d)
  };
}

module.exports = { buildFechamentoCaixa, aplicarAjustesCaixa, resumoCaixaPeriodo, resumoRecebimentosCarteira, FORMA_DINHEIRO };
