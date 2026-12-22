// F1/F2 Insights Gate: pure functions with synthetic fixtures.

const assert = require('assert');
const fs = require('fs');
const cashflow = require('../src/engines/insights/cashflow');
const margin = require('../src/engines/insights/margin');
const retention = require('../src/engines/insights/retention');

console.log('Insights Gate - pure functions\n');

// ========== F1.2 Cashflow ==========

console.log('OK cashflow.projectCashflow');
const pagamentos = [
  { forma_code: 'pix', valor_centavos: 10000, taxa_total_centavos: 0 },
  { forma_code: 'credito', valor_centavos: 5000, taxa_total_centavos: 200 }
];
const formas = [
  { code: 'pix', dias_recebimento: 0 },
  { code: 'credito', dias_recebimento: 30 }
];
const cf = cashflow.projectCashflow(pagamentos, formas, '2026-07-08', 30);
assert(Array.isArray(cf), 'Curva deve ser array');
assert(cf.length > 0, 'Curva nao vazia');
const hoje = cf.find(c => c.data === '2026-07-08');
const d30 = cf.find(c => {
  const d = new Date('2026-07-08');
  d.setDate(d.getDate() + 30);
  return c.data === d.toISOString().split('T')[0];
});
assert(hoje && hoje.liquidoCentavos === 10000, `D+0 PIX 10000, got ${hoje ? hoje.liquidoCentavos : 'not found'}`);
assert(d30 && d30.liquidoCentavos === 4800, `D+30 credito 4800 (5000-200), got ${d30 ? d30.liquidoCentavos : 'not found'}`);

console.log('OK cashflow.computeAccumulatedCashflow');
const acum = cashflow.computeAccumulatedCashflow(cf, 7);
assert(typeof acum === 'number', `Acumulado deve ser numero, got ${typeof acum}`);
assert(acum === 10000, `Acum D+7 deve ser 10000 (so PIX), got ${acum}`);

// ========== F1.3 Margin ==========

console.log('OK margin.aggregateMarginByServico');
const itens = [
  {
    tipo: 'servico',
    servico_id: 'srv1',
    descricao: 'Corte',
    valor_liquido_centavos: 5000,
    comissao_centavos: 1000,
    receita_empresa_centavos: 4000
  },
  {
    tipo: 'servico',
    servico_id: 'srv1',
    descricao: 'Corte',
    valor_liquido_centavos: 5000,
    comissao_centavos: 1000,
    receita_empresa_centavos: 4000
  }
];
const marginSrv = margin.aggregateMarginByServico(itens, []);
assert(marginSrv.length === 1, `Um servico agregado, got ${marginSrv.length}`);
assert(marginSrv[0].producaoCentavos === 10000, `Producao 10000, got ${marginSrv[0].producaoCentavos}`);
assert(marginSrv[0].comissaoCentavos === 2000, `Comissao 2000, got ${marginSrv[0].comissaoCentavos}`);
assert(marginSrv[0].margemPct === 80, `Margem 80%, got ${marginSrv[0].margemPct}`);

console.log('OK margin.aggregateMarginByProduto');
const itensProd = [
  {
    tipo: 'produto',
    produto_id: 'prod1',
    descricao: 'Shampoo',
    total_venda_centavos: 3000,
    total_custo_centavos: 1000,
    lucro_bruto_centavos: 2000
  }
];
const marginProd = margin.aggregateMarginByProduto(itensProd);
assert(marginProd[0].markupPct === 200, `Markup 200%, got ${marginProd[0].markupPct}`);

console.log('OK margin.computeTicketMedio');
const cmds = [
  { total_recebido_centavos: 10000 },
  { total_recebido_centavos: 15000 },
  { total_recebido_centavos: 20000 }
];
const ticket = margin.computeTicketMedio(cmds);
assert(ticket === 15000, `Ticket medio 15000, got ${ticket}`);

// ========== F2.1 RFM / Churn / Reliability ==========

