// Service Worker Gate (auditoria da recorrência, 2026-11-16). Carrega o service-worker.js REAL num
// ambiente simulado (sem navegador) e confere a estratégia de cache:
// - HTML e módulos JS/CSS do app: rede primeiro (cópia do cache só se a rede falhar). Antes, os
//   .js eram servidos do cache primeiro: depois de um deploy, a primeira abertura do app mostrava o
//   HTML novo com o JavaScript velho (ex.: sem o "Repetir" da recorrência);
// - ícone e manifesto: cache primeiro com atualização em segundo plano;
// - API, outra origem e as páginas do cliente: o service worker nem intercepta;
// - uma versão nova apaga os caches antigos.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../../apps/business/service-worker.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(__dirname, '../../apps/business/index.html'), 'utf8');
const ESCOPO = 'https://app.test/repo/';
const noEscopo = caminho => new URL(caminho, ESCOPO).href;

function criarAmbiente({ rede, preload, relogio, source = SRC }) {
  const lojas = new Map();
  const precache = [];
  const handlers = {};
  const guardar = nome => { if (!lojas.has(nome)) lojas.set(nome, new Map()); return lojas.get(nome); };
  const caches = {
    async open(nome) {
      const l = guardar(nome);
      // Como no navegador: URL vira Request, chave é a URL absoluta, e uma resposta ruim não grava nada.
      const addAll = async itens => {
        const pedidos = itens.map(i => i instanceof Request ? i : new Request(noEscopo(i)));
        const respostas = await Promise.all(pedidos.map(p => rede(p)));
        if (respostas.some(r => !r.ok)) throw new TypeError('addAll: resposta sem sucesso');
        pedidos.forEach((p, i) => { precache.push({ url: p.url, cache: p.cache }); l.set(p.url, respostas[i]); });
      };
      return { addAll, async put(req, res) { l.set(req.url, res); }, async match(req) { return l.get(typeof req === 'string' ? req : req.url); } };
    },
    async match(req) { for (const l of lojas.values()) if (l.has(req.url)) return l.get(req.url); return undefined; },
    async keys() { return [...lojas.keys()]; },
    async delete(nome) { return lojas.delete(nome); }
  };
  const mensagens = [];
  const self = {
    addEventListener: (t, f) => { handlers[t] = f; }, location: { origin: 'https://app.test' }, skipWaiting: async () => {},
    registration: { scope: ESCOPO, ...(preload ? { navigationPreload: { enable: preload } } : {}) },
    clients: { claim: async () => {}, matchAll: async () => [{ postMessage: m => mensagens.push(m) }] }
  };
  const fetchFalso = async (req, options) => rede(req, options);
  vm.runInNewContext(source, { self, caches, fetch: fetchFalso, URL, Request, Promise, Response, console, setTimeout: relogio ? relogio.setTimeout : setTimeout, clearTimeout: relogio ? relogio.clearTimeout : clearTimeout });
  return { handlers, lojas, caches, self, mensagens, precache };
}

const resposta = corpo => ({ ok: true, corpo, clone() { return { ok: true, corpo }; } });
const req = (caminho, extra = {}) => ({ method: 'GET', url: `https://app.test/repo/${caminho}`, mode: 'cors', destination: '', ...extra });
async function pedir(amb, r) {
  let resposta_ = null; let interceptou = false;
  await amb.handlers.fetch({ request: r, respondWith: p => { interceptou = true; resposta_ = p; } });
  return { interceptou, res: interceptou ? await resposta_ : null };
}
const cacheAtual = amb => [...amb.lojas.keys()].find(k => k.startsWith('hope-os-shell-'));

const tests = [];
const test = (n, f) => tests.push({ n, f });

test('SW1 módulo JS com cópia velha no cache: com a rede no ar, entrega a versão NOVA (não a do cache)', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('js-novo') });
  const nome = 'hope-os-shell-antigo';
  (await amb.caches.open(nome));
  amb.lojas.get(nome).set('https://app.test/repo/js/ui/agenda.js', { corpo: 'js-velho' });
  const { interceptou, res } = await pedir(amb, req('js/ui/agenda.js', { destination: 'script' }));
  assert.ok(interceptou);
  assert.strictEqual(res.corpo, 'js-novo', 'o cache-first entregaria "js-velho": HTML novo com JavaScript velho');
});

