// Painel em grade bento por intenção (D-089). Só tela: nenhum cálculo novo.
// Cada cartão mostra 1–2 números que a tela já carrega (Cockpit, widgets do Painel e caixa do dia)
// e, ao ser tocado, abre uma folha de baixo para cima com os blocos de antes, com os mesmos ids.
// Sem dado, o cartão diz por quê. Texto vindo do servidor entra só por textContent.
import { state, stateBus, sessionPode } from '../state.js';
import { centsToBRL, overlayDoTopo, todayStr, hojeNoSalao } from '../utils.js';
import { mesAtual, mesDoPainel, mesPorExtenso, periodoPainel } from './painelPeriodo.js';
import { textoDaFace } from './painelRitmo.js';
import { atualizandoOcupacao, ocupacaoPctTxt, resumoOcupacao, temOcupacaoRealizada } from './ocupacao.js';
import { aplicarPreferencias, lerPreferencias, podePreviaRaioX } from './painelPreferencias.js';
import { onAuthContextChanged } from '../api.js';

const el = id => document.getElementById(id);

// Folha → cartão que a abre. A ordem é a da grade.
const CARTAO_DA_FOLHA = {
  folhaPrecisa: 'bentoPrecisa',
  folhaDinheiro: 'bentoDinheiro',
  folhaCaixa: 'bentoCaixa',
  folhaAgenda: 'bentoAgenda',
  folhaClientes: 'bentoClientes',
  folhaEquipe: 'bentoEquipe',
  folhaComandas: 'bentoComandas',
  folhaSimulador: 'bentoSimulador'
};
const FOLHAS = Object.keys(CARTAO_DA_FOLHA);

// P1 (M28): lentes do Painel. Só filtram o que aparece (classe própria, sem tocar na `hidden` da regra de
// acesso nem na de preferências). "Precisa de você" está em todas: alerta ativo nunca some por lente.
// Nenhum número é calculado aqui; o rendimento por hora (M13/M24) segue vindo de decisaoRendimento.js.
const SEMPRE_VISIVEL = 'bentoPrecisa';
export const LENTES = Object.freeze({
  hoje: Object.freeze(['bentoPrecisa', 'bentoDinheiro', 'bentoCaixa', 'bentoAgenda', 'bentoComandas']),
  financeiro: Object.freeze(['bentoPrecisa', 'bentoDinheiro', 'bentoCaixa', 'bentoEquipe', 'bentoSimulador', 'painelDecisaoRendimento']),
  'equipe-clientes': Object.freeze(['bentoPrecisa', 'bentoClientes', 'bentoEquipe', 'bentoAgenda'])
});
const FORA = 'fora-da-lente';
const CHAVE_LENTE = 'hope.painel.lente';
const ALVOS_LENTE = ['painelDecisaoRendimento', ...Object.values(CARTAO_DA_FOLHA)];
let lenteAtual = 'hoje';

const lentePermitida = nome => Object.hasOwn(LENTES, nome) && (nome !== 'financeiro' || sessionPode('painel:financeiro'));
export const lenteAtiva = () => lenteAtual;
const abas = () => [...document.querySelectorAll('#painelLentes [role="tab"]')];

export function aplicarLente(nome = lenteAtual, { focar = false } = {}) {
  if (!lentePermitida(nome)) nome = 'hoje'; // perdeu a permissão (ou valor estranho guardado): volta para Hoje
  lenteAtual = nome;
  for (const aba of abas()) {
    const pode = lentePermitida(aba.dataset.lente);
    const ativa = aba.dataset.lente === nome;
    aba.hidden = !pode;
    aba.setAttribute('aria-selected', String(ativa));
    aba.tabIndex = ativa ? 0 : -1;
    if (ativa) {
      el('painelBento')?.setAttribute('aria-labelledby', aba.id);
      if (focar) aba.focus();
    }
  }
  const dentro = new Set(LENTES[nome]);
  for (const id of ALVOS_LENTE) el(id)?.classList.toggle(FORA, id !== SEMPRE_VISIVEL && !dentro.has(id));
  const algum = [...(el('painelBento')?.querySelectorAll('.bento-card') || [])]
    .some(c => !['hidden', FORA, 'bento-oculto'].some(k => c.classList.contains(k))); // bento-oculto: preferência (D-109)
  el('painelBento')?.setAttribute('data-lente', nome);
  const raio = el('painelRaioX');
  if (raio) raio.hidden = nome !== 'financeiro';
  faceFonte();
  const vazia = el('painelLenteVazia');
  if (vazia) vazia.hidden = algum;
  try { localStorage.setItem(CHAVE_LENTE, nome); } catch { /* sem armazenamento: vale só nesta tela */ }
  return nome;
}

