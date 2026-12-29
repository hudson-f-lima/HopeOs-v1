// Novo agendamento em cartões: cada campo abre numa janela, e o rodapé diz se o horário serve antes de gravar.
// Só apresentação e consulta. Quem grava é agenda.js (um serviço e série) e atendimento.js (vários serviços);
// quem decide disponibilidade é sempre o servidor.
import { api, StaleContextError } from '../api.js';
import { state, stateBus, sessionPode, findProfissionalNome, findClienteNome, findServicoNome } from '../state.js';
import { addDays, agoraNoSalao, centsToBRL, escapeHtml, formatDDMM, showBanner, todayStr } from '../utils.js';
import { FuzzyField } from '../components/fuzzy-field.js';
import { quemFaz, rotuloDePreco } from './checkout.js';
import { abrirOpcoes, adicionarExtra, consultarCombinacoes, extrasEscolhidos, gravarCombinacao, mudarExtra, promoverExtra, tirarExtra } from './atendimento.js';
import { resetClienteRapido } from './clienteRapido.js';
import { idsAntesDoAgendamento, lerNovosAgendamentos } from './retornoCliente.js';
import { previaDaSerie, repeticaoEscolhida, resetRepeticao } from './series.js';
import { avisarReguaCliente, confirmarNovoAgendamento, detectConflict, duracaoNovoAgendamento, exigirMesmaAbertura, refreshAgendaSlots, updateNovoAgendamentoPreview } from './agenda.js';

const el = id => document.getElementById(id);
const mostrar = (id, sim) => el(id).classList.toggle('hidden', !sim);
const texto = (id, t) => { if (el(id).textContent !== t) el(id).textContent = t; };
const min = h => { const [a, b] = String(h).split(':').map(Number); return a * 60 + b; };
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const DIAS_PROCURADOS = 5; // quantos dias olhar para sugerir os primeiros livres
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const FREQ = { semanal: 'Toda semana', quinzenal: 'A cada 15 dias', mensal: 'Todo mês' };

let semCliente = false;
let ficha = null; // { clienteId, dados }
let livres = null; // { chave, opcoes }: primeiros horários, quando ainda não há hora
let outrosDoDia = null; // { chave, opcoes }: quem mais atende, na janela Quando, se o escolhido não tem vaga no dia
let todasDe = null; // chave do horário em que a pessoa pediu para ver todas as trocas
let combo = null; // { chave, opcao, motivo, outras }: o que o servidor respondeu sobre o horário escolhido
let busca = {}; // busca aberta: { antes } volta ao campo se ela fechar sem escolha
let escolhida = null; // combinação escolhida em "Ver outras combinações"
let item = 0; // serviço aberto na janela: 0 é o primeiro, 1 em diante são os extras
let gravando = false;
let duvida = null; // { data, clienteId, etapas }: envio sem resposta, à espera de conferir na agenda
let semSinal = []; // envios sem resposta que não apareceram na agenda: podem chegar depois, então são conferidos de novo antes de gravar
let buscaMais, buscaQuem;

const cliente = () => state.fuzzyAgCliente.getValue() || null;
const servico = () => state.fuzzyAgServico.getValue() || null;
const quem = () => state.fuzzyAgProfissional.getValue() || null;
const data = () => el('agData').value;
const hora = () => el('agHorario').value;
const aberto = () => !el('modalNovoAgendamento').classList.contains('hidden');
const itens = () => (servico() ? [{ servicoId: servico(), profissionalId: quem() }, ...extrasEscolhidos().map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId || null }))] : []);
const porCombinacao = () => itens().length > 1 || (itens().length === 1 && !quem()); // o servidor escolhe quem e a ordem
const nomeDoDia = d => (d === todayStr() ? 'hoje' : d === addDays(todayStr(), 1) ? 'amanhã, ' + formatDDMM(d) : weekdayLabel(d) + ', ' + formatDDMM(d));
const weekdayLabel = d => DIAS[new Date(d + 'T12:00:00').getDay()];
const proprio = () => (state.session?.role === 'profissional' ? state.session.profissional_id : null);

// ---------- Janelas ----------
const fechar = () => { for (const d of document.querySelectorAll('dialog[id^="dlgAg"][open]')) d.close(); };
function abrir(id) { fechar(); if (!el(id).open) el(id).showModal(); }

// Abre a busca vazia. Fechar sem escolher devolve o que estava escolhido.
function abrirBusca(id, campo) {
  const esta = busca = { antes: campo.getValue() };
  campo.selectedValue = null;
  campo.input.value = '';
  abrir(id);
  el(id).addEventListener('close', () => { if (!campo.getValue() && esta.antes) campo.setValue(esta.antes); desenhar(); }, { once: true });
  campo.input.focus();
  campo.onInput({ target: campo.input });
}

function abrirCliente() {
  // Quem está na agenda da semana vem primeiro; digitando, vale a busca em todos.
  const daSemana = new Set(Object.values(state.weekAgenda).flat().map(a => a.cliente_id));
  const todos = state.catalog.clientes || [];
  state.fuzzyAgCliente.setItems([...todos.filter(c => daSemana.has(c.id)), ...todos.filter(c => !daSemana.has(c.id))]);
  abrirBusca('dlgAgCliente', state.fuzzyAgCliente);
}
const ativos = () => (state.catalog.servicos || []).filter(s => s.ativo !== false);
const usados = () => itens().map(i => i.servicoId);
const faz = (profissionalId, servicoId) => quemFaz([servicoId]).some(p => p.id === profissionalId);

function abrirServico() {
  if (!servico()) return abrirBusca('dlgAgServico', state.fuzzyAgServico);
  if (itens().length >= 6) return showBanner('No máximo 6 serviços por atendimento.', 'error');
  buscaMais.setItems(ativos().filter(s => !usados().includes(s.id) && (!proprio() || faz(proprio(), s.id))));
  buscaMais.clear();
  abrirBusca('dlgAgServicoMais', buscaMais);
}

