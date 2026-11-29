// Composição da receita do mês e ticket médio contra um alvo (D-091, parte 1: só dados, a tela vem
// depois da D-089). Função pura: recebe o que já está gravado e devolve o que o gráfico precisa.
//
// Três partes da receita, em centavos inteiros:
//   assinatura  líquido das COBRANÇAS DE ASSINATURA PAGAS no mês (pago_em dentro do mês): a mensalidade
//               paga menos a taxa da forma de pagamento. É a mesma unidade e o mesmo líquido de
//               `unidadesDeComissao` (AssinaturaComissaoEngine, D-044/D-045). Por COBRANÇA PAGA, não por
//               competência do ciclo: um plano anual pago em março conta tudo em março. A taxa é a
//               GRAVADA na cobrança no pagamento (D-098, migration 029); sem ela, a da forma atual.
//   avulso      serviços das comandas fechadas do mês, menos os estornos feitos no mês.
//   produtos    produtos das comandas fechadas do mês, menos os estornos feitos no mês.
//
// Por que `total` NÃO é a "receita do Cockpit" (e não se força igualdade):
//   - a receita do Cockpit (metricasPeriodo.financeiroDoIntervalo, D-071) é só de comandas:
//     itens_liquidos_centavos das comandas fechadas − itens estornados. Assinatura entra pela
//     cobrança, nunca pela comanda: uso coberto sai com valor 0 (ou o percentual cobrado, quando fora da
//     regra, que já está na comanda). Logo total = receita do Cockpit + assinatura (+ diferença abaixo);
//   - o líquido da assinatura desconta a taxa da forma de pagamento; avulso e produtos são o valor do item
//     na comanda (a taxa da maquininha da comanda não é descontada, como no Cockpit);
//   - `conciliacaoCockpit` devolve os dois lados e a diferença. A diferença é só avulso + produtos
//     (somados dos ITENS) contra o cabeçalho da comanda usado pelo Cockpit; num banco íntegro é zero.
//
// Por profissional:
//   assinaturaAtribuida  líquido de cada ciclo pago no mês dividido pelos usos cobertos NÃO estornados de
//                        cada profissional naquele ciclo (allocateProportional, sem sobra de centavo). Ciclo
//                        pago sem uso: ninguém recebe a parte (fica com o salão, em `naoAtribuidoCentavos`).
//                        O ciclo ainda aberto pode receber usos depois: a divisão do mês corrente é provisória.
//   avulso, produtos, comandas, ticketMedio: computeDesempenho (gamificacao.js) tal como o ranking. O
//                        ticket médio NÃO inclui a assinatura (é o que ele vendeu por comanda).
//   total                assinaturaAtribuida + avulso + produtos.
//
// Alvo do ticket: média do ticketMedio dos 5 profissionais de maior `total` no MÊS ANTERIOR (só quem teve
// pelo menos 1 comanda). Com menos de 5, usa todos os que tiveram; com menos de 2, não há alvo.
//   faixa: abaixo (< 85% do alvo), perto (85% a < 100%), no_alvo (>= 100%); sem comanda no mês: sem_dado.
//   As comparações são em inteiros (ticket × 100 contra alvo × 85), sem arredondar antes.
const { computeDesempenho, mesesAnteriores } = require('./gamificacao');
const { financeiroDoIntervalo } = require('./metricasPeriodo');
const { isClosedCommand } = require('./retention');
const { unidadesDeComissao } = require('../AssinaturaComissaoEngine');
const { allocateProportional } = require('../allocation');

const TOPO_ALVO = 5;
const MINIMO_ALVO = 2;
const LIMITE_ABAIXO_PCT = 85;
const LIMITE_NO_ALVO_PCT = 100;

