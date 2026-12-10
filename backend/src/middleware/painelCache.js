const { createHash } = require('crypto');
// Cache local mutável, somente após authorize. A identidade e autoridade completas
// fazem parte da chave; nenhum dado ou credencial é gravado na chave em texto.
function criarCachePainel({ ttl = 30000, now = Date.now, max = 128 } = {}) {
  const entries = new Map();
  const versions = new Map();
  const writes = new Map();
  const invalidar = empresa => {
    versions.set(empresa, (versions.get(empresa) || 0) + 1);
    for (const [k, v] of entries) if (v.empresa === empresa) entries.delete(k);
  };
  const mutacoes = (req, res, next) => {
    const empresa = req.auth?.empresa_id;
    if (!empresa || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    invalidar(empresa); writes.set(empresa, (writes.get(empresa) || 0) + 1);
    let done = false;
    const finish = () => { if (done) return; done = true; invalidar(empresa); const n = (writes.get(empresa) || 1) - 1; if (n) writes.set(empresa, n); else writes.delete(empresa); };
    res.once('finish', finish);
    // Fechar a conexão não prova que a transação terminou. Uma resposta tentada
    // após o commit também libera o guard, mesmo se o cliente já desconectou.
    if (typeof res.end === 'function') {
      const end = res.end;
      res.end = function (...args) { finish(); return end.apply(this, args); };
    }
    res.once('close', () => { if (res.writableEnded) finish(); else invalidar(empresa); });
    next();
  };
  const leitura = (req, res, next) => {
    const empresa = req.auth?.empresa_id;
    if (!empresa || writes.has(empresa) || req.method !== 'GET') return next();
    const version = versions.get(empresa) || 0;
    const key = createHash('sha256').update(JSON.stringify([req.auth, req.originalUrl, Math.floor(require('../config/clock').agora().getTime() / 60000)])).digest('hex');
    const hit = entries.get(key);
    if (hit && hit.until > now()) return res.json(JSON.parse(hit.body));
    entries.delete(key);
    const json = res.json.bind(res);
    res.json = body => {
      const serialized = JSON.stringify(body);
      // Resumo parcial com erro deve tentar novamente, mesmo sob HTTP 200.
      if (res.statusCode === 200 && body?.ok === true && !serialized.includes('"ok":false') && !writes.has(empresa) && (versions.get(empresa) || 0) === version) {
        if (entries.size >= max) entries.delete(entries.keys().next().value);
        entries.set(key, { empresa, body: serialized, until: now() + Math.min(ttl, 60000) });
      }
      return json(body);
    };
    next();
  };
  return { leitura, mutacoes, invalidar };
}
const cachePainel = criarCachePainel();
module.exports = { criarCachePainel, cachePainel };