// Teclado do tablist: setas, Home e End entre as lentes disponíveis (ativação automática).
function teclaDaLente(ev) {
  const disponiveis = abas().filter(a => !a.hidden);
  const i = disponiveis.indexOf(document.activeElement);
  if (i < 0) return;
  const destino = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: disponiveis.length - 1 }[ev.key];
  if (destino === undefined) return;
  ev.preventDefault();
  const n = disponiveis.length;
  aplicarLente(disponiveis[(destino + n) % n].dataset.lente, { focar: true });
}

function lenteDoCartao(id) {
  if (LENTES[lenteAtual].includes(id)) return lenteAtual;
  return Object.keys(LENTES).find(n => lentePermitida(n) && LENTES[n].includes(id)) || null;
}

// Dados já carregados por outras partes do Painel.
let cockpit;              // undefined = ainda não veio; null = falhou
let cockpitErro = '';
let cockpitDia = null; // dia civil observado da requisição, não o dia da resposta
let gaveta = null;        // evento gaveta:status (D-155): caixa aberto ou fechado agora
let caixaHoje = null;     // evento caixa:status (só quem confere o caixa)
let ritmo = null;         // GET /cockpit/ritmo (só quem tem painel:financeiro)

let retorno = null;       // onde o foco volta quando a última folha fecha
let semFoco = false;      // fechar ao trocar de aba ou ao abrir o Desempenho: o foco não volta

export const folhaAberta = id => { const f = el(id); return !!f && !f.classList.contains('hidden'); };
const algumaAberta = () => FOLHAS.some(folhaAberta);
const visivel = id => { const n = el(id); return !!n && !n.classList.contains('hidden'); };

// Abre a folha do cartão. Trocar de folha (ex.: "Fechar caixa" dentro de "Precisa de você")
// fecha a de baixo; o foco volta, no fim, ao cartão que começou.
export function abrirFolha(id, { foco, manterLente = false } = {}) {
  const folha = el(id);
  const cartao = el(CARTAO_DA_FOLHA[id]);
  if (!folha || !cartao || cartao.classList.contains('hidden')) return false; // papel sem acesso
  if (!manterLente && cartao.classList.contains(FORA)) { const l = lenteDoCartao(cartao.id); if (l) aplicarLente(l); } // atalho para um cartão de outra lente
  if (!algumaAberta()) {
    const ativo = document.activeElement;
    retorno = ativo && ativo.classList && ativo.classList.contains('bento-card') && !ativo.classList.contains('hidden') ? ativo
      : ativo?.classList?.contains('raio-card') ? ativo : cartao;
  }
  FOLHAS.filter(f => f !== id).forEach(f => el(f).classList.add('hidden'));
  folha.classList.remove('hidden');
  el('appRoot').inert = true;
  const caixa = folha.querySelector('.sheet-box');
  caixa.scrollTop = 0;
  folha.querySelector('h2').focus({ preventScroll: true });
  if (foco) el(foco)?.scrollIntoView({ block: 'start' });
  stateBus.dispatchEvent(new CustomEvent('painel:folha', { detail: id }));
  return true;
}

export function fecharFolhas({ devolverFoco = true } = {}) {
  if (!algumaAberta()) return;
  semFoco = !devolverFoco;
  FOLHAS.forEach(f => el(f).classList.add('hidden'));
  // Já agora (o observador só roda depois): quem fecha costuma focar outra tela em seguida.
  el('appRoot').inert = false;
}

