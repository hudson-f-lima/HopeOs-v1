// P0 Blueprint 6.0 (auditoria de acesso): TESTE DE CARACTERIZAÇÃO da matriz rota do Painel × papel,
// do isolamento entre empresas e da ausência de campos financeiros para a recepção (Blueprint E10).
// Fixa o comportamento ATUAL. Nada aqui muda produto. Os testes cujo nome começa com [INCONSISTENTE]
// fixam um comportamento que contradiz o Blueprint ou é ambíguo (explicado no relatório p0/acesso-ux-insights.md).
//
// Rodar: node --test backend/tests/p0-acesso-matriz.test.js
//
// Hoje = quinta 2026-11-26, 12h em São Paulo. Empresa A é a do teste; empresa B tem dados "sentinela"
// (nomes e valores que nunca podem aparecer para A).
//
// Dados da empresa A (calculados à mão):
//   Carla Atrasada: 4 comandas fechadas a cada 7 dias (01/09, 08/09, 15/09, 22/09). Última visita há 65 dias
//     (22/09 → 26/11), intervalo mediano 7 → atrasada, SEM horário: entra em quemChamar e em semHorario.
//     valor180d = 4 × 10000 = 40000.
//   Ana Hoje: tem horário hoje 09:00 e 3 compras de Shampoo (01/08, 31/08, 30/09; intervalos 30 e 30 → mediano 30);
//     última há 57 dias (30/09 → 26/11) ≥ 30 → recompra vencida, preço atual 8000.
//   Comanda de hoje c-hoje: 8000 (alimenta caixa, cockpit, ritmo).
//   Dora Valiosa: 3 visitas de 50000 (01/10, 08/10, 15/10); última há 42 dias, crítica, valor180d = 150000, sem horário.
//     Ordem de "quem chamar": por atraso (recepção) Carla (65-7=58) antes de Dora (42-7=35); por prioridade (financeiro)
//     Dora (150000 × fator) antes de Carla (40000 × fator).
// Dados da empresa B: "SentinelaB Atrasado" é o espelho da Carla (atrasado, sem horário); "SentinelaB Cliente" é o espelho
// da Ana (horário hoje + 3 compras de produto de 99000) e tem uma comanda de hoje de 777700.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-p0-acesso-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { randomUUID } = require('crypto');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { generateCredential } = require('../src/auth/credentials');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const E = env.DEFAULT_EMPRESA_ID; // empresa do token legado
const EB = 'e9000000-0000-4000-8000-0000000000b1';
const UNIT = 'f9000000-0000-4000-8000-0000000000a1';
const UNIT_B = 'f9000000-0000-4000-8000-0000000000b1';
const PA = 'a9000000-0000-4000-8000-0000000000a1';
const PA2 = 'a9000000-0000-4000-8000-0000000000a2';
const PB = 'a9000000-0000-4000-8000-0000000000b1';
const S1 = 'b9000000-0000-4000-8000-0000000000a1';
const SB = 'b9000000-0000-4000-8000-0000000000b1';
const CARLA = 'd9000000-0000-4000-8000-0000000000c1';
const HOJE = '2026-11-26';
const MES = '2026-11';

const aberto = { ativo: true, inicio: '09:00', fim: '18:00' };
const fechado = { ativo: false };
const HORARIO = { dom: fechado, seg: aberto, ter: aberto, qua: aberto, qui: aberto, sex: aberto, sab: aberto };

// ---------------------------------------------------------------- dados
const cmd = (id, empresa_id, cliente_id, data, valor, extra = {}) => ({
  id, empresa_id, cliente_id, data, hora: '10:00:00', status: 'fechado',
  itens_liquidos_centavos: valor, servicos_liquidos_centavos: valor, receita_empresa_centavos: valor, total_recebido_centavos: valor, taxa_total_centavos: 0, total_comissao_centavos: 0, ...extra
});
const item = (id, empresa_id, comando_id, extra) => ({ id, empresa_id, comando_id, quantidade: 1, ...extra });

