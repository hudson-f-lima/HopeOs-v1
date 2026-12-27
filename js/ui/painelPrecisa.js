// "Precisa de você" único + "Oportunidades de hoje" (D-090, parte 2: tela).
//
// A folha #folhaPrecisa tinha duas listas: as ações do Painel (dashboard.js → evento painel:pendencias) e o
// "Decidir agora" do Cockpit (cockpit.js → evento cockpit:dados, só gestão). Aqui elas viram UMA lista,
// lida pelos dados dos eventos (não pelo DOM). #dashboardActionStrip e #ckAlertas continuam existindo, escondidos,
// como fonte dos ids que os outros E2E conhecem.
//
// Ordem: nível (urgente, importante, para saber), depois impacto em R$ (maior primeiro; sem impacto vale 0),
// depois a ordem de chegada (ações do Painel antes dos alertas do Cockpit).
//
// Deduplicação (um item por tema):
//   1. Cada item tem um `tema`. Ações do Painel: o próprio id (caixa, confirmar, chamar). Alertas do Cockpit: o
//      mapa TEMA_DO_ALERTA abaixo; id desconhecido vira tema próprio (nunca some por engano).
//   2. Dois itens com o mesmo tema viram um só: fica o de nível mais alto (empate: o que chegou primeiro, o do Painel);
//      se o que ficou não tem impacto e o outro tem, herda o impacto.
//   3. "Clientes para chamar de volta" (tema chamar) sai da lista quando as Oportunidades de hoje já carregaram e
//      trazem clientes sem horário marcado: os mesmos clientes aparecem ali, com WhatsApp, e a face do cartão
//      não conta duas vezes. Sem as Oportunidades (carregando, erro), o item fica.
//   Hoje o Cockpit não tem alerta de caixa nem de confirmação, então a regra 2 ainda não age em dado real:
//   está pronta (e testada no E2E) para quando surgir.
//
// Oportunidades: GET /api/insights/oportunidades (painel:operacional; a recepção vê). Preço e soma só aparecem
// se vierem no JSON (o servidor só manda com painel:financeiro); WhatsApp só se vier (clientes:contato).
// Texto vindo do servidor entra sempre por escapeHtml.
import { api, StaleContextError } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { centsToBRL, escapeHtml, hojeNoSalao, waLink } from '../utils.js';
import { abrirFolha, renderFaces, definirResumoPrecisa } from './painelBento.js';
import { executarAcaoCockpit } from './cockpit.js';

const el = id => document.getElementById(id);

const NIVEIS = ['alta', 'media', 'info'];
const ROTULO_NIVEL = { alta: 'Urgente', media: 'Importante', info: 'Para saber' };
// Ações do Painel: sem nível no dashboard.js, o nível é decidido aqui.
const NIVEL_DO_PAINEL = { caixa: 'media', confirmar: 'media', chamar: 'info' };
const TEMA_DO_ALERTA = {
  gargalo_ocupacao: 'agenda_lotada',
  avulsos_frequentes: 'planos_conversao',
  assinantes_atrasados: 'assinantes_atrasados',
  taxas_subiram: 'taxas',
  faltas: 'faltas'
};
// A mesma mensagem do "Quem chamar" do Painel (dashboard.js).
const MENSAGEM_WHATSAPP = quem => 'Oi ' + (quem || '') + '! Sentimos sua falta, vamos agendar um horário?';

// Dados vindos dos outros módulos.
let pendencias = null;   // itens da faixa de ações (null = ainda não veio)
let cockpit, cockpitDia; // undefined = ainda não veio; null = falhou. Dia = quando foi pedido
let oport;               // undefined = não pedido; { sessao, dia, estado: 'carregando' | 'ok' | 'erro', dados?, erro? }
let itensAtuais = [];    // o que está na tela, para o clique achar a ação
let caixaDia;            // undefined = 1ª consulta em curso; null = sem resposta de um dia; senão, o dia respondido
const plural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);
const ehNumero = v => typeof v === 'number' && Number.isFinite(v);
const lista = v => (Array.isArray(v) ? v : []);

// ---- Itens e lista única (funções puras, exportadas para o E2E) ----

export function temaDoAlerta(id) {
  const chave = String(id || '');
  if (TEMA_DO_ALERTA[chave]) return TEMA_DO_ALERTA[chave];
  if (chave.startsWith('caixa')) return 'caixa';
  if (chave.startsWith('confirm')) return 'confirmar';
  return chave;
}

