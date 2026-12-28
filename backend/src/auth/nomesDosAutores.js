const { getIdentityStore } = require('./identityStore');
const { mapLimit } = require('../utils/mapLimit');

// Nome de quem gravou (app_users): alerta de diferença de caixa e preço mudado na comanda. Sem nome, fica o e-mail;
// sem conta, quem chama diz "alguém da equipe". Só ids que vieram de linhas da própria empresa.
async function nomesDosAutores(ids) {
  const store = getIdentityStore();
  const out = {};
  await mapLimit([...new Set(ids.filter(Boolean))].slice(0, 20), 4, async id => {
    const u = await store.getAppUser(id).catch(() => null);
    if (u) out[id] = u.nome || u.email || 'alguém da equipe';
  });
  return out;
}

module.exports = { nomesDosAutores };
