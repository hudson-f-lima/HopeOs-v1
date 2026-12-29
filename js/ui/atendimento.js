// Atendimento com vários serviços (D-040). No novo agendamento: "+ Adicionar serviço" monta a
// lista; o servidor devolve as combinações possíveis (um profissional, sequência com outros
// profissionais, fracionado com espera) e quem agenda escolhe uma. A gravação é tudo ou nada.
// No card de uma etapa: ver todas as etapas e cancelar só esta ou todas, com o impacto mostrado
// antes. Preço, duração e disponibilidade são sempre do servidor.
import { api } from '../api.js';
import { state, sessionPode, loadWeekAgenda, lerEmpresa, salvarEmpresa } from '../state.js';
import { escapeHtml, showBanner, centsToBRL, formatDDMM } from '../utils.js';

const el = id => document.getElementById(id);
const TIPO = { mesmo_profissional: 'Mesmo profissional', sequencia: 'Em sequência', fracionado: 'Com espera' };
const STATUS = { agendado: 'Agendado', confirmado: 'Confirmado', cancelado: 'Cancelado', reagendado: 'Remarcado', concluido: 'Concluído', fechado: 'Concluído', no_show: 'Faltou', aguardando: 'Chegou', em_atendimento: 'Em atendimento' };
let extras = [];   // [{ servicoId, profissionalId }]
let pedido = null; // { data, itens }
let opcoes = [];
let onEscolhida = null;
let consulta = null; // a busca que vale: fechar, reabrir ou reordenar troca, e a resposta antiga não entra


export function extrasEscolhidos() { return extras.filter(e => e.servicoId); }
export function resetExtras() { extras = []; }
export function adicionarExtra(servicoId, profissionalId = null) { extras.push({ servicoId, profissionalId }); }
export function mudarExtra(i, profissionalId) { extras[i].profissionalId = profissionalId; }
export function tirarExtra(i) { extras.splice(i, 1); }
// O primeiro serviço saiu: o seguinte ocupa o lugar dele.
export function promoverExtra() { return extras.shift() || null; }

const etapaLinha = e => `<li>${escapeHtml(e.inicio)}–${escapeHtml(e.fim)} · ${escapeHtml(e.servicoNome)} com ${escapeHtml(e.profissionalNome)} · ${escapeHtml(centsToBRL(e.precoCentavos))}${e.esperaAntesMin ? ` <span class="at-espera">(espera de ${e.esperaAntesMin} min antes)</span>` : ''}</li>`;

const ordemEscolhida = () => (el('atendimentoOrdem') && el('atendimentoOrdem').value) || 'padrao';
export const consultarCombinacoes = body => api('/agenda/combinacoes', { method: 'POST', body });
const consultar = body => api('/agenda/combinacoes', { method: 'POST', body: { ...body, ordem: ordemEscolhida() } });

function renderOpcoes(r) {
  opcoes = r.opcoes;
  // D-055: alternativas quando o escolhido não cabe, e o motivo quando nada cabe.
  const aviso = el('atendimentoAviso');
  if (aviso) {
    const busca = r.busca && r.busca.truncada ? ` A busca parou em ${r.busca.limite} tentativas; pode haver outras opções.` : '';
    aviso.textContent = (r.semOpcaoComEscolhido && r.opcoes.length ? r.motivo : '') + busca;
    aviso.classList.toggle('hidden', !aviso.textContent);
  }
  el('atendimentoResumo').textContent = `${formatDDMM(pedido.data)} · ${pedido.itens.length} serviços · espera máxima entre etapas: ${r.esperaMaxMin} min`;
  el('atendimentoOpcoes').innerHTML = opcoes.length
    ? opcoes.map((o, i) => `
      <button type="button" class="at-opcao" data-opcao="${i}">
        <span class="at-topo"><b>${escapeHtml(o.inicio)}–${escapeHtml(o.fim)}</b><span class="at-tipo" data-tipo="${escapeHtml(o.tipo)}">${escapeHtml(TIPO[o.tipo] || o.tipo)}</span></span>
        <ul class="at-etapas">${o.etapas.map(etapaLinha).join('')}</ul>
        <span class="at-total">Total ${escapeHtml(centsToBRL(o.precoCentavos))} · ${o.duracaoMin} min de serviço${o.esperaMin ? ` · ${o.esperaMin} min de espera` : ' · sem espera'} · ${o.tempoTotalMin} min no salão${o.sobraMin ? ` · deixa ${o.sobraMin} min sem uso` : ''}${o.mantemPreferencia !== null && o.mantemPreferencia !== undefined ? ` · ${o.mantemPreferencia} de ${o.etapas.length} com quem foi escolhido` : ''}</span>
      </button>`).join('')
    : `<p class="body-sm text-tertiary">${escapeHtml(r.motivo || 'Nenhuma combinação nesse dia.')} Tente outra data ou mude os profissionais.</p>`;
}

