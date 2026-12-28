// Cabeçalho da agenda (D-050, D-053): data → profissionais → grade.
//   - Calendário do mês para NAVEGAR (HopeDateCalendar, D-127): tocar na data (ou no ícone) abre; tocar
//     num dia leva a agenda para ele. Um ponto por dia (conflito > fechado > especial > com agendamentos);
//     o resto vai no aria-label. A gestão de datas fica em Gestão → Escalas, com o mesmo componente.
//   - Profissionais: seleção múltipla num painel compacto; o resumo diz quantos estão na grade.
//   - Escopo único: grade, contadores dos dias, total do dia e da semana usam os MESMOS
//     profissionais (profsNaGrade). Profissional com escopo próprio só vê a própria coluna: o
//     servidor não manda os horários dos colegas, então a coluna deles pareceria livre sem estar.
//   - Busca: só nos agendamentos da semana carregada, e a tela diz isso.
//   - Painéis (mês, busca, informações, profissionais) abrem um por vez.
import { state, loadWeekAgenda, activeProfissionais, sessionPode, findClienteNome, findServicoNome, findProfissionalNome, capturarContextoAgenda } from '../state.js';
import { escapeHtml, startOfWeek, showBanner, weekDates, formatDDMM, WEEKDAY_LABELS, todayStr } from '../utils.js';
import { api } from '../api.js';
import { buscar, BUSCA_CLIENTE, AVISO_PARECIDOS } from '../components/fuzzy-field.js';
import { createHopeDateCalendar, DOT_SHORT_LABELS } from './components/dateCalendar.js';
import { pickDot, DOT_PRIORITY } from '../calendar-grid.js';

const el = id => document.getElementById(id);
let cal = null;
let calSeq = 0;
let aoMudar = () => {};

// Profissional sem visão da agenda toda (D-030): só a coluna dele.
function soProprio() {
  const s = state.session;
  return Boolean(s && s.principal === 'user' && s.role === 'profissional' && s.profissional_id && !sessionPode('agenda:ver', true));
}

// Profissionais que a grade mostra (e que os contadores contam).
export function profsNaGrade() {
  const todos = activeProfissionais();
  if (soProprio()) return todos.filter(p => p.id === state.session.profissional_id);
  normalizarSelecao(todos);
  const sel = state.profsVisiveis;
  return !sel || !sel.size ? todos : todos.filter(p => sel.has(p.id));
}

// Profissional desativado (ou removido do catálogo) sai da seleção (D-055). Se não sobrar ninguém
// selecionado, volta a "Todos" — a grade nunca fica vazia por causa de uma seleção antiga.
function normalizarSelecao(todos) {
  const sel = state.profsVisiveis;
  if (!sel || !sel.size) return;
  const ativos = new Set(todos.map(p => p.id));
  for (const id of [...sel]) if (!ativos.has(id)) sel.delete(id);
}

export function profsFiltrados() {
  if (soProprio()) return [state.session.profissional_id];
  const sel = state.profsVisiveis;
  return !sel || !sel.size ? null : [...sel];
}

async function irPara(data) {
  state.selectedDay = data;
  state.currentWeekStart = startOfWeek(data);
  fecharPaineis();
  try { await loadWeekAgenda(); } catch (err) { showBanner('Agenda: ' + err.message, 'error'); }
}

const PAINEIS = [['agMes', ['btnAgMes', 'btnAgData']], ['agBusca', ['btnAgBuscar']], ['agInfo', ['btnAgInfo']], ['agFiltroProfs', ['btnAgProfs']]];

function fecharPaineis(exceto) {
  for (const [painel, botoes] of PAINEIS) {
    if (painel === exceto || !el(painel)) continue;
    el(painel).classList.add('hidden');
    botoes.forEach(b => el(b) && el(b).setAttribute('aria-expanded', 'false'));
  }
}

function alternar(painel) {
  const box = el(painel);
  if (!box) return false;
  const abrir = box.classList.contains('hidden');
  fecharPaineis(painel);
  box.classList.toggle('hidden', !abrir);
  PAINEIS.find(([p]) => p === painel)[1].forEach(b => el(b) && el(b).setAttribute('aria-expanded', String(abrir)));
  return abrir;
}

