// Medição local do boot da PWA Business (linha de base): API em memória (dados de semente padrão, sem volume),
// servidor estático sobre dist/legacy com os cabeçalhos/CSP do render.yaml e o Chromium do Playwright (390x844).
// Cenário `frio`: contexto novo a cada rodada, service worker bloqueado, sessão já autenticada (login feito uma
// vez e reaproveitado por storageState), então mede a abertura autenticada e não a digitação do login.
// Perfis: `rapido` (sem limitação) e `4g` (CDP: latência 150 ms, 1,6 Mbps ≈ 200000 B/s, CPU 4x mais lenta).
// Por rodada: ms até #appRoot visível com #loadingScreen oculto, FCP, requisições à API por método+caminho (sem
// query), total de GET e de OPTIONS, bytes estáticos transferidos (encodedDataLength via CDP, não-API), long tasks
// (soma e máxima em ms) e contagem de GET /api/empresa e GET /api/agenda. Depois do appRoot espera a API ficar
// 1000 ms sem requisição em voo (teto de 20 s) para contar as buscas tardias.
// Contagem na API: um proxy HTTP local na porta 3399 registra método+caminho e repassa à API real na 3398; assim
// os preflights CORS (OPTIONS), que o Playwright não mostra, entram na conta. Limitação do proxy: um salto local extra.
// NÃO é produção: banco em memória, rede local, sem Postgres. Serve para comparar antes e depois.
//
// Compressão (APROXIMAÇÃO da produção, NÃO é produção): o servidor estático local (static-server.py) NÃO comprime,
// então `bytesEstaticos` (encodedDataLength) é o tamanho bruto. Para estimar o efeito de um CDN que comprime, cada
// perfil também informa, sobre os recursos estáticos (não-API) da rodada mediana e a partir dos arquivos de dist/legacy
// casados pelo caminho da URL: `bytesEstaticosGzip` (gzip nível 6), `bytesEstaticosBrotli` (brotli qualidade 5, típico de
// compressão on-the-fly) e `topEstaticos` (10 maiores, com bytes raw/gzip/br). Só texto/binário em disco; não mede
// cabeçalhos nem o que o CDN real decide comprimir (ex.: imagens já comprimidas podem não ser recompressas).
// Modo opt-in `MEDIR_COMPRESSAO=gzip`: o contexto intercepta só a origem estática (http://127.0.0.1:5599/**) via
// context.route e busca o original com route.fetch(); a API (3399) não é tocada. Limite do Chromium: ele NÃO decodifica um
// corpo gzip entregue por route.fulfill (a página renderizaria bytes crus), então o navegador recebe o corpo original (cabeçalhos
// e CSP intactos) e a compressão é SIMULADA: `bytesEstaticos` passa a somar os tamanhos gzip(6) das respostas e, no perfil
// 4g, cada resposta é atrasada por um enlace FIFO de 200000 B/s sobre o tamanho gzip mais 150 ms (o throttling do CDP não
// vale para respostas interceptadas). Assim bootMs reflete transferência comprimida. É uma APROXIMAÇÃO DA PRODUÇÃO, NÃO É
// PRODUÇÃO: ignora custo de descompressão, HTTP/2, prioridades e o que o CDN real comprime. Padrão (sem a variável) inalterado.
//
// Uso (na raiz do repo, com dist/legacy gerado por `node scripts/build-apps.mjs legacy`, portas 5599/3399/3398 livres):
//   flock /tmp/hopeos-e2e.lock env NODE_PATH=$(npm root -g) node backend/scripts/medir-boot.js [rodadas=5] [aquecimentos=1]
// Saída: uma linha JSON por perfil (mediana, p25 e p75 de cada métrica e as rotas da rodada mediana).
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..', '..');
const RODADAS = Number(process.argv[2] || 5);
const AQUECIMENTOS = Number(process.argv[3] ?? 1);
const BASE = 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API_PROXY = 3399; const API_REAL = 3398;
const FUSO = 'America/Sao_Paulo';
const API_ENV = {
  NODE_ENV: 'test', PORT: String(API_REAL), APP_TIMEZONE: FUSO, DEFAULT_EMPRESA_ID: '00000000-0000-0000-0000-000000000001',
  APP_PUBLIC_URL: BASE, API_ACCESS_TOKEN: 'dev', LEGACY_TOKEN_AUTH_ENABLED: 'true', SUPABASE_URL: 'http://127.0.0.1:' + API_PROXY,
  SUPABASE_SECRET_KEY: 'dev-memory', SUPABASE_PUBLISHABLE_KEY: '', SUPABASE_ANON_KEY: '', AUTH_LINK_IDENTITY_ENABLED: 'false'
};
const ORIGEM_ESTATICA = 'http://127.0.0.1:5599/';
const COMPRESSAO = process.env.MEDIR_COMPRESSAO === 'gzip';
const DIST = path.join(ROOT, 'dist/legacy');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function esperar(url, ms = 20000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    try { const r = await fetch(url); await r.arrayBuffer(); if (r.ok) return; } catch { /* subindo */ }
    await sleep(200);
  }
  throw new Error('timeout ' + url);
}
const rodar = (cmd, args, env) => spawn(cmd, args, { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ...env } });
const parar = f => new Promise(res => { if (!f || f.exitCode !== null) return res(); f.once('exit', res); try { process.kill(f.pid, 'SIGTERM'); } catch { res(); } });
const mediana = v => { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quartil = (v, q) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]; };
const arred = n => Math.round(n * 10) / 10;

