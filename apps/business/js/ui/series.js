// Recorrência pela equipe (C4, D-039; encaixe fora da escala, D-076). "Repetir" no novo agendamento:
// o servidor mostra a prévia (quais datas estão livres e quais serão puladas) e só então grava.
// Datas fora da escala entram só se a pessoa tiver agenda:encaixar e confirmar; conflito com outro
// atendimento nunca é encaixado. No card de um horário da série: cancelar ou alterar "só este",
// "este e os próximos" ou "todos". O que não couber fica de fora e a tela diz qual.
import { api, StaleContextError } from '../api.js';
import { state, sessionPode, loadWeekAgenda } from '../state.js';
import { escapeHtml, showBanner, formatDDMM, confirmAction } from '../utils.js';
import { exigirMesmaAbertura } from './agenda.js';

const el = id => document.getElementById(id);
const ROTULO_DATA = { criada: 'criada', agendada: 'agendada', concluida: 'concluída', cancelada: 'cancelada', faltou: 'faltou', remarcada: 'remarcada', nao_criada: 'não criada', conflito: 'horário ocupado', fora_da_disponibilidade: 'fora da escala', passado: 'já passou' };
const SITUACAO = { conflito: 'horário ocupado', fora_da_disponibilidade: 'fora da escala', passado: 'já passou', mudou: 'mudou no meio', livre: 'livre' };
const FREQ = { semanal: 'toda semana', quinzenal: 'a cada 15 dias', mensal: 'todo mês' };
let alvo = null; // { item, acao: 'cancelar' | 'alterar' }

export function repeticaoEscolhida() {
  const f = el('agRepetir') && el('agRepetir').value;
  if (!f) return null;
  return { frequencia: f, ocorrencias: Number(el('agOcorrencias').value) || 8 };
}

export function resetRepeticao() {
  if (el('agRepetir')) el('agRepetir').value = '';
  if (el('agOcorrencias')) el('agOcorrencias').value = '8';
  el('agOcorrenciasBox')?.classList.add('hidden');
}

const lista = ocorrencias => ocorrencias.map(o => `${formatDDMM(o.data)} (${SITUACAO[o.situacao] || o.situacao})`).join(', ');

// O mesmo resumo da confirmação, ainda sem gravar: aparece na janela "Repetir".
export async function previaDaSerie({ clienteId, servicoId, profissionalId, data, horario }, repeticao) {
  const p = await api('/agenda/series/previa', { method: 'POST', body: { clienteId, servicoId, profissionalId, dataInicio: data, horario, frequencia: repeticao.frequencia, ocorrencias: repeticao.ocorrencias } });
  const fora = p.ocorrencias.filter(o => o.situacao !== 'livre');
  return `${p.livres} de ${p.total} datas livres às ${horario}.` + (fora.length ? ` Ficam de fora: ${lista(fora)}.` : '');
}

