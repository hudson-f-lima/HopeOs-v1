// Página de gestão de horários do cliente (meu-horario.html — D-038, D-115, D-118).
// Suporta 3 modos coesos com backend como fonte única da verdade:
//   1. Conta autenticada sem senha (/api/cliente/reservas): recupera integralmente reservas múltiplas,
//      multi-serviço, recorrências e histórico em qualquer aparelho.
//   2. Visitante com carteira local (/api/public/meu-agendamento/lote): preserva múltiplas reservas
//      independentes criadas no mesmo aparelho sem exigir login.
//   3. Link pessoal legado (#t=<código>): compatibilidade 100% preservada.
// Nada de innerHTML com dado da API: tudo entra por textContent.
import { apiBaseDaUrl, formatarCentavosBRL } from './api-base.js';
import { aplicarIdentidadePublica } from './brand-theme.js';
import {
  adicionarNaAgenda, baixarIcs, contatoSalaoGuardado, googleAgendaUrl,
  guardarContatoSalao, guardarSlugSalao, guardarUltimoLink, limparUltimoLink,
  prefereGoogleAgenda, slugSalaoGuardado, urlAgendar, urlDoLinkPessoal
} from './calendario-cliente.js';
import {
  listarTokensLocais, registrarReservaLocal, removerTokenLocal, removerTokensLocais,
  lerSaldoDaReserva, lotesDaReserva, urlMeusHorarios, urlReagendar
} from './cliente-carteira.js';
import {
  apiCliente, carregarConfigAuth, concluirCallbackAuth, iniciarDialogoConta,
  sessaoCliente, vincularCarteiraLocal
} from './cliente-auth.js';
import * as Push from './push-cliente.js';

const $ = id => document.getElementById(id);
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const estado = {
  api: null,
  slugParam: '',
  modo: 'token', // 'token' | 'conta'
  token: null,
  reservaId: null,
  dados: null,
  proximos: [],
  historico: [],
  abaLista: 'proximos',
  authConfig: null,
  contaDlg: null,
  dataEscolhida: null,
  horarioEscolhido: null,
  opcaoEscolhida: null,
  seq: 0,
  ocupado: false,
  toastTimer: null
};


const diaLongo = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const diaSemanaCurto = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' });
const dataValidade = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' });
const horaLocal = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
const MSG_CONEXAO = 'Não foi possível falar com o salão agora. Verifique sua conexão e tente de novo.';
const STATUS = {
  agendado: 'Agendado', confirmado: 'Confirmado', cancelado: 'Cancelado', remarcado: 'Remarcado',
  em_atendimento: 'Em atendimento', concluido: 'Concluído', falta: 'Não compareceu', outro: '—'
};
const FREQ_LABEL = { semanal: 'semanal', quinzenal: 'quinzenal', mensal: 'mensal' };

