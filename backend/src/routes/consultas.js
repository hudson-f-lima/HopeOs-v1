// Consultas públicas do Brasil (CEP, CNPJ, feriados nacionais). Dado público e global: não lê nem grava
// nada do tenant. O valor consultado vai na query (o log de acesso descarta a query) e nunca volta em
// mensagem de erro. CEP e CNPJ ajudam a preencher os dados da empresa; feriados só SUGEREM o fechamento
// na escala (municipais e estaduais não vêm, e nada é gravado automaticamente).
const express = require('express');
const { authorize } = require('../auth/rbac');
const { getConsultasBrasil } = require('../services/consultasBrasil');

const router = express.Router();
const umValor = v => (typeof v === 'string' ? v : '');

router.get('/consultas/cep', authorize('empresa:configurar'), async (req, res, next) => {
  try { res.json({ ok: true, data: await getConsultasBrasil().cep(umValor(req.query.cep)) }); } catch (err) { next(err); }
});

router.get('/consultas/cnpj', authorize('empresa:configurar'), async (req, res, next) => {
  try { res.json({ ok: true, data: await getConsultasBrasil().cnpj(umValor(req.query.cnpj)) }); } catch (err) { next(err); }
});

router.get('/consultas/feriados', authorize('escala:ver'), async (req, res, next) => {
  try { res.json({ ok: true, data: await getConsultasBrasil().feriados(umValor(req.query.ano)) }); } catch (err) { next(err); }
});

module.exports = { consultasRouter: router };
