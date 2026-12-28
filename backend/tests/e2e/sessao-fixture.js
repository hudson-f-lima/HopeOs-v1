// Sessão da conta de preparo da dev-memory-api, restrita à origem local de testes.
let sessao;
let origemAtual;

async function autorizacaoAdmin(api) {
  const { origin, hostname } = new URL(api);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('O preparo E2E requer uma API local.');
  }
  if (origemAtual !== origin || !sessao || sessao.expires_at <= Date.now() / 1000 + 5) {
    const resposta = await fetch(origin + '/api/auth/login', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@dev.local', password: 'dev12345' })
    });
    if (!resposta.ok) throw new Error('Falha no login da fixture E2E: HTTP ' + resposta.status);
    const { data } = await resposta.json();
    if (!data?.access_token || !Number.isFinite(data.expires_at)) throw new Error('Sessão E2E inválida');
    sessao = { access_token: data.access_token, expires_at: data.expires_at };
    origemAtual = origin;
  }
  return 'Bearer ' + sessao.access_token;
}

// Proprietário acrescenta permissões individuais à pessoa daquele papel (a mesma rota da tela Equipe).
async function conceder(api, papel, permissoes) {
  const headers = { authorization: await autorizacaoAdmin(api), 'content-type': 'application/json' };
  const { data } = await (await fetch(api + '/api/equipe/permissoes', { headers })).json();
  const { membershipId } = data.pessoas.find(p => p.role === papel);
  const resposta = await fetch(`${api}/api/equipe/permissoes/${membershipId}`, { method: 'PUT', headers, body: JSON.stringify({ permissoes }) });
  if (!resposta.ok) throw new Error('Falha ao conceder permissão na fixture E2E: HTTP ' + resposta.status);
}

module.exports = { autorizacaoAdmin, conceder };
