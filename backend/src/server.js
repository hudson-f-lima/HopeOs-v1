const { app } = require('./app');
const { env } = require('./config/env');
const { iniciarAgendadorLembretes } = require('./notifications/agendador');
const { configurarFluxoFinanceiro } = require('./services/configurarFluxoFinanceiro');

function iniciarServidor({ fluxoFinanceiro } = {}) {
  if (fluxoFinanceiro) configurarFluxoFinanceiro(app, fluxoFinanceiro);
  return app.listen(env.PORT, () => {
    console.log(`HOPE OS API running on http://localhost:${env.PORT}`);
    iniciarAgendadorLembretes();
  });
}

if (require.main === module) iniciarServidor();
module.exports = { iniciarServidor };
