// E2E da troca de versão da PWA com cache HTTP quente: `Cache-Control: max-age=600` em tudo, sob /HopeOs-v1/,
// como no GitHub Pages. O cache HTTP é o do Chromium (sem interceptar pedidos nem desligar cache).
// Revisões feitas em memória a partir de dist/legacy (o runner gera antes):
//   antiga: instala como antes desta correção (sem 'reload' e sem a URL com ?v=); arquivos atuais;
//   nova:   HTML, app.js, agendaCard.js e app.css diferentes; service worker atual;
//   volta:  arquivos atuais outra vez (rollback), com outro CACHE_NAME.
// Roteiro:
//   1) aba aberta: antiga → nova → volta; 2) navegador reaberto: nova → volta; 3) perfil novo;
//   4) arquivo com erro na instalação: a versão anterior continua; corrigido, atualiza;
//   5) controles negativos: sem 'reload', sem a URL ?v= e com CACHE_NAME repetido sobra arquivo velho.
// Não cobre: CDN, Safari/iOS e a primeira carga ao reabrir, que ainda pode ser a velha.
const { chromium } = require('playwright');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const RAIZ = path.resolve(__dirname, '../../..');
const DIST = path.join(RAIZ, 'dist/legacy');
const API = 'http://127.0.0.1:3399';
const PREFIXO = '/HopeOs-v1/';
const APP = `http://127.0.0.1:5603${PREFIXO}index.html?apiBase=${API}/api`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const VIGIADOS = ['index.html', 'js/app.js', 'js/ui/agendaCard.js', 'css/app.css'];
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const espera = ms => new Promise(r => setTimeout(r, ms));
const hash = b => createHash('sha256').update(b).digest('hex');

// ---------- Revisões ----------
const SW = fs.readFileSync(path.join(DIST, 'service-worker.js'), 'utf8');
const troque = (texto, de, para) => { const novo = texto.replace(de, para); if (novo === texto) throw new Error(`revisão de teste não aplicada: ${de}`); return novo; };
const comNome = (sw, nome) => troque(sw, /(CACHE_NAME = ')[^']+/, `$1hope-os-shell-teste-${nome}`);
const semReload = sw => troque(sw, "{ cache: 'reload' }", '{}');
const semUrlVersionada = sw => troque(sw, /\n\s*'\.\/js\/app\.js\?v=[^\n]*/, '');
const REVISOES = {
  antiga: { sw: comNome(semUrlVersionada(semReload(SW)), 'antiga') },
  nova: { sw: comNome(SW, 'nova'), mudou: true },
  volta: { sw: SW }, // o service worker publicado, com o nome de cache gerado, sem retoque
  semReload: { sw: comNome(semReload(SW), 'sem-reload'), mudou: true },
  semUrl: { sw: comNome(semUrlVersionada(SW), 'sem-url'), mudou: true },
  nomeRepetido: { sw: SW, mudou: true }
};
confere('artefato publicado: nome de cache gerado pelo conteúdo', /CACHE_NAME = 'hope-os-shell-[a-f0-9]{16}'/.test(SW));
const nomeDo = rev => REVISOES[rev].sw.match(/CACHE_NAME = '([^']+)'/)[1];
const listaDo = rev => [...REVISOES[rev].sw.match(/SHELL_ASSETS = \[([\s\S]*?)\];/)[1].matchAll(/'\.\/([^']+)'/g)].map(m => m[1]);
function conteudo(rev, arquivo) {
  if (arquivo === 'service-worker.js') return Buffer.from(REVISOES[rev].sw);
  const caminho = path.resolve(DIST, arquivo);
  if (!caminho.startsWith(DIST + path.sep) || !fs.existsSync(caminho) || !fs.statSync(caminho).isFile()) return null;
  const bytes = fs.readFileSync(caminho);
  if (!REVISOES[rev].mudou || !VIGIADOS.includes(arquivo)) return bytes;
  return Buffer.concat([bytes, Buffer.from(arquivo.endsWith('.html') ? '\n<!-- revisao -->\n' : '\n/* revisao */\n')]);
}

// ---------- Servidor ----------
let publicada; let comErro = null; let pedidos = [];
const servidor = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const arquivo = url.pathname.startsWith(PREFIXO) ? url.pathname.slice(PREFIXO.length) || 'index.html' : '';
  const corpo = arquivo && conteudo(publicada, arquivo);
  const cabecalhos = { 'Cache-Control': 'max-age=600' };
  if (!corpo || arquivo === comErro) { pedidos.push({ bytes: 0, gzip: 0 }); res.writeHead(corpo ? 500 : 404, cabecalhos).end(); return; }
  const etag = `"${hash(corpo).slice(0, 20)}"`;
  Object.assign(cabecalhos, { 'Content-Type': MIME[path.extname(arquivo)] || 'application/octet-stream', ETag: etag });
  if (req.headers['if-none-match'] === etag) { pedidos.push({ bytes: 0, gzip: 0 }); res.writeHead(304, cabecalhos).end(); return; }
  pedidos.push({ bytes: corpo.length, gzip: gzipSync(corpo).length });
  res.writeHead(200, cabecalhos).end(corpo);
});

