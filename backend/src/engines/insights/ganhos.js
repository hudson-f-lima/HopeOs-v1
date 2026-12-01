// Ganhos do profissional no mês e linhas de serviços prestados para o contador.
// Funções puras sobre o que o checkout gravou (comando_itens, comando_gorjetas) e os
// estornos (D-013). Nada é estimado e nada é gravado: o PAGAMENTO da comissão (vale,
// adiantamento, fechamento) não existe — exige migration (docs/planning/INTEGRACOES_FUTURAS.md).
// Estorno entra no mês DO ESTORNO, igual à cota-parte: o mês já fechado não muda.
const n = v => Number(v || 0);

// assinatura (opcional, D-044): { planos, assinaturas, cobrancas, usos, usosEstornos } — a comissão dos
// atendimentos cobertos por plano (rateio, tabela ou fixo) entra no ganho do mês.
function computeGanhos({ comandos = [], comandoItens = [], gorjetas = [], estornos = [], estornoItens = [], estornoGorjetas = [], profissionalId, mes, assinatura = null }) {
  const dataDaComanda = new Map(comandos.filter(c => String(c.data).startsWith(mes)).map(c => [c.id, String(c.data)]));
  const dias = new Map();
  const dia = data => {
    if (!dias.has(data)) dias.set(data, { data, atendimentos: 0, comissaoCentavos: 0, gorjetaCentavos: 0 });
    return dias.get(data);
  };
  const r = { mes, profissionalId, atendimentos: 0, valorServicosCentavos: 0, comissaoCentavos: 0, comissaoServicosCentavos: 0, comissaoProdutosCentavos: 0, gorjetaLiquidaCentavos: 0, estornos: { quantidade: 0, comissaoCentavos: 0, gorjetaCentavos: 0 } };

  for (const item of comandoItens) {
    const data = dataDaComanda.get(item.comando_id);
    if (!data || item.profissional_id !== profissionalId) continue;
    if (item.tipo === 'servico') { r.atendimentos += n(item.quantidade) || 1; r.valorServicosCentavos += n(item.valor_liquido_centavos); dia(data).atendimentos += n(item.quantidade) || 1; }
    r.comissaoCentavos += n(item.comissao_centavos);
    // D-095: comissão de produto é separável pelo tipo do item (comando_itens.tipo); o resto é serviço.
    if (item.tipo === 'produto') r.comissaoProdutosCentavos += n(item.comissao_centavos); else r.comissaoServicosCentavos += n(item.comissao_centavos);
    dia(data).comissaoCentavos += n(item.comissao_centavos);
  }
  for (const g of gorjetas) {
    const data = dataDaComanda.get(g.comando_id);
    if (!data || g.profissional_id !== profissionalId) continue;
    r.gorjetaLiquidaCentavos += n(g.valor_liquido_centavos);
    dia(data).gorjetaCentavos += n(g.valor_liquido_centavos);
  }

  const dataDoEstorno = new Map(estornos.filter(e => String(e.data).startsWith(mes)).map(e => [e.id, String(e.data)]));
  const itemOriginal = new Map(comandoItens.map(i => [i.id, i]));
  const estornosDoProf = new Set();
  for (const ei of estornoItens) {
    const data = dataDoEstorno.get(ei.estorno_id);
    const original = itemOriginal.get(ei.comando_item_id);
    if (!data || !original || original.profissional_id !== profissionalId) continue;
    estornosDoProf.add(ei.estorno_id);
    r.estornos.comissaoCentavos += n(ei.comissao_centavos);
    dia(data).comissaoCentavos -= n(ei.comissao_centavos);
  }
  for (const eg of estornoGorjetas) {
    const data = dataDoEstorno.get(eg.estorno_id);
    if (!data || eg.profissional_id !== profissionalId) continue;
    estornosDoProf.add(eg.estorno_id);
    r.estornos.gorjetaCentavos += n(eg.valor_liquido_centavos);
    dia(data).gorjetaCentavos -= n(eg.valor_liquido_centavos);
  }
  r.estornos.quantidade = estornosDoProf.size;
  // Assinatura (D-045): só a comissão LIBERADA (ciclo vencido e dinheiro recebido) entra no ganho
  // e no saldo; a prevista e os atendimentos de ciclo ainda não pago vêm só para mostrar.
  r.assinaturaCentavos = 0; r.assinaturaPrevistaCentavos = 0; r.assinaturaAtendimentosAguardandoPagamento = 0;
  if (assinatura) {
    const { comissaoDoProfissional } = require('../AssinaturaComissaoEngine');
    const a = comissaoDoProfissional({ ...assinatura, comandoItens, mes, profissionalId });
    r.assinaturaCentavos = a.liberadaCentavos; r.assinaturaPrevistaCentavos = a.previstaCentavos; r.assinaturaAtendimentosAguardandoPagamento = a.atendimentosAguardandoPagamento;
  }
  r.totalCentavos = r.comissaoCentavos + r.assinaturaCentavos + r.gorjetaLiquidaCentavos - r.estornos.comissaoCentavos - r.estornos.gorjetaCentavos;
  r.porDia = [...dias.values()].sort((a, b) => a.data.localeCompare(b.data));
  return r;
}

