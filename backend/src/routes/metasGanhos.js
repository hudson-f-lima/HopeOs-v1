const express = require('express');
const { authorizePor, authorizeAuth } = require('../auth/rbac');
const { resolverEscopoUnidade } = require('./financeiroOps');
const { carregarVisao } = require('../services/MetasGanhosService');
const { agoraNoFuso } = require('../engines/SlotEngine');
const { env } = require('../config/env');
const clock = require('../config/clock');
const { createAppError } = require('../errors');
const { cachePainel } = require('../middleware/painelCache');
const router = express.Router();
const permite = (auth,acao) => { try { return authorizeAuth(auth,acao); } catch (_) { return null; } };
router.get('/metas/visao', authorizePor(req => permite(req.auth,'ganhos:ver') ? 'ganhos:ver' : 'metas:ver', 'ganhos:ver|metas:ver'), cachePainel.leitura, async (req,res,next) => {
  try {
    const mes = String(req.query.mes || '');
    const agora = agoraNoFuso(env.APP_TIMEZONE, clock.agora());
    const hoje = agora.data;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || mes > hoje.slice(0,7)) throw createAppError('INVALID_MONTH','Escolha um mês até o atual.',422);
    const scope = resolverEscopoUnidade(req);
    const data = await carregarVisao({ auth:req.auth,scope,mes,hoje,agoraMinuto:agora.minuto,own:Boolean(req.authz.own || permite(req.auth,'metas:ver')?.own),
      verGanhos:Boolean(permite(req.auth,'ganhos:ver')),verMetas:Boolean(permite(req.auth,'metas:ver')),professionalAccount:req.app.locals.onda05?.professionalAccount });
    res.json({ok:true,data});
  } catch(e) { next(e); }
});
module.exports = { metasGanhosRouter:router };