console.log('OK retention.computeRfm one-visit fallback');
const rfm = retention.computeRfm([
  { id: 'cmd-new', cliente_id: 'cli-new', data: '2026-07-01', total_recebido_centavos: 12000, status: 'fechado' }
], '2026-07-08');
assert.strictEqual(rfm.clientes.length, 1);
assert.strictEqual(rfm.clientes[0].segmento, 'novos');
assert.strictEqual(rfm.clientes[0].fScore, 1);
assert(rfm.clientes[0].rScore >= 4);

console.log('OK retention.computeRfm small-base dynamic scores');
const rfmSmall = retention.computeRfm([
  { id: 'a1', cliente_id: 'cli-a', data: '2026-01-15', total_recebido_centavos: 5000, status: 'fechado' },
  { id: 'a2', cliente_id: 'cli-a', data: '2026-02-01', total_recebido_centavos: 5000, status: 'fechado' },
  { id: 'a3', cliente_id: 'cli-a', data: '2026-03-01', total_recebido_centavos: 5000, status: 'fechado' },
  { id: 'b1', cliente_id: 'cli-b', data: '2026-06-20', total_recebido_centavos: 20000, status: 'fechado' }
], '2026-07-08');
const cliA = rfmSmall.clientes.find(c => c.clienteId === 'cli-a');
assert(cliA.visitas180d === 3, `cli-a visitas 3, got ${cliA.visitas180d}`);
assert(cliA.fScore >= 3, `cli-a fScore >=3, got ${cliA.fScore}`);

console.log('OK retention.computeChurnRisk one-visit fallback');
const churnFallback = retention.computeChurnRisk({
  comandosCliente: [{ id: 'cmd-old', cliente_id: 'cli-old', data: '2026-05-01', total_recebido_centavos: 30000 }],
  hoje: '2026-07-10',
  valor180dCentavos: 30000
});
assert.strictEqual(churnFallback.intervaloMedianoDias, 45);
assert.strictEqual(churnFallback.base, 'default');
assert.strictEqual(churnFallback.risco, 'atencao');
assert.strictEqual(churnFallback.prioridade, 30000);

console.log('OK retention.computeChurnRisk client median');
const churnClient = retention.computeChurnRisk({
  comandosCliente: [
    { id: 'c1', cliente_id: 'cli-c', data: '2026-01-01', total_recebido_centavos: 10000 },
    { id: 'c2', cliente_id: 'cli-c', data: '2026-01-31', total_recebido_centavos: 10000 },
    { id: 'c3', cliente_id: 'cli-c', data: '2026-03-02', total_recebido_centavos: 10000 }
  ],
  hoje: '2026-03-20',
  valor180dCentavos: 30000
});
assert.strictEqual(churnClient.intervaloMedianoDias, 30);
assert.strictEqual(churnClient.base, 'cliente');
assert.strictEqual(churnClient.risco, 'ok');

console.log('OK retention.computeReliability clamp and factors');
const reliabilityBad = retention.computeReliability([
  { data: '2026-07-01', horario: '10:00', status: 'no_show' },
  { data: '2026-07-02', horario: '10:00', status: 'no_show' },
  { data: '2026-07-03', horario: '10:00', status: 'no_show' },
  { data: '2026-07-04', horario: '10:00', status: 'no_show' },
  { data: '2026-07-05', horario: '10:00', status: 'no_show' },
  { data: '2026-07-06', horario: '10:00', status: 'cancelado', updated_at: '2026-07-05T14:00:00Z' },
  { data: '2026-07-07', horario: '10:00', status: 'cancelado', updated_at: '2026-07-06T14:00:00Z' },
  { data: '2026-07-08', horario: '10:00', status: 'cancelado', updated_at: '2026-07-07T14:00:00Z' },
  { data: '2026-07-09', horario: '10:00', status: 'cancelado', updated_at: '2026-07-08T14:00:00Z' },
  { data: '2026-07-10', horario: '10:00', status: 'cancelado', updated_at: '2026-07-09T14:00:00Z' }
], '2026-07-10');
assert.strictEqual(reliabilityBad.score, 0);
assert.strictEqual(reliabilityBad.faixa, 'risco');
assert.strictEqual(reliabilityBad.fatores.noShows365d, 5);
assert.strictEqual(reliabilityBad.fatores.cancelTardios365d, 5);
assert.strictEqual(typeof reliabilityBad.fatores.streakConcluidos, 'number');