// Cada cartão só aparece se o papel pode ver os blocos dele (a mesma regra de antes).
export function atualizarCartoes() {
  if (state.session !== sessaoDosNumeros) { sessaoDosNumeros = state.session; cockpit = undefined; cockpitDia = null; metricas = null; }
  const financeiro = sessionPode('painel:financeiro');
  const regra = {
    bentoDinheiro: financeiro,
    bentoEquipe: financeiro,
    bentoSimulador: financeiro,
    bentoCaixa: visivel('cardCaixa'),
    bentoComandas: visivel('cardComandasEstorno')
  };
  for (const [id, pode] of Object.entries(regra)) {
    el(id)?.classList.toggle('hidden', !pode);
    const folha = FOLHAS.find(f => CARTAO_DA_FOLHA[f] === id);
    if (!pode && folhaAberta(folha)) fecharFolhas();
  }
  aplicarPreferencias(); // P6 (D-109): ordem e cartões escondidos desta pessoa neste aparelho
  aplicarLente();
  renderFaces();
}

function escrever(prefixo, valor, linha, texto = false) {
  const v = el(prefixo + 'Valor');
  const l = el(prefixo + 'Linha');
  if (v) { v.textContent = valor; v.classList.toggle('bento-valor-texto', texto); }
  if (l) l.textContent = linha;
}

const pct = v => String(v).replace('.', ',') + '%';
const plural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);
const diaMes = iso => (typeof iso === 'string' && iso.length >= 10 ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '');

// D-090: a face de "Precisa de você" vem da lista única (painelPrecisa.js), que se registra aqui.
let resumoPrecisa = null;
export const definirResumoPrecisa = fn => { resumoPrecisa = fn; };

function facePrecisa() {
  const r = resumoPrecisa ? resumoPrecisa() : { valor: '…', linha: 'Carregando…', texto: true };
  escrever('bentoPrecisa', r.valor, r.linha, r.texto);
}

function faceDinheiro() {
  const barra = el('bentoDinheiroBarra');
  barra?.classList.add('hidden');
  if (cockpit === undefined) return escrever('bentoDinheiro', '…', 'Carregando…', true);
  if (!cockpit) return escrever('bentoDinheiro', '—', cockpitErro || 'Não foi possível calcular agora.', true);
  const f = cockpit.faturamento;
  const meta = f.metaCentavos
    ? pct(f.metaPct) + ' da meta do mês (' + centsToBRL(f.metaCentavos) + ')'
    : 'Faturamento do mês. Sem meta cadastrada.';
  escrever('bentoDinheiro', centsToBRL(f.realizadoCentavos), f.metaCentavos ? 'Faturamento do mês · ' + meta : meta);
  if (f.metaCentavos && Number.isFinite(f.metaPct) && barra) {
    el('bentoDinheiroBarraValor').style.width = Math.max(0, Math.min(100, f.metaPct)) + '%';
    barra.classList.remove('hidden');
  }
}

// Com o caixa por período em uso, a situação é a do caixa de agora, não a do dia.
function situacaoDaGaveta() {
  if (!gaveta || gaveta.situacao === 'nunca_aberto') return null;
  return gaveta.situacao === 'aberto' ? 'aberto por ' + (gaveta.abertoPor || 'alguém') : 'ficaram ' + centsToBRL(gaveta.ficaCentavos) + ' na gaveta';
}

