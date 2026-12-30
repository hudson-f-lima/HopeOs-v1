import { api, getSession, onAuthContextChanged } from './api.js';
import { hojeNoSalao, startOfWeek, todayStr, weekDates } from './utils.js';

export const stateBus = new EventTarget();

// Legado/integração não têm papel: a UI mostra tudo, como antes do login.
export function sessionRoleIn(...roles) {
  const s = state && state.session;
  return !s || s.principal !== 'user' || roles.includes(s.role);
}

// Permissões efetivas (D-032): o servidor manda em /api/me o que a pessoa pode, já somando
// papel e permissões individuais. A tela só mostra o que o servidor permite.
// Sem a lista (API ainda sem a 012), cai no padrão de cada papel para os códigos usados aqui.
const PADRAO_SEM_LISTA = {
  'agenda:ver': ['admin', 'gestor', 'recepcao', 'profissional'],
  'comanda:fechar': ['admin', 'gestor', 'recepcao', 'profissional'], 'comanda:carteira': ['admin', 'gestor'],
  'caixa:conferir': ['admin', 'gestor', 'recepcao'], 'painel:operacional': ['admin', 'gestor', 'recepcao'],
  'espera:ver': ['admin', 'gestor', 'recepcao'], 'painel:financeiro': ['admin', 'gestor'], 'metas:definir': ['admin', 'gestor'],
  'metas:ver': ['admin', 'gestor', 'profissional'], 'ganhos:ver': ['admin', 'gestor', 'profissional'], 'comissoes:pagar': ['admin', 'gestor'],
  'ranking:ver': ['admin', 'gestor', 'profissional'], 'desempenho:ver': ['admin', 'gestor', 'profissional'],
  'empresa:configurar': ['admin', 'gestor'], 'catalogo:editar': ['admin', 'gestor'], 'comanda:estornar': ['admin', 'gestor'],
  'comanda:historico': ['admin', 'gestor'], 'equipe:permissoes': [],
  'agenda:lembretes': ['admin', 'gestor', 'recepcao'], 'clientes:contato': ['admin', 'gestor', 'recepcao'],
  'clientes:criar': ['admin', 'gestor', 'recepcao']
};
export function alcanceDaPermissao(s, codigo) {
  if (!s) return null;
  if (s.principal !== 'user') return 'total';
  if (s.permissoes) return s.permissoes[codigo] || null;
  if (!PADRAO_SEM_LISTA[codigo]?.includes(s.role)) return null;
  return s.role === 'profissional' ? 'proprio' : 'total';
}

export function sessionPode(codigo, precisaTotal = false) {
  if (!state.session) return true;
  const alcance = alcanceDaPermissao(state.session, codigo);
  return precisaTotal ? alcance === 'total' : Boolean(alcance);
}

// D-152: comanda só de hoje ou de dia passado, pelo dia do salão. O servidor é quem recusa.
export function podeFecharAtendimento(sessao, item, hoje = hojeNoSalao()) {
  return temPermissaoDeFechar(sessao, item) && !diaFuturo(item, hoje);
}

// Por que o horário em aberto não oferece fechar. Vazio quando pode, quando já encerrou ou quando falta permissão.
export function avisoDiaFuturo(sessao, item, hoje = hojeNoSalao()) {
  const encerrado = ['concluido', 'fechado', 'no_show', 'cancelado', 'reagendado'].includes(item?.status);
  return !encerrado && temPermissaoDeFechar(sessao, item) && diaFuturo(item, hoje)
    ? 'A comanda só fecha no dia do atendimento ou depois. Se o cliente veio antes, mude o horário para hoje na Agenda.' : '';
}

// O cliente veio antes: o horário futuro pode vir para hoje. Fica fora o que a remarcação não leva
// inteiro ou o servidor recusa: etapa de atendimento com vários serviços, sinal e quem já está na cadeira.
export function podeTrazerParaHoje(sessao, item, hoje = hojeNoSalao()) {
  const alcance = alcanceDaPermissao(sessao, 'agenda:editar');
  return Boolean(avisoDiaFuturo(sessao, item, hoje)) && ['agendado', 'confirmado', 'aguardando'].includes(item.status)
    && !item.grupo_id && (!item.deposit_status || item.deposit_status === 'none')
    && (alcance === 'total' || (alcance === 'proprio' && item.profissional_id === sessao.profissional_id));
}

const diaFuturo = (item, hoje) => String(item?.data || '').slice(0, 10) > hoje;

