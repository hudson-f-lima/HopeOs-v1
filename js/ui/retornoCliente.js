// Retorno do cliente depois de fechar a comanda: a pessoa escolhe um intervalo (15, 21 ou 30 dias) e a
// tela mostra até três horários livres, em dias abertos, de quem atendeu. Quem calcula o que está livre é
// o servidor (POST /agenda/combinacoes, que soma a duração de todos os serviços); aqui só se escolhe o
// mais perto da data e da hora de costume. Nada é reservado antes do toque, e o servidor confere de novo.
import { api, onAuthContextChanged } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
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
let atual = null; // { clienteId, clienteNome, hora, itens, dias, fase, certos, outros, verOutros, marcado, ocupado, msg }
let pedido = 0;

const dia = data => WEEKDAY_LABELS[new Date(data + 'T12:00:00').getDay()] + ', ' + formatDDMM(data);
const juntar = nomes => [...new Set(nomes)].join(', ').replace(/, ([^,]*)$/, ' e $1');
const comQuem = o => juntar(o.etapas.map(e => e.profissionalNome));

function desenhar() {
  const box = caixa();
  if (!box) return;
  box.classList.toggle('hidden', !atual);
  if (!atual) { box.innerHTML = ''; return; }
  const a = atual;
  if (a.marcado) {
    box.innerHTML = `
      <h3 id="coRetornoTitulo" tabindex="-1">Retorno marcado</h3>
      <p class="co-retorno-feito">${escapeHtml(dia(a.marcado.data))} às ${escapeHtml(a.marcado.inicio)}, com ${escapeHtml(comQuem(a.marcado))}</p>
      ${sessionPode('agenda:cancelar') ? `<button type="button" class="btn-link" data-retorno="desfazer"${a.ocupado ? ' disabled' : ''}>Desfazer</button>` : ''}
      <p class="body-sm" role="status">${escapeHtml(a.msg)}</p>`;
    return;
  }
  const lista = a.verOutros ? a.outros : a.certos;
  const quem = juntar(a.itens.map(i => (state.catalog.profissionais || []).find(p => p.id === i.profissionalId)?.nome || 'Quem atendeu'));
  const vazio = quem + ' sem horário livre perto de ' + formatDDMM(a.alvo) + '.'; // texto puro: escapado ao entrar no HTML
  const aviso = a.msg || (a.fase === 'buscando' ? 'Procurando horários livres…' : a.fase === 'falhou' ? 'Não consegui consultar a agenda.' : lista.length ? '' : vazio);
  box.innerHTML = `
    <h3 id="coRetornoTitulo" tabindex="-1">Marcar o retorno de ${escapeHtml(a.clienteNome)}</h3>
    <div class="co-retorno-dias" role="group" aria-label="Voltar em">
      ${INTERVALOS.map(n => `<button type="button" class="btn btn-secondary" data-retorno="dias" data-valor="${n}" aria-pressed="${a.dias === n}"${a.ocupado ? ' disabled' : ''}>${n} dias</button>`).join('')}
    </div>
    <p class="body-sm" id="coRetornoMsg" role="status">${escapeHtml(aviso)}</p>
    ${a.fase === 'pronto' ? lista.map((o, i) => `
      <button type="button" class="co-retorno-vaga" data-retorno="marcar" data-valor="${i}"${a.ocupado ? ' disabled' : ''}>
        <span><strong>${escapeHtml(dia(o.data))}</strong><small>${escapeHtml(comQuem(o))} · ${escapeHtml(juntar(o.etapas.map(e => e.servicoNome)))}</small></span>
        <b>${escapeHtml(o.inicio)}</b>
      </button>`).join('') : ''}
    ${a.fase === 'pronto' && !lista.length && a.outros.length ? '<button type="button" class="btn btn-secondary" data-retorno="outros">Ver com outra pessoa</button>' : ''}
    ${a.fase === 'falhou' ? '<button type="button" class="btn btn-secondary" data-retorno="dias" data-valor="' + a.dias + '">Tentar de novo</button>' : ''}`;
}

async function procurar(dias, msg = '') {
  const a = atual;
  const meu = ++pedido;
  Object.assign(a, { dias, alvo: addDays(todayStr(), dias), fase: 'buscando', certos: [], outros: [], verOutros: false, ocupado: false, msg });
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

async function marcar(o) {
  const a = atual;
  if (!o || a.ocupado) return;
  Object.assign(a, { ocupado: true, msg: 'Marcando…' });
  desenhar();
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
    Object.assign(a, { ocupado: false, msg: '', marcado: { ...o, id: r.id, grupoId: r.grupoId } });
    desenhar();
    document.getElementById('coRetornoTitulo')?.focus?.({ preventScroll: true });
  } catch (err) {
    if (a !== atual) return;
    // O horário pode ter sido ocupado: mostra o motivo e procura de novo.
    if (err.status === 409) { showBanner(err.message, 'error'); return procurar(a.dias); }
    Object.assign(a, { ocupado: false, msg: err.message || 'Não consegui marcar o retorno.' });
    desenhar();
  }
}

async function desfazer() {
  const a = atual;
  if (!a.marcado || a.ocupado) return;
  Object.assign(a, { ocupado: true, msg: '' });
  desenhar();
  try {
    if (a.marcado.grupoId) await api('/agenda/atendimentos/' + encodeURIComponent(a.marcado.grupoId) + '/cancelar', { method: 'POST', body: { escopo: 'todas' } });
    else await api('/agenda/' + encodeURIComponent(a.marcado.id) + '/status', { method: 'PATCH', body: { novoStatus: 'cancelado' } });
    stateBus.dispatchEvent(new Event('agenda:recarregar'));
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
    ? { clienteId: detalhe.clienteId, clienteNome: detalhe.clienteNome || 'cliente', hora: String(detalhe.horario || nowHHMM()).slice(0, 5), itens }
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
    if (acao === 'desfazer') return desfazer();
  });
}