// Prévia → confirmação → gravação. Devolve true quando a série foi criada.
export async function criarSerieComPrevia({ clienteId, servicoId, profissionalId, data, horario }, repeticao, exigirIntencao) {
  if (!clienteId) { showBanner('Série recorrente precisa de um cliente.', 'error'); return false; }
  const corpo = { clienteId, servicoId, profissionalId, dataInicio: data, horario, frequencia: repeticao.frequencia, ocorrencias: repeticao.ocorrencias };
  const abertura = state.agAbertura;
  const conferir = exigirIntencao || (() => exigirMesmaAbertura(abertura));
  let previa;
  try { conferir(); previa = await api('/agenda/series/previa', { method: 'POST', body: corpo }); conferir(); } catch (err) { showBanner(err.message, 'error'); return false; }
  const foraEscala = previa.ocorrencias.filter(o => o.situacao === 'fora_da_disponibilidade');
  const fora = previa.ocorrencias.filter(o => o.situacao !== 'livre');
  if (!previa.livres && !foraEscala.length) { showBanner(`Nenhuma data livre nesse horário: ${lista(fora)}.`, 'error'); return false; }
  // Encaixe (D-076): só quem tem agenda:encaixar é perguntado; o servidor confere de novo ao gravar.
  let encaixar = false;
  if (foraEscala.length && sessionPode('agenda:encaixar')) {
    const plural = foraEscala.length === 1;
    encaixar = await confirmAction({
      title: plural ? 'Data fora da escala' : 'Datas fora da escala',
      message: `${plural ? 'Esta data está' : 'Estas datas estão'} fora da escala: ${lista(foraEscala)}. Encaixar ${plural ? 'ela' : 'elas'} na série? Ficam registradas como encaixe. Horários já ocupados continuam de fora.`,
      confirmLabel: plural ? 'Encaixar' : 'Encaixar datas'
    });
  }
  const livres = previa.livres + (encaixar ? foraEscala.length : 0);
  const sobra = fora.filter(o => !(encaixar && o.situacao === 'fora_da_disponibilidade'));
  if (!livres) { showBanner(`Nenhuma data livre nesse horário: ${lista(fora)}.`, 'error'); return false; }
  const texto = `${previa.total} horários ${FREQ[repeticao.frequencia]}, às ${horario}.\n\n${livres} livres.` +
    (encaixar ? `\n${foraEscala.length} encaixada(s) fora da escala.` : '') +
    (sobra.length ? `\n${sobra.length} ficam de fora: ${lista(sobra)}.` : '') + '\n\nCriar a série?';
  try { conferir(); } catch (err) { showBanner(err.message, 'error'); return false; }
  if (!window.confirm(texto)) return false;
  let enviado = false;
  try {
    conferir();
    enviado = true;
    const r = await api('/agenda/series', { method: 'POST', body: { ...corpo, foraDaDisponibilidade: encaixar } });
    const naoCriadas = r.datas.filter(d => d.situacao !== 'criada');
    const encaixadas = r.datas.filter(d => d.encaixe);
    const detalhe = (encaixadas.length ? ' Encaixes fora da escala: ' + encaixadas.map(d => formatDDMM(d.data)).join(', ') + '.' : '')
      + (naoCriadas.length ? ' Ficaram de fora: ' + naoCriadas.map(d => formatDDMM(d.data) + ' (' + (d.motivo || ROTULO_DATA[d.situacao] || d.situacao) + ')').join(', ') + '.' : '');
    showBanner('Série criada: ' + r.resumo.criadas + ' de ' + r.resumo.total + ' horários (' + r.datas.filter(d => d.situacao === 'criada').map(d => formatDDMM(d.data)).join(', ') + ').' + detalhe, naoCriadas.length ? 'warning' : 'ok');
    await loadWeekAgenda();
    return true;
  } catch (err) {
    // Duplicada: a série já existe; falha parcial: o servidor desfez tudo. Em ambos o texto explica.
    const semResposta = enviado && !(err.status < 500) && !(err instanceof StaleContextError);
    showBanner(semResposta ? 'Não sei se a série foi criada. Confira na Agenda antes de repetir.' : err.message, 'error');
    await loadWeekAgenda().catch(() => {}); // a agenda não carregou: o aviso acima continua valendo
    return false;
  }
}

// Aviso no card de qualquer horário que pertence a uma série (ativo ou não) + os botões de
// cancelar/alterar na série (só em horário ainda ativo e conforme a permissão).
export function acoesDaSerie(item) {
  if (!item || !item.serie_id) return '';
  const botoes = ['<button class="btn" data-sheet-action="serie-ver" aria-label="Ver as datas desta série">🔁 Série recorrente (' + escapeHtml(String(item.serie_seq || '')) + 'ª) — ver datas</button>'];
  if (['agendado', 'confirmado'].includes(item.status)) {
    if (sessionPode('agenda:cancelar')) botoes.push('<button class="btn danger" data-sheet-action="serie-cancelar">Cancelar na série…</button>');
    if (sessionPode('agenda:editar')) botoes.push('<button class="btn" data-sheet-action="serie-alterar">Alterar na série…</button>');
  }
  return '<p class="agc-grupo">Este horário faz parte de uma série.</p>' + botoes.join('');
}

