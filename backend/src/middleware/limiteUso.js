// Limite de uso das rotas autenticadas (docs/planning/BENCHMARK_KITS_SPEC.md, S3).
// Desligado com API_RATE_LIMIT_MAX=0. A chave é por ator, não por empresa: um aparelho
// em laço não pode parar o salão inteiro. Em memória: vale por instância (ver rateLimit.js).
const { env } = require('../config/env');
const relogio = require('../config/clock');
const { createAppError } = require('../errors');
const { criarLimitador } = require('../security/rateLimit');

function criarLimiteUso({ config = env, clock = Date.now } = {}) {
  const limitador = criarLimitador();
  function limiteUso(req, res, next) {
    const max = config.API_RATE_LIMIT_MAX;
    // OPTIONS passa pelo requireAuth sem req.auth.
    if (!max || !req.auth) return next();
    const { principal_type: tipo, empresa_id: empresa, user_id: usuario, credential_id: credencial } = req.auth;
    const janelaSeg = config.API_RATE_LIMIT_WINDOW_SEC;
    if (!limitador.excedeu(`${tipo}|${empresa}|${usuario || credencial}`, max, janelaSeg * 1000, clock())) return next();
    // Teto da espera: a janela é deslizante, então pode liberar antes.
    res.setHeader('Retry-After', String(janelaSeg));
    return next(createAppError('API_RATE_LIMITED', 'Muitas requisições seguidas. Aguarde um instante e tente de novo.', 429));
  }
  limiteUso.limpar = () => limitador.limpar();
  return limiteUso;
}

// Teto próprio de uma família de rotas, sempre ligado e independente do limite global (D-144). Mesmo motor, mesma
// chave (tipo de principal, empresa e ator, só de req.auth) e mesma resposta. Vem antes do authorize: recusa sem
// tocar o banco e sem conceder acesso a ninguém.
function criarLimiteDeRota({ max, janelaSeg, clock = () => relogio.agora().getTime() }) {
  if (!(max > 0 && janelaSeg > 0)) throw new Error('O teto da rota precisa ser positivo.');
  return criarLimiteUso({ config: { API_RATE_LIMIT_MAX: max, API_RATE_LIMIT_WINDOW_SEC: janelaSeg }, clock });
}

module.exports = { criarLimiteDeRota, criarLimiteUso, limiteUso: criarLimiteUso() };
