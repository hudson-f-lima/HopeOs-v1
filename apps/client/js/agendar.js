// Página pública de agendamento online (agendar.html?s=<slug>), sem login.
// Fala só com /api/public/agendar/:slug (e /opcoes para 2..4 serviços, D-115). Toda regra
// (horários livres, combinações, antecedência, limites, cliente) é do backend; aqui só se
// mostra e se envia. Nada de innerHTML com dado da API: tudo entra por textContent.
import { apiBaseDaUrl, formatarCentavosBRL } from './api-base.js';
import { aplicarIdentidadePublica } from './brand-theme.js';
import {
  adicionarNaAgenda, baixarIcs, contatoSalaoGuardado, googleAgendaUrl,
  guardarContatoSalao, guardarSlugSalao, guardarUltimoLink, prefereGoogleAgenda,
  urlDoLinkPessoal, whatsappDeContato
} from './calendario-cliente.js';
import {
  listarTokensLocais, registrarReservaLocal, urlMeusHorarios
} from './cliente-carteira.js';
import {
  apiCliente, carregarConfigAuth, concluirCallbackAuth, iniciarDialogoConta,
  sessaoCliente, tokenValidoCliente
} from './cliente-auth.js';

const estado = {
  api: null, slug: null, catalogo: null,
  servicos: [], profissional: null, data: null, horario: null,
  oferta: null, opcao: null,
  slotsSeq: 0, enviando: false,
  authConfig: null, contaDlg: null, ultimaReservaRebook: null, toastTimer: null
};
const $ = id => document.getElementById(id);

const MSG_CONEXAO = 'Não foi possível falar com o salão agora. Verifique sua conexão e tente de novo.';
const SEM_PREFERENCIA = 'qualquer';
const MAX_SERVICOS_PADRAO = 4;

function el(tag, props = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'onClick') e.addEventListener('click', v);
    else e.setAttribute(k, v);
  }
  for (const f of filhos) if (f !== null && f !== undefined) e.append(f);
  return e;
}
function limpar(no) { while (no.firstChild) no.removeChild(no.firstChild); }
function mostrar(id, sim = true) { const n = $(id); if (n) n.hidden = !sim; }
function aviso(texto) {
  const a = $('aviso');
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

function utc(data) { const [y, m, d] = data.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
function somarDias(data, n) { const t = utc(data); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
const diaSemanaCurto = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' });
const diaLongo = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
function ddmm(data) { const [, m, d] = data.split('-'); return `${d}/${m}`; }

async function resolverApi() {
  // ?apiBase= só vale com a página em host local (E2E/dev): no link público real,
  // ninguém troca a API para colher nome e WhatsApp (Red Team 2026-11, RT-11).
  const override = apiBaseDaUrl(location);
  if (override) return override;
  const res = await fetch('./config.json', { cache: 'no-store' });
  const cfg = await res.json();
  if (!cfg || !cfg.apiBase) throw new Error('config.json sem apiBase');
  return String(cfg.apiBase).replace(/\/+$/, '');
}

async function chamar(sufixo, opcoes = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const headers = {};
    if (opcoes.body) headers['content-type'] = 'application/json';
    if (opcoes.comAuth && estado.api) {
      const jwt = await tokenValidoCliente(estado.api);
      if (jwt) headers.authorization = `Bearer ${jwt}`;
    }
    const res = await fetch(`${estado.api}/public/agendar/${encodeURIComponent(estado.slug)}${sufixo}`, {
      method: opcoes.method || 'GET',
      credentials: 'omit',
      cache: 'no-store',
      signal: ctrl.signal,
      headers: Object.keys(headers).length ? headers : undefined,
      body: opcoes.body ? JSON.stringify(opcoes.body) : undefined
    });
    let corpo = null;
    try { corpo = await res.json(); } catch { /* sem corpo JSON */ }
    return { status: res.status, corpo };
  } finally { clearTimeout(timer); }
}
const mensagemDe = r => (r && r.corpo && r.corpo.error && r.corpo.error.message) || 'Não foi possível concluir agora. Tente de novo.';
const codigoDe = r => r && r.corpo && r.corpo.error && r.corpo.error.code;

// --- Passos -------------------------------------------------------------------
function marcar(container, botao) {
  for (const b of container.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === botao));
}
function marcarServicos() {
  const selecionados = new Set(estado.servicos.map(s => s.id));
  for (const b of $('listaServicos').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(selecionados.has(b.dataset.servico)));
  }
}

// Preço e duração seguem o profissional (override): no serviço aparece a faixa entre eles.
// Preço null = o salão escolheu não mostrar.
const reais = formatarCentavosBRL;
function faixaPreco(min, max) {
  if (min === null || min === undefined) return null;
  return max !== undefined && max !== null && max !== min ? `a partir de ${reais(min)}` : reais(min);
}
function faixaDuracao(min, max) {
  return max && max !== min ? `${min}–${max} min` : `${min} min`;
}
function maxServicos() {
  return Number((estado.catalogo && estado.catalogo.regras && estado.catalogo.regras.maxServicos) || MAX_SERVICOS_PADRAO);
}
const ehMulti = () => estado.servicos.length > 1;

function renderListaEtapas(container, etapas) {
  limpar(container);
  if (!Array.isArray(etapas) || etapas.length <= 1) { container.hidden = true; return; }
  for (const e of etapas) {
    const preco = e.precoCentavos !== null && e.precoCentavos !== undefined ? ` · ${reais(e.precoCentavos)}` : '';
    const linha = `${e.horario}–${e.fim} · ${e.servicoNome || e.servico} com ${e.profissionalNome || e.profissional}${preco}`;
    container.append(el('li', { text: linha }));
  }
  container.hidden = false;
}

