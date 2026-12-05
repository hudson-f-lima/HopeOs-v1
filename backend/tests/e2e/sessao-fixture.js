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

module.exports = { autorizacaoAdmin };