// ---------- Navegador ----------
async function abrir(perfil) {
  const ctx = await chromium.launchPersistentContext(perfil, { viewport: { width: 390, height: 844 }, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  const p = ctx.pages()[0] || await ctx.newPage();
  const cdp = await ctx.newCDPSession(p); const scripts = {};
  cdp.on('Debugger.scriptParsed', s => { const m = s.url.match(/\/(js\/app\.js|js\/ui\/agendaCard\.js)(?:\?|$)/); if (m) scripts[m[1]] = s.scriptId; });
  await cdp.send('Debugger.enable'); await cdp.send('Page.enable');
  return { ctx, p, cdp, scripts };
}
async function pronto({ p }) {
  await p.waitForSelector('#loginScreen:not(.hidden), #appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(400);
  if (await p.isVisible('#loginScreen')) { await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin'); }
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
}
// Duas cargas: instala o service worker e deixa o cache HTTP valendo. Devolve quantos pedidos a segunda fez.
async function aquecer(n) {
  await n.p.goto(APP); await pronto(n); await espera(2500);
  await n.p.evaluate(async () => { const c = await caches.open('outra-app-v1'); await c.put('./marca', new Response('intacto')); });
  pedidos = []; await n.p.goto('about:blank'); await n.p.goto(APP); await pronto(n); await espera(600);
  return pedidos.length;
}
// Arquivos vigiados que NÃO são da revisão: o que a página carregou de fato (documento, CSS e scripts compilados).
async function executadosErrados(n, rev) {
  const { frameTree } = await n.cdp.send('Page.getResourceTree'); const { frame, resources } = frameTree; const visto = {};
  for (const f of ['js/app.js', 'js/ui/agendaCard.js']) visto[f] = (await n.cdp.send('Debugger.getScriptSource', { scriptId: n.scripts[f] })).scriptSource;
  for (const [f, url] of [['index.html', frame.url], ['css/app.css', resources.find(r => r.url.endsWith('/css/app.css')).url]]) {
    const c = await n.cdp.send('Page.getResourceContent', { frameId: frame.id, url }); visto[f] = Buffer.from(c.content, c.base64Encoded ? 'base64' : 'utf8');
  }
  return VIGIADOS.filter(f => hash(visto[f]) !== hash(conteudo(rev, f)));
}
const lerCaches = n => n.p.evaluate(async prefixo => {
  const saida = {};
  for (const nome of await caches.keys()) {
    const c = await caches.open(nome); saida[nome] = {};
    for (const q of await c.keys()) {
      const d = await crypto.subtle.digest('SHA-256', await (await c.match(q)).arrayBuffer()); const u = new URL(q.url);
      saida[nome][u.pathname.replace(prefixo, '') + u.search] = [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
    }
  }
  return saida;
}, PREFIXO);
async function estadoDoCache(n, rev) {
  const todos = await lerCaches(n); const meu = todos[nomeDo(rev)] || {};
  return {
    nomes: Object.keys(todos).filter(k => k.startsWith('hope-os-shell-')),
    velhos: Object.entries(meu).filter(([f, h]) => h !== hash(conteudo(rev, f.split('?')[0]))).map(([f]) => f),
    faltam: listaDo(rev).filter(f => !(f in meu)), alheio: todos['outra-app-v1']?.marca === hash('intacto'), todos
  };
}
async function confereCache(n, rotulo, rev, { alheio = true } = {}) {
  const e = await estadoDoCache(n, rev);
  confere(`${rotulo}: só o cache novo, completo e com os arquivos da revisão`, e.nomes.join() === nomeDo(rev) && !e.velhos.length && !e.faltam.length, JSON.stringify({ nomes: e.nomes, velhos: e.velhos, faltam: e.faltam }));
  if (alheio) confere(`${rotulo}: cache de outro app preservado`, e.alheio);
}
async function confereExecucao(n, rotulo, rev) { const errados = await executadosErrados(n, rev); confere(`${rotulo}: HTML, JS e CSS em uso são os da revisão`, !errados.length, JSON.stringify(errados)); }
// Publica com a aba aberta. A PWA procura atualização ao voltar para o app (visibilitychange).
async function publicar(n, rev) {
  publicada = rev; pedidos = [];
  await n.p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const avisou = await n.p.waitForSelector('#bannerAtualizacao:not(.hidden)', { timeout: 6000 }).then(() => true, () => false);
  await espera(700); return avisou;
}
async function recarregar(n, peloAviso) { await Promise.all([n.p.waitForEvent('load'), peloAviso ? n.p.click('#btnAtualizarApp') : n.p.reload()]); await pronto(n); await espera(700); }
async function atualizar(n, rotulo, rev) {
  confere(`${rotulo}: a aba aberta avisa da versão nova`, await publicar(n, rev));
  const custo = { pedidos: pedidos.length, kB: Math.round(pedidos.reduce((s, x) => s + x.bytes, 0) / 1000), kBGzip: Math.round(pedidos.reduce((s, x) => s + x.gzip, 0) / 1000) };
  await confereCache(n, `${rotulo}, instalada`, rev);
  await recarregar(n, true);
  await confereExecucao(n, `${rotulo}, após Atualizar`, rev); await confereCache(n, `${rotulo}, após Atualizar`, rev);
  return custo;
}

(async () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'hopeos-cache-http-')); let n;
  const nova = async nome => { if (n) await n.ctx.close(); n = await abrir(path.join(pasta, nome)); return n; };
  await new Promise((ok, erro) => { servidor.once('error', erro); servidor.listen(5603, '127.0.0.1', ok); });
  try {
    // 1) Aba aberta.
    publicada = 'antiga'; await nova('aberta');
    const quente = await aquecer(n); confere('cache HTTP quente: a segunda carga não vai à rede', quente === 0, `${quente} pedidos`);
    const custo = await atualizar(n, 'antiga → nova', 'nova');
    console.log('MEDIDA da instalação (informativa, sem limite):', JSON.stringify(custo));
    await atualizar(n, 'nova → volta', 'volta');

    // 2) Navegador fechado com a nova em cache; reaberto depois do rollback. Uma leitura só, após 4 s:
    // consultar o registro em laço adia a atualização do service worker no Chromium.
    publicada = 'nova'; await nova('reaberto'); await aquecer(n); await n.ctx.close();
    publicada = 'volta'; n = await abrir(path.join(pasta, 'reaberto')); await n.p.goto(APP); await pronto(n); await espera(4000);
    await confereCache(n, 'reaberto, instalada', 'volta');
    await recarregar(n, false); await confereExecucao(n, 'reaberto, após recarregar', 'volta'); await confereCache(n, 'reaberto, após recarregar', 'volta');

    // 3) Perfil novo.
    publicada = 'volta'; await nova('novo'); await n.p.goto(APP); await pronto(n); await espera(3000);
    await confereExecucao(n, 'perfil novo', 'volta'); await confereCache(n, 'perfil novo', 'volta', { alheio: false });

    // 4) Falha na instalação.
    publicada = 'antiga'; await nova('falha'); await aquecer(n);
    comErro = 'css/ficha-conta.css'; const avisou = await publicar(n, 'nova');
    const e = await estadoDoCache(n, 'antiga');
    const ativo = await n.p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return `${r.active?.state} ${Boolean(r.waiting || r.installing)}`; });
    confere('instalação com erro: sem aviso; service worker e cache anteriores intactos', !avisou && ativo === 'activated false' && !e.velhos.length && !e.faltam.length && !Object.keys(e.todos[nomeDo('nova')] || {}).length, JSON.stringify({ avisou, ativo, velhos: e.velhos, faltam: e.faltam }));
    confere('instalação com erro: cache de outro app preservado', e.alheio);
    comErro = null; await atualizar(n, 'erro corrigido', 'nova');

    // 5) Controles negativos: a mesma troca sem cada parte da correção tem de deixar arquivo velho.
    publicada = 'antiga'; await nova('c1'); await aquecer(n); await publicar(n, 'semReload');
    const c1 = await estadoDoCache(n, 'semReload'); await recarregar(n, false); const x1 = await executadosErrados(n, 'semReload');
    confere("controle sem 'reload': o cache novo nasce velho e a página usa JS e CSS velhos", VIGIADOS.every(f => c1.velhos.includes(f)) && x1.includes('js/ui/agendaCard.js') && x1.includes('css/app.css'), JSON.stringify({ cache: c1.velhos, uso: x1 }));
    publicada = 'antiga'; await nova('c2'); await aquecer(n); await publicar(n, 'semUrl');
    const c2 = await estadoDoCache(n, 'semUrl'); await recarregar(n, false); const x2 = await executadosErrados(n, 'semUrl');
    confere('controle sem a URL ?v=: só o app.js em uso fica velho', !c2.velhos.length && x2.join() === 'js/app.js', JSON.stringify({ cache: c2.velhos, uso: x2 }));
    publicada = 'volta'; await nova('c3'); await aquecer(n); const avisouRepetido = await publicar(n, 'nomeRepetido');
    const c3 = await estadoDoCache(n, 'nomeRepetido');
    confere('controle CACHE_NAME repetido: não avisa e o cache fica velho', !avisouRepetido && VIGIADOS.every(f => c3.velhos.includes(f)), JSON.stringify({ avisou: avisouRepetido, cache: c3.velhos }));
  } finally {
    await n?.ctx.close().catch(() => {}); servidor.close(); servidor.closeAllConnections();
    fs.rmSync(pasta, { recursive: true, force: true });
  }
  if (falhas.length) { console.error('FALHAS:', falhas.join('; ')); process.exit(1); }
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
