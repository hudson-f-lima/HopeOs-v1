// Preferências do Painel por intenção (P6, D-109): fixar cartões no topo, esconder cartões e voltar ao padrão.
// Guardadas NO APARELHO (localStorage, opção A do dono), por pessoa e por salão: trocar de celular ou limpar os
// dados do navegador volta ao padrão. Nada vai ao servidor; nenhuma permissão muda: um cartão que o papel não vê
// continua escondido pela regra de acesso (painelBento.atualizarCartoes), e a preferência só esconde a mais.
// Regras:
//   - "Precisa de você" é sempre o primeiro e NUNCA some (os alertas urgentes moram nele);
//   - fixados vêm logo depois, na ordem padrão entre si; o resto segue a ordem padrão;
//   - esconder um cartão não impede abrir a folha dele por um atalho (ex.: "Fechar caixa" no Precisa de você).
import { state, stateBus, sessionPode } from '../state.js';

const el = id => document.getElementById(id);
const SEMPRE = 'bentoPrecisa';
const CLASSE_OCULTO = 'bento-oculto';
let ordemPadrao = null; // ids dos cartões na ordem do HTML

const chave = () => {
  const s = state.session;
  return s && s.user_id ? `hopeos.painel.preferencias.v1:${s.empresa_id || ''}:${s.user_id}` : null;
};
// Prévia M28.2: somente gestão com alcance total e uma unidade ativa comprovada.
export function podePreviaRaioX() {
  const s = state.session;
  return Boolean(s?.principal === 'user' && ['admin', 'gestor'].includes(s.role) &&
    sessionPode('painel:financeiro', true) &&
    s.empresas?.find(e => e.empresa_id === s.empresa_id)?.unidades?.length === 1);
}
const lista = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

export function lerPreferencias() {
  const k = chave();
  if (!k) return { fixados: [], ocultos: [], raioHibrido: false };
  try {
    const p = JSON.parse(localStorage.getItem(k) || '{}');
    return { fixados: lista(p.fixados), ocultos: lista(p.ocultos).filter(id => id !== SEMPRE), raioHibrido: p.raioHibrido === true };
  } catch { return { fixados: [], ocultos: [], raioHibrido: false }; }
}

function gravar(prefs) {
  const k = chave();
  if (!k) return;
  try { localStorage.setItem(k, JSON.stringify({ fixados: prefs.fixados, ocultos: prefs.ocultos.filter(id => id !== SEMPRE), raioHibrido: prefs.raioHibrido === true })); } catch { /* sem armazenamento: vale só nesta tela */ }
}

function limpar() {
  const k = chave();
  if (k) try { localStorage.removeItem(k); } catch { /* nada a fazer */ }
}

// Ordem final: Precisa de você, fixados (na ordem padrão), o resto (na ordem padrão).
export function ordemComPreferencias(padrao, prefs) {
  const fix = new Set(prefs.fixados);
  const resto = padrao.filter(id => id !== SEMPRE);
  return [SEMPRE].filter(id => padrao.includes(id)).concat(resto.filter(id => fix.has(id)), resto.filter(id => !fix.has(id)));
}

export function aplicarPreferencias() {
  const grade = el('painelBento');
  if (!grade) return;
  if (!ordemPadrao) ordemPadrao = [...grade.querySelectorAll('.bento-card')].map(c => c.id);
  const prefs = lerPreferencias();
  for (const id of ordemComPreferencias(ordemPadrao, prefs)) {
    const c = el(id);
    if (!c) continue;
    grade.appendChild(c);
    c.classList.toggle(CLASSE_OCULTO, id !== SEMPRE && prefs.ocultos.includes(id));
    c.classList.toggle('bento-fixado', prefs.fixados.includes(id));
  }
  const raio = el('painelRaioX'); // o Raio-X acompanha o cartão Dinheiro, onde quer que ele fique
  if (raio) {
    raio.classList.toggle(CLASSE_OCULTO, prefs.ocultos.includes('bentoDinheiro'));
    el('bentoDinheiro')?.after(raio);
  }
  renderPainelPersonalizar();
}