// Resposta ou erro de uma busca que já não é a da tela é descartada.
async function buscarOpcoes(espera) {
  const esta = consulta = {};
  opcoes = [];
  el('atendimentoMsg').textContent = '';
  el('atendimentoResumo').textContent = '';
  el('atendimentoAviso')?.classList.add('hidden');
  el('atendimentoOpcoes').innerHTML = `<p class="body-sm text-tertiary">${espera}</p>`;
  try {
    const r = await consultar({ data: pedido.data, itens: pedido.itens });
    if (consulta === esta) renderOpcoes(r);
  } catch (err) {
    if (consulta !== esta) return;
    el('atendimentoOpcoes').innerHTML = '';
    el('atendimentoMsg').textContent = err.message;
  }
}
function esquecerOpcoes() { consulta = null; pedido = null; opcoes = []; onEscolhida = null; }

// "Ver outras combinações": quem escolhe volta para o formulário, e só o Agendar grava.
export async function abrirOpcoes({ data, itens }, aoEscolher) {
  pedido = { data, itens };
  onEscolhida = aoEscolher;
  el('atendimentoDialog').showModal();
  await buscarOpcoes('Buscando combinações…');
}

function escolher(i) {
  const o = opcoes[i];
  const avisar = onEscolhida;
  if (!o) return;
  esquecerOpcoes();
  el('atendimentoDialog').close();
  if (avisar) avisar(o);
}

// Tudo ou nada: se uma etapa não couber mais, o servidor recusa e nada fica reservado (o erro sobe para a tela).
export async function gravarCombinacao({ data, clienteId }, o) {
  const r = await api('/agenda/atendimentos', {
    method: 'POST',
    body: { data, clienteId: clienteId || null, etapas: o.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.inicio })) }
  });
  showBanner(`Atendimento agendado: ${r.etapas.length} etapas, ${r.inicio}–${r.fim}.`, 'ok');
  await loadWeekAgenda();
}

// --- Card de uma etapa --------------------------------------------------------
export function acoesDoAtendimento(item) {
  if (!item || !item.grupo_id) return '';
  return `<p class="agc-grupo">Etapa ${escapeHtml(String(item.grupo_seq || ''))} de um atendimento com vários serviços</p>
    <button class="btn" data-sheet-action="atendimento-etapas">Ver etapas do atendimento…</button>`;
}