const n = v => Number(v || 0);
const dia = v => (v ? String(v).slice(0, 10) : '');
const ultimoDia = mes => `${mes}-${String(new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;

// Serviços e produtos do salão no mês (todos os itens, com ou sem profissional), com o estorno do mês.
function avulsoEProdutosDoSalao({ comandos, comandoItens, estornos, estornoItens, mes }) {
  const doMes = new Set(comandos.filter(c => dia(c.data).startsWith(mes)).map(c => c.id));
  let avulso = 0; let produtos = 0;
  for (const i of comandoItens) {
    if (!doMes.has(i.comando_id)) continue;
    if (i.tipo === 'servico') avulso += n(i.valor_liquido_centavos); else produtos += n(i.valor_liquido_centavos);
  }
  const estornosDoMes = new Set(estornos.filter(e => dia(e.data).startsWith(mes)).map(e => e.id));
  const original = new Map(comandoItens.map(i => [i.id, i]));
  for (const ei of estornoItens) {
    const o = original.get(ei.comando_item_id);
    if (!o || !estornosDoMes.has(ei.estorno_id)) continue;
    if (o.tipo === 'servico') avulso -= n(ei.valor_liquido_centavos); else produtos -= n(ei.valor_liquido_centavos);
  }
  return { avulso, produtos };
}

// Líquido das cobranças de assinatura pagas no mês, e a parte de cada profissional pelos usos do ciclo.
function assinaturaDoMes({ assinatura = {}, mes }) {
  const unidades = unidadesDeComissao({ ...assinatura, comandoItens: [] }).filter(u => u.pagoEm && u.pagoEm.startsWith(mes));
  const porProfissional = new Map();
  let liquido = 0; let bruto = 0; let taxa = 0; let formaDesconhecida = 0; let regraProvisoria = 0;
  for (const u of unidades) {
    liquido += u.liquidoCentavos; bruto += u.brutoCentavos; taxa += u.taxaCentavos;
    if (!u.formaConhecida) formaDesconhecida++;
    if (u.regraProvisoria) regraProvisoria++;
    if (!u.profissionais.length) continue;
    allocateProportional(u.liquidoCentavos, u.profissionais, p => p.atendimentos)
      .forEach((v, i) => porProfissional.set(u.profissionais[i].profissionalId, (porProfissional.get(u.profissionais[i].profissionalId) || 0) + v));
  }
  return { liquido, bruto, taxa, cobrancas: unidades.length, formaDesconhecida, regraProvisoria, porProfissional };
}

// Uma linha por profissional ativo do mês: as três partes, o total e o ticket médio.
function linhasDoMes({ dados, mes }) {
  const comandos = (dados.comandos || []).filter(isClosedCommand);
  const desempenho = computeDesempenho({
    comandos, comandoItens: dados.comandoItens || [], estornos: dados.estornos || [], estornoItens: dados.estornoItens || [],
    profissionais: dados.profissionais || [], mes
  });
  const ass = assinaturaDoMes({ assinatura: dados.assinatura, mes });
  const linhas = desempenho.map(d => {
    const assinaturaAtribuidaCentavos = ass.porProfissional.get(d.profissionalId) || 0;
    return {
      profissionalId: d.profissionalId, nome: d.nome,
      assinaturaAtribuidaCentavos, avulsoCentavos: d.faturamentoCentavos, produtosCentavos: d.produtosCentavos,
      totalCentavos: assinaturaAtribuidaCentavos + d.faturamentoCentavos + d.produtosCentavos,
      comandas: d.comandas, ticketMedioCentavos: d.ticketMedioCentavos
    };
  }).sort((a, b) => b.totalCentavos - a.totalCentavos || a.nome.localeCompare(b.nome));
  return { linhas, ass, comandos };
}

// Alvo do ticket a partir das linhas do mês-base. Separado para o gate poder provar que o mês-base importa.
function calcularAlvoTicket(linhasBase, baseMes) {
  const elegiveis = linhasBase.filter(l => l.comandas >= 1)
    .sort((a, b) => b.totalCentavos - a.totalCentavos || a.nome.localeCompare(b.nome))
    .slice(0, TOPO_ALVO);
  if (elegiveis.length < MINIMO_ALVO) {
    return {
      centavos: null, baseMes, n: elegiveis.length,
      motivo: `Sem base suficiente: em ${baseMes} só ${elegiveis.length} profissional(is) teve(tiveram) comanda; o alvo pede pelo menos ${MINIMO_ALVO}.`
    };
  }
  const media = elegiveis.reduce((s, l) => s + l.ticketMedioCentavos, 0) / elegiveis.length;
  return { centavos: Math.round(media), baseMes, n: elegiveis.length, motivo: null };
}

function faixaDoTicket(linha, alvoCentavos) {
  if (!linha.comandas) return { faixa: 'sem_dado', percentualDoAlvo: null };
  if (!(alvoCentavos > 0)) return { faixa: 'sem_dado', percentualDoAlvo: null };
  const faixa = linha.ticketMedioCentavos * 100 < alvoCentavos * LIMITE_ABAIXO_PCT ? 'abaixo'
    : linha.ticketMedioCentavos * 100 < alvoCentavos * LIMITE_NO_ALVO_PCT ? 'perto' : 'no_alvo';
  return { faixa, percentualDoAlvo: Math.round((linha.ticketMedioCentavos / alvoCentavos) * 1000) / 10 };
}

// `dados`: comandos, comandoItens, estornos, estornoItens, profissionais (os dois meses: `mes` e o
// anterior) e `assinatura` ({ planos, assinaturas, cobrancas, usos, usosEstornos, formasPagamento, hoje }).
function computeComposicaoReceita({ mes, ...dados }) {
  const mesAnterior = mesesAnteriores(mes, 1)[0];
  const atual = linhasDoMes({ dados, mes });
  const base = linhasDoMes({ dados, mes: mesAnterior });
  const alvoTicket = calcularAlvoTicket(base.linhas, mesAnterior);

  const sal = avulsoEProdutosDoSalao({
    comandos: atual.comandos, comandoItens: dados.comandoItens || [], estornos: dados.estornos || [], estornoItens: dados.estornoItens || [], mes
  });
  const total = atual.ass.liquido + sal.avulso + sal.produtos;
  const cockpit = financeiroDoIntervalo({ comandos: dados.comandos || [], estornos: dados.estornos || [] }, `${mes}-01`, ultimoDia(mes)).receita;
  const profissionais = atual.linhas.map(l => ({ ...l, ...faixaDoTicket(l, alvoTicket.centavos) }));
  const atribuido = atual.linhas.reduce((s, l) => s + l.totalCentavos, 0);

  return {
    mes, mesAnterior,
    salao: {
      assinaturaCentavos: atual.ass.liquido, avulsoCentavos: sal.avulso, produtosCentavos: sal.produtos, totalCentavos: total,
      assinaturaBrutaCentavos: atual.ass.bruto, assinaturaTaxaCentavos: atual.ass.taxa, cobrancasPagas: atual.ass.cobrancas,
      cobrancasFormaDesconhecida: atual.ass.formaDesconhecida,
      // D-098: cobranças pagas sem a taxa gravada (anteriores à 029 ou forma sem cadastro): o líquido usa a forma atual.
      cobrancasRegraProvisoria: atual.ass.regraProvisoria, regraProvisoria: atual.ass.regraProvisoria > 0,
      // Parte do total que nenhum profissional ativo recebe: ciclo pago sem uso, produto sem vendedor, profissional inativo.
      naoAtribuidoCentavos: total - atribuido,
      conciliacaoCockpit: {
        receitaCockpitCentavos: cockpit,
        avulsoMaisProdutosCentavos: sal.avulso + sal.produtos,
        diferencaCentavos: sal.avulso + sal.produtos - cockpit,
        nota: 'A receita do Cockpit é só de comandas; a assinatura entra aqui pela cobrança paga (líquida da taxa). Total = receita do Cockpit + assinatura + diferença.'
      }
    },
    profissionais,
    alvo: alvoTicket
  };
}

module.exports = { computeComposicaoReceita, calcularAlvoTicket, faixaDoTicket, assinaturaDoMes, TOPO_ALVO, MINIMO_ALVO, LIMITE_ABAIXO_PCT, LIMITE_NO_ALVO_PCT };