// Proxy de contagem: registra método + caminho sem query de tudo que chega à API (inclui OPTIONS).
let registro = [];
function criarProxy() {
  const srv = http.createServer((req, res) => {
    registro.push(req.method + ' ' + req.url.split('?')[0]);
    const up = http.request({ host: '127.0.0.1', port: API_REAL, method: req.method, path: req.url, headers: req.headers }, r => {
      res.writeHead(r.statusCode, r.headers); r.pipe(res);
    });
    up.on('error', () => { res.statusCode = 502; res.end(); });
    req.pipe(up);
  });
  return new Promise(ok => srv.listen(API_PROXY, '127.0.0.1', () => ok(srv)));
}

// Tamanhos raw/gzip(6)/brotli(q5) de um recurso estático, pelo arquivo de dist/legacy casado com o caminho da URL
// (caminho inexistente cai em index.html, como o rewrite do Render). Cache por arquivo.
const cacheTam = new Map();
function tamanhos(url) {
  let rel = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, '');
  let arq = path.resolve(DIST, rel || 'index.html');
  if (!arq.startsWith(DIST + path.sep) || !fs.existsSync(arq) || fs.statSync(arq).isDirectory()) arq = path.join(DIST, 'index.html');
  if (!cacheTam.has(arq)) {
    const b = fs.readFileSync(arq);
    cacheTam.set(arq, {
      raw: b.length, gzip: zlib.gzipSync(b, { level: 6 }).length,
      br: zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } }).length
    });
  }
  return cacheTam.get(arq);
}
function resumoCompressao(urls) {
  const itens = [...new Set(urls)].map(u => ({ url: new URL(u).pathname, ...tamanhos(u) }));
  const soma = k => itens.reduce((a, i) => a + i[k], 0);
  return {
    bytesEstaticosGzip: soma('gzip'), bytesEstaticosBrotli: soma('br'), bytesEstaticosRaw: soma('raw'),
    topEstaticos: itens.sort((a, b) => b.raw - a.raw).slice(0, 10)
  };
}

const PERFIS = {
  rapido: async () => {},
  '4g': async cdp => {
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 200000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
};

const INIT = () => {
  window.__lt = { total: 0, max: 0 };
  try {
    new PerformanceObserver(l => { for (const e of l.getEntries()) { window.__lt.total += e.duration; window.__lt.max = Math.max(window.__lt.max, e.duration); } })
      .observe({ type: 'longtask', buffered: true });
  } catch { /* sem suporte */ }
};

async function rodada(browser, estado, perfil) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'block', storageState: estado });
  await ctx.addInitScript(INIT);
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Network.enable');
  await PERFIS[perfil](cdp);
  let emVoo = 0; let ultimo = Date.now(); let estaticos = 0; let bytesRota = 0;
  const ehApi = new Map(); const urlsEstaticas = new Map(); const urlPorId = new Map();
  cdp.on('Network.requestWillBeSent', e => { urlPorId.set(e.requestId, e.request.url); });
  cdp.on('Network.requestWillBeSent', e => { if (e.request.url.startsWith('http://127.0.0.1:' + API_PROXY)) { ehApi.set(e.requestId, true); emVoo++; } });
  const fimApi = e => { if (ehApi.get(e.requestId)) { ehApi.set(e.requestId, false); emVoo--; ultimo = Date.now(); } };
  cdp.on('Network.loadingFailed', fimApi);
  cdp.on('Network.loadingFinished', e => { if (ehApi.get(e.requestId) === undefined) { const u = urlPorId.get(e.requestId); const local = u && u.startsWith(ORIGEM_ESTATICA); if (!(COMPRESSAO && local)) estaticos += e.encodedDataLength; if (local) urlsEstaticas.set(e.requestId, u); } fimApi(e); });
  if (COMPRESSAO) {
    // Só a origem estática; a API (3399) fica fora do route. Original via route.fetch(); o gzip é calculado para contar os bytes
    // e o tempo de transferência. O Chromium NÃO decodifica corpo gzip entregue por route.fulfill (renderiza lixo), então o
    // navegador recebe o corpo original e a limitação 4G do CDP, que não se aplica a respostas interceptadas, é refeita aqui
    // sobre o tamanho gzip (o documento entregue por fulfill perde o espaço de endereços local e o Chromium bloquearia a API em loopback, então neste modo o launch desliga LocalNetworkAccessChecks): um enlace compartilhado (fila FIFO) de 200000 B/s mais 150 ms de latência por resposta.
    const lat4g = perfil === '4g'; let enlaceLivre = Date.now();
    await ctx.route(ORIGEM_ESTATICA + '**', async route => {
      const resp = await route.fetch(); const corpo = await resp.body();
      const gz = zlib.gzipSync(corpo, { level: 6 }).length; bytesRota += gz;
      if (lat4g) {
        enlaceLivre = Math.max(Date.now(), enlaceLivre) + gz / 200000 * 1000;
        await sleep(Math.max(0, enlaceLivre + 150 - Date.now()));
      }
      await route.fulfill({ response: resp, body: corpo });
    });
  }
  registro = [];
  await p.goto(BASE, { waitUntil: 'commit' });
  await p.waitForFunction(() => {
    const vis = n => n && !n.classList.contains('hidden') && getComputedStyle(n).display !== 'none' && getComputedStyle(n).visibility !== 'hidden';
    return vis(document.getElementById('appRoot')) && !vis(document.getElementById('loadingScreen'));
  }, null, { timeout: 60000, polling: 'raf' });
  const bootMs = await p.evaluate(() => performance.now());
  const teto = Date.now() + 20000; ultimo = Date.now();
  while (Date.now() < teto && (emVoo > 0 || Date.now() - ultimo < 1000)) await sleep(50);
  const m = await p.evaluate(() => ({
    fcp: (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime ?? null, lt: window.__lt
  }));
  const rotas = {};
  for (const r of registro) rotas[r] = (rotas[r] || 0) + 1;
  const conta = pre => registro.filter(r => r.startsWith(pre)).length;
  estaticos += bytesRota; // modo gzip: bytes comprimidos das respostas interceptadas (o CDP vê o corpo original)
  const saida = {
    bootMs, fcpMs: m.fcp, reqApi: registro.length, apiGet: conta('GET '), apiOptions: conta('OPTIONS '),
    bytesEstaticos: estaticos, longTaskTotalMs: m.lt.total, longTaskMaxMs: m.lt.max,
    getEmpresa: rotas['GET /api/empresa'] || 0, getAgenda: rotas['GET /api/agenda'] || 0, rotas,
    compressao: resumoCompressao([...urlsEstaticas.values()])
  };
  await ctx.close();
  return saida;
}