// Dados do dia vindos de /disponibilidade/mes: o ponto único e o texto para leitor de tela.
const UNIDADE_TXT = { aberta: 'aberto', especial: 'horário especial', fechada: 'fechado', sem_horario: 'sem expediente' };
function metaDoDia(d) {
  const partes = [UNIDADE_TXT[d.unidade] || 'aberto'];
  if (d.agendamentos) partes.push(d.agendamentos + ' agendamento(s)');
  if (d.conflitos) partes.push(d.conflitos + ' conflito(s)');
  if (d.ausencias) partes.push(d.ausencias + ' ausência(s) ou bloqueio(s)');
  if (d.motivo) partes.push(d.motivo);
  return {
    dot: pickDot({ conflicts: d.conflitos, closed: d.unidade === 'fechada', special: d.unidade === 'especial', appointments: d.agendamentos }),
    label: partes.join(', '), appointmentsCount: d.agendamentos, muted: d.unidade === 'sem_horario'
  };
}

async function carregarMes(ym) {
  if (!cal) return;
  const n = ++calSeq;
  const contextoValido = capturarContextoAgenda();
  const filtro = profsFiltrados();
  cal.setStatus({ tipo: 'loading' });
  try {
    const r = await api('/disponibilidade/mes?mes=' + ym + (filtro ? '&profissionalIds=' + encodeURIComponent(filtro.join(',')) : ''));
    if (n !== calSeq || !contextoValido()) return;
    const meta = {};
    for (const d of r.dias || []) meta[d.data] = metaDoDia(d);
    cal.setDayMeta(meta);
  } catch (err) {
    if (n === calSeq && contextoValido()) cal.setStatus({ tipo: 'error', mensagem: 'Não deu para carregar o mês: ' + err.message + '.' });
  }
}

function montarMes() {
  const box = el('agMes');
  box.innerHTML = '<div id="agMesCal"></div><p class="hcal-legenda">'
    + DOT_PRIORITY.map(k => '<span data-dot="' + k + '"><i aria-hidden="true"></i>' + escapeHtml(DOT_SHORT_LABELS[k]) + '</span>').join('') + '</p>';
  cal = createHopeDateCalendar(el('agMesCal'), {
    mode: 'single', today: todayStr, label: 'Calendário do mês', hint: false,
    selection: { date: state.selectedDay },
    onSelect: sel => irPara(sel.date),
    onMonthChange: (ano, mes) => carregarMes(ano + '-' + String(mes).padStart(2, '0'))
  });
}

function alternarMes() {
  if (!alternar('agMes')) return;
  if (!cal) montarMes();
  cal.setSelection({ date: state.selectedDay });
  carregarMes(cal.month());
}

export function desenharFiltro() {
  const box = el('agFiltroProfs');
  const resumo = el('agProfsResumo');
  const linha = el('btnAgProfs');
  if (!box) return;
  const profs = activeProfissionais();
  const proprio = soProprio();
  // Com um profissional só (ou escopo próprio) não há o que escolher: o resumo diz quem é.
  if (linha) linha.disabled = proprio || profs.length < 2;
  if (proprio || profs.length < 2) {
    box.innerHTML = '';
    box.classList.add('hidden');
    if (resumo) resumo.textContent = proprio ? 'só você' : (profs[0] ? profs[0].nome : 'nenhum ativo');
    return;
  }
  const sel = state.profsVisiveis || new Set();
  const n = profsNaGrade().length;
  if (resumo) resumo.textContent = !sel.size ? 'Todos (' + profs.length + ')' : n + (n === 1 ? ' selecionado' : ' selecionados');
  box.innerHTML = '<button type="button" class="chip' + (!sel.size ? ' selected' : '') + '" data-agf="" aria-pressed="' + !sel.size + '">Todos</button>'
    + profs.map(p => '<button type="button" class="chip' + (sel.has(p.id) ? ' selected' : '') + '" data-agf="' + escapeHtml(p.id) + '" aria-pressed="' + sel.has(p.id) + '">' + (sel.has(p.id) ? '✓ ' : '') + escapeHtml(p.nome) + '</button>').join('');
}

export function recarregarMesSeAberto() { if (cal && el('agMes') && !el('agMes').classList.contains('hidden')) carregarMes(cal.month()); }

