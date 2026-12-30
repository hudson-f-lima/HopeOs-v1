// O gate reproduzível sempre usa valores fictícios. Não herda banco/segredos locais.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const flowGateTests = Object.freeze([
  'pr1-contencao-multitenant-rbac-pix-gate.test.js',
  'metas-ganhos-ux-gate.test.js',
  's0-2-rbac-lgpd-perf-gate.test.js',
  'comandas-pagination-gate.test.js',
  'paginacao-estavel-gate.test.js',
  'caixa-recuperacao-gate.test.js',
  'caixa-composicao-erros.test.js',
  'escalas-ficha-ui-gate.test.js',
  'onda05-boot-producao-gate.test.js',
  'm21-recursos-waitlist-gate.test.js',
  'm21-tetris-ordenacao-gate.test.js',
  'm24-decision-card-gate.test.js',
  'm13-metricas-paridade-gate.test.js',
  'onda04-5-routes-gate.test.js',
  'flow-orchestrator-gate.test.js',
  'webhook-inbox-gate.test.js',
  'outbox-worker-gate.test.js',
  'saas-entitlements-gate.test.js',
  'saas-billing-dunning-gate.test.js',
  'tenant-wallet-b2b-gate.test.js',
  'noshow-governance-gate.test.js',
  'b2c-deposit-flow-gate.test.js',
  'cashback-yield-gate.test.js',
  'client-account-fifo-gate.test.js',
  'client-account-statement-order-gate.test.js',
  'professional-account-gate.test.js',
  'pr3-equipe-pagamentos-estorno-gate.test.js',
  'pr4-assinatura-e-abertura-ledger-gate.test.js',
  'pr5-d137-virada-leitura-410-gate.test.js',
  'pr6-pagar-equipe-ui-gate.test.js',
  'previa-semanal-equipe-gate.test.js',
  'fase-b-m16-fechamento-vales-gate.test.js',
  'contas-get-read-only-gate.test.js',
  'client-app-carteira-lotes-gate.test.js',
  'onda07a-pr4a-equipe-consolidado-gate.test.js',
  'onda07a-pr4b-d131-carteira-caixa-gate.test.js',
  'onda07a-pr5-cockpit-alertas-gate.test.js',
  'agenda-unidade-isolation-gate.test.js',
  'p0-agenda-context-gate.test.js',
  'perf-pwa-waterfall-gate.test.js',
  'busca-gate.test.js',
  'painel-lentes-m28-gate.test.js',
  'p2a-backend-hardening-gate.test.js',
  'checkout-046-repository.test.js',
  'checkout-046-memory.test.js',
  'hotfix-h-balcao-ledger-gate.test.js',
  'd137-paridade-saldo-equipe.test.js',
  'cloud-run-prep-gate.test.js',
  'deploy-cloud-run-workflow-gate.test.js'
]);

export function offlineEnv(input) {
  // dotenv não sobrescreve variáveis presentes, mesmo vazias. Assim toda chave
  // declarada pelo backend fica independente do .env e da máquina do operador.
  const config = readFileSync(new URL('../backend/src/config/env.js', import.meta.url), 'utf8');
  const empty = Object.fromEntries([...config.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map(match => [match[1], '']));
  return {
    ...input,
    ...empty,
    DOTENV_KEY: '',
    TZ: 'UTC',
    APP_TIMEZONE: 'America/Sao_Paulo',
    NODE_ENV: 'test',
    API_ACCESS_TOKEN: 'ci-dummy-token',
    LEGACY_TOKEN_AUTH_ENABLED: 'false',
    DEFAULT_EMPRESA_ID: '00000000-0000-0000-0000-000000000001',
    SUPABASE_URL: 'https://example.invalid',
    SUPABASE_SECRET_KEY: 'ci-dummy-key',
    SUPABASE_SERVICE_ROLE_KEY: 'ci-dummy-key',
    SUPABASE_PUBLISHABLE_KEY: '',
    SUPABASE_ANON_KEY: '',
    AUTH_GOOGLE_ENABLED: 'false',
    AUTH_APPLE_ENABLED: 'false',
    AUTH_MAGIC_LINK_ENABLED: 'false',
    AUTH_OTP_ENABLED: 'false',
    AUTH_LINK_IDENTITY_ENABLED: 'false'
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = offlineEnv(process.env);
  const flow = spawnSync(process.execPath, ['--test', ...flowGateTests.map(file => 'backend/tests/' + file)], {
    cwd: root, env, stdio: 'inherit'
  });
  if (flow.error) throw flow.error;
  if (flow.status !== 0) process.exit(flow.status || 1);
  for (const name of ['test:offline', 'test:finance', 'test:product']) {
    const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--prefix', 'backend', 'run', name], {
      cwd: root, env, stdio: 'inherit'
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
