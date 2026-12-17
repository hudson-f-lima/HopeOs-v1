// Ganhos por linha (D-095): só apresentação. Os valores, a variação e a evolução vêm prontos do servidor
// (backend/src/engines/insights/ganhosLinhas.js); aqui nada é recalculado, só formatado e escapado.
import { escapeHtml, centsToBRL } from '../utils.js';

const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export function rotuloMes(mes) {
  const [a, m] = String(mes || '').split('-');
  const abrev = MESES_CURTOS[Number(m) - 1];
  return abrev ? `${abrev}/${a}` : '';
}

const pct = p => String(Math.abs(p)).replace('.', ',');

// Variação contra o mês anterior: seta + texto (nunca só cor). Sem variação (sem mês anterior): vazio.
export function rotuloVariacao(v) {
  if (!v) return { texto: '', seta: '', sentido: '', leitura: '' };
  if (v.sentido === 'estavel') return { texto: 'igual ao mês anterior', seta: '=', sentido: 'estavel', leitura: 'igual ao mês anterior' };
  const alta = v.sentido === 'alta';
  const seta = alta ? '▲' : '▼';
  const sinal = alta ? '+' : '−';
  const valor = v.percentual === null || v.percentual === undefined ? `${sinal}${centsToBRL(Math.abs(v.deltaCentavos))}` : `${sinal}${pct(v.percentual)}%`;
  return { texto: `${seta} ${valor}`, seta, sentido: v.sentido, leitura: `${alta ? 'alta' : 'queda'} de ${v.percentual === null || v.percentual === undefined ? centsToBRL(Math.abs(v.deltaCentavos)) : `${pct(v.percentual)}%`} sobre o mês anterior` };
}

function htmlVariacao(v) {
  const r = rotuloVariacao(v);
  if (!r.texto) return '';
  return `<small class="gl-var gl-${escapeHtml(r.sentido)}" aria-label="${escapeHtml(r.leitura)}">${escapeHtml(r.texto)}</small>`;
}

export function htmlDestaque(g) {
  return `<div class="gl-hero">
    <p class="gl-hero-rotulo">Total do mês · ${escapeHtml(rotuloMes(g.mes))}</p>
    <p class="gl-hero-valor"><b id="ganhosTotal" data-total="${Number(g.totalCentavos) || 0}">${centsToBRL(g.totalCentavos)}</b>${htmlVariacao(g.variacaoTotal)}</p>
    <p class="gl-hero-nota">${g.anterior && g.anterior.temDados ? `Mês anterior (${escapeHtml(rotuloMes(g.anterior.mes))}): ${centsToBRL(g.anterior.totalCentavos)}` : 'Sem mês anterior para comparar.'} · <span id="ganhosAtendimentos">${Number(g.atendimentos) || 0}</span> atendimentos</p>
  </div>`;
}

function htmlLinha(l) {
  const negativo = l.valorCentavos < 0;
  return `<li class="gl-linha" data-linha="${escapeHtml(l.codigo)}" data-valor="${Number(l.valorCentavos) || 0}">
    <span class="gl-linha-nome">${escapeHtml(l.rotulo)}</span>
    <span class="gl-linha-valor"><b class="${negativo ? 'gl-neg' : ''}">${centsToBRL(l.valorCentavos)}</b>${htmlVariacao(l.variacao)}</span>
  </li>`;
}

export function htmlLinhas(g) {
  const ganho = (g.linhas || []).filter(l => l.grupo === 'ganho');
  const recebido = (g.linhas || []).filter(l => l.grupo === 'recebido');
  const prevista = g.aLiberar && g.aLiberar.assinaturaPrevistaCentavos;
  return `<h3 class="gl-titulo">Por linha</h3>
    <ul class="gl-linhas" id="ganhosLinhas">${ganho.map(htmlLinha).join('')}</ul>
    ${recebido.length ? `<h3 class="gl-titulo">Já saiu neste mês</h3><ul class="gl-linhas" id="ganhosRecebido">${recebido.map(htmlLinha).join('')}
      <li class="gl-linha gl-liquido" data-linha="liquido" data-valor="${Number(g.liquidoCentavos) || 0}"><span class="gl-linha-nome">Ainda a receber do mês</span><span class="gl-linha-valor"><b>${centsToBRL(g.liquidoCentavos)}</b></span></li></ul>` : ''}
    ${prevista ? `<p class="gl-aliberar" id="ganhosALiberar" data-valor="${Number(prevista) || 0}"><b>A liberar:</b> ${centsToBRL(prevista)} de comissão de assinaturas (libera depois do fim do ciclo de cada assinante; não entra no total).</p>` : ''}`;
}