// Lista de ajuste: só os cartões que o papel vê (sem a classe `hidden` da regra de acesso).
function renderPainelPersonalizar() {
  const corpo = el('personalizarLista');
  if (!corpo || !ordemPadrao) return;
  const prefs = lerPreferencias();
  const visiveis = ordemPadrao.filter(id => el(id) && !el(id).classList.contains('hidden'));
  corpo.replaceChildren(...visiveis.map(id => {
    const titulo = (el(id).querySelector('.bento-titulo')?.childNodes[0]?.textContent || id).trim();
    const li = document.createElement('li');
    li.className = 'personalizar-linha';
    li.dataset.cartao = id;
    const nome = document.createElement('span');
    nome.className = 'personalizar-nome';
    nome.textContent = titulo;
    li.appendChild(nome);
    const caixa = (rotulo, marcado, desligado, tipo) => {
      const l = document.createElement('label');
      const i = document.createElement('input');
      i.type = 'checkbox'; i.checked = marcado; i.disabled = desligado; i.dataset.pref = tipo;
      l.append(i, document.createTextNode(' ' + rotulo));
      return l;
    };
    if (id === SEMPRE) {
      li.appendChild(caixa('Sempre visível', true, true, 'mostrar'));
    } else {
      li.appendChild(caixa('Mostrar', !prefs.ocultos.includes(id), false, 'mostrar'));
      li.appendChild(caixa('Fixar no topo', prefs.fixados.includes(id), false, 'fixar'));
    }
    return li;
  }));
  if (podePreviaRaioX()) {
    const li = document.createElement('li');
    li.className = 'personalizar-linha raio-previa-opcao';
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.id = 'prefRaioHibrido'; input.checked = prefs.raioHibrido;
    label.append(input, document.createTextNode(' Prévia Raio-X híbrido (Financeiro)'));
    li.appendChild(label); corpo.appendChild(li);
  }
}

function alternar(id, tipo, ligado) {
  if (id === SEMPRE) return;
  const prefs = lerPreferencias();
  const tira = (arr, x) => arr.filter(v => v !== x);
  if (tipo === 'mostrar') prefs.ocultos = ligado ? tira(prefs.ocultos, id) : tira(prefs.ocultos, id).concat(id);
  if (tipo === 'fixar') prefs.fixados = ligado ? tira(prefs.fixados, id).concat(id) : tira(prefs.fixados, id);
  gravar(prefs);
  aplicarPreferencias();
  const aviso = el('personalizarMsg');
  if (aviso) aviso.textContent = 'Preferência guardada neste aparelho.';
}

export function initPainelPreferencias() {
  const botao = el('btnPersonalizarPainel');
  const painel = el('painelPersonalizar');
  if (!botao || !painel) return;
  botao.addEventListener('click', () => {
    const abrir = painel.classList.contains('hidden');
    painel.classList.toggle('hidden', !abrir);
    botao.setAttribute('aria-expanded', String(abrir));
    if (abrir) { renderPainelPersonalizar(); el('personalizarMsg').textContent = ''; }
  });
  el('personalizarLista').addEventListener('change', ev => {
    const i = ev.target;
    if (i.id === 'prefRaioHibrido' && podePreviaRaioX()) {
      const prefs = lerPreferencias(); prefs.raioHibrido = i.checked; gravar(prefs);
      aplicarPreferencias(); stateBus.dispatchEvent(new CustomEvent('painel:preferencias'));
      el('personalizarMsg').textContent = 'Preferência guardada neste aparelho.';
      el('prefRaioHibrido')?.focus();
      return;
    }
    const li = i.closest('[data-cartao]');
    if (li && i.dataset.pref) alternar(li.dataset.cartao, i.dataset.pref, i.checked);
  });
  el('btnRestaurarPainel').addEventListener('click', () => {
    limpar();
    aplicarPreferencias();
    stateBus.dispatchEvent(new CustomEvent('painel:preferencias'));
    el('personalizarMsg').textContent = 'Painel de volta ao padrão.';
  });
}