const clientes = [
  { id: CARLA, empresa_id: E, nome: 'Carla Atrasada', whatsapp: '11911110001', faltas: 0, ativo: true },
  { id: 'ca-ana', empresa_id: E, nome: 'Ana Hoje', whatsapp: '11911110002', faltas: 0, ativo: true },
  // Dora: 3 visitas semanais de 50000 em outubro; última há 42 dias (15/10 → 26/11), intervalo 7 → crítica, valor180d = 150000.
  { id: 'ca-dora', empresa_id: E, nome: 'Dora Valiosa', whatsapp: '11911110003', faltas: 0, ativo: true },
  { id: 'cb-sent', empresa_id: EB, nome: 'SentinelaB Cliente', whatsapp: '21988880001', faltas: 0, ativo: true },
  { id: 'cb-late', empresa_id: EB, nome: 'SentinelaB Atrasado', whatsapp: '21988880002', faltas: 0, ativo: true }
];
const comandos = [
  ...['2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22'].map((d, i) => cmd(`ca-c${i}`, E, CARLA, d, 10000)),
  cmd('ca-s1', E, 'ca-ana', '2026-08-01', 5000), cmd('ca-s2', E, 'ca-ana', '2026-08-31', 5000), cmd('ca-s3', E, 'ca-ana', '2026-09-30', 5000),
  cmd('ca-hoje', E, 'ca-ana', HOJE, 8000),
  ...['2026-10-01', '2026-10-08', '2026-10-15'].map((d, i) => cmd(`ca-d${i}`, E, 'ca-dora', d, 50000)),
  ...['2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22'].map((d, i) => cmd(`cb-c${i}`, EB, 'cb-late', d, 10000)),
  cmd('cb-hoje', EB, 'cb-sent', HOJE, 777700)
];
const comando_itens = [
  item('ca-i1', E, 'ca-s1', { tipo: 'produto', produto_id: 'ca-shampoo', valor_liquido_centavos: 5000 }),
  item('ca-i2', E, 'ca-s2', { tipo: 'produto', produto_id: 'ca-shampoo', valor_liquido_centavos: 5000 }),
  item('ca-i3', E, 'ca-s3', { tipo: 'produto', produto_id: 'ca-shampoo', valor_liquido_centavos: 5000 }),
  item('ca-i4', E, 'ca-hoje', { tipo: 'servico', servico_id: S1, profissional_id: PA, valor_liquido_centavos: 8000 }),
  item('cb-i9', EB, 'cb-hoje', { tipo: 'servico', servico_id: SB, profissional_id: PB, valor_liquido_centavos: 777700 })
];
// Empresa B: Sentinela (cb-sent) também tem 3 compras de produto e horário hoje, para aparecer em recompra se vazasse.
comandos.push(cmd('cb-s1', EB, 'cb-sent', '2026-08-01', 5000), cmd('cb-s2', EB, 'cb-sent', '2026-08-31', 5000), cmd('cb-s3', EB, 'cb-sent', '2026-09-30', 5000));
comando_itens.push(
  item('cb-i1', EB, 'cb-s1', { tipo: 'produto', produto_id: 'cb-shampoo', valor_liquido_centavos: 5000 }),
  item('cb-i2', EB, 'cb-s2', { tipo: 'produto', produto_id: 'cb-shampoo', valor_liquido_centavos: 5000 }),
  item('cb-i3', EB, 'cb-s3', { tipo: 'produto', produto_id: 'cb-shampoo', valor_liquido_centavos: 5000 })
);

const BANCO = {
  empresas: [
    { id: E, nome: 'Salão A', slot_padrao: 30, horario_por_dia: HORARIO },
    { id: EB, nome: 'Salão B', slot_padrao: 30, horario_por_dia: HORARIO }
  ],
  profissionais: [
    { id: PA, empresa_id: E, nome: 'Paula', ativo: true, overrides: {}, horario: {} },
    { id: PA2, empresa_id: E, nome: 'Bruno Colega', ativo: true, overrides: {}, horario: {} },
    { id: PB, empresa_id: EB, nome: 'ProfSentinelaB', ativo: true, overrides: {}, horario: {} }
  ],
  servicos: [
    { id: S1, empresa_id: E, nome: 'Corte', valor_centavos: 8000 },
    { id: SB, empresa_id: EB, nome: 'ServicoSentinelaB', valor_centavos: 777700 }
  ],
  produtos: [
    { id: 'ca-shampoo', empresa_id: E, nome: 'Shampoo A', ativo: true, preco_venda_centavos: 8000 },
    { id: 'cb-shampoo', empresa_id: EB, nome: 'ProdutoSentinelaB', ativo: true, preco_venda_centavos: 99000 }
  ],
  clientes,
  comandos,
  comando_itens,
  comanda_estornos: [], comanda_estorno_itens: [],
  comando_pagamentos: [
    { id: 'pg-a', empresa_id: E, comando_id: 'ca-hoje', forma_code: 'pix', valor_centavos: 8000, taxa_total_centavos: 0 },
    { id: 'pg-b', empresa_id: EB, comando_id: 'cb-hoje', forma_code: 'pix', valor_centavos: 777700, taxa_total_centavos: 0 }
  ],
  agendamentos: [
    { id: 'ag-a1', empresa_id: E, cliente_id: 'ca-ana', profissional_id: PA, servico_id: S1, data: HOJE, horario: '09:00:00', duracao_min: 30, status: 'agendado' },
    { id: 'ag-b1', empresa_id: EB, cliente_id: 'cb-sent', profissional_id: PB, servico_id: SB, data: HOJE, horario: '08:00:00', duracao_min: 30, status: 'agendado' }
  ],
  metas: [
    { empresa_id: E, profissional_id: PA, mes: MES, tipo: 'faturamento', valor_alvo: 150000 },
    { empresa_id: EB, profissional_id: PB, mes: MES, tipo: 'faturamento', valor_alvo: 555000 }
  ],
  formas_pagamento: [], movimentos_caixa: [], caixa_fechamentos: []
};
const clonar = x => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- identidades
const PAPEIS = ['admin', 'gestor', 'recepcao', 'recepcaoFin', 'profissional'];
const U = Object.fromEntries(PAPEIS.map((p, i) => [p, `c9000000-0000-4000-8000-00000000000${i + 1}`]));
U.adminB = 'c9000000-0000-4000-8000-0000000000b1';
const memberships = [
  { id: 'm-admin', empresa_id: E, user_id: U.admin, role: 'admin', status: 'ativo' },
  { id: 'm-gestor', empresa_id: E, user_id: U.gestor, role: 'gestor', status: 'ativo' },
  { id: 'm-recepcao', empresa_id: E, user_id: U.recepcao, role: 'recepcao', status: 'ativo' },
  // Controle: recepção com a permissão individual painel:financeiro (D-032) passa a receber o financeiro.
  { id: 'm-recepcaoFin', empresa_id: E, user_id: U.recepcaoFin, role: 'recepcao', status: 'ativo', permissoes_extras: ['painel:financeiro'] },
  { id: 'm-profissional', empresa_id: E, user_id: U.profissional, role: 'profissional', status: 'ativo', profissional_id: PA },
  { id: 'm-adminB', empresa_id: EB, user_id: U.adminB, role: 'admin', status: 'ativo' }
];
const store = createMemoryIdentityStore({
  app_users: Object.values(U).map(id => ({ id, email: `${id}@t.invalid`, nome: id, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }, { id: UNIT_B, empresa_id: EB, nome: 'UB', ativo: true }],
  empresa_memberships: memberships,
  membership_units: ['m-recepcao', 'm-recepcaoFin', 'm-profissional'].map(membership_id => ({ membership_id, unit_id: UNIT })).concat([{ membership_id: 'm-adminB', unit_id: UNIT_B }])
});
setIdentityStore(store);
const tokens = Object.fromEntries(Object.entries(U).map(([p, id]) => [`h.${p}.s`, id]));
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });

