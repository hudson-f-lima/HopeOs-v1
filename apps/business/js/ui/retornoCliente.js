// Retorno do cliente depois de fechar a comanda: a pessoa escolhe um intervalo (15, 21 ou 30 dias) e a
// tela mostra até três horários livres, em dias abertos, de quem atendeu. Quem calcula o que está livre é
// o servidor (POST /agenda/combinacoes, que soma a duração de todos os serviços); aqui só se escolhe o
// mais perto da data e da hora de costume. Nada é reservado antes do toque, e o servidor confere de novo.
import { api, getSession, onAuthContextChanged, StaleContextError } from '../api.js';
import { sessionIdentity } from '../auth-storage.js';
import { state, stateBus, sessionPode } from '../state.js';
import { showToast } from './toast.js';
import { addDays, confirmAction, escapeHtml, formatDDMM, nowHHMM, showBanner, todayStr, WEEKDAY_LABELS } from '../utils.js';

const INTERVALOS = [15, 21, 30];
const MAX_HORARIOS = 3;
const ALCANCE_DIAS = 5;  // procura até 5 dias antes ou depois da data pedida
const DIAS_POR_VEZ = 3;  // consultas ao mesmo tempo; para assim que acha o bastante
const MAX_SERVICOS = 6;  // limite do servidor por atendimento

const minutos = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };

// Dias em volta do alvo, do mais perto para o mais longe: 0, +1, -1, +2, -2…
export function diasEmVolta(alvo, alcance = ALCANCE_DIAS) {
  const dias = [alvo];
  for (let n = 1; n <= alcance; n++) dias.push(addDays(alvo, n), addDays(alvo, -n));
  return dias;
}

// Uma opção por dia, a de início mais perto da hora de costume. `certos`: com quem atendeu.
// `outros`: dias em que só outra pessoa pode; a tela só os mostra se quem atendeu não tiver nenhum.
export async function acharHorarios({ alvo, hora, itens, consultar }) {
  const certos = [];
  const outros = [];
  const dias = diasEmVolta(alvo);
  for (let i = 0; i < dias.length && certos.length < MAX_HORARIOS; i += DIAS_POR_VEZ) {
    const lote = dias.slice(i, i + DIAS_POR_VEZ);
    const respostas = await Promise.all(lote.map(data => consultar({ data, itens })));
    respostas.forEach((r, n) => {
      const opcao = (r?.opcoes || []).reduce((melhor, o) =>
        (!melhor || Math.abs(minutos(o.inicio) - minutos(hora)) < Math.abs(minutos(melhor.inicio) - minutos(hora)) ? o : melhor), null);
      if (opcao) (r.semOpcaoComEscolhido || r.alternativas ? outros : certos).push({ data: lote[n], ...opcao });
    });
  }
  const ordenar = lista => lista.slice(0, MAX_HORARIOS).sort((a, b) => (a.data < b.data ? -1 : 1));
  return { certos: ordenar(certos), outros: ordenar(outros) };
}

// Este cliente já tem na agenda do dia as mesmas etapas: serviço, pessoa e hora. Não diz quem reservou.
export function estaNaAgenda(agenda, clienteId, etapas) {
  return etapas.every(e => (agenda || []).some(x => x.cliente_id === clienteId && ['agendado', 'confirmado'].includes(x.status) &&
    x.servico_id === e.servicoId && x.profissional_id === e.profissionalId && String(x.horario).slice(0, 5) === e.inicio));
}