// Uma linha por item vendido no mês e uma linha NEGATIVA por item estornado no mês.
// Sem dado de cliente (minimização de PII): o contador recebe valores, não pessoas.
function listServicosPrestados({ comandos = [], comandoItens = [], profissionais = [], estornos = [], estornoItens = [], mes }) {
  const dataDaComanda = new Map(comandos.filter(c => String(c.data).startsWith(mes)).map(c => [c.id, String(c.data)]));
  const nome = new Map(profissionais.map(p => [p.id, p.nome]));
  const linhas = [];
  for (const item of comandoItens) {
    const data = dataDaComanda.get(item.comando_id);
    if (!data) continue;
    linhas.push({ data, lancamento: 'venda', comandaId: item.comando_id, tipo: item.tipo, descricao: item.descricao || '', profissionalId: item.profissional_id || null, profissional: item.profissional_id ? (nome.get(item.profissional_id) || 'Profissional removido') : '', quantidade: n(item.quantidade) || 1, valorCentavos: n(item.valor_liquido_centavos), cotaParteProfissionalCentavos: n(item.comissao_centavos), cotaParteSalaoCentavos: n(item.receita_empresa_centavos) });
  }
  const estornoPorId = new Map(estornos.filter(e => String(e.data).startsWith(mes)).map(e => [e.id, e]));
  const itemOriginal = new Map(comandoItens.map(i => [i.id, i]));
  for (const ei of estornoItens) {
    const estorno = estornoPorId.get(ei.estorno_id);
    if (!estorno) continue;
    const o = itemOriginal.get(ei.comando_item_id) || {};
    linhas.push({ data: String(estorno.data), lancamento: 'estorno', comandaId: estorno.comando_id || o.comando_id || '', tipo: o.tipo || '', descricao: o.descricao || '', profissionalId: o.profissional_id || null, profissional: o.profissional_id ? (nome.get(o.profissional_id) || 'Profissional removido') : '', quantidade: -(n(ei.quantidade) || 0), valorCentavos: -n(ei.valor_liquido_centavos), cotaParteProfissionalCentavos: -n(ei.comissao_centavos), cotaParteSalaoCentavos: -n(ei.receita_empresa_centavos) });
  }
  linhas.sort((a, b) => a.data.localeCompare(b.data) || a.comandaId.localeCompare(b.comandaId));
  const soma = k => linhas.reduce((s, l) => s + l[k], 0);
  return { mes, linhas, totais: { valorCentavos: soma('valorCentavos'), cotaParteProfissionalCentavos: soma('cotaParteProfissionalCentavos'), cotaParteSalaoCentavos: soma('cotaParteSalaoCentavos') } };
}