test('SW2 módulo JS e CSS: a cópia nova vai para o cache e serve de reserva sem rede', async () => {
  let online = true;
  const amb = criarAmbiente({ rede: async () => { if (!online) throw new Error('offline'); return resposta('js-v2'); } });
  await pedir(amb, req('js/app.js?v=ts1', { destination: 'script' }));
  await pedir(amb, req('css/app.css', { destination: 'style' }));
  online = false;
  const off = await pedir(amb, req('js/app.js?v=ts1', { destination: 'script' }));
  assert.strictEqual(off.res && off.res.corpo, 'js-v2', 'sem rede, a última cópia boa');
});

test('SW3 página HTML: rede primeiro; sem rede, a cópia do cache', async () => {
  let online = true;
  const amb = criarAmbiente({ rede: async () => { if (!online) throw new Error('offline'); return resposta('html-novo'); } });
  assert.strictEqual((await pedir(amb, req('index.html', { mode: 'navigate' }))).res.corpo, 'html-novo');
  online = false;
  assert.strictEqual((await pedir(amb, req('index.html', { mode: 'navigate' }))).res.corpo, 'html-novo');
});

test('SW4 ícone e manifesto: cache primeiro (não escondem regra); o resto da lista não é interceptado', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('icone-novo') });
  let instalado; amb.handlers.install({ waitUntil: p => { instalado = p; } }); await instalado;
  const nome = cacheAtual(amb);
  amb.lojas.get(nome).set('https://app.test/repo/icon.svg', { corpo: 'icone-velho' });
  assert.strictEqual((await pedir(amb, req('icon.svg', { destination: 'image' }))).res.corpo, 'icone-velho');
  for (const caminho of ['api/health', 'agendar.html', 'js/agendar.js', 'meu-horario.html', 'js/meu-horario.js', 'sw-cliente.js', 'manifest-cliente.json']) {
    assert.strictEqual((await pedir(amb, req(caminho))).interceptou, false, caminho);
  }
  assert.strictEqual((await pedir(amb, { method: 'GET', url: 'https://outra.origem.test/x.js', mode: 'cors', destination: 'script' })).interceptou, false, 'outra origem');
  assert.strictEqual((await pedir(amb, { ...req('js/app.js', { destination: 'script' }), method: 'POST' })).interceptou, false, 'só GET');
});

test('SW5 versão nova: a instalação guarda o shell no cache novo e a ativação apaga os antigos', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('x') });
  await amb.caches.open('hope-os-shell-v1-0-antigo');
  await amb.handlers.install({ waitUntil: p => p });
  await amb.handlers.install({ waitUntil: async p => { await p; } });
  let fim; await amb.handlers.activate({ waitUntil: p => { fim = p; } }); await fim;
  assert.deepStrictEqual([...amb.lojas.keys()].filter(k => k.startsWith('hope-os-shell-')).length, 1, 'só o cache novo sobra');
  assert.ok(!amb.lojas.has('hope-os-shell-v1-0-antigo'));
  assert.ok(amb.lojas.get(cacheAtual(amb)).size > 10, 'shell guardado');
  assert.ok(amb.lojas.get(cacheAtual(amb)).has(noEscopo('js/ui/graficoComposicao.js')), 'composição disponível com dados já abertos e sem rede');
  assert.ok(amb.lojas.get(cacheAtual(amb)).has(noEscopo('js/ui/ocupacao.js')), 'detalhe de ocupação disponível com o shell instalado');
  assert.strictEqual(amb.mensagens.length, 1, 'atualização: as páginas abertas são avisadas');
  assert.strictEqual(amb.mensagens[0].tipo, 'nova-versao');
});

test('SW6 primeira instalação (sem cache anterior): ninguém é avisado de "nova versão"', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('x') });
  await amb.handlers.install({ waitUntil: async p => { await p; } });
  let fim; await amb.handlers.activate({ waitUntil: p => { fim = p; } }); await fim;
  assert.strictEqual(amb.mensagens.length, 0);
});

