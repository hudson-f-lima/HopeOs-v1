// Roda todos os E2E da PWA como o CI: servidor estático com os headers do
// render.yaml (CSP incluída) + uma dev-memory-api NOVA por script (cada E2E
// assume o seed recém-criado). Reprova se o script sair ≠ 0 ou se imprimir uma
// lista de erros/violações não vazia (ex.: `ERROS: ["..."]`).
//
// Uso (na raiz do repo): node backend/tests/e2e/run-all.js [--mode=surgical|full] [--base=ref] [--shard=i/n] [nome ...]
//   Playwright vem de NODE_PATH (CI: diretório temporário; local: `npm root -g`).
//   E2E_API_SCRIPT troca o script da API (ex.: wrapper de medição).
// Servidores são parados pelo PID do processo filho (nada de pkill -f).
const { spawn, execSync, execFileSync } = require('child_process');
const path = require('path');
const { selectCases } = require('./select-cases');

const ROOT = path.resolve(__dirname, '../..', '..');
const API_SCRIPT = process.env.E2E_API_SCRIPT || path.join(ROOT, 'backend/scripts/dev-memory-api.js');
const amanha = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
// O navegador do teste roda no fuso do salão, como o aparelho de quem usa o app. A PWA
// calcula "hoje" pelo relógio do aparelho; num runner em UTC, entre 21h e meia-noite de
// Brasília, "hoje" do navegador já era o dia seguinte e os roteiros de agenda falhavam.
const FUSO_DO_SALAO = 'America/Sao_Paulo';
const API_ENV = {
  NODE_ENV: 'test',
  PORT: '3399',
  APP_TIMEZONE: FUSO_DO_SALAO,
  DEFAULT_EMPRESA_ID: '00000000-0000-0000-0000-000000000001',
  APP_PUBLIC_URL: 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api',
  SUPABASE_URL: 'http://127.0.0.1:3399',
  SUPABASE_SECRET_KEY: 'dev-memory',
  SUPABASE_PUBLISHABLE_KEY: '',
  SUPABASE_ANON_KEY: '',
  AUTH_LINK_IDENTITY_ENABLED: 'false'
};