// Integrações (credencial de servidor): só dados operacionais, com e sem leitura de clientes (contato).
function integracao(nome, scopes) {
  const id = randomUUID(); const credId = randomUUID();
  const { token, secretHash } = generateCredential(credId);
  store.db.integrations.push({ id, empresa_id: E, nome, status: 'ativo' });
  store.db.integration_credentials.push({ id: credId, integration_id: id, secret_hash: secretHash, revoked_at: null, expires_at: null });
  scopes.forEach(scope => store.db.integration_scopes.push({ integration_id: id, scope }));
  return token;
}
const TOKEN_INTEG_OP = integracao('so-operacional', ['relatorios:operacional']);
const TOKEN_INTEG_OP_CONTATO = integracao('operacional-com-clientes', ['relatorios:operacional', 'clientes:read']);
const TOKEN_LEGADO = env.API_ACCESS_TOKEN;

// ---------------------------------------------------------------- servidor
let base;
let servidor;
before(async () => {
  installMemoryBackend(clonar(BANCO));
  clock.definirRelogio(() => new Date('2026-11-26T15:00:00Z')); // 12h em São Paulo
  servidor = http.createServer(app);
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/api`;
});
after(async () => {
  clock.definirRelogio();
  await new Promise(r => servidor.close(r));
});

function pedir(rota, { papel, token, headers = {} } = {}) {
  const t = token !== undefined ? token : (papel ? `h.${papel}.s` : null);
  return new Promise((resolve, reject) => {
    http.get(base + rota, { headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...headers } }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let corpo = null; try { corpo = JSON.parse(raw); } catch (_) { /* não JSON */ } resolve({ status: res.statusCode, corpo, raw }); });
    }).on('error', reject);
  });
}
async function silenciar(fn) { // 4xx/5xx esperados poluem a saída
  const w = console.warn; const e = console.error; console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { console.warn = w; console.error = e; }
}

// ---------------------------------------------------------------- a matriz
// Esperado por grupo de permissão, calculado à mão de backend/src/auth/permissoes.js (não lido do código no teste):
//   painel:operacional  (admin, gestor, recepcao)         → admin 200, gestor 200, recepcao 200, recepcaoFin 200, profissional 403
//   painel:financeiro   (admin, gestor)                   → 200, 200, 403, 200 (extra individual), 403
//   caixa:conferir      (admin, gestor, recepcao)         → 200, 200, 200, 200, 403
//   /caixa/periodo exige painel:financeiro desde a D-099 (grupo FIN)
//   comanda:historico   (admin, gestor)                   → 200, 200, 403, 403, 403
//   ganhos:ver / metas:ver / ranking:ver / desempenho:ver (admin, gestor, profissional "próprio")
//                                                          → 200, 200, 403, 403, 200
const G = {
  OP: { admin: 200, gestor: 200, recepcao: 200, recepcaoFin: 200, profissional: 403 },
  FIN: { admin: 200, gestor: 200, recepcao: 403, recepcaoFin: 200, profissional: 403 },
  CAIXA: { admin: 200, gestor: 200, recepcao: 200, recepcaoFin: 200, profissional: 403 },
  COMANDA: { admin: 200, gestor: 200, recepcao: 403, recepcaoFin: 403, profissional: 403 },
  PROPRIO: { admin: 200, gestor: 200, recepcao: 403, recepcaoFin: 403, profissional: 200 }
};
// Cada linha: rota exatamente como a PWA chama (js/ui/*.js, js/api.js), permissão (docs/ROTAS.md) e grupo.
const ROTAS = [
  // Cartões "Precisa de você", Clientes, Agenda (abertura do Painel)
  { rota: '/painel/resumo', perm: 'painel:operacional', g: 'OP' },
  { rota: '/insights/oportunidades', perm: 'painel:operacional', g: 'OP' },
  { rota: '/insights/retention', perm: 'painel:operacional', g: 'OP' },
  { rota: `/insights/occupancy?from=2026-11-01&to=${HOJE}`, perm: 'painel:operacional', g: 'OP' },
  { rota: '/insights/attach', perm: 'painel:operacional', g: 'OP' },
  { rota: `/insights/rebooking/${CARLA}`, perm: 'painel:operacional', g: 'OP' },
  { rota: `/insights/clients/${CARLA}/reliability`, perm: 'painel:operacional', g: 'OP' },
  { rota: '/dashboard', perm: 'painel:operacional', g: 'OP', variaPorPermissao: true },
  { rota: '/dashboard?visao=painel', perm: 'painel:operacional', g: 'OP', variaPorPermissao: true },
  // Cartões Dinheiro, Equipe, Simulador e folhas de gestão
  { rota: '/cockpit', perm: 'painel:financeiro', g: 'FIN' },
  { rota: `/cockpit/composicao?mes=${MES}`, perm: 'painel:financeiro', g: 'FIN' },
  { rota: '/cockpit/desempenho', perm: 'painel:financeiro', g: 'FIN' },
  { rota: '/cockpit/ritmo', perm: 'painel:financeiro', g: 'FIN' },
  { rota: `/insights/margin?from=2026-11-01&to=${HOJE}`, perm: 'painel:financeiro', g: 'FIN' },
  { rota: '/insights/cashflow?days=30', perm: 'painel:financeiro', g: 'FIN' },
  { rota: `/relatorios/cota-parte?mes=${MES}`, perm: 'painel:financeiro', g: 'FIN' },
  { rota: `/relatorios/piloto?de=2026-11-01&ate=${HOJE}&retornoDias=60`, perm: 'painel:financeiro', g: 'FIN' },
  { rota: `/relatorios/servicos-prestados?mes=${MES}`, perm: 'painel:financeiro', g: 'FIN' },
  { rota: '/snapshot', perm: 'painel:financeiro', g: 'FIN' },
  { rota: '/financeiro/resumo', perm: 'painel:financeiro', g: 'FIN' },
  { rota: `/assinaturas/relatorio?mes=${MES}`, perm: 'painel:financeiro', g: 'FIN' },
  // Cartão Caixa de hoje e Comandas e estornos
  { rota: `/caixa/fechamento?data=${HOJE}`, perm: 'caixa:conferir', g: 'CAIXA' },
  { rota: `/caixa/periodo?inicio=2026-11-01&fim=${HOJE}`, perm: 'painel:financeiro', g: 'FIN' },
  { rota: `/comandas?inicio=2026-11-01&fim=${HOJE}`, perm: 'comanda:historico', g: 'COMANDA' },
  // Folha Equipe / ganhos / metas (profissional vê só o que é dele)
  { rota: `/relatorios/meus-ganhos?mes=${MES}&profissionalId=${PA}`, perm: 'ganhos:ver', g: 'PROPRIO' },
  { rota: `/comissoes/pagamentos?profissionalId=${PA}`, perm: 'ganhos:ver', g: 'PROPRIO' },
  { rota: `/gamificacao/meta-salao?mes=${MES}`, perm: 'metas:ver', g: 'PROPRIO' },
  { rota: `/gamificacao/ranking?mes=${MES}&criterio=total`, perm: 'ranking:ver', g: 'PROPRIO' },
  { rota: `/desempenho/profissional?mes=${MES}&profissionalId=${PA}`, perm: 'desempenho:ver', g: 'PROPRIO' }
];

test('M00 a matriz cobre o que a PWA chama no Painel (rotas de js/ui/dashboard, painel*, cockpit, ganhos, caixa, estorno)', () => {
  // Cada rota da PWA do Painel está na matriz (conferido em docs/ROTAS.md; o teste abaixo, M01, prova o status).
  const doPainel = ['/painel/resumo', '/insights/oportunidades', '/insights/retention', '/insights/occupancy', '/insights/margin', '/insights/cashflow',
    '/cockpit', '/cockpit/composicao', '/cockpit/ritmo', '/cockpit/desempenho', '/dashboard', '/relatorios/cota-parte', '/relatorios/piloto',
    '/relatorios/servicos-prestados', '/relatorios/meus-ganhos', '/comissoes/pagamentos', '/gamificacao/meta-salao', '/gamificacao/ranking',
    '/desempenho/profissional', '/caixa/fechamento', '/caixa/periodo', '/comandas', '/assinaturas/relatorio'];
  for (const r of doPainel) assert.ok(ROTAS.some(x => x.rota.split('?')[0] === r), `rota fora da matriz: ${r}`);
  assert.strictEqual(ROTAS.length, 29, 'a matriz tem 29 linhas (somar rotas muda este número de propósito)');
});

// ---------------------------------------------------------------- utilitários dos testes
let observado;
function observar() {
  if (!observado) {
    observado = (async () => {
      const o = {};
      await silenciar(async () => {
        for (const r of ROTAS) for (const p of [...PAPEIS, '__sem']) o[`${r.rota}|${p}`] = await pedir(r.rota, { papel: p === '__sem' ? null : p });
      });
      return o;
    })();
  }
  return observado;
}
async function divergencias(tabela) {
  const o = await observar();
  const erros = [];
  for (const r of ROTAS) {
    for (const p of PAPEIS) {
      const esperado = tabela[r.g][p];
      const obtido = o[`${r.rota}|${p}`].status;
      if (esperado !== obtido) erros.push(`${r.rota.split('?')[0]} [${p}] esperado ${esperado}, obtido ${obtido}`);
    }
    if (o[`${r.rota}|__sem`].status !== 401) erros.push(`${r.rota.split('?')[0]} [sem token] esperado 401, obtido ${o[`${r.rota}|__sem`].status}`);
  }
  return erros;
}
// Caminhos (com [] para listas) de todas as chaves de uma resposta.
function caminhos(v, pre = '', out = new Set()) {
  if (Array.isArray(v)) v.forEach(x => caminhos(x, `${pre}[]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(`${pre}.${k}`); caminhos(x, `${pre}.${k}`, out); }
  return out;
}
// Campos considerados financeiros: pelo nome da chave. Inclui os que dependem de valor sem ter "centavos" no nome
// (prioridade = valor180d × fator de risco; segmentos RFM e candidatos a assinatura = gasto do cliente).
const CAMPO_MONETARIO = /(centavos|cents|preco|price|valor|receita|faturamento|margem|comissao|ticket|saldo|gorjeta|taxa|mrr|ganho)/i;
const FINANCEIROS_EXPLICITOS = ['valor180dCentavos', 'prioridade', 'segmentos', 'assinaturaCandidatos', 'gastoMensalMedioCentavos', 'precoAtualCentavos', 'somaEstimadaCentavos', 'estimativa'];
const ultimaChave = c => c.split('.').pop();
const financeiros = corpo => [...caminhos(corpo && corpo.data)].filter(c => CAMPO_MONETARIO.test(ultimaChave(c)) || FINANCEIROS_EXPLICITOS.includes(ultimaChave(c)));
const achar = rota => ROTAS.find(r => r.rota === rota || r.rota.split('?')[0] === rota);
const dados = async (rota, papel) => (await observar())[`${achar(rota).rota}|${papel}`].corpo.data;