function faceCaixa() {
  if (!caixaHoje) return escrever('bentoCaixa', '…', 'Carregando…', true);
  const n = caixaHoje.comandas || 0;
  const agora = situacaoDaGaveta();
  if (agora && typeof caixaHoje.totalBrutoCentavos !== 'number') return escrever('bentoCaixa', gaveta.situacao === 'aberto' ? 'Aberto' : 'Fechado', agora[0].toUpperCase() + agora.slice(1), true);
  if (agora) return escrever('bentoCaixa', centsToBRL(caixaHoje.totalBrutoCentavos || 0), (gaveta.situacao === 'aberto' ? '' : 'Fechado, ') + agora);
  const situacao = !caixaHoje.fechado ? 'caixa aberto' : caixaHoje.desatualizado ? 'mudou depois do fechamento' : 'caixa fechado';
  // Contagem cega (D-099): sem a gestão do caixa não vem o total; a face mostra a situação.
  if (typeof caixaHoje.totalBrutoCentavos !== 'number') {
    return escrever('bentoCaixa', caixaHoje.fechado ? 'Fechado' : 'Aberto', n ? plural(n, 'comanda', 'comandas') + ' · ' + situacao : 'Nenhuma comanda fechada hoje.', true);
  }
  if (!n) return escrever('bentoCaixa', centsToBRL(caixaHoje.totalBrutoCentavos || 0), 'Nenhuma comanda fechada hoje.');
  escrever('bentoCaixa', centsToBRL(caixaHoje.totalBrutoCentavos || 0), plural(n, 'comanda', 'comandas') + ' · ' + situacao);
}

// D-094: "Falta R$ W para a meta de hoje" na face do Caixa; sem meta (ou sem permissão) a face não muda.
function faceRitmo() {
  const n = el('bentoCaixaRitmo');
  if (!n) return;
  const texto = sessionPode('painel:financeiro') ? textoDaFace(ritmo) : null;
  n.textContent = texto || '';
  n.classList.toggle('hidden', !texto);
}

function diasDaSemana() {
  const caixa = el('bentoAgendaDias');
  if (!caixa) return;
  const porDia = cockpit && cockpit.ocupacao && temOcupacaoRealizada(cockpit.ocupacao) ? cockpit.ocupacao.porDia : null;
  caixa.replaceChildren();
  caixa.classList.toggle('hidden', !Array.isArray(porDia) || !porDia.length);
  if (!Array.isArray(porDia)) return;
  const dias = porDia.slice(1).concat(porDia.slice(0, 1)); // segunda primeiro, como no Cockpit
  const max = Math.max(100, ...dias.map(d => (Number.isFinite(d.ocupacaoRealizadaPct) ? d.ocupacaoRealizadaPct : 0)));
  for (const d of dias) {
    const barra = document.createElement('span');
    const v = Number.isFinite(d.ocupacaoRealizadaPct) ? d.ocupacaoRealizadaPct : 0;
    barra.style.height = Math.max(4, Math.round(v * 100 / max)) + '%';
    caixa.appendChild(barra);
  }
}

function faceAgenda() {
  diasDaSemana();
  const occ = state.insights && state.insights.occupancy;
  if (!occ && state.insights && state.insights.occupancyErro) return escrever('bentoAgenda', '—', 'Não foi possível carregar a ocupação agora.', true);
  if (!occ) return escrever('bentoAgenda', '…', 'Carregando…', true);
  if (!Object.hasOwn(occ, 'realizada') || !occ.realizada) return escrever('bentoAgenda', '—', atualizandoOcupacao, true);
  const r = resumoOcupacao(occ.realizada);
  const periodo = diaMes(occ.realizada.de) && diaMes(occ.realizada.ate) ? ' de ' + diaMes(occ.realizada.de) + ' a ' + diaMes(occ.realizada.ate) : '';
  const prevista = !occ.rangePrevisto ? ''
    : Number.isFinite(occ.ocupacaoPrevistaPct) ? ' · prevista ' + ocupacaoPctTxt(occ.ocupacaoPrevistaPct) : ' · prevista sem escala';
  escrever('bentoAgenda', r.valor, 'Ocupação realizada' + periodo + prevista, r.valor.length > 7);
}