let etapasAtual = null; // { grupoId, agendamentoId }
export async function abrirEtapas(item) {
  etapasAtual = { grupoId: item.grupo_id, agendamentoId: item.id };
  el('etapasMsg').textContent = '';
  el('etapasConteudo').innerHTML = '<p class="body-sm text-tertiary">Carregando…</p>';
  el('etapasDialog').showModal();
  await carregarEtapas();
}
async function carregarEtapas() {
  try {
    const r = await api(`/agenda/atendimentos/${etapasAtual.grupoId}`);
    el('etapasConteudo').innerHTML = `
      <ul class="at-etapas">${r.etapas.map(e => `<li${e.agendamentoId === etapasAtual.agendamentoId ? ' class="at-atual"' : ''}>${escapeHtml(e.horario)} · ${escapeHtml(e.servicoNome || 'Serviço')} com ${escapeHtml(e.profissionalNome || '—')} · ${escapeHtml(centsToBRL(e.precoCentavos))} · ${escapeHtml(STATUS[e.status] || e.status)}</li>`).join('')}</ul>
      <p class="body-sm">Total das etapas ativas: <b>${escapeHtml(centsToBRL(r.precoCentavos))}</b></p>`;
    const podeCancelar = sessionPode('agenda:cancelar') && r.etapas.some(e => ['agendado', 'confirmado'].includes(e.status));
    el('btnEtapaCancelarEsta').classList.toggle('hidden', !podeCancelar || !r.etapas.some(e => e.agendamentoId === etapasAtual.agendamentoId && ['agendado', 'confirmado'].includes(e.status)));
    el('btnEtapaCancelarTodas').classList.toggle('hidden', !podeCancelar);
  } catch (err) { el('etapasConteudo').innerHTML = ''; el('etapasMsg').textContent = err.message; }
}
async function cancelar(escopo) {
  const body = { escopo, ...(escopo === 'etapa' ? { agendamentoId: etapasAtual.agendamentoId } : {}) };
  try {
    // Primeiro o impacto (sem gravar), depois a confirmação.
    const sim = await api(`/agenda/atendimentos/${etapasAtual.grupoId}/cancelar`, { method: 'POST', body: { ...body, simular: true } });
    const linha = e => [e.horario, e.servicoNome, 'com', e.profissionalNome].join(' '); // texto de confirmação, não HTML
    const texto = `Serão canceladas:\n${sim.afetadas.map(linha).join('\n') || '(nenhuma)'}` +
      (sim.mantidas.length ? `\n\nContinuam marcadas:\n${sim.mantidas.map(linha).join('\n')}` : '\n\nNenhuma etapa continua marcada.') + '\n\nConfirmar?';
    if (!sim.afetadas.length || !window.confirm(texto)) return;
    const r = await api(`/agenda/atendimentos/${etapasAtual.grupoId}/cancelar`, { method: 'POST', body });
    showBanner(`${r.afetadas.length} etapa(s) cancelada(s).${r.mantidas.length ? ` ${r.mantidas.length} continuam marcadas.` : ''}`, 'ok');
    await carregarEtapas();
    await loadWeekAgenda();
  } catch (err) { el('etapasMsg').textContent = err.message; }
}

// --- Limite de espera da unidade (Conta → Escalas) ---------------------------
async function initEspera() {
  if (!sessionPode('empresa:configurar') || !el('esperaBox')) return;
  try {
    const emp = await lerEmpresa();
    el('esperaMax').value = String(emp.atendimento_espera_max_min ?? 30);
    el('esperaBox').classList.remove('hidden');
    el('esperaMax').addEventListener('change', async ev => {
      try {
        await salvarEmpresa({ atendimentoEsperaMaxMin: Number(ev.target.value) });
        showBanner('Espera máxima entre etapas salva.', 'ok');
      } catch (err) { showBanner(err.message, 'error'); }
    });
  } catch { /* sem a 019 ou sem permissão: o campo não aparece */ }
}

export function initAtendimento() {
  el('atendimentoOrdem')?.addEventListener('change', () => { if (pedido) buscarOpcoes('Reordenando…'); });
  // Fechar pelo ✕ ou pelo botão voltar. O aviso chega depois: se a janela já reabriu, a busca nova continua valendo.
  el('atendimentoDialog')?.addEventListener('close', () => { if (!el('atendimentoDialog').open) esquecerOpcoes(); });
  el('atendimentoOpcoes')?.addEventListener('click', ev => { const b = ev.target.closest('[data-opcao]'); if (b) escolher(Number(b.dataset.opcao)); });
  el('btnAtendimentoFechar')?.addEventListener('click', () => el('atendimentoDialog').close());
  el('btnEtapasFechar')?.addEventListener('click', () => el('etapasDialog').close());
  el('btnEtapaCancelarEsta')?.addEventListener('click', () => cancelar('etapa'));
  el('btnEtapaCancelarTodas')?.addEventListener('click', () => cancelar('todas'));
  initEspera();
}
