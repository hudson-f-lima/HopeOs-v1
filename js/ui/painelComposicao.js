// Gráficos nos cartões do Painel (D-091, parte 2: tela).
// Dados: GET /cockpit/composicao?mes= (assinatura / avulso / produtos do salão e de cada profissional, e o
// ticket médio contra o alvo). A tela só mostra o que a rota devolve; nada é calculado aqui além de
// proporções para desenhar. A rota exige painel:financeiro: só é chamada para quem tem essa permissão.
// Mostra: barra fina no cartão Dinheiro, bloco "De onde veio o dinheiro" na folha Dinheiro, ranking da
// equipe na folha Equipe e "N no alvo de M" no cartão Equipe. Nome vindo do banco sempre por escapeHtml.
import { api } from '../api.js';
import { stateBus, sessionPode } from '../state.js';
import { centsToBRL, escapeHtml, todayStr } from '../utils.js';

const el = id => document.getElementById(id);

// As três partes, sempre nesta ordem e com o mesmo rótulo em texto (a cor não é a única pista).
const PARTES = [
  { rotulo: 'Assinatura', classe: 'comp-assinatura' },
  { rotulo: 'Avulso', classe: 'comp-avulso' },
  { rotulo: 'Produtos', classe: 'comp-produtos' }
];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const FAIXAS = {
  abaixo: ['↓', 'abaixo do alvo', 'comp-faixa-abaixo'],
  perto: ['≈', 'perto do alvo', 'comp-faixa-perto'],
  no_alvo: ['✓', 'no alvo', 'comp-faixa-alvo'],
  sem_dado: ['–', 'sem atendimento no mês', 'comp-faixa-sem']
};

let composicao = null;   // última resposta da rota; null = ainda não veio ou não se aplica
let falhou = false;
let pedido = 0;          // descarta resposta antiga quando outra consulta começou depois

const mesTxt = aaaamm => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(aaaamm)) ? MESES[Number(aaaamm.slice(5, 7)) - 1] + ' de ' + aaaamm.slice(0, 4) : '');
const valoresDe = (obj, assinatura) => [obj[assinatura], obj.avulsoCentavos, obj.produtosCentavos].map(v => (Number.isFinite(Number(v)) ? Number(v) : 0));
const positivos = valores => valores.map(v => Math.max(0, v));
const somar = valores => valores.reduce((s, v) => s + v, 0);
function pctTxt(valor, soma) {
  if (!(soma > 0) || !(valor > 0)) return '0%';
  const p = valor * 100 / soma;
  return p < 1 ? '<1%' : Math.round(p) + '%';
}
const rotuloAria = valores => PARTES.map((p, i) => p.rotulo + ' ' + centsToBRL(valores[i])).join(', ');

// Barra segmentada. `escala` (ranking): o tamanho da barra inteira, em relação ao maior total.
// As partes usam flex-grow com o valor em centavos, então a largura segue a proporção exata dos valores.
function barraHtml(valores, { escala = 1, rotulo = true } = {}) {
  const pos = positivos(valores);
  const soma = somar(pos);
  if (!(soma > 0)) return '';
  const partes = pos.map((v, i) => (v > 0
    ? '<span class="comp-seg ' + PARTES[i].classe + '" data-centavos="' + v + '" style="flex:' + v + ' 1 0"></span>'
    : '')).join('');
  return '<span class="comp-barra"' + (rotulo ? ' role="img" aria-label="' + escapeHtml(rotuloAria(valores)) + '"' : ' aria-hidden="true"')
    + ' style="width:' + Math.max(1, Math.min(100, escala * 100)).toFixed(2) + '%">' + partes + '</span>';
}

const legendaHtml = () => '<span class="comp-legenda">' + PARTES.map(p =>
  '<span class="comp-legenda-item"><span class="comp-ponto ' + p.classe + '" aria-hidden="true"></span>' + p.rotulo + '</span>').join('') + '</span>';