function faceClientes() {
  const ret = state.insights && state.insights.retention;
  if (!ret && state.insights && state.insights.retentionErro) return escrever('bentoClientes', '—', 'Não foi possível carregar os clientes: ' + state.insights.retentionErro, true);
  if (!ret) return escrever('bentoClientes', '…', 'Carregando…', true);
  const n = Array.isArray(ret.quemChamar) ? ret.quemChamar.length : 0;
  const rebooking = Number.isFinite(Number(ret.rebookingRatePct)) && ret.rebookingRatePct !== null ? ' · rebooking ' + pct(Number(ret.rebookingRatePct).toFixed(1)) : '';
  if (!n) return escrever('bentoClientes', '0', 'Ninguém para chamar de volta agora' + rebooking + '.');
  escrever('bentoClientes', String(n), (n === 1 ? 'cliente para chamar de volta' : 'clientes para chamar de volta') + rebooking);
}

function faceEquipe() {
  if (cockpit === undefined) return escrever('bentoEquipe', '…', 'Carregando…', true);
  if (!cockpit) return escrever('bentoEquipe', '—', cockpitErro || 'Não foi possível calcular agora.', true);
  const equipe = cockpit.equipe || [];
  if (!equipe.length) return escrever('bentoEquipe', '0', 'Nenhum profissional ativo.');
  const comMeta = equipe.filter(e => e.metaPct !== null && e.metaPct !== undefined).length;
  escrever('bentoEquipe', String(equipe.length), (equipe.length === 1 ? 'profissional ativo' : 'profissionais ativos') + ' · ' + (comMeta ? comMeta + ' com meta' : 'sem meta cadastrada'));
}

function faceComandas() {
  if (!caixaHoje) return escrever('bentoComandas', 'Ver', 'Comandas fechadas e estorno.', true);
  const n = caixaHoje.comandas || 0;
  escrever('bentoComandas', String(n), (n === 1 ? 'comanda fechada hoje' : 'comandas fechadas hoje') + ' · estorno até 30 dias');
}

// ---- Raio-X (lente Financeiro) ----
// Só mostra o que /cockpit (mês do fim, empresa) e /painel/metricas (período, empresa) já devolvem.
// Sem o dado: "—" (nunca 0). Carregando: "…" (nunca o número do recorte anterior).
let metricas = null; // null = carregando; { erro: true } = falhou; { inicio, fim, dados }

function faceFonte() {
  const n = el('bentoDinheiroFonte');
  if (!n) return;
  const mostrar = lenteAtual === 'financeiro' && sessionPode('painel:financeiro') && !!cockpit;
  n.hidden = !mostrar;
  n.textContent = mostrar
    ? 'Empresa · comandas fechadas menos estornos · ' + mesPorExtenso(cockpit.mes) + (cockpit.mes === mesAtual() ? ' · parcial (até hoje)' : ' · mês completo')
    : '';
}

function faceMetrica(prefixo, campo, formatar, rotulo) {
  if (!metricas) return escrever(prefixo, '…', 'Carregando…', true);
  const { inicio, fim } = periodoPainel();
  if (metricas.erro || metricas.inicio !== inicio || metricas.fim !== fim) return escrever(prefixo, '—', 'Não foi possível calcular agora.', true);
  const v = metricas.dados[campo];
  const recorte = diaMes(inicio) + ' a ' + diaMes(fim) + ' · empresa' + (fim === todayStr() ? ' · parcial' : '');
  if (!Number.isFinite(v)) return escrever(prefixo, '—', 'Sem base · ' + recorte, true);
  escrever(prefixo, formatar(v), rotulo + ' · ' + recorte);
}

