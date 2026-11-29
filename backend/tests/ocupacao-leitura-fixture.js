// Fixture e referência do gate de equivalência da D-097 (ocupação lê as comandas fora do período uma vez só).
// Semente fixa: as mesmas linhas em qualquer máquina. O mesmo arquivo roda contra o código anterior à D-097
// (commit 3285f06), de onde saíram as impressões gravadas no gate.
// Cobre de propósito:
//   - recibo com agendamentoId exato, em maiúsculas com espaços, com texto em volta ("ag:<id>", que o `ilike`
//     de substring traz e o motor não une), número no lugar do texto, JSON null (avulsa) e campo ausente (legado,
//     heurística da D-071);
//   - recibo com a PK estável do checkout (UUIDv8 da agenda), com e sem agendamentoId no snapshot;
//   - fechamento fora do período ligado a agenda dentro dele, antes e depois da janela, e dois recibos
//     para a mesma agenda (a ordem de chegada decide a candidata);
//   - estorno total e parcial (comanda_estornos), comanda aberta, agendamento cancelado e no-show com recibo,
//     agendamento longo da véspera (> 24 h) e outra empresa com os mesmos IDs no snapshot.
const { comandoIdDoAgendamento } = require('../src/services/CheckoutReplay');

const EMPRESA = 'd0970000-0000-4000-8000-000000000001';
const OUTRA_EMPRESA = 'd0970000-0000-4000-8000-000000000002';
const HOJE = '2026-11-29';
const DIA_MS = 864e5;