// --- Busca na semana carregada --------------------------------------------------------------
function desenharBusca() {
  const dias = weekDates(state.currentWeekStart);
  const escopo = el('agBuscaEscopo');
  if (escopo) escopo.textContent = 'Busca nos agendamentos da semana ' + formatDDMM(dias[0]) + '–' + formatDDMM(dias[6]) + ' que você pode ver. Para outra semana, mude a data.';
  const out = el('agBuscaResultado');
  const termo = el('agBuscaTermo').value.trim();
  if (!out) return;
  if (termo.length < 2) { out.innerHTML = '<p class="agx-escopo">Digite ao menos 2 letras.</p>'; return; }
  const clientes = new Map((state.catalog.clientes || []).map(c => [c.id, c]));
  const ativos = dias.flatMap(d => state.weekAgenda[d] || []).filter(a => a.status !== 'cancelado' && a.status !== 'reagendado');
  const { certos, parecidos } = buscar(termo, ativos, {
    texto: a => [findClienteNome(a.cliente_id), clientes.get(a.cliente_id)?.apelido, findServicoNome(a.servico_id)].filter(Boolean).join(' '),
    fone: a => BUSCA_CLIENTE.fone(clientes.get(a.cliente_id) || {}),
    max: ativos.length
  });
  if (!certos.length && !parecidos.length) { out.innerHTML = '<p class="agx-escopo">Nada encontrado nesta semana.</p>'; return; }
  // Dentro de cada grupo, a ordem é a do relógio.
  const lista = achados => '<ul class="agx-lista">' + achados.sort((x, y) => (x.data + x.horario).localeCompare(y.data + y.horario)).slice(0, 20).map(a => {
    const dt = new Date(a.data + 'T12:00:00');
    return '<li><button type="button" class="agx-achado" data-agb-id="' + escapeHtml(a.id) + '" data-agb-dia="' + escapeHtml(a.data) + '">'
      + '<b>' + WEEKDAY_LABELS[dt.getDay()] + ' ' + formatDDMM(a.data) + ' · ' + escapeHtml(String(a.horario).slice(0, 5)) + '</b> '
      + escapeHtml(findClienteNome(a.cliente_id)) + '<span>' + escapeHtml(findServicoNome(a.servico_id)) + ' · ' + escapeHtml(findProfissionalNome(a.profissional_id)) + '</span></button></li>';
  }).join('') + '</ul>';
  out.innerHTML = (certos.length ? lista(certos) : '')
    + (certos.length > 20 ? '<p class="agx-escopo">Mostrando 20 de ' + certos.length + '. Refine a busca.</p>' : '')
    + (parecidos.length ? '<p class="agx-escopo" data-parecidos>' + AVISO_PARECIDOS + '</p>' + lista(parecidos) : '');
}

export function initAgendaMes({ aoFiltrar, aoAbrirAgendamento }) {
  if (!el('agMes')) return;
  aoMudar = aoFiltrar;
  state.profsVisiveis = state.profsVisiveis || new Set();
  el('btnAgMes').addEventListener('click', alternarMes);
  el('btnAgData')?.addEventListener('click', alternarMes);
  el('btnAgInfo')?.addEventListener('click', () => alternar('agInfo'));
  el('btnAgProfs')?.addEventListener('click', () => { desenharFiltro(); alternar('agFiltroProfs'); });
  el('btnAgBuscar')?.addEventListener('click', () => {
    if (alternar('agBusca')) { desenharBusca(); el('agBuscaTermo').focus(); }
  });
  el('agBuscaTermo')?.addEventListener('input', desenharBusca);
  el('agBuscaResultado')?.addEventListener('click', ev => {
    const b = ev.target.closest('[data-agb-id]');
    if (!b) return;
    state.selectedDay = b.dataset.agbDia;
    fecharPaineis();
    aoMudar();
    aoAbrirAgendamento(b.dataset.agbId);
  });
  el('agFiltroProfs').addEventListener('click', ev => {
    const b = ev.target.closest('[data-agf]');
    if (!b) return;
    const id = b.dataset.agf;
    if (!id) state.profsVisiveis.clear();
    else if (state.profsVisiveis.has(id)) state.profsVisiveis.delete(id);
    else state.profsVisiveis.add(id);
    // Todos marcados um a um = "Todos".
    if (state.profsVisiveis.size === activeProfissionais().length) state.profsVisiveis.clear();
    desenharFiltro();
    aoMudar();
    recarregarMesSeAberto();
  });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !document.querySelector('.modal-backdrop:not(.hidden), .sheet-backdrop:not(.hidden), dialog[open]')) fecharPaineis(); });
  document.addEventListener('escala:mudou', recarregarMesSeAberto);
}

// Ao recarregar a semana: busca aberta acompanha.
export function atualizarPaineis() {
  if (el('agBusca') && !el('agBusca').classList.contains('hidden')) desenharBusca();
  desenharFiltro();
}