function facesDoMes() {
  const assinaturas = el('raioAssinaturas');
  if (assinaturas) assinaturas.hidden = !!cockpit && !cockpit.recorrencia;
  if (!cockpit) {
    const [valor, linha] = cockpit === undefined ? ['…', 'Carregando…'] : ['—', cockpitErro || 'Não foi possível calcular agora.'];
    escrever('raioComandas', valor, linha, true);
    escrever('raioAssinaturas', valor, linha, true);
    return;
  }
  const n = cockpit.faturamento.comandas;
  escrever('raioComandas', Number.isFinite(n) ? String(n) : '—', 'Comandas no mês · ' + mesPorExtenso(cockpit.mes) + ' · empresa');
  const r = cockpit.recorrencia;
  if (!r) return;
  // Assinatura é posição, não venda do mês: em mês encerrado não há número comprovado para mostrar.
  if (cockpit.mesEncerrado) return escrever('raioAssinaturas', '—', 'Só a posição atual: escolha o mês atual.', true);
  const mensal = Number.isFinite(r.mrrCentavos) ? ' · ' + centsToBRL(r.mrrCentavos) + ' por mês' : '';
  escrever('raioAssinaturas', Number.isFinite(r.ativos) ? String(r.ativos) : '—', 'Ativas · posição atual · empresa' + mensal);
}

// M28.2: apresentação somente dos contratos já carregados; sem novos requests ou recálculo financeiro.
// Posição atual e período histórico são diferentes. Lacuna vira —, jamais zero presumido.
export function montarRaioHibrido({ periodo, hoje, metricas, cockpit, cockpitDia, retention, retentionDia, online }) {
  const escopo = ' · empresa';
  const recorte = `${diaMes(periodo.inicio)} a ${diaMes(periodo.fim)}${escopo}`;
  const r = metricas?.dados?.raio_x;
  const valido = online && !metricas?.erro && metricas?.inicio === periodo.inicio && metricas?.fim === periodo.fim &&
    r?.escopo === 'empresa' && r.periodo?.inicio === periodo.inicio && r.periodo?.fim === periodo.fim;
  const card = (titulo, valor, linha, folha = null) => ({ titulo, valor: online ? valor : '—', linha: online ? linha : 'Sem conexão · dados não confirmados', folha });
  const leitura = (campo, rotulo, formatar) => {
    const i = valido ? r.indicadores?.[campo] : null;
    const base = i && ['parcial','completo'].includes(i.qualidade?.status) && Number.isFinite(i.valor) &&
      (campo.endsWith('_cents') ? Number.isSafeInteger(i.valor) : true);
    const qualidade = i?.qualidade?.status === 'completo' ? 'Completo' : 'Parcial';
    // Texto puro, renderizado exclusivamente por textContent (sem interpolação de HTML).
    return base ? [formatar(i.valor), [rotulo, recorte, 'M13', qualidade].join(' · ')]
      : ['—', [rotulo, recorte, 'sem base confirmada (M13)'].join(' · ')];
  };
  const mes = periodo.fim.slice(0, 7);
  const atual = mes === hoje.slice(0, 7) && cockpit?.mes === mes && cockpitDia === hoje;
  const clientes = retentionDia === hoje && Array.isArray(retention?.quemChamar) ? retention.quemChamar.length : null;
  const pessoas = atual && Array.isArray(cockpit.equipe) ? cockpit.equipe.length : null;
  const ativos = atual && !cockpit.mesEncerrado && Number.isSafeInteger(cockpit.recorrencia?.ativos) ? cockpit.recorrencia.ativos : null;
  return [
    card('Financeiro', ...leitura('faturamento_liquido_cents','Faturamento líquido',centsToBRL), 'folhaDinheiro'),
    card('Clientes', clientes === null ? '—' : String(clientes), clientes === null ? 'Sugestões · sem leitura atual confirmada' : `Sugestões para chamar · posição ${diaMes(hoje)} · retenção${escopo}`, 'folhaClientes'),
    card('Pessoas', pessoas === null ? '—' : String(pessoas), pessoas === null ? 'Equipe · sem posição atual confirmada; saldo não calculado' : `Profissionais · posição Cockpit ${mes}${escopo} · sem cálculo de saldo`, 'folhaEquipe'),
    card('Capacidade', ...leitura('ocupacao_pct','Intensidade realizada',pct), 'folhaAgenda'),
    card('Assinaturas', ativos === null ? '—' : String(ativos), ativos === null ? 'Ativas · sem posição atual confirmada' : `Ativas · posição ${diaMes(hoje)} · Cockpit${escopo}`, 'folhaDinheiro'),
    card('Estoque', '—', 'Inventário/giro · fonte ainda não comprovada')
  ];
}

