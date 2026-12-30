// Ritmo de hoje (D-094, parte 2): quanto falta vender HOJE para a meta do mês fechar no ritmo.
// Tudo vem calculado do servidor (GET /cockpit/ritmo); a tela só mostra. O mesmo bloco aparece nas folhas
// Dinheiro e Caixa do Painel (containers [data-ritmo-bloco]) e uma linha curta na face do cartão Caixa.
// Só para quem tem painel:financeiro: sem a permissão a rota nem é chamada e os blocos ficam escondidos.
// Sem meta cadastrada o servidor devolve o motivo e nenhum número; a tela repete o motivo. Texto do
// servidor (nome do profissional, motivo, nota) sempre por escapeHtml.
import { api } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { centsToBRL, escapeHtml } from '../utils.js';
import { podeVerMetasGanhos } from './ganhos.js';

const el = id => document.getElementById(id);
const blocos = () => [...document.querySelectorAll('[data-ritmo-bloco]')];
const plural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);

let dados = null;   // última resposta da rota (null = sem dado)
let pedido = 0;     // descarta resposta atrasada (troca de sessão ou novo pedido)

const dinheiro = (centavos, extra = '') => '<span class="ritmo-valor"' + extra + '>' + escapeHtml(centsToBRL(centavos)) + '</span>';
const linha = (chave, rotulo, centavos, classe = '') => '<div class="ritmo-linha' + (classe ? ' ' + classe : '') + '"><dt>' + escapeHtml(rotulo) + '</dt><dd>'
  + dinheiro(centavos, ' data-ritmo="' + escapeHtml(chave) + '" data-centavos="' + escapeHtml(String(centavos)) + '"') + '</dd></div>';

// Sem dia de trabalho restante e meta do dia zerada: não é "meta alcançada", é "não há mais dia".
const semDiaRestante = m => m.diasRestantes === 0 && m.metaDiaCentavos === 0;

// A falta do motor já desconta a agenda (estimativa). Só o realizado confirma vitória.
function estadoVisualMeta(m) {
  if (!m || ![m.diasRestantes, m.metaDiaCentavos, m.feitoHojeCentavos, m.jaNaAgendaCentavos, m.faltaCentavos].every(Number.isSafeInteger)
      || m.diasRestantes <= 0 || m.metaDiaCentavos < 0 || m.jaNaAgendaCentavos < 0 || m.faltaCentavos < 0) return null;
  if (m.metaDiaCentavos === 0) {
    return Number.isSafeInteger(m.metaMesCentavos) && m.metaMesCentavos > 0 &&
      Number.isSafeInteger(m.realizadoAteOntemCentavos) && m.realizadoAteOntemCentavos >= m.metaMesCentavos
      ? { tipo: 'mes', texto: 'Meta do mês alcançada' } : null;
  }
  if (m.feitoHojeCentavos >= m.metaDiaCentavos) {
    return m.faltaCentavos === 0 ? { tipo: 'alcancada', texto: 'Meta de hoje alcançada' } : null;
  }
  if (m.faltaCentavos > 0) return { tipo: 'falta', texto: 'Falta ' + centsToBRL(m.faltaCentavos) + ' após agenda para a meta de hoje' };
  if (m.jaNaAgendaCentavos >= m.metaDiaCentavos - m.feitoHojeCentavos) {
    return { tipo: 'prevista', texto: 'Meta de hoje coberta pela agenda (estimativa)' };
  }
  return null;
}

// Linha curta da face do cartão Caixa e mesmo estado no detalhe.
export function textoDaFace(d) {
  return estadoVisualMeta(d?.salao?.meta)?.texto ?? null;
}

// Barra do dia: "feito" (cheio) e "na agenda" (listrado) contra a meta de hoje.
function barra(m) {
  const meta = m.metaDiaCentavos;
  if (!(meta > 0)) return '';
  const feitoPct = Math.min(100, Math.max(0, m.feitoHojeCentavos * 100 / meta));
  const agendaPct = Math.min(100 - feitoPct, Math.max(0, m.jaNaAgendaCentavos * 100 / meta));
  const rotulo = 'Feito ' + centsToBRL(m.feitoHojeCentavos) + ' e já na agenda ' + centsToBRL(m.jaNaAgendaCentavos) + ', de uma meta de hoje de ' + centsToBRL(meta);
  return '<div class="ritmo-barra" role="img" aria-label="' + escapeHtml(rotulo) + '">'
    + '<span class="ritmo-barra-feito" style="width:' + feitoPct.toFixed(2) + '%"></span>'
    + '<span class="ritmo-barra-agenda" style="width:' + agendaPct.toFixed(2) + '%"></span></div>'
    + '<div class="ritmo-legenda" aria-hidden="true"><span class="ritmo-leg-feito">Feito</span><span class="ritmo-leg-agenda">Na agenda</span></div>';
}

function porProfissional(lista) {
  if (!lista.length) return '';
  return '<details class="ritmo-profs"><summary>Por profissional</summary><ul class="ritmo-lista">'
    + lista.map(p => {
      const m = p.meta;
      const naFrente = m.feitoHojeCentavos + m.jaNaAgendaCentavos;
      return '<li class="ritmo-prof" data-ritmo-prof>'
        + '<b class="ritmo-prof-nome">' + escapeHtml(p.nome) + '</b>'
        + '<dl class="ritmo-prof-nums">'
        + '<div><dt>Meta de hoje</dt><dd>' + dinheiro(m.metaDiaCentavos, ' data-centavos="' + escapeHtml(String(m.metaDiaCentavos)) + '"') + '</dd></div>'
        + '<div><dt>Feito + agenda</dt><dd>' + dinheiro(naFrente, ' data-centavos="' + escapeHtml(String(naFrente)) + '"')
        + '<small>feito ' + escapeHtml(centsToBRL(m.feitoHojeCentavos)) + ' · agenda ' + escapeHtml(centsToBRL(m.jaNaAgendaCentavos)) + '</small></dd></div>'
        + '<div><dt>Falta após agenda</dt><dd>' + dinheiro(m.faltaCentavos, ' data-centavos="' + escapeHtml(String(m.faltaCentavos)) + '"') + '</dd></div>'
        + '</dl></li>';
    }).join('') + '</ul></details>';
}