// ---------------------------------------------------------------- M01/M02/M03 matriz de papéis
test('M01 papéis: cada rota do Painel responde 200/403/401 conforme a matriz calculada à mão (admin, gestor, recepção, recepção+financeiro, profissional, sem token)', async () => {
  const erros = await divergencias(G);
  assert.deepStrictEqual(erros, []);
});

test('M02 controle negativo da matriz: uma tabela errada (recepção com acesso ao financeiro) é detectada rota a rota, e o corpo de um 403/401 não leva dado', async () => {
  const errada = { ...G, FIN: { ...G.FIN, recepcao: 200 } };
  const nFin = ROTAS.filter(r => r.g === 'FIN').length;
  const erros = await divergencias(errada);
  assert.strictEqual(erros.length, nFin, `uma divergência por rota financeira: ${erros.join('; ')}`);
  assert.ok(erros.every(e => e.includes('[recepcao]')));
  const o = await observar();
  for (const [chave, r] of Object.entries(o)) {
    if (r.status === 200) { assert.ok(r.corpo && r.corpo.ok === true && r.corpo.data !== undefined, chave); continue; }
    assert.ok(r.corpo && r.corpo.ok === false && r.corpo.data === undefined, `${chave}: erro sem "data"`);
  }
});

test('M03 profissional: só o escopo próprio — profissionalId de colega na query é ignorado; recepção não chega a ganhos, metas nem ranking', async () => {
  const meus = await pedir(`/relatorios/meus-ganhos?mes=${MES}&profissionalId=${PA2}`, { papel: 'profissional' });
  assert.strictEqual(meus.status, 200);
  assert.strictEqual(meus.corpo.data.nome, 'Paula', 'o profissional vê os próprios ganhos, não os do colega pedido na query');
  const adminColega = await pedir(`/relatorios/meus-ganhos?mes=${MES}&profissionalId=${PA2}`, { papel: 'admin' });
  assert.strictEqual(adminColega.corpo.data.nome, 'Bruno Colega', 'controle: o admin consegue pedir o colega');
  const desemp = await pedir(`/desempenho/profissional?mes=${MES}&profissionalId=${PA2}`, { papel: 'profissional' });
  assert.strictEqual(desemp.status, 200);
  assert.ok(!desemp.raw.includes('Bruno Colega'));
  // Meta do salão (D-027): o profissional recebe os totais do salão, sem nome nem valor por pessoa.
  const meta = await dados('/gamificacao/meta-salao', 'profissional');
  assert.deepStrictEqual(Object.keys(meta).sort(), ['mes', 'metaCentavos', 'percentual', 'profissionaisComMeta', 'realizadoCentavos', 'reconhecida', 'temMetas']);
  assert.deepStrictEqual([meta.metaCentavos, meta.realizadoCentavos], [150000, 8000], 'soma das metas do salão e o realizado do mês: dado financeiro do salão chega ao profissional por decisão (D-027)');
  // Ranking: a equipe só vê se o salão ligou (ranking_visivel_equipe); desligado = lista vazia, não 403.
  assert.deepStrictEqual(await dados('/gamificacao/ranking', 'profissional'), { mes: MES, criterio: 'total', visivelEquipe: false, ranking: [] });
});