let raioAntesOffline = null; // referências anteriores à queda; após reconectar exigimos uma leitura nova.

function limparHibrido() {
  const raiz = el('painelRaioX');
  raiz?.classList.remove('hibrido-ativo');
  el('painelRaioHibrido')?.remove();
}
const retencaoDoRaio = () => state.insights?.retentionSessao === state.session ? state.insights.retention : null;
function invalidarRaioAntesDaConexao() {
  raioAntesOffline = { metricas, cockpit, ret: retencaoDoRaio() };
}
function facesHibrido() {
  // Invalida mesmo se a prévia está desligada: ativá-la depois não torna a leitura antiga atual.
  if (navigator.onLine === false) invalidarRaioAntesDaConexao();
  const raiz = el('painelRaioX');
  if (!raiz || !podePreviaRaioX() || !lerPreferencias().raioHibrido) { limparHibrido(); return; }
  const hoje = hojeNoSalao();
  const ret = retencaoDoRaio();
  const dados = montarRaioHibrido({ periodo: periodoPainel(), hoje,
    metricas: raioAntesOffline?.metricas === metricas ? null : metricas,
    cockpit: raioAntesOffline?.cockpit === cockpit ? null : cockpit, cockpitDia,
    retention: raioAntesOffline?.ret === ret ? null : ret,
    retentionDia: state.insights?.retentionDia, online: navigator.onLine !== false });
  let prev = el('painelRaioHibrido');
  if (!prev) {
    prev = document.createElement('div'); prev.id = 'painelRaioHibrido'; prev.className = 'raio-hibrido';
    prev.setAttribute('role', 'group'); prev.setAttribute('aria-label','Prévia Raio-X por intenção');
    const nota = document.createElement('p'); nota.className='raio-previa-nota';
    nota.textContent = 'Prévia · cada indicador informa sua base e período. — = dado não confirmado.'; prev.appendChild(nota);
    for (const c of dados) {
      const n = document.createElement(c.folha ? 'button' : 'article'); n.className='raio-card'; n.dataset.raioIntento=c.titulo;
      if (c.folha) { n.type='button'; n.dataset.folha=c.folha; n.setAttribute('aria-haspopup','dialog'); n.setAttribute('aria-controls',c.folha); }
      for (const classe of ['bento-titulo','bento-valor','bento-linha']) { const span=document.createElement('span'); span.className=classe; n.appendChild(span); }
      prev.appendChild(n);
    }
    raiz.appendChild(prev);
  }
  raiz.classList.add('hibrido-ativo');
  const cards = [...prev.querySelectorAll('[data-raio-intento]')];
  dados.forEach((c,i) => {
    const n=cards[i]; n.querySelector('.bento-titulo').textContent=c.titulo;
    n.querySelector('.bento-valor').textContent=c.valor;
    n.querySelector('.bento-linha').textContent=c.linha;
  });
}

let sessaoDosNumeros = null; // outra pessoa no mesmo aparelho não herda os números da anterior

function facesRaioX() {
  faceFonte();
  if (!sessionPode('painel:financeiro')) {
    limparHibrido();
    el('painelRaioX')?.querySelectorAll('.bento-valor, .bento-linha').forEach(n => { n.textContent = ''; });
    return;
  }
  faceMetrica('raioTicket', 'ticket_medio_limpo_cents', centsToBRL, 'Por comanda');
  faceMetrica('raioOcupacao', 'ocupacao_pct', pct, 'Realizada');
  facesDoMes();
  facesHibrido();
}

export function renderFaces() {
  if (!el('painelBento')) return;
  facePrecisa(); faceAgenda(); faceClientes();
  if (sessionPode('painel:financeiro')) { faceDinheiro(); faceEquipe(); }
  if (visivel('bentoCaixa')) { faceCaixa(); faceRitmo(); }
  if (visivel('bentoComandas')) faceComandas();
  facesRaioX();
}

