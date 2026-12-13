// Medição opcional do tempo de cada requisição (Server-Timing), para provar ganho de latência
// antes e depois de mudar a hospedagem da API (D-139, PRD API_CLOUD_RUN_SAO_PAULO).
//
// Desligada por padrão: só SERVER_TIMING_ENABLED=true liga. O cabeçalho carrega apenas dois
// números por resposta, sem caminho, identificador, empresa nem usuário:
//   total  = tempo da requisição dentro do servidor;
//   db     = tempo em que havia ao menos uma chamada ao Supabase em andamento (união dos
//            intervalos: chamadas paralelas não somam duas vezes), com a contagem em desc.
// Não envia Timing-Allow-Origin: outra origem não lê o valor por script; ele aparece no
// painel de rede do navegador do próprio usuário e em curl.
const { AsyncLocalStorage } = require('node:async_hooks');

const NS_POR_MS = 1_000_000n;
const ms = ns => (Number(ns) / Number(NS_POR_MS)).toFixed(1);

function criarMedidor({ agora = () => process.hrtime.bigint() } = {}) {
  const als = new AsyncLocalStorage();

  // Envolve um fetch: conta o intervalo em que há chamadas em curso para a requisição atual.
  const medirFetch = (fetchBase = (...args) => fetch(...args)) => async (...args) => {
    const medida = als.getStore();
    if (!medida) return fetchBase(...args);
    if (medida.ativos++ === 0) medida.inicio = agora();
    medida.chamadas += 1;
    try {
      return await fetchBase(...args);
    } finally {
      if (--medida.ativos === 0) medida.dbNs += agora() - medida.inicio;
    }
  };

  const middleware = ({ enabled = false } = {}) => {
    if (!enabled) return (req, res, next) => next();
    return (req, res, next) => {
      const medida = { ativos: 0, inicio: 0n, dbNs: 0n, chamadas: 0 };
      const t0 = agora();
      const writeHead = res.writeHead;
      res.writeHead = function escreverCabecalho(...args) {
        if (!this.headersSent) {
          const emCurso = medida.ativos > 0 ? agora() - medida.inicio : 0n;
          const db = medida.dbNs + emCurso;
          this.setHeader('Server-Timing', `total;dur=${ms(agora() - t0)}, db;dur=${ms(db)};desc="${medida.chamadas} chamadas"`);
        }
        return writeHead.apply(this, args);
      };
      als.run(medida, next);
    };
  };

  return { medirFetch, middleware };
}

const medidorPadrao = criarMedidor();

module.exports = { criarMedidor, medirFetch: medidorPadrao.medirFetch, serverTiming: medidorPadrao.middleware };