// Mini barras dos 3 meses anteriores ao escolhido; a altura é proporcional ao maior valor positivo mostrado.
export function alturasEvolucao(evolucao = []) {
  const maior = Math.max(0, ...evolucao.map(e => Number(e.totalCentavos) || 0));
  return evolucao.map(e => ({ ...e, alturaPct: maior > 0 ? Math.round((Math.max(0, Number(e.totalCentavos) || 0) / maior) * 100) : 0 }));
}

export function htmlEvolucao(g) {
  const barras = alturasEvolucao(g.evolucao);
  if (!barras.length) return '';
  return `<h3 class="gl-titulo">Últimos 3 meses</h3>
    <div class="gl-evolucao" id="ganhosEvolucao" role="img" aria-label="Total dos três meses anteriores: ${escapeHtml(barras.map(b => `${rotuloMes(b.mes)} ${centsToBRL(b.totalCentavos)}`).join(', '))}">
      ${barras.map(b => `<div class="gl-barra-col" data-mes="${escapeHtml(b.mes)}" data-total="${Number(b.totalCentavos) || 0}">
        <span class="gl-barra-valor">${centsToBRL(b.totalCentavos)}</span>
        <span class="gl-barra-trilho"><span class="gl-barra${b.temDados ? '' : ' gl-barra-vazia'}" style="height:${Math.max(b.alturaPct, b.temDados ? 4 : 0)}%"></span></span>
        <span class="gl-barra-mes">${escapeHtml(rotuloMes(b.mes))}</span>
      </div>`).join('')}
    </div>`;
}

export function htmlEtapas(g) {
  if (!g.etapas || !g.etapas.length) return '';
  return `<h3 class="gl-titulo">Pagamento</h3>
    <ol class="gl-etapas" id="ganhosEtapas">${g.etapas.map(e => `<li class="gl-etapa${e.atual ? ' gl-etapa-atual' : ''}" data-etapa="${escapeHtml(e.codigo)}"${e.atual ? ' aria-current="step"' : ''}>
      <span class="gl-etapa-nome">${escapeHtml(e.rotulo)}</span><b>${centsToBRL(e.valorCentavos)}</b>
      ${e.codigo === 'aberto' ? '<small>saldo a pagar (histórico) · somente leitura; pague em "Pagar a equipe"</small>' : '<small>pagos e vales deste mês (pelo mês de referência)</small>'}
    </li>`).join('')}</ol>`;
}

// Extrato do mês (D-106): uma linha por lançamento; a soma é o total do mês (o servidor confere).
const TIPO_EXTRATO = { servico: 'Serviço', produto: 'Produto', gorjeta: 'Gorjeta', assinatura: 'Assinatura' };
export function htmlExtrato(g) {
  const ex = g.extrato;
  if (!ex || !ex.linhas || !ex.linhas.length) return '';
  const dia = d => `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}`;
  return `<details class="gl-extrato" id="ganhosExtrato"><summary>Ver extrato do mês (${ex.linhas.length} lançamento${ex.linhas.length > 1 ? 's' : ''})</summary>
    <ul class="gl-linhas">${ex.linhas.map(l => `<li class="gl-linha" data-extrato-tipo="${escapeHtml(l.tipo)}" data-valor="${Number(l.valorCentavos) || 0}">
      <span class="gl-linha-nome">${escapeHtml(dia(l.data))} · ${escapeHtml(TIPO_EXTRATO[l.tipo] || l.tipo)}${l.lancamento === 'estorno' ? ' estornado' : ''}<small>${escapeHtml(l.descricao || '')}${l.comandaId ? ' · comanda ' + escapeHtml(String(l.comandaId).slice(0, 8)) : ''}</small></span>
      <span class="gl-linha-valor"><b class="${l.valorCentavos < 0 ? 'gl-neg' : ''}">${centsToBRL(l.valorCentavos)}</b></span></li>`).join('')}
      <li class="gl-linha gl-liquido"><span class="gl-linha-nome">Soma do extrato</span><span class="gl-linha-valor"><b id="ganhosExtratoTotal">${centsToBRL(ex.totalCentavos)}</b></span></li>
    </ul>${ex.confereComTotal === false ? '<p class="gl-aliberar">A soma do extrato não bate com o total do mês. Avise o suporte.</p>' : ''}</details>`;
}

export function htmlGanhosLinhas(g) {
  return `${htmlDestaque(g)}${htmlLinhas(g)}${htmlExtrato(g)}${htmlEvolucao(g)}${htmlEtapas(g)}`;
}
