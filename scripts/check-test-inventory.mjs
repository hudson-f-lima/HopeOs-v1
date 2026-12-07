import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flowGateTests } from './run-offline-gate.mjs';
import { postgresIntegrationTests } from './run-onda05-postgres-gate.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const tenantBoundary = 'tenant-boundary-gate.test.js';
const commandSeparators = new Set(['&&', ';', '\n']);

function* scriptCommands(name, script) {
  let command = [];
  for (const token of script.match(/"[^"]*"|'[^']*'|&&|\|\||[;\n]|[^\s&|;]+/g) ?? []) {
    if (token === '||') throw new Error(`${name} usa ||. Encadeie as execuções de teste com &&.`);
    if (commandSeparators.has(token)) {
      yield command;
      command = [];
    } else {
      command.push(token.replace(/^(['"])(.*)\1$/, '$2'));
    }
  }
  yield command;
}

/**
 * Lista os caminhos relativos a backend/tests, em ordem alfabética.
 * offline inclui test:offline e os gates Flow do runner da raiz.
 * integration inclui test:tenant-boundary e o runner PostgreSQL dedicado. uncovered lista os arquivos fora dos dois gates.
 */
export function analyzeInventory(root = repoRoot) {
  const backend = resolve(root, 'backend');
  const testsDir = join(backend, 'tests');
  const testPath = (path) => relative(testsDir, path).split(sep).join('/');
  const { scripts = {} } = JSON.parse(readFileSync(join(backend, 'package.json'), 'utf8'));
  const files = new Set(readdirSync(testsDir, { withFileTypes: true, recursive: true })
    .filter((file) => file.isFile() && file.name.endsWith('.test.js'))
    .map((file) => testPath(join(file.parentPath, file.name))));
  const inventory = new Map();
  const visiting = new Set();

  function collect(name, origin = 'Inventário do backend') {
    if (!Object.hasOwn(scripts, name)) throw new Error(`${origin} referencia o script npm inexistente ${name}.`);
    if (visiting.has(name)) throw new Error(`${origin} cria um ciclo entre scripts npm em ${name}.`);
    if (inventory.has(name)) return inventory.get(name);

    visiting.add(name);
    const tests = new Set();
    for (const [executable, ...args] of scriptCommands(name, scripts[name])) {
      if (executable === 'npm') {
        const [subcommand, ...runArgs] = args;
        let next = subcommand === 'test' ? 'test' : undefined;
        if (subcommand === 'run' || subcommand === 'run-script') {
          next = runArgs.find((arg) => !arg.startsWith('-'));
        }
        if (next) {
          for (const file of collect(next, name)) tests.add(file);
        }
      }

      if (executable !== 'node') continue;
      const testRunner = args[0] === '--test';
      const targets = testRunner ? args.slice(1).filter((arg) => !arg.startsWith('-')) : args.slice(0, 1);
      if (testRunner && targets.length === 0) {
        for (const file of files) tests.add(file);
      }
      for (const target of targets) {
        const file = testPath(resolve(backend, target));
        if (!file.endsWith('.test.js') || file.startsWith('../') || isAbsolute(file)) continue;
        if (!files.has(file)) throw new Error(`${name} referencia o arquivo inexistente backend/tests/${file}.`);
        tests.add(file);
      }
    }
    visiting.delete(name);
    inventory.set(name, tests);
    return tests;
  }

  const flow = existsSync(join(root, 'scripts/run-offline-gate.mjs')) ? flowGateTests : [];
  for (const file of flow) {
    if (!files.has(file)) throw new Error(`Gate Flow inexistente: backend/tests/${file}`);
  }
  const offline = [...new Set([...collect('test:offline'), ...flow])].sort();
  const gate = [...new Set([...offline, ...collect('test:finance'), ...collect('test:product')])].sort();
  const postgres = existsSync(join(root, 'scripts/run-onda05-postgres-gate.mjs')) ? postgresIntegrationTests : [];
  for (const file of postgres) {
    if (!files.has(file)) throw new Error(`Gate PostgreSQL inexistente: backend/tests/${file}`);
  }
  const integration = [...new Set([...collect('test:tenant-boundary'), ...postgres])].sort();
  collect('test:gate'); // O agregado legado também deve referenciar scripts válidos.

  if (!integration.includes(tenantBoundary)) {
    throw new Error(`test:tenant-boundary precisa executar o teste de integração ${tenantBoundary}.`);
  }
  const integrationInGate = integration.filter((file) => gate.includes(file));
  if (integrationInGate.length) {
    throw new Error(`O gate local inclui testes de integração: ${integrationInGate.join(', ')}.`);
  }
  const uncovered = [...files].filter((file) => !gate.includes(file) && !integration.includes(file)).sort();
  return { offline, gate, integration, uncovered };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { offline, gate, integration, uncovered } = analyzeInventory(process.argv[2]);
    console.log(`Inventário do backend — offline: ${offline.length}, gate local: ${gate.length}, integração: ${integration.length}, órfãos: ${uncovered.length}.`);
    if (uncovered.length) {
      console.error(`Testes órfãos:\n${uncovered.map((file) => `- backend/tests/${file}`).join('\n')}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