// Tab e Shift+Tab ficam dentro da folha de cima (o resto do app está inerte).
function prenderFoco(ev) {
  if (ev.key !== 'Tab' || document.querySelector('dialog[open]')) return;
  const topo = overlayDoTopo();
  if (!topo || !FOLHAS.includes(topo.id)) return;
  const focaveis = [...topo.querySelectorAll('button, input, select, textarea, a[href], summary')]
    .filter(n => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length);
  const primeiro = focaveis[0];
  const ultimo = focaveis.at(-1);
  const atual = document.activeElement;
  const fora = !focaveis.includes(atual);
  if (ev.shiftKey ? atual === primeiro || fora : atual === ultimo || !topo.contains(atual)) {
    ev.preventDefault();
    (ev.shiftKey ? ultimo : primeiro)?.focus();
  }
}

export function initPainelBento() {
  const grade = el('painelBento');
  if (!grade) return;
  let guardada = null;
  try { guardada = localStorage.getItem(CHAVE_LENTE); } catch { /* sem armazenamento */ }
  if (guardada && Object.hasOwn(LENTES, guardada)) lenteAtual = guardada;
  const barra = el('painelLentes');
  barra?.addEventListener('click', ev => {
    const aba = ev.target.closest('[role="tab"][data-lente]');
    if (aba && !aba.hidden) aplicarLente(aba.dataset.lente, { focar: true });
  });
  barra?.addEventListener('keydown', teclaDaLente);
  aplicarLente();
  grade.addEventListener('click', ev => {
    const cartao = ev.target.closest('.bento-card[data-folha], .raio-card[data-folha]');
    if (cartao) abrirFolha(cartao.dataset.folha, { manterLente: !!cartao.classList?.contains('raio-card') });
  });
  const observador = new MutationObserver(() => {
    if (algumaAberta()) return;
    el('appRoot').inert = false;
    const alvo = retorno;
    retorno = null;
    if (!semFoco && alvo && alvo.isConnected) alvo.focus({ preventScroll: true });
    semFoco = false;
  });
  for (const id of FOLHAS) {
    const folha = el(id);
    // Toque fora da caixa ou no ×: fecha. O Esc é do utils.js (fecha só a camada de cima).
    folha.addEventListener('click', ev => {
      if (ev.target === folha || ev.target.closest('[data-fechar-folha]')) fecharFolhas();
    });
    observador.observe(folha, { attributes: true, attributeFilter: ['class'] });
  }
  document.addEventListener('keydown', prenderFoco);
  onAuthContextChanged(() => { limparHibrido(); raioAntesOffline = null; cockpit = undefined; cockpitDia = null; metricas = null; });
  stateBus.addEventListener('painel:preferencias', facesRaioX);
  window.addEventListener('offline', facesHibrido);
  window.addEventListener('online', () => { invalidarRaioAntesDaConexao(); facesHibrido(); });
  stateBus.addEventListener('gaveta:status', ev => { gaveta = ev.detail; renderFaces(); });
  stateBus.addEventListener('caixa:status', ev => { caixaHoje = ev.detail; renderFaces(); });
  stateBus.addEventListener('ritmo:dados', ev => { ritmo = ev.detail || null; renderFaces(); });
  stateBus.addEventListener('metricas:dados', ev => { metricas = ev.detail; renderFaces(); });
  // Mudou o mês: o número do mês anterior sai da tela até o Cockpit novo chegar.
  stateBus.addEventListener('painel:periodo', () => {
    if (cockpit && cockpit.mes !== mesDoPainel()) { cockpit = undefined; cockpitDia = null; }
    renderFaces();
  });
  stateBus.addEventListener('cockpit:dados', ev => {
    cockpit = ev.detail && ev.detail.dados ? ev.detail.dados : null;
    cockpitDia = cockpit ? ev.detail.dia ?? null : null;
    cockpitErro = ev.detail && ev.detail.erro ? 'Não foi possível calcular agora.' : '';
    renderFaces();
  });
}
