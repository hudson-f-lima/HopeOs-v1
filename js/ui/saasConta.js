import { api, onAuthContextChanged } from '../api.js';
import { formatarCentavosBRL } from '../api-base.js';
import { readCents, setMasked } from '../components/number-mask.js';
import { state, sessionPode } from '../state.js';
import { confirmAction, escapeHtml } from '../utils.js';

const el = id => document.getElementById(id);
const statusDaConta = {
  active: 'Ativa', pending_payment: 'Pagamento pendente', grace_period: 'Em carência',
  restricted: 'Restrita', suspended: 'Suspensa', canceled: 'Cancelada'
};
const avisos = {
  pending_payment: 'Pagamento pendente. Consulte a situação da cobrança na conta SaaS.',
  grace_period: 'Pagamento em atraso. Sua conta está no período de carência.',
  restricted: 'Conta restrita por inadimplência. O acesso aos dados fiscais continua disponível.',
  suspended: 'Conta suspensa por inadimplência. O acesso aos dados fiscais continua disponível.'
};
const indicadores = {
  webhooks_pending: 'Webhooks pendentes', webhooks_failed: 'Falhas de webhook',
  outbox_dead_letter: 'Eventos sem entrega', reconciliation_open: 'Divergências em aberto'
};
const canais = { sms: 'SMS', whatsapp: 'WhatsApp' };
const gerencia = () => state.session?.principal === 'user' && ['admin','gestor'].includes(state.session.role) && sessionPode('painel:financeiro');
const podeRecarregar = () => gerencia() && state.session.role === 'admin';
const linha = (nome, valor) => '<div><dt>' + escapeHtml(nome) + '</dt><dd>' + escapeHtml(String(valor ?? '—')) + '</dd></div>';
let contexto = 0;
let consulta = 0;
let tentativa = null;
let gravando = false;

function banner(status) {
  el('saasDunningTexto').textContent = avisos[status] || '';
  el('saasDunningBanner').classList.toggle('hidden', !Object.hasOwn(avisos, status));
  el('saasVerConta').classList.toggle('hidden', !gerencia());
}

function formulario() {
  return '<form id="formSaasRecarga" class="saas-recarga"><fieldset><legend>Nova recarga</legend>' +
    '<label>Canal<select id="saasCanal"><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option></select></label>' +
    '<label>Pagamento<select id="saasMetodo"><option value="pix">Pix</option><option value="card">Cartão</option></select></label>' +
    '<label>Valor da recarga<input id="saasValor" type="text" inputmode="numeric" autocomplete="off" data-mask="currency" value="R$ 0,00" required></label>' +
    '<button type="submit" class="btn btn-primary">Solicitar recarga</button></fieldset>' +
    '<p id="saasRecargaMsg" role="status" aria-live="polite"></p></form>';
}

function exibir(dados) {
  const wallet = dados.wallet || {};
  const permissoes = Object.entries(dados.entitlements || {}).filter(([,ativo]) => ativo === true);
  const saude = dados.health || {};
  el('saasContaConteudo').innerHTML =
    '<section class="card"><h3>Plano e unidades</h3><dl>' +
    linha('Plano', dados.plan?.name || dados.plan?.code || 'Sem plano') +
    linha('Situação', statusDaConta[dados.dunning?.status] || 'Não informada') +
    linha('Unidades ativas', dados.active_units) + linha('Unidades incluídas', dados.included_units) +
    linha('Mensalidade estimada', formatarCentavosBRL(dados.monthly_estimate_cents)) + '</dl>' +
    '<details><summary>Recursos habilitados</summary>' +
    (permissoes.length ? '<ul>' + permissoes.map(([nome]) => '<li>' + escapeHtml(nome.replace(/[_:]/g,' ')) + '</li>').join('') + '</ul>' :
       '<p>Nenhum recurso adicional habilitado.</p>') + '</details></section>' +
    '<section class="card"><h3>Carteira de mensagens</h3><dl>' +
    linha('Créditos SMS', formatarCentavosBRL(wallet.sms_credits_cents)) +
    linha('Créditos WhatsApp', formatarCentavosBRL(wallet.whatsapp_credits_cents)) +
    linha('Créditos reservados', formatarCentavosBRL(wallet.reserved_credits_cents)) +
    '</dl>' + (podeRecarregar() ? formulario() : '') + '</section>' +
    '<section class="card"><h3>Saúde operacional</h3><dl>' +
    Object.entries(indicadores).map(([chave,nome]) => linha(nome,saude[chave])).join('') + '</dl></section>';
  if (tentativa && el('formSaasRecarga')) {
    el('saasCanal').value = tentativa.canal;
    el('saasMetodo').value = tentativa.metodo;
    setMasked(el('saasValor'), tentativa.valor, 'cents');
  }
  banner(dados.dunning?.status);
}

