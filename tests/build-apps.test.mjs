import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const script = join(repo, 'scripts/build-apps.mjs');

async function put(root, relativePath, bytes) {
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'kortex-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const contract = {
    business: ['index.html', 'js/app.js'],
    client: ['agendar.html', 'js/agendar.js'],
    shared: {
      'config.json': 'public/config.json',
      'js/api-base.js': 'src/api-base.js',
    },
  };
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));
  await put(root, 'apps/business/index.html', 'business');
  await put(root, 'apps/business/js/app.js', 'business app');
  await put(root, 'apps/client/agendar.html', 'client');
  await put(root, 'apps/client/js/agendar.js', 'client app');
  await put(root, 'packages/shared/public/config.json', '{}');
  await put(root, 'packages/shared/src/api-base.js', 'export {};');
  return { root, contract };
}

test('a CLI cria três artefatos e mantém o app cliente livre de módulos Business', async () => {
  const result = spawnSync(process.execPath, [script], { cwd: tmpdir(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);

  const files = async (target) =>
    (await readdir(join(repo, 'dist', target), { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(join(repo, 'dist', target).length + 1))
      .sort();

  assert.deepEqual(await files('client'), [
    '.nojekyll',
    'agendar.html',
    // Ícones PNG da instalação (Android e iOS), servidos pelos dois apps a partir de packages/shared.
    'apple-touch-icon.png',
    'config.json',
    'css/agendar.css',
    'icon-192.png',
    'icon-512.png',
    'icon-maskable-512.png',
    'icon.svg',
    'js/agendar.js',
    'js/api-base.js',
    'js/brand-theme.js',
    // D-127: motor puro de calendário (packages/shared), sem DOM nem código do Business.
    'js/calendar-grid.js',
    'js/calendario-cliente.js',
    'js/cliente-auth.js',
    'js/cliente-carteira.js',
    'js/meu-horario.js',
    'js/public-links.js',
    'js/push-cliente.js',
    'js/runtime-config.js',
    'manifest-cliente.json',
    'meu-horario.html',
    'sw-cliente.js',
  ]);
  const business = await files('business');
  assert.ok(business.includes('index.html'));
  assert.ok(business.includes('js/auth-sdk.js'));
  assert.ok(business.includes('js/vendor/supabase-2.109.0.js'));
  assert.ok(business.includes('js/vendor/SUPABASE-LICENSE.txt'));
  assert.ok(business.includes('fonts/InterVariable.woff2'));
  assert.ok(business.includes('fonts/INTER-LICENSE.txt'));
  assert.ok(!business.includes('agendar.html'));
  assert.deepEqual(await files('legacy'), [...new Set([...business, ...await files('client')])].sort());

  const apiBase = await readFile(join(repo, 'packages/shared/src/api-base.js'));
  for (const target of ['business', 'client', 'legacy']) {
    assert.deepEqual(await readFile(join(repo, 'dist', target, 'js/api-base.js')), apiBase);
  }
});

test('o build aplica a allowlist mesmo quando arquivos privados existem sob o app', async (t) => {
  const { root } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  for (const path of ['js/auth-sdk.js', 'js/ui/financeiro.js', 'js/vendor/supabase.js', 'backend/src/index.js', '.env', 'package.json']) {
    await put(root, `apps/client/${path}`, 'fora do contrato');
  }

  await buildApps({ root, target: 'client' });
  const paths = ['agendar.html', 'config.json', 'js/agendar.js', 'js/api-base.js'];
  const sha256 = await readFile(join(root, 'dist/client.sha256.json'), 'utf8');
  const inventory = JSON.parse(sha256);
  assert.deepEqual(Object.keys(inventory), paths);
  for (const path of paths) {
    const bytes = await readFile(join(root, 'dist/client', path));
    assert.equal(inventory[path], createHash('sha256').update(bytes).digest('hex'));
  }

  await put(root, 'dist/client/js/old.js', 'build anterior');
  await buildApps({ root, target: 'client' });
  assert.equal(existsSync(join(root, 'dist/client/js/old.js')), false);
  assert.equal(await readFile(join(root, 'dist/client.sha256.json'), 'utf8'), sha256);
});

test('legacy rejeita colisões com bytes divergentes', async (t) => {
  const { root, contract } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  contract.client.push('js/app.js');
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));
  await put(root, 'apps/client/js/app.js', 'client app');

  await assert.rejects(buildApps({ root, target: 'legacy' }), /legacy.*js\/app\.js/i);
  assert.equal(existsSync(join(root, 'dist/legacy')), false);

  await put(root, 'apps/client/js/app.js', 'business app');
  await buildApps({ root, target: 'legacy' });
  assert.equal(await readFile(join(root, 'dist/legacy/js/app.js'), 'utf8'), 'business app');
});

test('a verificação da projeção identifica diferenças de bytes, ausências e sobras', async (t) => {
  const { root, contract } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  const sync = () => buildApps({ root, target: 'legacy', compat: 'sync' });
  const check = () => buildApps({ root, target: 'legacy', compat: 'check' });
  await sync();
  await check();

  await put(root, 'index.html', 'edição só na raiz');
  await rm(join(root, 'agendar.html'));
  await put(root, 'js/old.js', 'projeção antiga');
  await put(root, 'index.pre-merge-v1.1.backup.html', 'histórico');
  await put(root, 'docs/README.md', 'documentação');

  await assert.rejects(check(), (error) => {
    for (const path of ['index.html', 'agendar.html', 'js/old.js']) {
      assert.ok(error.message.includes(path), `diferença esperada: ${path}`);
    }
    return true;
  });
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), 'edição só na raiz');
  assert.equal(existsSync(join(root, 'agendar.html')), false);
  assert.equal(existsSync(join(root, 'js/old.js')), true);

  await sync();
  await check();
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), 'business');
  assert.equal(existsSync(join(root, 'js/old.js')), false);
  assert.equal(await readFile(join(root, 'index.pre-merge-v1.1.backup.html'), 'utf8'), 'histórico');
  assert.equal(await readFile(join(root, 'docs/README.md'), 'utf8'), 'documentação');

  contract.business = ['index.html'];
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));
  await rm(join(root, 'apps/business/js/app.js'));
  await assert.rejects(check(), /js\/app\.js/);
  await sync();
  assert.equal(existsSync(join(root, 'js/app.js')), false);

  await rm(join(root, 'apps/business/index.html'));
  await assert.rejects(check(), /apps\/business\/index\.html/);
  await assert.rejects(sync(), /apps\/business\/index\.html/);
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), 'business');
});

