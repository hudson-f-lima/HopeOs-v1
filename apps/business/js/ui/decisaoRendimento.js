import { api, StaleContextError, onAuthContextChanged } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { centsToBRL } from '../utils.js';

const pedidos = new WeakMap();
const eventos = new WeakMap();
onAuthContextChanged(() => {
  for (const id of ['painelDecisaoRendimento', 'desempenhoDecisaoRendimento']) ocultarDecisaoRendimento(id);
});
// O Painel reaproveita a mesma resposta nos resumos do Raio-X (sem segundo pedido).
const avisarMetricas = (id, detalhe) => {
  if (id === 'painelDecisaoRendimento') stateBus.dispatchEvent(new CustomEvent('metricas:dados', { detail: detalhe }));
};
const podeVer = () => Boolean(state.session && sessionPode('painel:financeiro'));
const dinheiro = valor => Number.isFinite(valor) ? centsToBRL(valor) : 'Sem base';

function texto(tag, conteudo, classe) {
  const node = document.createElement(tag);
  node.textContent = conteudo;
  if (classe) node.className = classe;
  return node;
}

export function ocultarDecisaoRendimento(id) {
  const card = document.getElementById(id);
  if (!card) return;
  pedidos.set(card, {});
  avisarMetricas(id, null);
  card.hidden = true;
  card.replaceChildren();
}

export async function atualizarDecisaoRendimento(id, rota, inicio, fim) {
  const card = document.getElementById(id);
  if (!card) return;
  if (!podeVer()) { ocultarDecisaoRendimento(id); return; }
  const pedido = { sessao: state.session };
  pedidos.set(card, pedido);
  const ativo = () => pedidos.get(card) === pedido && state.session === pedido.sessao && podeVer();
  card.hidden = false;
  card.replaceChildren(texto('p', 'Carregando rendimento…'));
  card.setAttribute('aria-busy', 'true');
  avisarMetricas(id, null);
  try {
    const dados = await api(rota + '?' + new URLSearchParams({ start_date: inicio, end_date: fim }));
    if (!ativo()) return;
    const decisao = dados.decisao_rendimento;
    if (!decisao || decisao.estado === 'sem_permissao') { ocultarDecisaoRendimento(id); return; }
    avisarMetricas(id, { inicio, fim, dados });
    const detalhe = decisao.detalhamento || {};
    const periodo = detalhe.periodo || dados.periodo || {};
    card.replaceChildren(texto('h3', decisao.estado === 'dados_insuficientes' ? 'Dados insuficientes' : decisao.titulo));
    const indicador = texto('div', '', 'rendimento-indicador');
    indicador.append(texto('p', periodo.label || inicio + ' a ' + fim, 'rendimento-periodo'),
      texto('p', dinheiro(detalhe.rendimento_hora_cents) + ' / h', 'rendimento-valor'));
    card.append(indicador);
    card.append(texto('p', decisao.explicacao));
    if (decisao.cta) {
      const cta = texto('button', decisao.cta.rotulo);
      cta.type = 'button';
      cta.dataset.rendimentoDestino = decisao.cta.destino;
      card.append(cta);
    }
    const botao = texto('button', 'Ver Preço, Ocupação e Comissão');
    botao.type = 'button';
    botao.dataset.rendimentoExpandir = '';
    botao.setAttribute('aria-expanded', 'false');
    botao.setAttribute('aria-controls', id + 'Drivers');
    const drivers = document.createElement('dl');
    drivers.id = id + 'Drivers';
    drivers.hidden = true;
    for (const [nome, chave] of [['Preço', 'delta_preco_cents'], ['Ocupação', 'delta_ocupacao_cents'], ['Comissão', 'delta_comissao_cents']]) {
      const linha = document.createElement('div');
      linha.append(texto('dt', nome), texto('dd', dinheiro(detalhe[chave]) + ' / h'));
      drivers.append(linha);
    }
    card.append(botao, drivers);
  } catch (erro) {
    if (!ativo() || erro instanceof StaleContextError) return;
    if (erro.status === 403) { ocultarDecisaoRendimento(id); return; }
    avisarMetricas(id, { erro: true });
    card.replaceChildren(texto('h3', 'Rendimento indisponível'), texto('p', navigator.onLine
      ? 'Não foi possível carregar. Tente novamente.'
      : 'Sem conexão. Reconecte-se e tente novamente.'));
    const repetir = texto('button', 'Tentar novamente');
    repetir.type = 'button';
    repetir.dataset.rendimentoRepetir = '';
    card.append(repetir);
  } finally {
    if (pedidos.get(card) === pedido) card.removeAttribute('aria-busy');
  }
  const anterior = eventos.get(card);
  if (anterior) card.removeEventListener('click', anterior);
  const aoClicar = ev => {
    if (!podeVer()) { ocultarDecisaoRendimento(id); return; }
    const botao = ev.target.closest('button');
    if (!botao) return;
    if (botao.hasAttribute('data-rendimento-expandir')) {
      const aberto = botao.getAttribute('aria-expanded') === 'true';
      botao.setAttribute('aria-expanded', String(!aberto));
      document.getElementById(id + 'Drivers').hidden = aberto;
    }
    if (botao.hasAttribute('data-rendimento-repetir')) atualizarDecisaoRendimento(id, rota, inicio, fim);
    if (botao.dataset.rendimentoDestino === 'agenda') stateBus.dispatchEvent(new CustomEvent('tab:change', { detail: 'agenda' }));
    if (botao.dataset.rendimentoDestino === 'desempenho') {
      if (id === 'desempenhoDecisaoRendimento') {
        const expandir = card.querySelector('[data-rendimento-expandir]');
        expandir.setAttribute('aria-expanded', 'true');
        document.getElementById(id + 'Drivers').hidden = false;
        expandir.focus({ preventScroll: true });
      } else document.getElementById('btnAbrirDesempenho')?.click();
    }
  };
  eventos.set(card, aoClicar);
  card.addEventListener('click', aoClicar);
}
