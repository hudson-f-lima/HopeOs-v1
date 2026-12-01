// Oportunidades de hoje (D-090, parte 1). Motor puro: sem I/O, sem relógio ("hoje" vem de fora), centavos inteiros.
//
// Duas listas:
//  (a) `recompra`: clientes com agendamento HOJE cujo produto comprado antes está vencido.
//      - Compra = item de produto de comanda fechada (a mesma regra de `isClosedCommand` da retenção). Item estornado por inteiro (soma das quantidades
//        estornadas >= quantidade do item) não conta; estorno parcial deixa a compra de pé.
//      - Várias compras do mesmo produto no mesmo dia valem uma.
//      - Intervalo do cliente: mediana dos intervalos entre as compras dele (precisa de >= 2 compras).
//        Sem isso, intervalo do salão: mediana, entre os clientes com >= 2 compras do produto, do
//        intervalo mediano de cada um (um voto por cliente), com pelo menos 3 desses clientes.
//        Sem nenhum dos dois, o produto não entra (sem base, sem número).
//      - Vencido: dias desde a última compra >= intervalo (já arredondado, o mesmo número que a tela mostra).
//      - Produto inativo ou fora do catálogo não entra.
//      - Agendamento de hoje conta se não for cancelado, falta ou reagendado; com vários, vale o mais cedo.
//      - Ordem: horário de hoje, depois nome do cliente, depois id do produto.
//  (b) `semHorario`: os atrasados de `quemChamar` (RetentionService) que não têm agendamento de hoje em
//      diante (mesmos status válidos). Mantém a ordem recebida (a regra atual de `quemChamar`), no máximo 20.
//
// Permissões entram como flags: sem `financeiro` não sai preço, soma nem valor/prioridade do cliente;
// sem `contato` não sai WhatsApp. O motor não confia que o chamador já tenha filtrado.

const { median, daysBetween, isClosedCommand } = require('./retention');

const STATUS_SEM_HORARIO = ['cancelado', 'no_show', 'reagendado'];
const MIN_COMPRAS_CLIENTE = 2;
const MIN_CLIENTES_SALAO = 3;
const LIMITE_SEM_HORARIO = 20;

const dia = v => String(v || '').slice(0, 10);
const hhmm = v => { const m = /^(\d{2}):(\d{2})/.exec(String(v || '')); return m ? `${m[1]}:${m[2]}` : null; };
const agendamentoValido = a => !STATUS_SEM_HORARIO.includes(a.status);

// Dias de compra válidos por cliente e produto: Map<clienteId, Map<produtoId, string[] datas ordenadas e únicas>>.
function comprasPorClienteProduto({ comandos, comandoItens, estornoItens, hoje }) {
  const comandaPorId = new Map();
  for (const c of comandos) {
    if (!c || !c.cliente_id || !c.id || !isClosedCommand(c)) continue;
    const d = dia(c.data);
    if (d && d <= hoje) comandaPorId.set(c.id, { clienteId: c.cliente_id, data: d });
  }
  const estornadoPorItem = new Map();
  for (const e of estornoItens) {
    estornadoPorItem.set(e.comando_item_id, (estornadoPorItem.get(e.comando_item_id) || 0) + Number(e.quantidade || 0));
  }
  const mapa = new Map();
  for (const item of comandoItens) {
    if (!item || item.tipo !== 'produto' || !item.produto_id) continue;
    const comanda = comandaPorId.get(item.comando_id);
    if (!comanda) continue;
    // Estornado por inteiro: a compra não aconteceu. Parcial: sobrou parte da compra.
    if ((estornadoPorItem.get(item.id) || 0) >= Number(item.quantidade || 1)) continue;
    if (!mapa.has(comanda.clienteId)) mapa.set(comanda.clienteId, new Map());
    const porProduto = mapa.get(comanda.clienteId);
    if (!porProduto.has(item.produto_id)) porProduto.set(item.produto_id, new Set());
    porProduto.get(item.produto_id).add(comanda.data);
  }
  for (const porProduto of mapa.values()) {
    for (const [produtoId, datas] of porProduto) porProduto.set(produtoId, [...datas].sort());
  }
  return mapa;
}

function intervalosDe(datas) {
  const gaps = [];
  for (let i = 1; i < datas.length; i += 1) gaps.push(daysBetween(datas[i - 1], datas[i]));
  return gaps;
}

// Mediana por produto no salão (um voto por cliente com >= 2 compras); null abaixo de 3 clientes.
function intervaloDoSalaoPorProduto(compras) {
  const votos = new Map();
  for (const porProduto of compras.values()) {
    for (const [produtoId, datas] of porProduto) {
      if (datas.length < MIN_COMPRAS_CLIENTE) continue;
      if (!votos.has(produtoId)) votos.set(produtoId, []);
      votos.get(produtoId).push(median(intervalosDe(datas)));
    }
  }
  const resultado = new Map();
  for (const [produtoId, lista] of votos) {
    if (lista.length >= MIN_CLIENTES_SALAO) resultado.set(produtoId, Math.max(1, Math.round(median(lista))));
  }
  return resultado;
}

