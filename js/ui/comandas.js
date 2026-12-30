import { api, onAuthContextChanged } from '../api.js';
import { state, stateBus, alcanceDaPermissao, podeFecharAtendimento, avisoDiaFuturo, findClienteNome, findProfissionalNome, findServicoNome } from '../state.js';
import { addDays, agoraNoSalao, centsToBRL, closeModal, confirmAction, escapeHtml, formatDDMM, openModal, showBanner, WEEKDAY_LABELS } from '../utils.js';
import { temRascunhoCheckout } from './checkout.js';
import { showToast } from './toast.js';
import { abrirEstornoDaComanda, podeEstornar } from './estorno.js';
import { createHopeDateCalendar } from './components/dateCalendar.js';
import { daysBetween, MAX_RANGE_DAYS } from '../calendar-grid.js';
import { AVISO_PARECIDOS, buscar, BUSCA_CLIENTE } from '../components/fuzzy-field.js';

// Comandas em linha do tempo (D-149): passado à esquerda, futuro à direita, numa lista só.
// A agenda diz o que falta cobrar; GET /comandas diz o que foi recebido. A tela não calcula preço
// nem fecha nada: Cobrar abre o checkout de sempre, e estornar abre o formulário de sempre.
const el = id => document.getElementById(id);
const ABERTOS = ['agendado', 'confirmado', 'aguardando', 'em_atendimento'];
const ESTADOS_HISTORICO = { fechado: 'Fechada', estornado_parcial: 'Estorno parcial', estornado: 'Estornada' };
const FORMA_INTERNA = { carteira_credito: 'Crédito do cliente', carteira_fiado: 'Fiado' };
const ATALHOS = ['last_7_days', 'next_7_days', 'this_month', 'last_month', 'custom'];
const DIAS_ATRAS = 30;
const DIAS_A_FRENTE = 31;
const DIAS_DE_AGENDA = 35; // GET /agenda/semana traz 7 dias por vez: no máximo 5 pedidos
const BLOCOS_DE_DIA = 6;

let tela = 'lista';
let selecao = null; // { tipo: 'agenda' | 'historico', item }
let origemLista = null;
let abaDeOrigem = null; // { aba, id }: a comanda foi aberta pela Agenda ou por outra aba
let listaDesatualizada = true;
let limparAntes = false; // cobrou ou estornou: a lista antiga não pode continuar à vista
let busca = 0;
let sessao = null;
let ini = ''; // vazio = hoje, para acompanhar a virada do dia
let fim = '';
let filtro = null; // 'recebido' | 'falta'
let maisDias = false;
let agenda = [];
let comandas = [];
let resumo = null;
let chaveNaTela = null;
let carregadaEm = null;
let base = null; // agenda de hoje e dos 6 dias antes: { dia, porDia }
let agendaConferida = null; // período longo: o trecho que a agenda cobriu
let cal = null;
let texto = '';
let cliente = null; // { id, ficha, erro }
let fichaSeq = 0;
let esperaFicha = null;
let relogio = null;
let diaLido = null; // dia do salão na última leitura, tenha dado certo ou não

const hoje = () => agoraNoSalao().dia;
const de = () => ini || hoje();
const ate = () => fim || hoje();
const umDia = () => de() === ate();
const chave = () => `${de()}..${ate()}`;
const pode = codigo => Boolean(alcanceDaPermissao(state.session, codigo));
const diaDe = item => String(item?.data || '').slice(0, 10);
const hhmm = hora => String(hora || '').slice(0, 5);
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const formaLegivel = code => FORMA_INTERNA[code] || (state.catalog.formas_pagamento || []).find(f => f.code === code)?.label || code;
const porHorario = (a, b) => `${diaDe(a)} ${hhmm(a.horario)}`.localeCompare(`${diaDe(b)} ${hhmm(b.horario)}`);
const maisNova = (a, b) => `${diaDe(b)} ${hhmm(b.hora)}`.localeCompare(`${diaDe(a)} ${hhmm(a.hora)}`);