function temPermissaoDeFechar(sessao, item) {
  const alcance = alcanceDaPermissao(sessao, 'comanda:fechar');
  return alcance === 'total' || (alcance === 'proprio' && Boolean(item?.profissional_id) &&
    item.profissional_id === sessao.profissional_id);
}

export const state = {
  catalog: { clientes: [], servicos: [], produtos: [], profissionais: [], formas_pagamento: [] },
  currentWeekStart: startOfWeek(todayStr()),
  weekAgenda: {},
  weekExcecoes: [],
  excecoesStatus: 'nao_solicitado',
  excecoesFalharam: false,
  currentPayload: null,
  currentPreview: null,
  agendamentoIdParaCheckout: null,
  agendamentoIdsParaCheckout: [],
  reagendarAlvoId: null,
  agSlotsInfo: null,
  // Sessão atual: { principal: 'user'|'legacy', nome, role, empresa_id }. Só dica de UI;
  // quem decide acesso é o backend (RBAC).
  session: null,
  activeTab: 'agenda',
  dragging: null,
  resizing: null,
  selectedDay: todayStr(),
  insights: {
    occupancy: null,
    margin: null,
    cashflow: null,
    retention: null,
    attach: null,
    loading: false,
    error: null,
    updatedAt: null
  },

  // V1.3 Checkout Premium
  checkoutTab: 'servicos', // ou 'produtos'
  tip: 0, // em centavos
  splitEnabled: false,
  splits: [{ id: 's1', method: '', amount: '' }],
  cart: {
    servicos: [], // [{ servicoId, profissionalId, ... }]
    produtos: [], // [{ produtoId, quantidade, ... }]
  },
};

export const PROF_COLORS = ['#16a34a', '#f59e0b', '#dc2626', '#2563eb', '#7c3aed', '#0891b2', '#db2777'];

export function activeProfissionais() {
  return (state.catalog.profissionais || []).filter(p => p.ativo !== false);
}

export function profColor(profId) {
  const idx = activeProfissionais().findIndex(p => p.id === profId);
  return idx === -1 ? 'var(--md-outline)' : PROF_COLORS[idx % PROF_COLORS.length];
}

export function findClienteNome(id) {
  const c = state.catalog.clientes.find(x => x.id === id);
  return c ? c.nome : 'Sem cliente';
}

export function findServicoNome(id) {
  const s = state.catalog.servicos.find(x => x.id === id);
  return s ? s.nome : '—';
}

export function findProfissionalNome(id) {
  const p = state.catalog.profissionais.find(x => x.id === id);
  return p ? p.nome : '—';
}

export function findAgendaItemById(id) {
  for (const dateStr of Object.keys(state.weekAgenda)) {
    const found = (state.weekAgenda[dateStr] || []).find(i => i.id === id);
    if (found) return found;
  }
  return null;
}

export function computeEndTime(item) {
  const [h, m] = String(item.horario).slice(0, 5).split(':').map(Number);
  const duracao = item.duracao_min || 30;
  const totalMin = h * 60 + m + duracao;
  return String(Math.floor(totalMin / 60) % 24).padStart(2, '0') + ':' + String(totalMin % 60).padStart(2, '0');
}

// Dados da empresa (GET /empresa): um leitor só para a sessão. Agenda, Agora, card, espera
// entre etapas e o assistente pediam cada um o seu no boot. Pedidos simultâneos dividem a
// mesma resposta; só a resposta que deu certo fica guardada (D-084), na memória do módulo e
// presa à empresa da sessão: troca de conta ou de empresa limpa, e a página recarrega.
// Cada gravação (PATCH /empresa) devolve a empresa inteira, que passa a valer aqui.
let empresaCache = null;
let empresaPedido = null;
let empresaGeracao = 0;
const empresaDaSessao = () => getSession()?.empresa_id || null;
export function limparEmpresa() {
  empresaGeracao++;
  empresaCache = null;
  empresaPedido = null;
}
onAuthContextChanged(limparEmpresa);
function guardarEmpresa(dados, chave) {
  empresaCache = { chave, dados };
  stateBus.dispatchEvent(new CustomEvent('empresa:atualizada', { detail: dados }));
  return dados;
}
export function lerEmpresa({ forcar = false } = {}) {
  const chave = empresaDaSessao();
  if (empresaCache && empresaCache.chave !== chave) limparEmpresa();
  if (!forcar && empresaCache) return Promise.resolve(empresaCache.dados);
  if (!forcar && empresaPedido && empresaPedido.chave === chave) return empresaPedido.promessa;
  const geracao = ++empresaGeracao;
  const promessa = api('/empresa').then(dados => {
    if (geracao !== empresaGeracao || empresaDaSessao() !== chave) return dados; // resposta velha não vale
    empresaPedido = null;
    return guardarEmpresa(dados, chave);
  }, err => {
    if (geracao === empresaGeracao) empresaPedido = null;
    throw err;
  });
  empresaPedido = { chave, promessa };
  return promessa;
}
export async function salvarEmpresa(body) {
  const chave = empresaDaSessao();
  const dados = await api('/empresa', { method: 'PATCH', body });
  empresaGeracao++; // leitura em curso começou antes da gravação: não sobrescreve
  empresaPedido = null;
  if (empresaDaSessao() !== chave) return dados;
  return guardarEmpresa(dados, chave);
}
// Gravação fora de /empresa que muda um campo dela (ex.: agendamento online): a próxima
// leitura busca de novo.
export function invalidarEmpresa() { limparEmpresa(); }