// D-012: horario do Postgres vem como HH:MM:SS e está no fuso da empresa.
{
  const tz = process.env.APP_TIMEZONE;
  process.env.APP_TIMEZONE = 'America/Sao_Paulo';
  const tardios = ags => retention.computeReliability(ags, '2026-07-10').fatores.cancelTardios365d;
  // (a) formato: cancelado horas antes no mesmo dia, horário com segundos → tardio (antes virava meia-noite: 0)
  assert.strictEqual(tardios([{ data: '2026-07-06', horario: '15:00:00', status: 'cancelado', updated_at: '2026-07-06T13:00:00Z' }]), 1, 'HH:MM:SS');
  // (b) fuso: 10:00 em Brasília = 13:00Z; cancelado 07-07 12:00Z = 25h antes → não tardio (lido como UTC: 22h → tardio)
  assert.strictEqual(tardios([{ data: '2026-07-08', horario: '10:00', status: 'cancelado', updated_at: '2026-07-07T12:00:00Z' }]), 0, 'fuso da empresa');
  process.env.APP_TIMEZONE = tz;
}
console.log('OK retention.isLateCancel HH:MM:SS e fuso da empresa');

console.log('OK retention.computeReliability success streak');
const reliabilityGood = retention.computeReliability([
  { data: '2026-07-01', horario: '10:00', status: 'concluido' },
  { data: '2026-07-02', horario: '10:00', status: 'concluido' },
  { data: '2026-07-03', horario: '10:00', status: 'fechado' }
], '2026-07-08');
assert.strictEqual(reliabilityGood.score, 100);
assert.strictEqual(reliabilityGood.faixa, 'confiavel');
assert.strictEqual(reliabilityGood.fatores.streakConcluidos, 3);

// ========== F2.2 Rebooking / Attach ==========

console.log('OK retention.computeRebooking client median');
const rebooking = retention.computeRebooking([
  { cliente_id: 'cli-r', servico_id: 'srv-r', data: '2026-01-01', hora: '14:00' },
  { cliente_id: 'cli-r', servico_id: 'srv-r', data: '2026-01-31', hora: '14:00' },
  { cliente_id: 'cli-r', servico_id: 'srv-r', data: '2026-03-02', hora: '15:00' }
], 'srv-r', { hoje: '2026-03-02' });
assert.strictEqual(rebooking.intervaloDias, 30);
assert.strictEqual(rebooking.dataSugerida, '2026-04-01');
assert.strictEqual(rebooking.horaSugerida, '14:00');
assert.strictEqual(rebooking.base, 'cliente');

console.log('OK retention.computeRebooking default fallback');
const rebookingDefault = retention.computeRebooking([], 'srv-empty', { hoje: '2026-07-08' });
assert.strictEqual(rebookingDefault.intervaloDias, 45);
assert.strictEqual(rebookingDefault.dataSugerida, '2026-08-22');
assert.strictEqual(rebookingDefault.base, 'default');

console.log('OK retention.computeAttach lift and support filter');
const attachItems = [];
for (let i = 1; i <= 6; i += 1) {
  attachItems.push({ comando_id: `s1-${i}`, tipo: 'servico', servico_id: 'srv-attach', descricao: 'Corte' });
  if (i <= 5) attachItems.push({ comando_id: `s1-${i}`, tipo: 'produto', produto_id: 'prod-attach', descricao: 'Pomada' });
}
for (let i = 1; i <= 4; i += 1) {
  attachItems.push({ comando_id: `other-${i}`, tipo: 'servico', servico_id: 'srv-other', descricao: 'Barba' });
}
const attach = retention.computeAttach(attachItems);
assert.strictEqual(attach.attachRatePct, 50);
assert.strictEqual(attach.sugestoes.length, 1);
assert.strictEqual(attach.sugestoes[0].servicoId, 'srv-attach');
assert.strictEqual(attach.sugestoes[0].produtos[0].produtoId, 'prod-attach');
assert(attach.sugestoes[0].produtos[0].lift > 1.2);

