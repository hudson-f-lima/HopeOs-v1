// Gestão > Equipe (só admin): quem acessa a empresa, com qual papel.
// O backend (/api/admin/*) valida tudo; aqui é só a interface.
import { api, onAuthContextChanged } from '../api.js';
import { state } from '../state.js';
import { escapeHtml, showBanner } from '../utils.js';

const ROLES = [
  ['admin', 'Admin'], ['gestor', 'Gestão'], ['recepcao', 'Recepção'], ['profissional', 'Profissional']
];
const el = id => document.getElementById(id);
let unidades = [];
// Equipe e unidades só são pedidas ao abrir o atalho Equipe pela primeira vez (antes: no boot,
// para uma tela escondida). Depois disso a lista se atualiza a cada mudança, como antes.
let primeiraCarga = null;
let carregadaEm = 0;
let versaoEquipe = 0;
onAuthContextChanged(() => {
  primeiraCarga = null; carregadaEm = 0; unidades = []; versaoEquipe++;
  el('listEquipe')?.replaceChildren();
});
function carregarAoAbrir() {
  if (carregadaEm && Date.now() - carregadaEm > 30000) primeiraCarga = null;
  if (!primeiraCarga) primeiraCarga = renderEquipe().then(ok => { if (!ok) primeiraCarga = null; });
  return primeiraCarga;
}

function roleOptions(selected) {
  return ROLES.map(([v, l]) => `<option value="${v}"${v === selected ? ' selected' : ''}>${l}</option>`).join('');
}
function profOptions(selected) {
  const profs = (state.catalog.profissionais || []).filter(p => p.ativo !== false);
  return '<option value="">— vincular ao cadastro —</option>' +
    profs.map(p => `<option value="${escapeHtml(p.id)}"${p.id === selected ? ' selected' : ''}>${escapeHtml(p.nome)}</option>`).join('');
}

function renderUnidades() {
  el('eqUnidades').innerHTML = unidades.filter(u => u.ativo !== false).map(u =>
    `<label class="filter-inline"><input type="checkbox" value="${escapeHtml(u.id)}" checked/> ${escapeHtml(u.nome)}</label>`).join('');
}

function renderLista(rows) {
  if (!rows.length) { el('listEquipe').innerHTML = '<p class="body-sm text-tertiary">Ninguém vinculado ainda.</p>'; return; }
  el('listEquipe').innerHTML = rows.map(m => `
    <div class="eq-row" data-id="${escapeHtml(m.id)}">
      <div class="eq-quem"><b>${escapeHtml((m.user && m.user.nome) || '—')}</b><span>${escapeHtml((m.user && m.user.email) || '')}</span><span class="eq-unidades">${escapeHtml((m.unit_ids || []).map(id => unidades.find(u => u.id === id)?.nome || 'Unidade não disponível').join(' · ') || 'Sem unidade atribuída')}</span></div>
      <div class="eq-ctrl">
        <select data-campo="role" aria-label="Papel">${roleOptions(m.role)}</select>
        ${m.role === 'profissional' ? `<select data-campo="profissionalId" aria-label="Cadastro de profissional">${profOptions(m.profissional_id)}</select>` : ''}
        <button type="button" class="chip${m.status === 'ativo' ? ' selected' : ''}" data-campo="status" data-valor="${m.status === 'ativo' ? 'inativo' : 'ativo'}">${m.status === 'ativo' ? 'Ativo' : 'Inativo'}</button>
      </div>
    </div>`).join('');
}

export async function renderEquipe() {
  if (!state.session || state.session.role !== 'admin') return;
  const contexto = state.session;
  const versao = versaoEquipe;
  el('listEquipe').setAttribute('aria-busy', 'true');
  try {
    const [rows, us] = await Promise.all([api('/admin/memberships'), api('/admin/unidades')]);
    if (state.session !== contexto || versao !== versaoEquipe) return false;
    unidades = us;
    renderUnidades();
    renderLista(rows);
    carregadaEm = Date.now();
    return true;
  } catch (err) {
    if (state.session !== contexto || versao !== versaoEquipe) return false;
    el('listEquipe').innerHTML = `<p class="body-sm" role="alert">${escapeHtml(err.message)}</p><button type="button" class="btn" data-equipe-retry>Tentar novamente</button>`;
    return false;
  } finally {
    if (state.session === contexto && versao === versaoEquipe) el('listEquipe').setAttribute('aria-busy', 'false');
  }
}

async function atualizar(id, body) {
  try {
    await api(`/admin/memberships/${id}`, { method: 'PATCH', body });
    showBanner('Acesso atualizado.', 'ok');
  } catch (err) {
    showBanner(err.message, 'error');
  }
  renderEquipe();
}

async function adicionar(ev) {
  ev.preventDefault();
  await carregarAoAbrir(); // as unidades do convite vêm dessa carga
  const role = el('eqRole').value;
  const body = {
    email: el('eqEmail').value.trim(),
    role,
    unitIds: [...el('eqUnidades').querySelectorAll('input:checked')].map(i => i.value)
  };
  if (role === 'profissional') {
    if (!el('eqProfissional').value) { el('eqErro').textContent = 'Escolha o cadastro de profissional desta pessoa.'; return; }
    body.profissionalId = el('eqProfissional').value;
  }
  el('eqErro').textContent = '';
  try {
    const r = await api('/admin/invites', { method: 'POST', body });
    el('eqEmail').value = '';
    showBanner(r.convidado ? 'Convite enviado por e-mail.' : 'Acesso concedido à conta existente.', 'ok');
    renderEquipe();
  } catch (err) {
    el('eqErro').textContent = err.message;
  }
}

export function initEquipe() {
  if (!state.session || state.session.role !== 'admin') return;
  el('subtabBtnEquipe')?.classList.remove('hidden');
  el('subtabBtnEquipe')?.addEventListener('click', carregarAoAbrir);
  el('eqProfissional').innerHTML = profOptions(null);
  el('eqRole').addEventListener('change', () => {
    el('eqProfField').classList.toggle('hidden', el('eqRole').value !== 'profissional');
    el('eqProfissional').innerHTML = profOptions(null);
  });
  el('formEquipe').addEventListener('submit', adicionar);
  el('listEquipe').addEventListener('change', ev => {
    const row = ev.target.closest('[data-id]');
    if (!row || !ev.target.dataset.campo) return;
    atualizar(row.dataset.id, { [ev.target.dataset.campo]: ev.target.value || null });
  });
  el('listEquipe').addEventListener('click', ev => {
    if (ev.target.closest('[data-equipe-retry]')) { primeiraCarga = null; carregarAoAbrir(); return; }
    const btn = ev.target.closest('button[data-campo="status"]');
    if (btn) atualizar(btn.closest('[data-id]').dataset.id, { status: btn.dataset.valor });
  });
}