test('SW8 ativação preserva caches de outro aplicativo na mesma origem', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('x') });
  await amb.caches.open('outro-app-v1');
  let instalado; amb.handlers.install({ waitUntil: p => { instalado = p; } }); await instalado;
  let ativado; amb.handlers.activate({ waitUntil: p => { ativado = p; } }); await ativado;
  assert.ok(amb.lojas.has('outro-app-v1'));
  assert.equal(amb.mensagens.length, 0, 'cache vizinho não significa atualização do ERP');
});

test('SW9 fallback offline nunca retorna documento de cache vizinho', async () => {
  const amb = criarAmbiente({ rede: async () => { throw new Error('offline'); } });
  const r = req('index.html', { mode: 'navigate' });
  await amb.caches.open('outro-app-v1');
  amb.lojas.get('outro-app-v1').set(r.url, { corpo: 'documento-vizinho' });
  assert.equal((await pedir(amb, r)).res.type, 'error', 'sem cache próprio devolve erro de rede controlado');
});

test('SW10 callback de autenticação nunca lê nem grava o cache', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('callback') });
  assert.equal((await pedir(amb, req('index.html?code=sintetico', { mode: 'navigate' }))).res.corpo, 'callback');
  assert.equal(amb.lojas.size, 0);
});

test('SW7 a página pergunta a versão e recebe a do cache ativo', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('x') });
  const recebidas = [];
  amb.handlers.message({ data: { tipo: 'versao' }, source: { postMessage: m => recebidas.push(m) } });
  assert.strictEqual(recebidas.length, 1);
  assert.ok(/^hope-os-shell-/.test(recebidas[0].versao));
  amb.handlers.message({ data: { tipo: 'outra' }, source: { postMessage: m => recebidas.push(m) } });
  assert.strictEqual(recebidas.length, 1, 'mensagem desconhecida é ignorada');
});

