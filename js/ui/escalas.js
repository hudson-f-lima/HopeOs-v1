// Conta → Escalas (D-033): horário da unidade, escala dos profissionais e exceções por data
// (abrir num dia fechado, fechar, horário excepcional, ausência, bloqueio). O servidor calcula e
// decide; se a mudança deixar agendamentos de fora, ele devolve a lista e nada é gravado até
// alguém com permissão confirmar que ficam mantidos (remarcar ou cancelar é feito na agenda).
import { api, AuthError, StaleContextError } from '../api.js';
import { abrirBloqueio, avisarAfetadosDepois } from './agendaBloqueio.js';
import { createHopeDateCalendar, FUTURE_PRESETS, DOT_SHORT_LABELS } from './components/dateCalendar.js';
import { pickDot, addDays, WEEKDAY_NAMES } from '../calendar-grid.js';
import { estadoDoDia, assinatura, alvosDaFolha, periodosValidos as validarPeriodos } from './escalasDia.js';
import { feriadosEntre } from './consultasBrasil.js';
import { state, stateBus, sessionPode, loadWeekAgenda } from '../state.js';
import { escapeHtml, showBanner, openModal, closeModal, showModalError, clearModalError, todayStr, baixarArquivo, confirmAction } from '../utils.js';

const el = id => document.getElementById(id);

// Onda 2 de desempenho: este módulo e o estilo dele descem sob demanda (Gestão → Horários e escalas e a
// aba Escala da ficha), com import(). Quem carrega chama prepararEscalas(): o estilo entra antes de a tela
// aparecer e o init roda uma vez só, como rodava no boot.
let estiloPronto = null;
let escalasIniciadas = false;
function estiloEscalas() {
  if (!estiloPronto) {
    const href = new URL('../../css/escalas-intencoes.css', import.meta.url).href;
    estiloPronto = [...document.querySelectorAll('link[rel="stylesheet"]')].some(l => l.href === href)
      ? Promise.resolve()
      : new Promise((resolve, reject) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => { link.remove(); reject(new Error('Estilo das escalas indisponível.')); }, { once: true });
        document.head.append(link);
      });
    estiloPronto.catch(() => { estiloPronto = null; });
  }
  return estiloPronto;
}
export async function prepararEscalas({ iniciar = true } = {}) {
  await estiloEscalas();
  if (iniciar && !escalasIniciadas) {
    escalasIniciadas = true;
    initEscalas();
  }
}

