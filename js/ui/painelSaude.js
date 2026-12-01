// Saúde financeira do mês na folha Dinheiro (P2, D-105).
// Dados: GET /cockpit/saude?mes= (cascata do faturamento à contribuição antes de despesas, assinatura com
// taxa e comissão próprias, taxas por pagador, despesas/tributos/resultado indisponíveis). A tela só mostra
// o que a rota devolve; nenhum número é recalculado aqui. Só para painel:financeiro; carrega quando a folha
// Dinheiro abre (D-093), guardado por mês do Painel.
import { api } from '../api.js';
import { sessionPode } from '../state.js';
import { centsToBRL, escapeHtml } from '../utils.js';
import { avisoMensal, mesDoPainel } from './painelPeriodo.js';
import { registrarDetalhe } from './painelSobDemanda.js';

const el = id => document.getElementById(id);
let dados = null;
let falhou = false;
let pedido = 0;

const brl = v => escapeHtml(centsToBRL(Number(v) || 0));
const pct = v => (v === null || v === undefined ? '—' : String(v).replace('.', ',') + '%');

function linhaHtml(l) {
  const classe = 'saude-' + l.tipo;
  const valor = l.tipo === 'indisponivel' ? '<b class="saude-indisp">indisponível</b>' : '<b>' + brl(l.centavos) + '</b>';
  const marca = l.provisorio ? ' <span class="saude-prov">provisório</span>' : '';
  const sub = [l.nota, l.motivo].filter(Boolean).map(t => '<small>' + escapeHtml(t) + '</small>').join('');
  return '<li class="' + classe + '" data-saude="' + escapeHtml(l.chave) + '"><span class="comp-lista-nome">' + escapeHtml(l.rotulo) + marca + sub + '</span>' + valor + '</li>';
}

function render() {
  const bloco = el('saudeMes');
  if (!bloco) return;
  const corpo = el('saudeMesCorpo');
  if (!sessionPode('painel:financeiro')) { bloco.classList.add('hidden'); corpo.replaceChildren(); return; }
  bloco.classList.remove('hidden');
  if (!dados) {
    corpo.innerHTML = '<p class="empty-state">' + (falhou ? 'Não foi possível carregar a saúde financeira agora. Feche e abra de novo para tentar.' : 'Carregando…') + '</p>';
    return;
  }
  el('saudeMesAviso').textContent = avisoMensal(dados.mes);
  const t = dados.taxasPorPagador || {};
  const a = dados.assinatura || {};
  corpo.innerHTML = '<p class="comp-total">' + brl(dados.contribuicaoCentavos) + '</p>'
    + '<p class="din-contra">contribuição antes de despesas · <b>' + escapeHtml(pct(dados.margemContribuicaoPct)) + '</b> da receita</p>'
    + '<ul class="comp-lista din-lista saude-cascata">' + (dados.cascata || []).map(linhaHtml).join('') + '</ul>'
    + (a.regraProvisoria ? '<p class="ck-nota">Há cobrança de assinatura sem a regra gravada no pagamento: a comissão usa o cadastro atual do plano.</p>' : '')
    + '<h4 class="din-sub">Taxas por quem paga</h4><ul class="comp-lista din-lista saude-taxas">'
    + '<li><span class="comp-lista-nome">Salão: maquininhas das comandas</span><b>' + brl(t.salao && t.salao.itensCentavos) + '</b></li>'
    + '<li><span class="comp-lista-nome">Salão: cobranças de assinatura</span><b>' + brl(t.salao && t.salao.assinaturasCentavos) + '</b></li>'
    + '<li><span class="comp-lista-nome">Profissionais: gorjetas<small>' + escapeHtml((t.profissional && t.profissional.nota) || '') + '</small></span><b>' + brl(t.profissional && t.profissional.gorjetasCentavos) + '</b></li>'
    + (t.gorjetaDevolvidaCentavos ? '<li><span class="comp-lista-nome">Taxa de gorjeta devolvida em estorno<small>Perda do salão, fora da parte do salão.</small></span><b>' + brl(t.gorjetaDevolvidaCentavos) + '</b></li>' : '')
    + '</ul>'
    + '<h4 class="din-sub">Dinheiro que entrou</h4><ul class="comp-lista din-lista"><li><span class="comp-lista-nome">Recebido nas comandas<small>'
    + escapeHtml((dados.caixa && dados.caixa.nota) || '') + '</small></span><b>' + brl(dados.caixa && dados.caixa.recebidoCentavos) + '</b></li></ul>';
}

async function carregar() {
  const minha = ++pedido;
  if (!sessionPode('painel:financeiro')) { dados = null; render(); return true; }
  const mes = mesDoPainel();
  if (dados && dados.mes !== mes) dados = null;
  falhou = false; render();
  try {
    const r = await api('/cockpit/saude?mes=' + encodeURIComponent(mes));
    if (minha !== pedido) return true;
    dados = r; render();
    return true;
  } catch {
    if (minha !== pedido) return true;
    falhou = true; render();
    return false;
  }
}

export function initPainelSaude() {
  if (!el('saudeMes')) return;
  registrarDetalhe('saudeMes', { folhas: ['folhaDinheiro'], chave: mesDoPainel, carregar });
}
