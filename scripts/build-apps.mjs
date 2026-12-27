import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const apps = ['business', 'client'];
const targets = [...apps, 'legacy'];
const managedDirs = ['css', 'fonts', 'js'];
const managedRootFiles = [
  '.nojekyll',
  'agendar.html',
  'apple-touch-icon.png',
  'config.json',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'icon.svg',
  'index.html',
  'manifest-cliente.json',
  'manifest.json',
  'meu-horario.html',
  'service-worker.js',
  'sw-cliente.js',
];

function assertRelativePath(path) {
  if (typeof path !== 'string' || path.split('/').some(
    (part) => !/^[a-zA-Z0-9_.-]+$/.test(part) || part === '.' || part === '..',
  )) {
    throw new Error(`Caminho inválido no contrato público: ${path}`);
  }
}

function assertPublicPath(path) {
  assertRelativePath(path);
  if (!managedRootFiles.includes(path) &&
      !/^js\/.+\.js$|^css\/.+\.css$|^fonts\/[a-zA-Z0-9_.-]+\.woff2$/.test(path) &&
      path !== 'js/vendor/SUPABASE-LICENSE.txt' &&
      path !== 'fonts/INTER-LICENSE.txt') {
    throw new Error(`Caminho fora do contrato público: ${path}`);
  }
}

function assertType(info, type, path) {
  if (info.isSymbolicLink()) throw new Error(`Link simbólico recusado: ${path}`);
  const matches = type === 'directory' ? info.isDirectory() : info.isFile();
  if (!matches) throw new Error(`Tipo inesperado no caminho ${path}: esperado ${type}`);
}

async function stat(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Checa os ancestrais com lstat antes de acessar a origem ou o destino.
async function inspectPath(root, path, type) {
  const parts = path.split('/');
  let absolute = root;
  for (const [index, part] of parts.entries()) {
    absolute = join(absolute, part);
    const info = await stat(absolute);
    if (!info) return false;
    assertType(info, index === parts.length - 1 ? type : 'directory', parts.slice(0, index + 1).join('/'));
  }
  return true;
}

async function readAsset(root, path) {
  if (!await inspectPath(root, path, 'file')) throw new Error(`Arquivo ausente: ${path}`);
  const handle = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function readContract(root) {
  const contract = JSON.parse(await readAsset(root, 'scripts/public-assets.json'));
  if (!contract || !apps.every((app) => Array.isArray(contract[app])) ||
      !contract.shared || typeof contract.shared !== 'object' || Array.isArray(contract.shared)) {
    throw new Error('Contrato público inválido. Confira scripts/public-assets.json.');
  }
  return contract;
}

function addAsset(assets, path, bytes, target) {
  if (assets.has(path) && !assets.get(path).equals(bytes)) {
    throw new Error(`Colisão com bytes divergentes no alvo ${target}: ${path}`);
  }
  assets.set(path, bytes);
}

async function collectShared(root, contract) {
  const files = new Map();
  for (const [path, source] of Object.entries(contract.shared)) {
    assertPublicPath(path);
    assertRelativePath(source);
    const sourcePrefix = path.startsWith('js/') ? 'src/' : 'public/';
    if (!source.startsWith(sourcePrefix)) {
      throw new Error(`Caminho fora da origem compartilhada ${sourcePrefix}: ${source}`);
    }
    files.set(path, await readAsset(root, `packages/shared/${source}`));
  }
  if (files.has('js/runtime-config.js') && files.has('config.json')) {
    const cfg = JSON.parse(files.get('config.json').toString('utf8'));
    if (typeof cfg?.apiBase === 'string' && cfg.apiBase.trim()) {
      const apiBase = cfg.apiBase.trim().replace(/\/+$/, '');
      const current = files.get('js/runtime-config.js').toString('utf8');
      const updated = current.replace(
        /^export const DEFAULT_API_BASE = .*?;$/m,
        `export const DEFAULT_API_BASE = ${JSON.stringify(apiBase)};`,
      );
      files.set('js/runtime-config.js', Buffer.from(updated, 'utf8'));
    }
  }
  return files;
}

async function collectApp(root, contract, app, shared) {
  const files = new Map(shared);
  for (const path of contract[app]) {
    assertPublicPath(path);
    addAsset(files, path, await readAsset(root, `apps/${app}/${path}`), app);
  }
  return files;
}

function combineApps(artifacts) {
  const legacy = new Map();
  for (const app of apps) {
    for (const [path, bytes] of artifacts.get(app)) {
      addAsset(legacy, path, bytes, 'legacy');
    }
  }
  return legacy;
}

// Na publicação, a versão do cache sai do conteúdo servido: conteúdo novo gera nome novo, conteúdo igual mantém o nome.
function stampShellCache(files) {
  const path = 'service-worker.js';
  const source = files.get(path)?.toString('utf8') ?? '';
  const pattern = /^const CACHE_NAME = 'hope-os-shell-[\w.-]+';$/gm;
  if ((source.match(pattern) ?? []).length !== 1) {
    throw new Error('--publish exige uma única linha CACHE_NAME em service-worker.js.');
  }
  const hash = createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    const bytes = name === path ? Buffer.from(source.replace(pattern, '')) : files.get(name);
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  const cacheName = `hope-os-shell-${hash.digest('hex').slice(0, 16)}`;
  files.set(path, Buffer.from(source.replace(pattern, `const CACHE_NAME = '${cacheName}';`)));
}

async function listFiles(root, directory) {
  if (!await inspectPath(root, directory, 'directory')) return [];
  const paths = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      paths.push(...await listFiles(root, path));
    } else {
      assertType(entry, 'file', path);
      paths.push(path);
    }
  }
  return paths.sort();
}