test('o build rejeita caminhos que escapam da origem declarada', async (t) => {
  const { root, contract } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  contract.shared['config.json'] = '../../backend/package.json';
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));
  await put(root, 'backend/package.json', '{"private":true}');

  await assert.rejects(buildApps({ root, target: 'client' }), /caminho.*\.\.\/\.\.\/backend/i);
  assert.equal(existsSync(join(root, 'dist/client')), false);
});

test('sync preserva toda a projeção ao encontrar sobra fora do contrato público', async (t) => {
  const { root } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  const sync = () => buildApps({ root, target: 'legacy', compat: 'sync' });
  await sync();

  await put(root, 'apps/business/index.html', 'business atualizado');
  await put(root, 'js/old.js', 'projeção antiga');
  await put(root, 'js/z-anotacoes.md', 'anotações locais');

  await assert.rejects(
    buildApps({ root, target: 'legacy', compat: 'check' }),
    /sobra: js\/z-anotacoes\.md/,
  );
  await assert.rejects(sync(), /fora do contrato público: js\/z-anotacoes\.md/);
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), 'business');
  assert.equal(await readFile(join(root, 'js/old.js'), 'utf8'), 'projeção antiga');
  assert.equal(await readFile(join(root, 'js/z-anotacoes.md'), 'utf8'), 'anotações locais');
});