function atualizarCarrinho() {
  const n = estado.servicos.length;
  if (!n) { mostrar('resumoCarrinho', false); return; }
  const minDur = estado.servicos.reduce((s, x) => s + (Number(x.duracaoMin) || 0), 0);
  const maxDur = estado.servicos.reduce((s, x) => s + (Number(x.duracaoMaxMin || x.duracaoMin) || 0), 0);
  const temPreco = estado.servicos.every(x => x.precoCentavos !== null && x.precoCentavos !== undefined);
  const minPr = temPreco ? estado.servicos.reduce((s, x) => s + Number(x.precoCentavos), 0) : null;
  const maxPr = temPreco ? estado.servicos.reduce((s, x) => s + Number(x.precoMaxCentavos ?? x.precoCentavos), 0) : null;
  const prTexto = faixaPreco(minPr, maxPr);
  const rotulo = n === 1 ? '1 serviço selecionado' : `${n} serviços selecionados`;
  $('carrinhoTexto').textContent = `${rotulo} · ${faixaDuracao(minDur, maxDur)}${prTexto ? ` · ${prTexto}` : ''}`;
  mostrar('resumoCarrinho');
}

function renderServicos() {
  const lista = $('listaServicos');
  limpar(lista);
  const lim = maxServicos();
  $('servicosDica').textContent = `Escolha 1 ou até ${lim} serviços para a mesma visita.`;
  for (const s of estado.catalogo.servicos) {
    const preco = faixaPreco(s.precoCentavos, s.precoMaxCentavos);
    const botao = el('button', { type: 'button', class: 'opcao', 'aria-pressed': 'false', 'data-servico': s.id },
      el('span', {}, el('span', { text: s.nome }), el('small', { text: faixaDuracao(s.duracaoMin, s.duracaoMaxMin) })),
      preco ? el('span', { class: 'preco', text: preco }) : null);
    botao.addEventListener('click', () => alternarServico(s));
    lista.append(botao);
  }
  if (!estado.catalogo.servicos.length) {
    mostrar('servicosDica', false);
    lista.append(el('p', { class: 'pg-info', text: 'Nenhum serviço disponível online no momento. Fale com o salão.' }));
  }
}

function resetarDepoisDe(passo) {
  estado.slotsSeq++; // descarta uma lista de horários ainda carregando
  estado.oferta = null;
  estado.opcao = null;
  const ordem = ['servico', 'profissional', 'data', 'horario'];
  for (const p of ordem.slice(ordem.indexOf(passo) + 1)) estado[p] = null;
  if (ordem.indexOf(passo) < 1) mostrar('secDia', false);
  if (ordem.indexOf(passo) < 2) mostrar('secHorario', false);
  if (ordem.indexOf(passo) < 3) {
    mostrar('secDados', false);
    mostrar('resumoEtapas', false);
  }
  aviso('');
}

function iniciaisProf(nome) {
  const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return '?';
  if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
  return (partes[0][0] + partes[partes.length - 1][0]).toUpperCase();
}

function avatarSvgIniciais(texto, corFundo) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('class', 'prof-avatar-svg');
  svg.setAttribute('aria-hidden', 'true');
  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('width', '40');
  rect.setAttribute('height', '40');
  rect.setAttribute('fill', corFundo);
  const txt = document.createElementNS(ns, 'text');
  txt.setAttribute('x', '20');
  txt.setAttribute('y', '25');
  txt.setAttribute('text-anchor', 'middle');
  txt.setAttribute('fill', '#ffffff');
  txt.setAttribute('font-size', '14');
  txt.setAttribute('font-weight', '700');
  txt.textContent = texto;
  svg.append(rect, txt);
  return svg;
}

function avatarProf(p) {
  if (p.id === SEM_PREFERENCIA) return null;
  const wrap = el('span', { class: 'prof-avatar', 'aria-hidden': 'true' });
  const corValida = typeof p.corAgenda === 'string' && /^#[0-9a-f]{6}$/i.test(p.corAgenda);
  const mostrarIniciais = () => {
    limpar(wrap);
    const iniciais = iniciaisProf(p.nome);
    if (corValida) wrap.append(avatarSvgIniciais(iniciais, p.corAgenda));
    else wrap.textContent = iniciais;
  };
  if (p.temFoto && estado.api && estado.slug) {
    const img = el('img', {
      class: 'prof-avatar-img',
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      src: `${estado.api}/public/agendar/${encodeURIComponent(estado.slug)}/profissionais/${encodeURIComponent(p.id)}/foto`
    });
    img.addEventListener('error', mostrarIniciais, { once: true });
    wrap.append(img);
  } else {
    mostrarIniciais();
  }
  return wrap;
}

function profissionaisEmComum(servicos) {
  if (!servicos.length) return [];
  const porId = new Map();
  servicos[0].profissionais.forEach((p, idx) => {
    porId.set(p.id, {
      id: p.id, nome: p.nome, bio: p.bio || null, corAgenda: p.corAgenda || null, temFoto: Boolean(p.temFoto),
      ordem: idx, duracaoMin: p.duracaoMin, precoCentavos: p.precoCentavos
    });
  });
  for (const s of servicos.slice(1)) {
    const mapa = new Map(s.profissionais.map(p => [p.id, p]));
    for (const [id, acc] of [...porId.entries()]) {
      const p = mapa.get(id);
      if (!p) { porId.delete(id); continue; }
      acc.duracaoMin += p.duracaoMin;
      acc.precoCentavos = (acc.precoCentavos !== null && p.precoCentavos !== null) ? acc.precoCentavos + p.precoCentavos : null;
    }
  }
  return [...porId.values()].sort((a, b) => (a.ordem - b.ordem) || a.nome.localeCompare(b.nome, 'pt-BR'));
}

