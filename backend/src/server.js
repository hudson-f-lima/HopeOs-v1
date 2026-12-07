const { app } = require('./app');
const { env } = require('./config/env');
const { iniciarAgendadorLembretes } = require('./notifications/agendador');
const { configurarFluxoFinanceiro } = require('./services/configurarFluxoFinanceiro');
const { PostgresFlowStore } = require('./repositories/FlowStore');
const { criarPoolPostgres } = require('./db/postgresPool');

function iniciarServidor({ fluxoFinanceiro } = {}) {
  let pool;
  let locais;
  if (fluxoFinanceiro) {
    configurarFluxoFinanceiro(app, fluxoFinanceiro);
  } else if (env.DATABASE_URL) {
    pool = criarPoolPostgres(env.DATABASE_URL);
    try {
      configurarFluxoFinanceiro(app, { store: new PostgresFlowStore(pool), adapters: {} });
      locais = { onda05: app.locals.onda05, saasBusiness: app.locals.saasBusiness };
    } catch (error) {
      pool.end().catch(() => {});
      throw error;
    }
  }
  let agendador;
  let encerramento;
  const liberar = () => {
    if (encerramento) return encerramento;
    process.removeListener('SIGINT', encerrar);
    process.removeListener('SIGTERM', encerrar);
    if (agendador) clearInterval(agendador);
    if (locais) {
      for (const [nome, valor] of Object.entries(locais)) {
        if (app.locals[nome] === valor) delete app.locals[nome];
      }
    }
    encerramento = pool ? pool.end().catch(() => {
      console.error('[postgres] Falha ao encerrar pool.');
      if (require.main === module) process.exitCode = 1;
    }) : Promise.resolve();
    return encerramento;
  };
  const encerrar = () => {
    if (!server.listening) return liberar();
    server.close(() => { liberar(); });
  };
  let server;
  try {
    server = app.listen(env.PORT, () => {
      console.log(`HOPE OS API running on http://localhost:${env.PORT}`);
      agendador = iniciarAgendadorLembretes();
    });
  } catch (error) {
    liberar();
    throw error;
  }
  server.once('close', liberar);
  server.once('error', () => {
    liberar();
    if (require.main === module) {
      console.error('[servidor] Falha ao iniciar servidor.');
      process.exitCode = 1;
    }
  });
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);
  return server;
}

if (require.main === module) iniciarServidor();
module.exports = { iniciarServidor };