// Reconciliação do novo agendamento: só horários novos, com duração e grupo compatíveis.
// A presença não identifica quem enviou: ela apenas indica que um horário compatível apareceu.
export function lerNovosAgendamentos(agenda, clienteId, etapas, idsAntes) {
  if (!Array.isArray(idsAntes) || !etapas.length) return false;
  const conhecidos = new Set(idsAntes);
  const novos = (agenda || []).filter(x => x.id && !conhecidos.has(x.id) && x.cliente_id === clienteId &&
    ['agendado', 'confirmado', 'aguardando', 'em_atendimento', 'concluido', 'fechado'].includes(x.status));
  const parecido = (x, e) => x.servico_id === e.servicoId && x.profissional_id === e.profissionalId &&
    String(x.horario).slice(0, 5) === e.inicio;
  const igual = (x, e) => parecido(x, e) && Number(x.duracao_min) === Number(e.duracaoMin);
  const grupos = new Set(novos.filter(x => x.grupo_id).map(x => x.grupo_id));
  const completo = etapas.length === 1 ? novos.some(x => igual(x, etapas[0])) :
    [...grupos].some(g => etapas.every(e => novos.some(x => x.grupo_id === g && igual(x, e))));
  // Se há candidato divergente, não afirmar nem ausência nem autoria; inconclusivo impede novo envio.
  return completo || (novos.some(x => etapas.some(e => parecido(x, e))) ? null : false);
}

export async function idsAntesDoAgendamento(data) {
  const agenda = await api('/agenda?data=' + encodeURIComponent(data));
  if (!Array.isArray(agenda) || agenda.some(x => !x.id)) throw new Error('Não consegui conferir os horários já registrados. Tente novamente.');
  return agenda.map(x => x.id);
}

// Serviços da comanda que a pessoa logada pode agendar. Sem cliente, sem serviço ou sem permissão, não há retorno.
function itensDoRetorno(itens) {
  if (!sessionPode('agenda:ver') || !sessionPode('agenda:criar')) return [];
  const soMeus = !sessionPode('agenda:criar', true);
  const vistos = new Set();
  return (itens || []).filter(i => i.tipo === 'servico' && i.servicoId && i.profissionalId &&
    (!soMeus || i.profissionalId === state.session?.profissional_id) &&
    !vistos.has(i.servicoId) && vistos.add(i.servicoId))
    .map(({ servicoId, profissionalId }) => ({ servicoId, profissionalId }));
}

const caixa = () => document.getElementById('coRetorno');
let atual = null; // { mesmoAcesso, clienteId, clienteNome, hora, itens, dias, fase, certos, outros, verOutros, marcado, incertos, ocupado, msg }
// marcado.id (ou grupoId) só existe quando o servidor respondeu a esta tela; sem ele, a reserva pode ser de outra pessoa e não há Desfazer.
// incertos: pedidos enviados sem resposta. Não aparecer na agenda agora não prova que não foram gravados.
let pedido = 0;

// Quem estava no app quando a comanda fechou, ou quando o novo agendamento abriu. Lê o acesso guardado no navegador, que pode ter mudado
// em outra aba antes de esta tela receber o aviso.
export function guardarAcesso() {
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  return () => {
    const agora = getSession();
    return Boolean(identidade && sessao && state.session === sessao &&
      agora?.empresa_id === sessao.empresa_id && sessionIdentity(agora) === identidade);
  };
}

const dia = data => WEEKDAY_LABELS[new Date(data + 'T12:00:00').getDay()] + ', ' + formatDDMM(data);
const juntar = nomes => [...new Set(nomes)].join(', ').replace(/, ([^,]*)$/, ' e $1');
const quando = lista => juntar(lista.map(o => o.inicio + ' de ' + formatDDMM(o.data)));
const comQuem = o => juntar(o.etapas.map(e => e.profissionalNome));

// O botão de sair diz o que acontece: sem retorno a oferecer, é só "Fechar".
function desenharSaida() {
  const b = document.getElementById('btnSairDaComanda');
  if (!b) return;
  const oferece = Boolean(atual && !atual.marcado);
  b.textContent = !oferece ? 'Fechar' : atual.fase === 'incerto' ? 'Fechar sem conferir' : 'Fechar sem reagendar';
  b.classList.toggle('btn-primary', !oferece);
  b.classList.toggle('btn-secondary', oferece);
  b.disabled = Boolean(atual?.ocupado);
  b.dataset.duvida = atual?.incertos.length ? quando(atual.incertos) : '';
}

