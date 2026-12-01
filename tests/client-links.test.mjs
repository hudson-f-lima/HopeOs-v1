import test from 'node:test';
import assert from 'node:assert/strict';
import { clientPageUrl, normalizeClientBase } from '../packages/shared/src/public-links.js';

const loc = href => { const u = new URL(href); return { href: u.href, search: u.search, hostname: u.hostname }; };
test('links legados preservam prefixo sem propagar query de autenticação', () => {
  const location = loc('https://example.test/HopeOs-v1/index.html?code=privado#fragmento');
  assert.equal(clientPageUrl('agendar.html', { location, slug: 'salão & spa' }), 'https://example.test/HopeOs-v1/agendar.html?s=sal%C3%A3o+%26+spa');
  const url = new URL(clientPageUrl('meu-horario.html', { location, token: 'sintetico/a+b' }));
  assert.equal(url.pathname, '/HopeOs-v1/meu-horario.html');
  assert.equal(url.search, '');
  assert.equal(new URLSearchParams(url.hash.slice(1)).get('t'), 'sintetico/a+b');
});
test('base estática entre origens mantém caminho e token apenas no fragmento', () => {
  const url = new URL(clientPageUrl('meu-horario.html', { location: loc('https://erp.test/app/index.html'), baseUrl: 'https://cliente.test/beleza', token: 'token-sintetico' }));
  assert.equal(url.href, 'https://cliente.test/beleza/meu-horario.html#t=token-sintetico');
  assert.equal(normalizeClientBase(''), '');
  assert.equal(normalizeClientBase('https://cliente.test/beleza/'), 'https://cliente.test/beleza/');
});
test('parâmetro apiBase só segue em página local, como no contrato existente', () => {
  const dev = clientPageUrl('agendar.html', { location: loc('http://localhost:5599/index.html?apiBase=http://127.0.0.1:3399/api'), slug: 'dev' });
  assert.equal(new URL(dev).searchParams.get('apiBase'), 'http://127.0.0.1:3399/api');
  const prod = clientPageUrl('agendar.html', { location: loc('https://erp.test/index.html?apiBase=https://evil.test'), slug: 'dev' });
  assert.equal(new URL(prod).searchParams.get('apiBase'), null);
});
test('configuração recusa esquema executável, credenciais, query e fragmento', () => {
  for (const value of ['javascript:alert(1)', '//evil.test', '/cliente', 'https://user:pass@cliente.test', 'https://cliente.test/?token=x', 'https://cliente.test/#x', 'https://cliente.test/?', 'https://cliente.test/#', ' https://cliente.test', 'https://cliente.test/\\pasta']) {
    assert.throws(() => normalizeClientBase(value));
  }
  assert.throws(() => clientPageUrl('../index.html', { location: loc('https://erp.test/') }));
});