// Relógio e rede controlados: nenhuma espera real de três segundos no gate.
function diferida() {
  let resolve, reject;
  const promise = new Promise((sim, nao) => { resolve = sim; reject = nao; });
  return { promise, resolve, reject };
}
const drenar = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function relogioFalso() {
  let agora = 0, proximo = 0;
  const timers = new Map();
  return {
    setTimeout(fn, ms) { const id = ++proximo; timers.set(id, { fn, em: agora + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    async avancar(ms) { agora += ms; for (const [id, t] of timers) if (t.em <= agora) { timers.delete(id); t.fn(); } await drenar(); },
    get pendentes() { return timers.size; }
  };
}
function iniciar(amb, request, preloadResponse) {
  const trabalhos = [];
  let promise;
  amb.handlers.fetch({ request, preloadResponse, respondWith: p => { promise = p; }, waitUntil: p => trabalhos.push(p) });
  return { promise, trabalhos, async terminar() { await Promise.all(trabalhos); } };
}
async function guardar(amb, request, res) {
  const versoes = [];
  amb.handlers.message({ data: { tipo: 'versao' }, source: { postMessage: m => versoes.push(m.versao) } });
  await amb.caches.open(versoes[0]);
  amb.lojas.get(versoes[0]).set(request.url || request, res);
  return versoes[0];
}

test('SW11 v140 habilita navigation preload quando suportado, tolerando indisponibilidade', async () => {
  let habilitou = 0;
  for (const preload of [async () => { habilitou++; }, async () => { throw new Error('indisponível'); }, undefined]) {
    const amb = criarAmbiente({ rede: async () => resposta('x'), preload });
    let fim; amb.handlers.activate({ waitUntil: p => { fim = p; } }); await fim;
    const versoes = []; amb.handlers.message({ data: { tipo: 'versao' }, source: { postMessage: m => versoes.push(m.versao) } });
    assert.ok(Number((versoes[0].match(/v1-(\d+)-/) || [])[1]) >= 140, versoes[0]); // v1-140 ou posterior (ex.: P1 v1-141)
  }
  assert.equal(habilitou, 1);
});

test('SW12 rede rápida vence cache, libera relógio e atualiza cache', async () => {
  const relogio = relogioFalso();
  const amb = criarAmbiente({ rede: async () => resposta('novo'), relogio });
  const r = req('index.html', { mode: 'navigate' });
  const nome = await guardar(amb, r, resposta('velho'));
  const evento = iniciar(amb, r);
  assert.equal((await evento.promise).corpo, 'novo'); await evento.terminar();
  assert.equal(relogio.pendentes, 0);
  assert.equal(amb.lojas.get(nome).get(r.url).corpo, 'novo');
});

test('SW13 navegação lenta entrega shell em 3000ms e guarda resposta tardia', async () => {
  const relogio = relogioFalso(), rede = diferida();
  const amb = criarAmbiente({ rede: () => rede.promise, relogio });
  const r = req('index.html', { mode: 'navigate' });
  const nome = await guardar(amb, 'https://app.test/repo/index.html', resposta('shell'));
  const evento = iniciar(amb, r); let terminou = false; evento.promise.then(() => { terminou = true; });
  await drenar(); await relogio.avancar(2999); assert.equal(terminou, false);
  await relogio.avancar(1); assert.equal(terminou, true, 'fallback deve resolver exatamente aos 3000ms'); assert.equal((await evento.promise).corpo, 'shell');
  rede.resolve(resposta('tardio')); await evento.terminar();
  assert.equal(amb.lojas.get(nome).get(r.url).corpo, 'tardio');
});

test('SW14 sem cache aguarda a única resposta útil além de 3000ms; offline gera erro controlado', async () => {
  const relogio = relogioFalso(), rede = diferida();
  const amb = criarAmbiente({ rede: () => rede.promise, relogio });
  const evento = iniciar(amb, req('index.html', { mode: 'navigate' }));
  let terminou = false; evento.promise.then(() => { terminou = true; });
  await drenar(); await relogio.avancar(9000); assert.equal(terminou, false); assert.equal(relogio.pendentes, 0);
  rede.resolve(resposta('tardio')); assert.equal((await evento.promise).corpo, 'tardio'); await evento.terminar();
  const offline = criarAmbiente({ rede: async () => { throw new Error('offline'); }, relogio });
  assert.equal((await pedir(offline, req('index.html', { mode: 'navigate' }))).res.type, 'error');
});

test('SW15 preload pendente não inicia fetch concorrente e sua resposta tardia atualiza cache', async () => {
  const relogio = relogioFalso(), preload = diferida(); let chamadas = 0;
  const amb = criarAmbiente({ rede: async () => { chamadas++; return resposta('duplicado'); }, relogio });
  const r = req('index.html', { mode: 'navigate' }); const nome = await guardar(amb, r, resposta('cache'));
  const evento = iniciar(amb, r, preload.promise); let terminou = false; evento.promise.then(() => { terminou = true; });
  await drenar(); await relogio.avancar(3000); assert.equal(terminou, true, 'preload lento também usa limite de 3000ms');
  assert.equal((await evento.promise).corpo, 'cache'); assert.equal(chamadas, 0);
  preload.resolve(resposta('preload')); await evento.terminar();
  assert.equal(chamadas, 0); assert.equal(amb.lojas.get(nome).get(r.url).corpo, 'preload');
});

test('SW16 preload imediato evita fetch; ausente, rejeitado ou Response.error usa uma única rede', async () => {
  for (const [valor, esperado] of [[Promise.resolve(resposta('preload')), 0], [Promise.resolve(undefined), 1], [Promise.reject(new Error('preload')), 1], [Promise.resolve(Response.error()), 1]]) {
    let chamadas = 0; const amb = criarAmbiente({ rede: async () => { chamadas++; return resposta('rede'); } });
    const evento = iniciar(amb, req('index.html', { mode: 'navigate' }), valor);
    assert.equal((await evento.promise).corpo, esperado ? 'rede' : 'preload'); await evento.terminar(); assert.equal(chamadas, esperado);
  }
});

test('SW17 resposta tardia do worker aposentado não ressuscita cache removido por v141', async () => {
  const relogio = relogioFalso(), rede = diferida(); const amb = criarAmbiente({ rede: () => rede.promise, relogio });
  const r = req('index.html', { mode: 'navigate' }); const nome = await guardar(amb, r, resposta('cache'));
  const evento = iniciar(amb, r); let terminou = false; evento.promise.then(() => { terminou = true; });
  await drenar(); await relogio.avancar(3000); assert.equal(terminou, true); await evento.promise;
  await amb.caches.delete(nome); await amb.caches.open('hope-os-shell-v1-141-futuro');
  rede.resolve(resposta('tardio')); await evento.terminar();
  assert.equal(amb.lojas.has(nome), false); assert.equal(amb.lojas.get('hope-os-shell-v1-141-futuro').size, 0);
});

test('SW18 cache de outra versão não serve offline; erro com cache atual usa cópia imediatamente', async () => {
  const amb = criarAmbiente({ rede: async () => { throw new Error('offline'); } }); const r = req('index.html', { mode: 'navigate' });
  await amb.caches.open('hope-os-shell-v1-139-antigo'); amb.lojas.get('hope-os-shell-v1-139-antigo').set(r.url, resposta('antigo'));
  assert.equal((await pedir(amb, r)).res.type, 'error'); await guardar(amb, r, resposta('atual'));
  assert.equal((await pedir(amb, r)).res.corpo, 'atual');
});

test('SW19 nunca serve shell para JS, CSS, API, cliente ou rota arbitrária', async () => {
  const relogio = relogioFalso();
  const amb = criarAmbiente({ rede: async () => { throw new Error('offline'); }, relogio });
  await guardar(amb, 'https://app.test/repo/index.html', resposta('shell'));
  for (const caminho of ['js/ausente.js', 'css/ausente.css', 'desconhecido.html']) {
    assert.equal((await pedir(amb, req(caminho))).res.type, 'error', caminho);
  }
  for (const caminho of ['api', 'api/health', 'agendar', 'meuhorario', 'meu-horario', 'agendar.html', 'js/agendar.js', 'css/agendar.css', 'meu-horario.html', 'js/meu-horario.js', 'js/calendario-cliente.js', 'js/cliente-auth.js', 'js/cliente-carteira.js', 'js/push-cliente.js', 'sw-cliente.js', 'manifest-cliente.json', 'apps/client/index.html']) {
    assert.equal((await pedir(amb, req(caminho, { mode: 'navigate' }))).interceptou, false, caminho);
  }
  const html = criarAmbiente({ rede: async () => new Response('<html>shell</html>', { headers: { 'content-type': 'text/html' } }) });
  for (const caminho of ['js/app.js', 'css/app.css']) assert.equal((await pedir(html, req(caminho))).res.type, 'error', caminho);
});

test('SW24 JS e CSS recuperam a cópia exata do cache após HTML inesperado ou erro do servidor', async () => {
  for (const caminho of ['js/app.js', 'css/app.css']) {
    for (const falha of [new Response('shell', { headers: { 'content-type': 'text/html' } }), new Response('indisponível', { status: 503 })]) {
      const amb = criarAmbiente({ rede: async () => falha });
      const r = req(caminho);
      await guardar(amb, r, resposta('cópia válida'));
      assert.equal((await pedir(amb, r)).res.corpo, 'cópia válida');
    }
  }
});

test('SW21 JS/CSS lentos continuam network-first após 3000ms e nunca recebem shell', async () => {
  for (const caminho of ['js/app.js', 'css/app.css', 'outro.html']) {
    const relogio = relogioFalso(), rede = diferida(); const amb = criarAmbiente({ rede: () => rede.promise, relogio });
    const r = req(caminho); await guardar(amb, r, resposta('velho'));
    const evento = iniciar(amb, r); let terminou = false; evento.promise.then(() => { terminou = true; });
    await drenar(); await relogio.avancar(9000); assert.equal(terminou, false); assert.equal(relogio.pendentes, 0);
    rede.resolve(resposta('novo')); assert.equal((await evento.promise).corpo, 'novo'); await evento.terminar();
  }
});

test('SW22 preload sem cache pode chegar após 3000ms sem fetch duplicado', async () => {
  const relogio = relogioFalso(), preload = diferida(); let chamadas = 0;
  const amb = criarAmbiente({ rede: async () => { chamadas++; return resposta('duplicado'); }, relogio });
  const evento = iniciar(amb, req('index.html', { mode: 'navigate' }), preload.promise);
  let terminou = false; evento.promise.then(() => { terminou = true; });
  await drenar(); await relogio.avancar(9000); assert.equal(terminou, false); assert.equal(chamadas, 0);
  preload.resolve(resposta('preload-tardio')); assert.equal((await evento.promise).corpo, 'preload-tardio'); await evento.terminar();
  assert.equal(chamadas, 0); assert.equal(relogio.pendentes, 0);
});

test('SW23 cache lento resolvido depois da rede não deixa timer órfão', async () => {
  const relogio = relogioFalso(), abertura = diferida();
  const amb = criarAmbiente({ rede: async () => resposta('rápido'), relogio });
  const r = req('index.html', { mode: 'navigate' });
  amb.caches.open = () => abertura.promise;
  const evento = iniciar(amb, r);
  assert.equal((await evento.promise).corpo, 'rápido');
  abertura.resolve({ match: async () => resposta('cache'), put: async () => {} });
  await evento.terminar(); await drenar(); assert.equal(relogio.pendentes, 0);
});

test('SW20 callbacks OAuth preservam no-store sem tocar cache nem preload', async () => {
  const opcoes = []; const amb = criarAmbiente({ rede: async (_, opts) => { opcoes.push(opts); return resposta('auth'); } });
  for (const key of ['auth_callback', 'auth_tx', 'code', 'token_hash', 'error', 'error_code', 'apiToken', 'access_token', 'refresh_token']) {
    const evento = iniciar(amb, req(`index.html?${key}=ficticio`, { mode: 'navigate' }), Promise.resolve(resposta('preload')));
    assert.equal((await evento.promise).corpo, 'auth');
  }
  assert.equal(amb.lojas.size, 0); assert.equal(opcoes.length, 9); assert.ok(opcoes.every(opts => opts.cache === 'no-store'));
});

const listaDoShell = src => vm.runInNewContext(src.match(/SHELL_ASSETS = (\[[\s\S]*?\]);/)[1]);
const versionadas = urls => urls.filter(u => u.includes('?')).map(noEscopo).sort();
const doIndex = html => [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(u => !/^https?:/.test(u));

test('SW25 instalação baixa todo o shell da rede, sem aproveitar o cache HTTP do navegador', async () => {
  const amb = criarAmbiente({ rede: async () => resposta('x') });
  let instalado; amb.handlers.install({ waitUntil: p => { instalado = p; } }); await instalado;
  assert.deepStrictEqual(amb.precache.map(p => p.url), Array.from(listaDoShell(SRC), noEscopo));
  assert.deepStrictEqual(amb.precache.filter(p => p.cache !== 'reload'), []);
});

test('SW26 URL com versão (?v=) é a mesma no index.html e na lista do shell', async () => {
  const indice = versionadas(doIndex(INDEX));
  assert.ok(indice.length > 0, 'o index.html tem ao menos uma URL com versão');
  assert.deepStrictEqual(versionadas(Array.from(listaDoShell(SRC))), indice);
  const mudou = INDEX.replace(/(js\/app\.js\?v=)[^"]+/, '$1outra');
  assert.notStrictEqual(mudou, INDEX);
  assert.notDeepStrictEqual(versionadas(Array.from(listaDoShell(SRC))), versionadas(doIndex(mudou)), 'mudar só o index.html reprova');
});

test('SW27 arquivo com erro na instalação: rejeita, não grava nada e mantém o cache anterior', async () => {
  const amb = criarAmbiente({ rede: async r => r.url.endsWith('/css/app.css') ? { ok: false } : resposta('x') });
  await amb.caches.open('hope-os-shell-v1-0-antigo');
  let instalado; amb.handlers.install({ waitUntil: p => { instalado = p; } });
  await assert.rejects(instalado, /addAll/);
  assert.ok(amb.lojas.has('hope-os-shell-v1-0-antigo'));
  assert.equal(amb.precache.length, 0);
});

test('SW28 fonte local InterVariable.woff2: pré-cacheada no shell, cache-first offline e nunca recebe HTML do shell', async () => {
  assert.ok(listaDoShell(SRC).includes('./fonts/InterVariable.woff2'), 'SHELL_ASSETS precisa pré-cachear ./fonts/InterVariable.woff2');
  const nome = SRC.match(/CACHE_NAME\s*=\s*'([^']+)'/)[1];
  const comTipo = (corpo, tipo) => ({ ...resposta(corpo), headers: { get: k => (k.toLowerCase() === 'content-type' ? tipo : null) } });
  const amb = criarAmbiente({ rede: async () => { throw new Error('offline'); } });
  const r = req('fonts/InterVariable.woff2', { destination: 'font' });
  const loja = await amb.caches.open(nome);
  await loja.put(r, comTipo('wOF2-cache', 'font/woff2'));
  const evento = iniciar(amb, r);
  assert.equal((await evento.promise).corpo, 'wOF2-cache', 'offline com cache devolve a fonte local');
  await evento.terminar();

  // Controle negativo: sem cache e com servidor retornando HTML indevido, nunca devolve index.html.
  const ambSemFonte = criarAmbiente({ rede: async () => comTipo('<html>shell</html>', 'text/html') });
  const lojaSemFonte = await ambSemFonte.caches.open(nome);
  await lojaSemFonte.put(req('index.html'), comTipo('<html>index</html>', 'text/html'));
  const eventoHtml = iniciar(ambSemFonte, r);
  const resHtml = await eventoHtml.promise;
  assert.equal(resHtml.type, 'error', 'fonte não pode aceitar resposta text/html nem cair para shell');
  await eventoHtml.terminar();
});

test('SW29 alias Business estático (raiz / ou query) serve shell atual validado com 0 rede e sem gravar preload velho; sem shell cai para a rede', async () => {
  for (const caminho of ['', 'index.html?entrada=1']) {
    const chamadas = [];
    const amb = criarAmbiente({
      rede: async (r, opts) => { chamadas.push({ url: r.url, cache: opts?.cache || null }); return resposta('html-rede'); }
    });
    const r = req(caminho, { mode: 'navigate' });
    const nome = await guardar(amb, 'https://app.test/repo/index.html', resposta('shell-atual'));

    // 1) Com shell atual pré-cacheado e válido: entrega shell da versão ativa com 0 fetch e não grava preload velho no cache.
    const ev1 = iniciar(amb, r, Promise.resolve(resposta('preload-velho')));
    assert.equal((await ev1.promise).corpo, 'shell-atual', caminho || '/');
    await ev1.terminar();
    assert.equal(chamadas.length, 0, 'alias com shell atual não pode fazer fetch extra');
    assert.equal(amb.lojas.get(nome).has(r.url), false, 'preload velho não pode ser gravado no cache atual');

    // 2) Offline com shell atual pré-cacheado entrega o shell sem erro.
    const ambOff = criarAmbiente({ rede: async () => { throw new Error('offline'); } });
    await guardar(ambOff, 'https://app.test/repo/index.html', resposta('shell-offline'));
    assert.equal((await pedir(ambOff, r)).res.corpo, 'shell-offline', `offline ${caminho || '/'}`);

    // 3) Sem shell válido no cache atual (ausente, !ok ou redirected): cai para a rede e preserva fallback offline controlado (sem cache vizinho).
    for (const shellInvalido of [null, { ok: false, corpo: 'erro' }, { ok: true, redirected: true, corpo: 'redir' }]) {
      let redeCalls = 0;
      const ambSem = criarAmbiente({ rede: async () => { redeCalls++; return resposta('html-fallback'); } });
      await ambSem.caches.open('outro-app-v1');
      ambSem.lojas.get('outro-app-v1').set('https://app.test/repo/index.html', resposta('vizinho'));
      if (shellInvalido) await guardar(ambSem, 'https://app.test/repo/index.html', shellInvalido);
      const evFallback = iniciar(ambSem, r);
      assert.equal((await evFallback.promise).corpo, 'html-fallback', `fallback rede ${caminho || '/'}`);
      await evFallback.terminar();
      assert.equal(redeCalls, 1);
    }

    const ambSemOff = criarAmbiente({ rede: async () => { throw new Error('offline'); } });
    await ambSemOff.caches.open('outro-app-v1');
    ambSemOff.lojas.get('outro-app-v1').set('https://app.test/repo/index.html', resposta('vizinho'));
    assert.equal((await pedir(ambSemOff, r)).res.type, 'error', `sem shell offline nunca usa vizinho (${caminho || '/'})`);
  }
});

(async () => {
  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; process.stdout.write(`✓ ${n}\n`); } catch (err) { process.stdout.write(`✗ ${n}\n   ${err.message}\n`); }
  }
  console.log(`\nService Worker Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