// ---------------------------------------------------------------- tenant
const MARCADOR_B = {
  '/painel/resumo': 'SentinelaB',
  '/insights/oportunidades': 'SentinelaB Cliente',
  '/insights/retention': 'SentinelaB Atrasado',
  '/cockpit': 'ProfSentinelaB',
  '/caixa/fechamento': '777700',
  '/snapshot': 'SentinelaB'
};
const VENENO = `empresa_id=${EB}&empresaId=${EB}&tenant_id=${EB}&empresa=${EB}`;
const SENTINELAS_B = ['SentinelaB', '777700', '21988880001', '21988880002', '99000', EB];
const SENTINELAS_A = ['Carla Atrasada', 'Ana Hoje', 'Dora Valiosa', 'Paula', '11911110001', '11911110002', '11911110003'];
const junta = (rota, q) => rota + (rota.includes('?') ? '&' : '?') + q;

test('M04 tenant: com empresa_id/empresaId/tenant_id/empresa da empresa B na query, o admin de A recebe exatamente o mesmo JSON, sem nenhum dado de B (todas as rotas da matriz)', async () => {
  await silenciar(async () => {
    for (const r of ROTAS) {
      const base = await pedir(r.rota, { papel: 'admin' });
      assert.strictEqual(base.status, 200, r.rota);
      const veneno = await pedir(junta(r.rota, VENENO), { papel: 'admin' });
      assert.strictEqual(veneno.status, 200, r.rota);
      assert.deepStrictEqual(veneno.corpo.data, base.corpo.data, `${r.rota}: a query mudou a resposta`);
      for (const s of SENTINELAS_B) assert.ok(!veneno.raw.includes(s), `${r.rota}: vazou "${s}" da empresa B`);
    }
  });
});