// Junta itens do mesmo tema e ordena. Cada item: { tema, nivel, impactoCentavos, ordem, ... }.
export function unificar(itens) {
  const rank = n => { const i = NIVEIS.indexOf(n); return i < 0 ? NIVEIS.length : i; };
  const porTema = new Map();
  for (const item of itens) {
    const atual = porTema.get(item.tema);
    if (!atual) { porTema.set(item.tema, { ...item }); continue; }
    const fica = rank(item.nivel) < rank(atual.nivel) ? { ...item } : atual;
    const outro = fica === atual ? item : atual;
    if (!fica.impactoCentavos && outro.impactoCentavos) fica.impactoCentavos = outro.impactoCentavos;
    porTema.set(item.tema, fica);
  }
  return [...porTema.values()].sort((a, b) =>
    rank(a.nivel) - rank(b.nivel) || (b.impactoCentavos || 0) - (a.impactoCentavos || 0) || a.ordem - b.ordem);
}

function itemDoPainel(p, ordem) {
  const tab = p.tab;
  return {
    origem: 'painel', ordem, tema: p.id, id: p.id,
    nivel: NIVEL_DO_PAINEL[p.id] || 'info', impactoCentavos: null,
    titulo: p.titulo, porque: p.meta, quem: '', botao: p.botao,
    executar: tab
      ? () => stateBus.dispatchEvent(new CustomEvent('tab:change', { detail: tab }))
      : () => abrirFolha(p.folha, { foco: p.foco })
  };
}

function itemDoCockpit(a, ordem) {
  return {
    origem: 'cockpit', ordem, tema: a.tema || temaDoAlerta(a.id), id: a.id, // D-108: tema do servidor; o mapa local é reserva
    nivel: NIVEIS.includes(a.nivel) ? a.nivel : 'info',
    impactoCentavos: ehNumero(a.impactoCentavos) && a.impactoCentavos > 0 ? a.impactoCentavos : null,
    titulo: a.titulo, porque: a.porque,
    quem: lista(a.clientes).map(c => c.nome).join(', '),
    botao: a.acao ? a.acao.rotulo : '',
    executar: a.acao ? () => executarAcaoCockpit(a.acao) : null
  };
}

const oportunidadesProntas = () => !!oport && oport.estado === 'ok' && oport.sessao === state.session && oport.dia === hojeNoSalao();

function listaAtual() {
  const financeiro = sessionPode('painel:financeiro');
  const doPainel = lista(pendencias).map((p, i) => itemDoPainel(p, i));
  const doCockpit = (financeiro && cockpit ? lista(cockpit.alertas) : []).map((a, i) => itemDoCockpit(a, doPainel.length + i));
  let itens = doPainel.concat(doCockpit);
  if (oportunidadesProntas() && lista(oport.dados.semHorario).length) itens = itens.filter(i => i.tema !== 'chamar');
  return unificar(itens);
}

const carregandoLista = () => pendencias === null || faltaFonte(); // só conclui depois de ouvir todas as fontes

function totalOportunidades() {
  if (!oportunidadesProntas()) return 0;
  return lista(oport.dados.recompra).length + lista(oport.dados.semHorario).length;
}

// Face do cartão #bentoPrecisa: o número é o total da lista única; a linha resume urgentes e oportunidades.
export function resumoPrecisa() {
  if (carregandoLista()) return { valor: '…', linha: 'Carregando…', texto: true };
  const itens = listaAtual();
  const urgentes = itens.filter(i => i.nivel === 'alta').length;
  const opo = totalOportunidades();
  const textoOpo = opo ? plural(opo, 'oportunidade hoje', 'oportunidades hoje') : '';
  const semDados = textoSemDados();
  if (!itens.length && !semDados) return { valor: 'Tudo em dia', linha: textoOpo || 'Nada pendente agora.', texto: true };
  const partes = [urgentes ? plural(urgentes, 'urgente', 'urgentes') : !semDados && 'nenhum urgente', semDados && (itens.length ? 'Parcial. ' : '') + semDados].filter(Boolean);
  if (textoOpo) partes.push(textoOpo);
  return { valor: itens.length ? String(itens.length) : 'Parcial', linha: partes.join(' · '), texto: !itens.length };
}

// ---- Lista única na tela ----