const METRICAS = ['bootMs', 'fcpMs', 'reqApi', 'apiGet', 'apiOptions', 'bytesEstaticos', 'longTaskTotalMs', 'longTaskMaxMs', 'getEmpresa', 'getAgenda'];

(async () => {
  const { chromium } = require('playwright');
  const estatico = rodar('python3', ['-I', 'backend/tests/e2e/static-server.py', '--root', path.join(ROOT, 'dist/legacy'), '--render', path.join(ROOT, 'render.yaml'), '--port', '5599', '--connect-extra', 'http://127.0.0.1:' + API_PROXY], {});
  const api = rodar(process.execPath, [path.join(ROOT, 'backend/scripts/dev-memory-api.js')], API_ENV);
  let proxy;
  try {
    proxy = await criarProxy();
    await esperar('http://127.0.0.1:5599/index.html'); await esperar('http://127.0.0.1:' + API_PROXY + '/api/health');
    const browser = await chromium.launch(COMPRESSAO ? { args: ['--disable-features=LocalNetworkAccessChecks'] } : {});
    try {
      const c0 = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      const p0 = await c0.newPage();
      await p0.goto(BASE); await p0.waitForSelector('#loginScreen:not(.hidden)');
      await p0.fill('#loginEmail', 'admin@dev.local'); await p0.fill('#loginSenha', 'dev12345'); await p0.click('#btnLogin');
      await p0.waitForSelector('#appRoot:not(.hidden)', { timeout: 20000 });
      await p0.waitForLoadState('networkidle');
      const estado = await c0.storageState(); await c0.close();
      for (const perfil of Object.keys(PERFIS)) {
        const amostras = [];
        for (let i = 0; i < AQUECIMENTOS + RODADAS; i++) {
          const r = await rodada(browser, estado, perfil);
          if (i >= AQUECIMENTOS) amostras.push(r);
        }
        const saida = { perfil, cenario: 'frio', rodadas: RODADAS, aquecimentos: AQUECIMENTOS };
        for (const k of METRICAS) {
          const v = amostras.map(a => a[k]).filter(x => x !== null);
          saida[k] = v.length ? { mediana: arred(mediana(v)), p25: arred(quartil(v, 0.25)), p75: arred(quartil(v, 0.75)) } : null;
        }
        const medio = [...amostras].sort((a, b) => a.bootMs - b.bootMs)[amostras.length >> 1];
        Object.assign(saida, { modoCompressao: COMPRESSAO ? 'gzip' : 'nenhum' }, {
          bytesEstaticosGzip: medio.compressao.bytesEstaticosGzip, bytesEstaticosBrotli: medio.compressao.bytesEstaticosBrotli,
          topEstaticos: medio.compressao.topEstaticos
        });
        saida.rotasRodadaMediana = Object.fromEntries(Object.entries(medio.rotas).sort());
        console.log(JSON.stringify(saida));
      }
    } finally { await browser.close(); }
  } finally { if (proxy) proxy.close(); await parar(api); await parar(estatico); }
})().catch(e => { console.error(e); process.exit(1); });
