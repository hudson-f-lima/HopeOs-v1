// Serviço privado dos lembretes (D-139, PRD API_CLOUD_RUN_SAO_PAULO). No Cloud Run a API só tem
// CPU durante requisições, então o agendador interno (setInterval) não roda lá. Em vez dele, o
// Cloud Scheduler chama POST /interno/lembretes/rodada a cada minuto neste serviço.
//
// Por que um app separado (e não uma rota no Express da API):
//  - a rota nunca existe no app público: nenhum bug ou configuração de rota a expõe;
//  - a autenticação é do Google (IAM: --no-allow-unauthenticated + roles/run.invoker só para a
//    conta de serviço do Scheduler). O Cloud Run recusa com 403 antes de o código rodar;
//  - nada de /api, CORS, JWT, corpo de requisição nem rotas de negócio aqui.
// A resposta tem só contagens (sem PII). A idempotência continua na trava do banco
// (agendamento_lembretes): rodada repetida ou instância extra nunca envia duas vezes.
const express = require('express');

function criarAppLembretes({ rodada, log = console } = {}) {
  if (typeof rodada !== 'function') throw new TypeError('rodada é obrigatória');
  const app = express();
  app.disable('x-powered-by');
  let rodando = false;

  app.all('/interno/lembretes/rodada', async (req, res) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      return res.status(405).json({ ok: false, code: 'METODO_NAO_PERMITIDO' });
    }
    // Uma rodada nunca atropela a anterior (mesma regra do agendador interno).
    if (rodando) return res.status(200).json({ ok: true, data: { ignorado: 'em_andamento' } });
    rodando = true;
    try {
      const data = await rodada();
      return res.status(200).json({ ok: true, data });
    } catch (err) {
      // Uma linha, sem mensagem do erro (pode conter dado do banco).
      log.error('[lembretes] rodada falhou:', (err && err.code) || 'erro');
      return res.status(500).json({ ok: false, code: 'RODADA_FALHOU' });
    } finally {
      rodando = false;
    }
  });

  app.use((req, res) => res.status(404).json({ ok: false, code: 'NAO_ENCONTRADO' }));
  return app;
}

module.exports = { criarAppLembretes };