async function carregar() {
  if (!gerencia() || gravando) return;
  const atual = ++consulta;
  el('saasContaConteudo').textContent = 'Carregando conta…';
  try {
    const dados = await api('/saas/overview');
    if (atual === consulta) exibir(dados);
  } catch (erro) {
    if (atual !== consulta) return;
    const area = el('saasContaConteudo');
    area.innerHTML = '<p role="alert"></p><button class="btn btn-secondary" type="button" data-saas-repetir>Tentar novamente</button>';
    area.querySelector('p').textContent = erro.message || 'Conta indisponível.';
  }
}

async function recarregar(ev) {
  if (ev.target.id !== 'formSaasRecarga') return;
  ev.preventDefault();
  if (!podeRecarregar() || gravando) return;
  const form = ev.target;
  const msg = el('saasRecargaMsg');
  const canal = el('saasCanal').value;
  const metodo = el('saasMetodo').value;
  const valor = readCents(el('saasValor'));
  if (!Number.isSafeInteger(valor) || valor <= 0) {
    msg.textContent = 'Informe um valor maior que zero.';
    el('saasValor').focus();
    return;
  }
  const atual = contexto;
  const chave = [canal, metodo, valor].join('/');
  if (tentativa && tentativa.chave !== chave) {
    msg.textContent = 'Há uma solicitação sem resposta. Repita com o canal, método e valor anteriores para consultar o resultado.';
    return;
  }
  gravando = true;
  form.querySelector('fieldset').disabled = true;
  try {
    if (!tentativa) {
      const aceitar = await confirmAction({ title: 'Solicitar recarga?',
        message: formatarCentavosBRL(valor) + ' para ' + canais[canal] + ', por ' + (metodo === 'pix' ? 'Pix.' : 'cartão.'),
        confirmLabel: 'Solicitar recarga' });
      if (atual !== contexto || !aceitar) return;
      tentativa = { chave, id: crypto.randomUUID(), canal, metodo, valor };
    }
    msg.textContent = 'Solicitando recarga…';
    const resp = await api('/saas/wallet/recharge-intent', { method: 'POST',
      body: { channel: canal, method: metodo, amount_cents: String(valor), requestKey: tentativa.id } });
    if (contexto !== atual) return;
    msg.textContent = 'Recarga de ' + formatarCentavosBRL(resp.amount_cents) + ' para ' + canais[canal] +
      (resp.status === 'settled' ? ' confirmada pelo provedor.' : ' solicitada. Aguarde a confirmação do pagamento.');
    tentativa = null;
    form.reset();
  } catch (erro) {
    if (contexto !== atual) return;
    if ([400,403,422].includes(erro.status)) tentativa = null;
    msg.textContent = erro.message || 'Sem confirmação. Tente novamente com os mesmos dados.';
  } finally {
    if (contexto === atual) {
      gravando = false;
      form.querySelector('fieldset').disabled = false;
    }
  }
}

export function initSaasConta() {
  if (state.session?.principal !== 'user') return;
  const atual = contexto;
  const botao = el('subtabBtnSaasConta');
  botao.classList.toggle('hidden', !gerencia());
  botao.addEventListener('click', carregar);
  el('saasVerConta').addEventListener('click', () => {
    el('navGestao').click();
    botao.click();
  });
  // Em teclados virtuais e físicos, o primeiro dígito entra sempre à direita
  // dos centavos, mesmo quando o navegador põe o cursor antes do prefixo.
  el('saasContaConteudo').addEventListener('beforeinput', ev => {
    const campo = ev.target;
    if (campo.id === 'saasValor' && ev.inputType === 'insertText' && /^\d+$/.test(ev.data) &&
        campo.selectionStart === campo.selectionEnd) {
      campo.setSelectionRange(campo.value.length, campo.value.length);
    }
  });
  el('saasContaConteudo').addEventListener('submit', recarregar);
  el('saasContaConteudo').addEventListener('click', ev => { if (ev.target.closest('[data-saas-repetir]')) carregar(); });
  onAuthContextChanged(() => {
    contexto++;
    consulta++;
    tentativa = null;
    gravando = false;
    botao.classList.add('hidden');
    el('saasContaConteudo').replaceChildren();
    banner(null);
  });
  const consultaInicial = consulta;
  api('/saas/dunning').then(dados => {
    if (atual === contexto && consultaInicial === consulta) banner(dados.status);
  }).catch(() => { /* A consulta da conta permite repetir quando o serviço voltar. */ });
}