function renderLista() {
  const caixa = el('precisaLista');
  if (!caixa) return;
  const falta = carregandoLista() ? '<p class="empty-state" id="precisaCarregando" role="status">Carregando…</p>' : '';
  itensAtuais = listaAtual();
  const semDados = textoSemDados(); const aviso = semDados && `<p class="precisa-aviso" role="status">${escapeHtml(semDados)}. Pode haver mais pendências.</p>`;
  caixa.innerHTML = aviso + (itensAtuais.length
    ? itensAtuais.map((i, n) => {
        const titulo = escapeHtml(i.titulo);
        const porque = escapeHtml(i.porque);
        const rotuloNivel = escapeHtml(ROTULO_NIVEL[i.nivel] || ROTULO_NIVEL.info);
        const impacto = i.impactoCentavos ? `<span class="precisa-impacto">${escapeHtml('≈ ' + centsToBRL(i.impactoCentavos))}</span>` : '';
        const quem = i.quem ? `<p class="precisa-quem">${escapeHtml(i.quem)}</p>` : '';
        const botao = i.executar && i.botao ? `<button type="button" class="btn-secondary" data-precisa-acao="${n}">${escapeHtml(i.botao)}</button>` : '';
        return `<article class="precisa-item precisa-nivel-${i.nivel}" data-pendencia="${escapeHtml(i.id)}" data-tema="${escapeHtml(i.tema)}" data-origem="${i.origem}" data-nivel="${i.nivel}" data-impacto="${i.impactoCentavos || 0}">
          <div class="precisa-topo"><span class="precisa-nivel">${rotuloNivel}</span>${impacto}</div>
          <h4>${titulo}</h4><p class="precisa-porque">${porque}</p>${quem}${botao}
        </article>`;
      }).join('')
    : falta || semDados ? '' : '<p class="empty-state" id="precisaVazio">Nada pendente agora.</p>') + falta;
}

// Fontes do cartão que este papel pode ver. `pendente` = ainda não respondeu; `valida` = respondeu e foi pedida hoje (dia do salão).
// Fonte que falhou não é zero: sem todas válidas, nada de "Tudo em dia", "nenhum urgente" ou "Nada pendente".
// Só estados que a tela já guarda. Fora o caixa, tudo só é pedido com painel:operacional (app.js).
function fontes() {
  const { retention, retentionErro, retentionDia } = state.insights;
  const hoje = hojeNoSalao();
  const painel = sessionPode('painel:operacional');
  const falhouAgenda = !!state.agendaFalhasDias && state.agendaFalhasDias.has(hoje);
  return [
    { nome: 'caixa de hoje', ve: sessionPode('caixa:conferir'), pendente: caixaDia === undefined, valida: caixaDia === hoje },
    { nome: 'agenda de hoje', ve: painel && sessionPode('agenda:ver'), pendente: false, valida: !falhouAgenda && state.agendaPedidaEm === hoje && Array.isArray(state.weekAgenda[hoje]) },
    { nome: 'alertas de gestão', ve: painel && sessionPode('painel:financeiro'), pendente: cockpit === undefined, valida: !!cockpit && cockpitDia === hoje },
    { nome: 'clientes a chamar', ve: painel, pendente: !retention && retentionErro == null, valida: !!retention && retentionDia === hoje },
    { nome: 'oportunidades', ve: painel, pendente: !oport || oport.estado === 'carregando', valida: oportunidadesProntas() }
  ].filter(f => f.ve);
}
const faltaFonte = () => fontes().some(f => f.pendente);
function textoSemDados() {
  const nomes = fontes().filter(f => !f.pendente && !f.valida).map(f => f.nome);
  return nomes.length ? 'Sem dados de: ' + nomes.join(', ') : '';
}

// ---- Oportunidades de hoje ----

const diasTxt = n => plural(n, 'dia', 'dias');

function linhaRecompra(r) {
  const hora = escapeHtml(r.horario || '—');
  const cliente = escapeHtml(r.clienteNome || 'Cliente');
  const produto = escapeHtml(r.produtoNome || 'Produto');
  const origem = r.origemIntervalo === 'cliente' ? ' · intervalo do cliente' : r.origemIntervalo === 'salao' ? ' · intervalo do salão' : '';
  const detalhe = escapeHtml(`há ${diasTxt(r.diasDesdeUltimaCompra)} · costuma voltar em ${diasTxt(r.intervaloDias)}${origem}`);
  const preco = ehNumero(r.precoAtualCentavos) ? `<span class="oport-preco">${escapeHtml(centsToBRL(r.precoAtualCentavos))}</span>` : '';
  return `<li class="oport-linha" data-oport="recompra"><span class="oport-hora">${hora}</span>
    <div class="oport-quem"><b>${cliente}</b><span>${produto}</span><small>${detalhe}</small></div>${preco}</li>`;
}

function linhaSemHorario(c) {
  const cliente = escapeHtml(c.nome || 'Cliente');
  const partes = [];
  if (ehNumero(c.diasDesdeUltima)) partes.push(`${diasTxt(c.diasDesdeUltima)} desde a última visita`);
  if (ehNumero(c.intervaloMedianoDias)) partes.push(`costuma voltar em ${diasTxt(c.intervaloMedianoDias)}`);
  const detalhe = escapeHtml(partes.join(' · '));
  // WhatsApp só quando o servidor mandou o número (clientes:contato); abre em nova aba, sem dar acesso à janela de origem.
  const digitos = String(c.whatsapp || '').replace(/\D/g, '');
  const href = digitos.length >= 8 ? escapeHtml(waLink(c.whatsapp, MENSAGEM_WHATSAPP(c.nome))) : '';
  const botao = href
    ? `<a class="oport-wa" href="${href}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml('WhatsApp para ' + (c.nome || 'o cliente'))}">WhatsApp</a>` : '';
  return `<li class="oport-linha" data-oport="sem-horario"><div class="oport-quem"><b>${cliente}</b><small>${detalhe}</small></div>${botao}</li>`;
}

