// Dinheiro do mês na folha Dinheiro (P1, D-102).
// Dados: GET /cockpit/dinheiro?mes= (série diária do faturamento, realizado acumulado × meta acumulada
// pela escala, categorias que somam e o que fica ao lado). A tela só desenha o que a rota devolve: nenhum
// número é recalculado aqui, só a posição dos pontos no gráfico. Rota de painel:financeiro: quem não tem
// a permissão nem chama. Carrega quando a folha Dinheiro abre (D-093), guardado por mês do Painel.
import { api } from '../api.js';
import { sessionPode } from '../state.js';
import { centsToBRL, escapeHtml } from '../utils.js';
import { avisoMensal, mesDoPainel } from './painelPeriodo.js';
import { registrarDetalhe } from './painelSobDemanda.js';

const el = id => document.getElementById(id);
const L = 320; const A = 140; const M = { e: 4, d: 4, t: 8, b: 16 }; // viewBox do gráfico e margens

let dados = null;
let falhou = false;
let pedido = 0;

const brl = v => escapeHtml(centsToBRL(Number(v) || 0));
const diaMes = d => String(d).slice(8, 10) + '/' + String(d).slice(5, 7);
function horaTxt(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

// Coordenadas: x pelo índice do dia, y pela faixa [mínimo, máximo] dos dois valores (o realizado pode
// ficar negativo num mês só de estornos).
function grafico(r) {
  const serie = r.serie || [];
  const comMeta = serie.some(p => p.metaAcumCentavos !== null && p.metaAcumCentavos !== undefined);
  const valores = serie.flatMap(p => [p.realizadoAcumCentavos, comMeta ? p.metaAcumCentavos : null]).filter(v => v !== null && v !== undefined).map(Number);
  if (!serie.length || !valores.length) return '';
  const min = Math.min(0, ...valores);
  const max = Math.max(1, ...valores);
  const x = k => M.e + (serie.length > 1 ? (k * (L - M.e - M.d)) / (serie.length - 1) : 0);
  const y = v => M.t + ((max - Number(v)) * (A - M.t - M.b)) / (max - min || 1);
  const linha = campo => serie.map((p, k) => (p[campo] === null || p[campo] === undefined ? null : x(k).toFixed(1) + ',' + y(p[campo]).toFixed(1))).filter(Boolean).join(' ');
  const kAte = serie.findIndex(p => p.data === r.ate);
  const fimReal = kAte >= 0 ? serie[kAte] : null;
  const desc = 'Realizado acumulado ' + centsToBRL(r.realizadoCentavos)
    + (comMeta && r.meta.metaAteHojeCentavos !== null ? ', meta acumulada até ' + diaMes(r.ate) + ' ' + centsToBRL(r.meta.metaAteHojeCentavos) + ', meta do mês ' + centsToBRL(r.meta.metaMesCentavos) : ', sem meta cadastrada');
  return '<svg class="din-grafico" viewBox="0 0 ' + L + ' ' + A + '" role="img" aria-label="' + escapeHtml(desc) + '" preserveAspectRatio="none">'
    + (min < 0 ? '<line class="din-zero" x1="' + M.e + '" x2="' + (L - M.d) + '" y1="' + y(0).toFixed(1) + '" y2="' + y(0).toFixed(1) + '"/>' : '')
    + (comMeta ? '<polyline class="din-linha-meta" points="' + linha('metaAcumCentavos') + '"/>' : '')
    + '<polyline class="din-linha-real" points="' + linha('realizadoAcumCentavos') + '"/>'
    + (fimReal ? '<circle class="din-ponto" r="3.5" cx="' + x(kAte).toFixed(1) + '" cy="' + y(fimReal.realizadoAcumCentavos).toFixed(1) + '"/>' : '')
    + '<text class="din-eixo" x="' + M.e + '" y="' + (A - 3) + '">' + escapeHtml(diaMes(serie[0].data)) + '</text>'
    + '<text class="din-eixo" x="' + (L - M.d) + '" y="' + (A - 3) + '" text-anchor="end">' + escapeHtml(diaMes(serie[serie.length - 1].data)) + '</text>'
    + '</svg>'
    + '<span class="comp-legenda din-legenda"><span class="comp-legenda-item"><span class="din-traco din-traco-real" aria-hidden="true"></span>Realizado</span>'
    + (comMeta ? '<span class="comp-legenda-item"><span class="din-traco din-traco-meta" aria-hidden="true"></span>Meta acumulada (estimativa)</span>' : '') + '</span>';
}

function resumo(r) {
  const m = r.meta || {};
  if (m.metaAteHojeCentavos === null || m.metaAteHojeCentavos === undefined) {
    return '<p class="comp-total">' + brl(r.realizadoCentavos) + '</p><p class="ck-nota">' + escapeHtml(m.motivo || 'Sem meta para comparar.') + '</p>';
  }
  const dif = Number(m.diferencaCentavos) || 0;
  const rotulo = r.mesCorrente ? 'esperado até hoje' : 'meta do mês';
  return '<p class="comp-total">' + brl(r.realizadoCentavos) + '</p>'
    + '<p class="din-contra">de ' + brl(m.metaAteHojeCentavos) + ' ' + rotulo
    + (m.percentualDaMetaAteHoje !== null ? ' · <b>' + escapeHtml(String(m.percentualDaMetaAteHoje).replace('.', ',')) + '%</b>' : '') + '</p>'
    + '<p class="din-dif ' + (dif >= 0 ? 'din-acima' : 'din-abaixo') + '">' + (dif >= 0 ? '▲ ' + brl(dif) + ' acima' : '▼ ' + brl(-dif) + ' abaixo') + ' do esperado</p>';
}

function categorias(r) {
  const c = r.categorias || {};
  const itens = (c.itens || []).map(i => '<li><span class="comp-lista-nome">' + escapeHtml(i.rotulo) + '</span><b>' + brl(i.centavos) + '</b></li>').join('');
  const dif = c.conciliacao && Number(c.conciliacao.diferencaCentavos);
  return '<h4 class="din-sub">Somam o faturamento</h4><ul class="comp-lista din-lista">' + itens
    + '<li class="din-total"><span class="comp-lista-nome">Faturamento</span><b>' + brl(c.totalCentavos) + '</b></li></ul>'
    + (dif ? '<p class="ck-nota">Os itens não fecham com as comandas por ' + brl(dif) + '. Avise o suporte.</p>' : '');
}

function aoLado(r) {
  const linhas = (r.aoLado || []).map(x => '<li><span class="comp-lista-nome">' + escapeHtml(x.rotulo)
    + (x.nota ? '<small>' + escapeHtml(x.nota) + '</small>' : '') + (x.motivo ? '<small>' + escapeHtml(x.motivo) + '</small>' : '') + '</span>'
    + '<b>' + (x.centavos === null || x.centavos === undefined ? 'indisponível' : brl(x.centavos)) + '</b></li>').join('');
  return '<h4 class="din-sub">Ao lado (não somam)</h4><ul class="comp-lista din-lista din-ao-lado">' + linhas + '</ul>';
}

function tabelaDias(r) {
  const dias = (r.serie || []).filter(p => p.realizadoAcumCentavos !== null && p.realizadoAcumCentavos !== undefined);
  if (!dias.length) return '';
  return '<details class="comp-detalhe"><summary>Ver dia a dia</summary><table class="din-tabela"><thead><tr><th scope="col">Dia</th><th scope="col">No dia</th><th scope="col">Acumulado</th><th scope="col">Meta acumulada</th></tr></thead><tbody>'
    + dias.map(p => '<tr><th scope="row">' + escapeHtml(diaMes(p.data)) + '</th><td>' + brl(p.realizadoDiaCentavos) + '</td><td>' + brl(p.realizadoAcumCentavos) + '</td><td>'
      + (p.metaAcumCentavos === null || p.metaAcumCentavos === undefined ? '—' : brl(p.metaAcumCentavos)) + '</td></tr>').join('')
    + '</tbody></table></details>';
}

function render() {
  const bloco = el('dinheiroMes');
  if (!bloco) return;
  const corpo = el('dinheiroMesCorpo');
  if (!sessionPode('painel:financeiro')) { bloco.classList.add('hidden'); corpo.replaceChildren(); return; }
  bloco.classList.remove('hidden');
  if (!dados) {
    corpo.innerHTML = '<p class="empty-state">' + (falhou ? 'Não foi possível carregar o dinheiro do mês agora. Feche e abra de novo para tentar.' : 'Carregando…') + '</p>';
    return;
  }
  el('dinheiroMesAviso').textContent = avisoMensal(dados.mes);
  const m = dados.meta || {};
  corpo.innerHTML = resumo(dados) + grafico(dados)
    + (m.nota ? '<p class="ck-nota">' + escapeHtml(m.nota) + '</p>' : '')
    + categorias(dados) + aoLado(dados) + tabelaDias(dados)
    + (dados.geradoEm ? '<p class="ck-nota din-atualizado">Atualizado às ' + escapeHtml(horaTxt(dados.geradoEm)) + '</p>' : '');
}

async function carregar() {
  const minha = ++pedido;
  if (!sessionPode('painel:financeiro')) { dados = null; render(); return true; }
  const mes = mesDoPainel();
  if (dados && dados.mes !== mes) dados = null;
  falhou = false; render();
  try {
    const r = await api('/cockpit/dinheiro?mes=' + encodeURIComponent(mes));
    if (minha !== pedido) return true;
    dados = r; render();
    return true;
  } catch {
    if (minha !== pedido) return true;
    falhou = true; render();
    return false;
  }
}

export function initPainelDinheiro() {
  if (!el('dinheiroMes')) return;
  registrarDetalhe('dinheiroMes', { folhas: ['folhaDinheiro'], chave: mesDoPainel, carregar });
}
