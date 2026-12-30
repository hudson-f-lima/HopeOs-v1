const { getIdentityStore } = require('./identityStore');
const { mapLimit } = require('../utils/mapLimit');

// Nome de quem gravou (app_users): alerta de diferença de caixa e preço mudado na comanda.
// Só ids que vieram de linhas da própria empresa. Mantém o limite de 20 autores por leitura;
// nome indisponível (inclusive fora do limite) recebe o fallback genérico, jamais o e-mail.
async function nomesDosAutores(ids) {
  const store = getIdentityStore();
  const out = {};
  await mapLimit([...new Set(ids.filter(Boolean))].slice(0, 20), 4, async id => {
    const u = await store.getAppUser(id).catch(() => null);
    if (u) {
      const nome = typeof u.nome === 'string' ? u.nome.trim() : '';
      const email = typeof u.email === 'string' ? u.email.trim().toLowerCase() : '';
      out[id] = nome && (!email || nome.toLowerCase() !== email) ? nome : 'alguém da equipe';
    }
  });
  return out;
}

module.exports = { nomesDosAutores };
