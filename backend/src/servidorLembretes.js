// Ponto de entrada do serviço privado dos lembretes (Cloud Run). A mesma imagem da API roda
// com outro comando: `node src/servidorLembretes.js`. Não carrega ./app: o processo não tem
// nenhuma rota da API, só a rodada de lembretes (ver lembretesApp.js).
const webpush = require('web-push');
const { env } = require('./config/env');
const { criarCanais } = require('./notifications/canais');
const { executar } = require('./notifications/ServicoLembretes');
const { criarAppLembretes } = require('./lembretesApp');

function criarRodada({ envConfig = env, push = webpush, criar = criarCanais, executarRodada = executar } = {}) {
  const canais = criar({ env: envConfig, webpush: push });
  if (!canais.push.ativo()) console.log('[lembretes] push desligado: faltam VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY ou VAPID_SUBJECT.');
  return () => executarRodada({ canais, env: envConfig, log: msg => console.log(msg) });
}

function iniciarServicoLembretes({ port = env.PORT, rodada = criarRodada() } = {}) {
  const app = criarAppLembretes({ rodada });
  const server = app.listen(port, () => console.log(`[lembretes] serviço privado ouvindo na porta ${server.address().port}.`));
  const encerrar = () => server.close();
  process.once('SIGTERM', encerrar);
  process.once('SIGINT', encerrar);
  server.once('close', () => {
    process.removeListener('SIGTERM', encerrar);
    process.removeListener('SIGINT', encerrar);
  });
  return server;
}

if (require.main === module) iniciarServicoLembretes();
module.exports = { iniciarServicoLembretes, criarRodada };
