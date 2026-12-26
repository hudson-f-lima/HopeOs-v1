// Período único do Painel (D-092). Um seletor no topo (o da D-088, tipo "passado", até 92 dias) e todos os
// cartões e folhas leem o mesmo início e fim daqui. Padrão: "Este mês" (1º do mês até hoje), que é o que o
// Cockpit, a composição e a cota-parte já mostravam.
// Três tipos de conta, cada uma diz qual período usa:
//   - período: recebe início e fim (ocupação, margem, indicadores de clientes);
//   - mensal: só existe por mês (Cockpit, composição, cota-parte, CSV do contador): usa o mês do FIM do período
//     e escreve "Mostrando <mês> (esta conta é mensal)";
//   - hoje: é de hoje por natureza (Precisa de você, caixa, ritmo, oportunidades, quem chamar): não segue o período.
// Trocar o período avisa 'painel:periodo' no stateBus; quem depende dele recarrega sem recarregar a página.
import { state, stateBus, sessionPode } from '../state.js';
import { todayStr } from '../utils.js';
import { createHopeDateCalendar, PAINEL_PRESETS } from './components/dateCalendar.js';
import { resolvePresetRange, formatRange, MAX_RANGE_DAYS } from '../calendar-grid.js';

const el = id => document.getElementById(id);
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

// Escopo de cada cartão (o texto aparece ao lado do título). Caixa e Agenda já dizem o período no próprio cartão.
const ESCOPO_DOS_CARTOES = {
  bentoPrecisa: 'hoje',
  bentoDinheiro: 'mensal',
  bentoClientes: 'hoje',
  bentoEquipe: 'mensal',
  bentoComandas: 'hoje'
};

let seletor = null;
let periodo = null;      // { inicio, fim } escolhido; null = padrão
let sessaoDoPeriodo = null;

const padrao = () => { const r = resolvePresetRange('month_to_date', todayStr()); return { inicio: r.start, fim: r.end }; };

// Outra pessoa entrou no mesmo aparelho: o período volta ao padrão.
function conferirSessao() {
  if (state.session === sessaoDoPeriodo) return;
  sessaoDoPeriodo = state.session;
  periodo = null;
  seletor?.reset();
}

export function periodoPainel() {
  conferirSessao();
  return { ...(periodo || padrao()) };
}

// Mês das contas mensais: o do fim do período.
export const mesDoPainel = () => periodoPainel().fim.slice(0, 7);
export const mesAtual = () => todayStr().slice(0, 7);
export const ehMesAtual = () => mesDoPainel() === mesAtual();

export function mesPorExtenso(aaaamm) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(aaaamm)) ? MESES[Number(aaaamm.slice(5, 7)) - 1] + ' de ' + aaaamm.slice(0, 4) : '';
}
const maiuscula = t => (t ? t[0].toUpperCase() + t.slice(1) : t);

// "Mostrando novembro de 2026 até hoje (esta conta é mensal)." / "Mostrando outubro de 2026 (esta conta é mensal)."
export function avisoMensal(mes = mesDoPainel()) {
  return 'Mostrando ' + mesPorExtenso(mes) + (mes === mesAtual() ? ' até hoje' : '') + ' (esta conta é mensal).';
}

// Título curto do bloco mensal do Cockpit na folha Dinheiro.
export const tituloMensal = (mes = mesDoPainel()) => maiuscula(mesPorExtenso(mes)) + (mes === mesAtual() ? ' até hoje' : '');

const textoEscopo = tipo => (tipo === 'hoje' ? 'hoje' : tipo === 'mensal' ? mesPorExtenso(mesDoPainel()).replace(/ de (\d{4})$/, '/$1') + ' · mensal' : '');

// Escreve o escopo nos cartões e o aviso nos blocos mensais ([data-periodo-aviso="mensal"]).
export function pintarEscopos() {
  for (const [id, tipo] of Object.entries(ESCOPO_DOS_CARTOES)) {
    const cartao = el(id);
    const titulo = cartao && cartao.querySelector('.bento-titulo');
    if (!titulo) continue;
    let selo = titulo.querySelector('.bento-escopo');
    if (!selo) {
      selo = document.createElement('span');
      selo.className = 'bento-escopo';
      selo.dataset.escopo = tipo;
      titulo.appendChild(selo);
    }
    selo.textContent = textoEscopo(tipo);
  }
  for (const n of document.querySelectorAll('[data-periodo-aviso="mensal"]')) n.textContent = avisoMensal();
  const titulo = el('ckTitulo');
  if (titulo) titulo.textContent = tituloMensal();
  const resumo = el('painelPeriodoNota');
  if (resumo) {
    const { inicio, fim } = periodoPainel();
    // A recepção não tem conta mensal no Painel (Dinheiro e Equipe são de gestão): a nota não fala delas.
    resumo.textContent = sessionPode('painel:financeiro')
      ? 'Período selecionado: ' + formatRange(inicio, fim) + '. Contas mensais: ' + mesPorExtenso(mesDoPainel()) + '. Indicadores de hoje: hoje. Dados conforme cobertura disponível.'
      : 'A Agenda segue ' + formatRange(inicio, fim) + '; o que é de hoje continua de hoje.';
  }
}

export function initPainelPeriodo() {
  const raiz = el('painelPeriodo');
  if (!raiz || seletor) return;
  sessaoDoPeriodo = state.session;
  seletor = createHopeDateCalendar(raiz, {
    mode: 'range', presets: PAINEL_PRESETS, initialPreset: 'month_to_date', today: todayStr, maxDate: todayStr,
    maxRangeDays: MAX_RANGE_DAYS, label: 'Período do Painel',
    onSelect: r => {
      periodo = { inicio: r.start, fim: r.end };
      pintarEscopos();
      stateBus.dispatchEvent(new CustomEvent('painel:periodo', { detail: { ...periodo } }));
    }
  });
  pintarEscopos();
}