// Datas da série (GET /agenda/series/:id): cada data prevista com a situação; as que não viraram
// horário dizem o motivo.
export async function verSerie(item) {
  const corpo = el('serieVerConteudo');
  corpo.textContent = 'Carregando…';
  el('serieVerDialog').showModal();
  try {
    const r = await api('/agenda/series/' + encodeURIComponent(item.serie_id));
    const linhas = r.datas.map(d => '<li' + (d.agendamentoId === item.id ? ' style="font-weight:700"' : '') + '>' + escapeHtml(formatDDMM(d.data)) + ' às ' + escapeHtml(d.horario) + ' — ' +
      escapeHtml(ROTULO_DATA[d.situacao] || d.situacao) + (d.situacao === 'nao_criada' ? ' (' + escapeHtml(d.motivo || '') + ')' : '') + (d.agendamentoId === item.id ? ' ← este' : '') + '</li>').join('');
    const aviso = r.resumo.faltando ? '<p class="body-sm">' + escapeHtml(String(r.resumo.faltando)) + ' de ' + escapeHtml(String(r.resumo.previstas)) + ' datas não viraram horário.</p>' : '';
    corpo.innerHTML = '<p class="body-sm text-tertiary">' + escapeHtml(FREQ[r.serie.frequencia] || r.serie.frequencia) + ' · ' + escapeHtml(r.serie.status) + '</p>' + aviso + '<ol>' + linhas + '</ol>';
  } catch (err) { corpo.textContent = err.message; }
}

export function abrirSerie(item, acao) {
  alvo = { item, acao };
  el('serieTitulo').textContent = acao === 'cancelar' ? 'Cancelar na série' : 'Alterar na série';
  el('serieAlterarCampos').classList.toggle('hidden', acao !== 'alterar');
  el('serieHorario').value = String(item.horario || '').slice(0, 5);
  const sel = el('serieProfissional');
  sel.innerHTML = '<option value="">Mesmo profissional</option>' + (state.catalog.profissionais || [])
    .filter(p => p.ativo !== false && p.id !== item.profissional_id)
    .map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nome)}</option>`).join('');
  el('serieMsg').textContent = '';
  for (const r of document.querySelectorAll('input[name="serieEscopo"]')) r.checked = r.value === 'este';
  el('btnSerieConfirmar').textContent = acao === 'cancelar' ? 'Cancelar horários' : 'Alterar horários';
  el('serieDialog').showModal();
}

async function confirmar() {
  if (!alvo) return;
  const escopo = (document.querySelector('input[name="serieEscopo"]:checked') || {}).value || 'este';
  const body = { escopo, agendamentoId: alvo.item.id };
  if (alvo.acao === 'alterar') {
    const h = el('serieHorario').value;
    const p = el('serieProfissional').value;
    if (h && h !== String(alvo.item.horario || '').slice(0, 5)) body.novoHorario = h;
    if (p) body.novoProfissionalId = p;
    if (!body.novoHorario && !body.novoProfissionalId) { el('serieMsg').textContent = 'Mude o horário ou o profissional.'; return; }
  }
  el('btnSerieConfirmar').disabled = true;
  try {
    const r = await api(`/agenda/series/${alvo.item.serie_id}/${alvo.acao}`, { method: 'POST', body });
    if (alvo.acao === 'cancelar') {
      showBanner(`${r.cancelados.length} horário(s) cancelado(s).${r.serieEncerrada ? ' A série foi encerrada.' : ''}`, 'ok');
    } else {
      const fora = r.mantidos.length ? ` ${r.mantidos.length} ficaram como estavam: ${lista(r.mantidos)}.` : '';
      showBanner(`${r.alterados.length} horário(s) alterado(s).${fora}`, r.mantidos.length ? 'warning' : 'ok');
    }
    el('serieDialog').close();
    await loadWeekAgenda();
  } catch (err) {
    el('serieMsg').textContent = err.message;
  } finally { el('btnSerieConfirmar').disabled = false; }
}

export function initSeries() {
  if (sessionPode('agenda:recorrencia')) el('agRepetirBox')?.classList.remove('hidden');
  el('agRepetir')?.addEventListener('change', ev => el('agOcorrenciasBox').classList.toggle('hidden', !ev.target.value));
  el('btnSerieConfirmar')?.addEventListener('click', confirmar);
  el('btnSerieFechar')?.addEventListener('click', () => el('serieDialog').close());
  el('btnSerieVerFechar')?.addEventListener('click', () => el('serieVerDialog').close());
}
