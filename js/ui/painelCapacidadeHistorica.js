// Fiação do diagnóstico de Capacidade Histórica na folha Agenda (lente Financeiro / Raio-X).
// Somente leitura via GET /insights/capacity-history (exclusivo para painel:financeiro).
import { api, onAuthContextChanged, StaleContextError } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { todayStr } from '../utils.js';
import { folhaAberta } from './painelBento.js';
import { periodoPainel } from './painelPeriodo.js';
import { registrarDetalhe, recarregarDetalhe } from './painelSobDemanda.js';
import { criarControladorCapacidadeHistorica } from './painelCapacidadeHistoricaModel.js';

export { criarControladorCapacidadeHistorica };

let controladorSingleton = null;

export function initPainelCapacidadeHistorica() {
  if (typeof document === 'undefined') return;
  const bloco = document.getElementById('capacidadeHistoricaBloco');
  if (!bloco) return;
  controladorSingleton = criarControladorCapacidadeHistorica({
    doc: document,
    podeFinanceiro: () => Boolean(state.session && sessionPode('painel:financeiro')),
    obterPeriodo: periodoPainel,
    obterHoje: todayStr,
    obterEscopo: () => JSON.stringify([
      state.session?.user_id,
      state.session?.empresa_id,
      state.session?.unit_id,
      state.session?.unidade_id,
      state.session?.role,
      state.session?.permissoes
    ]),
    chamarApi: api,
    ehErroContextoAntigo: erro => erro instanceof StaleContextError
  });

  onAuthContextChanged(() => controladorSingleton.limparPorTrocaContexto());
  stateBus.addEventListener('painel:periodo', () => {
    controladorSingleton.aoMudarPeriodo({
      folhaAberta: folhaAberta('folhaAgenda'),
      recarregar: () => recarregarDetalhe('capacidadeHistorica')
    });
  });

  bloco.addEventListener('click', ev => {
    const retry = ev.target?.closest?.('[data-cap-retry]');
    if (retry) {
      recarregarDetalhe('capacidadeHistorica');
      return;
    }
    const cel = ev.target?.closest?.('[data-cap-celula]');
    if (cel) {
      const detalhe = document.getElementById('capacidadeHistoricaDetalhe');
      if (detalhe) detalhe.textContent = cel.getAttribute('data-cap-detalhe') || '';
    }
  });

  registrarDetalhe('capacidadeHistorica', {
    folhas: ['folhaAgenda'],
    chave: () => {
      const { inicio, fim } = periodoPainel();
      return `${inicio}|${fim}`;
    },
    carregar: () => controladorSingleton.carregar()
  });
}