function desenhar() {
  desenharSaida();
  const box = caixa();
  if (!box) return;
  box.classList.toggle('hidden', !atual);
  if (!atual) { box.innerHTML = ''; return; }
  const a = atual;
  const duvida = a.incertos.length && a.fase !== 'incerto'
    ? `<p class="body-sm" role="status">O pedido das ${escapeHtml(quando(a.incertos))} ficou sem resposta e ainda pode entrar na agenda. Confira a Agenda depois.</p>` : '';
  if (a.marcado) {
    box.innerHTML = `
      <h3 id="coRetornoTitulo" tabindex="-1">Retorno marcado</h3>
      <p class="co-retorno-feito">${escapeHtml(dia(a.marcado.data))} às ${escapeHtml(a.marcado.inicio)}, com ${escapeHtml(comQuem(a.marcado))}</p>
      ${!a.marcado.id && !a.marcado.grupoId ? '<p class="body-sm">Já está na agenda. Para desfazer, cancele pela Agenda.</p>' : sessionPode('agenda:cancelar') ? `<button type="button" class="btn-link" data-retorno="desfazer"${a.ocupado ? ' disabled' : ''}>Desfazer</button>` : ''}
      <p class="body-sm" role="status">${escapeHtml(a.msg)}</p>${duvida}`;
    return;
  }
  const lista = a.verOutros ? a.outros : a.certos;
  const quem = juntar(a.itens.map(i => (state.catalog.profissionais || []).find(p => p.id === i.profissionalId)?.nome || 'Quem atendeu'));
  const vazio = quem + ' sem horário livre perto de ' + formatDDMM(a.alvo) + '.'; // texto puro: escapado ao entrar no HTML
  const aviso = a.msg || (a.fase === 'buscando' ? 'Procurando horários livres…' : a.fase === 'falhou' ? 'Não consegui consultar a agenda.' : lista.length ? '' : vazio);
  box.innerHTML = `
    <h3 id="coRetornoTitulo" tabindex="-1">Marcar o retorno de ${escapeHtml(a.clienteNome)}</h3>
    <div class="co-retorno-dias" role="group" aria-label="Voltar em">
      ${INTERVALOS.map(n => `<button type="button" class="btn btn-secondary" data-retorno="dias" data-valor="${n}" aria-pressed="${a.dias === n}"${a.ocupado || a.fase === 'incerto' ? ' disabled' : ''}>${n} dias</button>`).join('')}
    </div>
    <p class="body-sm" id="coRetornoMsg" role="status">${escapeHtml(aviso)}</p>${duvida}
    ${a.fase === 'pronto' ? lista.map((o, i) => `
      <button type="button" class="co-retorno-vaga" data-retorno="marcar" data-valor="${i}"${a.ocupado ? ' disabled' : ''}>
        <span><strong>${escapeHtml(dia(o.data))}</strong><small>${escapeHtml(comQuem(o))} · ${escapeHtml(juntar(o.etapas.map(e => e.servicoNome)))}</small></span>
        <b>${escapeHtml(o.inicio)}</b>
      </button>`).join('') : ''}
    ${a.fase === 'pronto' && !lista.length && a.outros.length ? '<button type="button" class="btn btn-secondary" data-retorno="outros">Ver com outra pessoa</button>' : ''}
    ${a.fase === 'incerto' ? `<button type="button" class="btn btn-secondary" data-retorno="conferir"${a.ocupado ? ' disabled' : ''}>Conferir agora</button>` : ''}
    ${a.fase === 'falhou' ? '<button type="button" class="btn btn-secondary" data-retorno="dias" data-valor="' + a.dias + '">Tentar de novo</button>' : ''}`;
}

async function procurar(dias) {
  const a = atual;
  const meu = ++pedido;
  Object.assign(a, { dias, alvo: addDays(todayStr(), dias), fase: 'buscando', certos: [], outros: [], verOutros: false, ocupado: false, msg: '' });
  desenhar();
  let achados = null;
  try {
    achados = await acharHorarios({ alvo: a.alvo, hora: a.hora, itens: a.itens, consultar: body => api('/agenda/combinacoes', { method: 'POST', body }) });
  } catch (_) { /* a comanda já fechou: a falha fica só neste bloco */ }
  if (meu !== pedido || a !== atual) return;
  Object.assign(a, achados ? { ...achados, fase: 'pronto' } : { fase: 'falhou', msg: '' });
  desenhar();
}