// Extrato analítico do profissional no mês (D-106): uma linha por lançamento que compõe o ganho de
// computeGanhos, com o id do profissional. A soma das linhas é o total do mês (o gate prova):
//   comissão de cada item vendido (+) e estornado (−), gorjeta líquida de cada comanda (+) e estornada (−),
//   comissão de assinatura liberada no mês, por ciclo (+). A prevista não entra (como no total).
function extratoDoProfissional({ comandos = [], comandoItens = [], gorjetas = [], estornos = [], estornoItens = [], estornoGorjetas = [], profissionalId, mes, assinatura = null }) {
  const dataDaComanda = new Map(comandos.filter(c => String(c.data).startsWith(mes)).map(c => [c.id, String(c.data)]));
  const dataDoEstorno = new Map(estornos.filter(e => String(e.data).startsWith(mes)).map(e => [e.id, e]));
  const itemOriginal = new Map(comandoItens.map(i => [i.id, i]));
  const linhas = [];
  const push = (data, lancamento, tipo, comandaId, descricao, valor) => linhas.push({ data, lancamento, tipo, comandaId: comandaId || '', descricao: descricao || '', profissionalId, valorCentavos: valor });
  for (const i of comandoItens) {
    const data = dataDaComanda.get(i.comando_id);
    if (data && i.profissional_id === profissionalId) push(data, 'venda', i.tipo === 'produto' ? 'produto' : 'servico', i.comando_id, i.descricao, n(i.comissao_centavos));
  }
  for (const g of gorjetas) {
    const data = dataDaComanda.get(g.comando_id);
    if (data && g.profissional_id === profissionalId) push(data, 'venda', 'gorjeta', g.comando_id, 'Gorjeta (líquida)', n(g.valor_liquido_centavos));
  }
  for (const ei of estornoItens) {
    const e = dataDoEstorno.get(ei.estorno_id);
    const o = itemOriginal.get(ei.comando_item_id);
    if (e && o && o.profissional_id === profissionalId) push(String(e.data), 'estorno', o.tipo === 'produto' ? 'produto' : 'servico', e.comando_id || o.comando_id, o.descricao, -n(ei.comissao_centavos));
  }
  for (const eg of estornoGorjetas) {
    const e = dataDoEstorno.get(eg.estorno_id);
    if (e && eg.profissional_id === profissionalId) push(String(e.data), 'estorno', 'gorjeta', e.comando_id, 'Gorjeta estornada', -n(eg.valor_liquido_centavos));
  }
  if (assinatura) {
    const { unidadesDeComissao } = require('../AssinaturaComissaoEngine');
    for (const u of unidadesDeComissao({ ...assinatura, comandoItens })) {
      if (u.estado !== 'liberada' || !String(u.liberaEm).startsWith(mes)) continue;
      const p = u.profissionais.find(x => x.profissionalId === profissionalId);
      if (p && p.comissaoCentavos) push(String(u.liberaEm), 'liberacao', 'assinatura', '', `Assinatura ${u.planoNome || ''} (ciclo ${u.cicloInicio} a ${u.cicloFim})`.replace('  ', ' '), p.comissaoCentavos);
    }
  }
  const ordemTipo = { servico: 0, produto: 1, gorjeta: 2, assinatura: 3 };
  linhas.sort((a, b) => a.data.localeCompare(b.data) || a.comandaId.localeCompare(b.comandaId) || ordemTipo[a.tipo] - ordemTipo[b.tipo] || a.lancamento.localeCompare(b.lancamento));
  return { mes, profissionalId, linhas, totalCentavos: linhas.reduce((s, l) => s + l.valorCentavos, 0) };
}

module.exports = { computeGanhos, listServicosPrestados, extratoDoProfissional };