function renderProfissionais() {
  const lista = $('listaProfissionais');
  limpar(lista);
  mostrar('profissionalDica', false);
  if (!estado.servicos.length) {
    mostrar('secProfissional', false);
    return;
  }
  let opcoes;
  if (!ehMulti()) {
    const servico = estado.servicos[0];
    opcoes = servico.semPreferencia
      ? [{ id: SEM_PREFERENCIA, nome: 'Sem preferência', detalhe: 'Primeiro horário livre com qualquer profissional' }, ...servico.profissionais]
      : servico.profissionais;
  } else {
    const comuns = profissionaisEmComum(estado.servicos);
    if (!comuns.length) {
      $('profissionalDica').textContent = 'Estes serviços serão atendidos em sequência pela equipe disponível.';
      mostrar('profissionalDica');
    }
    opcoes = [
      { id: SEM_PREFERENCIA, nome: 'Sem preferência', detalhe: comuns.length ? 'Melhor encaixe (mesmo profissional ou sequência sem espera)' : 'Sequência sem espera com a equipe disponível' },
      ...comuns
    ];
  }
  for (const p of opcoes) {
    const preco = p.id === SEM_PREFERENCIA ? null : faixaPreco(p.precoCentavos);
    const detalhe = p.detalhe || (p.duracaoMin ? `${p.duracaoMin} min` : '');
    const avatar = avatarProf(p);
    const texto = el('span', { class: 'prof-info' },
      el('span', { text: p.nome }),
      p.bio ? el('small', { class: 'prof-bio', text: p.bio }) : null,
      detalhe ? el('small', { text: detalhe }) : null);
    const b = el('button', { type: 'button', class: avatar ? 'opcao opcao-prof' : 'opcao', 'aria-pressed': 'false', 'data-profissional': p.id },
      avatar ? el('span', { class: 'prof-cabeca' }, avatar, texto) : texto,
      preco ? el('span', { class: 'preco', text: preco }) : null);
    b.addEventListener('click', () => escolherProfissional(p, b));
    lista.append(b);
  }
  mostrar('secProfissional');
}

function alternarServico(servico) {
  const idx = estado.servicos.findIndex(s => s.id === servico.id);
  if (idx >= 0) {
    estado.servicos.splice(idx, 1);
  } else {
    const lim = maxServicos();
    if (estado.servicos.length >= lim) {
      aviso(`Você pode escolher até ${lim} serviços por visita.`);
      return;
    }
    estado.servicos.push(servico);
  }
  resetarDepoisDe('servico');
  marcarServicos();
  atualizarCarrinho();
  renderProfissionais();
}

function limparCarrinho() {
  estado.servicos = [];
  resetarDepoisDe('servico');
  marcarServicos();
  atualizarCarrinho();
  mostrar('secProfissional', false);
}

