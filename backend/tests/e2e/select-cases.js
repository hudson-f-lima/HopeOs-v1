const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const publicAssets = JSON.parse(readFileSync(resolve(__dirname, '../../../scripts/public-assets.json'), 'utf8'));
const generatedMirrors = new Set([
  ...publicAssets.business,
  ...publicAssets.client,
  ...Object.keys(publicAssets.shared)
]);

const smoke = ['csp', 'seguranca-pwa', 'monorepo', 'login', 'agendar', 'comanda', 'caixa'];

const core = new Set([
  'render.yaml',
  '.github/workflows/ci.yml',
  'apps/business/index.html',
  'apps/business/js/app.js',
  'apps/business/js/api.js',
  'apps/business/js/state.js',
  'apps/business/css/app.css',
  'backend/src/app.js',
  'backend/src/routes/index.js',
  'backend/tests/e2e/run-all.js',
  'backend/tests/e2e/navegacao.js'
]);

const domains = [
  {
    paths: /^(?:apps\/client\/|backend\/src\/(?:routes\/(?:publicBooking|clientePortal)|services\/PublicBookingService)\.js$)/,
    suites: ['agendar*', 'cliente-*', 'push-cliente', 'link-*']
  },
  {
    paths: /^(?:apps\/business\/js\/ui\/agenda|backend\/src\/routes\/(?:disponibilidade|series)\.js$)/,
    suites: ['agenda-*', 'card-agendamento', 'regras-agenda', 'encaixe-*', 'series', 'slots', 'escalas', 'escalas-folha']
  },
  {
    paths: /^apps\/business\/js\/ui\/(?:checkout|caixa|estorno|comandas)/,
    suites: ['checkout-*', 'comanda*', 'caixa*', 'estorno*', 'split', 'finops']
  },
  {
    paths: /^apps\/business\/js\/ui\/(?:painel|cockpit|desempenho)/,
    suites: ['painel-*', 'cockpit', 'dashboard', 'desempenho-*', 'ganhos', 'metas', 'ocupacao-*']
  }
];

const smokeOnly = /^(?:docs\/|\.claude\/|\.agents\/|backend\/src\/(?:flow|webhooks|workers)\/|(?:[A-Z_]+\.md|\.claudeignore)$)/;
const packageManifest = /^(?:backend\/)?package[^/]*\.json$/;
const matchesSuite = (pattern, name) => pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

function selectImpact(cases, files) {
  const full = { mode: 'full', cases };
  if (!files || !smoke.every(name => cases.some(c => c.nome === name))) return full;
  const included = new Set(smoke);
  for (const file of files) {
    if (core.has(file) || packageManifest.test(file)) return full;
    if (generatedMirrors.has(file) || smokeOnly.test(file)) continue;
    const domain = domains.find(group => group.paths.test(file));
    if (!domain) return full;
    const matching = cases.filter(({ nome }) => domain.suites.some(pattern => matchesSuite(pattern, nome)));
    if (!matching.length) return full;
    for (const { nome } of matching) included.add(nome);
  }
  return { mode: 'surgical', cases: cases.filter(({ nome }) => included.has(nome)) };
}

function changedFiles(cwd, ref) {
  if (!ref) return null;
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const base = git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim();
    // Sem detecção de rename, o caminho antigo e o novo entram na decisão.
    return git(['diff', '--no-ext-diff', '--name-only', '--no-renames', '-z', base + '...HEAD', '--'])
      .split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

function selectCases({ cases, args, env, cwd }) {
  const options = {};
  const names = [];
  for (const arg of args) {
    const option = /^--(shard|mode|base)(?:=(.*))?$/.exec(arg);
    if (!option) { names.push(arg); continue; }
    const [, name, value] = option;
    if (Object.hasOwn(options, name) || !value) return null;
    options[name] = value;
  }
  const mode = options.mode ?? env.E2E_MODE;
  if (mode !== undefined && !['surgical', 'full'].includes(mode)) return null;
  if (mode !== undefined && names.length) return null;
  const unknown = names.filter(nome => !cases.some(c => c.nome === nome));
  if (unknown.length) throw new Error(`E2E desconhecidos: ${unknown.join(', ')}`);

  const shardInput = options.shard ?? env.E2E_SHARD;
  let shard;
  if (shardInput !== undefined) {
    const pair = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(shardInput);
    if (!pair) return null;
    const [indice, total] = pair.slice(1).map(Number);
    if (!Number.isSafeInteger(indice) || !Number.isSafeInteger(total) || indice > total) return null;
    shard = { indice, total };
  }

  const impact = mode === 'surgical'
    ? selectImpact(cases, changedFiles(cwd, options.base ?? env.E2E_BASE_REF))
    : { mode: 'full', cases };
  const selected = shard ? [...impact.cases]
    .sort((a, b) => (a.nome > b.nome) - (a.nome < b.nome))
    .filter((_, index) => index % shard.total === shard.indice - 1) : impact.cases;
  return { mode: impact.mode, cases: names.length ? selected.filter(c => names.includes(c.nome)) : selected, shard };
}

module.exports = { selectCases, selectImpact, changedFiles };
