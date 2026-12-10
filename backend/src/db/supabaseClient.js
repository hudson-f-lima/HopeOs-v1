const crypto = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');
const { env } = require('../config/env');

// P2a: um cliente de dados por configuração (URL + chave de servidor + opções), reaproveitado entre
// pedidos. Este cliente não guarda sessão de usuário (persistSession/autoRefreshToken desligados e
// nenhum signIn passa por ele), então reaproveitar não mistura identidade nem empresa: o tenant
// continua vindo de req.auth e de cada consulta. Os clientes de login (auth/provider.js) seguem
// efêmeros por pedido, porque signIn/refresh/verifyOtp guardam sessão em memória.
// A chave do cache é um SHA-256; a chave de servidor nunca fica guardada em texto nem vai para log.
const OPCOES = Object.freeze({ auth: Object.freeze({ persistSession: false, autoRefreshToken: false }) });
const LIMITE_CACHE = 8; // configurações distintas só aparecem em testes
const cache = new Map();

const chaveDoCache = (url, key) => crypto.createHash('sha256')
  .update(`${url}:${key}:${JSON.stringify(OPCOES)}`).digest('hex');

function getSupabase() {
  const serverKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.SUPABASE_URL || !serverKey) {
    const err = new Error('SUPABASE_URL e SUPABASE_SECRET_KEY sao obrigatorios no backend/.env');
    err.statusCode = 500;
    throw err;
  }
  const chave = chaveDoCache(env.SUPABASE_URL, serverKey);
  let cliente = cache.get(chave);
  if (!cliente) {
    if (cache.size >= LIMITE_CACHE) cache.clear();
    cliente = createClient(env.SUPABASE_URL, serverKey, { auth: { ...OPCOES.auth } });
    cache.set(chave, cliente);
  }
  return cliente;
}

// Só para testes: esvazia o cache e expõe as chaves (hash), nunca a chave de servidor.
function __resetSupabaseClientCacheForTests() { cache.clear(); }
function __chavesDoCacheParaTestes() { return [...cache.keys()]; }

module.exports = { getSupabase, __resetSupabaseClientCacheForTests, __chavesDoCacheParaTestes };