let seqCatalog = 0;
let ultimaConsultaCatalogo = null;
export async function loadCatalog({ silent = false, seguirAtual = false } = {}) {
  const meu = ++seqCatalog;
  const contextoValido = capturarContextoAgenda();
  const consulta = (async () => {
    const catalog = await api('/catalog').catch(err => {
      if (meu !== seqCatalog || !contextoValido()) return null;
      throw err;
    });
    if (meu !== seqCatalog || !contextoValido()) return false;
    state.catalog = catalog;
    if (!silent) stateBus.dispatchEvent(new CustomEvent('catalog:updated', { detail: state.catalog }));
    return state.catalog;
  })();
  ultimaConsultaCatalogo = consulta;
  const resultado = await consulta;
  if (resultado || !seguirAtual || !contextoValido()) return resultado;
  // A abertura de estoque pode aproveitar uma resposta concorrente mais recente,
  // uma única vez, sem nova consulta nem confirmação de outro contexto.
  const seguinte = ultimaConsultaCatalogo;
  if (!seguinte || seguinte === consulta) return false;
  try {
    const confirmado = await seguinte;
    return contextoValido() && seguinte === ultimaConsultaCatalogo ? confirmado : false;
  } catch (err) {
    if (!contextoValido() || seguinte !== ultimaConsultaCatalogo) return false;
    throw err;
  }
}

export function notifyCatalogUpdated() {
  stateBus.dispatchEvent(new CustomEvent('catalog:updated', { detail: state.catalog }));
}

// Semana da agenda (D-055): só a resposta do pedido mais recente vale. Navegar rápido dispara
// vários pedidos; um mais antigo que chegue depois é descartado (não pinta outra semana na tela).
// `semanaCarregada` diz de que semana são os dados em weekAgenda; a tela compara com a pedida.
let seqSemana = 0;
let seqExcecoes = 0;
let versaoContexto = 0;
const chaveContextoAgenda = () => {
  const s = getSession();
  return JSON.stringify([s?.instance, s?.epoch, s?.user_id, s?.empresa_id,
    s?.unidade_id, s?.unit_id, state.session?.user_id, state.session?.empresa_id,
    state.session?.unidade_id, state.session?.unit_id]);
};
// A versão distingue até A → B → A; comparar apenas ids aceitaria a primeira resposta de A.
export function capturarContextoAgenda({ semana = false } = {}) {
  const pedidoSemana = seqSemana;
  const inicio = state.currentWeekStart;
  const versao = versaoContexto;
  const chave = chaveContextoAgenda();
  return () => versao === versaoContexto && chave === chaveContextoAgenda() &&
    (!semana || (pedidoSemana === seqSemana && inicio === state.currentWeekStart));
}
let contextoSemana = null;
onAuthContextChanged(() => {
  versaoContexto++;
  seqSemana++;
  seqExcecoes++;
  seqCatalog++;
  ultimaConsultaCatalogo = null;
  contextoSemana = null;
  state.semanaCarregada = null;
  state.weekAgenda = {};
  state.catalog = { clientes: [], servicos: [], produtos: [], profissionais: [], formas_pagamento: [] };
  state.gradeDia = {};
  state.gradeFalha = {};
  state.agendaCarregando = false;
  definirExcecoes('nao_solicitado');
});
function definirExcecoes(status, excecoes = []) {
  state.excecoesStatus = status;
  state.weekExcecoes = excecoes;
  state.excecoesFalharam = status === 'erro';
}
export function semanaPronta() {
  return state.semanaCarregada === state.currentWeekStart && Boolean(contextoSemana?.());
}