const DIAS =['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const TIPO = { horario: 'Horário excepcional', fechamento: 'Fechado', ausencia: 'Ausência', bloqueio: 'Bloqueio' };
let dados = null;
let alvoSemanal = null; // { profissionalId|null } ou { modeloId|null, modelo: true }
let modelos = [];
let loteOk = null; // corpo da última prévia sem pendências
let pendente = null; // { enviar(decisoes), erroId }

const dataBR = d => d.split('-').reverse().join('/');
const periodosTexto = ps => ps.map(p => `${p.inicio}–${p.fim}`).join(', ');
const resumoSemanal = semanal => {
  const dias = [...new Set(semanal.map(p => p.diaSemana))].sort();
  if (!dias.length) return 'Sem horário';
  return dias.map(d => `${DIAS[d].slice(0, 3)} ${periodosTexto(semanal.filter(p => p.diaSemana === d))}`).join(' · ');
};
const proprioId = () => (state.session && state.session.profissional_id) || null;

// ---------- Lista ----------
// Redesign (D-050, pedido do dono): blocos (bento) que cabem no celular. Semana padrão em pontos por
// dia + horas compactas; calendário do mês para gerir datas (tocar = data especial; escolher datas
// avulsas = lote com prévia); pendências de aceite; datas especiais; histórico e modelos.
const LETRA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const CURTO = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
function horasCompactas(semanal) {
  const porDia = new Map();
  for (let d = 0; d < 7; d++) { const t = periodosTexto(semanal.filter(p => p.diaSemana === d)); if (t) porDia.set(d, t); }
  if (!porDia.size) return 'Sem horário';
  const grupos = new Map();
  for (const [d, t] of porDia) grupos.set(t, [...(grupos.get(t) || []), d]);
  return [...grupos].map(([t, ds]) => {
    const seq = ds.every((d, i) => !i || d === ds[i - 1] + 1);
    const dias = ds.length === 1 ? CURTO[ds[0]] : seq ? CURTO[ds[0]] + '–' + CURTO[ds[ds.length - 1]] : ds.map(d => CURTO[d]).join(', ');
    return dias + ' ' + t;
  }).join(' · ');
}
const pontosDaSemana = semanal => '<span class="esc-dias" aria-hidden="true">' + LETRA.map((l, d) =>
  '<i class="esc-d' + (semanal.some(p => p.diaSemana === d) ? ' on' : '') + '">' + l + '</i>').join('') + '</span>';
let calEsc = null; let calEscMes = null; let calEscSel = null; let calDias = {}; let calSeq = 0; let podeExcecaoTela = false;
// Calendário com 3 modos (auditoria de 07/12, mockup Booksy): um dia, uma sequência ou dias alternados,
// no mesmo calendário. A seleção vira o cartão do dia com um botão só ("Configurar").
let calEscModo = 'single'; let calEscDatas = []; let podeVariasTela = false;
const MODOS_CAL = [['single', 'Dia único'], ['range', 'Sequência'], ['multi', 'Alternados']];

function render(modelosDisponiveis) {
  if (!el('escConteudo')) return;
  const podeUnidade = sessionPode('unidade:horario');
  const podeEditar = sessionPode('escala:editar');
  const podeBloquear = sessionPode('escala:bloquear');
  const nomeProf = id => (dados.profissionais.find(p => p.id === id) || {}).nome || 'Profissional';
  const linhaSemana = ({ id, nome, semanal, acaoHtml, extra = '' }) => `
    <div class="esc-linha esc-semana"${id ? ` data-prof="${escapeHtml(id)}"` : ''}>
      <span class="esc-quem"><b>${escapeHtml(nome)}</b>${pontosDaSemana(semanal)}
        <span class="esc-horas" title="${escapeHtml(resumoSemanal(semanal))}">${escapeHtml(horasCompactas(semanal))}</span>${extra}</span>
      ${acaoHtml}
    </div>`;
  const unidade = linhaSemana({ nome: 'Unidade', semanal: dados.unidade.semanal,
    acaoHtml: podeUnidade ? '<button type="button" class="esc-mini" data-esc-semanal="" aria-label="Editar horário da unidade">Editar</button>' : '' });
  // D-046 (023): aceite da escala pelo profissional (comum acordo, com registro).
  // Onda 1: sem login ativo no app, ninguém pode aceitar; em vez de "Aguardando aceite" para sempre,
  // status neutro e honesto (a escala vale do mesmo jeito; quem gere é a recepção/gestão).
  const semLogin = p => p.temLogin === false;
  const textoAceite = (a, p) => !a ? '' : a.situacao === 'aceita' ? 'Aceita pelo profissional em ' + dataBR(a.aceitaEm.slice(0, 10))
    : semLogin(p) ? 'Ativo — gerido pela recepção (sem acesso ao app)'
    : a.situacao === 'pendente' ? 'Aguardando aceite do profissional'
    : a.situacao === 'sem_registro' ? 'Escala anterior ao registro: salve de novo para pedir o aceite' : '';
  const profs = dados.profissionais.map(p => {
    const a = p.aceite;
    const situacao = a && a.situacao !== 'aceita' && semLogin(p) ? 'sem_login' : a && a.situacao;
    const aceitar = p.id === proprioId() && a && a.situacao === 'pendente'
      ? '<button type="button" class="btn btn-primary esc-btn" data-esc-aceitar="' + escapeHtml(a.eventoId) + '">Aceitar minha escala</button>' : '';
    const extra = (p.escalaPublicada ? '' : '<span class="esc-alerta esc-aviso">Escala não publicada: não aparece para agendar</span>')
      + (textoAceite(a, p) ? '<span class="esc-aceite" data-aceite="' + escapeHtml(situacao) + '">' + escapeHtml(textoAceite(a, p)) + '</span>' : '');
    return linhaSemana({ id: p.id, nome: p.nome, semanal: p.semanal, extra,
      acaoHtml: aceitar + (podeEditar ? `<button type="button" class="esc-mini" data-esc-semanal="${escapeHtml(p.id)}" aria-label="Editar escala">Editar</button>` : '') });
  }).join('');
  // Onda 1: exceções idênticas (mesmas datas, tipo, horário e motivo) para várias pessoas viram uma
  // linha que expande (recesso coletivo, férias da equipe). Dia já passado fica protegido (D-125):
  // sem "Remover"; encurtar só de hoje em diante.
  const hojeLista = todayStr();
  const podeRemoverExc = e => {
    const doProfissional = e.marcadoPeloProfissional && e.profissionalId !== proprioId();
    return !e.profissionalId ? podeUnidade : e.tipo === 'horario' ? podeEditar : (!doProfissional && podeBloquear && (sessionPode('escala:bloquear', true) || e.profissionalId === proprioId()));
  };
  const linhaExcecao = (e, emGrupo = false) => {
    const quem = e.profissionalId ? nomeProf(e.profissionalId) : 'Unidade';
    const datas = e.dataInicio === e.dataFim ? dataBR(e.dataInicio) : `${dataBR(e.dataInicio)} a ${dataBR(e.dataFim)}`;
    const horas = e.inicio ? ` ${e.inicio}–${e.fim}` : (e.tipo === 'fechamento' ? ' (dia inteiro)' : '');
    // D-046: o que o próprio profissional marcou só ele remove (o servidor também recusa).
    const podeRemover = podeRemoverExc(e);
    const emCurso = e.dataInicio < hojeLista;
    const selo = e.marcadoPeloProfissional ? '<span class="esc-chip esc-chip-preservado">Preservado</span>' : '';
    const topo = emGrupo ? `<b>${escapeHtml(quem)}</b>${selo}`
      : `<b class="esc-exc-datas">${escapeHtml(datas)}</b><span class="esc-chip">${escapeHtml(quem)}</span>${selo}`;
    const desc = escapeHtml(TIPO[e.tipo] || e.tipo) + escapeHtml(horas) + (e.motivo ? ' · ' + escapeHtml(e.motivo) : '')
      + (e.marcadoPeloProfissional ? ' · <span class="text-tertiary">marcado pelo profissional</span>' : '');
    const rotuloRemover = emGrupo ? 'Remover só para ' + quem : 'Remover';
    return `<div class="esc-excecao" data-tipo="${escapeHtml(e.tipo)}"${emCurso ? ' data-protegida' : ''}>
      <span class="esc-exc-info"><span class="esc-exc-topo">${topo}</span>
        <span class="esc-exc-desc">${desc}${emCurso ? ' <span class="esc-protegido">Em curso · dias passados protegidos</span>' : ''}</span></span>
      <span class="esc-acoes-mini">
      ${podeRemover && (e.tipo === 'bloqueio' || (e.tipo === 'ausencia' && e.dataFim > e.dataInicio)) ? `<button type="button" class="esc-mini" data-esc-encurtar="${escapeHtml(e.id)}" aria-label="Encurtar">Encurtar</button>` : ''}
      ${podeRemover && !emCurso ? `<button type="button" class="esc-mini" data-esc-remover="${escapeHtml(e.id)}" aria-label="${escapeHtml(emGrupo ? rotuloRemover : 'Remover exceção')}">${escapeHtml(rotuloRemover)}</button>` : ''}
      </span>
    </div>`;
  };
  const grupos = new Map();
  for (const e of dados.excecoes) {
    const k = [e.dataInicio, e.dataFim, e.tipo, e.inicio || '', e.fim || '', e.motivo || ''].join('|');
    grupos.set(k, [...(grupos.get(k) || []), e]);
  }
  const acaoDoGrupo = itens => {
    const saem = itens.filter(x => podeRemoverExc(x) && x.dataInicio >= hojeLista);
    if (saem.length < 2) return '';
    const ficam = itens.length - saem.length;
    const rotulo = ficam ? 'Remover dos outros ' + saem.length : 'Remover de todos (' + saem.length + ')';
    const nota = ficam ? '<small class="esc-grupo-nomes">' + ficam + ' fica(m): marcado pelo profissional ou já em curso.</small>' : '';
    return '<div class="esc-grupo-acao"><button type="button" class="esc-mini" data-esc-remover-grupo="' + escapeHtml(saem.map(x => x.id).join(',')) + '">' + escapeHtml(rotulo) + '</button>' + nota + '</div>';
  };
  const excecoes = [...grupos.values()].map(itens => {
    if (itens.length === 1) return linhaExcecao(itens[0]);
    const e = itens[0];
    const datas = e.dataInicio === e.dataFim ? dataBR(e.dataInicio) : `${dataBR(e.dataInicio)} a ${dataBR(e.dataFim)}`;
    const horas = e.inicio ? ` ${e.inicio}–${e.fim}` : (e.tipo === 'fechamento' ? ' (dia inteiro)' : '');
    const nomes = itens.map(x => (x.profissionalId ? nomeProf(x.profissionalId) : 'Unidade'));
    const pessoas = itens.filter(x => x.profissionalId).length;
    const resumo = [itens.some(x => !x.profissionalId) ? 'Unidade' : '', pessoas ? `${pessoas} profissionais` : ''].filter(Boolean).join(' + ');
    return `<details class="esc-grupo" data-tipo="${escapeHtml(e.tipo)}">
      <summary class="esc-grupo-topo"><span><b>${escapeHtml(datas)}</b> · ${escapeHtml(resumo)} · ${escapeHtml(TIPO[e.tipo] || e.tipo)}${escapeHtml(horas)}${e.motivo ? ` · ${escapeHtml(e.motivo)}` : ''}
        <small class="esc-grupo-nomes">${escapeHtml(nomes.join(', '))}</small></span></summary>
      <div class="esc-grupo-itens">${itens.map(x => linhaExcecao(x, true)).join('')}${acaoDoGrupo(itens)}</div>
    </details>`;
  });
  const listaExcecoes = excecoes.join('') || '<p class="body-sm text-tertiary">Nenhuma data especial daqui para a frente.</p>';
  const podeExcecao = podeUnidade || podeEditar || podeBloquear;
  const podeVarias = podeExcecao && sessionPode('escala:lote');
  const pendentes = dados.profissionais.filter(p => !semLogin(p) && p.aceite && p.aceite.situacao === 'pendente').length;
  const semRegistro = dados.profissionais.filter(p => !semLogin(p) && p.aceite && p.aceite.situacao === 'sem_registro').length;
  const listaModelos = sessionPode('escala:modelos') ? `
    <section class="bento-tile bento-2" aria-labelledby="escModelosTit">
      <div class="bento-topo"><h3 class="bento-tit" id="escModelosTit">Modelos de escala</h3>
        ${modelosDisponiveis ? '<button type="button" class="esc-mini" id="btnEscNovoModelo">+ Novo</button>'
          : '<button type="button" class="esc-mini" id="btnEscRecarregarModelos">Tentar novamente</button>'}</div>
      ${!modelosDisponiveis ? '<p class="modal-error" role="alert">Não foi possível carregar os modelos de escala.</p>' : modelos.map(m => `<div class="esc-linha"><span class="esc-quem"><b>${escapeHtml(m.nome)}</b><span class="esc-horas">${escapeHtml(horasCompactas(m.periodos))}</span></span>
        <span class="esc-acoes-mini">
          <button type="button" class="esc-mini" data-esc-modelo-editar="${escapeHtml(m.id)}">Editar</button>
          <button type="button" class="esc-mini" data-esc-modelo-duplicar="${escapeHtml(m.id)}">Duplicar</button>
          <button type="button" class="esc-mini" data-esc-modelo-arquivar="${escapeHtml(m.id)}">Arquivar</button>
        </span></div>`).join('') || '<p class="body-sm text-tertiary">Nenhum modelo. Ex.: Equipe de sábado, Véspera de Natal.</p>'}
    </section>` : '';
  el('escConteudo').innerHTML = `
    <div class="bento">
      <section class="bento-tile bento-2" aria-labelledby="escCalTit">
        <h3 class="bento-tit esc-titulo-oculto" id="escCalTit">Calendário</h3>
        ${podeVarias ? `<div class="esc-modos" role="group" aria-label="Como escolher as datas">${MODOS_CAL.map(([k, t]) =>
          `<button type="button" class="esc-modo" data-esc-modo="${k}" aria-pressed="${k === calEscModo}">${t}</button>`).join('')}</div>` : ''}
        <div id="escCal" aria-label="Calendário de escalas"></div>
        <p class="hcal-legenda">${['conflict', 'closed', 'special', 'normal'].map(k => '<span data-dot="' + k + '"><i aria-hidden="true"></i>' + DOT_SHORT_LABELS[k] + '</span>').join('')}</p>
        <div id="escCalDia" class="esc-cal-dia" aria-live="polite"></div>
      </section>
      <section class="bento-tile bento-2" aria-labelledby="escSemanaTit">
        <div class="bento-topo"><h3 class="bento-tit" id="escSemanaTit">Semana padrão</h3>
          ${sessionPode('escala:lote') ? '<button type="button" class="esc-mini" id="btnEscLote">Aplicar a vários</button>' : ''}</div>
        ${pendentes || semRegistro ? `<p class="bento-dica" data-bento="aceites">${pendentes} aguardando aceite${semRegistro ? ` · ${semRegistro} sem registro` : ''}</p>` : ''}
        ${unidade}${profs}
      </section>
      <section class="bento-tile bento-2" aria-labelledby="escDatasTit">
        <div class="bento-topo"><h3 class="bento-tit" id="escDatasTit">Datas especiais</h3><span class="bento-dica" data-bento="datas">${excecoes.length} à frente</span></div>
        <div id="escExcecoes">${listaExcecoes}</div>
      </section>
      <section class="bento-tile bento-2" aria-labelledby="escHistTit">
        <div class="bento-topo"><h3 class="bento-tit" id="escHistTit">Histórico de bloqueios</h3>
          <button type="button" class="esc-mini" id="btnEscHistorico">Ver</button></div>
        <p class="bento-dica">Marcado e removido, com data, hora e quem fez. Não pode ser apagado.</p>
        <div id="escHistorico"></div>
      </section>
      ${listaModelos}
    </div>`;
  // Calendário de gestão (D-127 + auditoria de 07/12): o modo escolhe um dia, uma sequência ou dias
  // alternados; o cartão abaixo resume a seleção e tem um botão só para configurá-la. Várias datas vão
  // para o lote (escala:lote); um dia, para a data especial. Passado: só leitura.
  podeExcecaoTela = podeExcecao;
  podeVariasTela = podeVarias;
  if (!podeVarias) calEscModo = 'single';
  if (!calEscSel) calEscSel = todayStr();
  calEscDatas = [];
  calEsc = createHopeDateCalendar(el('escCal'), {
    mode: calEscModo, today: todayStr, label: 'Calendário de escalas', hint: false, summary: false,
    minDate: () => (calEscModo === 'single' ? null : todayStr()),
    month: calEscMes || todayStr().slice(0, 7),
    selection: calEscModo === 'single' ? { date: calEscSel } : undefined,
    onSelect: sel => {
      if (calEscModo === 'single') calEscSel = sel.date;
      else calEscDatas = calEscModo === 'multi' ? sel.dates : datasDoIntervalo(sel.start, sel.end);
      renderDiaEsc();
    },
    onPartial: () => { calEscDatas = []; renderDiaEsc(); },
    onMonthChange: (ano, mes) => carregarMesEsc(ano, mes)
  });
  const [ano, mes] = calEsc.month().split('-').map(Number);
  carregarMesEsc(ano, mes);
  renderDiaEsc();
}

// ---- Calendário de gestão: dados do mês, ponto do dia e faixa de resumo (D-127) ----
const UNIDADE_TXT = { aberta: 'Aberto', especial: 'Horário especial', fechada: 'Fechado', sem_horario: 'Sem expediente' };
function metaDoDia(d) {
  const partes = [(UNIDADE_TXT[d.unidade] || 'Aberto').toLowerCase()];
  if (d.agendamentos) partes.push(d.agendamentos + ' agendamento(s)');
  if (d.conflitos) partes.push(d.conflitos + ' conflito(s)');
  if (d.ausencias) partes.push(d.ausencias + ' folga(s) ou bloqueio(s)');
  if (d.motivo) partes.push(d.motivo);
  return {
    dot: pickDot({ conflicts: d.conflitos, closed: d.unidade === 'fechada', special: d.unidade === 'especial', appointments: d.agendamentos }),
    label: partes.join(', '), appointmentsCount: d.agendamentos, muted: d.unidade === 'sem_horario'
  };
}
async function carregarMesEsc(ano, mes) {
  if (!calEsc) return;
  const ym = ano + '-' + String(mes).padStart(2, '0');
  calEscMes = ym;
  const n = ++calSeq;
  calEsc.setStatus({ tipo: 'loading' });
  try {
    const r = await api('/disponibilidade/mes?mes=' + ym);
    if (n !== calSeq) return;
    const meta = {}; calDias = {};
    for (const d of r.dias) { calDias[d.data] = d; meta[d.data] = metaDoDia(d); }
    calEsc.setDayMeta(meta);
    renderDiaEsc();
  } catch (err) {
    if (n === calSeq) calEsc.setStatus({ tipo: 'error', mensagem: 'Não deu para carregar o mês: ' + err.message + '.' });
  }
}
const datasDoIntervalo = (de, ate) => { const out = []; for (let d = de; d && d <= ate && out.length < 92; d = addDays(d, 1)) out.push(d); return out; };
function trocarModoEsc(modo) {
  if (!calEsc || !podeVariasTela || modo === calEscModo || !MODOS_CAL.some(([k]) => k === modo)) return;
  calEscModo = modo;
  calEsc.setMode(modo, { preserve: true });
  const sel = calEsc.getSelection();
  calEscDatas = modo === 'multi' ? sel.dates || [] : modo === 'range' && sel.start ? datasDoIntervalo(sel.start, sel.end || sel.start) : [];
  if (modo === 'single' && sel.date) calEscSel = sel.date;
  for (const b of el('escConteudo').querySelectorAll('[data-esc-modo]')) b.setAttribute('aria-pressed', String(b.dataset.escModo === modo));
  renderDiaEsc();
}
// Cartão de várias datas: quantas, quais e um botão só. Sequência longa mostra o intervalo.
function renderVariasEsc(caixa) {
  const ds = calEscDatas;
  if (!ds.length) {
    caixa.innerHTML = '<p class="body-sm text-tertiary">' + (calEscModo === 'range' ? 'Toque no primeiro dia e depois no último.' : 'Toque nos dias que quer configurar.') + '</p>';
    return;
  }
  const titulo = calEscModo === 'range' && ds.length > 1 ? `${dataBR(ds[0])} a ${dataBR(ds[ds.length - 1])} · ${ds.length} dias`
    : ds.length === 1 ? dataBR(ds[0]) : `${ds.length} dias alternados`;
  const lista = calEscModo === 'multi' && ds.length > 1 ? ds.slice(0, 6).map(d => dataBR(d).slice(0, 5)).join(', ') + (ds.length > 6 ? ` +${ds.length - 6}` : '') : '';
  const comConflito = ds.filter(d => calDias[d] && calDias[d].conflitos).length;
  caixa.innerHTML = '<div class="esc-cal-dia-topo"><b>' + escapeHtml(titulo) + '</b></div>'
    + '<ul class="esc-cal-dia-itens">' + (lista ? '<li>' + escapeHtml(lista) + '</li>' : '')
    + (comConflito ? '<li class="esc-cal-conflito">' + comConflito + ' dia(s) com conflito</li>' : '') + '</ul>'
    + '<button type="button" class="btn btn-primary esc-btn esc-configurar" data-esc-configurar-datas>Configurar ' + (ds.length === 1 ? 'esta data' : ds.length + ' datas') + '</button>';
}
function renderDiaEsc() {
  const caixa = el('escCalDia');
  if (!caixa) return;
  if (calEscModo !== 'single') { renderVariasEsc(caixa); return; }
  const iso = calEscSel;
  if (!iso) { caixa.innerHTML = '<p class="body-sm text-tertiary">Toque num dia para ver o resumo.</p>'; return; }
  const d = calDias[iso];
  const titulo = WEEKDAY_NAMES[new Date(iso + 'T12:00:00Z').getUTCDay()].replace(/^./, c => c.toUpperCase()) + ', ' + dataBR(iso);
  const itens = [];
  if (d) {
    itens.push({ t: (UNIDADE_TXT[d.unidade] || 'Aberto') + (d.motivo ? ' · ' + d.motivo : ''), c: d.unidade === 'fechada' ? 'esc-cal-fechado' : '' });
    itens.push({ t: d.agendamentos ? d.agendamentos + ' agendamento(s)' : 'Sem agendamentos', c: '' });
    if (d.conflitos) itens.push({ t: d.conflitos + ' conflito(s): agendamento fora da disponibilidade', c: 'esc-cal-conflito' });
    if (d.ausencias) itens.push({ t: d.ausencias + ' folga(s) ou bloqueio(s)', c: '' });
  } else itens.push({ t: 'Carregando o dia…', c: 'text-tertiary' });
  const acao = !podeExcecaoTela ? ''
    : iso < todayStr() ? '<span class="esc-protegido">Dia passado: protegido</span>'
    : '<button type="button" class="btn btn-primary esc-btn esc-configurar" data-esc-dia-alterar="' + escapeHtml(iso) + '">Configurar esta data</button>';
  caixa.innerHTML = '<div class="esc-cal-dia-topo"><b>' + escapeHtml(titulo) + '</b></div>'
    + '<ul class="esc-cal-dia-itens">' + itens.map(x => '<li' + (x.c ? ' class="' + x.c + '"' : '') + '>' + escapeHtml(x.t) + '</li>').join('') + '</ul>' + acao;
}
export async function carregarEscalas() {
  if (!sessionPode('escala:ver')) return;
  if (calEsc) calEscMes = calEsc.month();
  try {
    const [disponibilidade, listaModelos] = await Promise.all([
      api('/disponibilidade'),
      sessionPode('escala:modelos') ? api('/disponibilidade/modelos').catch(err => {
        if (err instanceof StaleContextError || err instanceof AuthError) throw err;
        return null;
      }) : []
    ]);
    dados = disponibilidade;
    modelos = listaModelos ?? [];
    render(listaModelos !== null);
    if (listaModelos !== null) stateBus.dispatchEvent(new Event('escalas:updated'));
  } catch (err) {
    if (err instanceof StaleContextError) return;
    const conteudo = el('escConteudo');
    if (conteudo) conteudo.innerHTML = `<p class="modal-error" role="alert">${escapeHtml(err.message)}</p>`;
  }
}

export async function abrirEscalaDoProfissional(profissionalId) {
  if (!sessionPode('escala:editar')) return;
  if (!dados) await carregarEscalas();
  if (dados) abrirSemanal(profissionalId);
}

// ---------- Conflitos ----------
// O servidor devolve 409 CONFLITOS_PENDENTES com os agendamentos afetados. Mostra a lista e,
// se a pessoa puder decidir, oferece manter todos e salvar de novo.
function mostrarConflitos(erroId, afetados, enviar) {
  const lista = afetados.map(a => `<li>${escapeHtml(dataBR(a.data))} ${escapeHtml(a.horario)} · ${escapeHtml(a.profissional || '')}${a.cliente ? ` · ${escapeHtml(a.cliente)}` : ''}</li>`).join('');
  const pode = sessionPode('escala:conflitos');
  const box = el(erroId);
  box.innerHTML = `<b>${afetados.length} agendamento(s) ficariam fora do horário:</b><ul class="esc-conflitos">${lista}</ul>
    ${pode ? 'Remarque ou cancele na agenda, ou mantenha como estão (fica registrado). <button type="button" class="btn btn-secondary esc-manter" id="btnEscManter">Manter e salvar</button>' : 'Peça à recepção ou à gestão para tratar estes agendamentos antes.'}`;
  box.classList.remove('hidden');
  pendente = { enviar, decisoes: afetados.map(a => ({ agendamentoId: a.agendamentoId, decisao: 'manter' })) };
}

async function enviarComConflitos(erroId, enviar, decisoes) {
  try {
    // D-058: o aviso de agendamento que entrou no meio vale para todo envio de escala por aqui.
    avisarAfetadosDepois(await enviar(decisoes));
    return true;
  } catch (err) {
    if (err.code === 'CONFLITOS_PENDENTES' && err.details && err.details.afetados) {
      mostrarConflitos(erroId, err.details.afetados, enviar);
      return false;
    }
    showModalError(erroId, err.message);
    return false;
  }
}

// ---------- Folha única do dia (auditoria de 07/12, D-130) ----------
// Uma folha para uma ou várias datas: o salão abre ou fecha, com 1..N períodos; cada profissional atende
// (1..N períodos) ou folga. Abre preenchida com o estado do dia (semana padrão + exceções já gravadas) e
// grava só o que mudou, numa transação (PUT /disponibilidade/dias, migration 043). Bloqueio de um trecho e
// período longo seguem em "Mais opções" (a data especial de antes).
let folha = null;
const copiaPeriodos = ps => ps.map(p => ({ inicio: p.inicio, fim: p.fim }));
const horasTxt = ps => ps.map(p => `${p.inicio}–${p.fim}`).join(', ');
const PADRAO_VAZIO = [{ inicio: '09:00', fim: '18:00' }];

// opcoes.profissionalId (Ficha do Profissional, PR C): só a linha dele, unidade só leitura, calendário com
// 3 modos dentro da folha (na Ficha não há calendário por fora). A escala é lida de novo da API, para
// funcionar mesmo sem a tela de Gestão montada.
export async function abrirFolhaDia(datas, opcoes = {}) {
  const profissionalId = opcoes.profissionalId || null;
  try {
    if (profissionalId) dados = await api('/disponibilidade');
    else if (!dados) await carregarEscalas();
  } catch (err) { showBanner(err.message, 'error'); return; }
  if (!dados || !datas || !datas.length) return;
  if (profissionalId && !dados.profissionais.some(p => p.id === profissionalId)) return;
  montarFolha(datas, { profissionalId, motivo: '' });
  clearModalError('escDiaErro');
  const box = el('escDiaDatas');
  if (box) {
    box.classList.toggle('hidden', !profissionalId);
    if (profissionalId) prepararCalendarioFolha(folha.datas);
  }
  renderFolha();
  openModal('modalEscDia');
}

function montarFolha(datas, { profissionalId = null, motivo = '' } = {}) {
  const ds = [...new Set(datas)].sort();
  const estados = ds.map(d => {
    const e = estadoDoDia(dados, d);
    return profissionalId ? { ...e, profissionais: e.profissionais.filter(p => p.id === profissionalId) } : e;
  });
  const antes = estados[0];
  const inicial = (atual, padrao) => copiaPeriodos(atual.length ? atual : padrao.length ? padrao : PADRAO_VAZIO);
  folha = {
    datas: ds, antes, motivo, profissionalId, diferentes: estados.some(e => assinatura(e) !== assinatura(antes)),
    rasc: {
      unidade: { aberta: antes.unidade.aberta, periodos: inicial(antes.unidade.periodos, antes.unidade.padrao), mudou: false, editouHoras: false, voltarPadrao: false },
      profissionais: Object.fromEntries(antes.profissionais.map(p => [p.id,
        { atende: p.atende, periodos: inicial(p.periodos, p.padrao), mudou: false, editouHoras: false, voltarPadrao: false }]))
    }
  };
  const dia1 = ds[0];
  const nomeDia = WEEKDAY_NAMES[new Date(dia1 + 'T12:00:00Z').getUTCDay()].replace(/^./, c => c.toUpperCase());
  const quem = profissionalId ? (antes.profissionais[0] || {}).nome : '';
  el('escDiaTitulo').textContent = (quem ? quem + ' · ' : '') + (ds.length === 1 ? `${nomeDia}, ${dataBR(dia1)}` : `${ds.length} datas`);
  el('escDiaSub').textContent = (ds.length > 1 ? ds.slice(0, 6).map(d => dataBR(d).slice(0, 5)).join(', ') + (ds.length > 6 ? ` +${ds.length - 6}` : '') + ' · ' : '')
    + 'Nada é gravado até tocar em Salvar.';
}

// Calendário de 3 modos dentro da folha (Ficha). Trocar as datas refaz a folha pelo estado delas.
let folhaCal = null; let folhaModo = 'single';
function prepararCalendarioFolha(datas) {
  folhaModo = 'single';
  for (const b of el('escDiaDatas').querySelectorAll('[data-folha-modo]')) b.setAttribute('aria-pressed', String(b.dataset.folhaModo === 'single'));
  if (!folhaCal) {
    folhaCal = createHopeDateCalendar(el('escDiaCal'), {
      mode: 'single', today: todayStr, minDate: todayStr, label: 'Datas', hint: false, summary: false,
      selection: { date: datas[0] },
      onSelect: sel => trocarDatasFolha(folhaModo === 'single' ? [sel.date] : folhaModo === 'multi' ? sel.dates : datasDoIntervalo(sel.start, sel.end)),
      onPartial: () => {}
    });
  } else {
    folhaCal.setMode('single');
    folhaCal.setSelection({ date: datas[0] });
  }
}
function trocarDatasFolha(datas) {
  if (!folha || !datas || !datas.length) return;
  const motivo = el('escDiaMotivo') ? el('escDiaMotivo').value : folha.motivo;
  montarFolha(datas, { profissionalId: folha.profissionalId, motivo });
  clearModalError('escDiaErro');
  renderFolha();
}
function trocarModoFolha(modo) {
  if (!folhaCal || !MODOS_CAL.some(([k]) => k === modo) || modo === folhaModo) return;
  folhaModo = modo;
  folhaCal.setMode(modo, { preserve: true });
  for (const b of el('escDiaDatas').querySelectorAll('[data-folha-modo]')) b.setAttribute('aria-pressed', String(b.dataset.folhaModo === modo));
  const sel = folhaCal.getSelection();
  const ds = modo === 'multi' ? sel.dates || [] : modo === 'range' ? (sel.start ? datasDoIntervalo(sel.start, sel.end || sel.start) : []) : (sel.date ? [sel.date] : []);
  if (ds.length) trocarDatasFolha(ds);
}

function editorHoras(alvo, periodos) {
  return `<div class="esc-folha-horas" data-folha-horas="${escapeHtml(alvo)}">${periodos.map((p, i) => `
    <div class="esc-periodo"><input type="time" data-folha-hora="${escapeHtml(alvo)}" data-i="${i}" data-campo="inicio" value="${escapeHtml(p.inicio)}" aria-label="Período ${i + 1}: início"/>
      <span aria-hidden="true">às</span>
      <input type="time" data-folha-hora="${escapeHtml(alvo)}" data-i="${i}" data-campo="fim" value="${escapeHtml(p.fim)}" aria-label="Período ${i + 1}: fim"/>
      ${periodos.length > 1 ? `<button type="button" class="btn btn-secondary" data-folha-tirar="${escapeHtml(alvo)}" data-i="${i}" aria-label="Tirar o período ${i + 1}">−</button>` : ''}</div>`).join('')}
  </div>`;
}

function renderFolha() {
  if (!folha) return;
  const { antes, rasc } = folha;
  const podeU = sessionPode('unidade:horario');
  const podeEd = sessionPode('escala:editar');
  const podeBl = sessionPode('escala:bloquear');
  const ref = folha.datas.length > 1 ? ` (mostrando ${dataBR(folha.datas[0]).slice(0, 5)})` : '';
  const aviso = folha.diferentes
    ? `<p class="esc-aviso esc-aviso-alerta" role="status">As datas escolhidas não estão iguais hoje${escapeHtml(ref)}. O que você mudar aqui vale para todas.</p>` : '';
  const u = antes.unidade; const ru = rasc.unidade;
  // Texto livre (motivo) só por concatenação e sempre escapado na saída (RT-13).
  const comMotivo = (base, motivo) => base + (motivo ? ': ' + motivo : '');
  const origemU = u.origem === 'fechada' ? comMotivo('Fechado', u.motivo) : u.origem === 'especial' ? comMotivo('Horário especial', u.motivo)
    : u.aberta ? 'Padrão da semana: ' + horasTxt(u.padrao) : 'Sem expediente no padrão da semana';
  const unidadeLeitura = !podeU || Boolean(folha.profissionalId);
  const blocoU = !unidadeLeitura ? `
    <section class="esc-folha-bloco" aria-labelledby="escDiaUnidTit"><h3 id="escDiaUnidTit">Unidade</h3>
      <label class="hope-switch-linha"><span><b>Salão abre</b><small class="esc-folha-origem">${escapeHtml(origemU)}</small></span>
        <span class="hope-switch-lado"><small>${ru.aberta ? 'Abre' : 'Fechado'}</small><input type="checkbox" role="switch" class="hope-switch" data-folha-switch="unidade"${ru.aberta ? ' checked' : ''} aria-label="Salão abre"/></span></label>
      ${ru.aberta ? editorHoras('unidade', ru.periodos) + `<div class="esc-folha-acoes"><button type="button" class="btn-link" data-folha-mais-periodo="unidade">+ período</button>
        ${u.origem !== 'padrao' && u.padrao.length ? '<button type="button" class="btn-link" data-folha-padrao="unidade">Usar o horário padrão</button>' : ''}</div>` : ''}
    </section>`
    : `<section class="esc-folha-bloco"><h3>Unidade</h3><p class="esc-folha-leitura">${escapeHtml(u.aberta ? `Aberto ${horasTxt(u.periodos)}` : 'Fechado')}</p>
       <small class="esc-folha-origem">${folha.profissionalId ? 'Definido na unidade (Gestão › Horários e escalas).' : 'Horário da unidade: só a gestão muda.'}</small></section>`;
  const linhas = antes.profissionais.map(p => {
    const r = rasc.profissionais[p.id];
    const soEditaPadrao = !podeEd && p.origem === 'especial';
    const travado = p.preservado || !podeBl || soEditaPadrao || (p.id !== proprioId() && !sessionPode('escala:bloquear', true));
    const origem = p.preservado ? comMotivo('Folga marcada pelo profissional', p.motivo) + ' (preservada)'
      : p.origem === 'ausencia' ? comMotivo('Folga', p.motivo) + (p.intervalo ? ' (período maior: só esta data muda)' : '')
      : p.origem === 'especial' ? `Horário especial: ${horasTxt(p.periodos)}`
      : p.padrao.length ? `Escala padrão: ${horasTxt(p.padrao)}` : 'Não trabalha neste dia da semana';
    const bloq = p.bloqueios.length ? `<small class="esc-folha-origem">Bloqueio ${escapeHtml(horasTxt(p.bloqueios))} continua</small>` : '';
    const horas = r.atende && podeEd && !p.preservado ? editorHoras(p.id, r.periodos) + `<div class="esc-folha-acoes"><button type="button" class="btn-link" data-folha-mais-periodo="${escapeHtml(p.id)}">+ período</button>
        ${p.origem === 'especial' && p.padrao.length ? `<button type="button" class="btn-link" data-folha-padrao="${escapeHtml(p.id)}">Usar a escala padrão</button>` : ''}</div>` : '';
    return `<div class="esc-folha-linha" data-folha-prof="${escapeHtml(p.id)}">
      <label class="hope-switch-linha"><span><b>${escapeHtml(p.nome)}</b><small class="esc-folha-origem${p.preservado ? ' esc-preservado' : ''}">${escapeHtml(origem)}</small>${bloq}</span>
        <span class="hope-switch-lado"><small>${r.atende ? 'Atende' : 'Folga'}</small><input type="checkbox" role="switch" class="hope-switch" data-folha-switch="${escapeHtml(p.id)}"${r.atende ? ' checked' : ''}${travado ? ' disabled' : ''} aria-label="${escapeHtml(p.nome)} atende"/></span></label>
      ${horas}</div>`;
  }).join('');
  const blocoE = !ru.aberta && !folha.profissionalId ? '<p class="body-sm text-tertiary">Com o salão fechado, ninguém atende nestas datas.</p>'
    : (podeEd || podeBl) && antes.profissionais.length ? `<section class="esc-folha-bloco" aria-labelledby="escDiaEquipeTit"><h3 id="escDiaEquipeTit">${folha.profissionalId ? 'Atendimento' : 'Quem atende'}</h3>${!ru.aberta ? '<p class="body-sm text-tertiary">Salão fechado nesta data: só a folga muda alguma coisa.</p>' : ''}${linhas}</section>` : '';
  el('escDiaCorpo').innerHTML = aviso + blocoU + blocoE + `
    <div class="field"><label for="escDiaMotivo">Motivo (opcional)</label><input id="escDiaMotivo" maxlength="200" placeholder="Ex.: feriado, mutirão, treinamento" value="${escapeHtml(folha.motivo || '')}"/></div>
    ${folha.datas.length === 1 && podeBl ? '<button type="button" class="btn-link esc-folha-mais" data-folha-mais>Bloquear um trecho do dia…</button>' : ''}`;
}

function alvoDaFolha(id) { return id === 'unidade' ? folha.rasc.unidade : folha.rasc.profissionais[id]; }

async function salvarFolha() {
  if (!folha) return;
  clearModalError('escDiaErro');
  folha.motivo = el('escDiaMotivo') ? el('escDiaMotivo').value : '';
  const alvos = alvosDaFolha(folha.antes, folha.profissionalId ? { ...folha.rasc, unidade: null } : folha.rasc);
  if (!alvos.length) { closeModal('modalEscDia'); showBanner('Nada mudou.', 'ok'); folha = null; return; }
  for (const a of alvos) {
    if (a.tipo !== 'horario') continue;
    const erro = validarPeriodos(a.periodos);
    if (erro) return showModalError('escDiaErro', erro);
  }
  const datas = folha.datas;
  const motivo = folha.motivo.trim() || undefined;
  const enviar = decisoes => api('/disponibilidade/dias', { method: 'PUT', body: { datas, alvos, motivo, ...(decisoes ? { decisoes } : {}) } });
  const botao = el('btnEscDiaSalvar');
  botao.disabled = true;
  const ok = await enviarComConflitos('escDiaErro', enviar, undefined);
  botao.disabled = false;
  if (ok) concluirFolha();
}
function concluirFolha() {
  closeModal('modalEscDia');
  if (folha) showBanner(folha.datas.length === 1 ? `Escala de ${dataBR(folha.datas[0])} salva.` : `Escala de ${folha.datas.length} datas salva.`, 'ok');
  folha = null;
  stateBus.dispatchEvent(new Event('escalas:updated'));
  carregarEscalas(); loadWeekAgenda().catch(() => {}); document.dispatchEvent(new CustomEvent('escala:mudou'));
}

function initFolha() {
  const modal = el('modalEscDia');
  if (!modal) return;
  modal.addEventListener('change', ev => {
    const sw = ev.target.closest('[data-folha-switch]');
    if (!sw || !folha) return;
    const r = alvoDaFolha(sw.dataset.folhaSwitch);
    if (!r) return;
    folha.motivo = el('escDiaMotivo').value;
    if (sw.dataset.folhaSwitch === 'unidade') r.aberta = sw.checked; else r.atende = sw.checked;
    r.mudou = true;
    renderFolha();
    modal.querySelector(`[data-folha-switch="${CSS.escape(sw.dataset.folhaSwitch)}"]`)?.focus();
  });
  modal.addEventListener('input', ev => {
    const h = ev.target.closest('[data-folha-hora]');
    if (!h || !folha) return;
    const r = alvoDaFolha(h.dataset.folhaHora);
    if (!r || !r.periodos[Number(h.dataset.i)]) return;
    r.periodos[Number(h.dataset.i)][h.dataset.campo] = h.value;
    r.mudou = true; r.editouHoras = true; r.voltarPadrao = false;
  });
  modal.addEventListener('click', ev => {
    if (!folha) return;
    const botao = ev.target.closest('[data-folha-mais-periodo], [data-folha-tirar], [data-folha-padrao]');
    if (botao) {
      folha.motivo = el('escDiaMotivo').value;
      const id = botao.dataset.folhaMaisPeriodo || botao.dataset.folhaTirar || botao.dataset.folhaPadrao;
      const r = alvoDaFolha(id);
      if (!r) return;
      if (botao.dataset.folhaMaisPeriodo) { const ult = r.periodos[r.periodos.length - 1]; r.periodos.push({ inicio: ult ? ult.fim : '', fim: '' }); r.editouHoras = true; r.voltarPadrao = false; }
      if (botao.dataset.folhaTirar) { r.periodos.splice(Number(botao.dataset.i), 1); r.editouHoras = true; r.voltarPadrao = false; }
      if (botao.dataset.folhaPadrao) {
        const base = id === 'unidade' ? folha.antes.unidade.padrao : (folha.antes.profissionais.find(p => p.id === id) || {}).padrao || [];
        r.periodos = copiaPeriodos(base); r.voltarPadrao = true; r.editouHoras = false;
      }
      r.mudou = true;
      renderFolha();
      return;
    }
    if (ev.target.closest('[data-folha-mais]')) {
      const dia = folha.datas[0]; const profissionalId = folha.profissionalId;
      folha = null;
      closeModal('modalEscDia');
      abrirExcecao({ data: dia, intencao: 'bloqueio', ...(profissionalId ? { profissionalId } : {}) });
      return;
    }
    const modo = ev.target.closest('[data-folha-modo]');
    if (modo) { trocarModoFolha(modo.dataset.folhaModo); return; }
    if (ev.target.closest('#btnEscManter') && pendente) {
      const { enviar, decisoes } = pendente;
      enviarComConflitos('escDiaErro', enviar, decisoes).then(ok => { if (ok) concluirFolha(); });
    }
  });
  el('btnEscDiaSalvar').addEventListener('click', salvarFolha);
  el('btnEscDiaCancelar').addEventListener('click', () => { folha = null; closeModal('modalEscDia'); });
}

// ---------- Semana padrão ----------
function linhaPeriodo(dia, p = { inicio: '', fim: '' }) {
  return `<div class="esc-periodo" data-dia="${dia}">
    <input type="time" class="esc-ini" aria-label="${escapeHtml(DIAS[dia])}: início" value="${escapeHtml(p.inicio)}"/>
    <span>às</span>
    <input type="time" class="esc-fim" aria-label="${escapeHtml(DIAS[dia])}: fim" value="${escapeHtml(p.fim)}"/>
    <button type="button" class="btn btn-secondary esc-btn" data-esc-tirar aria-label="Tirar período">−</button>
  </div>`;
}

function preencherSemana(semanal, caixa = 'escSemana') {
  el(caixa).innerHTML = DIAS.map((nome, dia) => `
    <fieldset class="esc-dia" data-dia="${dia}">
      <legend>${escapeHtml(nome)}</legend>
      <div class="esc-periodos">${semanal.filter(p => p.diaSemana === dia).map(p => linhaPeriodo(dia, p)).join('')}</div>
      <button type="button" class="btn-link" data-esc-mais="${dia}">+ período</button>
    </fieldset>`).join('');
}

function abrirModelo(modeloId) {
  pendente = null;
  clearModalError('escSemanalErro');
  const m = modeloId ? modelos.find(x => x.id === modeloId) : null;
  alvoSemanal = { modelo: true, modeloId: modeloId || null };
  el('escSemanalTitulo').textContent = m ? `Modelo: ${m.nome}` : 'Novo modelo de escala';
  el('escSemanalAjuda').textContent = 'Um modelo guarda horários por dia da semana para aplicar depois a várias pessoas (em "Alterar vários"). Mudar o modelo não muda o que já foi aplicado.';
  el('escSemanalNomeBox').classList.remove('hidden');
  el('escSemanalNome').value = m ? m.nome : '';
  el('btnEscUsarUnidade').classList.remove('hidden');
  preencherSemana(m ? m.periodos : []);
  el('btnEscSemanalSalvar').textContent = 'Salvar modelo';
  openModal('modalEscSemanal');
}

function abrirSemanal(profissionalId) {
  pendente = null;
  clearModalError('escSemanalErro');
  el('escSemanalNomeBox').classList.add('hidden');
  const prof = profissionalId ? dados.profissionais.find(p => p.id === profissionalId) : null;
  alvoSemanal = { profissionalId: profissionalId || null };
  el('escSemanalTitulo').textContent = prof ? `Escala de ${prof.nome}` : 'Horário da unidade';
  el('escSemanalAjuda').textContent = prof
    ? 'Quando a pessoa trabalha em cada dia. Para almoço, use dois períodos. Salvar publica a escala: só então ela aparece para agendar.'
    : 'Quando a unidade abre em cada dia. Para fechar no almoço, use dois períodos. Dia sem período = fechado.';
  el('btnEscUsarUnidade').classList.toggle('hidden', !prof);
  preencherSemana(prof ? prof.semanal : dados.unidade.semanal);
  el('btnEscSemanalSalvar').textContent = prof ? 'Salvar e publicar' : 'Salvar';
  openModal('modalEscSemanal');
}

function lerSemana(caixa = 'escSemana') {
  return [...el(caixa).querySelectorAll('.esc-periodo')]
    .map(l => ({ diaSemana: Number(l.dataset.dia), inicio: l.querySelector('.esc-ini').value, fim: l.querySelector('.esc-fim').value }))
    .filter(p => p.inicio || p.fim);
}

async function salvarSemanal() {
  clearModalError('escSemanalErro');
  const periodos = lerSemana();
  if (alvoSemanal.modelo) {
    const corpoModelo = { nome: el('escSemanalNome').value.trim(), periodos };
    try {
      await (alvoSemanal.modeloId
        ? api(`/disponibilidade/modelos/${alvoSemanal.modeloId}`, { method: 'PATCH', body: corpoModelo })
        : api('/disponibilidade/modelos', { method: 'POST', body: corpoModelo }));
      closeModal('modalEscSemanal'); showBanner('Modelo salvo.', 'ok'); carregarEscalas();
    } catch (err) { showModalError('escSemanalErro', err.message); }
    return;
  }
  const url = alvoSemanal.profissionalId ? `/disponibilidade/profissionais/${alvoSemanal.profissionalId}/semanal` : '/disponibilidade/unidade/semanal';
  const enviar = decisoes => api(url, { method: 'PUT', body: alvoSemanal.profissionalId ? { periodos, publicar: true, decisoes } : { periodos, decisoes } });
  const botao = el('btnEscSemanalSalvar');
  botao.disabled = true;
  const ok = await enviarComConflitos('escSemanalErro', enviar, undefined);
  botao.disabled = false;
  if (ok) { closeModal('modalEscSemanal'); showBanner('Horário salvo. Vale para os próximos agendamentos.', 'ok'); carregarEscalas(); }
}

// ---------- Data especial (Onda 1: quatro intenções) ----------
// Começa pelo que a pessoa quer fazer, não pelo tipo técnico. Cada intenção liga só os campos dela.
// "Abrir em dia especial ou estender" mostra ao vivo quem atende (GET /disponibilidade/previa, o mesmo
// cálculo da agenda) e grava unidade + equipe numa vez (POST /disponibilidade/dia-especial).
const INTENCOES = {
  fechar: { titulo: 'Fechar o salão', tipo: 'fechamento', unidade: true, pode: () => sessionPode('unidade:horario'), motivo: 'Ex.: feriado, recesso de fim de ano' },
  abrir: { titulo: 'Abrir em dia especial ou estender', tipo: 'horario', unidade: true, pode: () => sessionPode('unidade:horario'), motivo: 'Ex.: véspera de Natal, mutirão' },
  folga: { titulo: 'Folga ou férias', tipo: 'ausencia', unidade: false, pode: () => sessionPode('escala:bloquear'), motivo: 'Ex.: férias, folga, curso' },
  bloqueio: { titulo: 'Bloqueio rápido', tipo: 'bloqueio', unidade: false, pode: () => sessionPode('escala:bloquear'), motivo: 'Ex.: médico, reunião' }
};
// Período (D-088, parte 3): o seletor para frente (de hoje a +92 dias) preenche os campos ocultos De/Até,
// que o envio já usa. Quem vem de um dia tocado no mês abre já naquele dia.
let seletorExc = null;
let seletorDia = null;
let seletorLote = null;
const preencher = (de, ate) => p => { el(de).value = p.inicio; el(ate).value = p.fim; };
// Período para frente (data especial e lote, D-127): atalhos + calendário de dois toques, de hoje a +92 dias.
const MAX_DIAS = 92;
function calendarioFuturo(raiz, rotulo, aoMudar) {
  return createHopeDateCalendar(raiz, {
    mode: 'range', presets: FUTURE_PRESETS, today: todayStr, minDate: todayStr,
    maxDate: () => addDays(todayStr(), MAX_DIAS - 1), maxRangeDays: MAX_DIAS, label: rotulo,
    onSelect: sel => aoMudar({ inicio: sel.start, fim: sel.end })
  });
}
// Interruptor (D-127): texto do estado ao lado, para não depender só da cor nem da posição.
function marcarInterruptor(id, ligado, textoLigado, textoDesligado) {
  el(id).checked = ligado;
  const estado = el(id + 'Estado');
  if (estado) estado.textContent = ligado ? textoLigado : textoDesligado;
}
let intencao = null;
let dataInicialExc = null;
let profissionalContextoExc = null;
let previaDia = null; // última prévia do dia especial
const equipeSel = new Map(); // profissionalId → [{ inicio, fim }]
let previaTimer = null;
let previaSeq = 0;
const diaMes = d => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const periodosDe = caixa => [...el(caixa).querySelectorAll('.esc-periodo')]
  .map(l => ({ inicio: l.querySelector('.esc-ini').value, fim: l.querySelector('.esc-fim').value }))
  .filter(p => p.inicio || p.fim);
const periodosCompletos = ps => ps.filter(p => p.inicio && p.fim && p.fim > p.inicio);

// Horário sugerido para abrir a unidade num dia: o do próprio dia da semana; senão o de sábado; senão 09–18.
function horarioSugerido(data) {
  const sem = dados.unidade.semanal;
  const dia = new Date(`${data}T12:00:00Z`).getUTCDay();
  const doDia = sem.filter(p => p.diaSemana === dia);
  const base = doDia.length ? doDia : sem.filter(p => p.diaSemana === 6);
  return base.length ? base.map(p => ({ inicio: p.inicio, fim: p.fim })) : [{ inicio: '09:00', fim: '18:00' }];
}

export async function abrirExcecao(opcoes = null) {
  const contexto = opcoes && typeof opcoes === 'object' ? opcoes : { data: opcoes };
  const data = contexto.data || null;
  const profissionalId = contexto.profissionalId || null;
  if (profissionalId && (!sessionPode('escala:bloquear')
      || (!sessionPode('escala:bloquear', true) && profissionalId !== proprioId()))) return;
  try {
    if (!dados || profissionalId) dados = await api('/disponibilidade');
  } catch (err) { showBanner(err.message, 'error'); return; }
  if (!dados || (profissionalId && !dados.profissionais.some(p => p.id === profissionalId))) return;
  profissionalContextoExc = profissionalId;
  pendente = null; intencao = null; previaDia = null; equipeSel.clear();
  clearModalError('escExcErro');
  dataInicialExc = data && data >= todayStr() ? data : todayStr();
  const podeTodos = sessionPode('escala:editar') || sessionPode('escala:bloquear', true);
  const alvos = dados.profissionais.filter(p => podeTodos || p.id === proprioId()).map(p => [p.id, p.nome]);
  el('escExcAlvo').disabled = Boolean(profissionalContextoExc);
  el('escExcAlvo').innerHTML = alvos.map(([v, t]) => `<option value="${escapeHtml(v)}">${escapeHtml(t)}</option>`).join('');
  if (profissionalContextoExc) el('escExcAlvo').value = profissionalContextoExc;
  if (!seletorExc) seletorExc = calendarioFuturo(el('escExcPeriodo'), 'Período da data especial', preencher('escExcDe', 'escExcAte'));
  seletorExc.setSelection({ start: dataInicialExc, end: dataInicialExc });
  if (!seletorDia) {
    seletorDia = createHopeDateCalendar(el('escExcDiaCal'), {
      mode: 'single', presets: ['today', 'tomorrow', 'custom'], today: todayStr, minDate: todayStr,
      label: 'Dia do horário especial',
      onSelect: sel => { el('escExcDia').value = sel.date; agendarPrevia(); }
    });
  }
  el('escExcDe').value = dataInicialExc; el('escExcAte').value = dataInicialExc;
  el('escExcMotivo').value = ''; delete el('escExcMotivo').dataset.feriado;
  el('escExcPeriodos').innerHTML = '';
  el('escExcPrevia').innerHTML = ''; el('escExcEquipe').innerHTML = '';
  for (const b of el('escExcIntencoes').querySelectorAll('[data-esc-intencao]')) b.classList.toggle('hidden', !INTENCOES[b.dataset.escIntencao].pode() || Boolean(profissionalContextoExc && INTENCOES[b.dataset.escIntencao].unidade));
  el('escExcIntencoes').classList.remove('hidden');
  el('escExcForm').classList.add('hidden');
  el('btnEscExcSalvar').classList.add('hidden');
  el('escExcTitulo').textContent = data ? `Data especial · ${dataBR(dataInicialExc)}` : 'Data especial';
  openModal('modalEscExcecao');
  if (contexto.intencao) escolherIntencao(contexto.intencao);
}

function escolherIntencao(chave) {
  const it = INTENCOES[chave];
  if (!it || !it.pode() || (profissionalContextoExc && it.unidade)) return;
  intencao = chave;
  clearModalError('escExcErro');
  el('escExcTitulo').textContent = it.titulo;
  el('escExcIntencoes').classList.add('hidden');
  el('escExcForm').classList.remove('hidden');
  el('btnEscExcSalvar').classList.remove('hidden');
  el('btnEscExcSalvar').textContent = 'Salvar';
  el('escExcTipo').value = it.tipo;
  el('escExcAlvoBox').classList.toggle('hidden', it.unidade);
  const abrir = chave === 'abrir';
  const fechar = chave === 'fechar';
  // D-127: abrir e fechar a unidade são o mesmo interruptor; o cartão escolhido já o deixa na posição.
  el('escExcAbreBox').classList.toggle('hidden', !abrir && !fechar);
  marcarInterruptor('escExcAbre', abrir, 'Abre', 'Fechado');
  el('escExcDiaInteiroBox').classList.toggle('hidden', !fechar);
  mostrarFeriados(fechar);
  marcarInterruptor('escExcDiaInteiro', true, 'Dia inteiro', 'Só um trecho');
  seletorExc.setSelection({ start: dataInicialExc, end: dataInicialExc });
  preencher('escExcDe', 'escExcAte')({ inicio: dataInicialExc, fim: dataInicialExc });
  el('escExcPeriodo').classList.toggle('hidden', abrir);
  el('escExcDiaBox').classList.toggle('hidden', !abrir);
  el('escExcAbrirBox').classList.toggle('hidden', !abrir);
  el('escExcPeriodosBox').classList.toggle('hidden', chave === 'folga' || fechar);
  el('escExcPeriodosRotulo').textContent = abrir ? 'Horário da unidade' : fechar ? 'Trecho fechado' : 'Horário bloqueado';
  el('escExcMotivo').placeholder = it.motivo;
  el('escExcPeriodos').innerHTML = '';
  if (chave === 'bloqueio') el('escExcPeriodos').innerHTML = linhaPeriodo(0);
  if (abrir) {
    el('escExcDia').value = dataInicialExc;
    seletorDia.setSelection({ date: dataInicialExc });
    el('escExcPeriodos').innerHTML = horarioSugerido(dataInicialExc).map(p => linhaPeriodo(0, p)).join('');
    const podeEquipe = sessionPode('escala:editar');
    el('escExcEquipeBox').classList.toggle('hidden', !podeEquipe);
    el('escExcEquipeSemPermissao').classList.toggle('hidden', podeEquipe);
    atualizarPrevia();
  }
  const foco = el('escExcForm').querySelector(it.unidade ? '#escExcAbre' : '#escExcAlvo');
  if (foco) foco.focus();
}

// Feriados nacionais dos próximos 92 dias (BrasilAPI pelo servidor) no "Fechar o salão". É sugestão:
// tocar preenche a data e o motivo, e só "Salvar" grava. Municipais e estaduais não vêm; falha some calada.
let feriadosSeq = 0;
async function mostrarFeriados(ligado) {
  const caixa = el('escExcFeriados');
  const seq = ++feriadosSeq;
  caixa.classList.add('hidden');
  caixa.innerHTML = '';
  if (!ligado) return;
  const de = todayStr();
  const lista = await feriadosEntre(de, addDays(de, MAX_DIAS - 1));
  if (seq !== feriadosSeq || intencao !== 'fechar' || !lista.length) return;
  caixa.innerHTML = `<p class="body-sm esc-rotulo">Feriados nacionais nos próximos 3 meses</p>
    <div class="esc-feriados-lista" role="group" aria-label="Feriados nacionais">${lista.map(f => `<button type="button" class="esc-feriado" aria-pressed="false"
      data-feriado-data="${escapeHtml(f.data)}" data-feriado-nome="${escapeHtml(f.nome)}"><b>${escapeHtml(diaMes(f.data))}</b>${escapeHtml(f.nome)}</button>`).join('')}</div>
    <p class="body-sm text-tertiary">Feriados da cidade e do estado não aparecem aqui.</p>`;
  caixa.classList.remove('hidden');
}
function escolherFeriado(botao) {
  const data = botao.dataset.feriadoData;
  if (!data || data < todayStr()) return;
  for (const b of el('escExcFeriados').querySelectorAll('.esc-feriado')) b.setAttribute('aria-pressed', String(b === botao));
  seletorExc.setSelection({ start: data, end: data });
  preencher('escExcDe', 'escExcAte')({ inicio: data, fim: data });
  const motivo = el('escExcMotivo');
  if (!motivo.value.trim() || motivo.dataset.feriado === motivo.value) { motivo.value = botao.dataset.feriadoNome; motivo.dataset.feriado = motivo.value; }
}

function voltarIntencoes() {
  intencao = null; equipeSel.clear(); previaDia = null;
  clearModalError('escExcErro');
  el('escExcTitulo').textContent = 'Data especial';
  el('escExcForm').classList.add('hidden');
  el('btnEscExcSalvar').classList.add('hidden');
  el('escExcIntencoes').classList.remove('hidden');
}

// ---- Prévia ao vivo do dia especial ----
function agendarPrevia() {
  clearTimeout(previaTimer);
  previaTimer = setTimeout(atualizarPrevia, 300);
}

async function atualizarPrevia() {
  if (intencao !== 'abrir') return;
  const data = el('escExcDia').value;
  const caixa = el('escExcPrevia');
  if (!data || data < todayStr()) { previaDia = null; caixa.innerHTML = '<p class="body-sm esc-alerta" role="alert">Escolha hoje ou um dia à frente.</p>'; el('escExcEquipe').innerHTML = ''; return; }
  const periodos = periodosCompletos(periodosDe('escExcPeriodos'));
  const seq = ++previaSeq;
  caixa.innerHTML = '<p class="body-sm text-tertiary esc-carregando">Vendo quem atende…</p>';
  try {
    const q = `data=${encodeURIComponent(data)}${periodos.length ? `&periodos=${encodeURIComponent(periodos.map(p => `${p.inicio}-${p.fim}`).join(','))}` : ''}`;
    const v = await api(`/disponibilidade/previa?${q}`);
    if (seq !== previaSeq || intencao !== 'abrir') return; // resposta velha: outra prévia já foi pedida
    previaDia = v;
    for (const pessoa of v.profissionais) if (pessoa.marcadoPeloProfissional) equipeSel.delete(pessoa.profissionalId);
    renderPrevia();
  } catch (err) {
    if (seq !== previaSeq) return;
    previaDia = null;
    caixa.innerHTML = `<p class="body-sm esc-alerta" role="alert">Não deu para ver quem atende: ${escapeHtml(err.message)}. Tente de novo.</p>`;
    el('escExcEquipe').innerHTML = '';
  }
}

function statusDaPessoa(x) {
  // Texto puro: quem compõe o HTML (linhaEquipe) escapa com escapeHtml.
  if (x.ausente) return { texto: 'Folga ou férias marcada' + (x.motivoAusencia ? ' (' + x.motivoAusencia + ')' : '') + ': fica preservada', classe: 'esc-preservado' };
  if (x.atende) return { texto: `Escala de sempre: ${periodosTexto(x.periodos)}`, classe: 'esc-ok' };
  if (!x.escalaPublicada) return { texto: 'Escala não publicada', classe: '' };
  return { texto: 'Não trabalha neste dia', classe: '' };
}

function linhaEquipe(x) {
  const st = statusDaPessoa(x);
  const alterado = equipeSel.has(x.profissionalId);
  const periodos = alterado ? equipeSel.get(x.profissionalId) : x.periodos;
  const ligado = alterado ? periodos.length > 0 : x.atende && !x.ausente;
  const protegido = x.marcadoPeloProfissional === true;
  const sab = x.sabado.length ? ` · sáb ${periodosTexto(x.sabado)}` : '';
  const horas = ligado ? periodos.map(p => `<div class="esc-periodo">
      <input type="time" class="esc-ini" aria-label="${escapeHtml(x.nome)}: início" value="${escapeHtml(p.inicio)}"${protegido ? ' disabled' : ''}/>
      <span>às</span>
      <input type="time" class="esc-fim" aria-label="${escapeHtml(x.nome)}: fim" value="${escapeHtml(p.fim)}"${protegido ? ' disabled' : ''}/>
      <button type="button" class="esc-mini" data-equipe-tirar aria-label="${escapeHtml(x.nome)}: remover período"${periodos.length <= 1 || protegido ? ' disabled' : ''}>−</button>
    </div>`).join('') : '';
  return `<div class="esc-equipe-linha" data-equipe-prof="${escapeHtml(x.profissionalId)}" data-estado="${x.ausente ? 'ausente' : ligado ? 'atende' : 'livre'}">
    <label class="hope-switch-linha esc-equipe-quem"><span><b>${escapeHtml(x.nome)}</b><small class="esc-equipe-status ${st.classe}">${escapeHtml(st.texto + sab)}</small>
      ${protegido ? '<span class="esc-protegido">Marcado pelo profissional (preservado)</span>' : ''}</span>
      <span class="hope-switch-lado"><small>${ligado ? 'Trabalha' : 'Folga'}</small>
      <input type="checkbox" role="switch" class="hope-switch" data-equipe-marcar aria-label="${escapeHtml(x.nome)}: trabalha neste dia"${ligado ? ' checked' : ''}${protegido ? ' disabled' : ''}/></span></label>
    ${x.ausente && !protegido ? '<p class="body-sm text-tertiary">Ausência preservada. Remova-a individualmente na ficha antes de ligar.</p>' : ''}
    ${horas ? `<div class="esc-equipe-horas">${horas}<button type="button" class="esc-mini" data-equipe-mais${protegido ? ' disabled' : ''}>+ Período</button></div>` : ''}
  </div>`;
}

function renderPrevia(nota = '') {
  const v = previaDia;
  if (!v) return;
  const dia = `${diaMes(v.data)} é ${DIAS[v.diaSemana].toLowerCase()}`;
  const comEquipe = [...equipeSel].filter(([id, ps]) => ps.length && v.profissionais.some(x => x.profissionalId === id && !x.ausente)).length;
  const atendem = v.profissionais.filter(x => equipeSel.has(x.profissionalId) ? equipeSel.get(x.profissionalId).length : x.atende && !x.ausente).length;
  let msg; let classe = 'esc-aviso-ok';
  if (v.unidade.estado === 'fechada') { msg = `A unidade está fechada em ${diaMes(v.data)}. Remova o fechamento antes de abrir.`; classe = 'esc-aviso-erro'; }
  else if (!atendem) { msg = `${dia} e nenhum profissional trabalha. Quem vai atender?`; classe = 'esc-aviso-alerta'; }
  else if (v.equipeVazia) msg = `${dia}: ninguém trabalha na escala de sempre; ${comEquipe} vai(ão) atender com o horário escolhido.`;
  else msg = `${dia}: ${atendem} profissional(is) atendem com a configuração escolhida.`;
  el('escExcPrevia').innerHTML = `<p class="body-sm esc-aviso ${classe}" role="status">${escapeHtml(msg)}</p>${nota ? `<p class="body-sm text-tertiary esc-copia" role="status">${escapeHtml(nota)}</p>` : ''}`;
  el('escExcEquipe').innerHTML = v.profissionais.length ? v.profissionais.map(linhaEquipe).join('') : '<p class="body-sm text-tertiary">Nenhum profissional ativo.</p>';
  const vazio = !v.profissionais.some(x => equipeSel.has(x.profissionalId) ? equipeSel.get(x.profissionalId).length : x.atende && !x.ausente);
  el('btnEscExcSalvar').textContent = vazio ? 'Salvar sem ninguém atendendo' : 'Salvar';
  el('btnEscCopiarSabado').disabled = !v.profissionais.some(x => !x.ausente && x.sabado.length);
}

// Lê da tela o horário de cada pessoa marcada (a tela é a fonte enquanto o modal está aberto).
function lerEquipeDaTela() {
  for (const linha of el('escExcEquipe').querySelectorAll('[data-equipe-prof]')) {
    const id = linha.dataset.equipeProf;
    if (!equipeSel.has(id) && linha.dataset.equipeAlterada !== 'true') continue;
    if (!linha.querySelector('[data-equipe-marcar]').checked) { equipeSel.set(id, []); continue; }
    const ps = [...linha.querySelectorAll('.esc-periodo')].map(l => ({ inicio: l.querySelector('.esc-ini').value, fim: l.querySelector('.esc-fim').value }));
    if (ps.length) equipeSel.set(id, ps);
  }
}

// "Copiar escala de sábado": marca quem tem sábado com o horário de sábado. Quem já tem folga ou
// férias na data fica de fora (preservado); o servidor também recusa sobrescrever.
function copiarSabado() {
  if (!previaDia) return;
  lerEquipeDaTela();
  const copiados = []; const preservados = []; const semSabado = [];
  for (const x of previaDia.profissionais) {
    if (x.ausente || x.marcadoPeloProfissional) { preservados.push(x.nome); equipeSel.delete(x.profissionalId); continue; }
    if (!x.sabado.length) { semSabado.push(x.nome); continue; }
    equipeSel.set(x.profissionalId, x.sabado.map(p => ({ ...p })));
    copiados.push(x.nome);
  }
  const partes = [`Escala de sábado copiada para ${copiados.length}.`];
  if (preservados.length) partes.push(`Preservado(s) por folga ou férias: ${preservados.join(', ')}.`);
  if (semSabado.length) partes.push(`Sem escala de sábado: ${semSabado.join(', ')}.`);
  renderPrevia(partes.join(' '));
}

function marcarNaEquipe(caixa) {
  const linha = caixa.closest('[data-equipe-prof]');
  const id = linha.dataset.equipeProf;
  const x = previaDia && previaDia.profissionais.find(p => p.profissionalId === id);
  if (!x || x.marcadoPeloProfissional) { caixa.checked = x?.atende && !x?.ausente; return; }
  lerEquipeDaTela();
  if (caixa.checked) {
    const unidade = periodosCompletos(periodosDe('escExcPeriodos'));
    equipeSel.set(id, x.periodos.length ? x.periodos.map(p => ({ ...p })) : x.sabado.length ? x.sabado.map(p => ({ ...p })) : unidade.length ? unidade.map(p => ({ ...p })) : [{ inicio: '09:00', fim: '18:00' }]);
  } else equipeSel.set(id, []);
  renderPrevia();
}

async function salvarDiaEspecial() {
  const data = el('escExcDia').value;
  const periodos = periodosDe('escExcPeriodos');
  lerEquipeDaTela();
  const equipe = [...equipeSel].map(([profissionalId, ps]) => ps.length
    ? { profissionalId, periodos: ps.filter(p => p.inicio || p.fim) } : { profissionalId, ativo: false });
  const motivo = el('escExcMotivo').value.trim() || undefined;
  let resposta = null;
  const enviar = async decisoes => { resposta = await api('/disponibilidade/dia-especial', { method: 'POST', body: { data, periodos, equipe, motivo, decisoes } }); return resposta; };
  const botao = el('btnEscExcSalvar');
  botao.disabled = true;
  const ok = await enviarComConflitos('escExcErro', enviar, undefined);
  botao.disabled = false;
  if (!ok) return;
  closeModal('modalEscExcecao');
  const imp = resposta && resposta.impacto;
  if (imp && imp.equipeVazia) showBanner('Dia especial salvo, mas ninguém vai atender: escolha a equipe para abrir a agenda.', 'warning');
  else showBanner(`Dia especial salvo${imp ? `: ${imp.atendem} profissional(is) atendem` : ''}.`, 'ok');
  carregarEscalas(); loadWeekAgenda().catch(() => {}); document.dispatchEvent(new CustomEvent('escala:mudou'));
}

async function salvarExcecao() {
  clearModalError('escExcErro');
  if (!intencao) return;
  if (intencao === 'abrir') return salvarDiaEspecial();
  const it = INTENCOES[intencao];
  const profissionalId = it.unidade ? null : el('escExcAlvo').value || null;
  const tipo = it.tipo;
  const periodos = tipo === 'ausencia' ? undefined : periodosDe('escExcPeriodos');
  const body = { tipo, dataInicio: el('escExcDe').value, dataFim: el('escExcAte').value || el('escExcDe').value, motivo: el('escExcMotivo').value.trim() || undefined };
  if (profissionalId) body.profissionalId = profissionalId;
  if (periodos && periodos.length) body.periodos = periodos;
  let resposta = null;
  const enviar = async decisoes => { resposta = await api('/disponibilidade/excecoes', { method: 'POST', body: { ...body, decisoes } }); return resposta; };
  const botao = el('btnEscExcSalvar');
  botao.disabled = true;
  const ok = await enviarComConflitos('escExcErro', enviar, undefined);
  botao.disabled = false;
  if (!ok) return;
  closeModal('modalEscExcecao');
  const aviso = resposta && Array.isArray(resposta.avisos) && resposta.avisos.find(a => a.codigo === 'NINGUEM_ATENDE');
  if (aviso) showBanner(`Salvo, mas ninguém atende em ${aviso.datas.map(diaMes).join(', ')}: abra a agenda de alguém nesse dia.`, 'warning');
  else showBanner('Data especial salva.', 'ok');
  carregarEscalas();
}

export function acoesExcecao(excecao, hoje = todayStr()) {
  const e = excecao;
  const propria = e.profissionalId === proprioId();
  const autoridade = !e.profissionalId ? sessionPode('unidade:horario')
    : e.tipo === 'horario' ? sessionPode('escala:editar')
    : sessionPode('escala:bloquear') && (sessionPode('escala:bloquear', true) || propria);
  const autonomia = e.marcadoPeloProfissional && !propria;
  const passada = e.dataFim < hoje;
  const emCurso = e.dataInicio < hoje;
  return {
    exibir: autoridade,
    remover: autoridade && !autonomia && !emCurso && !passada,
    encurtar: autoridade && !autonomia && !passada
      && (e.tipo === 'bloqueio' || (e.tipo === 'ausencia' && e.dataFim > e.dataInicio)),
    motivo: autonomia ? 'Só o próprio profissional pode alterar.'
      : passada ? 'Data passada protegida.' : emCurso ? 'Dias passados protegidos. Pode encurtar de hoje em diante.' : ''
  };
}

export function encurtarExcecao(excecao) {
  if (!excecao || !acoesExcecao(excecao).encurtar) return;
  abrirBloqueio(excecao);
  const minimo = addDays(todayStr(), -1);
  const input = el('slotNovaData');
  if (input && input.min < minimo) input.min = minimo;
}

export async function removerExcecao(excecaoOuId) {
  const excecao = typeof excecaoOuId === 'object' ? excecaoOuId
    : dados?.excecoes.find(e => e.id === excecaoOuId);
  if (!excecao || !acoesExcecao(excecao).remover) return;
  const id = excecao.id;
  const enviar = decisoes => api(`/disponibilidade/excecoes/${id}`, { method: 'DELETE', body: { decisoes } });
  try {
    const r = await enviar(undefined);
    showBanner('Data especial removida.', 'ok');
    avisarAfetadosDepois(r);
    carregarEscalas();
  } catch (err) {
    if (err.code === 'CONFLITOS_PENDENTES' && err.details) {
      showBanner(`${err.details.afetados.length} agendamento(s) ficariam fora do horário. Trate-os na agenda antes de remover.`, 'error');
    } else showBanner(err.message, 'error');
  }
}

// Remover de todos do grupo (recesso coletivo, férias da equipe). Cada exceção sai pela mesma rota de
// sempre (com a defesa D-046 e o passado protegido no servidor); o resumo diz quantas saíram.
// "Remover de todos": uma remoção por pessoa pela rota de sempre (mesma permissão e trilha). Não é
// atômico; por isso é recuperável: 404 conta como já removida (repetir é seguro), sem conexão ou
// troca de contexto para na hora e diz quem ficou; o grupo continua na lista para tentar o resto.
let removendoGrupo = false;
async function removerGrupo(ids) {
  if (removendoGrupo) return;
  const lista = ids.map(id => dados && dados.excecoes.find(e => e.id === id)).filter(e => e && acoesExcecao(e).remover);
  if (!lista.length) return;
  const e = lista[0];
  const datas = e.dataInicio === e.dataFim ? dataBR(e.dataInicio) : `${dataBR(e.dataInicio)} a ${dataBR(e.dataFim)}`;
  const ok = await confirmAction({ title: 'Remover de todos?', message: `${TIPO[e.tipo] || e.tipo} de ${lista.length} ${lista.length === 1 ? 'pessoa' : 'pessoas'} em ${datas} sai da escala.`, confirmLabel: 'Remover', danger: true });
  if (!ok) return;
  removendoGrupo = true;
  document.querySelectorAll('[data-esc-remover-grupo]').forEach(b => { b.disabled = true; });
  let saiu = 0; const ficaram = []; let parou = null;
  try {
    for (const x of lista) {
      const nome = x.profissionalId ? ((dados.profissionais.find(p => p.id === x.profissionalId) || {}).nome || 'Profissional') : 'Unidade';
      if (parou) { ficaram.push(nome); continue; }
      try { avisarAfetadosDepois(await api(`/disponibilidade/excecoes/${x.id}`, { method: 'DELETE', body: {} })); saiu++; }
      catch (err) {
        if (err && err.status === 404) { saiu++; continue; }
        // Com agendamentos afetados, a remoção individual mostra a lista e pede a decisão.
        ficaram.push(err && err.code === 'CONFLITOS_PENDENTES' ? nome + ' (tem agendamentos: use "Remover só para")' : nome);
        if (err && (err.code === 'NETWORK_ERROR' || err.status === 503 || err.name === 'StaleContextError')) parou = 'sem conexão';
      }
    }
  } finally { removendoGrupo = false; }
  if (ficaram.length) showBanner(saiu + ' removida(s). Ficou para ' + ficaram.join(', ') + (parou ? ' (' + parou + ')' : '') + '. Tente de novo pela lista; repetir é seguro.', 'error');
  else showBanner(`Removida de ${saiu} ${saiu === 1 ? 'pessoa' : 'pessoas'}.`, 'ok');
  carregarEscalas(); loadWeekAgenda().catch(() => {}); document.dispatchEvent(new CustomEvent('escala:mudou'));
}

// ---------- Histórico de bloqueios (D-046) ----------
// Da trilha imutável do servidor. "Baixar cópia" salva o CSV; o código SHA-256 confere que o
// arquivo guardado é o mesmo que o sistema gerou.
let historico = null;
const dataHoraBR = iso => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
async function verHistorico() {
  const box = el('escHistorico');
  box.innerHTML = '<p class="body-sm text-tertiary">Carregando…</p>';
  try {
    historico = await api('/disponibilidade/bloqueios/historico');
    const ACAO = { marcou: 'marcou', removeu: 'removeu', encurtou: 'encurtou', definiu_escala: 'teve a escala semanal definida', aceitou_escala: 'aceitou a escala semanal' };
    const linhas = historico.itens.map(i => {
      const quem = i.origem === 'profissional' ? 'pelo próprio profissional' : 'por ' + escapeHtml(i.feitoPor) + ' (equipe)';
      let oque;
      if (i.tipo === 'escala') oque = escapeHtml(ACAO[i.acao] || i.acao) + ': ' + escapeHtml(i.detalhe || '');
      else {
        const datas = i.dataInicio === i.dataFim ? dataBR(i.dataInicio) : dataBR(i.dataInicio) + ' a ' + dataBR(i.dataFim);
        const horas = i.inicio ? ' ' + i.inicio + '–' + i.fim : '';
        oque = escapeHtml(ACAO[i.acao] || i.acao) + ' ' + escapeHtml((TIPO[i.tipo] || i.tipo).toLowerCase()) + ' em ' + escapeHtml(datas + horas)
          + (i.detalhe ? ' (' + escapeHtml(i.detalhe) + ')' : '') + (i.motivo ? ' · ' + escapeHtml(i.motivo) : '');
      }
      return '<div class="esc-excecao" data-historico="' + escapeHtml(i.acao) + '"><span><b>' + escapeHtml(dataHoraBR(i.quando)) + '</b> · ' + escapeHtml(i.profissional) + ' '
        + oque + ' · ' + quem + '</span></div>';
    }).join('') || '<p class="body-sm text-tertiary">Nenhum registro ainda.</p>';
    const c = historico.cadeia;
    const trilha = !c ? '' : c.ok
      ? '<p class="body-sm" id="escTrilha" data-ok="1">Trilha íntegra: ' + c.total + ' registros encadeados, nenhum alterado ou apagado.</p>'
      : '<p class="body-sm" id="escTrilha" data-ok="0" role="alert" style="color:var(--md-error)">Atenção: a trilha tem uma quebra no registro ' + escapeHtml(String(c.quebraEm)) + ' (' + escapeHtml(c.motivo || '') + ').</p>';
    box.innerHTML = trilha + linhas + (historico.itens.length
      ? '<button type="button" class="btn btn-secondary esc-btn" id="btnEscHistBaixar">Baixar cópia (CSV)</button><p class="body-sm text-tertiary" id="escHistSha">Código de conferência (SHA-256): ' + escapeHtml(historico.sha256) + '</p>'
        + '<p class="body-sm text-tertiary">Guarde a cópia fora do sistema (e-mail, nuvem): ela traz o último elo da trilha e mostra se algo mudou depois.</p>'
      : '');
  } catch (err) {
    box.innerHTML = '<p class="body-sm" role="alert" style="color:var(--md-error)">' + escapeHtml(err.message) + '</p>';
  }
}
async function aceitarEscala(eventoId, botao) {
  botao.disabled = true;
  try {
    await api('/disponibilidade/escala/aceitar', { method: 'POST', body: { eventoId } });
    showBanner('Escala aceita. Fica registrado no histórico.', 'ok');
    carregarEscalas();
  } catch (err) { showBanner(err.message, 'error'); botao.disabled = false; }
}

function baixarHistorico() {
  if (!historico) return;
  baixarArquivo('historico-bloqueios-' + historico.geradoEm.slice(0, 10) + '.csv', historico.csv);
}

// ---------- Alterar vários de uma vez (D-035) ----------
const ACOES_LOTE = [
  ['ausencia', 'Ausência (dia inteiro): folga, férias, treinamento'],
  ['bloqueio', 'Bloquear parte do dia'],
  ['horario', 'Horário excepcional nestas datas'],
  ['fechamento', 'Fechar a unidade (só para a unidade)'],
  ['semanal', 'Mesma semana padrão para todos os escolhidos'],
  ['modelo_semanal', 'Aplicar um modelo como semana padrão'],
  ['modelo_periodo', 'Aplicar um modelo nestas datas']
];

// Texto fixo (sem dado de cadastro): fica fora da interpolação.
// Alvo do lote como interruptor (D-127). `attr` é constante do código; o nome é escapado.
function interruptorAlvo(attr, nome) {
  return '<label class="hope-switch-linha esc-lote-alvo"><span><b>' + escapeHtml(nome) + '</b></span>'
    + '<input type="checkbox" role="switch" class="hope-switch" ' + attr + '/></label>';
}

// Datas não consecutivas escolhidas no calendário do mês da agenda (D-050). null = De/Até.
let loteDatas = null;
export async function abrirLoteComDatas(datas) {
  if (!dados) await carregarEscalas();
  if (!dados) return;
  abrirLote(datas);
}

function abrirLote(datas = null) {
  loteDatas = Array.isArray(datas) && datas.length ? datas : null;
  pendente = null; loteOk = null;
  clearModalError('escLoteErro');
  el('escLotePrevia').innerHTML = '';
  el('btnEscLoteAplicar').disabled = true;
  el('escLoteAlvos').innerHTML = interruptorAlvo('data-lote-todos', 'Todos os profissionais')
    + (sessionPode('unidade:horario') ? interruptorAlvo('data-lote-alvo=""', 'Unidade') : '')
    + dados.profissionais.map(p => interruptorAlvo('data-lote-alvo="' + escapeHtml(p.id) + '"', p.nome)).join('');
  el('escLoteAcao').innerHTML = ACOES_LOTE.filter(([v]) => (!v.startsWith('modelo') || modelos.length) && (!loteDatas || !['semanal', 'modelo_semanal', 'modelo_periodo'].includes(v))).map(([v, t]) => `<option value="${v}">${escapeHtml(t)}</option>`).join('');
  el('escLoteModelo').innerHTML = modelos.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.nome)}</option>`).join('');
  const hoje = todayStr();
  // Mudar o período invalida a prévia, como mudar qualquer outro campo do lote.
  if (!seletorLote) seletorLote = calendarioFuturo(el('escLotePeriodo'), 'Período da escala em lote',
    p => { preencher('escLoteDe', 'escLoteAte')(p); loteOk = null; el('btnEscLoteAplicar').disabled = true; el('escLotePrevia').innerHTML = ''; });
  seletorLote.reset();
  el('escLoteDe').value = hoje; el('escLoteAte').value = hoje; el('escLoteMotivo').value = '';
  el('escLotePeriodos').innerHTML = '';
  preencherSemana([], 'escLoteSemana');
  atualizarLote();
  openModal('modalEscLote');
}

function atualizarLote() {
  const a = el('escLoteAcao').value;
  loteOk = null; el('btnEscLoteAplicar').disabled = true; el('escLotePrevia').innerHTML = '';
  el('escLoteModeloBox').classList.toggle('hidden', !a.startsWith('modelo'));
  el('escLoteDatasBox').classList.toggle('hidden', Boolean(loteDatas) || a === 'semanal' || a === 'modelo_semanal');
  const avulsas = el('escLoteDatasAvulsas');
  avulsas.classList.toggle('hidden', !loteDatas);
  avulsas.textContent = loteDatas ? 'Datas: ' + loteDatas.map(dataBR).join(', ') : '';
  el('escLotePeriodosBox').classList.toggle('hidden', !['horario', 'bloqueio', 'fechamento'].includes(a));
  el('escLoteSemanaBox').classList.toggle('hidden', a !== 'semanal');
  if (['horario', 'bloqueio'].includes(a) && !el('escLotePeriodos').children.length) el('escLotePeriodos').innerHTML = linhaPeriodo(0);
}

function corpoLote() {
  const marcados = [...el('escLoteAlvos').querySelectorAll('input[data-lote-alvo]:checked')].map(i => i.dataset.loteAlvo);
  const a = el('escLoteAcao').value;
  const datas = loteDatas ? { datas: loteDatas } : { dataInicio: el('escLoteDe').value, dataFim: el('escLoteAte').value || el('escLoteDe').value };
  let operacao;
  if (a === 'modelo_semanal') operacao = { modeloId: el('escLoteModelo').value, modo: 'semanal' };
  else if (a === 'modelo_periodo') operacao = { modeloId: el('escLoteModelo').value, modo: 'periodo', ...datas };
  else if (a === 'semanal') operacao = { tipo: 'semanal', periodos: lerSemana('escLoteSemana') };
  else {
    const periodos = [...el('escLotePeriodos').querySelectorAll('.esc-periodo')]
      .map(l => ({ inicio: l.querySelector('.esc-ini').value, fim: l.querySelector('.esc-fim').value })).filter(p => p.inicio || p.fim);
    operacao = { tipo: a, ...datas, ...(periodos.length && a !== 'ausencia' ? { periodos } : {}) };
  }
  const motivo = el('escLoteMotivo').value.trim();
  if (motivo && !a.endsWith('semanal')) operacao.motivo = motivo;
  return { incluirUnidade: marcados.includes(''), profissionalIds: marcados.filter(Boolean), operacao };
}

async function previaLote() {
  clearModalError('escLoteErro');
  loteOk = null; el('btnEscLoteAplicar').disabled = true;
  const corpoAtual = corpoLote();
  try {
    const p = await api('/disponibilidade/lote', { method: 'POST', body: { ...corpoAtual, simular: true } });
    const afet = p.afetados.map(x => `<li>${escapeHtml(dataBR(x.data))} ${escapeHtml(x.horario)} · ${escapeHtml(x.profissional || '')}${x.cliente ? ` · ${escapeHtml(x.cliente)}` : ''}</li>`).join('');
    const inval = p.invalidos.map(x => `<li>${escapeHtml(x.alvo)}: ${escapeHtml(x.motivo)}</li>`).join('');
    el('escLotePrevia').innerHTML = `
      <p class="body-sm"><b>${escapeHtml(p.alteracao)}</b></p>
      <p class="body-sm">Para: ${escapeHtml(p.alvos.map(x => x.nome).join(', ') || 'ninguém')}</p>
      ${p.afetados.length ? `<p class="body-sm esc-alerta">${p.afetados.length} agendamento(s) ficariam fora do horário:</p><ul class="esc-conflitos">${afet}</ul>` : '<p class="body-sm">Nenhum agendamento afetado.</p>'}
      ${p.invalidos.length ? `<p class="body-sm esc-alerta">Corrija antes de aplicar:</p><ul class="esc-conflitos">${inval}</ul>` : ''}`;
    if (!p.invalidos.length && p.alvos.length) {
      loteOk = corpoAtual;
      el('btnEscLoteAplicar').disabled = false;
      el('btnEscLoteAplicar').textContent = p.afetados.length ? 'Aplicar e manter os agendamentos' : 'Aplicar';
      pendente = p.afetados.length ? { decisoes: p.afetados.map(x => ({ agendamentoId: x.agendamentoId, decisao: 'manter' })) } : null;
    }
  } catch (err) { showModalError('escLoteErro', err.message); }
}

async function aplicarLote() {
  if (!loteOk) return;
  const botao = el('btnEscLoteAplicar');
  botao.disabled = true;
  const ok = await enviarComConflitos('escLoteErro', decisoes => api('/disponibilidade/lote', { method: 'POST', body: { ...loteOk, decisoes } }), pendente ? pendente.decisoes : undefined);
  if (ok) { closeModal('modalEscLote'); showBanner('Alteração aplicada a todos os escolhidos.', 'ok'); carregarEscalas(); loadWeekAgenda().catch(() => {}); document.dispatchEvent(new CustomEvent('escala:mudou')); }
  else botao.disabled = false;
}

async function acaoModelo(tipo, id) {
  try {
    if (tipo === 'duplicar') await api(`/disponibilidade/modelos/${id}/duplicar`, { method: 'POST', body: {} });
    if (tipo === 'arquivar') await api(`/disponibilidade/modelos/${id}`, { method: 'PATCH', body: { arquivado: true } });
    showBanner(tipo === 'duplicar' ? 'Modelo duplicado.' : 'Modelo arquivado.', 'ok');
    carregarEscalas();
  } catch (err) { showBanner(err.message, 'error'); }
}

export function initEscalas() {
  if (!sessionPode('escala:ver')) return;
  document.addEventListener('escala:mudou', () => { if (dados) carregarEscalas(); });
  // Ao abrir a aba, sempre a escala atual (o aceite precisa ser da última versão).
  el('subtabBtnEscalas')?.addEventListener('click', () => { if (dados) carregarEscalas(); });
  el('subtabBtnEscalas')?.classList.remove('hidden');
  el('escConteudo')?.addEventListener('click', ev => {
    if (ev.target.closest('#btnEscRecarregarModelos')) return carregarEscalas();
    const s = ev.target.closest('[data-esc-semanal]');
    if (s) return abrirSemanal(s.dataset.escSemanal || null);
    const r = ev.target.closest('[data-esc-remover]');
    if (r) return removerExcecao(r.dataset.escRemover);
    const rg = ev.target.closest('[data-esc-remover-grupo]');
    if (rg) return removerGrupo(rg.dataset.escRemoverGrupo.split(','));
    if (ev.target.closest('#btnEscHistorico')) return verHistorico();
    const enc = ev.target.closest('[data-esc-encurtar]');
    if (enc) { const x = dados.excecoes.find(e => e.id === enc.dataset.escEncurtar); if (x) encurtarExcecao(x); return; }
    const ac = ev.target.closest('[data-esc-aceitar]');
    if (ac) return aceitarEscala(ac.dataset.escAceitar, ac);
    if (ev.target.closest('#btnEscHistBaixar')) return baixarHistorico();
    if (ev.target.closest('#btnEscLote')) return abrirLote();
    const alt = ev.target.closest('[data-esc-dia-alterar]');
    if (alt) return abrirFolhaDia([alt.dataset.escDiaAlterar]);
    const modo = ev.target.closest('[data-esc-modo]');
    if (modo) return trocarModoEsc(modo.dataset.escModo);
    if (ev.target.closest('[data-esc-configurar-datas]')) {
      if (calEscDatas.length) return abrirFolhaDia([...calEscDatas]);
      return;
    }
    if (ev.target.closest('#btnEscNovoModelo')) return abrirModelo(null);
    const me = ev.target.closest('[data-esc-modelo-editar]');
    if (me) return abrirModelo(me.dataset.escModeloEditar);
    const md = ev.target.closest('[data-esc-modelo-duplicar]');
    if (md) return acaoModelo('duplicar', md.dataset.escModeloDuplicar);
    const ma = ev.target.closest('[data-esc-modelo-arquivar]');
    if (ma) return acaoModelo('arquivar', ma.dataset.escModeloArquivar);
  });
  // Períodos: + e − dentro dos dois modais.
  for (const box of ['escSemana', 'escExcPeriodos', 'escLoteSemana', 'escLotePeriodos']) {
    el(box).addEventListener('click', ev => {
      const tirar = ev.target.closest('[data-esc-tirar]');
      if (tirar) tirar.closest('.esc-periodo').remove();
      const mais = ev.target.closest('[data-esc-mais]');
      if (mais) mais.previousElementSibling.insertAdjacentHTML('beforeend', linhaPeriodo(Number(mais.dataset.escMais)));
    });
  }
  el('btnEscExcMais').addEventListener('click', () => el('escExcPeriodos').insertAdjacentHTML('beforeend', linhaPeriodo(0)));
  el('btnEscLoteMais').addEventListener('click', () => el('escLotePeriodos').insertAdjacentHTML('beforeend', linhaPeriodo(0)));
  el('escLoteAcao').addEventListener('change', atualizarLote);
  el('escLoteAlvos').addEventListener('change', ev => {
    if (ev.target.matches('[data-lote-todos]')) el('escLoteAlvos').querySelectorAll('input[data-lote-alvo]:not([data-lote-alvo=""])').forEach(i => { i.checked = ev.target.checked; });
    loteOk = null; el('btnEscLoteAplicar').disabled = true;
  });
  // Mudou qualquer campo depois da prévia: precisa ver a prévia de novo antes de aplicar.
  for (const ev of ['input', 'change']) el('escLoteCampos').addEventListener(ev, () => { loteOk = null; el('btnEscLoteAplicar').disabled = true; });
  el('btnEscLotePrevia').addEventListener('click', previaLote);
  el('btnEscLoteAplicar').addEventListener('click', aplicarLote);
  el('btnEscLoteCancelar').addEventListener('click', () => closeModal('modalEscLote'));
  el('btnEscUsarUnidade').addEventListener('click', () => preencherSemana(dados.unidade.semanal));
  el('btnEscSemanalSalvar').addEventListener('click', salvarSemanal);
  el('btnEscSemanalCancelar').addEventListener('click', () => closeModal('modalEscSemanal'));
  // Data especial (Onda 1): intenção → campos; prévia ao vivo no dia especial.
  el('escExcIntencoes').addEventListener('click', ev => {
    const b = ev.target.closest('[data-esc-intencao]');
    if (b) escolherIntencao(b.dataset.escIntencao);
  });
  el('btnEscExcVoltar').addEventListener('click', voltarIntencoes);
  el('escExcFeriados').addEventListener('click', ev => {
    const b = ev.target.closest('[data-feriado-data]');
    if (b) escolherFeriado(b);
  });
  // D-127: virar o interruptor troca entre abrir e fechar sem perder o dia escolhido. Nada é gravado sem Salvar.
  el('escExcAbre').addEventListener('change', () => {
    const dia = intencao === 'abrir' ? el('escExcDia').value : el('escExcDe').value;
    if (dia && dia >= todayStr()) dataInicialExc = dia;
    escolherIntencao(el('escExcAbre').checked ? 'abrir' : 'fechar');
  });
  el('escExcDiaInteiro').addEventListener('change', () => {
    const inteiro = el('escExcDiaInteiro').checked;
    marcarInterruptor('escExcDiaInteiro', inteiro, 'Dia inteiro', 'Só um trecho');
    el('escExcPeriodosBox').classList.toggle('hidden', inteiro);
    el('escExcPeriodos').innerHTML = inteiro ? '' : linhaPeriodo(0);
  });
  el('escExcPeriodos').addEventListener('input', () => { if (intencao === 'abrir') { lerEquipeDaTela(); agendarPrevia(); } });
  el('escExcPeriodos').addEventListener('click', ev => { if (intencao === 'abrir' && ev.target.closest('[data-esc-tirar]')) agendarPrevia(); });
  el('btnEscExcMais').addEventListener('click', () => { if (intencao === 'abrir') agendarPrevia(); });
  el('escExcEquipe').addEventListener('change', ev => { const c = ev.target.closest('[data-equipe-marcar]'); if (c) marcarNaEquipe(c); });
  el('escExcEquipe').addEventListener('input', ev => {
    if (!ev.target.matches('.esc-ini, .esc-fim')) return;
    ev.target.closest('[data-equipe-prof]').dataset.equipeAlterada = 'true';
    lerEquipeDaTela();
  });
  el('escExcEquipe').addEventListener('click', ev => {
    const botao = ev.target.closest('[data-equipe-mais], [data-equipe-tirar]');
    if (!botao || botao.disabled) return;
    const linha = botao.closest('[data-equipe-prof]');
    const pessoa = previaDia?.profissionais.find(p => p.profissionalId === linha.dataset.equipeProf);
    if (!pessoa || pessoa.marcadoPeloProfissional) return;
    linha.dataset.equipeAlterada = 'true';
    lerEquipeDaTela();
    const periodos = equipeSel.get(pessoa.profissionalId);
    if (botao.hasAttribute('data-equipe-mais')) periodos.push({ inicio: '', fim: '' });
    else if (periodos.length > 1) periodos.splice([...linha.querySelectorAll('.esc-periodo')].indexOf(botao.closest('.esc-periodo')), 1);
    renderPrevia();
  });
  el('btnEscCopiarSabado').addEventListener('click', copiarSabado);
  el('btnEscExcSalvar').addEventListener('click', salvarExcecao);
  el('btnEscExcCancelar').addEventListener('click', () => closeModal('modalEscExcecao'));
  // "Manter e salvar" (conflitos), nos dois modais.
  for (const erroId of ['escSemanalErro', 'escExcErro']) {
    el(erroId).addEventListener('click', async ev => {
      if (!ev.target.closest('#btnEscManter') || !pendente) return;
      const { enviar, decisoes } = pendente;
      const modal = erroId === 'escSemanalErro' ? 'modalEscSemanal' : 'modalEscExcecao';
      const ok = await enviarComConflitos(erroId, enviar, decisoes);
      if (ok) { closeModal(modal); showBanner('Salvo. Os agendamentos afetados foram mantidos e isso ficou registrado.', 'ok'); carregarEscalas(); }
    });
  }
  initFolha();
  carregarEscalas();
}