test('o build recusa symlinks da fonte e da projeção', async (t) => {
  const { root } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  const sync = (worktree = root) => buildApps({ root: worktree, compat: 'sync' });
  await put(root, 'fora/manage.js', 'original');
  await rm(join(root, 'apps/client/js/agendar.js'));
  await symlink(join(root, 'fora/manage.js'), join(root, 'apps/client/js/agendar.js'));
  await assert.rejects(sync(), /link simbólico.*apps\/client\/js\/agendar\.js/i);
  assert.equal(existsSync(join(root, 'index.html')), false);
  await rm(join(root, 'apps/client/js/agendar.js'));
  await put(root, 'apps/client/js/agendar.js', 'client app');

  await symlink(join(root, 'fora'), join(root, 'js'), 'dir');
  await assert.rejects(sync(), /link simbólico.*js/i);
  assert.equal(existsSync(join(root, 'fora/app.js')), false);
  assert.equal(existsSync(join(root, 'index.html')), false);
  await rm(join(root, 'js'));

  await symlink(join(root, 'fora/manage.js'), join(root, 'index.html'));
  await assert.rejects(sync(), /link simbólico.*index\.html/i);
  assert.equal(await readFile(join(root, 'fora/manage.js'), 'utf8'), 'original');
  await rm(join(root, 'index.html'));

  await symlink(root, join(root, 'fora/raiz'), 'dir');
  await assert.rejects(sync(join(root, 'fora/raiz')), /link simbólico.*raiz/i);
});

test('o build usa uma URL de publicação só no artefato Business', async (t) => {
  const { root, contract } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  const config = "export const CLIENT_PUBLIC_URL = '';\n";
  await put(root, 'apps/business/js/client-config.js', config);
  await put(root, 'packages/shared/package.json', '{"type":"module"}');
  for (const path of ['api-base.js', 'public-links.js']) {
    const source = `packages/shared/src/${path}`;
    await put(root, source, await readFile(join(repo, source)));
  }
  contract.business.push('js/client-config.js');
  contract.shared['js/public-links.js'] = 'src/public-links.js';
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));

  const clientPublicUrl = 'https://cliente.example/kortex';
  for (const target of ['all', 'client', 'legacy']) {
    await assert.rejects(buildApps({ root, target, clientPublicUrl }), /KORTEX_CLIENT_PUBLIC_URL.*business/i);
  }
  await assert.rejects(buildApps({ root, target: 'business', compat: 'sync', clientPublicUrl }), /modo de compatibilidade/i);
  await assert.rejects(buildApps({ root, target: 'business', clientPublicUrl: 'javascript:alert(1)' }), /HTTP\(S\)/i);
  assert.equal(existsSync(join(root, 'dist/business')), false);

  await buildApps({ root, target: 'business', clientPublicUrl });
  const output = join(root, 'dist/business/js/client-config.js');
  assert.equal(await readFile(output, 'utf8'), 'export const CLIENT_PUBLIC_URL = "https://cliente.example/kortex/";\n');
  assert.equal(await readFile(join(root, 'apps/business/js/client-config.js'), 'utf8'), config);
  assert.equal(existsSync(join(root, 'js/client-config.js')), false);

  await buildApps({ root, target: 'all', compat: 'sync', clientPublicUrl: '' });
  assert.equal(await readFile(output, 'utf8'), config);
  assert.equal(await readFile(join(root, 'js/client-config.js'), 'utf8'), config);
  assert.equal(existsSync(join(root, 'dist/client/js/client-config.js')), false);
});

