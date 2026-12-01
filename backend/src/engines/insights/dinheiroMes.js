// Dinheiro do mês (P1, D-102): série diária do faturamento, realizado acumulado × meta acumulada e as
// categorias da receita. Função pura: recebe o que está gravado e devolve o que o card Dinheiro mostra.
//
// Base única (D-071, D-101): o realizado é a receita de comandas de `financeiroDoIntervalo`
//   (itens líquidos das comandas fechadas − itens dos estornos, venda no dia da comanda, estorno no
//   dia do estorno, D-013). O acumulado pode cair num dia de estorno. O último ponto da série é
//   exatamente a receita do mês até `ate` (o gate prova).
//
// Meta acumulada (trajetória planejada, derivada e não gravada):
//   - meta do mês = metaDoSalao (D-101): faturamento + produtos de todos os profissionais;
//   - distribuída pelos MINUTOS de trabalho de cada dia (meta ponderada por escala, E04): peso do dia =
//     soma, entre os profissionais ativos, dos minutos da escala dele naquele dia (sem escala própria,
//     o expediente da unidade). Sem profissional ativo: o expediente da unidade uma vez;
//   - sem nenhum minuto no mês (nada cadastrado): dias corridos, e a `nota` diz;
//   - metaAcum(d) = round(meta × pesoAté(d) ÷ pesoTotal); o último dia fecha exatamente na meta;
//   - usa a escala e as metas de HOJE: num mês passado, mudar a escala muda a linha (I-10). A `nota` diz.
//
// Categorias que SOMAM o realizado: serviços (avulso), produtos e estornos (negativo), pelos itens.
//   `conciliacao.diferencaCentavos` = realizado − soma das categorias; num banco íntegro é zero.
// Ao lado, NÃO somam: assinatura recebida (cobrança paga, líquida da taxa), MRR (fotografia de hoje,
//   só no mês corrente), pacotes e taxa cobrada do cliente (sem fonte no sistema: indisponível com motivo).
const { financeiroDoIntervalo, metaDoSalao } = require('./metricasPeriodo');
const { isClosedCommand } = require('./retention');
const { assinaturaDoMes } = require('./composicaoReceita');
const { periodosDoDia } = require('../SlotEngine');
const { estadoDaUnidade } = require('../DisponibilidadeEngine');