function utc(data) { const [y, m, d] = data.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
function somarDias(data, n) { const t = utc(data); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
function ddmm(data) { const [, m, d] = data.split('-'); return `${d}/${m}`; }
function mostrar(id, sim = true) { const n = $(id); if (n) n.hidden = !sim; }
function limpar(no) { while (no.firstChild) no.removeChild(no.firstChild); }
function aviso(texto, tipo = 'erro') {
  const a = $('aviso');
  a.dataset.tipo = tipo;
  a.textContent = texto || '';
  a.hidden = !texto;
  if (texto) a.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function toast(texto) {
  const t = $('toastCliente');
  if (!t || !texto) return;
  t.textContent = texto;
  t.hidden = false;
  clearTimeout(estado.toastTimer);
  estado.toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}
function focarPrincipal() {
  const m = $('appMain');
  if (m && typeof m.focus === 'function') m.focus({ preventScroll: true });
}
function temAuthHabilitada() {
  const p = estado.authConfig && estado.authConfig.providers;
  return Boolean(p && (p.google || p.apple || p.magicLink || p.otp));
}

async function resolverApi() {
  const override = apiBaseDaUrl(location); // só em host local (E2E/dev)
  if (override) return override;
  const res = await fetch('./config.json', { cache: 'no-store' });
  const cfg = await res.json();
  if (!cfg || !cfg.apiBase) throw new Error('config.json sem apiBase');
  return String(cfg.apiBase).replace(/\/+$/, '');
}

async function chamarPublico(acao, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(`${estado.api}/public/meu-agendamento${acao}`, {
      method: 'POST', credentials: 'omit', cache: 'no-store', signal: ctrl.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    let corpo = null;
    try { corpo = await res.json(); } catch { /* sem corpo JSON */ }
    return { status: res.status, corpo };
  } catch { return null; } finally { clearTimeout(timer); }
}

async function chamarAcaoReserva(acao, extra = {}) {
  if (estado.modo === 'conta' && estado.reservaId) {
    return apiCliente(estado.api, `/reservas/${encodeURIComponent(estado.reservaId)}${acao}`, {
      method: 'POST',
      body: extra
    });
  }
  return chamarPublico(acao, { token: estado.token, ...extra });
}

const mensagemDe = r => (r && r.corpo && r.corpo.error && r.corpo.error.message) || 'Não foi possível concluir agora. Tente de novo.';

function slugAtual() {
  return (estado.dados && estado.dados.salao && estado.dados.salao.slug) ||
    estado.slugParam || slugSalaoGuardado() || '';
}

function linkInvalido(tokenFalhou = estado.token) {
  if (tokenFalhou) {
    removerTokenLocal(tokenFalhou);
    if (Push.tokenGuardado() === tokenFalhou) Push.esquecerToken();
  } else {
    Push.esquecerToken();
  }
  limparUltimoLink();
  mostrar('carregando', false);
  mostrar('secListaReservas', false);
  mostrar('secHorario', false);
  mostrar('secRemarcar', false);
  $('nomeSalao').textContent = 'Meus horários';
  const slug = slugAtual();
  mostrar('btnAgendarDeInvalido', Boolean(slug));
  mostrar('btnRecuperarConta', !sessaoCliente() && temAuthHabilitada());
  mostrar('invalido');
}

function totalLista() {
  return estado.proximos.length + estado.historico.length;
}

function renderListaReservas() {
  ocultarSaldo();
  mostrar('carregando', false);
  mostrar('invalido', false);
  mostrar('secHorario', false);
  mostrar('secRemarcar', false);

  const s = sessaoCliente();
  mostrar('bannerEntrarLista', !s && temAuthHabilitada());

  const primeiroItem = estado.proximos[0] || estado.historico[0] || null;
  const nomePrimeiro = primeiroItem?.salao?.nome || contatoSalaoGuardado().nome;
  if (primeiroItem?.identidade) {
    aplicarIdentidadePublica({
      apiBase: estado.api,
      slug: primeiroItem.salao?.slug || slugAtual(),
      identidade: primeiroItem.identidade,
      logoEl: $('logoSalao'),
      nomeSalao: nomePrimeiro || ''
    });
  }
  $('nomeSalao').textContent = nomePrimeiro || 'Meus horários';
  document.title = `Meus horários${nomePrimeiro ? ` — ${nomePrimeiro}` : ''}`;

  const tabP = $('tabProximos');
  const tabH = $('tabHistorico');
  tabP.textContent = `Próximos (${estado.proximos.length})`;
  tabH.textContent = `Histórico (${estado.historico.length})`;
  tabP.setAttribute('aria-pressed', String(estado.abaLista === 'proximos'));
  tabH.setAttribute('aria-pressed', String(estado.abaLista === 'historico'));

  const itens = estado.abaLista === 'proximos' ? estado.proximos : estado.historico;
  const cont = $('listaReservas');
  limpar(cont);
  mostrar('listaReservasVazia', itens.length === 0);

  itens.forEach((item, idx) => {
    const a = item.agendamento;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `reserva-card${estado.abaLista === 'proximos' && idx === 0 ? ' destaque' : ''}`;
    card.dataset.reservaKey = item.id || item.token || String(idx);

    const topo = document.createElement('div');
    topo.className = 'reserva-card-topo';
    const eyebrow = document.createElement('span');
    eyebrow.className = 'reserva-eyebrow';
    eyebrow.textContent = estado.abaLista === 'proximos' && idx === 0 ? 'Próximo atendimento' : (item.salao?.nome || 'Atendimento');
    const st = document.createElement('span');
    st.className = 'status';
    st.dataset.status = a.status;
    st.textContent = STATUS[a.status] || STATUS.outro;
    topo.append(eyebrow, st);

    const titulo = document.createElement('p');
    titulo.className = 'reserva-card-titulo';
    titulo.textContent = a.servico;

    const meta = document.createElement('p');
    meta.className = 'reserva-card-meta';
    meta.textContent = `${diaLongo.format(utc(a.data))}, às ${a.horario} (${a.duracaoMin} min)${a.profissional ? ` · ${a.profissional}` : ''}`;

    const chips = document.createElement('div');
    chips.className = 'reserva-chips';
    if (Array.isArray(item.etapas) && item.etapas.length > 1) {
      const c = document.createElement('span');
      c.className = 'reserva-chip';
      c.textContent = `${item.etapas.length} serviços`;
      chips.append(c);
    }
    if (item.serie) {
      const c = document.createElement('span');
      c.className = 'reserva-chip';
      c.textContent = item.serie.total ? `Recorrência ${item.serie.sequencia}/${item.serie.total}` : `Recorrência #${item.serie.sequencia}`;
      chips.append(c);
    }
    if (a.precoCentavos !== null && a.precoCentavos !== undefined) {
      const c = document.createElement('span');
      c.className = 'reserva-chip';
      c.textContent = formatarCentavosBRL(a.precoCentavos);
      chips.append(c);
    }

    card.append(topo, titulo, meta);
    if (chips.childNodes.length) card.append(chips);
    card.addEventListener('click', () => {
      aviso('');
      if (item.id && sessaoCliente()) {
        estado.modo = 'conta';
        estado.reservaId = item.id;
        estado.token = item.token || null;
      } else if (item.token) {
        estado.modo = 'token';
        estado.token = item.token;
        estado.reservaId = null;
      }
      renderDetalhe(item);
    });
    cont.append(card);
  });

  mostrar('btnNovoDaLista', Boolean(slugAtual()));
  mostrar('secListaReservas', true);
  focarPrincipal();
}

let versaoSaldo = 0;
function ocultarSaldo() {
  versaoSaldo++;
  mostrar('minhaCarteira', false);
  $('saldoCashback').textContent = '';
  $('saldoLivre').textContent = '';
  $('lotesCashback').replaceChildren();
  mostrar('lotesCashbackBox', false);
}

// Um item por lote: data de validade e valor; até 7 dias ganha o aviso em texto ("vence em N dias"),
// não só cor. Montado com textContent (CSP, nada de HTML vindo da API).
function mostrarLotes(saldo) {
  const lotes = lotesDaReserva(saldo);
  const lista = $('lotesCashback');
  lista.replaceChildren(...lotes.map(l => {
    const li = document.createElement('li');
    const perto = l.dias <= 7;
    if (perto) li.className = 'lote-perto';
    const quando = document.createElement('span');
    quando.textContent = 'Vence em ' + dataValidade.format(new Date(l.expira))
      + (perto ? (l.dias === 1 ? ' · falta 1 dia' : ' · faltam ' + l.dias + ' dias') : '');
    const valor = document.createElement('strong');
    valor.textContent = formatarCentavosBRL(l.valorCentavos);
    li.append(quando, valor);
    return li;
  }));
  mostrar('lotesCashbackBox', lotes.length > 0);
}
async function mostrarSaldoReserva() {
  ocultarSaldo();
  const conta = sessaoCliente()?.user?.id;
  if (!conta || estado.modo !== 'conta' || !estado.reservaId) return;
  const versao = versaoSaldo;
  mostrar('minhaCarteira');
  mostrar('saldosReserva', false);
  mostrar('saldoMensagem');
  $('saldoMensagem').textContent = 'Consultando saldo…';
  const r = await apiCliente(estado.api, '/reservas/' + encodeURIComponent(estado.reservaId) + '/carteira');
  const saldo = lerSaldoDaReserva(r);
  if (versao !== versaoSaldo) return;
  if (conta !== sessaoCliente()?.user?.id || r?.status === 403 || r?.status === 404) return ocultarSaldo();
  if (!saldo) {
    $('saldoMensagem').textContent = 'Saldo indisponível no momento.';
    return;
  }
  mostrar('saldoMensagem', false);
  mostrar('saldosReserva');
  $('saldoCashback').textContent = formatarCentavosBRL(saldo.cashback_expiring);
  $('saldoLivre').textContent = formatarCentavosBRL(saldo.free_credit_non_expiring);
  mostrarLotes(saldo);
  mostrar('minhaCarteira');
}

function politicaDoSinal(d) {
  const status = d.agendamento?.deposit_status ?? d.deposit_status;
  if (!status || status === 'none') return '';
  if (status === 'late_payment_credited' || status === 'refunded_on_time') return 'Sinal convertido em crédito sem expiração.';
  if (status === 'forfeited') return 'Sinal retido.';
  if (status === 'applied_to_order') return 'Sinal aplicado na comanda.';
  if (status === 'pending') return 'Sinal pendente.';
  if (status !== 'paid') return '';
  const limite = Date.parse(d.prazo?.free_cancel_until);
  const valor = formatarCentavosBRL(d.agendamento?.deposit_amount_required_cents);
  const pago = valor === '—' ? 'Sinal pago.' : 'Sinal de ' + valor + ' pago.';
  if (!Number.isFinite(limite)) return pago;
  if (Date.now() > limite) return pago + ' Prazo de cancelamento gratuito encerrado.';
  return pago + ' Cancelamento gratuito até ' + horaLocal.format(new Date(limite)) + '.';
}
let timerCutoff;
function mostrarPolitica(d) {
  clearTimeout(timerCutoff);
  $('cutoffSinal').textContent = politicaDoSinal(d);
  mostrar('cutoffSinal', Boolean($('cutoffSinal').textContent));
  const restante = Date.parse(d.prazo?.free_cancel_until) - Date.now();
  if (restante >= 0 && $('cutoffSinal').textContent) {
    timerCutoff = setTimeout(() => mostrarPolitica(d), Math.min(restante + 1, 2147483647));
  }
}
function renderDetalhe(d) {
  mostrarSaldoReserva();
  mostrarPolitica(d);
  estado.dados = d;
  if (d.salao && d.salao.slug) guardarSlugSalao(d.salao.slug);
  if (d.salao) guardarContatoSalao({ nome: d.salao.nome || '', whatsapp: d.salao.whatsapp || '' });
  if (estado.token && TOKEN_RE.test(estado.token)) {
    guardarUltimoLink(estado.token);
    registrarReservaLocal({
      token: estado.token,
      slug: d.salao?.slug || estado.slugParam || '',
      salaoNome: d.salao?.nome || '',
      data: d.agendamento?.data || '',
      horario: d.agendamento?.horario || '',
      servico: d.agendamento?.servico || ''
    });
  }

  const a = d.agendamento;
  if (d.identidade) {
    aplicarIdentidadePublica({
      apiBase: estado.api,
      slug: d.salao?.slug || slugAtual(),
      identidade: d.identidade,
      logoEl: $('logoSalao'),
      nomeSalao: d.salao?.nome || ''
    });
  }
  $('nomeSalao').textContent = d.salao.nome || 'Meu horário';
  document.title = `Meu horário — ${d.salao.nome || 'salão'}`;
  $('status').textContent = STATUS[a.status] || STATUS.outro;
  $('status').dataset.status = a.status;
  $('quando').textContent = `${diaLongo.format(utc(a.data))}, às ${a.horario} (${a.duracaoMin} min)`;
  $('oque').textContent = `${a.servico}${a.profissional ? ` com ${a.profissional}` : ''}`;
  mostrar('preco', a.precoCentavos !== null && a.precoCentavos !== undefined);
  if (a.precoCentavos !== null && a.precoCentavos !== undefined) $('preco').textContent = formatarCentavosBRL(a.precoCentavos);

  if (d.serie) {
    const freq = FREQ_LABEL[d.serie.frequencia] ? ` · ${FREQ_LABEL[d.serie.frequencia]}` : '';
    $('serieInfo').textContent = d.serie.total
      ? `Atendimento recorrente (${d.serie.sequencia} de ${d.serie.total}${freq})`
      : `Atendimento recorrente (#${d.serie.sequencia}${freq})`;
    mostrar('serieInfo', true);
  } else {
    mostrar('serieInfo', false);
  }

  const etapasEl = $('etapasLista');
  limpar(etapasEl);
  if (Array.isArray(d.etapas) && d.etapas.length > 1) {
    for (const e of d.etapas) {
      const li = document.createElement('li');
      const pr = e.precoCentavos !== null && e.precoCentavos !== undefined ? ` · ${formatarCentavosBRL(e.precoCentavos)}` : '';
      li.textContent = `${e.horario}–${e.fim} · ${e.servico}${e.profissional ? ` com ${e.profissional}` : ''}${pr}`;
      etapasEl.append(li);
    }
    mostrar('etapasLista');
  } else {
    mostrar('etapasLista', false);
  }

  const ativo = ['agendado', 'confirmado'].includes(a.status);
  $('prazo').textContent = !ativo ? ''
    : a.deposit_status && a.deposit_status !== 'none' ? 'Para alterar ou cancelar uma reserva com sinal, fale com o salão.'
    : d.pode.cancelar || d.pode.remarcar
      ? `Pelo link, você pode mudar até ${horaLocal.format(new Date(d.prazo.limiteIso))}. Depois disso, fale com o salão.`
      : 'O prazo para mudar pelo link terminou. Para mudar, fale com o salão.';
  mostrar('btnConfirmar', d.pode.confirmar);
  mostrar('btnCancelar', d.pode.cancelar);
  mostrar('btnRemarcar', d.pode.remarcar);

  const ehAndroid = prefereGoogleAgenda();
  const linkCal = estado.token ? urlDoLinkPessoal(estado.token) : location.href;
  mostrar('blocoAgenda', ativo);
  mostrar('btnIcs', ativo);
  mostrar('btnIcsAlt', ativo && ehAndroid);
  mostrar('linkGoogle', ativo && !ehAndroid);
  if (ativo) $('linkGoogle').href = googleAgendaUrl(d.calendario, linkCal);
  atualizarPush(d, ativo);
  mostrar('linkSalao', !!d.salao.whatsapp);
  if (d.salao.whatsapp) $('linkSalao').href = `https://wa.me/${encodeURIComponent(d.salao.whatsapp)}`;

  // Rebooking (fora de #secHorario .acoes para manter #secHorario .acoes button:not([hidden]) === 0 quando cancelado)
  const rebookUrl = !ativo && d.rebooking?.disponivel
    ? urlReagendar(d.rebooking.slug, d.rebooking.servicoIds)
    : (!ativo && slugAtual() ? urlAgendar(slugAtual()) : '');
  if (rebookUrl) {
    $('linkReagendar').href = rebookUrl;
    mostrar('blocoPosAtendimento', true);
  } else {
    mostrar('blocoPosAtendimento', false);
  }

  const mostrarVoltarLista = Boolean(sessaoCliente() || totalLista() > 1);
  if (mostrarVoltarLista) {
    $('btnVoltarLista').textContent = totalLista() > 1 ? `← Ver todos os meus horários (${totalLista()})` : '← Ver meus horários';
  }
  mostrar('btnVoltarLista', mostrarVoltarLista);

  mostrar('carregando', false);
  mostrar('invalido', false);
  mostrar('secListaReservas', false);
  mostrar('secRemarcar', false);
  mostrar('secHorario', true);
  focarPrincipal();
}

async function carregarReservasDaConta(silencioso = false) {
  if (!sessaoCliente()) return false;
  const r = await apiCliente(estado.api, '/reservas');
  if (!r || r.status !== 200 || !r.corpo?.ok) {
    if (!silencioso && !r) aviso(MSG_CONEXAO);
    return false;
  }
  estado.proximos = r.corpo.data.proximos || [];
  estado.historico = r.corpo.data.historico || [];
  return true;
}

async function carregarCarteiraVisitante(extras = []) {
  const tokens = listarTokensLocais(extras);
  if (!tokens.length) {
    estado.proximos = [];
    estado.historico = [];
    return false;
  }
  const r = await chamarPublico('/lote', { tokens });
  if (!r || r.status !== 200 || !r.corpo?.ok) return false;
  const invalidos = r.corpo.data.invalidos || [];
  if (invalidos.length) removerTokensLocais(invalidos);
  const itens = r.corpo.data.itens || [];
  const agoraMs = Date.now();
  estado.proximos = [];
  estado.historico = [];
  for (const item of itens) {
    const ativo = ['agendado', 'confirmado', 'em_atendimento'].includes(item.agendamento.status) && Date.parse(item.calendario.fimIso) > agoraMs;
    if (ativo) estado.proximos.push(item);
    else estado.historico.push(item);
  }
  estado.historico.sort((a, b) => `${b.agendamento.data} ${b.agendamento.horario}`.localeCompare(`${a.agendamento.data} ${a.agendamento.horario}`));
  return itens.length > 0;
}

async function sincronizarListaEmSegundoPlano() {
  if (sessaoCliente()) await carregarReservasDaConta(true);
  else await carregarCarteiraVisitante(estado.token ? [estado.token] : []);
  if (!$('secHorario').hidden && (sessaoCliente() || totalLista() > 1)) {
    $('btnVoltarLista').textContent = totalLista() > 1 ? `← Ver todos os meus horários (${totalLista()})` : '← Ver meus horários';
    mostrar('btnVoltarLista', true);
  }
}

async function acao(nome, botao, confirmarTexto) {
  if (estado.ocupado) return;
  if (confirmarTexto && !window.confirm(confirmarTexto)) return;
  estado.ocupado = true;
  botao.disabled = true;
  aviso('');
  const r = await chamarAcaoReserva(nome);
  estado.ocupado = false;
  botao.disabled = false;
  if (!r) return aviso(MSG_CONEXAO);
  if (r.status === 404 && estado.modo === 'token') return linkInvalido();
  if (r.status === 401 && estado.modo === 'conta') {
    aviso('Sua sessão expirou. Entre novamente para continuar.');
    return estado.contaDlg?.abrir();
  }
  if (r.status !== 200) {
    aviso(mensagemDe(r));
    return recarregarAtual();
  }
  renderDetalhe(r.corpo.data);
  await sincronizarListaEmSegundoPlano();
  aviso(nome === '/cancelar' ? 'Horário cancelado.' : nome === '/confirmar' ? 'Presença confirmada. Até lá!' : '', 'ok');
}

async function recarregarAtual() {
  if (estado.modo === 'conta') {
    const ok = await carregarReservasDaConta();
    if (!ok) return;
    const alvo = [...estado.proximos, ...estado.historico].find(x => x.id === estado.reservaId);
    if (alvo) renderDetalhe(alvo);
    else renderListaReservas();
    return;
  }
  const r = await chamarPublico('', { token: estado.token });
  if (!r) return aviso(MSG_CONEXAO);
  if (r.status === 404) return linkInvalido();
  if (r.status !== 200) return aviso(mensagemDe(r));
  renderDetalhe(r.corpo.data);
}

// --- Remarcar ----------------------------------------------------------------
async function abrirRemarcar() {
  aviso('');
  estado.horarioEscolhido = null;
  estado.opcaoEscolhida = null;
  mostrar('remarcarResumo', false);
  $('btnConfirmarRemarcacao').disabled = true;
  const restantes = estado.dados.remarcacoesRestantes;
  $('remarcacoesRestantes').textContent = `Você ainda pode remarcar pelo link ${restantes} ${restantes === 1 ? 'vez' : 'vezes'}.`;
  mostrar('secHorario', false);
  mostrar('secRemarcar');
  await carregarHorarios(estado.dados.agendamento.data, true);
}

function renderDias(primeiroDia, ultimoDia) {
  const lista = $('listaDias');
  limpar(lista);
  for (let d = primeiroDia; d <= ultimoDia; d = somarDias(d, 1)) {
    const data = d;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dia'; b.setAttribute('role', 'listitem'); b.dataset.dia = data;
    b.setAttribute('aria-pressed', String(data === estado.dataEscolhida));
    const s = document.createElement('small'); s.textContent = diaSemanaCurto.format(utc(data)).replace('.', '');
    const f = document.createElement('strong'); f.textContent = ddmm(data);
    b.append(s, f);
    b.addEventListener('click', () => carregarHorarios(data));
    lista.append(b);
  }
}

async function carregarHorarios(data, desenharDias = false) {
  const seq = ++estado.seq;
  estado.dataEscolhida = data;
  estado.horarioEscolhido = null;
  estado.opcaoEscolhida = null;
  mostrar('remarcarResumo', false);
  $('btnConfirmarRemarcacao').disabled = true;
  for (const b of $('listaDias').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.dia === data));
  limpar($('listaHorarios'));
  mostrar('horariosVazio', false);
  mostrar('horariosCarregando');
  const r = await chamarAcaoReserva('/horarios', { data });
  if (seq !== estado.seq) return;
  mostrar('horariosCarregando', false);
  if (!r) return aviso(MSG_CONEXAO);
  if (r.status === 404 && estado.modo === 'token') return linkInvalido();
  if (r.status !== 200) { aviso(mensagemDe(r)); return recarregarAtual(); }
  const d = r.corpo.data;
  if (desenharDias) renderDias(d.primeiroDia, d.ultimoDia);
  if (!d.slots.length) { mostrar('horariosVazio'); return; }
  const opcoes = new Map((d.opcoes || []).map(o => [o.inicio, o]));
  for (const h of d.slots) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'horario'; b.dataset.horario = h; b.textContent = h; b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      estado.horarioEscolhido = h;
      estado.opcaoEscolhida = opcoes.get(h) || null;
      for (const x of $('listaHorarios').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
      if (estado.opcaoEscolhida && estado.opcaoEscolhida.etapas && estado.opcaoEscolhida.etapas.length > 1) {
        const op = estado.opcaoEscolhida;
        $('remarcarResumo').textContent = `Nova visita: ${diaLongo.format(utc(data))}, das ${op.inicio} às ${op.fim} (${op.duracaoTotalMin} min) — ${op.etapas.map(e => `${e.servicoNome} (${e.horario})`).join(' + ')}.`;
        mostrar('remarcarResumo');
      } else {
        mostrar('remarcarResumo', false);
      }
      $('btnConfirmarRemarcacao').disabled = false;
    });
    $('listaHorarios').append(b);
  }
}

async function confirmarRemarcacao() {
  if (estado.ocupado || !estado.horarioEscolhido) return;
  estado.ocupado = true;
  $('btnConfirmarRemarcacao').disabled = true;
  aviso('');
  const extra = { data: estado.dataEscolhida, horario: estado.horarioEscolhido };
  if (estado.opcaoEscolhida && estado.opcaoEscolhida.versaoOferta) {
    extra.versaoOferta = estado.opcaoEscolhida.versaoOferta;
  }
  const r = await chamarAcaoReserva('/remarcar', extra);
  estado.ocupado = false;
  if (!r) { $('btnConfirmarRemarcacao').disabled = false; return aviso(MSG_CONEXAO); }
  if (r.status === 404 && estado.modo === 'token') return linkInvalido();
  if (r.status !== 200) {
    aviso(mensagemDe(r));
    if (r.status === 409 || (r.corpo && r.corpo.error && r.corpo.error.code === 'HORARIO_INDISPONIVEL')) return carregarHorarios(estado.dataEscolhida);
    return recarregarAtual();
  }
  if (r.corpo.data && r.corpo.data.id) estado.reservaId = r.corpo.data.id;
  renderDetalhe(r.corpo.data);
  await sincronizarListaEmSegundoPlano();
  aviso('Horário remarcado. Se você adicionou à agenda do celular, adicione de novo.', 'ok');
}

// --- Lembrete por notificação (C5) -------------------------------------------
async function atualizarPush(d, ativo) {
  const botao = $('btnPush');
  const dica = $('pushDica');
  mostrar('btnPush', false); mostrar('pushDica', false);
  if (!ativo || !d.push || !d.push.disponivel) return;
  if (Push.ehIphoneForaDaTela() && !Push.suportado()) {
    dica.textContent = 'Para receber lembrete por notificação no iPhone: toque em Compartilhar, depois em "Adicionar à Tela de Início", e abra o horário por lá.';
    mostrar('pushDica');
    return;
  }
  if (!Push.suportado()) return;
  let ligado = false;
  try { ligado = Boolean(await Push.assinaturaAtual()); } catch { ligado = false; }
  botao.textContent = ligado ? 'Desativar lembrete por notificação' : 'Receber lembrete por notificação';
  botao.dataset.ligado = ligado ? '1' : '0';
  mostrar('btnPush');
}

async function alternarPush() {
  if (estado.ocupado || !estado.dados) return;
  estado.ocupado = true;
  const botao = $('btnPush');
  botao.disabled = true;
  aviso('');
  try {
    if (botao.dataset.ligado === '1') {
      const endpoint = await Push.desativar();
      if (endpoint) await chamarAcaoReserva('/push', { acao: 'cancelar', endpoint });
      Push.esquecerToken();
      aviso('Lembretes por notificação desativados.', 'ok');
    } else {
      const assinatura = await Push.ativar(estado.dados.push.chavePublica);
      const r = await chamarAcaoReserva('/push', { acao: 'assinar', assinatura });
      if (!r || r.status !== 200) throw new Error(mensagemDe(r));
      if (estado.token) Push.guardarToken(estado.token);
      aviso('Pronto! Você recebe um aviso 1 dia antes e 2 horas antes do horário.', 'ok');
    }
  } catch (err) {
    aviso(err && err.message === 'PERMISSAO_NEGADA' ? 'As notificações estão bloqueadas neste aparelho. Libere nas configurações do navegador para receber os lembretes.' : ((err && err.message) || MSG_CONEXAO));
  } finally {
    estado.ocupado = false;
    botao.disabled = false;
    if (estado.dados) atualizarPush(estado.dados, true);
  }
}

function abrirFolhaSalao() {
  const dlg = $('dlgSalao');
  if (!dlg) return;
  const salao = (estado.dados && estado.dados.salao) || (estado.proximos[0] && estado.proximos[0].salao) || {};
  const salvo = contatoSalaoGuardado();
  const nome = salao.nome || salvo.nome || 'Salão';
  const zap = salao.whatsapp || salvo.whatsapp || '';
  $('dlgSalaoTitulo').textContent = nome;
  const lista = $('dlgSalaoLista');
  limpar(lista);
  const itens = [];
  if (estado.dados && estado.dados.calendario && estado.dados.calendario.local) {
    itens.push(`Endereço: ${estado.dados.calendario.local}`);
  }
  const prazoTxt = ($('prazo') && $('prazo').textContent || '').trim();
  if (prazoTxt) itens.push(prazoTxt);
  if (!itens.length) itens.push(zap ? 'Use o botão abaixo para falar direto com o salão.' : 'Fale com o salão pelo canal em que recebeu este link.');
  for (const texto of itens) {
    const li = document.createElement('li');
    li.textContent = texto;
    lista.append(li);
  }
  const btnZap = $('dlgSalaoWhatsapp');
  if (zap) { btnZap.href = `https://wa.me/${encodeURIComponent(zap)}`; mostrar('dlgSalaoWhatsapp', true); }
  else { btnZap.removeAttribute('href'); mostrar('dlgSalaoWhatsapp', false); }
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}

function fecharFolhaSalao() {
  const dlg = $('dlgSalao');
  if (!dlg) return;
  if (typeof dlg.close === 'function' && dlg.open) dlg.close();
  else dlg.removeAttribute('open');
}

function irParaAgendar() {
  const destino = urlAgendar(slugAtual());
  if (destino) { location.href = destino; return; }
  aviso('Para marcar um novo horário, peça o link de agendamento ou fale com o salão.');
}

async function recarregarVisaoCompleta(tokenHash = '') {
  ocultarSaldo();
  if (sessaoCliente()) {
    await vincularCarteiraLocal(estado.api, TOKEN_RE.test(tokenHash) ? [tokenHash] : []);
    const ok = await carregarReservasDaConta();
    if (ok) {
      if (TOKEN_RE.test(tokenHash)) {
        const rTok = await chamarPublico('', { token: tokenHash });
        if (rTok && rTok.status === 200 && rTok.corpo?.ok) {
          const itemConta = [...estado.proximos, ...estado.historico].find(x =>
            x.agendamento.data === rTok.corpo.data.agendamento.data &&
            x.agendamento.horario === rTok.corpo.data.agendamento.horario &&
            x.agendamento.servico === rTok.corpo.data.agendamento.servico
          );
          if (itemConta) {
            estado.modo = 'conta';
            estado.reservaId = itemConta.id;
            estado.token = tokenHash;
            return renderDetalhe(itemConta);
          }
        }
      }
      if (!estado.proximos.length && estado.historico.length) estado.abaLista = 'historico';
      else estado.abaLista = 'proximos';
      return renderListaReservas();
    }
  }

  // Sem sessão autenticada: se veio #t= explícito e inválido, mostra #invalido (compatibilidade E2E)
  const hashRaw = new URLSearchParams(location.hash.slice(1)).get('t');
  if (hashRaw !== null && !TOKEN_RE.test(hashRaw)) return linkInvalido('');

  const tokenDireto = (TOKEN_RE.test(tokenHash) ? tokenHash : '') || Push.tokenGuardado();
  if (TOKEN_RE.test(tokenDireto)) {
    estado.modo = 'token';
    estado.token = tokenDireto;
    estado.reservaId = null;
    const r = await chamarPublico('', { token: tokenDireto });
    if (!r) { mostrar('carregando', false); return aviso(MSG_CONEXAO); }
    if (r.status === 404) {
      // Se era um link explícito expirado, mostra #invalido; se veio só de push/storage, tenta a carteira local.
      removerTokenLocal(tokenDireto);
      if (Push.tokenGuardado() === tokenDireto) Push.esquecerToken();
      if (hashRaw !== null) return linkInvalido(tokenDireto);
    } else if (r.status !== 200) {
      mostrar('carregando', false);
      return aviso(mensagemDe(r));
    } else {
      renderDetalhe(r.corpo.data);
      sincronizarListaEmSegundoPlano();
      return;
    }
  }

  // Tenta recuperar múltiplas reservas da carteira local do aparelho (guest-first)
  const temCarteira = await carregarCarteiraVisitante();
  if (temCarteira) {
    if (!estado.proximos.length && estado.historico.length) estado.abaLista = 'historico';
    else estado.abaLista = 'proximos';
    return renderListaReservas();
  }

  linkInvalido('');
}

function atualizarConexao() {
  mostrar('offlineBar', navigator.onLine === false);
}

async function iniciar() {
  window.addEventListener('online', atualizarConexao);
  window.addEventListener('offline', atualizarConexao);
  atualizarConexao();
  window.addEventListener('hashchange', () => location.reload());

  const params = new URLSearchParams(location.search);
  estado.slugParam = (params.get('s') || '').trim().toLowerCase();
  if (/^[a-z0-9-]{3,60}$/.test(estado.slugParam)) guardarSlugSalao(estado.slugParam);

  $('btnConfirmar').addEventListener('click', ev => acao('/confirmar', ev.currentTarget));
  $('btnCancelar').addEventListener('click', ev => {
    const politica = politicaDoSinal(estado.dados);
    acao('/cancelar', ev.currentTarget, ['Cancelar este horário?', politica].filter(Boolean).join(' '));
  });
  $('btnRemarcar').addEventListener('click', abrirRemarcar);
  $('btnVoltar').addEventListener('click', () => { mostrar('secRemarcar', false); mostrar('secHorario'); aviso(''); });
  $('btnConfirmarRemarcacao').addEventListener('click', confirmarRemarcacao);
  $('btnPush').addEventListener('click', alternarPush);
  $('btnIcs').addEventListener('click', () => { if (estado.dados) adicionarNaAgenda(estado.dados.calendario, estado.token ? urlDoLinkPessoal(estado.token) : location.href); });
  $('btnIcsAlt').addEventListener('click', () => { if (estado.dados) baixarIcs(estado.dados.calendario, estado.token ? urlDoLinkPessoal(estado.token) : location.href); });

  $('btnVoltarLista')?.addEventListener('click', () => { aviso(''); renderListaReservas(); });
  $('tabProximos')?.addEventListener('click', () => { estado.abaLista = 'proximos'; renderListaReservas(); });
  $('tabHistorico')?.addEventListener('click', () => { estado.abaLista = 'historico'; renderListaReservas(); });
  $('btnNovoDaLista')?.addEventListener('click', irParaAgendar);
  $('btnAgendarDeInvalido')?.addEventListener('click', irParaAgendar);

  $('navAgendar').addEventListener('click', irParaAgendar);
  $('navMeuHorario').addEventListener('click', () => {
    if (!$('secRemarcar').hidden) { mostrar('secRemarcar', false); mostrar('secHorario'); aviso(''); }
    else if (sessaoCliente() || totalLista() > 1) { aviso(''); renderListaReservas(); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('navSalao').addEventListener('click', abrirFolhaSalao);
  $('dlgSalaoFechar').addEventListener('click', fecharFolhaSalao);
  $('dlgSalao').addEventListener('click', ev => { if (ev.target === ev.currentTarget) fecharFolhaSalao(); });

  try { estado.api = await resolverApi(); } catch { mostrar('carregando', false); return aviso(MSG_CONEXAO); }

  const tokenHash = new URLSearchParams(location.hash.slice(1)).get('t') || '';
  estado.contaDlg = iniciarDialogoConta({
    dlg: $('dlgConta'),
    getApi: () => estado.api,
    getRedirectTo: () => urlMeusHorarios(slugAtual()),
    getTokensExtras: () => (TOKEN_RE.test(tokenHash) ? [tokenHash] : (estado.token ? [estado.token] : [])),
    onAuthChange: async () => {
      aviso('');
      await recarregarVisaoCompleta(tokenHash);
    },
    onToast: toast
  });
  $('navConta')?.addEventListener('click', () => estado.contaDlg.abrir());
  $('btnEntrarBanner')?.addEventListener('click', () => estado.contaDlg.abrir());
  $('btnRecuperarConta')?.addEventListener('click', () => estado.contaDlg.abrir());

  const [cb, cfg] = await Promise.all([
    concluirCallbackAuth(estado.api, TOKEN_RE.test(tokenHash) ? [tokenHash] : []),
    carregarConfigAuth(estado.api)
  ]);
  estado.authConfig = cfg;
  if (cb && cb.concluido) toast('Conta conectada! Seus horários foram recuperados.');
  else if (cb && cb.erro) aviso(cb.erro);

  await recarregarVisaoCompleta(tokenHash);
}

iniciar();