function computeOportunidadesHoje({
  clientes = [], comandos = [], comandoItens = [], estornoItens = [], agendamentosHoje = [], agendamentosFuturos = [],
  quemChamar = [], produtos = [], hoje, financeiro = false, contato = false
} = {}) {
  const clientePorId = new Map(clientes.map(c => [c.id, c]));
  const produtoPorId = new Map(produtos.map(p => [p.id, p]));

  // Agendamento mais cedo de hoje, por cliente.
  const horaDeHoje = new Map();
  for (const a of agendamentosHoje) {
    if (!a || !a.cliente_id || !agendamentoValido(a) || dia(a.data || hoje) !== hoje) continue;
    const atual = horaDeHoje.get(a.cliente_id);
    if (!atual || String(a.horario) < String(atual.horario)) horaDeHoje.set(a.cliente_id, a);
  }

  const compras = comprasPorClienteProduto({ comandos, comandoItens, estornoItens, hoje });
  const salao = intervaloDoSalaoPorProduto(compras);

  const recompra = [];
  for (const [clienteId, agendamento] of horaDeHoje) {
    const porProduto = compras.get(clienteId);
    if (!porProduto) continue;
    for (const [produtoId, datas] of porProduto) {
      const produto = produtoPorId.get(produtoId);
      if (!produto || produto.ativo === false) continue;
      let intervalo = null;
      let origemIntervalo = null;
      if (datas.length >= MIN_COMPRAS_CLIENTE) {
        intervalo = Math.max(1, Math.round(median(intervalosDe(datas))));
        origemIntervalo = 'cliente';
      } else if (salao.has(produtoId)) {
        intervalo = salao.get(produtoId);
        origemIntervalo = 'salao';
      }
      if (!intervalo) continue;
      const diasDesdeUltimaCompra = daysBetween(datas[datas.length - 1], hoje);
      if (diasDesdeUltimaCompra === null || diasDesdeUltimaCompra < intervalo) continue;
      const cliente = clientePorId.get(clienteId) || {};
      recompra.push({
        clienteId,
        clienteNome: cliente.nome || 'Cliente',
        horario: hhmm(agendamento.horario),
        profissionalId: agendamento.profissional_id || null,
        profissionalNome: agendamento.profissional_nome || null,
        produtoId,
        produtoNome: produto.nome || 'Produto',
        diasDesdeUltimaCompra,
        intervaloDias: intervalo,
        origemIntervalo,
        ...(financeiro ? { precoAtualCentavos: Number(produto.preco_venda_centavos || 0) } : {})
      });
    }
  }
  recompra.sort((a, b) => String(a.horario).localeCompare(String(b.horario))
    || a.clienteNome.localeCompare(b.clienteNome) || a.produtoId.localeCompare(b.produtoId));

  const comHorario = new Set(agendamentosFuturos
    .filter(a => a && a.cliente_id && agendamentoValido(a) && dia(a.data) >= hoje)
    .map(a => a.cliente_id));
  const semHorario = quemChamar
    .filter(q => !comHorario.has(q.clienteId))
    .slice(0, LIMITE_SEM_HORARIO)
    .map(q => ({
      clienteId: q.clienteId,
      nome: q.nome,
      ...(contato ? { whatsapp: q.whatsapp || null } : {}),
      diasDesdeUltima: q.diasDesdeUltima,
      intervaloMedianoDias: q.intervaloMedianoDias,
      risco: q.risco,
      ...(financeiro ? { valor180dCentavos: q.valor180dCentavos ?? null, prioridade: q.prioridade ?? null } : {})
    }));

  // P5 (D-108): as mesmas oportunidades no contrato único de insight, deduplicadas no servidor.
  const insights = deduplicar([
    ...recompra.map(r => daRecompra(r, { hoje, financeiro })),
    ...semHorario.map(c => doSemHorario(c, { hoje, financeiro, contato }))
  ]);
  return {
    hoje,
    recompra,
    semHorario,
    insights,
    ...(financeiro ? {
      somaEstimadaCentavos: recompra.reduce((s, r) => s + (r.precoAtualCentavos || 0), 0),
      estimativa: true
    } : {})
  };
}

const { daRecompra, doSemHorario, deduplicar } = require('./contratoInsight');

module.exports = { computeOportunidadesHoje, comprasPorClienteProduto, intervaloDoSalaoPorProduto, MIN_CLIENTES_SALAO };