export function notifyAgendaUpdated() {
  stateBus.dispatchEvent(new CustomEvent('agenda:updated', { detail: state.weekAgenda }));
}

export async function loadWeekExcecoes(inicio = state.currentWeekStart) {
  if (!sessionPode('escala:ver') || !inicio || inicio !== state.currentWeekStart) return false;
  const meu = ++seqExcecoes;
  const semana = seqSemana;
  const contextoValido = capturarContextoAgenda();
  const valido = () => meu === seqExcecoes && semana === seqSemana &&
    state.currentWeekStart === inicio && contextoValido();
  definirExcecoes('pendente');
  stateBus.dispatchEvent(new CustomEvent('agenda:excecoes'));
  const exc = await api('/disponibilidade?de=' + encodeURIComponent(weekDates(inicio)[0]))
    .then(d => (d && d.excecoes) || [])
    .catch(() => null);
  if (!valido()) return false;
  definirExcecoes(exc === null ? 'erro' : 'carregado', exc || []);
  // Bloqueios não alteram o resumo mensal: não cancelar/refazer a leitura do mês após o paint.
  stateBus.dispatchEvent(new CustomEvent('agenda:excecoes'));
  return true;
}

export async function loadWeekAgenda(opts = {}) {
  const { deferExcecoes = false, silent = false } = opts && !(typeof Event !== 'undefined' && opts instanceof Event) ? opts : {};
  const meu = ++seqSemana;
  const contextoValido = capturarContextoAgenda();
  const inicio = state.currentWeekStart;
  const dates = weekDates(inicio);
  const pedidaEm = hojeNoSalao();
  ++seqExcecoes;
  definirExcecoes('nao_solicitado');
  state.agendaCarregando = true;
  if (!silent) stateBus.dispatchEvent(new CustomEvent('agenda:carregando'));
  const falhasDias = [];
  // Bloqueios e ausências da semana (D-046): a grade mostra e não oferece o horário bloqueado.
  // No boot (`deferExcecoes: true`), busca depois do primeiro paint via `loadWeekExcecoes`.
  const excecoes = !deferExcecoes && sessionPode('escala:ver')
    ? loadWeekExcecoes(inicio) : Promise.resolve(false);
  // A semana num pedido só (Onda 2): por dia, o mesmo que GET /agenda?data=D&marcadores=1. Falha
  // marca os 7 dias. Backend antigo sem a rota (404, deploys separados): cai nos pedidos por dia.
  const porDia = () => Promise.all(dates.map(d => api('/agenda?data=' + encodeURIComponent(d) + '&marcadores=1').catch(() => { falhasDias.push(d); return []; })));
  const results = await api('/agenda/semana?de=' + encodeURIComponent(dates[0]) + '&ate=' + encodeURIComponent(dates[dates.length - 1]) + '&marcadores=1')
    .then(semana => dates.map(d => (semana && semana[d]) || []))
    .catch(err => {
      if (err && err.status === 404) return porDia();
      falhasDias.push(...dates);
      return dates.map(() => []);
    });
  await excecoes;
  if (meu !== seqSemana || state.currentWeekStart !== inicio || !contextoValido()) return false; // resposta antiga: outra semana já foi pedida
  state.agendaCarregando = false;
  state.gradeDia = {}; // horário de trabalho do dia: recarrega junto com a agenda
  state.gradeFalha = {};
  state.weekAgenda = {};
  state.agendaFalhas = falhasDias.length; // a tela avisa: dia vazio por falha não é dia sem horários
  state.agendaFalhasDias = new Set(falhasDias);
  dates.forEach((d, i) => { state.weekAgenda[d] = results[i]; });
  state.semanaCarregada = inicio;
  state.agendaPedidaEm = pedidaEm; // agenda pedida ontem não confirma o dia de hoje (Precisa de você)
  contextoSemana = contextoValido;
  if (falhasDias.length < dates.length) state.agendaAtualizadaEm = new Date();
  if (!silent) stateBus.dispatchEvent(new CustomEvent('agenda:updated', { detail: state.weekAgenda }));
  return true;
}