function gravar(a, o, aceitarAvisos = false) {
  if (o.etapas.length > 1) {
    return api('/agenda/atendimentos', { method: 'POST', body: { data: o.data, clienteId: a.clienteId,
      etapas: o.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.inicio })) } });
  }
  const [e] = o.etapas;
  return api('/agenda', { method: 'POST', body: { clienteId: a.clienteId, servicoId: e.servicoId, profissionalId: e.profissionalId,
    data: o.data, horario: e.inicio, permitirConflito: false, aceitarAvisos } });
}

const mesmoHorario = (x, o) => x.data === o.data && x.inicio === o.inicio;
const guardarIncerto = (a, o) => { if (!a.incertos.some(x => mesmoHorario(x, o))) a.incertos.push(o); };

function mostrarMarcado(a, o, { id, grupoId } = {}) {
  Object.assign(a, { ocupado: false, fase: 'pronto', msg: '', incertos: a.incertos.filter(x => !mesmoHorario(x, o)), marcado: { ...o, id, grupoId, mesmoAcesso: a.mesmoAcesso } });
  desenhar();
  document.getElementById('coRetornoTitulo')?.focus?.({ preventScroll: true });
  if (a.incertos.length) return; // outro pedido ainda em dúvida: a pessoa lê antes de sair
  const { marcado } = a;
  stateBus.dispatchEvent(new CustomEvent('retorno:marcado', { detail: {
    tipo: 'success', titulo: 'Retorno marcado', mensagem: `${dia(o.data)} às ${o.inicio}, com ${comQuem(o)}${id || grupoId ? '' : '. Já está na agenda.'}`,
    desfazer: (id || grupoId) && sessionPode('agenda:cancelar') ? () => desfazerNaChegada(marcado) : null
  } }));
}

// Lê a agenda antes de oferecer ou enviar outro horário. Devolve true quando nenhum dos pedidos aparece nela.
// Achou um: mostra. Não conseguiu ler: a tela só oferece conferir de novo.
async function nenhumNaAgenda(a, pedidos) {
  for (const o of pedidos) {
    let agenda;
    try { agenda = await api('/agenda?data=' + encodeURIComponent(o.data)); } catch (_) {
      if (a !== atual) return false;
      guardarIncerto(a, o);
      Object.assign(a, { ocupado: false, fase: 'incerto', msg: 'Não sei se o retorno das ' + quando(a.incertos) + ' foi marcado. Confira antes de escolher outro horário.' });
      desenhar();
      return false;
    }
    if (a !== atual) return false;
    if (estaNaAgenda(agenda, a.clienteId, o.etapas)) {
      stateBus.dispatchEvent(new Event('agenda:recarregar'));
      mostrarMarcado(a, o);
      return false;
    }
  }
  return true;
}

async function conferir() {
  const a = atual;
  if (!a.incertos.length || a.ocupado) return;
  Object.assign(a, { ocupado: true, msg: 'Conferindo na agenda…' });
  desenhar();
  if (await nenhumNaAgenda(a, [...a.incertos])) procurar(a.dias);
}

async function marcar(o) {
  const a = atual;
  if (!o || a.ocupado) return;
  Object.assign(a, { ocupado: true, msg: 'Marcando…' });
  desenhar();
  // Um envio anterior sem resposta pode ter chegado ao servidor só agora.
  if (!await nenhumNaAgenda(a, [...a.incertos])) return;
  try {
    let r;
    try { r = await gravar(a, o); } catch (err) {
      // Regra da agenda (ex.: retorno cedo demais): a mesma confirmação da tela de Agenda.
      if (err.code !== 'REGRAS_DA_AGENDA') throw err;
      if (!await confirmAction({ title: 'Marcar mesmo assim?', message: err.message, confirmLabel: 'Marcar' })) {
        if (a === atual) { Object.assign(a, { ocupado: false, msg: '' }); desenhar(); }
        return;
      }
      r = await gravar(a, o, true);
    }
    stateBus.dispatchEvent(new Event('agenda:recarregar'));
    if (a !== atual) return;
    mostrarMarcado(a, o, r);
  } catch (err) {
    if (a !== atual) return;
    const semResposta = !(err.status < 500);
    if (semResposta) guardarIncerto(a, o);
    if (semResposta || err.status === 409) {
      if (!await nenhumNaAgenda(a, [o])) return;
      // O horário foi ocupado por outro cliente: mostra o motivo e procura de novo.
      if (!semResposta) showBanner(err.message, 'error');
      return procurar(a.dias);
    }
    Object.assign(a, { ocupado: false, msg: err.message || 'Não consegui marcar o retorno.' });
    desenhar();
  }
}