function escolherProfissional(profissional, botao) {
  estado.profissional = profissional;
  resetarDepoisDe('profissional');
  marcar($('listaProfissionais'), botao);
  const lista = $('listaDias');
  limpar(lista);
  const { primeiroDia, ultimoDia } = estado.catalogo.regras;
  for (let d = primeiroDia; d <= ultimoDia; d = somarDias(d, 1)) {
    const data = d;
    const b = el('button', { type: 'button', class: 'dia', role: 'listitem', 'aria-pressed': 'false', 'data-dia': data },
      el('small', { text: diaSemanaCurto.format(utc(data)).replace('.', '') }), el('strong', { text: ddmm(data) }));
    b.addEventListener('click', () => escolherDia(data, b));
    lista.append(b);
  }
  mostrar('secDia');
  $('secDia').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function escolherDia(data, botao) {
  estado.data = data;
  resetarDepoisDe('data');
  if (botao) marcar($('listaDias'), botao);
  mostrar('secHorario');
  await carregarHorarios();
}

async function carregarHorarios() {
  const seq = ++estado.slotsSeq;
  const lista = $('listaHorarios');
  limpar(lista);
  mostrar('horariosVazio', false);
  mostrar('horariosCarregando');
  let r;
  if (ehMulti()) {
    try {
      r = await chamar('/opcoes', {
        method: 'POST',
        body: {
          data: estado.data,
          itens: estado.servicos.map(s => ({ servicoId: s.id })),
          profissionalUnicoId: estado.profissional.id
        }
      });
    } catch { r = null; }
  } else {
    const qs = new URLSearchParams({ servicoId: estado.servicos[0].id, profissionalId: estado.profissional.id, data: estado.data });
    try { r = await chamar(`/slots?${qs}`); } catch { r = null; }
  }
  if (seq !== estado.slotsSeq) return; // o cliente já trocou de dia
  mostrar('horariosCarregando', false);
  if (!r) return aviso(MSG_CONEXAO);
  if (r.status !== 200) return aviso(mensagemDe(r));

  if (ehMulti()) {
    const opcoes = (r.corpo.data && r.corpo.data.opcoes) || [];
    if (!opcoes.length) {
      $('horariosVazio').textContent = (r.corpo.data && r.corpo.data.motivo) || 'Nenhum horário comporta todos os serviços neste dia. Tente outro dia ou remova um serviço.';
      mostrar('horariosVazio');
      return;
    }
    for (const op of opcoes) {
      // textContent puro HH:MM (preserva contrato visual e seletores E2E).
      const b = el('button', { type: 'button', class: 'horario', 'aria-pressed': 'false', 'data-horario': op.inicio, text: op.inicio });
      b.addEventListener('click', () => escolherOpcao(op, b));
      lista.append(b);
    }
    $('secHorario').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }

  $('horariosVazio').textContent = 'Nenhum horário livre neste dia. Escolha outro dia.';
  const slots = (r.corpo.data && r.corpo.data.slots) || [];
  if (!slots.length) { mostrar('horariosVazio'); return; }
  const ofertas = new Map((r.corpo.data.ofertas || []).map(o => [o.horario, o]));
  for (const h of slots) {
    const b = el('button', { type: 'button', class: 'horario', 'aria-pressed': 'false', 'data-horario': h, text: h });
    b.addEventListener('click', () => escolherHorario(h, b, ofertas.get(h)));
    lista.append(b);
  }
  $('secHorario').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Resumo revisado (D-068): fim, duração, preço e prazo de cancelamento vêm do servidor.
function escolherHorario(horario, botao, oferta) {
  estado.oferta = oferta || null;
  estado.opcao = null;
  estado.horario = horario;
  aviso('');
  marcar($('listaHorarios'), botao);
  const servico = estado.servicos[0];
  const quem = (oferta && oferta.profissional) || (estado.profissional.id === SEM_PREFERENCIA ? 'qualquer profissional' : estado.profissional.nome);
  let resumo = servico.nome + ' com ' + quem + ' — ' + diaLongo.format(utc(estado.data)) + ', às ' + horario;
  if (oferta) {
    const preco = faixaPreco(oferta.precoCentavos);
    resumo += ' até ' + oferta.fim + ' (' + oferta.duracaoMin + ' min)' + (preco ? ' · ' + preco : '') + '. Cancelamento até ' + textoPrazo(oferta.cancelamentoPrazoMin) + '.';
  }
  $('resumoEscolha').textContent = resumo;
  mostrar('resumoEtapas', false);
  mostrar('secDados');
  $('secDados').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function escolherOpcao(opcao, botao) {
  estado.opcao = opcao;
  estado.oferta = null;
  estado.horario = opcao.inicio;
  aviso('');
  marcar($('listaHorarios'), botao);
  const nomes = opcao.etapas.map(e => e.servicoNome).join(' + ');
  const profs = [...new Set(opcao.etapas.map(e => e.profissionalNome))].join(', ');
  const preco = faixaPreco(opcao.precoTotalCentavos);
  $('resumoEscolha').textContent = `${nomes} com ${profs} — ${diaLongo.format(utc(estado.data))}, às ${opcao.inicio} até ${opcao.fim} (${opcao.duracaoTotalMin} min)${preco ? ` · ${preco}` : ''}. Cancelamento até ${textoPrazo(opcao.cancelamentoPrazoMin)}.`;
  renderListaEtapas($('resumoEtapas'), opcao.etapas);
  mostrar('secDados');
  $('secDados').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

let perfilReserva = null;
let versaoFamilia = 0;
function selecionarPerfil(id) {
  perfilReserva = id;
  for (const chip of $('familiaChips').children) {
    chip.setAttribute('aria-pressed', String(chip.dataset.reserva === id));
  }
  $('novoFamiliar').setAttribute('aria-pressed', String(!id));
  for (const campo of [$('nome'), $('whatsapp')]) {
    campo.disabled = Boolean(id);
    campo.closest('.campo').hidden = Boolean(id);
  }
}
async function carregarFamilia() {
  const versao = ++versaoFamilia;
  selecionarPerfil(null);
  limpar($('familiaChips'));
  mostrar('familiaCampo', false);
  const conta = sessaoCliente()?.user?.id;
  if (!conta) return;
  const r = await apiCliente(estado.api, '/perfis-familiares?slug=' + encodeURIComponent(estado.slug));
  if (versao !== versaoFamilia || conta !== sessaoCliente()?.user?.id || r?.status !== 200) return;
  for (const perfil of r.corpo?.data?.perfis || []) {
    if (!perfil.reserva_id || !perfil.shared_phone_family) continue;
    const chip = el('button', {
      type: 'button', class: 'familia-chip', text: perfil.primeiro_nome || perfil.rotulo,
      'aria-pressed': 'false', 'data-reserva': perfil.reserva_id,
      onClick: () => selecionarPerfil(perfil.reserva_id)
    });
    $('familiaChips').append(chip);
  }
  mostrar('familiaCampo', $('familiaChips').childElementCount > 0);
}

async function enviar(ev) {
  ev.preventDefault();
  if (estado.enviando || !estado.horario) return;
  const nome = $('nome').value.replace(/\s+/g, ' ').trim();
  const whatsapp = $('whatsapp').value.trim();
  const digitos = whatsapp.replace(/\D/g, '');
  if (!perfilReserva && nome.length < 2) return aviso('Informe seu nome.');
  if (!perfilReserva && ![10, 11, 12, 13].includes(digitos.length)) return aviso('Informe o WhatsApp com DDD, por exemplo (11) 98888-7777.');
  if (!$('consentimento').checked) return aviso('Confirme que leu o aviso de privacidade.');
  estado.enviando = true;
  $('fluxo').inert = true; // nada muda a escolha enquanto o pedido está no ar
  $('btnAgendar').disabled = true;
  $('btnAgendar').textContent = 'Agendando…';
  const pessoa = perfilReserva ? { perfil_reserva_id: perfilReserva } : { nome, whatsapp };
  const payload = ehMulti() && estado.opcao
    ? {
      data: estado.data,
      etapas: estado.opcao.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
      versaoOferta: estado.opcao.versaoOferta,
      ...pessoa, consentimento: true, website: $('website').value
    }
    : {
      servicoId: estado.servicos[0].id, profissionalId: estado.profissional.id, data: estado.data, horario: estado.horario,
      versaoOferta: estado.oferta ? estado.oferta.versaoOferta : undefined,
      ...pessoa, consentimento: true, website: $('website').value
    };
  let r;
  try { r = await chamar('', { method: 'POST', body: payload, comAuth: true }); } catch { r = null; }
  estado.enviando = false;
  $('fluxo').inert = false;
  $('btnAgendar').disabled = false;
  $('btnAgendar').textContent = 'Agendar';
  if (!r) return aviso(MSG_CONEXAO);
  if (r.status === 202 && r.corpo?.data?.status === 'pending_deposit') return abrirSinalPix(r.corpo.data);
  if (r.status === 201) return confirmar(r.corpo.data);
  aviso(mensagemDe(r));
  if (['HORARIO_INDISPONIVEL', 'HORARIO_OCUPADO', 'OFERTA_ALTERADA'].includes(codigoDe(r))) {
    estado.horario = null;
    estado.oferta = null;
    estado.opcao = null;
    mostrar('secDados', false);
    await carregarHorarios();
  }
}

// A expiração do contador desativa a cópia. Apenas o backend confirma o
// pagamento, a liberação do horário ou o crédito de uma liquidação tardia.
let sinal = null;
function pararConsultaPix() {
  if (!sinal) return;
  clearTimeout(sinal.timer);
  clearInterval(sinal.relogio);
  sinal.controller?.abort();
  sinal = null;
}
function atualizarPrazoPix() {
  if (!sinal || sinal.fase !== 'pending') return;
  const segundos = Math.max(0, Math.ceil((sinal.expira - Date.now()) / 1000));
  $('sinalPrazo').textContent = segundos > 0
    ? 'Tempo para pagar: ' + Math.floor(segundos / 60) + ':' + String(segundos % 60).padStart(2, '0')
    : 'Prazo encerrado. Consultando o estado do horário.';
  mostrar('sinalInstrucao', segundos > 0 && Boolean(sinal.dados.pix_copy_paste));
}
async function consultarPix(atual) {
  clearTimeout(atual.timer);
  if (atual !== sinal || atual.controller || document.hidden || navigator.onLine === false) return;
  atual.controller = new AbortController();
  const timeout = setTimeout(() => atual.controller?.abort(), 12000);
  let continuar = true;
  try {
    const r = await fetch(estado.api + '/public/meu-agendamento/sinal', {
      headers: { authorization: 'Bearer ' + atual.dados.link },
      signal: atual.controller.signal, cache: 'no-store', credentials: 'omit', redirect: 'error'
    });
    if (atual !== sinal) return;
    if (!r.ok) throw new Error('Consulta indisponível');
    const corpo = await r.json();
    if (atual !== sinal) return;
    const d = corpo.data;
    if (!corpo.ok || !d) throw new Error('Resposta inválida');
    if (d.deposit_status === 'late_payment_credited') {
      atual.fase = 'creditado';
      $('sinalStatus').textContent = 'PIX recebido após o prazo. O valor virou crédito sem expiração na sua carteira.';
      mostrar('outroHorarioPix');
      continuar = false;
    } else if (d.deposit_status === 'expired' || (d.deposit_status === 'pending' && d.status === 'cancelado')) {
      atual.fase = 'expirado';
      $('sinalStatus').textContent = 'Prazo expirado. O horário foi liberado.';
      mostrar('outroHorarioPix');
    } else if (d.deposit_status === 'paid' && d.status === 'confirmado') {
      atual.fase = 'pago';
      $('sinalStatus').textContent = 'PIX recebido. Seu horário está confirmado.';
      mostrar('verHorarioPix');
      continuar = false;
    } else if (d.deposit_status === 'pending') {
      $('sinalStatus').textContent = 'Aguardando pagamento do sinal.';
      if (Number.isFinite(Date.parse(d.expires_at))) atual.expira = Date.parse(d.expires_at);
      atualizarPrazoPix();
    } else {
      atual.fase = 'encerrado';
      $('sinalStatus').textContent = 'O estado da reserva mudou. Consulte seu horário.';
      mostrar('verHorarioPix');
      continuar = false;
    }
    if (atual.fase !== 'pending') {
      clearInterval(atual.relogio);
      mostrar('sinalInstrucao', false);
      mostrar('sinalPrazo', false);
    }
  } catch {
    if (atual === sinal && atual.fase === 'pending') $('sinalStatus').textContent = 'Sem confirmação do salão. A consulta será repetida.';
  } finally {
    clearTimeout(timeout);
    atual.controller = null;
    if (atual === sinal && continuar && !document.hidden && navigator.onLine !== false) {
      atual.timer = setTimeout(() => consultarPix(atual), atual.fase === 'expirado' ? 15000 : 5000);
    }
  }
}
function abrirSinalPix(d) {
  pararConsultaPix();
  mostrar('fluxo', false);
  mostrar('secConfirmacao', false);
  mostrar('acompanharSinal');
  $('sinalPix').showModal();
  $('sinalValor').textContent = reais(d.amount_cents);
  $('codigoPix').value = d.pix_copy_paste || '';
  $('copiaFeedback').textContent = '';
  $('sinalStatus').textContent = 'Aguardando pagamento do sinal.';
  mostrar('sinalPrazo');
  mostrar('verHorarioPix', false);
  mostrar('outroHorarioPix', false);
  if (!/^[A-Za-z0-9_-]{43}$/.test(d.link || '') || !Number.isFinite(Date.parse(d.expires_at))) {
    $('sinalStatus').textContent = 'Não foi possível acompanhar esta reserva. Consulte o salão antes de pagar.';
    mostrar('sinalInstrucao', false);
    mostrar('sinalPrazo', false);
    return;
  }
  $('verHorarioPix').href = urlDoLinkPessoal(d.link);
  registrarReservaLocal({ token: d.link, slug: estado.slug, salaoNome: estado.catalogo.salao.nome,
    data: d.data, horario: d.horario, servico: d.servico });
  sinal = { dados: d, expira: Date.parse(d.expires_at), fase: 'pending', controller: null };
  atualizarPrazoPix();
  sinal.relogio = setInterval(atualizarPrazoPix, 1000);
  consultarPix(sinal);
}
async function copiarPix() {
  if (!sinal || sinal.fase !== 'pending' || sinal.expira <= Date.now()) return;
  try {
    await navigator.clipboard.writeText($('codigoPix').value);
    $('copiaFeedback').textContent = 'Código PIX copiado.';
  } catch {
    $('codigoPix').focus();
    $('codigoPix').select();
    $('copiaFeedback').textContent = 'Código selecionado. Use a opção Copiar do aparelho.';
  }
}

function textoPrazo(prazo) {
  if (prazo === 0) return 'o horário';
  return prazo % 60 === 0 ? `${prazo / 60} h antes` : `${prazo} min antes`;
}

function temAuthHabilitada() {
  const p = estado.authConfig && estado.authConfig.providers;
  return Boolean(p && (p.google || p.apple || p.magicLink || p.otp));
}

function confirmar(d) {
  $('confirmacaoTexto').textContent = `${d.servico} com ${d.profissional}, ${diaLongo.format(utc(d.data))}, às ${d.horario}.`;
  renderListaEtapas($('confirmacaoEtapas'), d.etapas);
  // Prazo do serviço agendado (D-049), devolvido pelo servidor; sem ele, o do salão.
  const prazo = Number.isFinite(d.cancelamentoPrazoMin) ? d.cancelamentoPrazoMin : Number(estado.catalogo.regras && estado.catalogo.regras.cancelamentoPrazoMin);
  mostrar('confirmacaoPrazo', false);
  if (Number.isFinite(prazo)) {
    const quando = 'até ' + textoPrazo(prazo);
    $('confirmacaoPrazo').textContent = d.link
      ? `Cancelar ou remarcar pelo link: ${quando}. Depois disso, fale com o salão.`
      : `Precisa cancelar ou remarcar? Avise o salão ${quando}.`;
    mostrar('confirmacaoPrazo');
  }
  // Link pessoal (C2) + carteira local persistente (D-118) e lembrete unificado na agenda.
  mostrar('confirmacaoLink', !!(d.link && d.calendario));
  if (d.link && d.calendario) {
    const url = urlDoLinkPessoal(d.link);
    estado.linkPessoal = url;
    estado.ultimoTokenCriado = d.link;
    estado.calendario = d.calendario;
    guardarUltimoLink(d.link);
    registrarReservaLocal({
      token: d.link,
      slug: estado.slug,
      salaoNome: estado.catalogo?.salao?.nome || '',
      data: d.data,
      horario: d.horario,
      servico: d.servico
    });
    $('linkPessoal').href = url;
    $('linkGoogle').href = googleAgendaUrl(d.calendario, url);
    const ehAndroid = prefereGoogleAgenda();
    mostrar('linkGoogle', !ehAndroid);
    mostrar('btnIcsAlt', ehAndroid);
  }
  mostrar('blocoSalvarConta', !sessaoCliente() && temAuthHabilitada());
  mostrar('fluxo', false);
  mostrar('secConfirmacao');
  aviso('');
  atualizarBentoInicio();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function abrirFolhaSalao() {
  const dlg = $('dlgSalao');
  if (!dlg) return;
  const salao = (estado.catalogo && estado.catalogo.salao) || {};
  const ctrl = (estado.catalogo && estado.catalogo.aviso && estado.catalogo.aviso.controlador) || {};
  const salvo = contatoSalaoGuardado();
  $('dlgSalaoTitulo').textContent = salao.nome || salvo.nome || 'Salão';
  const lista = $('dlgSalaoLista');
  limpar(lista);
  const itens = [];
  if (ctrl.nome && ctrl.nome !== salao.nome) itens.push(`Responsável: ${ctrl.nome}${ctrl.cnpj ? ` · CNPJ ${ctrl.cnpj}` : ''}`);
  else if (ctrl.cnpj) itens.push(`CNPJ: ${ctrl.cnpj}`);
  const prazo = Number(estado.catalogo && estado.catalogo.regras && estado.catalogo.regras.cancelamentoPrazoMin);
  if (Number.isFinite(prazo)) itens.push(`Cancelamento ou remarcação pelo link: até ${textoPrazo(prazo)}.`);
  if (ctrl.contato) itens.push(`Contato: ${ctrl.contato}`);
  if (!itens.length) itens.push('Fale com o salão pelo canal em que recebeu este link.');
  for (const texto of itens) lista.append(el('li', { text: texto }));

  const linkZap = (salvo.whatsapp ? `https://wa.me/${encodeURIComponent(salvo.whatsapp)}` : null) || whatsappDeContato(ctrl.contato);
  const btnZap = $('dlgSalaoWhatsapp');
  if (linkZap) { btnZap.href = linkZap; mostrar('dlgSalaoWhatsapp', true); }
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

function irParaMeuHorario() {
  const tokens = listarTokensLocais(estado.ultimoTokenCriado ? [estado.ultimoTokenCriado] : []);
  if (sessaoCliente() || tokens.length > 1) {
    location.href = urlMeusHorarios(estado.slug);
    return;
  }
  if (estado.linkPessoal) { location.href = estado.linkPessoal; return; }
  if (tokens.length === 1) { location.href = urlDoLinkPessoal(tokens[0]); return; }
  location.href = urlMeusHorarios(estado.slug);
}

function aplicarRebook(servicoIds) {
  if (!estado.catalogo || !Array.isArray(servicoIds) || !servicoIds.length) return;
  const max = maxServicos();
  const validos = servicoIds
    .map(id => estado.catalogo.servicos.find(s => s.id === id))
    .filter(Boolean)
    .slice(0, max);
  if (!validos.length) return;
  estado.servicos = validos;
  marcarServicos();
  atualizarCarrinho();
  resetarDepoisDe('servico');
  renderProfissionais();
  mostrar('secProfissional');
  $('secProfissional').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function atualizarBentoInicio() {
  if (!estado.catalogo) return;
  const s = sessaoCliente();
  const tokens = listarTokensLocais(estado.ultimoTokenCriado ? [estado.ultimoTokenCriado] : []);
  const nome = s?.perfil?.nome || (s?.user?.email ? s.user.email.split('@')[0] : '');
  if (s && nome) {
    $('bentoEyebrow').textContent = `OLÁ, ${nome.toUpperCase()}`;
    $('bentoSaudacao').textContent = 'Pronto para o próximo cuidado?';
    $('bentoSubtitulo').textContent = 'Sua conta está conectada: suas reservas ficam sincronizadas em qualquer aparelho.';
    $('btnBentoConta').textContent = 'Minha conta';
    if ($('nome') && !$('nome').value.trim()) $('nome').value = nome;
    if ($('whatsapp') && !$('whatsapp').value.trim() && s.perfil?.whatsapp) $('whatsapp').value = s.perfil.whatsapp;
  } else {
    $('bentoEyebrow').textContent = 'SEU TEMPO, SEU ESTILO';
    $('bentoSaudacao').textContent = 'Seu próximo cuidado começa aqui.';
    $('bentoSubtitulo').textContent = 'Agende livremente sem senha ou entre para recuperar seus horários em qualquer aparelho.';
    $('btnBentoConta').textContent = 'Entrar sem senha';
  }
  mostrar('btnBentoConta', Boolean(s || temAuthHabilitada()));

  estado.ultimaReservaRebook = null;
  if (s && estado.api) {
    const r = await apiCliente(estado.api, `/reservas?slug=${encodeURIComponent(estado.slug)}`);
    if (r && r.status === 200 && r.corpo?.ok) {
      const prox = r.corpo.data.proximos || [];
      const hist = r.corpo.data.historico || [];
      $('tileHorariosTitulo').textContent = prox.length ? `${prox.length} próximo(s)` : 'Meus horários';
      $('tileHorariosMeta').textContent = prox[0]
        ? `${ddmm(prox[0].agendamento.data)} às ${prox[0].agendamento.horario}`
        : (hist.length ? `${hist.length} no histórico` : 'Nenhum horário futuro');
      const ref = prox[0] || hist[0];
      if (ref && ref.rebooking?.disponivel) {
        estado.ultimaReservaRebook = ref.rebooking.servicoIds;
        $('tileRepetirTitulo').textContent = 'Repetir visita';
        $('tileRepetirMeta').textContent = ref.agendamento.servico;
      }
    }
  } else {
    $('tileHorariosTitulo').textContent = tokens.length ? `${tokens.length} horário(s)` : 'Meus horários';
    $('tileHorariosMeta').textContent = tokens.length ? 'Salvo neste aparelho' : 'Consultar ou recuperar';
    $('tileRepetirTitulo').textContent = 'Ver serviços';
    $('tileRepetirMeta').textContent = `1 a ${maxServicos()} serviços por visita`;
  }
  mostrar('bentoInicio', true);
  mostrar('blocoSalvarConta', !$('secConfirmacao').hidden && !sessaoCliente() && temAuthHabilitada());
}

function recomecar() {
  estado.servicos = [];
  resetarDepoisDe('servico');
  mostrar('secProfissional', false);
  mostrar('resumoCarrinho', false);
  mostrar('confirmacaoEtapas', false);
  marcarServicos();
  $('consentimento').checked = false;
  mostrar('secConfirmacao', false);
  mostrar('fluxo');
}

function indisponivel() {
  mostrar('carregando', false);
  $('nomeSalao').textContent = 'Agendar horário';
  mostrar('indisponivel');
}

function atualizarConexao() {
  mostrar('offlineBar', navigator.onLine === false);
}

async function iniciar() {
  window.addEventListener('online', atualizarConexao);
  window.addEventListener('offline', atualizarConexao);
  atualizarConexao();
  $('novoFamiliar').addEventListener('click', () => { selecionarPerfil(null); $('nome').focus(); });
  $('acompanharSinal').addEventListener('click', () => $('sinalPix').showModal());
  $('fecharSinal').addEventListener('click', () => $('sinalPix').close());
  $('copiarPix').addEventListener('click', copiarPix);
  $('outroHorarioPix').addEventListener('click', () => {
    pararConsultaPix();
    $('sinalPix').close();
    mostrar('acompanharSinal', false);
    recomecar();
    $('listaServicos').querySelector('button')?.focus();
  });
  function retomarConsulta() {
    if (sinal && ['pending','expirado'].includes(sinal.fase)) consultarPix(sinal);
  }
  document.addEventListener('visibilitychange', retomarConsulta);
  window.addEventListener('online', retomarConsulta);
  window.addEventListener('pageshow', retomarConsulta);
  $('formDados').addEventListener('submit', enviar);
  $('btnNovo').addEventListener('click', recomecar);
  $('btnLimparCarrinho').addEventListener('click', limparCarrinho);
  $('btnIcs').addEventListener('click', () => { if (estado.calendario) adicionarNaAgenda(estado.calendario, estado.linkPessoal); });
  $('btnIcsAlt').addEventListener('click', () => { if (estado.calendario) baixarIcs(estado.calendario, estado.linkPessoal); });
  $('btnCopiarLink').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(estado.linkPessoal); $('btnCopiarLink').textContent = 'Link copiado'; }
    catch { aviso('Não deu para copiar. Toque em "Abrir meu horário" e salve a página nos favoritos.'); }
  });
  $('navAgendar').addEventListener('click', () => {
    if (!$('secConfirmacao').hidden) recomecar();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('navMeuHorario').addEventListener('click', irParaMeuHorario);
  $('navSalao').addEventListener('click', abrirFolhaSalao);
  $('dlgSalaoFechar').addEventListener('click', fecharFolhaSalao);
  $('dlgSalao').addEventListener('click', ev => { if (ev.target === ev.currentTarget) fecharFolhaSalao(); });
  $('btnBentoAgendar')?.addEventListener('click', () => {
    if (!$('secConfirmacao').hidden) recomecar();
    $('secServico')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('tileMeusHorarios')?.addEventListener('click', irParaMeuHorario);
  $('tileRepetir')?.addEventListener('click', () => {
    if (!$('secConfirmacao').hidden) recomecar();
    if (estado.ultimaReservaRebook) aplicarRebook(estado.ultimaReservaRebook);
    else $('secServico')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  const params = new URLSearchParams(location.search);
  estado.slug = (params.get('s') || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{3,60}$/.test(estado.slug)) return indisponivel();
  let r;
  try {
    estado.api = await resolverApi();
    estado.contaDlg = iniciarDialogoConta({
      dlg: $('dlgConta'),
      getApi: () => estado.api,
      getRedirectTo: () => urlMeusHorarios(estado.slug),
      getTokensExtras: () => (estado.ultimoTokenCriado ? [estado.ultimoTokenCriado] : []),
      onAuthChange: () => Promise.all([carregarFamilia(), atualizarBentoInicio()]),
      onToast: toast
    });
    $('navConta')?.addEventListener('click', () => estado.contaDlg.abrir());
    $('btnBentoConta')?.addEventListener('click', () => estado.contaDlg.abrir());
    $('btnSalvarNaConta')?.addEventListener('click', () => estado.contaDlg.abrir());

    const [cb, cfg, resCat] = await Promise.all([
      concluirCallbackAuth(estado.api),
      carregarConfigAuth(estado.api),
      chamar('')
    ]);
    estado.authConfig = cfg;
    if (cb && cb.concluido) toast('Conta conectada! Seus horários foram sincronizados.');
    else if (cb && cb.erro) aviso(cb.erro);
    r = resCat;
  } catch { r = null; }
  if (!r) { mostrar('carregando', false); return aviso(MSG_CONEXAO); }
  if (r.status !== 200) return r.status === 404 ? indisponivel() : (mostrar('carregando', false), aviso(mensagemDe(r)));
  estado.catalogo = r.corpo.data;
  guardarSlugSalao(estado.slug);
  guardarContatoSalao({ nome: estado.catalogo.salao.nome || '' });
  aplicarIdentidadePublica({
    apiBase: estado.api,
    slug: estado.slug,
    identidade: estado.catalogo.identidade,
    logoEl: $('logoSalao'),
    nomeSalao: estado.catalogo.salao.nome || ''
  });
  $('nomeSalao').textContent = estado.catalogo.salao.nome || 'Agendar horário';
  // Controlador dos dados: razão social e CNPJ do salão, quando cadastrados (D-037).
  const ctrl = (estado.catalogo.aviso && estado.catalogo.aviso.controlador) || {};
  $('avisoSalao').textContent = ctrl.nome || estado.catalogo.salao.nome || 'o salão';
  $('avisoCnpj').textContent = ctrl.cnpj ? `, CNPJ ${ctrl.cnpj}` : '';
  if (ctrl.contato) $('avisoContato').textContent = `Fale com o salão: ${ctrl.contato}.`;
  $('avisoVersao').textContent = (estado.catalogo.aviso && estado.catalogo.aviso.versao) || '—';
  document.title = `Agendar — ${estado.catalogo.salao.nome || 'salão'}`;
  renderServicos();
  mostrar('carregando', false);
  mostrar('fluxo');
  await Promise.all([carregarFamilia(), atualizarBentoInicio()]);
  const rebookParam = (params.get('rebook') || '').trim();
  if (rebookParam) aplicarRebook(rebookParam.split(',').map(x => x.trim()).filter(Boolean));
}

iniciar();