test('o build rejeita um diretório raiz acessível por ancestral simbólico', async (t) => {
  const { root } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  const child = join(root, 'projeto');
  await mkdir(child);
  const link = join(root, 'link');
  await symlink(root, link, 'dir');

  await assert.rejects(
    buildApps({ root: join(link, 'projeto'), compat: 'sync' }),
    /link simbólico.*link/i,
  );
});

test('o build aceita woff2 e INTER-LICENSE.txt em fonts/ e rejeita extensões fora do contrato', async (t) => {
  const { root, contract } = await fixture(t);
  const { buildApps } = await import('../scripts/build-apps.mjs');
  await put(root, 'apps/business/fonts/InterVariable.woff2', 'wOF2');
  await put(root, 'apps/business/fonts/INTER-LICENSE.txt', 'SIL OFL 1.1');
  contract.business.push('fonts/InterVariable.woff2', 'fonts/INTER-LICENSE.txt');
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));
  await buildApps({ root, target: 'legacy', compat: 'sync' });
  assert.equal(await readFile(join(root, 'fonts/InterVariable.woff2'), 'utf8'), 'wOF2');

  // Controle negativo: arquivo executável ou texto arbitrário em fonts/ é recusado.
  await put(root, 'apps/business/fonts/indevido.js', 'alert(1)');
  contract.business.push('fonts/indevido.js');
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));
  await assert.rejects(buildApps({ root, target: 'business' }), /fora do contrato público: fonts\/indevido\.js/);
});

test('--publish deriva a versão do cache do conteúdo e deixa fonte e projeção intactas', async (t) => {
  const { buildApps } = await import('../scripts/build-apps.mjs');
  const { root, contract } = await fixture(t);
  const sw = "const CACHE_NAME = 'hope-os-shell-v1-1-fonte';\n";
  contract.business.push('service-worker.js');
  await put(root, 'scripts/public-assets.json', JSON.stringify(contract));
  await put(root, 'apps/business/service-worker.js', sw);
  const publicar = async () => {
    await buildApps({ root, target: 'legacy', publish: true });
    return (await readFile(join(root, 'dist/legacy/service-worker.js'), 'utf8')).match(/'(hope-os-shell-[a-f0-9]{16})'/)?.[1];
  };

  const primeira = await publicar();
  assert.ok(primeira, 'o artefato recebe a versão derivada');
  assert.equal(await publicar(), primeira, 'conteúdo igual mantém a versão');
  assert.equal(await readFile(join(root, 'apps/business/service-worker.js'), 'utf8'), sw);

  await put(root, 'apps/business/service-worker.js', sw.replace('v1-1-fonte', 'v1-2-outra'));
  assert.equal(await publicar(), primeira, 'o rótulo da fonte não altera a versão');
  await put(root, 'apps/business/service-worker.js', `${sw}// lógica nova\n`);
  assert.notEqual(await publicar(), primeira, 'código do service worker alterado troca a versão');
  await put(root, 'apps/business/service-worker.js', sw);
  await put(root, 'apps/business/js/app.js', 'business app alterado');
  assert.notEqual(await publicar(), primeira, 'asset alterado troca a versão');

  const dist = async (alvo) => readFile(join(root, 'dist', alvo, 'service-worker.js'), 'utf8');
  await buildApps({ root, target: 'legacy', publish: true });
  const isolado = await dist('legacy');
  await buildApps({ root, target: 'all', publish: true });
  assert.equal(await dist('legacy'), isolado, 'o E2E (alvo all) e a publicação (alvo legacy) geram o mesmo service worker');
  assert.equal(await dist('business'), sw, 'só o artefato publicado recebe a versão');
  await assert.rejects(buildApps({ root, target: 'business', publish: true }), /--publish requer o alvo legacy/);
  await assert.rejects(buildApps({ root, target: 'legacy', compat: 'check', publish: true }), /--publish requer o alvo legacy/);
  await put(root, 'apps/business/service-worker.js', 'sem versão');
  await assert.rejects(publicar(), /uma única linha CACHE_NAME/);
});