// Só quem marcou desfaz: com outro acesso neste navegador, nada é enviado.
async function cancelarRetorno({ id, grupoId, mesmoAcesso }) {
  if (!mesmoAcesso()) throw new StaleContextError();
  if (grupoId) await api('/agenda/atendimentos/' + encodeURIComponent(grupoId) + '/cancelar', { method: 'POST', body: { escopo: 'todas' } });
  else await api('/agenda/' + encodeURIComponent(id) + '/status', { method: 'PATCH', body: { novoStatus: 'cancelado' } });
  if (!mesmoAcesso()) throw new StaleContextError();
  stateBus.dispatchEvent(new Event('agenda:recarregar'));
}

// O aviso da chegada já saiu da comanda: desfazer só cancela o horário, a comanda continua fechada.
async function desfazerNaChegada(marcado) {
  if (marcado.desfazendo) return; // o aviso ainda aceita toque enquanto some da tela
  marcado.desfazendo = true;
  try {
    await cancelarRetorno(marcado);
    showToast({ type: 'success', message: 'Retorno desfeito. A comanda continua fechada.' });
  } catch (err) {
    // Sem resposta, o cancelamento pode ter sido gravado: não diz que falhou.
    const semResposta = err.status >= 500;
    showToast({ type: 'error', message: semResposta ? 'Não sei se o retorno foi desfeito. Confira na Agenda.' : err.message || 'Não consegui desfazer. Cancele pela Agenda.' });
  }
}

async function desfazer() {
  const a = atual;
  if (!a.marcado || a.ocupado) return;
  Object.assign(a, { ocupado: true, msg: '' });
  desenhar();
  try {
    await cancelarRetorno(a.marcado);
    if (a !== atual) return;
    a.marcado = null;
    await procurar(a.dias);
  } catch (err) {
    if (a !== atual) return;
    Object.assign(a, { ocupado: false, msg: err.message || 'Não consegui desfazer. Cancele pela Agenda.' });
    desenhar();
  }
}

function abrir(detalhe) {
  pedido++;
  const itens = detalhe?.clienteId ? itensDoRetorno(detalhe.itens) : [];
  atual = itens.length && itens.length <= MAX_SERVICOS
    ? { mesmoAcesso: guardarAcesso(), clienteId: detalhe.clienteId, clienteNome: detalhe.clienteNome || 'cliente', hora: String(detalhe.horario || nowHHMM()).slice(0, 5), itens, incertos: [] }
    : null;
  if (!atual) return desenhar();
  return procurar(INTERVALOS[0]);
}

export function initRetornoCliente() {
  if (!caixa()) return;
  // checkout.js avisa ao mostrar (com os dados) e ao tirar (sem dados) o resultado da comanda.
  stateBus.addEventListener('checkout:resultado', ev => { abrir(ev.detail); });
  onAuthContextChanged(() => abrir(null));
  caixa().addEventListener('click', ev => {
    const b = ev.target.closest('[data-retorno]');
    if (!b || !atual) return;
    const acao = b.dataset.retorno;
    if (acao === 'dias') return procurar(Number(b.dataset.valor));
    if (acao === 'outros') { atual.verOutros = true; return desenhar(); }
    if (acao === 'marcar') return marcar((atual.verOutros ? atual.outros : atual.certos)[Number(b.dataset.valor)]);
    if (acao === 'conferir') return conferir();
    if (acao === 'desfazer') return desfazer();
  });
}