function mulberry32(semente) {
  let a = semente >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gerarFixture({ semente = 97, diasHistorico = 400, porDia = 12 } = {}) {
  const r = mulberry32(semente);
  const int = (min, max) => min + Math.floor(r() * (max - min + 1));
  const escolher = lista => lista[Math.floor(r() * lista.length)];
  const hex = n => Array.from({ length: n }, () => '0123456789abcdef'[int(0, 15)]).join('');
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
  const dia = d => new Date(Date.parse(HOJE + 'T00:00:00Z') + d * DIA_MS).toISOString().slice(0, 10);
  const pad = n => String(n).padStart(2, '0');
  const expediente = { ativo: true, inicio: '09:00', fim: '19:00' };
  const horario = Object.fromEntries(['seg', 'ter', 'qua', 'qui', 'sex', 'sab'].map(d => [d, expediente]).concat([['dom', { ativo: false }]]));

  const empresas = [{ id: EMPRESA, nome: 'Salão D-097', horario_por_dia: horario, slot_padrao: 30, buffer_min: 0 },
    { id: OUTRA_EMPRESA, nome: 'Outra', horario_por_dia: horario, slot_padrao: 30, buffer_min: 0 }];
  const profissionais = Array.from({ length: 4 }, (_, i) => ({ id: uuid(), empresa_id: EMPRESA, nome: 'Prof ' + i, ativo: true,
    horario: i === 3 ? null : horario, escala_publicada_em: i === 3 ? null : '2025-01-01T00:00:00Z', overrides: {} }));
  const servicos = Array.from({ length: 4 }, (_, i) => ({ id: uuid(), empresa_id: EMPRESA, nome: 'Serviço ' + i, duracao_min: 20 + 10 * i, valor_centavos: 3000 + 1000 * i }));
  const clientes = Array.from({ length: 300 }, (_, i) => ({ id: uuid(), empresa_id: EMPRESA, nome: 'Cliente ' + i, ativo: true }));

  const agendamentos = [], comandos = [], comando_itens = [], comanda_estornos = [], comanda_estorno_itens = [];
  const valores = v => ({ itens_liquidos_centavos: v, receita_empresa_centavos: v, total_comissao_centavos: 0, taxa_servico_centavos: 0, total_custo_produtos_centavos: 0, total_recebido_centavos: v });
  function comanda(a, { data, snapshot, id = uuid(), status = 'fechado', empresa = EMPRESA, cliente = a ? a.cliente_id : escolher(clientes).id }) {
    const servico = a ? servicos.find(s => s.id === a.servico_id) : escolher(servicos);
    const c = { id, empresa_id: empresa, data, hora: `${pad(int(9, 18))}:${pad(int(0, 59))}`, status, cliente_id: cliente, snapshot, ...valores(servico.valor_centavos) };
    comandos.push(c);
    const prof = a && r() < 0.9 ? a.profissional_id : escolher(profissionais).id;
    const serv = a && r() < 0.9 ? a.servico_id : servico.id;
    comando_itens.push({ id: uuid(), empresa_id: empresa, comando_id: c.id, tipo: 'servico', profissional_id: prof, servico_id: serv,
      duracao_min: r() < 0.05 ? null : int(15, 90), quantidade: 1, receita_empresa_centavos: servico.valor_centavos, valor_liquido_centavos: servico.valor_centavos });
    if (r() < 0.15) {
      comando_itens.push({ id: uuid(), empresa_id: empresa, comando_id: c.id, tipo: 'produto', profissional_id: prof, servico_id: null,
        duracao_min: null, quantidade: int(1, 3), receita_empresa_centavos: 2500, valor_liquido_centavos: 2500 });
    }
    if (empresa === EMPRESA && status === 'fechado' && r() < 0.04) {
      const item = comando_itens[comando_itens.length - 1];
      const e = { id: uuid(), empresa_id: empresa, comando_id: c.id, data: data < HOJE && r() < 0.5 ? dia(Math.min(0, (Date.parse(data) - Date.parse(HOJE)) / DIA_MS + int(0, 20))) : data,
        tipo: r() < 0.5 ? 'total' : 'parcial', itens_centavos: item.valor_liquido_centavos, receita_empresa_centavos: item.receita_empresa_centavos,
        comissao_centavos: 0, gorjeta_bruta_centavos: 0, gorjeta_liquida_centavos: 0 };
      comanda_estornos.push(e);
      comanda_estorno_itens.push({ id: uuid(), empresa_id: empresa, estorno_id: e.id, comando_item_id: item.id, quantidade: 1, receita_empresa_centavos: item.receita_empresa_centavos, valor_liquido_centavos: item.valor_liquido_centavos });
    }
    return c;
  }
  const raw = agendamentoId => ({ request: { raw: agendamentoId === undefined ? {} : { agendamentoId } } });

  for (let d = -diasHistorico; d <= 14; d++) {
    for (let k = 0; k < porDia; k++) {
      const futuro = d > 0;
      const sorteio = r();
      const status = futuro ? escolher(['pendente', 'confirmado', 'cancelado'])
        : sorteio < 0.72 ? 'concluido' : sorteio < 0.78 ? 'fechado' : sorteio < 0.88 ? 'cancelado' : sorteio < 0.93 ? 'no_show' : 'confirmado';
      const servico = escolher(servicos);
      const a = { id: uuid(), empresa_id: EMPRESA, data: dia(d), horario: `${pad(9 + (k % 10))}:${escolher(['00', '15', '30', '45'])}:00`,
        duracao_min: servico.duracao_min + int(-5, 15), status, profissional_id: escolher(profissionais).id, servico_id: servico.id,
        cliente_id: escolher(clientes).id, valor_centavos: servico.valor_centavos, created_at: dia(d - 3) + 'T12:00:00Z' };
      agendamentos.push(a);
      if (futuro) continue;
      const temRecibo = (status === 'concluido' || status === 'fechado') ? r() < 0.92 : r() < 0.12;
      if (!temRecibo) continue;
      // Data do fechamento: no dia, tardio (até 40 dias depois, sem passar de hoje) ou adiantado.
      const t = r();
      const data = t < 0.86 ? a.data : t < 0.96 ? dia(Math.min(0, d + int(1, 40))) : dia(d - int(1, 6));
      const v = r();
      if (v < 0.52) comanda(a, { data, snapshot: raw(a.id) });
      else if (v < 0.62) comanda(a, { data, snapshot: raw('  ' + a.id.toUpperCase() + ' ') });
      else if (v < 0.70) comanda(a, { data, id: comandoIdDoAgendamento(EMPRESA, a.id), snapshot: raw(a.id) });
      else if (v < 0.76) comanda(a, { data, id: comandoIdDoAgendamento(EMPRESA, a.id), snapshot: raw(undefined) });
      else if (v < 0.88) comanda(a, { data, snapshot: raw(undefined) });
      else if (v < 0.92) comanda(a, { data, snapshot: raw('ag:' + a.id) });
      else if (v < 0.94) comanda(a, { data, snapshot: raw(null) });
      else if (v < 0.95) comanda(a, { data, snapshot: raw(12345) });
      else if (v < 0.97) comanda(a, { data: dia(Math.min(0, d + int(0, 30))), snapshot: raw(a.id), status: escolher(['aberta', 'cancelada']) });
      else {
        // Dois recibos para a mesma agenda, um deles fora da janela de fechamento comum.
        comanda(a, { data: r() < 0.5 ? data : dia(Math.min(0, d + int(1, 30))), snapshot: raw(a.id) });
        comanda(a, { data: dia(Math.min(0, d + int(-3, 25))), snapshot: raw(' ' + a.id + ' ') });
      }
      // Outra empresa com o mesmo ID no snapshot: nunca pode entrar.
      if (r() < 0.02) comanda(null, { data, snapshot: raw(a.id), empresa: OUTRA_EMPRESA, cliente: null });
    }
    // Avulsas do dia.
    if (d <= 0) for (let k = int(0, 2); k > 0; k--) comanda(null, { data: dia(d), snapshot: raw(r() < 0.5 ? null : undefined) });
  }
  // Atendimento longo que começa antes da véspera do mês e invade a janela.
  agendamentos.push({ id: uuid(), empresa_id: EMPRESA, data: '2026-10-30', horario: '20:00:00', duracao_min: 2000, status: 'concluido',
    profissional_id: profissionais[0].id, servico_id: servicos[0].id, cliente_id: clientes[0].id, valor_centavos: 3000, created_at: '2026-10-20T12:00:00Z' });
  return {
    EMPRESA, OUTRA_EMPRESA, HOJE,
    tabelas: { empresas, profissionais, servicos, clientes, agendamentos, comandos, comando_itens, comanda_estornos, comanda_estorno_itens,
      disponibilidade_semanal: [], disponibilidade_excecoes: [] }
  };
}

// `list` com a semântica do PostgREST/Postgres do SupabaseRepository, para o banco em memória:
// ordem por `ordem` (as PKs são UUID canônicos, cuja ordem no Postgres é a ordem do texto em minúsculas),
// `ilike '*id*'` de substring sem diferença de caixa sobre `raw->>agendamentoId`, `limite` e projeção.
function instalarPostgrestFiel(SupabaseRepository, chamadas = []) {
  const P = SupabaseRepository.prototype;
  const anterior = P.list;
  const CAMPO = 'agendamento_checkout:snapshot->request->raw->agendamentoId::text';
  const textoDoSnapshot = v => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v));
  P.list = async function (t, f = {}, opcoes = {}) {
    const { campos, inicio, fim, comandoIds, ids, clienteIds, agendamentoIds, vinculosAgenda, foraPeriodo, duracaoMaiorQue, limite, ordem } = opcoes;
    chamadas.push({ tabela: t, opcoes: Object.keys(opcoes).filter(k => opcoes[k] !== undefined) });
    const todas = await anterior.call(this, t, f, { inicio, fim, comandoIds, ids, clienteIds, agendamentoIds, duracaoMaiorQue, foraPeriodo });
    let linhas = todas.filter(r => !vinculosAgenda || vinculosAgenda.some(v => v.comandaId === r.id || (() => {
      const texto = textoDoSnapshot(r.snapshot?.request?.raw?.agendamentoId);
      return texto != null && texto.toLowerCase().includes(String(v.agendaId).toLowerCase());
    })()));
    if (ordem) linhas = [...linhas].sort((a, b) => (a[ordem] < b[ordem] ? -1 : a[ordem] > b[ordem] ? 1 : 0));
    if (limite) linhas = linhas.slice(0, limite);
    if (!campos || campos === '*') return linhas;
    const lista = String(campos).split(',').map(c => c.trim());
    return linhas.map(r => Object.fromEntries(lista.flatMap(c => c === CAMPO
      ? [['agendamento_checkout', JSON.stringify(r.snapshot?.request?.raw?.agendamentoId) ?? null]]
      : Object.hasOwn(r, c) ? [[c, r[c]]] : [])));
  };
  return () => { P.list = anterior; };
}


