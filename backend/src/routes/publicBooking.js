// Agendamento online pelo cliente — fase SEM migration (docs/planning/AGENDAMENTO_ONLINE_DRAFT.md).
//
// Superfície pública, sem autenticação. Regras deste arquivo:
// - O tenant vem SÓ do servidor: do slug que o salão gravou em empresas.online_slug com o
//   link ligado (migration 016, D-037) ou, na falta dele, do mapa slug → empresa da env
//   PUBLIC_BOOKING_LINKS (opção B do draft). Nada do cliente escolhe empresa. Slug que não
//   está em nenhum dos dois, ou está no banco com o link desligado, responde 404: a feature
//   nasce desligada.
// - Antecedência, janela, máximo de horários futuros por número e exibição de preço vêm da
//   linha do salão (016); a env só vale antes da 016 ou para coluna ausente.
// - O contexto público (req.publicBooking) nunca vira req.auth e nunca passa por
//   authorize(); as rotas públicas estão declaradas abaixo.
// - Respostas mínimas: nada de WhatsApp, comissão, clientes ou ids de agendamento.
// - Recusas por régua de faltas, limite por número e teto diário usam a MESMA
//   resposta (não revelam histórico de quem é dono do número).
// - Montado em app.js ANTES do express.json global e do requireAuth, com corpo de 10 kB.
const express = require('express');
const servico = require('../services/PublicBookingService');

function criarRouter(booking) {
  const router = express.Router();
  // ---------------------------------------------------------------------------
  // Nada daqui vai para cache. Desligado (slug fora do banco e da env) é 404 na resolução do
  // salão, depois do limite por IP e antes de ler qualquer dado do salão.
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // O corpo só é lido depois que o slug resolve um salão ligado: slug desconhecido nem chega
  // ao parser (a sonda do smoke usa isso para saber se um salão está ligado).
  const lerCorpo = express.json({ limit: '10kb' });
  const lerCorpoOpcoes = express.json({ limit: '4kb' });
  const resolverAntes = (req, res, next) => booking.resolverSalao(req).then(repo => { req.repoPublico = repo; next(); }, next);
  router.get('/agendar/:slug', booking.limitarPorIp('get'), booking.catalogo);
  router.get('/agendar/:slug/logo', booking.limitarPorIp('get'), booking.logo);
  router.get('/agendar/:slug/tema.css', booking.limitarPorIp('get'), booking.tema);
  router.get('/agendar/:slug/profissionais/:id/foto', booking.limitarPorIp('get'), booking.foto);
  router.get('/agendar/:slug/slots', booking.limitarPorIp('get'), booking.slots);
  router.post('/agendar/:slug/opcoes', booking.limitarPorIp('get'), resolverAntes, lerCorpoOpcoes, booking.opcoes);
  router.post('/agendar/:slug', booking.limitarPorIp('post'), resolverAntes, lerCorpo, booking.reservar);

  const rotaLink = (caminho, fn) => router.post(`/meu-agendamento${caminho}`, booking.limitarPorIp('link'), lerCorpo, async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
  });
  router.get('/meu-agendamento/sinal', booking.limitarPorIp('link'), booking.consultarSinal);
  rotaLink('', booking.consultarLink);
  rotaLink('/lote', booking.consultarLote);
  rotaLink('/confirmar', booking.confirmar);
  rotaLink('/cancelar', booking.cancelar);
  rotaLink('/push', booking.push);
  rotaLink('/horarios', booking.horarios);
  rotaLink('/remarcar', booking.remarcar);

  // Qualquer outro caminho sob /api/public: mesmo 404 (não cai no requireAuth).
  router.use((req, res, next) => next(booking.naoEncontrado()));

  // Erros deste router nunca expõem detalhes internos (ids de conflito, mensagens do banco).
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (res.headersSent) return next(err); // P2a: resposta já começou
    if (err && err.publico) return res.status(err.statusCode).json({ ok: false, error: { code: err.code, message: err.message } });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: { code: 'DADOS_INVALIDOS', message: 'Dados inválidos.' } });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: { code: 'DADOS_INVALIDOS', message: 'Dados inválidos.' } });
    console.error('[agendar] erro interno:', booking.erroParaLog(err));
    res.status(500).json({ ok: false, error: { code: 'INDISPONIVEL_AGORA', message: 'Não foi possível concluir agora. Tente de novo em instantes.' } });
  });
  return router;
}

module.exports = { ...servico, criarRouter, publicBookingRouter: criarRouter(servico) };