// ---- Cartão Dinheiro (face) ----
function renderFaceDinheiro() {
  const caixa = el('bentoDinheiroComp');
  if (!caixa) return;
  const s = composicao && composicao.salao;
  if (!s) { caixa.classList.add('hidden'); caixa.replaceChildren(); return; }
  const valores = valoresDe(s, 'assinaturaCentavos');
  caixa.classList.remove('hidden');
  caixa.innerHTML = somar(positivos(valores)) > 0 && s.totalCentavos > 0
    ? barraHtml(valores, { rotulo: false }) + '<span class="comp-face-legenda">Assinatura · Avulso · Produtos</span>'
    : '<span class="comp-face-legenda">Sem receita no mês ainda.</span>';
}

// ---- Folha Dinheiro: "De onde veio o dinheiro" ----
function renderFolhaDinheiro() {
  const bloco = el('compDinheiro');
  if (!bloco) return;
  const corpo = el('compDinheiroCorpo');
  if (falhou && !composicao) {
    bloco.classList.remove('hidden');
    corpo.innerHTML = '<p class="empty-state">Não foi possível carregar a composição da receita agora.</p>';
    return;
  }
  const s = composicao && composicao.salao;
  if (!s) { bloco.classList.add('hidden'); corpo.replaceChildren(); return; }
  bloco.classList.remove('hidden');
  el('compDinheiroMes').textContent = mesTxt(composicao.mes);
  const valores = valoresDe(s, 'assinaturaCentavos');
  const soma = somar(positivos(valores));
  if (!(soma > 0) || !(s.totalCentavos > 0)) { corpo.innerHTML = '<p class="empty-state">Sem receita no mês ainda.</p>'; return; }
  const c = s.conciliacaoCockpit || {};
  corpo.innerHTML = '<p class="comp-total">' + escapeHtml(centsToBRL(s.totalCentavos)) + '</p>'
    + barraHtml(valores)
    + '<ul class="comp-lista">' + PARTES.map((p, i) => '<li><span class="comp-ponto ' + p.classe + '" aria-hidden="true"></span>'
      + '<span class="comp-lista-nome">' + p.rotulo + '</span>'
      + '<b>' + escapeHtml(centsToBRL(valores[i])) + '</b>'
      + '<span class="comp-lista-pct">' + escapeHtml(pctTxt(valores[i], soma)) + '</span></li>').join('') + '</ul>'
    + '<p class="ck-nota">A assinatura entra pela cobrança paga, já sem a taxa, e por isso não soma com a receita do Cockpit, que vem só das comandas.</p>'
    + (s.naoAtribuidoCentavos > 0
      ? '<p class="ck-nota">' + escapeHtml(centsToBRL(s.naoAtribuidoCentavos)) + ' não estão em nenhum profissional: ciclo pago sem atendimento, produto sem vendedor ou profissional inativo.</p>'
      : '')
    + (c.nota
      ? '<details class="comp-detalhe"><summary>Como a conta fecha</summary><p class="ck-nota">' + escapeHtml(c.nota) + '</p>'
        + '<p class="ck-nota">Receita do Cockpit: ' + escapeHtml(centsToBRL(c.receitaCockpitCentavos)) + '. Avulso mais produtos: '
        + escapeHtml(centsToBRL(c.avulsoMaisProdutosCentavos)) + '. Diferença: ' + escapeHtml(centsToBRL(c.diferencaCentavos)) + '.</p></details>'
      : '');
}

// ---- Folha Equipe: ranking com a faixa do ticket ----
function faixaDe(p) {
  const [icone, texto, classe] = FAIXAS[p.faixa] || FAIXAS.sem_dado;
  // Sem alvo para comparar (e com atendimento no mês): o texto não pode dizer "sem atendimento".
  const rotulo = p.faixa === 'sem_dado' && p.comandas > 0 ? 'sem alvo para comparar' : texto;
  return '<span class="comp-selo ' + classe + '"><span aria-hidden="true">' + icone + '</span> ' + rotulo + '</span>';
}

function alvoTxt(alvo) {
  if (!alvo) return '';
  if (alvo.centavos === null || alvo.centavos === undefined) return alvo.motivo || 'Sem base suficiente para o alvo do ticket.';
  const base = mesTxt(alvo.baseMes);
  return 'Alvo do ticket: ' + centsToBRL(alvo.centavos) + ' (média dos ' + alvo.n + ' que mais faturaram em ' + (base || 'o mês anterior') + ')';
}