test('M05 tenant (controle negativo): o dado de B existe e aparece para o admin de B, sem nada de A; o isolamento não é falta de dado', async () => {
  await silenciar(async () => {
    for (const [rota, marcador] of Object.entries(MARCADOR_B)) {
      const r = achar(rota);
      const b = await pedir(r.rota, { papel: 'adminB' });
      assert.strictEqual(b.status, 200, rota);
      assert.ok(b.raw.includes(marcador), `${rota}: o marcador "${marcador}" de B deveria aparecer para o admin de B`);
      for (const s of SENTINELAS_A) assert.ok(!b.raw.includes(s), `${rota}: vazou "${s}" da empresa A para B`);
      const veneno = await pedir(junta(r.rota, `empresa_id=${E}&empresaId=${E}`), { papel: 'adminB' });
      assert.deepStrictEqual(veneno.corpo.data, b.corpo.data, `${rota}: B pediu A pela query e a resposta mudou`);
      const a = await pedir(r.rota, { papel: 'admin' });
      assert.ok(!a.raw.includes(marcador), `${rota}: o marcador de B apareceu para A`);
    }
  });
});

test('M06 tenant: X-Empresa-Id e X-Unidade-Id são só seletores dentro das memberships; empresa ou unidade alheia é 403 (usuário e integração), a própria passa', async () => {
  await silenciar(async () => {
    const alheia = await pedir('/painel/resumo', { papel: 'admin', headers: { 'x-empresa-id': EB } });
    assert.deepStrictEqual([alheia.status, alheia.corpo.error.code], [403, 'EMPRESA_NOT_AUTHORIZED']);
    const propria = await pedir('/painel/resumo', { papel: 'admin', headers: { 'x-empresa-id': E } });
    assert.strictEqual(propria.status, 200);
    const unidade = await pedir('/painel/resumo', { papel: 'recepcao', headers: { 'x-unidade-id': UNIT_B } });
    assert.deepStrictEqual([unidade.status, unidade.corpo.error.code], [403, 'UNIT_NOT_AUTHORIZED']);
    const integ = await pedir('/painel/resumo', { token: TOKEN_INTEG_OP, headers: { 'x-empresa-id': EB } });
    assert.deepStrictEqual([integ.status, integ.corpo.error.code], [403, 'EMPRESA_NOT_AUTHORIZED']);
    // Controle negativo: o admin de B também não consegue selecionar A.
    const cruzado = await pedir('/painel/resumo', { papel: 'adminB', headers: { 'x-empresa-id': E } });
    assert.strictEqual(cruzado.status, 403);
  });
});

// ---------------------------------------------------------------- campos financeiros
const OPERACIONAIS = [
  '/painel/resumo', '/insights/oportunidades', '/insights/retention', `/insights/occupancy?from=2026-11-01&to=${HOJE}`, '/insights/attach',
  `/insights/rebooking/${CARLA}`, `/insights/clients/${CARLA}/reliability`, '/dashboard', '/dashboard?visao=painel'
];

test('M07 recepção não recebe nenhum campo monetário nas rotas operacionais do Painel (nem por nome de chave, nem os derivados de valor)', async () => {
  const achados = [];
  for (const rota of OPERACIONAIS) {
    const o = (await observar())[`${rota}|recepcao`];
    assert.strictEqual(o.status, 200, rota);
    for (const c of financeiros(o.corpo)) achados.push(`${rota} ${c}`);
  }
  assert.deepStrictEqual(achados, []);
});

test('M08 campos financeiros (lista e controle negativo): gestor, admin e recepção com painel:financeiro recebem exatamente os caminhos extras abaixo; é a permissão, não o papel, que liga o financeiro', async () => {
  const so = async (rota, papel) => {
    const rec = new Set(caminhos(await dados(rota, 'recepcao')));
    return [...caminhos(await dados(rota, papel))].filter(c => !rec.has(c)).sort();
  };
  // Calculado à mão do código: RetentionService.calcularRetencao e oportunidades.js (flag financeiro).
  const retencaoExtra = ['.assinaturaCandidatos', '.assinaturaCandidatos[].clienteId', '.assinaturaCandidatos[].gastoMensalMedioCentavos', '.assinaturaCandidatos[].nome', '.assinaturaCandidatos[].visitas180d',
    '.quemChamar[].prioridade', '.quemChamar[].valor180dCentavos',
    '.segmentos', '.segmentos[].label', '.segmentos[].n', '.segmentos[].nome', '.segmentos[].valor180dCentavos'];
  // D-108: o contrato único traz o impacto em R$ (centavos, base e se é estimativa) só com painel:financeiro.
  const oportunidadesExtra = ['.estimativa', '.insights[].impacto.base', '.insights[].impacto.centavos', '.insights[].impacto.estimativa',
    '.recompra[].precoAtualCentavos', '.semHorario[].prioridade', '.semHorario[].valor180dCentavos', '.somaEstimadaCentavos'];
  for (const papel of ['gestor', 'admin', 'recepcaoFin']) {
    assert.deepStrictEqual(await so('/insights/retention', papel), retencaoExtra, `retention ${papel}`);
    assert.deepStrictEqual(await so('/insights/oportunidades', papel), oportunidadesExtra, `oportunidades ${papel}`);
    assert.deepStrictEqual(await so('/painel/resumo', papel), retencaoExtra.map(c => '.retencao.data' + c).concat(oportunidadesExtra.map(c => '.oportunidades.data' + c)).sort(), `resumo ${papel}`);
  }
  assert.deepStrictEqual(await dados('/dashboard', 'recepcao'), { kpis: { realizadosPct: 0 } }, 'o /dashboard da recepção só traz o indicador operacional');
  assert.ok(Object.keys(await dados('/dashboard', 'gestor')).includes('finance'), 'controle: o gestor recebe o bloco financeiro do /dashboard');
  // As rotas sem dinheiro no payload são idênticas para recepção e gestão (nada a recortar).
  for (const rota of OPERACIONAIS.slice(3, 7)) {
    assert.deepStrictEqual(await dados(rota, 'recepcao'), await dados(rota, 'gestor'), rota);
  }
});