const CASOS = [
  { nome: 'monorepo', env: { DEV_PUBLIC_SLUG: 'salao-dev', CORS_ORIGIN: 'http://127.0.0.1:5599,http://127.0.0.1:5601,http://127.0.0.1:5602' } },
  { nome: 'csp' },
  { nome: 'seguranca-pwa' },
  { nome: 'pwa-cache-http', env: { CORS_ORIGIN: 'http://127.0.0.1:5603' } },
  { nome: 'login', env: { API_ACCESS_TOKEN: 'dev', LEGACY_TOKEN_AUTH_ENABLED: 'true' } },
  { nome: 'equipe' },
  { nome: 'convite' },
  { nome: 'auth-social', env: {
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e',
    AUTH_GOOGLE_ENABLED: 'true',
    AUTH_APPLE_ENABLED: 'true',
    AUTH_MAGIC_LINK_ENABLED: 'true',
    AUTH_OTP_ENABLED: 'true'
  } },
  { nome: 'onboarding', env: { DEV_EMPRESA_VAZIA: '1' } },
  { nome: 'consultas-brasil-onboarding', env: { DEV_EMPRESA_VAZIA: '1' } },
  { nome: 'consultas-brasil-escala' },
  { nome: 'onda-b' },
  { nome: 'agenda-novo' },
  { nome: 'agenda-novo-resposta' },
  { nome: 'agenda-combinacoes-atrasadas' },
  { nome: 'agenda-intencao' },
  { nome: 'slots', env: { E2E_DATE: amanha } },
  { nome: 'lembretes' },
  { nome: 'presenca', env: { DEV_CLOCK_ISO: '2026-12-01T02:59:59Z' } },
  { nome: 'caixa' },
  { nome: 'cliente-familia-sinal', env: { DEV_PUBLIC_SLUG: 'salao-dev', AUTH_OTP_ENABLED: 'true', AUTH_MAGIC_LINK_ENABLED: 'true', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e' } },
  { nome: 'agenda-conta-saas' },
  { nome: 'agendar', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'agendar-oferta', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'agendar-multiservico', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'grade-link', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'estorno' },
  { nome: 'ganhos', env: { EQUIPE_PAGAMENTOS_LIBERADOS: 'true' } },
  { nome: 'pagar-equipe', env: { EQUIPE_PAGAMENTOS_LIBERADOS: 'true' } },
  { nome: 'pagar-equipe-trava', env: { EQUIPE_PAGAMENTOS_LIBERADOS: 'false' } },
  { nome: 'finops', env: { EQUIPE_PAGAMENTOS_LIBERADOS: 'true' } },
  { nome: 'metas' },
  { nome: 'comanda' },
  { nome: 'comanda-tela' },
  { nome: 'comanda-guardas' },
  { nome: 'comanda-preco' },
  { nome: 'comanda-origem' },
  { nome: 'comandas-navegacao' }, // 046: fechamento unitário e agrupado na unidade da sessão.
  { nome: 'comandas-checkout-lista' },
  { nome: 'comandas-periodo' },
  { nome: 'retorno-cliente' },
  { nome: 'estorno-periodo' },
  { nome: 'caixa-periodo', env: { DEV_CLOCK_ISO: '2026-12-01T02:59:59Z' } },
  { nome: 'caixa-cego' },
  { nome: 'caixa-recuperacao' },
  { nome: 'caixa-cancelar-tentativa' },
  { nome: 'periodo-escala' },
  { nome: 'periodo-mes' },
  { nome: 'gestao-navegacao' },
  { nome: 'gestao-aparencia' },
  { nome: 'busca' },
  { nome: 'checkout-retomada' },
  { nome: 'agora' },
  { nome: 'dashboard' },
  { nome: 'cockpit' },
  { nome: 'painel-bento' },
  { nome: 'painel-lentes' },
  { nome: 'painel-composicao' },
  { nome: 'painel-dinheiro' },
  { nome: 'painel-saude' },
  { nome: 'painel-preferencias' },
  { nome: 'painel-precisa' },
  { nome: 'painel-precisa-dia' },
  { nome: 'painel-ritmo' },
  { nome: 'painel-periodo' },
  { nome: 'painel-sob-demanda' },
  { nome: 'painel-resumo', env: { DEV_CLOCK_ISO: '2026-11-29T15:00:00Z' } },
  { nome: 'desempenho-salao' },
  { nome: 'ocupacao-realizada' },
  { nome: 'split' },
  { nome: 'permissoes' },
  { nome: 'escalas' },
  { nome: 'escalas-folha' },
  { nome: 'agenda-bloqueio' },
  { nome: 'agenda-grade-dinamica' },
  { nome: 'agenda-cards' },
  { nome: 'agenda-arraste' },
  { nome: 'agenda-colunas' },
  { nome: 'agenda-alcas' },
  { nome: 'agenda-lado-a-lado' },
  { nome: 'agenda-arrastar-vazio' },
  { nome: 'encaixe-perguntar' },
  { nome: 'card-agendamento' },
  { nome: 'regras-agenda' },
  { nome: 'chegada-salao' },
  { nome: 'agenda-mes' },
  { nome: 'agenda-inteligente' },
  { nome: 'agenda-politica-espera' },
  { nome: 'agenda-confiavel' },
  { nome: 'link-online' },
  { nome: 'link-pessoal', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'cliente-conta-e-reservas', env: {
    DEV_PUBLIC_SLUG: 'salao-dev',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e',
    AUTH_GOOGLE_ENABLED: 'true',
    AUTH_APPLE_ENABLED: 'true',
    AUTH_MAGIC_LINK_ENABLED: 'true',
    AUTH_OTP_ENABLED: 'true'
  } },
  { nome: 'identidade-marca', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'series' },
  { nome: 'atendimento' },
  { nome: 'planos' },
  { nome: 'assinantes' },
  { nome: 'assinatura-comanda' }, // 046: venda avulsa coberta não vincula o horário do cliente.
  { nome: 'fichas-cadastros' },
  { nome: 'checkout-onda05', env: { EQUIPE_PAGAMENTOS_LIBERADOS: 'true' } },
  { nome: 'caixa-carteira-d131' },
  { nome: 'painel-alertas-financeiros' },
  { nome: 'painel-capacidade-historica' },
  { nome: 'push-cliente', env: { DEV_PUBLIC_SLUG: 'salao-dev', VAPID_PUBLIC_KEY: 'BPUBLICAdeTESTEe2e'.padEnd(87, 'x'), VAPID_PRIVATE_KEY: 'privada-de-teste-e2e', VAPID_SUBJECT: 'mailto:e2e@example.test' } }
];
// Linha "ROTULO erros: [...]" / "ERROS: [...]" / "ERRS: [...]" / "VIOLAÇÕES CSP: [...]" com conteúdo.
const LISTA_NAO_VAZIA = /(erros|ERROS|ERRS|VIOLAÇÕES CSP):\s*\[(?!\])/;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function esperar(url, ms = 20000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    // Lê o corpo inteiro: resposta não consumida + servidor fechando a conexão derruba o
    // processo com um assert interno do undici (Node 22) quando o index.html é grande.
    try { const r = await fetch(url); await r.arrayBuffer(); if (r.ok) return; } catch { /* ainda subindo */ }
    await sleep(50);
  }
  throw new Error(`timeout esperando ${url}`);
}
function parar(filho) {
  return new Promise(resolve => {
    if (!filho || filho.exitCode !== null || filho.signalCode) return resolve();
    filho.once('exit', resolve);
    try { process.kill(filho.pid, 'SIGTERM'); } catch { resolve(); }
  });
}
function rodar(cmd, args, opts, prefixo) {
  const filho = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  filho.saida = '';
  const eco = chunk => {
    filho.saida += chunk;
    if (prefixo) process.stdout.write(String(chunk).split('\n').filter(Boolean).map(l => `${prefixo} ${l}\n`).join(''));
  };
  filho.stdout.on('data', eco); filho.stderr.on('data', eco);
  return filho;
}

async function portaLivre(porta) {
  try { const r = await fetch(`http://127.0.0.1:${porta}/`); await r.arrayBuffer(); } catch { return true; }
  return false;
}

async function main() {
  const selecao = selectCases({ cases: CASOS, args: process.argv.slice(2), env: process.env, cwd: ROOT });
  if (!selecao) {
    console.error('[e2e] opções inválidas. Use --mode=surgical|full, --base=ref e --shard=i/n. Nomes avulsos usam o modo padrão.');
    process.exitCode = 2;
    return;
  }
  const { cases: casos, shard, mode } = selecao;
  console.log(`[e2e] mode=${mode} shard=${shard?.indice ?? 1}/${shard?.total ?? 1} (${casos.length}/${CASOS.length} suites)`);
  if (!casos.length) return;
  const NODE_PATH = process.env.NODE_PATH || execSync('npm root -g').toString().trim();
  // Os E2E têm 5599/3399 fixos: com outro servidor nessas portas o resultado seria de outro processo.
  for (const porta of [5599, 3399]) if (!(await portaLivre(porta))) throw new Error(`porta ${porta} já está em uso; pare o servidor antigo antes`);
  execFileSync(process.execPath, ['scripts/build-apps.mjs', casos.some(caso => caso.nome === 'monorepo') ? 'all' : 'legacy', '--publish'], { cwd: ROOT, stdio: 'inherit' });
  const estatico = rodar('python3', ['-I', 'backend/tests/e2e/static-server.py', '--root', path.join(ROOT, 'dist/legacy'), '--render', path.join(ROOT, 'render.yaml'), '--port', '5599', '--connect-extra', 'http://127.0.0.1:3399'], {}, '[static]');
  const resultados = [];
  try {
    await esperar('http://127.0.0.1:5599/index.html');
    for (const caso of casos) {
      console.log(`\n=== ${caso.nome}.e2e.js ${caso.env ? JSON.stringify(caso.env) : ''}`);
      const api = rodar(process.execPath, [API_SCRIPT], { env: { ...process.env, ...API_ENV, ...caso.env } }, null);
      let codigo; let motivo = '';
      try {
        await esperar('http://127.0.0.1:3399/api/health');
        const e2e = rodar(process.execPath, [path.join('backend/tests/e2e', `${caso.nome}.e2e.js`)], { env: { ...process.env, ...caso.env, NODE_PATH, TZ: FUSO_DO_SALAO } }, `[${caso.nome}]`);
        codigo = await new Promise((resolve, reject) => {
          e2e.once('error', reject);
          e2e.once('close', resolve); // lê stdout/stderr até o fim antes de procurar falhas
        });
        if (codigo !== 0) motivo = `saiu com código ${codigo}`;
        const linha = e2e.saida.split('\n').find(l => LISTA_NAO_VAZIA.test(l));
        if (linha) motivo = motivo || `lista de erros não vazia: ${linha.trim().slice(0, 200)}`;
      } catch (e) { motivo = e.message; }
      await parar(api);
      if (motivo && api.saida) console.log(`[api ${caso.nome}] últimas linhas:\n${api.saida.split('\n').slice(-15).join('\n')}`);
      resultados.push({ nome: caso.nome, ok: !motivo, motivo, codigo });
    }
  } finally {
    await parar(estatico);
  }
  console.log('\n=== RESUMO E2E');
  for (const r of resultados) console.log(`${r.ok ? 'OK   ' : 'FALHA'} ${r.nome}${r.motivo ? ' — ' + r.motivo : ''}`);
  const falhas = resultados.filter(r => !r.ok).length;
  console.log(`${resultados.length - falhas}/${resultados.length} E2E verdes.`);
  const falhou = falhas > 0 || resultados.length !== casos.length;
  const codigoFilho = shard && resultados.find(r => r.codigo > 0)?.codigo;
  process.exit(codigoFilho || Number(falhou));
}

if (require.main === module) {
  main().catch(e => { console.error('run-all FALHOU', e); process.exit(1); });
}
module.exports = { CASOS };