console.log('OK F2 routes registered');
const routesSrc = fs.readFileSync('src/routes/index.js', 'utf8');
[
  "/insights/retention",
  "/insights/clients/:id/reliability",
  "/insights/attach",
  "/insights/rebooking/:clienteId"
].forEach(route => assert(routesSrc.includes(route), `Rota ausente: ${route}`));


// ========== Leituras enxutas: margem, caixa e retorno ==========

async function leiturasEnxutas() {
  const path = require('path');
  const { InsightsService } = require('../src/services/InsightsService');
  const { RetentionService } = require('../src/services/RetentionService');

  const servico = (id, comando_id, servico_id, profissional_id, valor, comissao, receita, n) => ({
    id, comando_id, tipo: 'servico', servico_id, produto_id: null, profissional_id, descricao: 'Nome ' + servico_id, quantidade: 1,
    valor_liquido_centavos: valor, total_venda_centavos: valor, total_custo_centavos: 0, lucro_bruto_centavos: valor,
    comissao_centavos: comissao, receita_empresa_centavos: receita, taxa_item_centavos: valor - comissao - receita, created_at: `2026-11-0${n}T12:00:00Z`
  });
  // Dados fictícios. antiga = venda de setembro estornada em novembro; aberta e estornada = fora do ticket.
  const massa = {
    clientes: [{ id: 'cli', nome: 'Cliente Teste' }],
    formas_pagamento: [{ code: 'pix', label: 'Pix', dias_recebimento: 0 }, { code: 'credito', label: 'Crédito', dias_recebimento: 30 }],
    comandos: [
      { id: 'antiga', cliente_id: 'cli', data: '2026-09-10', hora: '09:15:00', status: 'fechado', itens_liquidos_centavos: 8000 },
      { id: 'c1', cliente_id: 'cli', data: '2026-11-02', hora: '16:30:00', status: 'fechado', itens_liquidos_centavos: 16000 },
      { id: 'c2', cliente_id: 'cli', data: '2026-11-08', hora: null, created_at: '2026-11-08T19:30:00Z', status: 'fechado', itens_liquidos_centavos: 7000 },
      { id: 'c3', cliente_id: 'outro', data: '2026-11-08', hora: '11:00:00', status: 'fechado', itens_liquidos_centavos: 5000 },
      { id: 'aberta', cliente_id: 'outro', data: '2026-11-09', hora: '12:00:00', status: 'aberto', itens_liquidos_centavos: 99000 }
    ].map(c => ({ total_recebido_centavos: c.itens_liquidos_centavos, snapshot: { request: { raw: {} } }, ...c })),
    comando_itens: [
      servico('i0', 'antiga', 'corte', 'p1', 8000, 3000, 4800, 1),
      servico('i1', 'c1', 'corte', 'p1', 10000, 4000, 5700, 2),
      { ...servico('i2', 'c1', null, 'p1', 6000, 600, 3300, 3), tipo: 'produto', produto_id: 'pomada', descricao: 'Pomada', quantidade: 2, total_venda_centavos: 6500, total_custo_centavos: 2000, lucro_bruto_centavos: 4000 },
      servico('i3', 'c2', 'corte', 'p2', 7000, 2800, 4100, 4),
      servico('i4', 'c3', 'barba', 'p2', 5000, 2000, 2900, 5)
    ],
    comando_gorjetas: [
      { id: 'g0', comando_id: 'antiga', profissional_id: 'p1', valor_bruto_centavos: 1000, valor_liquido_centavos: 950 },
      { id: 'g1', comando_id: 'c1', profissional_id: 'p1', valor_bruto_centavos: 2000, valor_liquido_centavos: 1900 }
    ],
    comando_pagamentos: [
      { id: 'p0', comando_id: 'antiga', forma_code: 'pix', valor_centavos: 9000, taxa_total_centavos: 50 },
      { id: 'p1', comando_id: 'c1', forma_code: 'credito', valor_centavos: 18000, taxa_total_centavos: 700 },
      { id: 'p2', comando_id: 'c2', forma_code: 'pix', valor_centavos: 7000, taxa_total_centavos: 100 },
      { id: 'p3', comando_id: 'c3', forma_code: 'pix', valor_centavos: 5000, taxa_total_centavos: 100 }
    ],
    comanda_estornos: [
      { id: 'e0', comando_id: 'antiga', tipo: 'total', data: '2026-11-08', itens_centavos: 8000, reembolso_centavos: 9000 },
      { id: 'e1', comando_id: 'c1', tipo: 'parcial', data: '2026-11-09', itens_centavos: 3000, reembolso_centavos: 3000 },
      { id: 'e2', comando_id: 'c3', tipo: 'total', data: '2026-11-08', itens_centavos: 5000, reembolso_centavos: 5000 }
    ],
    comanda_estorno_itens: [
      { id: 'ei0', estorno_id: 'e0', comando_id: 'antiga', comando_item_id: 'i0', quantidade: 1, valor_liquido_centavos: 8000, comissao_centavos: 3000, receita_empresa_centavos: 5000, custo_centavos: 0 },
      { id: 'ei1', estorno_id: 'e1', comando_id: 'c1', comando_item_id: 'i2', quantidade: 1, valor_liquido_centavos: 3000, comissao_centavos: 300, receita_empresa_centavos: 2700, custo_centavos: 1000 },
      { id: 'ei2', estorno_id: 'e2', comando_id: 'c3', comando_item_id: 'i4', quantidade: 1, valor_liquido_centavos: 5000, comissao_centavos: 2000, receita_empresa_centavos: 3000, custo_centavos: 0 }
    ],
    comanda_estorno_pagamentos: [
      { id: 'ep0', estorno_id: 'e0', comando_id: 'antiga', forma_code: 'pix', valor_centavos: 9000 },
      { id: 'ep1', estorno_id: 'e1', comando_id: 'c1', forma_code: 'credito', valor_centavos: 3000 },
      { id: 'ep2', estorno_id: 'e2', comando_id: 'c3', forma_code: 'pix', valor_centavos: 5000 }
    ],
    comanda_estorno_gorjetas: [{ id: 'eg0', estorno_id: 'e0', comando_id: 'antiga', profissional_id: 'p1', valor_bruto_centavos: 1000, valor_liquido_centavos: 950 }]
  };

  const consultar = async projeta => {
    const leituras = [];
    const repo = {
      empresaId: 'empresa',
      list: async (tabela, filtro, { campos = '*', ordem } = {}) => {
        assert.strictEqual(filtro.empresa_id, 'empresa', `${tabela}: leitura sem empresa`);
        leituras.push({ tabela, campos, ordem });
        const linhas = massa[tabela];
        assert(linhas, `Leitura inesperada: ${tabela}`);
        if (!projeta || campos === '*') return linhas.map(l => ({ ...l }));
        return linhas.map(l => Object.fromEntries(campos.split(',').filter(c => c in l).map(c => [c, l[c]])));
      }
    };
    const insights = Object.create(InsightsService.prototype);
    insights.repo = repo;
    insights.loadMetricasPeriodo = async () => null; // já lê por colunas; coberto pelo gate do M13
    const retencao = Object.create(RetentionService.prototype);
    retencao.repo = repo;
    const margem = await insights.loadMarginInsights('2026-11-01', '2026-11-30');
    const caixa = await insights.loadCashflowInsights(30, '2026-11-08');
    const retorno = await retencao.loadRebookingSuggestion('cli', null, '2026-11-10');
    const retornoServico = await retencao.loadRebookingSuggestion('cli', 'barba', '2026-11-10');
    return { leituras, resultado: { margem, caixa, retorno, retornoServico } };
  };

  const completo = await consultar(false);
  const projetado = await consultar(true);

  console.log('OK leituras enxutas: sem * nem snapshot, com ordem');
  assert.strictEqual(projetado.leituras.length, 8 + 5 + 3 + 3);
  for (const { tabela, campos, ordem } of projetado.leituras) {
    assert(!campos.includes('*') && !campos.includes('snapshot'), `${tabela}: leitura larga (${campos})`);
    // formas_pagamento tem PK (empresa_id, code): cadastro pequeno, sem id para ordenar.
    if (tabela !== 'formas_pagamento') assert.strictEqual([].concat(ordem).at(-1), 'id', `${tabela}: paginação sem ordem total`);
  }

  console.log('OK leituras enxutas: resultado igual ao das linhas completas');
  assert.deepStrictEqual(projetado.resultado, completo.resultado);
  // A massa exercita os caminhos: sem isto, a igualdade poderia comparar vazios.
  const { margem, caixa, retorno } = completo.resultado;
  assert.deepStrictEqual(margem.porServico.map(s => [s.servicoId, s.producaoCentavos, s.comissaoCentavos, s.receitaEmpresaCentavos, s.n]),
    [['corte', 9000, 3800, 4800, 2], ['barba', 0, 0, -100, 1]]);
  assert.deepStrictEqual(margem.porProduto.map(p => [p.vendaCentavos, p.custoCentavos, p.lucroBrutoCentavos]), [[3500, 1000, 2000]]);
  assert.strictEqual(margem.porProfissional.find(p => p.profissionalId === 'p1').gorjetaLiquidaCentavos, 950);
  assert.strictEqual(margem.ticketMedioCentavos, 10000, '(16000 - 3000 + 7000) / 2: fora a aberta, a estornada e o estorno da venda antiga');
  assert.deepStrictEqual(margem.estornos, { quantidade: 3, reembolsoCentavos: 17000 });
  assert.strictEqual(caixa.acumulado7dCentavos, 7000 - 100 + 5000 - 100 - 9000 - 5000);
  assert.strictEqual(caixa.acumulado30dCentavos, caixa.acumulado7dCentavos + 18000 - 700);
  assert.deepStrictEqual([retorno.base, retorno.horaSugerida], ['cliente', '16:30'], 'hora da c1 e created_at da c2 no fuso da empresa');

  console.log('OK leituras enxutas: toda coluna pedida existe nas migrations');
  // O PostgREST recusa coluna inexistente; o banco em memória não percebe.
  const dir = path.join(__dirname, '../../supabase/migrations');
  const sql = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
    .map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').replace(/--.*$/gm, '');
  const colunasDe = tabela => {
    const criacao = new RegExp(`create table (?:if not exists )?(?:public\\.)?${tabela}\\s*\\(([\\s\\S]*?)\\n\\);`, 'i').exec(sql);
    assert(criacao, `create table ausente: ${tabela}`);
    const colunas = new Set([...criacao[1].matchAll(/^ {2}([a-z_]+) /gm)].map(m => m[1]));
    for (const [, corpo] of sql.matchAll(new RegExp(`alter table (?:only )?(?:public\\.)?${tabela}\\s([^;]*);`, 'gi'))) {
      for (const [, coluna] of corpo.matchAll(/add column (?:if not exists )?([a-z_]+)/gi)) colunas.add(coluna);
    }
    return colunas;
  };
  assert(!colunasDe('comandos').has('horario') && !colunasDe('formas_pagamento').has('id'), 'o leitor de colunas distingue as ausentes');
  for (const { tabela, campos, ordem } of projetado.leituras) {
    const existentes = colunasDe(tabela);
    for (const coluna of campos.split(',').concat(ordem || [])) assert(existentes.has(coluna), `${tabela}.${coluna} não existe nas migrations`);
  }
}

leiturasEnxutas().then(() => {
  console.log('\nOK Insights Gate - 58/58 + 15 insights + 3 leituras = 76/76 verdes\n');
}).catch(err => { console.error(err); process.exitCode = 1; });
