// Carregar sob demanda (D-093). Na abertura, o Painel busca só o que as faces dos cartões mostram
// (ocupação, retenção, oportunidades, Cockpit, composição, ritmo e caixa). O detalhe que só aparece dentro
// de uma folha é buscado quando a folha abre e fica guardado até:
//   - o período mudar (a chave do detalhe inclui o período ou o mês, quando depende deles);
//   - o Painel recarregar (abrir a aba, fechar comanda, estornar) ou outra pessoa entrar.
// Erro não fica guardado: abrir a folha de novo tenta outra vez. Cada carregador mostra o próprio estado de
// carregando e de erro dentro da folha.
import { state, stateBus } from '../state.js';
import { folhaAberta } from './painelBento.js';

const DETALHES = new Map(); // nome → { folhas, chave, carregar }
const guardados = new Map(); // nome → { chave, sessao, estado: 'carregando' | 'ok' | 'erro' }

// `carregar` devolve uma promessa; `false` (ou exceção) marca erro, e o detalhe é pedido de novo na próxima abertura.
export function registrarDetalhe(nome, { folhas, chave = () => '', carregar }) {
  DETALHES.set(nome, { folhas, chave, carregar });
}

function garantir(nome) {
  const d = DETALHES.get(nome);
  if (!d) return Promise.resolve();
  const chave = d.chave();
  const atual = guardados.get(nome);
  const contexto = JSON.stringify([state.session?.unit_id, state.session?.unidade_id, state.session?.role, state.session?.permissoes]);
  if (atual && atual.chave === chave && atual.sessao === state.session && atual.contexto === contexto && atual.estado !== 'erro' &&
      (atual.estado === 'carregando' || Date.now() - atual.em < 30000)) return atual.promessa;
  const entrada = { chave, sessao: state.session, contexto, em: Date.now(), estado: 'carregando' };
  entrada.promessa = Promise.resolve().then(d.carregar).then(
    ok => { entrada.estado = ok === false ? 'erro' : 'ok'; },
    () => { entrada.estado = 'erro'; }
  );
  guardados.set(nome, entrada);
  return entrada.promessa;
}

// Busca o detalhe das folhas `id` que ainda não está guardado (ou cuja chave mudou).
export function carregarFolha(id) {
  return Promise.all([...DETALHES].filter(([, d]) => d.folhas.includes(id)).map(([nome]) => garantir(nome)));
}

// Pedido explícito (ex.: a janela de retorno mudou): descarta o guardado e busca de novo.
export function recarregarDetalhe(nome) {
  guardados.delete(nome);
  return garantir(nome);
}

// O Painel recarregou: tudo o que estava guardado vale até aqui. A folha aberta busca de novo já.
export function painelRecarregou() {
  guardados.clear();
  const aberta = [...new Set([...DETALHES.values()].flatMap(d => d.folhas))].find(folhaAberta);
  if (aberta) carregarFolha(aberta);
}

// Para o E2E e para a medição: o que está guardado agora.
export const detalhesGuardados = () => Object.fromEntries([...guardados].map(([n, g]) => [n, { chave: g.chave, estado: g.estado }]));

export function initPainelSobDemanda() {
  stateBus.addEventListener('painel:folha', ev => carregarFolha(ev.detail));
  // Período novo: o que depende dele sai (a chave já não bate); o que é de hoje continua guardado.
  stateBus.addEventListener('painel:periodo', () => {
    for (const [nome, g] of guardados) if (DETALHES.get(nome).chave() !== g.chave) guardados.delete(nome);
  });
}
