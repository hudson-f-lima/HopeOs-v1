// Roda todos os E2E da PWA como o CI: servidor estático com os headers do
// render.yaml (CSP incluída) + uma dev-memory-api NOVA por script (cada E2E
// assume o seed recém-criado). Reprova se o script sair ≠ 0 ou se imprimir uma
// lista de erros/violações não vazia (ex.: `ERROS: ["..."]`).
//
// Uso (na raiz do repo): node backend/tests/e2e/run-all.js [--shard=i/n] [nome ...]
//   Playwright vem de NODE_PATH (CI: diretório temporário; local: `npm root -g`).
//   E2E_API_SCRIPT troca o script da API (ex.: wrapper de medição).
// Servidores são parados pelo PID do processo filho (nada de pkill -f).
const { spawn, execSync, execFileSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..', '..');
const API_SCRIPT = process.env.E2E_API_SCRIPT || path.join(ROOT, 'backend/scripts/dev-memory-api.js');
const NODE_PATH = process.env.NODE_PATH || execSync('npm root -g').toString().trim();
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
  { nome: 'onda-b' },
  { nome: 'slots', env: { E2E_DATE: amanha } },
  { nome: 'lembretes' },
  { nome: 'presenca' },
  { nome: 'caixa' },
  { nome: 'agendar', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'agendar-oferta', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'agendar-multiservico', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'grade-link', env: { DEV_PUBLIC_SLUG: 'salao-dev' } },
  { nome: 'estorno' },
  { nome: 'ganhos' },
  { nome: 'finops' },
  { nome: 'metas' },
  { nome: 'comanda' },
  { nome: 'comandas-navegacao' },
  { nome: 'comandas-periodo' },
  { nome: 'estorno-periodo' },
  { nome: 'caixa-periodo' },
  { nome: 'caixa-cego' },
  { nome: 'periodo-escala' },
  { nome: 'periodo-mes' },
  { nome: 'gestao-navegacao' },
  { nome: 'gestao-aparencia' },
  { nome: 'checkout-retomada' },
  { nome: 'agora' },
  { nome: 'dashboard' },
  { nome: 'cockpit' },
  { nome: 'painel-bento' },
  { nome: 'painel-composicao' },
  { nome: 'painel-dinheiro' },
  { nome: 'painel-saude' },
  { nome: 'painel-preferencias' },
  { nome: 'painel-precisa' },
  { nome: 'painel-ritmo' },
  { nome: 'painel-periodo' },
  { nome: 'painel-sob-demanda' },
  { nome: 'painel-resumo' },
  { nome: 'desempenho-salao' },
  { nome: 'ocupacao-realizada' },
  { nome: 'split' },
  { nome: 'permissoes' },
  { nome: 'escalas' },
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
  { nome: 'assinatura-comanda' },
  { nome: 'fichas-cadastros' },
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
    await sleep(200);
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

function selecionarCasos(args, shardEnv) {
  const opcoes = args.filter(arg => arg === '--shard' || arg.startsWith('--shard='));
  const filtro = args.filter(arg => !opcoes.includes(arg));
  let shard;
  if (opcoes.length || shardEnv !== undefined) {
    const entrada = opcoes.length ? opcoes[0].slice('--shard='.length) : shardEnv;
    const formato = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(entrada);
    if (opcoes.length > 1 || !formato) return null;
    const [indice, total] = formato.slice(1).map(Number);
    if (!Number.isSafeInteger(indice) || !Number.isSafeInteger(total) || indice > total) return null;
    shard = { indice, total };
  }
  const desconhecidos = filtro.filter(nome => !CASOS.some(caso => caso.nome === nome));
  if (desconhecidos.length) throw new Error(`E2E desconhecidos: ${desconhecidos.join(', ')}`);
  if (!shard) return { casos: filtro.length ? CASOS.filter(c => filtro.includes(c.nome)) : CASOS };

  const { indice, total } = shard;
  const ordenados = [...CASOS].sort((a, b) => (a.nome > b.nome) - (a.nome < b.nome));
  const casos = ordenados.filter((caso, index) =>
    index % total === indice - 1 && (!filtro.length || filtro.includes(caso.nome)));
  console.log(`[e2e] shard ${indice}/${total} (${casos.length}/${CASOS.length} suites)`);
  return { casos, shard };
}

(async () => {
  const selecao = selecionarCasos(process.argv.slice(2), process.env.E2E_SHARD);
  if (!selecao) {
    console.error('[e2e] shard inválido. Use --shard=i/n ou E2E_SHARD=i/n, com 1 <= i <= n.');
    process.exitCode = 2;
    return;
  }
  const { casos, shard } = selecao;
  if (!casos.length) return;
  // Os E2E têm 5599/3399 fixos: com outro servidor nessas portas o resultado seria de outro processo.
  for (const porta of [5599, 3399]) if (!(await portaLivre(porta))) throw new Error(`porta ${porta} já está em uso; pare o servidor antigo antes`);
  execFileSync(process.execPath, ['scripts/build-apps.mjs', casos.some(caso => caso.nome === 'monorepo') ? 'all' : 'legacy'], { cwd: ROOT, stdio: 'inherit' });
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
})().catch(e => { console.error('run-all FALHOU', e); process.exit(1); });