function semMeta(d, atalho, pode) {
  return '<p class="ritmo-motivo" data-ritmo="motivo">' + escapeHtml(d.salao.motivo || 'Cadastre a meta do mês') + '</p>'
    + (pode ? '<button type="button" class="btn btn-secondary ritmo-metas" data-ritmo-metas="' + escapeHtml(atalho) + '">Cadastrar a meta do mês</button>' : '');
}

function comMeta(d) {
  const s = d.salao;
  const m = s.meta;
  const estado = estadoVisualMeta(m);
  const base = 'Meta do mês ' + centsToBRL(m.metaMesCentavos) + ' − realizado até ontem ' + centsToBRL(m.realizadoAteOntemCentavos)
    + ', dividido por ' + plural(m.diasRestantes, 'dia de trabalho restante', 'dias de trabalho restantes') + '.';
  return barra(m)
    + '<dl class="ritmo-linhas">'
    + linha('meta', 'Meta de hoje', m.metaDiaCentavos)
    + linha('feito', 'Feito', m.feitoHojeCentavos)
    + linha('agenda', 'Já na agenda', m.jaNaAgendaCentavos)
    + linha('falta', 'Falta após agenda', m.faltaCentavos, 'ritmo-linha-falta')
    + (m.faltaPorClienteCentavos !== null && m.faltaPorClienteCentavos !== undefined && m.faltaCentavos > 0
      ? '<div class="ritmo-linha"><dt>Por cliente que ainda vem</dt><dd><span class="ritmo-valor" data-ritmo="porCliente" data-centavos="'
        + escapeHtml(String(m.faltaPorClienteCentavos)) + '">+ ' + escapeHtml(centsToBRL(m.faltaPorClienteCentavos)) + '</span> <span class="ritmo-estimativa">(estimativa)</span></dd></div>'
      : '')
    + '</dl>'
    + (estado && estado.tipo !== 'falta' ? '<p class="' + (estado.tipo === 'prevista' ? 'ritmo-nota' : 'ritmo-alcancada')
      + '" data-ritmo="' + escapeHtml(estado.tipo) + '" role="status">' + escapeHtml(estado.texto) + '</p>' : '')
    + (semDiaRestante(m) ? '<p class="ritmo-alcancada" data-ritmo="sem-dia">Sem dia de trabalho restante neste mês.</p>' : '')
    + '<p class="ritmo-nota" data-ritmo="nota">' + escapeHtml(base) + (s.nota ? ' ' + escapeHtml(s.nota) : '') + '</p>'
    + porProfissional((d.profissionais || []).filter(p => p.meta));
}

// HTML do bloco. `idBase` torna o título único em cada folha; `atalho` é o cartão para onde o foco volta
// quando a tela de Metas é aberta a partir daqui.
export function htmlRitmo(d, { idBase = 'ritmo', atalho = 'bentoDinheiro', podeMetas = false } = {}) {
  const titulo = '<div class="ritmo-topo"><h3 id="' + escapeHtml(idBase) + 'Titulo">Ritmo de hoje</h3><span class="ritmo-tag">estimativa</span></div>';
  let corpo;
  if (d === undefined) corpo = '<p class="ritmo-aviso">Calculando o ritmo de hoje…</p>';
  else if (d === null) corpo = '<p class="ritmo-aviso" role="status">Não foi possível calcular o ritmo agora.</p>';
  else if (d.erro) corpo = '<p class="ritmo-aviso" role="alert">' + escapeHtml(d.erro) + '</p>';
  else if (!d.salao || !d.salao.meta) corpo = semMeta(d, atalho, podeMetas);
  else corpo = comMeta(d);
  return '<section class="ritmo" aria-labelledby="' + escapeHtml(idBase) + 'Titulo">' + titulo + corpo + '</section>';
}

function pintar(estado) {
  const pode = podeVerMetasGanhos();
  for (const b of blocos()) {
    const idBase = b.id || 'ritmo';
    b.innerHTML = htmlRitmo(estado, { idBase, atalho: b.dataset.ritmoAtalho || 'bentoDinheiro', podeMetas: pode });
    b.classList.remove('hidden');
  }
}

function esconder() {
  dados = null;
  for (const b of blocos()) { b.classList.add('hidden'); b.replaceChildren(); }
  stateBus.dispatchEvent(new CustomEvent('ritmo:dados', { detail: null }));
}

// Chamada ao abrir o Painel (junto com o Cockpit). Quem não tem painel:financeiro não chama a rota.
export async function atualizarRitmo() {
  if (!state.session || !sessionPode('painel:financeiro')) { pedido++; esconder(); return; }
  const meu = ++pedido;
  if (!dados) pintar(undefined);
  try {
    const resposta = await api('/cockpit/ritmo');
    if (meu !== pedido || !state.session || !sessionPode('painel:financeiro')) return;
    dados = resposta;
    pintar(dados);
    stateBus.dispatchEvent(new CustomEvent('ritmo:dados', { detail: dados }));
  } catch (err) {
    if (meu !== pedido) return;
    dados = null;
    pintar({ erro: err && err.message ? err.message : 'Não foi possível calcular o ritmo agora.' });
    stateBus.dispatchEvent(new CustomEvent('ritmo:dados', { detail: null }));
  }
}