async function projectionChanges(root, legacy) {
  const present = new Set();
  for (const path of managedRootFiles) {
    if (await inspectPath(root, path, 'file')) present.add(path);
  }
  for (const dir of managedDirs) {
    for (const path of await listFiles(root, dir)) present.add(path);
  }

  const absent = [];
  const changed = [];
  for (const path of [...legacy.keys()].sort()) {
    if (!present.has(path)) {
      absent.push(path);
    } else if (!legacy.get(path).equals(await readAsset(root, path))) {
      changed.push(path);
    }
  }
  const extra = [...present].filter((path) => !legacy.has(path)).sort();
  return { absent, changed, extra };
}

async function writeProjectionFile(root, path, bytes) {
  await inspectPath(root, path, 'file');
  const destination = join(root, path);
  await mkdir(dirname(destination), { recursive: true });
  const staging = await mkdtemp(join(dirname(destination), '.kortex-'));
  try {
    const temporaryFile = join(staging, 'asset');
    await writeFile(temporaryFile, bytes);
    await rename(temporaryFile, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function reconcileProjection(root, legacy, compat) {
  const { absent, changed, extra } = await projectionChanges(root, legacy);
  if (compat === 'check') {
    const differences = [
      ...absent.map((path) => `ausente: ${path}`),
      ...changed.map((path) => `bytes divergentes: ${path}`),
      ...extra.map((path) => `sobra: ${path}`),
    ];
    if (differences.length) {
      throw new Error(`Projeção legada divergente. Rode npm run compat:sync.\n${differences.join('\n')}`);
    }
    return;
  }
  for (const path of extra) assertPublicPath(path);
  for (const path of extra) {
    if (await inspectPath(root, path, 'file')) await rm(join(root, path));
  }
  for (const path of [...absent, ...changed]) {
    await writeProjectionFile(root, path, legacy.get(path));
  }
}

async function writeArtifact(root, target, files) {
  const publicDir = `dist/${target}`;
  const inventory = `dist/${target}.sha256.json`;
  await listFiles(root, publicDir);
  await inspectPath(root, inventory, 'file');
  await mkdir(join(root, 'dist'), { recursive: true });

  const staging = await mkdtemp(join(root, 'dist', `.${target}-`));
  try {
    const stagedPublic = join(staging, 'public');
    const stagedInventory = join(staging, 'sha256.json');
    const hashes = {};
    await mkdir(stagedPublic);
    for (const path of [...files.keys()].sort()) {
      const destination = join(stagedPublic, path);
      const bytes = files.get(path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, bytes);
      hashes[path] = createHash('sha256').update(bytes).digest('hex');
    }
    await writeFile(stagedInventory, JSON.stringify(hashes, null, 2) + '\n');
    await rm(join(root, publicDir), { recursive: true, force: true });
    await rename(stagedPublic, join(root, publicDir));
    await rename(stagedInventory, join(root, inventory));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function buildApps({
  root = repoRoot,
  target = 'all',
  compat,
  publish = false,
  clientPublicUrl = process.env.KORTEX_CLIENT_PUBLIC_URL ?? '',
} = {}) {
  if (![...targets, 'all'].includes(target)) throw new Error(`Alvo desconhecido: ${target}`);
  if (compat !== undefined && !['check', 'sync'].includes(compat)) throw new Error(`Modo desconhecido: ${compat}`);
  if (clientPublicUrl !== '' && (target !== 'business' || compat)) {
    throw new Error('KORTEX_CLIENT_PUBLIC_URL requer o build business sem modo de compatibilidade.');
  }

  if (publish && (!['legacy', 'all'].includes(target) || compat)) {
    throw new Error('--publish requer o alvo legacy ou all, sem modo de compatibilidade.');
  }

  root = resolve(root);
  assertType(await lstat(root), 'directory', root);
  if (await realpath(root) !== root) throw new Error(`Link simbólico recusado no caminho da raiz: ${root}`);
  const contract = await readContract(root);
  const shared = await collectShared(root, contract);
  const artifacts = new Map();
  const appTargets = compat || target === 'all' || target === 'legacy' ? apps : [target];
  for (const app of appTargets) {
    artifacts.set(app, await collectApp(root, contract, app, shared));
  }
  if (compat || target === 'all' || target === 'legacy') {
    artifacts.set('legacy', combineApps(artifacts));
  }

  if (clientPublicUrl !== '') {
    const validator = 'packages/shared/src/public-links.js';
    await inspectPath(root, validator, 'file');
    const { normalizeClientBase } = await import(pathToFileURL(join(root, validator)).href);
    const url = normalizeClientBase(clientPublicUrl);
    artifacts.get('business').set('js/client-config.js', Buffer.from(
      `export const CLIENT_PUBLIC_URL = ${JSON.stringify(url)};\n`,
    ));
  }
  if (publish) stampShellCache(artifacts.get('legacy'));
  if (compat) await reconcileProjection(root, artifacts.get('legacy'), compat);

  for (const app of target === 'all' ? targets : [target]) {
    await writeArtifact(root, app, artifacts.get(app));
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      'compat-sync': { type: 'boolean' },
      'compat-check': { type: 'boolean' },
      publish: { type: 'boolean' },
    },
  });
  if (positionals.length > 1 || (values['compat-sync'] && values['compat-check'])) {
    throw new Error('Uso: node scripts/build-apps.mjs [business|client|legacy|all] [--compat-sync|--compat-check|--publish]');
  }
  const compat = values['compat-sync'] ? 'sync' : values['compat-check'] ? 'check' : undefined;
  await buildApps({ target: positionals[0], compat, publish: values.publish });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