// Cenários do gate: ocupação (InsightsService) e Desempenho do salão (/cockpit/desempenho), os dois
// caminhos que usam carregarVinculosDeProducao. A rota de desempenho roda pelo próprio handler do router.
const CENARIOS_OCUPACAO = [['2026-11-01', '2026-11-29'], ['2026-10-01', '2026-10-31'], ['2026-11-20', '2026-11-20'],
  ['2026-11-23', '2026-12-05'], ['2026-06-01', '2026-08-31']];
const CENARIOS_DESEMPENHO = [{ mes: 'atual' }, { mes: 'anterior' }, { inicio: '2026-09-15', fim: '2026-11-10' }];

async function calcularImpressoes(tabelas, { antes = () => {} } = {}) {
  const { createHash } = require('node:crypto');
  const clock = require('../src/config/clock');
  const { installMemoryBackend } = require('../src/dev/memoryBackend');
  const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
  const { InsightsService } = require('../src/services/InsightsService');
  const { cockpitRouter: router } = require('../src/routes/cockpit');
  const handler = router.stack.find(l => l.route && l.route.path === '/cockpit/desempenho').route.stack.at(-1).handle;
  const sha = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const saida = {};
  clock.definirRelogio(() => new Date(HOJE + 'T15:00:00Z'));
  try {
    for (const [de, ate] of CENARIOS_OCUPACAO) {
      installMemoryBackend(structuredClone(tabelas));
      const desfazer = instalarPostgrestFiel(SupabaseRepository);
      antes(SupabaseRepository);
      try {
        saida[`ocupacao ${de}..${ate}`] = sha(await new InsightsService(EMPRESA).loadOccupancyInsights(de, ate, HOJE, 12 * 60));
      } finally { desfazer(); }
    }
    for (const query of CENARIOS_DESEMPENHO) {
      installMemoryBackend(structuredClone(tabelas));
      const desfazer = instalarPostgrestFiel(SupabaseRepository);
      antes(SupabaseRepository);
      try {
        const json = await new Promise((resolve, reject) => handler({ query, auth: { empresa_id: EMPRESA } }, { json: resolve }, reject));
        saida[`desempenho ${JSON.stringify(query)}`] = sha(json);
      } finally { desfazer(); }
    }
  } finally { clock.definirRelogio(); }
  return saida;
}

module.exports = { gerarFixture, instalarPostgrestFiel, calcularImpressoes, CENARIOS_OCUPACAO, EMPRESA, OUTRA_EMPRESA, HOJE };