const n = v => Number(v) || 0;
const dia = v => (v ? String(v).slice(0, 10) : '');
const somaDias = (data, k) => { const d = new Date(`${data}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const ultimoDiaDoMes = mes => `${mes}-${String(new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
const minutos = periodos => (periodos || []).reduce((s, p) => s + Math.max(0, n(p.end) - n(p.start)), 0);

const MOTIVO_SEM_META = 'Cadastre a meta do mês';
const MOTIVO_PACOTES = 'O sistema ainda não tem cadastro de pacotes.';
const MOTIVO_TAXA_CLIENTE = 'O sistema não registra taxa cobrada do cliente (acréscimo na conta).';
const MOTIVO_MRR_PASSADO = 'O MRR é uma fotografia do dia; não há histórico dele para meses passados.';

function temEscala(profissional, empresa) {
  if (empresa.disponibilidade) return Boolean(profissional.escala_publicada_em);
  const h = profissional.horario;
  return Boolean(h && typeof h === 'object' && Object.keys(h).length);
}

function minutosDaUnidade(empresa, data) {
  if (empresa.disponibilidade) {
    return minutos(estadoDaUnidade({ data, semanal: empresa.disponibilidade.semanal, excecoes: empresa.disponibilidade.excecoes }).periodos);
  }
  return minutos(periodosDoDia({ profissional: null, empresa, data }).periodos);
}

// Peso (minutos) de cada dia do mês e de onde veio: 'escala', 'expediente' ou 'dias_corridos'.
function pesosDoMes(dias, profissionais, empresa) {
  const ativos = profissionais.filter(p => p && p.ativo !== false);
  const comEscala = ativos.filter(p => temEscala(p, empresa));
  const pesos = dias.map(d => {
    if (!ativos.length) return minutosDaUnidade(empresa, d);
    let total = 0;
    const unidade = minutosDaUnidade(empresa, d);
    for (const p of ativos) total += temEscala(p, empresa) ? minutos(periodosDoDia({ profissional: p, empresa, data: d }).periodos) : unidade;
    return total;
  });
  if (pesos.some(x => x > 0)) return { pesos, fonte: comEscala.length ? 'escala' : 'expediente' };
  return { pesos: dias.map(() => 1), fonte: 'dias_corridos' };
}

const NOTA_FONTE = {
  escala: 'Meta distribuída pelos minutos da escala de cada dia (sem escala própria, o expediente da unidade).',
  expediente: 'Sem escala cadastrada: meta distribuída pelos minutos de expediente da unidade.',
  dias_corridos: 'Sem escala nem expediente cadastrados: meta distribuída igualmente pelos dias do mês.'
};

// Receita de cada dia do intervalo, pela mesma conta de financeiroDoIntervalo, numa passada só.
function receitaPorDia(comandos, estornos, de, ate) {
  const porDia = new Map();
  for (const c of comandos) {
    const d = dia(c.data);
    if (d < de || d > ate || !isClosedCommand(c)) continue;
    porDia.set(d, (porDia.get(d) || 0) + n(c.itens_liquidos_centavos));
  }
  for (const e of estornos) {
    const d = dia(e.data);
    if (d < de || d > ate) continue;
    porDia.set(d, (porDia.get(d) || 0) - n(e.itens_centavos));
  }
  return porDia;
}

// Serviços, produtos e estornos do intervalo, pelos itens.
function categorias({ comandos, comandoItens, estornos, estornoItens }, de, ate) {
  const vendas = new Set(comandos.filter(c => isClosedCommand(c) && dia(c.data) >= de && dia(c.data) <= ate).map(c => c.id));
  let servicos = 0; let produtos = 0;
  for (const i of comandoItens) {
    if (!vendas.has(i.comando_id)) continue;
    if (i.tipo === 'servico') servicos += n(i.valor_liquido_centavos); else produtos += n(i.valor_liquido_centavos);
  }
  const idsEstornos = new Set(estornos.filter(e => dia(e.data) >= de && dia(e.data) <= ate).map(e => e.id));
  const estornado = estornoItens.filter(x => idsEstornos.has(x.estorno_id)).reduce((s, x) => s + n(x.valor_liquido_centavos), 0);
  return { servicos, produtos, estornos: -estornado };
}

function computeDinheiroMes(input) {
  const { mes, ate } = input;
  const comandos = input.comandos || [];
  const estornos = input.estornos || [];
  const comandoItens = input.comandoItens || [];
  const estornoItens = input.estornoItens || [];
  const empresa = input.empresa || {};
  const inicio = `${mes}-01`;
  const fim = ultimoDiaDoMes(mes);
  const mesCorrente = input.mesCorrente !== undefined ? Boolean(input.mesCorrente) : ate < fim;
  const dias = [];
  for (let d = inicio; d <= fim; d = somaDias(d, 1)) dias.push(d);

  // Realizado.
  const porDia = receitaPorDia(comandos, estornos, inicio, ate);
  const realizado = financeiroDoIntervalo({ comandos, estornos }, inicio, ate).receita;

  // Meta.
  const ms = metaDoSalao({ metas: input.metas, comandos, estornos }, mes, ate);
  const { pesos, fonte } = pesosDoMes(dias, input.profissionais || [], empresa);
  const pesoTotal = pesos.reduce((s, x) => s + x, 0);

  let acumR = 0; let acumP = 0;
  const serie = dias.map((d, k) => {
    acumP += pesos[k];
    const ponto = {
      data: d,
      pesoMinutos: fonte === 'dias_corridos' ? null : pesos[k],
      metaAcumCentavos: ms.temMetas ? Math.round((ms.metaCentavos * acumP) / pesoTotal) : null,
      realizadoDiaCentavos: null, realizadoAcumCentavos: null
    };
    if (d <= ate) {
      const v = porDia.get(d) || 0;
      acumR += v;
      ponto.realizadoDiaCentavos = v;
      ponto.realizadoAcumCentavos = acumR;
    }
    return ponto;
  });
  const pontoAte = serie.find(p => p.data === ate);
  const metaAte = ms.temMetas && pontoAte ? pontoAte.metaAcumCentavos : null;

  const notas = [NOTA_FONTE[fonte]];
  if (!mesCorrente) notas.push('Mês encerrado: a linha da meta usa a escala e as metas cadastradas hoje.');
  else notas.push('A meta até hoje conta o dia de hoje inteiro.');

  const meta = ms.temMetas
    ? {
      metaMesCentavos: ms.metaCentavos, metaAteHojeCentavos: metaAte,
      diferencaCentavos: realizado - metaAte,
      percentualDaMetaAteHoje: metaAte > 0 ? Math.round((realizado / metaAte) * 1000) / 10 : null,
      percentualDoMes: ms.percentual, fonte, nota: notas.join(' '), motivo: null, estimativa: true
    }
    : { metaMesCentavos: null, metaAteHojeCentavos: null, diferencaCentavos: null, percentualDaMetaAteHoje: null, percentualDoMes: null, fonte, nota: null, motivo: MOTIVO_SEM_META, estimativa: true };

  // Categorias que somam o realizado.
  const cat = categorias({ comandos, comandoItens, estornos, estornoItens }, inicio, ate);
  const somaCat = cat.servicos + cat.produtos + cat.estornos;

  // Ao lado.
  const ass = assinaturaDoMes({ assinatura: input.assinatura || {}, mes });
  const rec = input.recorrencia || null;
  const aoLado = [
    {
      chave: 'assinatura_recebida', rotulo: 'Assinaturas recebidas', centavos: ass.liquido, motivo: null,
      nota: 'Cobranças pagas no mês, líquidas da taxa. Entram pela cobrança, não pela comanda: não somam no faturamento.',
      brutoCentavos: ass.bruto, cobrancas: ass.cobrancas, regraProvisoria: ass.regraProvisoria > 0
    },
    mesCorrente && rec
      ? { chave: 'mrr', rotulo: 'Assinaturas ativas (MRR)', centavos: rec.mrrCentavos, motivo: null, nota: `Fotografia de hoje: ${rec.ativos} assinatura(s) em dia, pelo preço mensal do plano atual.` }
      : { chave: 'mrr', rotulo: 'Assinaturas ativas (MRR)', centavos: null, motivo: MOTIVO_MRR_PASSADO, nota: null },
    { chave: 'pacotes', rotulo: 'Pacotes', centavos: null, motivo: MOTIVO_PACOTES, nota: null },
    { chave: 'taxa_cliente', rotulo: 'Taxa cobrada do cliente', centavos: null, motivo: MOTIVO_TAXA_CLIENTE, nota: null }
  ];

  return {
    mes, ate, mesCorrente, geradoEm: input.geradoEm || null,
    realizadoCentavos: realizado,
    meta,
    serie,
    categorias: {
      itens: [
        { chave: 'servicos', rotulo: 'Serviços (avulso)', centavos: cat.servicos },
        { chave: 'produtos', rotulo: 'Produtos', centavos: cat.produtos },
        { chave: 'estornos', rotulo: 'Estornos', centavos: cat.estornos }
      ],
      totalCentavos: somaCat,
      conciliacao: { realizadoCentavos: realizado, diferencaCentavos: realizado - somaCat }
    },
    aoLado
  };
}

module.exports = { computeDinheiroMes, pesosDoMes, MOTIVO_SEM_META, MOTIVO_PACOTES, MOTIVO_TAXA_CLIENTE, MOTIVO_MRR_PASSADO };