function renderOportunidades() {
  const secao = el('precisaOportunidades');
  const corpo = el('precisaOportCorpo');
  if (!secao || !corpo) return;
  secao.classList.toggle('hidden', !sessionPode('painel:operacional'));
  if (!oport || oport.sessao !== state.session || oport.estado === 'carregando') {
    corpo.innerHTML = '<p class="oport-vazio" id="precisaOportCarregando">Carregando oportunidades…</p>';
    return;
  }
  if (oport.estado === 'erro') {
    corpo.innerHTML = `<p class="oport-vazio" role="status">${escapeHtml(oport.erro)}</p>`;
    return;
  }
  if (!oportunidadesProntas()) {
    corpo.innerHTML = '<p class="oport-vazio" role="status">Sem dados de hoje. Saia do Painel e volte para atualizar.</p>';
    return;
  }
  const recompra = lista(oport.dados.recompra);
  const semHorario = lista(oport.dados.semHorario);
  if (!recompra.length && !semHorario.length) {
    corpo.innerHTML = '<p class="oport-vazio" id="precisaOportVazio">Nenhuma oportunidade hoje.</p>';
    return;
  }
  const soma = recompra.length && ehNumero(oport.dados.somaEstimadaCentavos)
    ? `<p class="oport-soma" id="precisaOportSoma">Soma estimada <b>${escapeHtml(centsToBRL(oport.dados.somaEstimadaCentavos))}</b> <span class="bento-selo">estimativa</span></p>
       <p class="oport-nota">Preço atual de cada produto. Não é venda garantida.</p>` : '';
  corpo.innerHTML = (recompra.length
    ? `<section class="oport-grupo" aria-labelledby="oportRecompraTitulo"><h4 id="oportRecompraTitulo">Recompra de produto</h4>
        <p class="oport-nota">Quem vem hoje e já passou da hora de comprar de novo.</p>
        <ul class="oport-lista">${recompra.map(linhaRecompra).join('')}</ul>${soma}</section>` : '')
    + (semHorario.length
      ? `<section class="oport-grupo" aria-labelledby="oportSemHorarioTitulo"><h4 id="oportSemHorarioTitulo">Sem horário marcado</h4>
          <p class="oport-nota">Passaram do intervalo de retorno e não têm horário.</p>
          <ul class="oport-lista">${semHorario.map(linhaSemHorario).join('')}</ul></section>` : '');
}

// Carrega as oportunidades quando o Painel atualiza (dashboard.js chama). Quem não tem painel:operacional não pede.
// `fonte` (D-096): a parte das oportunidades do resumo do Painel; sem ela, a rota própria.
export async function atualizarOportunidades(atual = () => true, fonte = null) {
  if (!sessionPode('painel:operacional')) { oport = undefined; renderOportunidades(); return; }
  const sessao = state.session; const dia = hojeNoSalao();
  if (!oport || oport.sessao !== sessao) oport = { sessao, dia, estado: 'carregando' };
  renderOportunidades();
  try {
    const dados = await (fonte || api('/insights/oportunidades'));
    if (state.session !== sessao || !atual()) return;
    oport = { sessao, dia, estado: 'ok', dados: dados || {} };
  } catch (err) {
    if (err instanceof StaleContextError || state.session !== sessao || !atual()) return;
    oport = { sessao, dia, estado: 'erro', erro: err.message || 'Não foi possível carregar as oportunidades agora.' };
  }
  renderOportunidades(); renderLista(); renderFaces();
}

export function initPainelPrecisa() {
  const caixa = el('precisaLista');
  if (!caixa) return;
  definirResumoPrecisa(resumoPrecisa);
  caixa.addEventListener('click', ev => {
    const botao = ev.target.closest('[data-precisa-acao]');
    const item = botao && itensAtuais[Number(botao.dataset.precisaAcao)];
    if (item && item.executar) item.executar();
  });
  stateBus.addEventListener('painel:pendencias', ev => { pendencias = ev.detail || []; if (oport && oport.dia !== hojeNoSalao()) renderOportunidades(); renderLista(); renderFaces(); });
  stateBus.addEventListener('caixa:consultado', ev => { caixaDia = ev.detail.dia; renderLista(); renderFaces(); });
  stateBus.addEventListener('cockpit:dados', ev => {
    cockpit = ev.detail && ev.detail.dados ? ev.detail.dados : null; cockpitDia = ev.detail && ev.detail.dia;
    renderLista(); renderFaces();
  });
  renderLista(); renderOportunidades();
}
