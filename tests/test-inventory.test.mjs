import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeInventory } from '../scripts/check-test-inventory.mjs';
import { postgresIntegrationTests } from '../scripts/run-onda05-postgres-gate.mjs';

const cli = fileURLToPath(new URL('../scripts/check-test-inventory.mjs', import.meta.url));
const tenantBoundary = 'tenant-boundary-gate.test.js';

function fixtureRepo(t, { extraFiles = [], scripts = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kortex-test-inventory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const backend = join(root, 'backend');
  const tests = join(backend, 'tests');
  const files = ['a.test.js', 'b.test.js', 'finance.test.js', 'product.test.js', tenantBoundary, ...extraFiles];
  for (const file of files) {
    const path = join(tests, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
  }
  writeFileSync(join(backend, 'package.json'), JSON.stringify({
    scripts: {
      'test:offline': 'npm run test:unit',
      'test:unit': 'node --test "./tests/a.test.js" tests/b.test.js',
      'test:finance': 'node tests/finance.test.js',
      'test:product': 'node tests/product.test.js',
      'test:tenant-boundary': `node tests/${tenantBoundary}`,
      'test:gate': 'npm run test:offline && npm run test:finance && npm run test:product && npm run test:tenant-boundary',
      ...scripts
    }
  }));
  return root;
}

function inventoryExitCode(root) {
  const { status, error } = spawnSync(process.execPath, [cli, ...(root ? [root] : [])], { stdio: 'ignore' });
  if (error) throw error;
  return status;
}

test('classifica scripts encadeados e os alvos explícitos de node --test', (t) => {
  const inventory = analyzeInventory(fixtureRepo(t));
  assert.deepEqual(inventory, {
    offline: ['a.test.js', 'b.test.js'],
    gate: ['a.test.js', 'b.test.js', 'finance.test.js', 'product.test.js'],
    integration: [tenantBoundary],
    uncovered: []
  });
});

test('reprova um teste que só aparece como argumento de um script Node', (t) => {
  const root = fixtureRepo(t, {
    extraFiles: ['orphan.test.js'],
    scripts: { 'test:finance': 'node tests/finance.test.js tests/orphan.test.js' }
  });
  assert.deepEqual(analyzeInventory(root).uncovered, ['orphan.test.js']);
  assert.equal(inventoryExitCode(root), 1);
});

test('reprova um teste órfão em subdiretório e ignora arquivos .e2e.js', (t) => {
  const root = fixtureRepo(t, { extraFiles: ['auth/nested/orphan.test.js', 'e2e/booking.e2e.js'] });
  assert.deepEqual(analyzeInventory(root).uncovered, ['auth/nested/orphan.test.js']);
  assert.equal(inventoryExitCode(root), 1);
});

test('classifica alvos Node aninhados pelos caminhos relativos à pasta de testes', (t) => {
  const root = fixtureRepo(t, {
    extraFiles: ['auth/a.test.js', 'auth/nested/a.test.js', 'e2e/booking.e2e.js'],
    scripts: {
      'test:unit': 'node --test tests/a.test.js tests/b.test.js tests/auth/a.test.js && node tests/auth/nested/a.test.js'
    }
  });
  const { offline, uncovered } = analyzeInventory(root);
  assert.deepEqual(offline, ['a.test.js', 'auth/a.test.js', 'auth/nested/a.test.js', 'b.test.js']);
  assert.deepEqual(uncovered, []);
  assert.equal(inventoryExitCode(root), 0);
});

test('reprova referência indireta a script npm inexistente', (t) => {
  const root = fixtureRepo(t, {
    scripts: { 'test:unit': 'node --test tests/a.test.js tests/b.test.js && npm run test:missing' }
  });
  assert.throws(() => analyzeInventory(root), /test:unit.*test:missing/);
  assert.equal(inventoryExitCode(root), 1);
});

test('reprova testes registrados como alternativa condicional com ||', (t) => {
  const root = fixtureRepo(t, {
    extraFiles: ['fallback.test.js'],
    scripts: {
      'test:offline': 'npm run test:unit || npm run test:fallback',
      'test:fallback': 'node tests/fallback.test.js'
    }
  });
  assert.throws(() => analyzeInventory(root), /test:offline.*\|\|/);
  assert.equal(inventoryExitCode(root), 1);
});

test('reprova inclusão do gate de integração na suíte local', (t) => {
  const root = fixtureRepo(t, {
    scripts: { 'test:offline': 'npm run test:unit && npm run test:tenant-boundary' }
  });
  assert.throws(() => analyzeInventory(root), /integração.*tenant-boundary-gate\.test\.js/);
  assert.equal(inventoryExitCode(root), 1);
});

test('a suíte local e a integração cobrem os arquivos de teste do backend', () => {
  const { gate, integration, uncovered } = analyzeInventory();
  const testsDir = fileURLToPath(new URL('../backend/tests/', import.meta.url));
  const tests = readdirSync(testsDir, { withFileTypes: true, recursive: true })
    .filter((file) => file.isFile() && file.name.endsWith('.test.js'))
    .map((file) => relative(testsDir, join(file.parentPath, file.name)).split(sep).join('/'))
    .sort();
  assert.deepEqual([...gate, ...integration].sort(), tests);
  assert.deepEqual(integration, [...postgresIntegrationTests, tenantBoundary].sort());
  assert.deepEqual(uncovered, []);
  assert.ok(gate.includes('finance-gate-v1.test.js'));
  assert.ok(gate.includes('product-foundation-gate.test.js'));
  assert.equal(inventoryExitCode(), 0);
});