function renderFolhaEquipe() {
  const bloco = el('compEquipe');
  if (!bloco) return;
  const lista = el('compEquipeLista');
  const alvoEl = el('compEquipeAlvo');
  if (falhou && !composicao) {
    bloco.classList.remove('hidden');
    alvoEl.textContent = '';
    lista.innerHTML = '<li class="empty-state">Não foi possível carregar o ranking agora.</li>';
    return;
  }
  if (!composicao) { bloco.classList.add('hidden'); lista.replaceChildren(); return; }
  bloco.classList.remove('hidden');
  alvoEl.textContent = alvoTxt(composicao.alvo);
  const equipe = (composicao.profissionais || []).map(p => ({ p, valores: valoresDe(p, 'assinaturaAtribuidaCentavos') }))
    .map(x => ({ ...x, soma: somar(positivos(x.valores)) }))
    .sort((a, b) => b.p.totalCentavos - a.p.totalCentavos || String(a.p.nome).localeCompare(String(b.p.nome)));
  if (!equipe.length) { lista.innerHTML = '<li class="empty-state">Nenhum profissional ativo.</li>'; return; }
  const maior = Math.max(0, ...equipe.map(x => x.soma));
  lista.innerHTML = equipe.map(({ p, valores, soma }) => '<li class="comp-pessoa">'
    + '<div class="comp-pessoa-topo"><span class="comp-pessoa-nome">' + escapeHtml(p.nome) + '</span>'
    + '<b class="comp-pessoa-total">' + escapeHtml(centsToBRL(p.totalCentavos)) + '</b></div>'
    + (soma > 0 ? '<span class="comp-trilho">' + barraHtml(valores, { escala: soma / maior }) + '</span>' : '<span class="comp-sem-receita">Sem receita no mês.</span>')
    + '<div class="comp-pessoa-base"><span class="comp-ticket">Ticket médio '
    + escapeHtml(p.comandas > 0 ? centsToBRL(p.ticketMedioCentavos) : '—') + '</span>' + faixaDe(p) + '</div></li>').join('');
}

// ---- Cartão Equipe (face): "N no alvo de M", só se o alvo existir ----
function renderFaceEquipe() {
  const linha = el('bentoEquipeAlvo');
  if (!linha) return;
  const alvo = composicao && composicao.alvo;
  if (!alvo || alvo.centavos === null || alvo.centavos === undefined) { linha.classList.add('hidden'); linha.textContent = ''; return; }
  const comAtendimento = (composicao.profissionais || []).filter(p => p.faixa !== 'sem_dado');
  const noAlvo = comAtendimento.filter(p => p.faixa === 'no_alvo').length;
  linha.textContent = noAlvo + ' no alvo de ' + comAtendimento.length + ' · ticket médio';
  linha.classList.remove('hidden');
}

function renderTudo() {
  renderFaceDinheiro(); renderFolhaDinheiro(); renderFolhaEquipe(); renderFaceEquipe();
}

// Consulta a composição do mês do Painel. Só para quem tem painel:financeiro (a recepção nem chama).
async function atualizarComposicao(dadosCockpit) {
  const minha = ++pedido;
  if (!sessionPode('painel:financeiro')) { composicao = null; falhou = false; renderTudo(); return; }
  const fimDoMes = dadosCockpit && dadosCockpit.ocupacaoMes && dadosCockpit.ocupacaoMes.ate;
  const mes = (typeof fimDoMes === 'string' && fimDoMes.length >= 7 ? fimDoMes : todayStr()).slice(0, 7);
  try {
    const resposta = await api('/cockpit/composicao?mes=' + encodeURIComponent(mes));
    if (minha !== pedido || !sessionPode('painel:financeiro')) return;
    composicao = resposta; falhou = false;
  } catch {
    if (minha !== pedido) return;
    falhou = true; // mantém o que já estava na tela, se houver
  }
  renderTudo();
}

export function initPainelComposicao() {
  if (!el('compDinheiro') && !el('compEquipe')) return;
  // O Painel já atualiza o Cockpit ao abrir a aba; a composição acompanha a mesma atualização.
  stateBus.addEventListener('cockpit:dados', ev => {
    const d = ev.detail || {};
    if (d.dados) atualizarComposicao(d.dados);
    else { pedido++; composicao = null; falhou = !!d.erro; renderTudo(); }
  });
}