test('M09 [INCONSISTENTE] a ordem de "quem chamar" muda com o papel: atraso para a recepção, prioridade (valor × risco) para quem tem financeiro; o mesmo cartão mostra listas diferentes', async () => {
  const nomes = async papel => (await dados('/insights/retention', papel)).quemChamar.map(q => q.nome);
  // Carla: atraso 58 dias, valor 40000. Dora: atraso 35, valor 150000. Ambas críticas.
  assert.deepStrictEqual(await nomes('recepcao'), ['Carla Atrasada', 'Dora Valiosa']);
  assert.deepStrictEqual(await nomes('gestor'), ['Dora Valiosa', 'Carla Atrasada']);
  assert.deepStrictEqual(await nomes('recepcaoFin'), ['Dora Valiosa', 'Carla Atrasada']);
});

test('M10 contagem cega (D-099): antes do fechamento a recepção recebe do caixa só o fundo que informou (sem esperado, total ou forma); /caixa/periodo é da gestão; quem tem painel:financeiro vê tudo', async () => {
  const cega = await dados('/caixa/fechamento', 'recepcao');
  assert.strictEqual(cega.contagemCega, true);
  assert.strictEqual(cega.fechado, false);
  assert.deepStrictEqual(financeiros({ data: cega }), ['.fundoTrocoCentavos'], 'único campo monetário: o fundo de troco que a própria recepção digitou');
  assert.strictEqual(cega.quantidadeComandas, 1, 'a quantidade de comandas continua chegando (a comanda de hoje)');
  for (const c of ['totalBrutoCentavos', 'porForma', 'dinheiro', 'liquidoEsperadoCentavos', 'saldoDoDiaCentavos']) assert.ok(!(c in cega), `${c} não chega à recepção antes de fechar`);
  assert.strictEqual((await observar())[`${achar('/caixa/periodo').rota}|recepcao`].status, 403);
  // Controle negativo: a mesma rota com painel:financeiro (gestor e recepção com o extra) traz o dinheiro do dia,
  // o profissional não passa na porta e a recepção continua fora das rotas de gestão.
  for (const papel of ['gestor', 'recepcaoFin']) {
    const f = await dados('/caixa/fechamento', papel);
    assert.strictEqual(f.contagemCega, false, papel);
    assert.strictEqual(f.totalBrutoCentavos, 8000, `${papel}: o total bruto do dia (8000 da comanda de hoje)`);
    assert.ok(financeiros({ data: f }).length >= 8, papel);
  }
  assert.strictEqual((await pedir(`/caixa/fechamento?data=${HOJE}`, { papel: 'profissional' })).status, 403);
  assert.strictEqual((await pedir('/cockpit', { papel: 'recepcao' })).status, 403);
});