function porServico(id) {
  if (!servico()) {
    const costume = costumeDoCliente();
    // O serviço de costume traz junto a pessoa de costume, se a hora e a pessoa ainda não foram escolhidas.
    if (!quem() && !hora() && costume && costume.servicoId === id && costume.profissionalId && faz(costume.profissionalId, id)) state.fuzzyAgProfissional.setValue(costume.profissionalId);
    state.fuzzyAgServico.setValue(id);
    state.fuzzyAgServico.onSelect(id);
  } else {
    adicionarExtra(id, quem() && faz(quem(), id) ? quem() : null);
    resetRepeticao(); // série aceita um serviço por vez
  }
  escolhida = null;
  fechar();
  desenhar();
}

function abrirQuando() {
  desenharDias();
  abrir('dlgAgQuando');
  lerOutrosDoDia();
  el('anDias').querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
function desenharDias() {
  const hoje = todayStr();
  el('anDias').innerHTML = Array.from({ length: 14 }, (_, i) => addDays(hoje, i)).map(d =>
    `<button type="button" class="co-opcao" data-dia="${d}" aria-pressed="${d === data()}"><small>${d === hoje ? 'hoje' : escapeHtml(weekdayLabel(d).slice(0, 3))}</small>${d.slice(8)}</button>`).join('');
}
function mudarQuando(d, h, profissionalId = null) {
  el('agData').value = d;
  el('agHorario').value = h;
  // Uma pessoa por serviço, na ordem dos serviços; vazio mantém quem já estava.
  String(profissionalId || '').split(',').forEach((id, n) => { if (id && n) mudarExtra(n - 1, id); else if (id) state.fuzzyAgProfissional.setValue(id); });
  escolhida = null;
  fechar();
  refreshAgendaSlots();
  updateNovoAgendamentoPreview();
}

function abrirItem(i) {
  item = i;
  const it = itens()[i];
  if (!it) return;
  texto('dlgAgItemTitulo', findServicoNome(it.servicoId));
  const doServico = (state.catalog.servicos.find(s => s.id === it.servicoId) || {}).duracao_min || 30;
  texto('anItemNota', itens().length > 1 ? 'Os serviços vão um depois do outro. Quem faz este?' : '');
  const daAgenda = itens().length === 1 && state.agDuracaoEscolhida;
  mostrar('btnAnDuracaoServico', daAgenda && daAgenda !== doServico);
  texto('btnAnDuracaoServico', 'Usar a duração do serviço, no lugar dos ' + daAgenda + ' min escolhidos na agenda');
  mostrar('anItemQuem', itens().length > 1 && !proprio());
  abrir('dlgAgItem');
  if (itens().length > 1 && !proprio()) {
    buscaQuem.setItems(quemFaz([it.servicoId]));
    buscaQuem.setValue(it.profissionalId);
    buscaQuem.input.placeholder = it.profissionalId ? findProfissionalNome(it.profissionalId) : 'Quem estiver livre';
    buscaQuem.input.value = '';
    buscaQuem.onInput({ target: buscaQuem.input });
  }
}
function trocarQuemFaz(id) {
  if (item === 0) state.fuzzyAgProfissional.setValue(id); else mudarExtra(item - 1, id);
  escolhida = null;
  fechar();
  desenhar();
}
function tirarItem() {
  if (item > 0) tirarExtra(item - 1);
  else {
    const proximo = promoverExtra();
    state.agDuracaoEscolhida = null;
    if (proximo) {
      state.fuzzyAgProfissional.setItems(quemFaz([proximo.servicoId]));
      state.fuzzyAgServico.setItems(ativos());
      state.fuzzyAgServico.setValue(proximo.servicoId);
      state.fuzzyAgProfissional.setValue(proximo.profissionalId || quem());
    } else {
      state.fuzzyAgServico.clear();
      state.fuzzyAgProfissional.setItems(state.catalog.profissionais.filter(p => p.ativo !== false));
      resetRepeticao();
    }
  }
  escolhida = null;
  fechar();
  refreshAgendaSlots();
  updateNovoAgendamentoPreview();
}

// ---------- O que ajuda a decidir ----------
// Costume, próximo horário e plano vêm da ficha do cliente. São apoio: sem a ficha, a tela segue igual.
async function lerFicha() {
  const id = cliente();
  if (!id) { ficha = null; return; }
  if (ficha && ficha.clienteId === id) return;
  ficha = { clienteId: id, dados: null };
  if (!sessionPode('clientes:ver')) return;
  try {
    const dados = await api(`/clientes/${encodeURIComponent(id)}/ficha`);
    if (ficha && ficha.clienteId === id) { ficha.dados = dados; desenhar(); }
  } catch { /* só sugestão */ }
}
function costumeDoCliente() {
  const r = ficha && ficha.dados && ficha.dados.resumo;
  const s = r && (r.servicosFavoritos || []).find(x => ativos().some(a => a.id === x.servicoId));
  return s ? { servicoId: s.servicoId, profissionalId: ((r.profissionaisFavoritos || [])[0] || {}).profissionalId || null } : null;
}
function dadoDoCliente() {
  const d = ficha && ficha.dados;
  if (state.agListaEspera) {
    const { clienteId, servicoId: esperado } = state.agListaEspera;
    if (cliente() !== clienteId) return 'O pedido da lista de espera é de outro cliente e continua lá.';
    // Só o agendamento de um serviço, sem repetir, dá baixa na espera.
    if (itens().length > 1 || repeticaoEscolhida()) return `Continua na lista de espera: ${itens().length > 1 ? 'com vários serviços' : 'na repetição'}, tire o pedido de lá depois de agendar.`;
    return !servico() || usados().includes(esperado) ? 'Sai da lista de espera ao agendar.' : 'Esperava ' + findServicoNome(esperado) + '. Ao agendar, a tela pergunta se sai da espera.';
  }
  if (!d) return '';
  for (const a of d.assinaturas || []) {
    const uso = a.podeUsar && (a.usosDoCiclo || []).find(u => !servico() || u.servicoId === servico());
    if (uso) return 'Plano ' + a.planoNome + ': ' + uso.usados + (uso.limite ? ' de ' + uso.limite : '') + (uso.usados === 1 && !uso.limite ? ' uso de ' : ' usos de ') + uso.servicoNome + ' neste ciclo.';
  }
  const p = d.proximoAgendamento;
  return p ? 'Já tem horário: ' + nomeDoDia(p.data) + ', às ' + p.horario + ', ' + p.servicoNome + '.' : '';
}
// Os mais marcados da semana, sem repetir o que já está no agendamento.
function sugestoes() {
  const conta = new Map();
  for (const a of Object.values(state.weekAgenda).flat()) conta.set(a.servico_id, (conta.get(a.servico_id) || 0) + 1);
  const pode = id => !usados().includes(id) && (!quem() || faz(quem(), id));
  const costume = costumeDoCliente();
  const lista = ativos().map(s => s.id).filter(pode).sort((a, b) => (conta.get(b) || 0) - (conta.get(a) || 0));
  const primeiro = costume && pode(costume.servicoId) ? [costume.servicoId] : [];
  return [...new Set([...primeiro, ...lista])].slice(0, servico() ? 1 : 3).map(id => ({ id, costume: primeiro[0] === id }));
}

// ---------- Horário: serve ou não serve, e o que está livre ----------
// "Livre" só sai da resposta do servidor: a semana na tela não tem os outros dias, nem os bloqueios.
const chaveCombo = () => JSON.stringify([data(), hora(), itens(), state.agDuracaoEscolhida]);
const duracaoDoServico = id => (state.agSlotsInfo && state.agSlotsInfo.duracaoMin) || (ativos().find(s => s.id === id) || {}).duracao_min || 30;
// Uma opção com outra pessoa: quem muda em cada serviço, e só onde a escolha não pode ser mantida.
// `lista` é o pedido que fez a busca: com uma janela de escolha aberta, o campo fica vazio por um instante.
function trocaDe(o, lista = itens()) {
  const muda = lista.map(i => { const e = o.etapas.find(x => x.servicoId === i.servicoId); return i.profissionalId && e && e.profissionalId !== i.profissionalId ? e : null; });
  const novos = muda.filter(Boolean);
  const nomes = [...new Set(novos.map(e => e.profissionalNome))];
  const nota = lista.length > 1 && !(nomes.length === 1 && novos.length === lista.length)
    ? novos.map(e => e.servicoNome + ' com ' + e.profissionalNome).join(', ') : (lista.length > 1 ? 'tudo com ' : 'com ') + nomes[0];
  return { hora: o.inicio, prof: muda.map(e => (e ? e.profissionalId : '')).join(','), quantos: novos.length, nota };
}
// Sem repetir: primeiro o que troca menos gente, depois a pessoa de costume do cliente.
function trocasDe(opcoes, lista) {
  const costume = (costumeDoCliente() || {}).profissionalId;
  const vistas = new Map();
  for (const t of opcoes.map(o => trocaDe(o, lista))) if (t.quantos && !vistas.has(t.hora + t.prof)) vistas.set(t.hora + t.prof, t);
  const peso = t => t.quantos * 2 - (costume && t.prof.split(',').includes(costume) ? 1 : 0);
  return [...vistas.values()].sort((a, b) => peso(a) - peso(b));
}
async function lerCombinacao() {
  if (!servico() || !hora() || !data()) { combo = null; return; }
  const chave = chaveCombo();
  if (combo && combo.chave === chave) return;
  // Vale só esta busca: a janela pode reabrir no mesmo horário, e a resposta antiga já não é a de agora.
  const esta = combo = { chave };
  const corpo = { data: data(), itens: itens() };
  const [comPessoa, inicio, escolhidos] = [!porCombinacao(), min(hora()), itens().length === 1 ? state.agDuracaoEscolhida : null];
  const cabe = async (horario, quais = corpo.itens) => {
    const r = await consultarCombinacoes({ ...corpo, itens: quais, horario });
    return { opcao: (!r.semOpcaoComEscolhido && r.opcoes[0]) || null, motivo: r.motivo || '', comOutros: r.semOpcaoComEscolhido ? r.opcoes : [], todos: Boolean(r.semOpcaoComEscolhido) && !(r.busca && r.busca.truncada), cortada: r.totalEncontradas > r.opcoes.length };
  };
  try {
    const r = await cabe(hora());
    if (combo !== esta) return;
    // Trecho escolhido na agenda, maior que o serviço: confere em passos do serviço até o fim dele.
    if (r.opcao && escolhidos > r.opcao.duracaoMin) {
      const [passo, fim] = [r.opcao.duracaoMin, inicio + escolhidos];
      const mesmo = [{ servicoId: corpo.itens[0].servicoId, profissionalId: r.opcao.etapas[0].profissionalId }];
      for (let m = inicio + passo; r.opcao && m < fim; m += passo) if (!(await cabe(hhmm(Math.min(m, fim - passo)), mesmo)).opcao) r.opcao = null;
    } else if (!r.opcao && escolhidos && escolhidos < duracaoDoServico(corpo.itens[0].servicoId)) r.menor = true; // o serviço inteiro não cabe; o trecho menor, não dá para afirmar
    // O trecho maior que o serviço não foi conferido na agenda dos outros: aí a tela não oferece nem nega.
    const trecho = Boolean(escolhidos) && escolhidos > duracaoDoServico(corpo.itens[0].servicoId);
    const trocas = r.opcao || trecho ? [] : trocasDe(r.comOutros, corpo.itens);
    const dia = r.opcao || trecho || (comPessoa && trocas.length) ? null : await consultarCombinacoes(corpo);
    if (combo !== esta) return;
    // No resto do dia, "livre" é com quem foi escolhido; se essa pessoa não tem vaga nenhuma, vale outra.
    combo = { chave, ...r, outras: dia && !dia.semOpcaoComEscolhido ? dia.opcoes : [], trocas, noDia: dia && dia.semOpcaoComEscolhido ? trocasDe(dia.opcoes, corpo.itens) : [], ninguem: r.todos && !trecho && !trocas.length && !proprio() };
  } catch (err) {
    if (combo !== esta) return;
    combo = { chave, erro: err.message };
  }
  desenhar();
}
// Até três horas mais perto da pedida, cada uma com quem pode atender.
const outrosPerto = (lista, h) => pertoDe([...new Set(lista.map(t => t.hora))], h).map(x => lista.find(t => t.hora === x));
const pertoDe = (lista, h) => [...lista].sort((a, b) => Math.abs(min(a) - min(h)) - Math.abs(min(b) - min(h))).slice(0, 3).sort();

function situacao() {
  if (!servico() || !hora() || !data()) return null;
  const c = escolhida && escolhida.chave === chaveCombo() ? escolhida : combo;
  if (!c || c.chave !== chaveCombo() || (!c.opcao && !c.outras && !c.erro)) return { tipo: 'lendo' };
  if (c.opcao) return { tipo: 'livre', opcao: c.opcao };
  const s = porQueNao(c);
  if (!['ocupado', 'fora'].includes(s.tipo)) return s;
  // Sem resposta do servidor não há o que oferecer dos outros.
  const perto = s.perto.map(h => ({ hora: h, nota: 'livre' }));
  return { ...s, cortada: c.cortada, trocas: c.trocas || [], perto: perto.length ? perto : outrosPerto(c.noDia || [], hora()), texto: s.texto + (c.ninguem ? ' Ninguém mais está livre às ' + hora() + '.' : '') };
}
// Por que o horário não serve para quem foi escolhido.
function porQueNao(c) {
  const agora = agoraNoSalao();
  if (data() + hora() <= agora.dia + hhmm(Math.floor(agora.segundos / 60))) return { tipo: 'passado' };
  if (porCombinacao()) {
    if (c.erro) return { tipo: 'erro', texto: c.erro };
    return { tipo: 'ocupado', texto: c.todos && !proprio() && itens().some(i => i.profissionalId) ? 'Quem você escolheu não consegue fazer tudo a partir das ' + hora() + '.' : c.motivo || `Não cabe às ${hora()}.`, perto: pertoDe([...new Set(c.outras.map(o => o.inicio))], hora()) };
  }
  // Texto montado sem interpolar nome (RT-13); quem põe na tela passa por escapeHtml ou textContent.
  const pessoa = findProfissionalNome(quem());
  // Não coube: a semana na tela e o expediente servem só para explicar o porquê.
  const dur = duracaoNovoAgendamento(servico(), quem());
  const [h, m] = hora().split(':').map(Number);
  const info = state.agSlotsInfo && state.agSlotsInfo.result;
  const perto = pertoDe(((info && info.slots) || []).map(s => s.horario).filter(x => x !== hora()), hora());
  const batem = detectConflict(quem(), data(), h, m, dur, null);
  if (batem.length) {
    const b = batem[0];
    const de = String(b.horario).slice(0, 5);
    const nome = b.cliente_id ? findClienteNome(b.cliente_id) : 'outro atendimento';
    return { tipo: 'ocupado', perto, texto: min(de) > min(hora()) ? 'Iria até ' + hhmm(min(hora()) + dur) + ', e ' + pessoa + ' já tem ' + nome + ' às ' + de + '.' : pessoa + ' já atende ' + nome + ' das ' + de + ' às ' + hhmm(min(de) + (b.duracao_min || 30)) + '.' };
  }
  if (info && !info.janela) return { tipo: 'fora', perto, texto: (info.disponibilidade && info.disponibilidade.origem) || 'Sem expediente nesse dia.' };
  if (info && (min(hora()) < min(info.janela.inicio) || min(hora()) + dur > min(info.janela.fim))) {
    return { tipo: 'fora', perto, texto: pessoa + ' atende das ' + info.janela.inicio + ' às ' + info.janela.fim + ', e este iria até ' + hhmm(min(hora()) + dur) + '.' };
  }
  if (c.erro || c.menor) return { tipo: 'sem-conferir' };
  return { tipo: 'ocupado', perto, texto: pessoa + ' não está livre das ' + hora() + ' às ' + hhmm(min(hora()) + dur) + '.' };
}

// Sem hora escolhida: os primeiros livres a partir do dia, no máximo dois por dia e afastados.
async function lerLivres() {
  if (hora() || !servico() || !data()) { livres = null; return; }
  const inicio = data() < todayStr() ? todayStr() : data();
  const chave = JSON.stringify([inicio, itens()]);
  if (livres && livres.chave === chave) return;
  const esta = livres = { chave, opcoes: null }; // como em lerCombinacao
  const lista = itens();
  const achadas = [];
  const comEscolha = !proprio() && lista.some(i => i.profissionalId);
  let antes = null; // vaga mais cedo com outra pessoa
  let olhou = false;
  try {
    for (let i = 0; i < DIAS_PROCURADOS && achadas.length < 3; i++) {
      const dia = addDays(inicio, i);
      const r = await consultarCombinacoes({ data: dia, itens: lista, ordem: 'inicio' });
      if (livres !== esta) return;
      const maisCedo = opcoes => { const t = opcoes.length && trocasDe(opcoes.filter(o => o.inicio === opcoes[0].inicio), lista)[0]; return t ? { ...t, dia } : null; };
      if (r.semOpcaoComEscolhido) { if (comEscolha && !antes) antes = maisCedo(r.opcoes); continue; }
      if (comEscolha && !antes && !achadas.length && r.opcoes.length) {
        const q = await consultarCombinacoes({ data: dia, itens: lista.map(i => ({ servicoId: i.servicoId })), ordem: 'inicio' });
        if (livres !== esta) return;
        if (q.opcoes.length && min(q.opcoes[0].inicio) < min(r.opcoes[0].inicio)) antes = maisCedo(q.opcoes);
      }
      const doDia = [];
      for (const o of [...r.opcoes].sort((a, b) => min(a.inicio) - min(b.inicio))) {
        if (doDia.length < 2 && doDia.every(x => Math.abs(min(x.inicio) - min(o.inicio)) >= 120)) doDia.push({ ...o, dia });
      }
      achadas.push(...doDia);
    }
    olhou = true;
  } catch { /* sem sugestão: "Escolha o horário" continua levando à janela */ }
  if (livres !== esta) return;
  Object.assign(livres, { opcoes: achadas.slice(0, 3), antes, olhou });
  desenhar();
}

// Na janela Quando, o escolhido sem vaga no dia: até três outras pessoas, com a primeira hora de cada uma.
async function lerOutrosDoDia() {
  const info = state.agSlotsInfo && state.agSlotsInfo.result;
  const chave = JSON.stringify([data(), itens()]);
  const cabe = el('dlgAgQuando').open && !proprio() && itens().length === 1 && quem() && info && !(info.slots || []).length && data() >= todayStr();
  if (!cabe) outrosDoDia = null;
  else if (!outrosDoDia || outrosDoDia.chave !== chave) {
    const esta = outrosDoDia = { chave, opcoes: [] };
    try {
      const pedidos = itens();
      const r = await consultarCombinacoes({ data: data(), itens: pedidos, ordem: 'inicio' });
      if (outrosDoDia !== esta) return;
      const lista = r.semOpcaoComEscolhido ? r.opcoes.map(o => trocaDe(o, pedidos)) : [];
      esta.opcoes = lista.filter((t, n) => lista.findIndex(x => x.prof === t.prof) === n).slice(0, 3);
    } catch { /* sem sugestão: o dia continua mostrando que não há vaga */ }
  }
  el('anOutros').innerHTML = ((outrosDoDia && outrosDoDia.opcoes) || []).map(t => botaoHora({ ...t, dia: data() })).join('');
}

const falta = () => (duvida ? ['Conferir na agenda', conferirDuvida] : !cliente() && !semCliente ? ['Escolha o cliente', abrirCliente] : !servico() ? ['Escolha o serviço', abrirServico]
  : !hora() || !data() ? ['Escolha o horário', abrirQuando] : repeticaoEscolhida() && !cliente() ? ['Para repetir, escolha o cliente', abrirCliente] : null);

// ---------- Desenho ----------
const LAPIS = '<svg class="co-lapis" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 013 3L8 18.5z"/><path d="M14 6.5l3 3"/></svg>';
const botaoHora = o => `<button type="button" class="co-opcao" data-dia="${escapeHtml(o.dia)}" data-hora="${escapeHtml(o.hora)}"${o.prof ? ` data-prof="${escapeHtml(o.prof)}"` : ''}><b>${escapeHtml(o.hora)}</b><small>${escapeHtml(o.nota)}</small></button>`;

// As consultas iniciadas no desenho podem invalidar a sessão de forma síncrona.
function podeDesenhar() {
  return aberto() && state.agAbertura?.mesmoAcesso() &&
    state.fuzzyAgCliente && state.fuzzyAgServico && state.fuzzyAgProfissional;
}
function desenhar() {
  if (!podeDesenhar()) return;
  lerCombinacao();
  if (!podeDesenhar()) return;
  lerLivres();
  if (!podeDesenhar()) return;
  lerOutrosDoDia();
  if (!podeDesenhar()) return;
  const s = situacao();
  const etapas = s && s.opcao ? s.opcao.etapas : [];
  const lista = itens();

  texto('anHora', hora() || 'Escolher');
  el('anHora').className = hora() ? 'an-hora' : 'co-vazio';
  texto('anDia', hora() && data() ? nomeDoDia(data()) : 'Dia e horário');
  const nomes = etapas.length ? [...new Set(etapas.map(e => e.profissionalNome))].join(' e ') : quem() ? findProfissionalNome(quem()) : '';
  texto('anQuemNome', nomes || 'Quem estiver livre');
  texto('anQuemInfo', proprio() ? 'Sua agenda' : quem() ? '' : nomes ? 'Livre nessa hora' : '');
  el('anQuem').disabled = gravando || Boolean(proprio());

  texto('anClienteNome', cliente() ? findClienteNome(cliente()) : semCliente ? 'Sem cliente' : 'Escolher');
  el('anClienteNome').className = cliente() || semCliente ? '' : 'co-vazio';
  texto('anClienteDado', dadoDoCliente());
  mostrar('anClienteDado', el('anClienteDado').textContent);

  el('anItens').innerHTML = lista.map((i, n) => {
    // A ordem das etapas pode mudar: a etapa é achada pelo serviço, que não se repete.
    const e = etapas.find(x => x.servicoId === i.servicoId);
    const nota = lista.length > 1
      ? (e ? e.inicio + ' às ' + e.fim + ' · ' + e.profissionalNome : i.profissionalId ? findProfissionalNome(i.profissionalId) : 'Quem estiver livre')
      : (state.agDuracaoEscolhida || e?.duracaoMin || duracaoNovoAgendamento(i.servicoId, quem())) + ' min' + (state.agDuracaoEscolhida ? ', escolhidos na agenda' : '');
    return `<button type="button" class="co-item" data-item="${n}"><span class="co-item-desc"><b>${escapeHtml(findServicoNome(i.servicoId))}</b><small>${escapeHtml(nota)}</small></span><strong class="co-item-valor">${escapeHtml(e ? centsToBRL(e.precoCentavos) : rotuloDePreco(i.servicoId, i.profissionalId))}</strong>${LAPIS}</button>`;
  }).join('');
  el('anSugestoes').innerHTML = lista.length >= 6 ? '' : sugestoes().map(({ id, costume }) =>
    `<button type="button" class="co-opcao${costume ? ' an-costume' : ''}" data-servico="${escapeHtml(id)}">${lista.length ? '+ ' : ''}${escapeHtml(findServicoNome(id))}<small>${costume ? 'De costume · ' : ''}${ativos().find(s => s.id === id).duracao_min || 30} min</small></button>`).join('')
    + '<button type="button" class="co-opcao" id="btnAnOutroServico">Outro serviço<small>Buscar na lista</small></button>';

  const rep = repeticaoEscolhida();
  el('agRepetirBox').hidden = lista.length !== 1;
  texto('anRepetir', rep ? `${FREQ[rep.frequencia]}, ${rep.ocorrencias} vezes` : 'Repetir este horário');

  const f = falta();
  const ruim = s && ['ocupado', 'fora', 'erro'].includes(s.tipo);
  const p = el('anSituacao');
  p.classList.toggle('an-aviso', Boolean(ruim || duvida));
  const fim = s && !ruim ? (s.opcao && !(lista.length === 1 && state.agDuracaoEscolhida) ? s.opcao.fim : hhmm(min(hora()) + duracaoNovoAgendamento(servico(), quem()))) : '';
  const total = s && s.opcao ? centsToBRL(s.opcao.precoCentavos) : lista.length === 1 ? rotuloDePreco(servico(), quem()) : '';
  const html = duvida ? `<strong>Não sei se o horário foi gravado</strong>A resposta não chegou. Não agende de novo: conferir só lê a agenda.`
    : ruim ? `<strong>${s.tipo === 'ocupado' ? 'Não cabe nesse horário' : s.tipo === 'fora' ? 'Fora do horário' : 'Não consegui conferir'}</strong>${escapeHtml(s.texto)}`
    : s ? `<strong>${s.tipo === 'livre' ? (rep ? '1ª data livre' : 'Livre') : s.tipo === 'passado' ? 'Já passou' : s.tipo === 'lendo' ? 'Conferindo…' : 'Sem conferir'}</strong><span>${escapeHtml(hora())} às ${escapeHtml(fim)}</span><b>${escapeHtml(total)}</b>`
      : livres && livres.opcoes && !livres.opcoes.length && livres.olhou && livres.antes ? 'Sem vaga com quem você escolheu em ' + DIAS_PROCURADOS + ' dias'
      : livres && livres.opcoes && livres.opcoes.length ? `Primeiros livres${quem() ? ' de ' + escapeHtml(findProfissionalNome(quem())) : ''}` : '';
  if (p.innerHTML !== html) p.innerHTML = html;

  const diaCurto = d => (d === addDays(todayStr(), 1) ? 'amanhã' : d === todayStr() ? 'hoje' : weekdayLabel(d).slice(0, 3) + ' ' + formatDDMM(d));
  let chips = [];
  let mais = 0;
  if (duvida) chips = [];
  else if (ruim && s.trocas) {
    // A hora pedida com outra pessoa vem antes; se o cliente é de costume de quem foi escolhido, as horas dele vêm antes.
    const todas = todasDe === chaveCombo();
    const trocas = todas ? s.trocas : s.trocas.slice(0, 2);
    const perto = trocas.length ? s.perto.slice(0, 2) : s.perto;
    mais = s.trocas.length - trocas.length;
    chips = (lista.length === 1 && (costumeDoCliente() || {}).profissionalId === quem() ? [...perto, ...trocas] : [...trocas, ...perto]).map(t => ({ ...t, dia: data() }));
  } else if (!hora() && livres && livres.opcoes) {
    chips = livres.opcoes.map(o => ({ dia: o.dia, hora: o.inicio, prof: lista.length === 1 ? o.etapas[0].profissionalId : '', nota: diaCurto(o.dia) }));
    if (livres.antes) chips.push({ ...livres.antes, nota: diaCurto(livres.antes.dia) + ', ' + livres.antes.nota });
  }
  el('anLivres').classList.toggle('an-pares', chips.length % 2 === 0);
  mostrar('btnAnMais', mais > 0);
  // A lista do servidor tem limite: cortada, a tela não dá número.
  texto('btnAnMais', mais > 0 ? (s.cortada ? 'Ver mais livres às ' : 'Mais ' + mais + (mais > 1 ? ' livres às ' : ' livre às ')) + hora() : '');
  el('anLivres').innerHTML = chips.map(botaoHora).join('');

  const podeEncaixar = ruim && s.tipo !== 'erro' && lista.length === 1 && quem() && !f && !rep && sessionPode('agenda:encaixar');
  mostrar('btnAnCombinacoes', lista.length > 1 && hora() && !f);
  el('btnAnFalta').disabled = gravando;
  mostrar('btnAnFalta', f);
  texto('btnAnFalta', f ? (f[1] === abrirQuando && chips.length ? 'Outro dia ou horário' : f[0]) : '');
  mostrar('btnAnEncaixar', podeEncaixar);
  texto('btnAnEncaixar', podeEncaixar ? `Encaixar às ${hora()} mesmo assim` : '');
  const cta = el('btnConfirmarNovoAgendamento');
  // Na série, quem confere data por data é a prévia do servidor: a tela não barra pela primeira.
  mostrar('btnConfirmarNovoAgendamento', !f && (!ruim || rep));
  cta.disabled = gravando || (porCombinacao() && !(s && s.opcao));
  // Os cartões ficam congelados durante a conferência. Fechar continua disponível.
  for (const id of ['anQuando', 'anCliente', 'agRepetirBox', 'btnAnMais', 'btnAnCombinacoes', 'btnAnEncaixar']) el(id).disabled = gravando;
  for (const b of document.querySelectorAll('#anItens button, #anSugestoes button, #anLivres button')) b.disabled = gravando;
  texto('btnConfirmarNovoAgendamento', gravando ? 'Agendando…' : rep ? 'Conferir as datas e agendar' : hora() ? `Agendar ${data() === todayStr() ? 'hoje' : data() === addDays(todayStr(), 1) ? 'amanhã' : formatDDMM(data())} às ${hora()}` : 'Agendar');
}

const semResposta = err => !(err.status < 500) && !(err instanceof StaleContextError);
const mesmoPedido = d => d.data === data() && d.clienteId === cliente() && d.etapas[0].inicio === hora()
  && d.etapas.length === itens().length && (d.etapas.length !== 1 || d.duracaoEscolhida === (state.agDuracaoEscolhida || null)) && itens().every(i => d.etapas.some(e => e.servicoId === i.servicoId && (!i.profissionalId || e.profissionalId === i.profissionalId)));

// O envio que ficou sem resposta apareceu na agenda? Só lê.
async function achouNaAgenda(d) {
  const achou = lerNovosAgendamentos(await api('/agenda?data=' + encodeURIComponent(d.data)), d.clienteId, d.etapas, d.idsAntes);
  if (achou === null) throw new Error('Há horários novos parecidos, mas não consegui confirmar o grupo ou a duração.');
  return achou;
}
function jaGravado(d) {
  const mesmo = mesmoPedido(d);
  duvida = null;
  semSinal = semSinal.filter(x => x !== d);
  stateBus.dispatchEvent(new Event('agenda:recarregar'));
  const comQuem = [...new Set(d.etapas.map(e => findProfissionalNome(e.profissionalId)))].join(' e ');
  const quando = 'O horário das ' + d.etapas[0].inicio + ' de ' + formatDDMM(d.data) + ', com ' + comQuem + ', está na agenda.';
  if (mesmo) { state.agListaEspera = null; el('modalNovoAgendamento').classList.add('hidden'); showBanner(quando, 'ok'); }
  else showBanner(quando + ' Se quer outro além dele, toque em Agendar.', 'info');
}
function avisarConsultaAnterior(achou, abertura) {
  const podeDizer = abertura?.mesmoAcesso();
  showBanner(podeDizer && achou
    ? 'O horário anterior está na agenda. Nenhum novo agendamento foi enviado.'
    : 'A janela ou o acesso mudou. Nenhum novo agendamento foi enviado; confira o horário anterior na Agenda.', 'info');
}
async function conferirDuvida() {
  const d = duvida;
  if (!d || gravando) return;
  const abertura = state.agAbertura;
  gravando = true;
  desenhar();
  try {
    const achou = await achouNaAgenda(d);
    if (abertura !== state.agAbertura || !abertura?.mesmoAcesso() || !aberto()) return avisarConsultaAnterior(achou, abertura);
    if (achou) return jaGravado(d);
    duvida = null; combo = null; escolhida = null;
    semSinal.push(d);
    showBanner('O horário das ' + d.etapas[0].inicio + ' não apareceu na agenda. Pode agendar: a tela confere de novo antes de gravar.', 'info');
  } catch (err) {
    if (abertura === state.agAbertura && abertura?.mesmoAcesso() && aberto()) showBanner('Não consegui confirmar o horário com segurança. Confira a agenda antes de tentar novamente.', 'error');
    else avisarConsultaAnterior(false, abertura);
  } finally {
    if (abertura === state.agAbertura) { gravando = false; desenhar(); }
  }
}
function ficouSemResposta(d) {
  if (d.abertura === state.agAbertura && aberto()) { duvida = d; desenhar(); }
  else showBanner('Não sei se o horário das ' + d.etapas[0].inicio + ' de ' + formatDDMM(d.data) + ' foi gravado. Confira na Agenda.', 'error');
}

async function gravar(encaixar = false) {
  if (gravando) return;
  const abertura = state.agAbertura;
  let envio = null;
  let iniciou = false;
  try {
    // O acesso pode ter mudado antes do primeiro toque: não ler campos já limpos.
    exigirMesmaAbertura(abertura);
    if (falta()) return;
    const s = situacao();
    const intencao = () => JSON.stringify([cliente(), chaveCombo(), repeticaoEscolhida()]);
    let intencaoInicial = intencao();
    const exigirIntencao = () => {
      exigirMesmaAbertura(abertura);
      if (intencao() !== intencaoInicial) throw new Error('O agendamento mudou antes do envio. Confira e agende novamente.');
    };
    iniciou = gravando = true;
    desenhar();
    for (const d of [...semSinal]) {
      let achou;
      try { achou = await achouNaAgenda(d); }
      catch {
        if (abertura !== state.agAbertura || !abertura?.mesmoAcesso() || !aberto()) return avisarConsultaAnterior(false, abertura);
        semSinal = semSinal.filter(x => x !== d); duvida = d;
        return;
      }
      if (abertura !== state.agAbertura || !abertura?.mesmoAcesso()) return avisarConsultaAnterior(achou, abertura);
      if (achou) {
        if (!aberto()) return avisarConsultaAnterior(true, abertura);
        return jaGravado(d);
      }
      exigirIntencao();
    }
    exigirIntencao();
    if (itens().length > 1) {
      if (!s || !s.opcao) return;
      const pedido = { abertura, data: data(), clienteId: cliente(), etapas: s.opcao.etapas };
      const idsAntes = await idsAntesDoAgendamento(pedido.data);
      exigirIntencao();
      envio = { ...pedido, idsAntes };
      await gravarCombinacao({ data: envio.data, clienteId: envio.clienteId }, s.opcao);
      if (abertura === state.agAbertura) el('modalNovoAgendamento').classList.add('hidden');
    } else {
      const etapa = s?.opcao?.etapas[0];
      // A única mudança deliberada é preencher a pessoa escolhida pelo servidor.
      if (!quem() && etapa) {
        state.fuzzyAgProfissional.setValue(etapa.profissionalId);
        intencaoInicial = intencao();
      }
      exigirIntencao();
      const duracaoConfirmada = etapa?.profissionalId === quem() && etapa?.servicoId === servico() ? etapa.duracaoMin : undefined;
      await confirmarNovoAgendamento({ encaixar: encaixar ? s && s.tipo : null, duracaoConfirmada, exigirIntencao });
    }
  } catch (err) {
    if (envio && semResposta(err)) return ficouSemResposta(envio);
    showBanner(err.message, 'error');
    if (abertura === state.agAbertura) { combo = null; escolhida = null; }
  } finally {
    if (iniciou && abertura === state.agAbertura) { gravando = false; desenhar(); }
  }
}

let previaAtual = null; // só a última prévia pedida aparece
async function mostrarPreviaDaSerie() {
  const esta = previaAtual = {};
  const rep = repeticaoEscolhida();
  texto('anRepetirPrevia', '');
  if (!rep || !cliente() || !servico() || !quem() || !hora()) { if (rep) texto('anRepetirPrevia', 'Com cliente, colaborador e horário escolhidos, aparecem aqui as datas livres.'); return; }
  try {
    const t = await previaDaSerie({ clienteId: cliente(), servicoId: servico(), profissionalId: quem(), data: data(), horario: hora() }, rep);
    if (previaAtual === esta) texto('anRepetirPrevia', t);
  } catch (err) { if (previaAtual === esta) texto('anRepetirPrevia', err.message); }
}

export function initAgendaNovo() {
  buscaMais = new FuzzyField('agServicoMais', [], { labelFn: s => s.nome, valueFn: s => s.id, fixa: true, onSelect: porServico });
  buscaQuem = new FuzzyField('agItemProfissional', [], { labelFn: p => p.nome, valueFn: p => p.id, fixa: true, onSelect: trocarQuemFaz });

  el('anQuando').addEventListener('click', abrirQuando);
  el('anQuem').addEventListener('click', () => abrirBusca('dlgAgProfissional', state.fuzzyAgProfissional));
  el('anCliente').addEventListener('click', abrirCliente);
  el('anItens').addEventListener('click', ev => { const b = ev.target.closest('[data-item]'); if (b) abrirItem(Number(b.dataset.item)); });
  el('anSugestoes').addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (b) b.dataset.servico ? porServico(b.dataset.servico) : abrirServico();
  });
  el('anLivres').addEventListener('click', ev => { const b = ev.target.closest('[data-hora]'); if (b) mudarQuando(b.dataset.dia, b.dataset.hora, b.dataset.prof); });
  el('anOutros').addEventListener('click', ev => { const b = ev.target.closest('[data-hora]'); if (b) mudarQuando(b.dataset.dia, b.dataset.hora, b.dataset.prof); });
  el('btnAnMais').addEventListener('click', () => { todasDe = chaveCombo(); desenhar(); });
  el('anDias').addEventListener('click', ev => {
    const b = ev.target.closest('[data-dia]');
    if (!b) return;
    el('agData').value = b.dataset.dia;
    refreshAgendaSlots();
    updateNovoAgendamentoPreview();
    desenharDias();
  });
  el('agSlots').addEventListener('click', ev => { if (ev.target.closest('[data-horario]')) fechar(); });
  el('agRepetirBox').addEventListener('click', () => { mostrarPreviaDaSerie(); abrir('dlgAgRepetir'); });
  for (const id of ['agRepetir', 'agOcorrencias']) el(id).addEventListener('change', mostrarPreviaDaSerie);
  el('btnAnSemCliente').addEventListener('click', () => {
    busca.antes = null; // tirar o cliente é escolha: ele não volta ao fechar
    fechar();
    state.fuzzyAgCliente.clear();
    semCliente = true; ficha = null;
    avisarReguaCliente(null);
    desenhar();
  });
  el('btnAnQualquer').addEventListener('click', () => {
    busca.antes = null;
    fechar();
    state.fuzzyAgProfissional.clear();
    state.fuzzyAgServico.setItems(ativos());
    state.agSlotsInfo = null; escolhida = null;
    desenhar();
  });
  el('btnAnDuracaoServico').addEventListener('click', () => { state.agDuracaoEscolhida = null; fechar(); updateNovoAgendamentoPreview(); });
  el('btnAnTirar').addEventListener('click', tirarItem);
  el('btnAnFalta').addEventListener('click', () => { const f = falta(); if (f) f[1](); });
  el('btnAnEncaixar').addEventListener('click', () => gravar(true));
  el('btnConfirmarNovoAgendamento').addEventListener('click', () => gravar());
  el('btnAnCombinacoes').addEventListener('click', () => {
    const [abertura, chave] = [state.agAbertura, chaveCombo()];
    abrirOpcoes({ data: data(), itens: itens() }, opcao => {
      // A opção só vale para o pedido que a buscou.
      if (abertura !== state.agAbertura || chave !== chaveCombo()) { showBanner('O agendamento mudou. Veja as combinações de novo.', 'info'); return; }
      el('agHorario').value = opcao.inicio;
      escolhida = { chave: chaveCombo(), opcao };
      updateNovoAgendamentoPreview();
    });
  });
  document.addEventListener('click', ev => { if (ev.target.closest('[data-an-fechar]')) fechar(); });
  // O nome já digitado aparece no botão de cadastrar.
  const rotuloCadastrar = () => { const n = el('agCliente').value.trim(); texto('btnAgNovoCliente', n ? `Cadastrar “${n}”` : 'Cadastrar cliente novo'); };
  el('agCliente').addEventListener('input', rotuloCadastrar);
  el('dlgAgCliente').addEventListener('close', () => { resetClienteRapido(); texto('btnAgNovoCliente', 'Cadastrar cliente novo'); });
  for (const id of ['dlgAgQuando', 'dlgAgRepetir', 'dlgAgItem']) el(id).addEventListener('close', desenhar);

  stateBus.addEventListener('agenda:novo-aberto', () => {
    semCliente = false; ficha = null; combo = null; livres = null; outrosDoDia = null; todasDe = null; escolhida = null; gravando = false; duvida = null; semSinal = [];
    if (proprio()) state.fuzzyAgProfissional.setValue(proprio());
    desenhar();
    // A lista de espera e Comandas põem o cliente logo depois de abrir.
    setTimeout(() => { if (!aberto()) return; desenhar(); if (cliente()) lerFicha(); else abrirCliente(); }, 0);
  });
  stateBus.addEventListener('agenda:novo-mudou', desenhar);
  stateBus.addEventListener('agenda:novo-incerto', ev => ficouSemResposta(ev.detail));
  stateBus.addEventListener('agenda:novo-escolha', () => { if (cliente()) semCliente = false; escolhida = null; fechar(); lerFicha(); desenhar(); });
}
