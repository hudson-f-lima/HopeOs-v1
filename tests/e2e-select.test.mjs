import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import runner from '../backend/tests/e2e/run-all.js';
import selector from '../backend/tests/e2e/select-cases.js';

const cases = runner.CASOS;
const { selectCases, selectImpact, changedFiles } = selector;
const smoke = ['agendar', 'caixa', 'comanda', 'csp', 'login', 'monorepo', 'seguranca-pwa'];
const names = selection => selection.cases.map(({ nome }) => nome).sort();

test('documentação e módulos de fundação selecionam sempre os sete smokes P0', () => {
  const selected = selectImpact(cases, ['docs/notes.md', 'backend/src/flow/LedgerService.js']);
  assert.equal(selected.mode, 'surgical');
  assert.deepEqual(names(selected), smoke);
});

test('mudança no app cliente soma as suítes de booking, portal, push e links ao smoke', () => {
  const result = selectImpact(cases, ['apps/client/js/agendar.js']);
  const client = ['agendar-multiservico', 'agendar-oferta', 'cliente-conta-e-reservas', 'cliente-familia-sinal', 'link-online', 'link-pessoal', 'push-cliente'];
  assert.equal(result.mode, 'surgical');
  assert.deepEqual(names(result), [...smoke, ...client].sort());
});

test('documentação e governança na raiz selecionam sempre os sete smokes P0', () => {
  const selected = selectImpact(cases, ['HANDOFF.md', 'TASKS.md', '.claudeignore']);
  assert.equal(selected.mode, 'surgical');
  assert.deepEqual(names(selected), smoke);
});

test('mudança em checkout com espelhos gerados de public-assets.json permanece surgical no domínio checkout', () => {
  const result = selectImpact(cases, [
    'apps/business/js/ui/checkout.js',
    'js/ui/checkout.js',
    'service-worker.js',
    'agendar.html',
    'config.json'
  ]);
  const checkout = cases
    .map(({ nome }) => nome)
    .filter(n => /^(?:checkout-|comanda|caixa|estorno|split$|finops$)/.test(n));
  assert.equal(result.mode, 'surgical');
  assert.deepEqual(names(result), [...new Set([...smoke, ...checkout])].sort());
});

test('core e caminho executável sem mapeamento prevalecem sobre smoke e mapeamentos de domínio (fail-safe)', () => {
  for (const file of ['render.yaml', 'apps/business/js/app.js', 'package-lock.json',
    'backend/package-lock.json', 'backend/tests/e2e/select-cases.js', 'scripts/test-ai.sh',
    'backend/src/services/NaoMapeado.js', 'novo/desconhecido.js']) {
    const result = selectImpact(cases, ['docs/notes.md', 'apps/client/js/agendar.js', file]);
    assert.equal(result.mode, 'full', file);
    assert.equal(result.cases.length, cases.length);
  }
});

test('os quatro shards cobrem todas as suites, sem repetir, e preservam o filtro manual legado', () => {
  const shards = [1, 2, 3, 4].flatMap(i => names(selectCases({ cases, args: [`--shard=${i}/4`], env: { E2E_MODE: 'full' } })));
  const arquivos = readdirSync(new URL('../backend/tests/e2e/', import.meta.url)).filter(f => f.endsWith('.e2e.js'));
  assert.deepEqual(names({ cases }), arquivos.map(f => f.slice(0, -'.e2e.js'.length)).sort(), 'todo arquivo .e2e.js está no inventário');
  assert.equal(shards.length, cases.length);
  assert.equal(new Set(shards).size, cases.length);
  assert.deepEqual(shards.sort(), names({ cases }));
  assert.deepEqual(names(selectCases({ cases, args: ['login'], env: {} })), ['login']);
  assert.equal(selectCases({ cases, args: ['--shard=5/4'], env: {} }), null);
});

test('diff Git trata as duas pontas de rename e uma base ausente aciona full', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hope-tia-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=TIA fixture', '-c', 'user.email=tia@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = file => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), 'fixture');
  };
  git('init', '-q', '-b', 'tia-fixture');
  write('render.yaml');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  write('docs/notes.md');
  git('add', '.');
  git('commit', '-qm', 'docs');
  const cli = selectCases({ cases, args: ['--mode=surgical', '--base=' + base, '--shard=1/1'],
    env: { E2E_MODE: 'full', E2E_BASE_REF: 'inexistente', E2E_SHARD: '5/4' }, cwd });
  assert.equal(cli.mode, 'surgical');
  assert.deepEqual(names(cli), smoke);
  const selected = [1, 2, 3, 4].flatMap(i => names(selectCases({
    cases, args: [], env: { E2E_MODE: 'surgical', E2E_BASE_REF: base, E2E_SHARD: `${i}/4` }, cwd
  })));
  assert.deepEqual(selected.sort(), smoke);
  git('mv', 'render.yaml', 'docs/render.yaml');
  git('commit', '-qm', 'move core');
  assert.deepEqual(changedFiles(cwd, base).sort(), ['docs/notes.md', 'docs/render.yaml', 'render.yaml']);
  assert.equal(selectCases({ cases, args: [], env: { E2E_MODE: 'surgical', E2E_BASE_REF: base }, cwd }).mode, 'full');
  assert.equal(selectCases({ cases, args: [], env: { E2E_MODE: 'surgical', E2E_BASE_REF: 'inexistente' }, cwd }).mode, 'full');
});