// ---------------------------------------------------------------- WhatsApp (clientes:contato)
test('M11 WhatsApp: só com clientes:contato (recepção sim; integração só com clientes:read); sem a permissão o campo some; o profissional recebe o cliente só com nome', async () => {
  await silenciar(async () => {
    const whatsapps = corpo => [...JSON.stringify(corpo).matchAll(/"whatsapp":(null|"[^"]*")/g)].map(m => m[1]);
    for (const papel of ['recepcao', 'gestor']) {
      const r = await pedir('/painel/resumo', { papel });
      assert.ok(whatsapps(r.corpo).includes('"11911110001"'), `${papel} deveria ver o WhatsApp da Carla`);
    }
    // Integração só com relatorios:operacional: opera o Painel e NÃO recebe WhatsApp nem financeiro.
    for (const rota of ['/painel/resumo', '/insights/retention', '/insights/oportunidades']) {
      const r = await pedir(rota, { token: TOKEN_INTEG_OP });
      assert.strictEqual(r.status, 200, rota);
      assert.deepStrictEqual(whatsapps(r.corpo), [], `${rota}: WhatsApp para integração sem clientes:read`);
      assert.deepStrictEqual(financeiros(r.corpo), [], `${rota}: financeiro para integração sem relatorios:full`);
    }
    // Controle negativo: com clientes:read a mesma integração recebe WhatsApp (e continua sem financeiro).
    const com = await pedir('/insights/retention', { token: TOKEN_INTEG_OP_CONTATO });
    assert.deepStrictEqual(whatsapps(com.corpo), ['"11911110001"', '"11911110003"']);
    assert.deepStrictEqual(financeiros(com.corpo), []);
    const fin = await pedir('/cockpit', { token: TOKEN_INTEG_OP_CONTATO });
    assert.deepStrictEqual([fin.status, fin.corpo.error.code], [403, 'INSUFFICIENT_SCOPE']);
    // Nenhum papel de usuário tem painel:operacional sem clientes:contato: o ramo "sem contato" do Painel só é
    // alcançável por integração. O profissional (sem contato) nem entra no Painel e, em /clientes, recebe só o nome.
    assert.strictEqual((await pedir('/painel/resumo', { papel: 'profissional' })).status, 403);
    const prof = await pedir('/clientes', { papel: 'profissional' });
    assert.strictEqual(prof.status, 200);
    assert.deepStrictEqual(Object.keys(prof.corpo.data[0]).sort(), ['ativo', 'id', 'nome']);
    const admin = await pedir('/clientes', { papel: 'admin' });
    assert.ok('whatsapp' in admin.corpo.data[0], 'controle: o admin recebe o WhatsApp no mesmo endpoint');
  });
});

test('M12 [INCONSISTENTE] o token legado (API_ACCESS_TOKEN, sem papel) recebe financeiro e WhatsApp em /painel/resumo e abre todas as rotas da matriz; só a de usuário humano (desempenho) o recusa', async () => {
  await silenciar(async () => {
    const r = await pedir('/painel/resumo', { token: TOKEN_LEGADO });
    assert.strictEqual(r.status, 200);
    assert.ok(financeiros(r.corpo).length >= 8, 'financeiro entregue a um principal sem papel');
    assert.ok(r.raw.includes('11911110001'), 'WhatsApp entregue a um principal sem papel');
    for (const x of ROTAS.filter(q => q.perm !== 'desempenho:ver')) {
      const resp = await pedir(x.rota, { token: TOKEN_LEGADO });
      assert.strictEqual(resp.status, 200, x.rota);
    }
    const d = await pedir(`/desempenho/profissional?mes=${MES}&profissionalId=${PA}`, { token: TOKEN_LEGADO });
    assert.deepStrictEqual([d.status, d.corpo.error.code], [403, 'USER_PRINCIPAL_REQUIRED']);
    // O tenant do token legado é o do servidor: empresa_id da query não troca de empresa.
    const veneno = await pedir(`/painel/resumo?${VENENO}`, { token: TOKEN_LEGADO });
    assert.deepStrictEqual(veneno.corpo.data, r.corpo.data);
    assert.ok(!veneno.raw.includes('SentinelaB'));
  });
});

// ---------------------------------------------------------------- logs
test('M13 (D-100) erro 500 em rota autenticada do Painel não grava a exceção inteira no log: sem WhatsApp, sem detail e sem a mensagem do banco; só req id, método, rota, status, code e name. 23505 sem tratamento vira 409 genérico', async () => {
  const util = require('util');
  const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
  const P = SupabaseRepository.prototype;
  const original = P.list;
  const PII = '11987654321';
  const linhas = [];
  const w = console.warn; const e = console.error;
  console.warn = (...a) => linhas.push(util.format(...a)); console.error = (...a) => linhas.push(util.format(...a));
  let r1; let r2; let r3; let r4; let r5;
  let modo = '500';
  try {
    // O Postgres repete o valor da chave no detalhe do erro (o mesmo caso do RT-10). `detail`/`hint` são os campos do pg.
    P.list = async function (tabela, ...resto) {
      if (tabela === 'clientes') {
        const err = new Error(`duplicate key value violates unique constraint "clientes_whatsapp" Key (whatsapp)=(${PII})`);
        err.detail = `Key (empresa_id, whatsapp)=(x, ${PII}) already exists.`; err.hint = `hint ${PII}`; err.details = `Key (empresa_id, whatsapp)=(x, ${PII})`;
        if (modo === '23505') err.code = '23505';
        throw err;
      }
      return original.call(this, tabela, ...resto);
    };
    r1 = await pedir('/insights/retention', { papel: 'recepcao' });
    r2 = await pedir('/painel/resumo', { papel: 'recepcao' });
    modo = '23505';
    r4 = await pedir('/insights/retention', { papel: 'recepcao' });
    // Controle negativo do próprio teste: com o log antigo (objeto inteiro) o mesmo valor apareceria.
    r5 = util.format('[500] x', Object.assign(new Error(`Key (whatsapp)=(${PII})`), { detail: PII }));
  } finally { P.list = original; r3 = await pedir('/painel/resumo', { papel: 'recepcao' }); console.warn = w; console.error = e; }
  assert.strictEqual(r1.status, 500);
  assert.ok(!r1.raw.includes(PII), 'a resposta ao cliente não leva o dado');
  assert.strictEqual(r2.status, 200, '/painel/resumo devolve ok com a parte em erro');
  assert.ok(!r2.raw.includes(PII));
  const log = linhas.join('\n');
  assert.ok(!log.includes(PII), `o log não pode conter o WhatsApp:\n${log}`);
  assert.ok(!/duplicate key|Key \(|already exists|hint /.test(log), 'nem a mensagem, nem o detail, nem o hint do banco');
  assert.ok(/\[500\] req=\S+ GET \/api\/insights\/retention code=sem_codigo name=Error stack=/.test(log), 'linha do 500: req id, método, rota, status, code e name');
  assert.ok(/\(parte do resumo\) code=sem_codigo name=Error/.test(log), 'o /painel/resumo grava a parte que falhou só pelo resumo');
  // 23505 sem tratamento: 409 com texto genérico (o log, em aviso, leva só o código do pg).
  assert.deepStrictEqual([r4.status, r4.corpo.error.code], [409, 'REGISTRO_DUPLICADO']);
  assert.ok(!r4.raw.includes(PII) && !/duplicate key|Key \(/.test(r4.raw));
  assert.ok(/\[409\] req=\S+ REGISTRO_DUPLICADO: [^\n]* \(pg 23505\)/.test(log));
  // Controle negativo: o formato antigo (erro inteiro) conteria o dado; e, restaurado o repositório, o pedido volta a 200.
  assert.ok(r5.includes(PII), 'controle: o detector enxerga o dado quando o erro entra inteiro');
  assert.strictEqual(r3.status, 200);
  assert.strictEqual(r3.corpo.data.retencao.ok, true);
});