function semanaDe(dia) {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

function quando(dia) {
  const h = hoje();
  if (dia === h) return 'Hoje';
  if (dia === addDays(h, -1)) return 'Ontem';
  if (dia === addDays(h, 1)) return 'Amanhã';
  return `${WEEKDAY_LABELS[semanaDe(dia)]}, ${formatDDMM(dia)}${dia.slice(0, 4) === h.slice(0, 4) ? '' : `/${dia.slice(0, 4)}`}`;
}

function terminoDe(item) {
  const [h, m] = hhmm(item.horario).split(':').map(Number);
  return (h * 60 + m + (Number(item.duracao_min) || 0)) * 60;
}

// Passou da hora: dia anterior, ou hoje com o horário de término vencido e ninguém na cadeira.
function venceu(item) {
  const { dia, segundos } = agoraNoSalao();
  if (diaDe(item) !== dia) return diaDe(item) < dia;
  if (item.status === 'em_atendimento') return false;
  return terminoDe(item) <= segundos;
}

// O preço que o checkout vai abrir: o do profissional, depois o do catálogo. O valor gravado no
// agendamento é o do catálogo no dia em que foi marcado, então só entra na falta dos dois.
function precoDe(item) {
  let proprio = (state.catalog.profissionais || []).find(p => p.id === item.profissional_id)?.overrides;
  if (typeof proprio === 'string') {
    try { proprio = JSON.parse(proprio); } catch (_) { proprio = null; }
  }
  const o = proprio?.[item.servico_id];
  return o?.valor_centavos ?? o?.valorCentavos ?? (state.catalog.servicos || []).find(s => s.id === item.servico_id)?.valor_centavos ?? item.valor_centavos ?? null;
}
const somar = itens => itens.reduce((s, i) => s + (precoDe(i) || 0), 0);
const recebidoDe = c => c.recebidoCentavos ?? c.totalRecebidoCentavos;
// Como no resumo do servidor: o que voltou em crédito ou fiado não era dinheiro recebido.
const estornadoDe = c => (c.estornos || []).reduce((s, e) => s + (e.reembolsoCentavos || 0) - (e.reembolsoCarteiraCentavos || 0), 0);
const liquidoDe = c => recebidoDe(c) - estornadoDe(c);
const itensDaBase = () => (base?.dia === hoje() ? Object.values(base.porDia).flat() : []);
const servicosDaVenda = c => [...new Set(c.itens.map(i => i.descricao || (i.tipo === 'produto' ? 'Produto' : 'Serviço')))].join(', ');
const equipeDaVenda = c => [...new Set(c.itens.filter(i => i.profissionalId).map(i => findProfissionalNome(i.profissionalId)))].join(', ');

// ---- Leitura ----------------------------------------------------------------------------------
const abertosDe = lista => lista.filter(i => ABERTOS.includes(i.status)).sort(porHorario);

async function lerSemanas(inicio, final) {
  const pedidos = [];
  for (let d = inicio; d <= final; d = addDays(d, 7)) {
    const ultimo = addDays(d, 6);
    pedidos.push(api(`/agenda/semana?de=${encodeURIComponent(d)}&ate=${encodeURIComponent(ultimo < final ? ultimo : final)}`));
  }
  const partes = await Promise.all(pedidos);
  if (partes.some(p => !p || typeof p !== 'object' || Array.isArray(p))) throw new Error('Resposta inesperada do servidor.');
  return Object.fromEntries(partes.flatMap(p => Object.entries(p).map(([d, l]) => [d, abertosDe(l || [])])));
}

// Hoje e os 6 dias antes vêm num pedido só e valem para a faixa, o topo e esses dias. É relido junto
// com /comandas: agenda guardada com caixa novo mostraria o mesmo cliente a cobrar e já recebido.
async function lerAgenda(inicio, final) {
  const h = hoje();
  const comeco = addDays(h, -6);
  const [semana, fora] = await Promise.all([
    lerSemanas(comeco, h),
    inicio >= comeco && final <= h ? {} : lerSemanas(inicio, final)
  ]);
  const nova = { dia: h, porDia: semana };
  const dias = { ...fora, ...semana };
  const itens = Object.keys(dias).filter(d => d >= inicio && d <= final).sort().flatMap(d => dias[d]);
  return { nova, itens };
}

function trechoDaAgenda(inicio, final) {
  if (daysBetween(inicio, final) <= DIAS_DE_AGENDA) return [inicio, final];
  const h = hoje();
  if (final <= h) return [addDays(final, 1 - DIAS_DE_AGENDA), final];
  const comeco = inicio > addDays(h, -6) ? inicio : addDays(h, -6);
  const limite = addDays(comeco, DIAS_DE_AGENDA - 1);
  return [comeco, final < limite ? final : limite];
}

async function carregarLista() {
  const atual = ++busca;
  diaLido = hoje();
  listaDesatualizada = false;
  const contexto = state.session;
  const lista = el('comandasRegistros');
  const status = el('comandasStatus');
  const [inicio, final] = [de(), ate()];
  if (limparAntes) base = null;
  if (limparAntes || chaveNaTela !== chave()) limparDados();
  limparAntes = false;
  aplicarPermissoes();
  desenhar();
  if (!pode('agenda:ver') && !pode('comanda:historico')) {
    status.textContent = 'Seu acesso não inclui as listas de atendimentos e comandas.';
    return;
  }
  lista.setAttribute('aria-busy', 'true');
  el('btnComandasTentar').classList.add('hidden');
  status.textContent = chaveNaTela ? '' : 'Carregando…';
  let prazo;
  try {
    const trecho = trechoDaAgenda(inicio, final);
    const h = hoje();
    const teto = final < h ? final : h;
    const consulta = inicio === teto ? `?data=${encodeURIComponent(inicio)}` : `?inicio=${encodeURIComponent(inicio)}&fim=${encodeURIComponent(teto)}`;
    // Inclui a espera de sessão/refresh anterior ao fetch. Uma resposta tardia
    // não pode recuperar esta busca depois que o operador recebeu a opção de tentar de novo.
    const [daAgenda, doCaixa] = await Promise.race([
      Promise.all([
        pode('agenda:ver') ? lerAgenda(...trecho) : null,
        pode('comanda:historico') && inicio <= h ? api(`/comandas${consulta}`) : null
      ]),
      new Promise((_, reject) => {
        prazo = setTimeout(() => reject(new Error('Tempo de espera esgotado.')), 15000);
      })
    ]);
    if (atual !== busca || contexto !== state.session) return;
    if (doCaixa && !Array.isArray(doCaixa.comandas)) throw new Error('Resposta inesperada do servidor.');
    if (daAgenda) base = daAgenda.nova;
    agenda = daAgenda ? daAgenda.itens : [];
    comandas = doCaixa ? [...doCaixa.comandas].sort(maisNova) : [];
    resumo = doCaixa?.resumo || null;
    agendaConferida = trecho[0] === inicio && trecho[1] === final ? null : trecho;
    chaveNaTela = `${inicio}..${final}`;
    carregadaEm = agoraNoSalao();
    status.textContent = '';
    desenhar();
  } catch (erro) {
    if (atual !== busca || contexto !== state.session) return;
    listaDesatualizada = true;
    const hora = carregadaEm && new Date(carregadaEm.segundos * 1000).toISOString().slice(11, 16);
    status.textContent = chaveNaTela
      ? `Não foi possível atualizar. Esta é a lista das ${hora}. ` + erro.message
      : 'Não foi possível carregar a lista. ' + erro.message;
    el('btnComandasTentar').classList.remove('hidden');
    desenhar();
  } finally {
    clearTimeout(prazo);
    if (atual === busca) lista.setAttribute('aria-busy', 'false');
  }
}

function limparDados() {
  agenda = [];
  comandas = [];
  resumo = null;
  agendaConferida = null;
  chaveNaTela = null;
}

// ---- Linhas -----------------------------------------------------------------------------------
function botaoCobrar(item) {
  if (!podeFecharAtendimento(state.session, item) || diaDe(item) > hoje()) return '';
  const nome = findClienteNome(item.cliente_id);
  const forte = venceu(item) || item.status === 'em_atendimento';
  return `<button type="button" class="comandas-cobrar${forte ? ' forte' : ''}" data-comandas-checkout="${escapeHtml(item.id)}" aria-label="${escapeHtml(`Cobrar ${nome}, ${quando(diaDe(item))} às ${hhmm(item.horario)}`)}">Cobrar</button>`;
}

const celulaHora = (dia, hora, comDia) => `<span class="comandas-hora">${comDia ? `${escapeHtml(dia === hoje() ? 'Hoje' : formatDDMM(dia))}<small>${escapeHtml(hhmm(hora))}</small>` : escapeHtml(hhmm(hora) || '—')}</span>`;

function linhaAgenda(item, comDia = false) {
  const futuro = diaDe(item) > hoje();
  const preco = pode('comanda:historico') ? precoDe(item) : null;
  const estado = { em_atendimento: 'na cadeira', aguardando: 'chegou' }[item.status];
  const partes = [findServicoNome(item.servico_id), findProfissionalNome(item.profissional_id), !futuro && preco !== null ? centsToBRL(preco) : ''].filter(Boolean).map(t => escapeHtml(t).replace('R$ ', 'R$\u00a0'));
  if (estado) partes.push(`<b>${estado}</b>`);
  return `<li class="comandas-linha"><button type="button" class="comandas-corpo" data-comandas-agenda="${escapeHtml(item.id)}">
    ${celulaHora(diaDe(item), item.horario, comDia)}
    <span class="comandas-quem"><strong>${escapeHtml(findClienteNome(item.cliente_id))}</strong><small>${partes.join(' · ')}</small></span>
    ${futuro && preco !== null ? `<span class="comandas-valor">${centsToBRL(preco)}<small>previsto</small></span>` : ''}
  </button>${botaoCobrar(item)}</li>`;
}

function linhaComanda(c, comDia = false) {
  const formas = [...new Set((c.pagamentos || []).map(p => formaLegivel(p.formaCode)))].join(' + ');
  const total = c.status === 'estornado';
  let nota = `<small>${escapeHtml(formas)}</small>`;
  if (total) nota = '<small class="comandas-erro">Estornada</small>';
  else if (c.status === 'estornado_parcial') nota = '<small class="comandas-erro">Estorno parcial</small>';
  else if (c.fiadoCentavos) nota = `<small class="comandas-aviso">Fiado ${centsToBRL(c.fiadoCentavos)}</small>`;
  else if (c.creditoUsadoCentavos) nota = `<small>Crédito ${centsToBRL(c.creditoUsadoCentavos)}</small>`;
  return `<li class="comandas-linha"><button type="button" class="comandas-corpo" data-comandas-historico="${escapeHtml(c.id)}">
    ${celulaHora(diaDe(c), c.hora, comDia)}
    <span class="comandas-quem"><strong>${escapeHtml(c.clienteNome || 'Sem cliente')}</strong><small>${escapeHtml([servicosDaVenda(c), equipeDaVenda(c)].filter(Boolean).join(' · '))}</small></span>
    <span class="comandas-valor">${total ? `<s>${centsToBRL(recebidoDe(c))}</s>` : centsToBRL(liquidoDe(c))}${nota}</span>
  </button></li>`;
}

const bloco = (titulo, linhas, { classe = '', lado = '' } = {}) => (linhas.length
  ? `<section class="comandas-bloco${classe}"><h3><span>${escapeHtml(titulo)}</span>${lado ? `<span>${escapeHtml(lado)}</span>` : ''}</h3><ul role="list">${linhas.join('')}</ul></section>`
  : '');

// ---- Tela -------------------------------------------------------------------------------------
function separar() {
  const h = hoje();
  const atrasados = umDia() && de() === h ? itensDaBase().filter(venceu).sort(porHorario) : agenda.filter(venceu);
  const ids = new Set(atrasados.map(i => i.id));
  const abertos = agenda.filter(i => !ids.has(i.id))
    .sort((a, b) => (b.status === 'em_atendimento') - (a.status === 'em_atendimento') || porHorario(a, b));
  return { atrasados, abertos };
}

function desenharFaixa() {
  const h = hoje();
  const foraDaFaixa = !umDia() || de() < addDays(h, -DIAS_ATRAS) || de() > addDays(h, DIAS_A_FRENTE);
  const faixa = el('comandasDias');
  faixa.classList.toggle('hidden', foraDaFaixa);
  el('comandasIntervalo').classList.toggle('hidden', !foraDaFaixa);
  if (foraDaFaixa) {
    el('comandasIntervaloTexto').textContent = umDia()
      ? quando(de())
      : `${formatDDMM(de())} a ${formatDDMM(ate())} · ${daysBetween(de(), ate())} dias`;
    faixa.innerHTML = '';
    return;
  }
  const atrasados = new Set(itensDaBase().filter(venceu).map(diaDe));
  const antes = faixa.innerHTML ? faixa.scrollLeft : null;
  const tinhaFoco = Boolean(document.activeElement?.closest?.('#comandasDias'));
  let html = '';
  for (let n = -DIAS_ATRAS; n <= DIAS_A_FRENTE; n++) {
    const d = addDays(h, n);
    const ponto = atrasados.has(d);
    html += `<button type="button" class="comandas-dia-btn${n === 0 ? ' hoje' : ''}" data-comandas-dia="${d}" aria-pressed="${d === de()}" aria-label="${escapeHtml(quando(d) + (ponto ? ', tem atendimento sem cobrança' : ''))}"><small>${n === 0 ? 'hoje' : WEEKDAY_LABELS[semanaDe(d)].toLowerCase()}</small><b>${Number(d.slice(8))}</b>${ponto ? '<i aria-hidden="true"></i>' : ''}</button>`;
  }
  faixa.innerHTML = html;
  const marcado = faixa.querySelector?.('[aria-pressed="true"]');
  if (!marcado) return;
  if (tinhaFoco) marcado.focus({ preventScroll: true });
  const alvo = marcado.offsetLeft - faixa.clientWidth / 2 + marcado.offsetWidth / 2;
  if (antes === null) { faixa.scrollLeft = alvo; return; }
  faixa.scrollLeft = antes;
  const visivel = marcado.offsetLeft >= antes && marcado.offsetLeft + marcado.offsetWidth <= antes + faixa.clientWidth;
  if (!visivel) faixa.scrollLeft = alvo;
}

const trechoConferido = () => `${formatDDMM(agendaConferida[0])} a ${formatDDMM(agendaConferida[1])}`;

const avisoDoTrecho = () => (agendaConferida && pode('agenda:ver')
  ? `<p class="body-sm text-tertiary">A cobrar foi conferido só de ${escapeHtml(trechoConferido())}. O resto do período não foi conferido: escolha até ${DIAS_DE_AGENDA} dias.</p>`
  : '');

function desenharResumo({ atrasados, abertos }) {
  const h = hoje();
  const vePassado = pode('comanda:historico') && de() <= h;
  const falta = [...atrasados, ...abertos];
  // Período longo: a agenda foi lida só num trecho. Sem isso no cartão, a soma passaria pelo todo.
  const parcial = pode('agenda:ver') && agendaConferida;
  const veFuturo = pode('agenda:ver') && (ate() >= h || falta.length > 0 || Boolean(parcial));
  const dois = vePassado && veFuturo;
  if (!dois) filtro = null;
  const cartao = (tipo, titulo, valor, nota) => (dois
    ? `<button type="button" class="comandas-cartao ${tipo}" data-comandas-filtro="${tipo}" aria-pressed="${filtro === tipo}"><small>${escapeHtml(titulo)}</small><strong>${valor}</strong><small>${escapeHtml(nota)}</small></button>`
    : `<div class="comandas-cartao ${tipo}"><small>${escapeHtml(titulo)}</small><strong>${valor}</strong><small>${escapeHtml(nota)}</small></div>`);
  let html = '';
  // Líquido das vendas do período. No caixa, o estorno sai no dia em que é feito.
  if (vePassado && resumo) {
    const estornado = resumo.estornadoCentavos || 0;
    html += cartao('recebido', estornado ? 'Recebido líquido' : 'Recebido', centsToBRL(resumo.recebidoCentavos - estornado),
      estornado ? `estornado ${centsToBRL(estornado)}` : plural(resumo.comandas, 'comanda', 'comandas'));
  }
  if (veFuturo) {
    const valores = pode('comanda:historico');
    const n = plural(falta.length, 'atendimento', 'atendimentos');
    const nome = parcial ? 'A cobrar, em parte' : falta.length && !abertos.length ? 'Sem cobrança' : valores ? 'A cobrar, previsto' : 'A cobrar';
    const valor = parcial && !falta.length ? '—' : valores ? centsToBRL(somar(falta)) : String(falta.length);
    const unidade = valores ? n : falta.length === 1 ? 'atendimento' : 'atendimentos';
    html += cartao('falta', nome, valor, parcial ? (falta.length ? `${unidade}, ` : '') + `só de ${trechoConferido()}` : unidade);
  }
  el('comandasResumo').innerHTML = html;
}

function listaDoPeriodo({ atrasados, abertos }) {
  const h = hoje();
  const eHoje = umDia() && de() === h;
  const valores = pode('comanda:historico');
  let html = '';
  if (filtro !== 'recebido') {
    html += bloco(`Passou da hora, sem cobrança · ${atrasados.length}`, atrasados.map(i => linhaAgenda(i, !umDia() || diaDe(i) !== de())), { classe: ' alerta' });
    if (umDia()) html += bloco(eHoje ? `Agora e depois · ${abertos.length}` : `Agendados · ${abertos.length}`, abertos.map(i => linhaAgenda(i)));
    else for (const d of [...new Set(abertos.map(diaDe))].sort()) {
      const doDia = abertos.filter(i => diaDe(i) === d);
      html += bloco(quando(d), doDia.map(i => linhaAgenda(i)), { lado: valores ? centsToBRL(somar(doDia)) : '' });
    }
  }
  if (filtro !== 'falta') {
    if (umDia()) html += bloco(`${eHoje ? 'Já recebidas' : 'Recebidas'} · ${comandas.length}`, comandas.map(c => linhaComanda(c)));
    else {
      const dias = [...new Set(comandas.map(diaDe))].sort().reverse();
      for (const d of maisDias ? dias : dias.slice(0, BLOCOS_DE_DIA)) {
        const doDia = comandas.filter(c => diaDe(c) === d);
        html += bloco(quando(d), doDia.map(c => linhaComanda(c)), { lado: centsToBRL(doDia.reduce((s, c) => s + liquidoDe(c), 0)) });
      }
      if (!maisDias && dias.length > BLOCOS_DE_DIA) html += `<button type="button" class="btn btn-secondary" data-comandas-mais>Mostrar mais ${plural(dias.length - BLOCOS_DE_DIA, 'dia', 'dias')}</button>`;
    }
  }
  if (!html) {
    const passado = ate() < h;
    const parcial = agendaConferida && filtro !== 'recebido' && pode('agenda:ver');
    let nada = filtro === 'recebido' ? 'Nenhuma comanda fechada' : filtro === 'falta' ? 'Nada a cobrar' : passado ? (valores ? 'Nenhuma comanda fechada' : 'Nada sem cobrança') : 'Nada marcado ainda';
    if (!pode('agenda:ver')) nada = 'Nenhuma comanda fechada';
    if (parcial) nada = (filtro === 'falta' || !valores ? 'Nada a cobrar' : 'Nenhuma comanda, e nada a cobrar') + ` de ${trechoConferido()}`;
    html = `<div class="comandas-vazio"><strong>${escapeHtml(nada)}</strong>${passado || !pode('comanda:fechar') ? '' : 'Venda sem horário: toque em Nova comanda.'}</div>`;
  }
  html += avisoDoTrecho();
  return html;
}

function desenhar() {
  // Virou o dia com a tela aberta: o que está nela não é mais "hoje".
  if (chaveNaTela && (chaveNaTela !== chave() || diaLido !== hoje())) return carregarLista();
  const buscando = Boolean(texto.trim() || cliente);
  el('comandasTempo').classList.toggle('hidden', buscando);
  el('btnComandasLimpar').classList.toggle('hidden', !buscando);
  el('btnComandasPeriodo').classList.toggle('hidden', buscando);
  desenharFaixa();
  const partes = separar();
  desenharResumo(chaveNaTela ? partes : { atrasados: [], abertos: [] });
  el('comandasResumo').classList.toggle('hidden', !chaveNaTela);
  el('comandasRegistros').innerHTML = buscando ? respostaDaBusca() : chaveNaTela ? listaDoPeriodo(partes) : '';
  acertarRelogio();
}

// Tela aberta parada: no fim do próximo atendimento, só redesenha (o que venceu sobe para o topo);
// na virada do dia, lê uma vez. Entre um e outro, nenhuma consulta ao servidor.
function acertarRelogio() {
  clearTimeout(relogio);
  if (!sessao) return;
  const { dia, segundos } = agoraNoSalao();
  const fins = [...agenda, ...itensDaBase()].filter(i => diaDe(i) === dia && i.status !== 'em_atendimento').map(terminoDe).filter(s => s > segundos);
  relogio = setTimeout(() => {
    if (!sessao || sessao !== state.session) return;
    const virou = hoje() !== diaLido;
    if (virou) listaDesatualizada = true;
    if (state.activeTab !== 'checkout' || tela !== 'lista') return acertarRelogio();
    if (virou) return carregarLista();
    // O redesenho não pode tirar o foco de quem usa teclado ou leitor de tela.
    const foco = document.activeElement;
    const atributo = ['agenda', 'checkout', 'historico', 'cliente', 'filtro', 'mais', 'retorno'].map(t => `data-comandas-${t}`).find(a => foco?.hasAttribute?.(a));
    const id = atributo && foco.getAttribute(atributo);
    desenhar();
    if (atributo) [...el('comandasHome').querySelectorAll(`[${atributo}]`)].find(b => b.getAttribute(atributo) === id)?.focus({ preventScroll: true });
  }, (Math.min(86400, ...fins) - segundos) * 1000 + 500);
}

function aplicarPermissoes() {
  const podeFechar = pode('comanda:fechar');
  const podeListar = pode('agenda:ver') || pode('comanda:historico');
  el('btnNovaComanda').classList.toggle('hidden', !podeFechar);
  el('btnNovaComanda').textContent = podeFechar && temRascunhoCheckout() ? 'Continuar comanda' : '+ Nova comanda';
  el('comandasFerramentas').classList.toggle('hidden', !podeListar);
  return podeListar;
}

// ---- Busca que responde -----------------------------------------------------------------------
const nomeNaBusca = c => c.nome + (c.apelido ? ` (${c.apelido})` : '');
const finalDoFone = c => { const n = String(BUSCA_CLIENTE.fone(c) || '').replace(/\D/g, ''); return n.length > 3 ? `final ${n.slice(-4)}` : ''; };
const acharClientes = () => (pode('clientes:ver') ? buscar(texto, state.catalog.clientes || [], { ...BUSCA_CLIENTE, max: 6 }) : { certos: [], parecidos: [] });

function linhaCliente(c) {
  return `<li class="comandas-linha"><button type="button" class="comandas-corpo" data-comandas-cliente="${escapeHtml(c.id)}">
    <span class="comandas-quem"><strong>${escapeHtml(nomeNaBusca(c))}</strong><small>${escapeHtml(finalDoFone(c) || 'Última e próxima vez')}</small></span></button></li>`;
}

// Cliente, serviço ou equipe no período aberto. Só texto igual: aqui não há pessoa a confirmar.
function acharNaLista() {
  const naLista = (itens, ler) => buscar(texto, itens, { texto: ler, max: itens.length }).certos;
  const daAgenda = naLista([...new Map([...separar().atrasados, ...agenda].map(i => [i.id, i])).values()],
    i => [findClienteNome(i.cliente_id), findServicoNome(i.servico_id), findProfissionalNome(i.profissional_id)].join(' ')).sort(porHorario);
  const daVenda = naLista(comandas, c => [c.clienteNome, servicosDaVenda(c), equipeDaVenda(c)].filter(Boolean).join(' ')).sort(maisNova);
  return { daAgenda, daVenda };
}

function respostaDaBusca() {
  if (cliente) return respostaDoCliente();
  const { certos, parecidos } = acharClientes();
  const temCliente = certos.length || parecidos.length;
  const { daAgenda, daVenda } = acharNaLista();
  const rotulo = umDia() ? quando(de()) : `${formatDDMM(de())} a ${formatDDMM(ate())}`;
  const html = bloco('Clientes', certos.slice(0, 6).map(linhaCliente))
    + bloco(`Clientes: ${AVISO_PARECIDOS.toLowerCase()}`, certos.length ? [] : parecidos.map(linhaCliente))
    + bloco('A cobrar · ' + (agendaConferida ? trechoConferido() : rotulo), daAgenda.slice(0, 20).map(i => linhaAgenda(i, true)))
    + bloco('Recebidas · ' + rotulo, daVenda.slice(0, 20).map(c => linhaComanda(c, true)));
  if (html) return html + avisoDoTrecho();
  const dica = temCliente ? '' : 'Procure por nome, final do telefone, serviço ou equipe.';
  return `<div class="comandas-vazio"><strong>Nada com “${escapeHtml(texto.trim())}”</strong>${dica}</div>` + avisoDoTrecho();
}

function respostaDoCliente() {
  const nome = findClienteNome(cliente.id);
  const cabeca = `<h3 id="comandasClienteNome" tabindex="-1">${escapeHtml(nome)}</h3>`;
  if (cliente.erro) return `<section class="comandas-resposta">${cabeca}<p>${escapeHtml(cliente.erro)}</p><button type="button" class="btn btn-secondary" data-comandas-cliente="${escapeHtml(cliente.id)}">Tentar de novo</button></section>`;
  if (!cliente.ficha) return `<section class="comandas-resposta" aria-busy="true">${cabeca}<p>Procurando…</p></section>`;
  const { resumo: r, ultimasVisitas = [], proximoAgendamento } = cliente.ficha;
  const { dia, segundos } = agoraNoSalao();
  const doCliente = [...new Map([...itensDaBase(), ...agenda].map(i => [i.id, i])).values()].filter(i => i.cliente_id === cliente.id).sort(porHorario);
  const semCobranca = doCliente.filter(venceu);
  const vencidos = new Set(semCobranca.map(i => i.id));
  // O próximo do servidor inclui o horário de hoje que já passou: esse é cobrança, não próxima vez.
  const agora = new Date(segundos * 1000).toISOString().slice(11, 16);
  const prox = proximoAgendamento && !vencidos.has(proximoAgendamento.id) ? proximoAgendamento
    : ultimasVisitas.filter(v => ABERTOS.includes(v.status) && !vencidos.has(v.id) && `${v.data} ${v.horario}` >= `${dia} ${agora}`)
      .sort((a, b) => `${a.data} ${a.horario}`.localeCompare(`${b.data} ${b.horario}`))[0] || null;
  // Cobrado adiantado fica concluído com data futura: não é visita que já aconteceu.
  const ultima = r.ultimaVisita > dia ? ultimasVisitas.filter(v => v.status === 'concluido' && v.data <= dia).map(v => v.data).sort().pop() || null : r.ultimaVisita;
  const feita = ultimasVisitas.find(v => v.status === 'concluido' && v.data === ultima);
  const faz = ultima ? daysBetween(ultima, dia) - 1 : null;
  const atraso = r.cicloMedioDias && faz !== null ? faz - r.cicloMedioDias : 0;
  const lado = (classe, titulo, valor, nota) => `<div class="${classe}"><small>${escapeHtml(titulo)}</small><strong>${escapeHtml(valor)}</strong>${nota.filter(Boolean).map(n => `<small>${escapeHtml(n)}</small>`).join('')}</div>`;
  const cobrar = semCobranca.find(i => podeFecharAtendimento(state.session, i))
    || doCliente.find(i => diaDe(i) === dia && podeFecharAtendimento(state.session, i));
  const preco = cobrar && pode('comanda:historico') ? precoDe(cobrar) : null;
  const acao = cobrar
    ? `<button type="button" class="btn btn-primary" data-comandas-checkout="${escapeHtml(cobrar.id)}">Cobrar ${diaDe(cobrar) === dia ? 'hoje' : `o de ${formatDDMM(diaDe(cobrar))}`}${preco === null ? '' : ` · ${centsToBRL(preco)}`}</button>`
    : !prox && pode('agenda:criar') ? '<button type="button" class="btn btn-primary" data-comandas-retorno>Marcar retorno</button>' : '';
  const feitoCom = v => [v.servicoNome, v.profissionalNome].join(' com ');
  const daUltima = lado('', 'Última vez', ultima ? quando(ultima) : 'Nenhuma', ultima ? [faz > 1 ? `há ${faz} dias` : '', feita ? feitoCom(feita) : ''] : ['Sem visita registrada']);
  const daProxima = prox ? lado('proxima', 'Próxima vez', quando(prox.data), [`às ${prox.horario}`, feitoCom(prox)])
    : lado('sem-retorno', 'Próxima vez', 'Sem retorno', [atraso > 0 ? `Passou ${plural(atraso, 'dia', 'dias')} do costume` : 'Nada marcado']);
  const visitas = ultimasVisitas.filter(v => v.status === 'concluido' && v.data <= dia && v.id !== feita?.id).slice(0, 5);
  return `<section class="comandas-resposta">${cabeca}
    <div class="comandas-lados">
      ${daUltima}${daProxima}
    </div>
    ${r.cicloMedioDias ? `<p>Costuma voltar a cada ${plural(r.cicloMedioDias, 'dia', 'dias')}.</p>` : ''}
    ${cliente.ficha.escopo === 'proprio' ? '<p>Conta só os seus atendimentos.</p>' : ''}
    ${acao}</section>`
    + bloco('Sem cobrança', semCobranca.map(i => linhaAgenda(i, true)), { classe: ' alerta' })
    + bloco('Antes disso', visitas.map(v => `<li class="comandas-linha"><div class="comandas-corpo">${celulaHora(v.data, v.horario, true)}<span class="comandas-quem"><strong>${escapeHtml(v.servicoNome)}</strong><small>${escapeHtml(v.profissionalNome)}</small></span></div></li>`));
}

async function perguntarCliente(id, focar = false) {
  clearTimeout(esperaFicha);
  const meu = ++fichaSeq;
  const contexto = state.session;
  cliente = { id, ficha: null, erro: '' };
  desenhar();
  if (focar) { window.scrollTo(0, 0); el('comandasClienteNome')?.focus?.({ preventScroll: true }); }
  try {
    const ficha = await api(`/clientes/${encodeURIComponent(id)}/ficha`);
    if (meu !== fichaSeq || contexto !== state.session) return;
    cliente = { id, ficha, erro: '' };
  } catch (erro) {
    if (meu !== fichaSeq || contexto !== state.session) return;
    cliente = { id, ficha: null, erro: erro.message };
  }
  desenhar();
  if (focar) el('comandasClienteNome')?.focus?.({ preventScroll: true });
}

function digitar() {
  texto = el('comandasBusca').value;
  cliente = null;
  fichaSeq++;
  clearTimeout(esperaFicha);
  const { certos, total } = acharClientes();
  // Uma pessoa só, e nada de outro cliente (serviço, equipe) com esse texto: responde sem mais um toque.
  const outros = () => { const { daAgenda, daVenda } = acharNaLista(); return daAgenda.some(i => i.cliente_id !== certos[0].id) || daVenda.some(c => c.clienteId !== certos[0].id); };
  if (certos.length === 1 && total === 1 && texto.trim().length > 2 && !outros()) esperaFicha = setTimeout(() => perguntarCliente(certos[0].id), 350);
  desenhar();
}

function limparBusca() {
  clearTimeout(esperaFicha);
  fichaSeq++;
  texto = '';
  cliente = null;
  el('comandasBusca').value = '';
}

// ---- Período ----------------------------------------------------------------------------------
function irPara(inicio, final) {
  const h = hoje();
  ini = inicio === h && final === h ? '' : inicio;
  fim = ini ? final : '';
  filtro = null;
  maisDias = false;
  fecharCalendario();
  return carregarLista();
}

function fecharCalendario() {
  el('comandasPeriodo').classList.add('hidden');
  el('btnComandasPeriodo').setAttribute('aria-expanded', 'false');
}

function alternarCalendario() {
  const box = el('comandasPeriodo');
  if (!box.classList.contains('hidden')) return fecharCalendario();
  const soUm = el('btnComandasSoUmDia');
  cal ||= createHopeDateCalendar(el('comandasCalendario'), {
    mode: 'range', presets: ATALHOS, initialPreset: 'custom', today: hoje, maxRangeDays: MAX_RANGE_DAYS, label: 'Período',
    onPartial: sel => {
      soUm.textContent = `Ver só ${formatDDMM(sel.start)}`;
      soUm.classList.remove('hidden');
      soUm.onclick = () => irPara(sel.start, sel.start);
    },
    onSelect: sel => irPara(sel.start, sel.end)
  });
  cal.setSelection({ start: de(), end: ate() });
  soUm.classList.add('hidden');
  box.classList.remove('hidden');
  el('btnComandasPeriodo').setAttribute('aria-expanded', 'true');
}

// ---- Detalhe ----------------------------------------------------------------------------------
const linhaDetalhe = (nome, nota, valor) => `<li class="row"><span>${escapeHtml(nome)}${nota ? `<small>${escapeHtml(nota)}</small>` : ''}</span><b>${escapeHtml(valor)}</b></li>`;
const botaoCliente = (id, nome) => (id && pode('clientes:ver') ? `<button type="button" class="btn btn-secondary" data-comandas-cliente="${escapeHtml(id)}">Última e próxima vez de ${escapeHtml(String(nome).split(' ')[0])}</button>` : '');

function detalheAgenda(item) {
  const dia = diaDe(item);
  const h = hoje();
  const nome = findClienteNome(item.cliente_id);
  const passou = venceu(item);
  const preco = pode('comanda:historico') ? precoDe(item) : null;
  const estado = passou ? 'sem cobrança' : { em_atendimento: 'na cadeira', aguardando: 'chegou', confirmado: 'confirmado' }[item.status] || 'agendado';
  const cobra = podeFecharAtendimento(state.session, item, h);
  const aviso = cobra && dia < h ? 'A venda entra no caixa de hoje, não no dia do atendimento.' : avisoDiaFuturo(state.session, item, h);
  const servico = linhaDetalhe(findServicoNome(item.servico_id), findProfissionalNome(item.profissional_id), preco === null ? '' : centsToBRL(preco));
  const irAoCliente = botaoCliente(item.cliente_id, nome);
  return `<h3 id="comandasDetalheTitulo" tabindex="-1">${escapeHtml(nome)}</h3>
    <p>${escapeHtml(quando(dia))} às ${escapeHtml(hhmm(item.horario))} · <b${passou ? ' class="comandas-aviso"' : ''}>${estado}</b></p>
    <ul class="comandas-detalhe-itens" role="list">${servico}</ul>
    ${aviso ? `<p class="body-sm">${aviso}</p>` : ''}
    ${cobra ? `<button type="button" id="btnComandaDoAtendimento" class="btn btn-primary">Cobrar${preco === null ? '' : ` · ${centsToBRL(preco)}`}</button>` : ''}
    ${podeMarcarFalta(item) ? '<button type="button" class="btn btn-secondary" data-comandas-faltou>Cliente faltou</button>' : ''}
    ${irAoCliente}`;
}

// Preço mudado (D-150): quem fechou a comanda é quem mudou o preço.
const ajusteLegivel = (i, autor) => (i.ajustePreco
  ? [i.ajustePreco === 'cortesia' ? 'cortesia' : 'preço combinado', autor ? ' por ' + autor : '', ', tabela ', centsToBRL(i.precoTabelaCentavos)].join('') : '');

export function detalheHistorico(c, somenteLeitura = false, quantidadeHorarios = 0) {
  const nome = c.clienteNome || 'Sem cliente';
  const itens = c.itens.map(i => linhaDetalhe((i.quantidade > 1 ? `${i.quantidade} × ` : '') + (i.descricao || (i.tipo === 'produto' ? 'Produto' : 'Serviço')),
    [i.profissionalId ? findProfissionalNome(i.profissionalId) : i.tipo === 'servico' ? 'sem profissional' : '', ajusteLegivel(i, c.precoPor)].filter(Boolean).join(' · '), centsToBRL(i.valorLiquidoCentavos)));
  const pagos = (c.pagamentos || []).map(p => linhaDetalhe(formaLegivel(p.formaCode), '', centsToBRL(p.valorCentavos)));
  const estornos = (c.estornos || []).map(e => linhaDetalhe(`Estorno ${e.tipo === 'total' ? 'total' : 'parcial'} em ${formatDDMM(diaDe(e))}`,
    e.reembolsoCarteiraCentavos ? `${centsToBRL(e.reembolsoCarteiraCentavos)} em crédito ou fiado` : '', `− ${centsToBRL(e.reembolsoCentavos)}`));
  const secao = (titulo, linhas) => (linhas.length ? `<section${somenteLeitura ? ' class="co-bloco"' : ''}><h4>${escapeHtml(titulo)}</h4><ul class="comandas-detalhe-itens" role="list">${linhas.join('')}</ul></section>` : '');
  const irAoCliente = somenteLeitura ? '' : botaoCliente(c.clienteId, nome);
  return `<h3 id="${somenteLeitura ? 'agendaReciboTitulo' : 'comandasDetalheTitulo'}" tabindex="-1">${escapeHtml(nome)}</h3>
    <p>${escapeHtml(quando(diaDe(c)))}${c.hora ? ` às ${escapeHtml(hhmm(c.hora))}` : ''} · <b${c.status === 'fechado' ? '' : ' class="comandas-erro"'}>${escapeHtml(ESTADOS_HISTORICO[c.status] || c.status)}</b></p>
    ${somenteLeitura ? `<p class="body-sm">Somente leitura · ${escapeHtml(String(quantidadeHorarios))} horário(s) na comanda.</p>` : ''}
    ${secao('Itens', itens)}${secao('Pagamento', pagos)}${secao('Estornos', estornos)}
    <ul class="comandas-detalhe-itens comandas-total" role="list">${somenteLeitura ? linhaDetalhe('Total original da comanda', '', centsToBRL(c.totalRecebidoCentavos)) : ''}${linhaDetalhe(estornos.length ? 'Ficou recebido' : 'Recebido', '', centsToBRL(liquidoDe(c)))}${c.trocoGuardadoCentavos ? linhaDetalhe('Troco guardado', 'virou crédito do cliente, fora da venda', centsToBRL(c.trocoGuardadoCentavos)) : ''}</ul>
    ${!somenteLeitura && c.estornavel && podeEstornar() ? '<button type="button" class="btn btn-secondary comandas-erro" data-comandas-estornar>Estornar</button>' : ''}
    ${irAoCliente}`;
}

// O servidor só aceita falta de quem ainda não chegou; só faz sentido depois do horário.
function podeMarcarFalta(item) {
  const alcance = alcanceDaPermissao(state.session, 'agenda:atender');
  return ['agendado', 'confirmado'].includes(item.status) && venceu(item)
    && (alcance === 'total' || (alcance === 'proprio' && item.profissional_id === state.session?.profissional_id));
}

async function marcarFalta(item) {
  const nome = findClienteNome(item.cliente_id);
  const sim = await confirmAction({ title: 'Cliente faltou?', message: nome + `, ${quando(diaDe(item))} às ${hhmm(item.horario)}. A falta fica no histórico do cliente e o horário não pode mais ser cobrado.`, confirmLabel: 'Marcar falta' });
  if (!sim || selecao?.item !== item) return;
  const botoes = [...(el('comandasDetalheConteudo').querySelectorAll?.('button') || [])];
  botoes.forEach(b => { b.disabled = true; });
  try {
    await api(`/agenda/${item.id}/status`, { method: 'PATCH', body: { novoStatus: 'no_show' } });
  } catch (erro) {
    botoes.forEach(b => { b.disabled = false; });
    showBanner(erro.message, 'error');
    return;
  }
  showBanner(`Falta de ${nome} registrada. Nada foi cobrado.`, 'ok');
  limparAntes = true;
  if (selecao?.item === item) exibirLista();
  stateBus.dispatchEvent(new CustomEvent('agenda:recarregar'));
  if (tela !== 'lista') { listaDesatualizada = true; return; }
  await carregarLista();
  el('comandasTitulo').focus();
}

// ---- Navegação --------------------------------------------------------------------------------
function exibir(novaTela) {
  tela = novaTela;
  el('comandasHome').classList.toggle('hidden', tela === 'checkout');
  el('comandasCheckout').classList.toggle('hidden', tela !== 'checkout');
  if (tela === 'detalhe') openModal('comandasDetalhe');
  else closeModal('comandasDetalhe');
}

function exibirLista() {
  selecao = null;
  origemLista = null;
  abaDeOrigem = null;
  el('comandasDetalheConteudo').replaceChildren();
  exibir('lista');
}

export function abrirComandas() {
  if (!el('comandasHome') || !state.session) return;
  sessao = state.session;
  ini = '';
  fim = '';
  filtro = null;
  maisDias = false;
  limparBusca();
  fecharCalendario();
  exibirLista();
  return carregarLista();
}

function abrirDetalhe(tipo, item) {
  selecao = { tipo, item };
  origemLista = { id: item.id, tipo, chave: chave(), x: window.scrollX, y: window.scrollY };
  el('comandasDetalheConteudo').innerHTML = tipo === 'agenda' ? detalheAgenda(item) : detalheHistorico(item);
  exibir('detalhe');
  el('comandasDetalheTitulo').focus();
}

// Da comanda, volta para a tela de onde a pessoa veio. A aba guarda o dia e a rolagem dela.
function sairDoCheckout() {
  const origem = abaDeOrigem;
  const botao = origem && document.querySelector(`.nav-btn[data-tab="${origem.aba}"]`);
  if (!botao || botao.classList.contains('hidden') || sessao !== state.session) return voltar();
  exibirLista();
  stateBus.dispatchEvent(new CustomEvent('tab:change', { detail: origem.aba }));
  const card = document.querySelector(`.ag-card[data-ag-id="${CSS.escape(origem.id)}"]`);
  (origem.aba === 'agenda' && card ? card : botao).focus({ preventScroll: true });
}

async function voltar() {
  const titulo = el('comandasTitulo');
  const origem = origemLista;
  const contexto = sessao;
  if (!origem || !contexto || contexto !== state.session) {
    const carregamento = abrirComandas();
    titulo.focus();
    return carregamento;
  }
  exibirLista();
  aplicarPermissoes();
  if (listaDesatualizada || origem.chave !== chave()) {
    titulo.focus();
    const carregamento = carregarLista();
    const pedido = busca;
    await carregamento;
    if (pedido !== busca || contexto !== state.session || state.activeTab !== 'checkout' ||
        tela !== 'lista' || document.activeElement !== titulo) return;
  } else desenhar(); // o que venceu enquanto o detalhe ou a comanda estava aberta
  if (!origem.id) {
    el('btnNovaComanda').focus({ preventScroll: true });
    window.scrollTo(origem.x, origem.y);
    return;
  }
  const atributo = `data-comandas-${origem.tipo}`;
  const linha = [...el('comandasRegistros').querySelectorAll(`button[${atributo}]`)]
    .find(botao => botao.getAttribute(atributo) === origem.id);
  if (!linha) {
    titulo.focus({ preventScroll: true });
    window.scrollTo(origem.x || 0, origem.y || 0);
    return;
  }
  if (origem.y === undefined) linha.focus();
  else {
    linha.focus({ preventScroll: true });
    window.scrollTo(origem.x, origem.y);
    if (origem.cobrada) linha.scrollIntoView?.({ block: 'center' }); // cobrada, a linha muda de grupo
  }
}

function invalidarLista(dinheiro) {
  listaDesatualizada = true;
  if (dinheiro) limparAntes = true;
  if (cliente) perguntarCliente(cliente.id);
  if (state.activeTab === 'checkout' && tela === 'lista' && sessao && sessao === state.session) return carregarLista();
}

const acharAgenda = id => [...agenda, ...itensDaBase()].find(i => i.id === id);

function cobrar(item) {
  if (item && podeFecharAtendimento(state.session, item, hoje())) stateBus.dispatchEvent(new CustomEvent('checkout:prefill', { detail: item }));
}

function tocarNaLista(ev) {
  const id = tipo => ev.target.closest(`button[data-comandas-${tipo}]`)?.getAttribute(`data-comandas-${tipo}`);
  const daAgenda = id('agenda');
  if (daAgenda) { const item = acharAgenda(daAgenda); return item && abrirDetalhe('agenda', item); }
  const daVenda = id('historico');
  if (daVenda) { const item = comandas.find(c => c.id === daVenda); return item && abrirDetalhe('historico', item); }
  const alvo = id('checkout');
  if (alvo) return cobrar(acharAgenda(alvo));
  const quem = id('cliente');
  if (quem) return perguntarCliente(quem, true);
  if (ev.target.closest('button[data-comandas-mais]')) { maisDias = true; return desenhar(); }
  if (ev.target.closest('button[data-comandas-retorno]') && cliente) stateBus.dispatchEvent(new CustomEvent('agenda:marcar-cliente', { detail: { clienteId: cliente.id } }));
}

function tocarNoDetalhe(ev) {
  if (ev.target === el('comandasDetalhe')) return voltar();
  if (!selecao) return;
  const { tipo, item } = selecao;
  const achou = seletor => Boolean(ev.target.closest(seletor));
  if (tipo === 'agenda' && achou('#btnComandaDoAtendimento')) return cobrar(item);
  if (tipo === 'agenda' && achou('[data-comandas-faltou]') && podeMarcarFalta(item)) return marcarFalta(item);
  if (tipo === 'historico' && achou('[data-comandas-estornar]') && podeEstornar()) { exibirLista(); desenhar(); return abrirEstornoDaComanda(item); }
  const quem = ev.target.closest('[data-comandas-cliente]')?.getAttribute('data-comandas-cliente');
  if (!quem) return;
  exibirLista();
  texto = findClienteNome(quem);
  el('comandasBusca').value = texto;
  return perguntarCliente(quem, true);
}

export function initComandas(mostrarAbaCheckout) {
  if (!el('comandasHome')) return;
  el('btnNovaComanda').addEventListener('click', () => {
    if (pode('comanda:fechar')) stateBus.dispatchEvent(new CustomEvent('checkout:new'));
  });
  el('comandasDias').addEventListener('click', ev => {
    const dia = ev.target.closest('button[data-comandas-dia]')?.getAttribute('data-comandas-dia');
    if (dia) return irPara(dia, dia);
  });
  el('comandasResumo').addEventListener('click', ev => {
    const tipo = ev.target.closest('button[data-comandas-filtro]')?.getAttribute('data-comandas-filtro');
    if (!tipo) return;
    filtro = filtro === tipo ? null : tipo;
    desenhar();
    el('comandasResumo').querySelector?.(`[data-comandas-filtro="${tipo}"]`)?.focus();
  });
  el('btnComandasPeriodo').addEventListener('click', alternarCalendario);
  el('btnComandasHoje').addEventListener('click', () => irPara(hoje(), hoje()));
  el('btnComandasTentar').addEventListener('click', carregarLista);
  el('comandasBusca').addEventListener('input', digitar);
  el('comandasBusca').addEventListener('keydown', ev => {
    if (ev.key === 'Enter') el('comandasBusca').blur();
    if (ev.key === 'Escape') { limparBusca(); desenhar(); }
  });
  el('btnComandasLimpar').addEventListener('click', () => { limparBusca(); desenhar(); el('comandasBusca').focus(); });
  el('btnVoltarComandas').addEventListener('click', voltar);
  el('btnVoltarCheckoutComandas').addEventListener('click', sairDoCheckout);
  stateBus.addEventListener('checkout:sair', ({ detail: aviso }) => {
    if (state.activeTab === 'checkout' && tela === 'checkout') sairDoCheckout();
    if (aviso) showToast({ type: aviso.tipo, title: aviso.titulo, message: aviso.mensagem, duration: aviso.desfazer ? 8000 : 4000,
      action: aviso.desfazer ? { label: 'Desfazer', onClick: aviso.desfazer } : undefined });
  });
  el('comandasRegistros').addEventListener('click', tocarNaLista);
  el('comandasDetalhe').addEventListener('click', tocarNoDetalhe);
  // Na captura: o Esc geral só esconde a folha, e a lista precisa saber que ela fechou.
  document.addEventListener?.('keydown', ev => {
    if (ev.key !== 'Escape' || tela !== 'detalhe' || document.querySelector('dialog[open]')) return;
    ev.preventDefault();
    ev.stopPropagation();
    voltar();
  }, true);
  stateBus.addEventListener('checkout:draft-open', ({ detail: item }) => {
    if (!pode('comanda:fechar')) return;
    if (state.activeTab !== 'checkout' && item) {
      sessao = state.session;
      origemLista = null;
      abaDeOrigem = { aba: state.activeTab, id: item.id };
    } else if (tela === 'lista') {
      origemLista = { id: item?.id, tipo: 'agenda', chave: chave(), x: window.scrollX, y: window.scrollY };
    }
    mostrarAbaCheckout();
    exibir('checkout');
    el('btnVoltarCheckoutComandas').focus();
  });
  stateBus.addEventListener('catalog:updated', () => { if (sessao && sessao === state.session) desenhar(); });
  stateBus.addEventListener('agenda:updated', () => invalidarLista(false));
  stateBus.addEventListener('estorno:feito', () => invalidarLista(true));
  stateBus.addEventListener('checkout:closed', ({ detail }) => {
    // O atendimento cobrado vira venda: na volta, a linha dele é a da comanda.
    if (tela === 'checkout' && origemLista && detail?.comandoId) origemLista = { ...origemLista, id: detail.comandoId, tipo: 'historico', cobrada: true };
    limparBusca();
    invalidarLista(true);
  });
  // Sem botão Atualizar: voltar ao app depois de um minuto lê de novo.
  document.addEventListener?.('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !carregadaEm) return;
    const { dia, segundos } = agoraNoSalao();
    if (dia !== carregadaEm.dia || segundos - carregadaEm.segundos > 60) invalidarLista(false);
  });
  onAuthContextChanged(() => {
    clearTimeout(relogio);
    busca++;
    base = null;
    listaDesatualizada = true;
    sessao = null;
    limparBusca();
    limparDados();
    el('comandasRegistros').innerHTML = '';
    el('comandasResumo').innerHTML = '';
    el('comandasDias').innerHTML = '';
    el('comandasStatus').textContent = '';
    el('comandasRegistros').setAttribute('aria-busy', 'false');
    exibirLista();
  });
}
