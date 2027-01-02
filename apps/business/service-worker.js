// HOPE OS PWA — cache do app shell só. Nunca cacheia /api/* (dados sempre do backend real).
const CACHE_NAME = 'hope-os-shell-v1-177-caixa-por-periodo';
const SHELL_ASSETS = [
  './index.html',
  './manifest.json',
  './icon.svg',
  './fonts/InterVariable.woff2',
  './css/app.css',
  './css/saas-conta.css',
  './css/escalas-intencoes.css',
  './css/date-calendar.css',
  './css/hope-switch.css',
  './css/checkout-onda05.css',
  './css/gaveta.css',
  './css/novo-agendamento.css',
  './css/ficha-conta.css',
  './css/painel-composicao.css',
  './css/painel-precisa.css',
  './css/painel-ritmo.css',
  './css/painel-lentes.css',
  './css/s02-polimento.css',
  './css/metas-ganhos.css',
  './css/pagar-equipe.css',
  './css/theme-switch.css',
  './css/painel-periodo.css',
  './css/decisao-rendimento.css',
  './js/app.js',
  './js/app.js?v=ts1783742622', // a URL exata que o index.html pede; os dois mudam juntos
  './js/api.js',
  './js/api-base.js',
  './js/runtime-config.js',
  './js/brand-theme.js',
  './js/calendar-grid.js',
  './js/public-links.js',
  './js/client-links.js',
  './js/client-config.js',
  './js/auth-storage.js',
  './js/auth-sdk.js',
  './js/context-storage.js',
  './js/checkout-pending.js',
  './js/checkout-rascunho.js',
  './js/state.js',
  './js/utils.js',
  './js/components/fuzzy-field.js',
  './js/components/number-mask.js',
  './js/ui/toast.js',
  './js/ui/saasConta.js',
  './js/ui/contasOnda05.js',
  './js/ui/agenda.js',
  './js/ui/agendaBloqueio.js',
  './js/ui/agendaCard.js',
  './js/ui/regrasAgenda.js',
  './js/ui/agendaMes.js',
  './js/ui/agendaNovo.js',
  './js/ui/components/dateCalendar.js',
  './js/ui/checkout.js',
  './js/ui/comandaTela.js',
  './js/ui/comandas.js',
  './js/ui/dashboard.js',
  './js/ui/cockpit.js',
  './js/ui/painelBento.js',
  './js/ui/painelComposicao.js',
  './js/ui/painelDinheiro.js',
  './js/ui/painelSaude.js',
  './js/ui/painelCapacidadeHistoricaModel.js',
  './js/ui/painelCapacidadeHistorica.js',
  './js/ui/painelPreferencias.js',
  './js/ui/painelPrecisa.js',
  './js/ui/painelRitmo.js',
  './js/ui/painelPeriodo.js',
  './js/ui/painelSobDemanda.js',
  './js/ui/painelResumo.js',
  './js/ui/ocupacao.js',
  './js/ui/cadastros.js',
  './js/ui/fichas.js',
  './js/ui/equipe.js',
  './js/ui/onboarding.js',
  './js/ui/comissoes.js',
  './js/ui/lembretes.js',
  './js/ui/caixa.js',
  './js/ui/gaveta.js',
  './js/ui/estorno.js',
  './js/ui/ganhos.js',
  './js/ui/ganhosLinhas.js',
  './js/ui/pagarEquipe.js',
  './js/ui/retornoCliente.js',
  './js/ui/metas.js',
  './js/ui/desempenho.js',
  './js/ui/decisaoRendimento.js',
  './js/ui/desempenhoSalao.js',
  './js/ui/graficoComposicao.js',
  './js/ui/metasEquipe.js',
  './js/ui/tema.js',
  './js/ui/permissoes.js',
  './js/ui/clienteRapido.js',
  './js/ui/consultasBrasil.js',
  './js/ui/escalas.js',
  './js/ui/escalasDia.js',
  './js/ui/agendamentoOnline.js',
  './js/ui/identidadeMarca.js',
  './js/ui/planos.js',
  './js/ui/assinantes.js',
  './js/ui/onlineNovos.js',
  './js/ui/series.js',
  './js/ui/atendimento.js',
  './js/tema-inicial.js',
  './js/ui/agora.js'
];

// A página pergunta qual versão do app está ativa (mostrada na tela, para suporte).
self.addEventListener('message', (event) => {
  if (event.data && event.data.tipo === 'versao' && event.source) event.source.postMessage({ tipo: 'versao', versao: CACHE_NAME });
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // 'reload': o cache HTTP do navegador (max-age da hospedagem) não pode encher a versão nova com arquivo velho.
      .then((cache) => cache.addAll(SHELL_ASSETS.map((url) => new Request(new URL(url, self.registration.scope), { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.resolve().then(() => {
      const preload = self.registration && self.registration.navigationPreload;
      return preload ? preload.enable().catch(() => {}) : undefined;
    }).then(() => caches.keys()).then((keys) => {
      // Havia um cache de outra versão: é uma atualização (e não a primeira instalação).
      const antigos = keys.filter((k) => k.startsWith('hope-os-shell-') && k !== CACHE_NAME);
      const eraAtualizacao = antigos.length > 0;
      return Promise.all(antigos.map((k) => caches.delete(k)))
        .then(() => self.clients.claim())
        // Avisa as páginas já abertas: elas seguem com o código antigo na memória até recarregar.
        .then(() => (eraAtualizacao ? self.clients.matchAll({ type: 'window' }) : []))
        .then((paginas) => paginas.forEach((p) => p.postMessage({ tipo: 'nova-versao', versao: CACHE_NAME })));
    })
  );
});

// Mantém uma referência ao cache aberto ANTES da rede: uma resposta tardia de um
// worker aposentado não pode recriar o cache que a próxima versão já apagou.
function abrirCache() {
  return caches.open(CACHE_NAME).catch(() => null);
}
function respostaValida(res, documento) {
  return res && (documento || !res.headers || !/text\/html/i.test(res.headers.get('content-type') || ''));
}
function respostaOffline() {
  return Response.error();
}
function guardarResposta(cachePromise, req, res, documento) {
  if (!res || !res.ok || !respostaValida(res, documento)) return Promise.resolve();
  const clone = res.clone();
  return cachePromise.then(cache => cache && cache.put(req, clone)).catch(() => {});
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/\/api(?:\/|$)/.test(url.pathname) || /\/apps\/client(?:\/|$)/.test(url.pathname)) return;
  if (['auth_callback', 'auth_tx', 'code', 'token_hash', 'error', 'error_code', 'apiToken', 'access_token', 'refresh_token']
    .some(key => url.searchParams.has(key))) {
    event.respondWith(fetch(req, { cache: 'no-store' }));
    return;
  }
  if (/\/(agendar(?:\.html)?|meu-?horario(?:\.html)?)(?:\/|$)/.test(url.pathname) ||
    /\/(?:js\/(?:agendar|meu-horario|calendario-cliente|cliente-auth|cliente-carteira|push-cliente)\.js|css\/agendar\.css|sw-cliente\.js|manifest-cliente\.json)$/.test(url.pathname)) return;

  const navegacao = req.mode === 'navigate' || req.destination === 'document';
  const documento = navegacao || /\.html$/.test(url.pathname);
  const redePrimeiro = documento || req.destination === 'script' || req.destination === 'style' || /\.(js|css)$/.test(url.pathname);
  const cachePromise = abrirCache();
  const scope = self.registration && self.registration.scope;
  // Só a entrada Business pode usar index.html como shell (nunca uma rota arbitrária).
  const shellURL = scope ? new URL('index.html', scope).href : new URL('index.html', req.url).href;
  const entradaBusiness = navegacao && (url.href.split('?')[0] === shellURL ||
    (scope && url.pathname === new URL(scope).pathname));
  // Entrada estática Business fora da shellURL exata (ex.: '/' ou 'index.html?apiBase=...'):
  // com o shell da versão ativa pré-cacheado e válido, serve seus bytes sem ir à rede
  // nem gravar preload velho do cache HTTP (max-age) neste CACHE_NAME; preserva URL/query.
  const entradaAlias = documento && (url.href.split('?')[0] === shellURL ||
    (scope && url.pathname === new URL(scope).pathname)) && url.href !== shellURL;
  if (entradaAlias) {
    const shell = cachePromise.then(async cache => {
      if (!cache) return undefined;
      const copia = await cache.match(shellURL);
      return copia && copia.ok && !copia.redirected && respostaValida(copia, true) ? copia : undefined;
    }).catch(() => undefined);
    const preload = Promise.resolve(event.preloadResponse).catch(() => undefined);
    let salvar = preload;
    const respostaAlias = shell.then(copia => {
      if (copia) return copia;
      const fallbackRede = preload
        .then(p => p && p.type !== 'error' ? p : fetch(req))
        .then(res => respostaValida(res, true) ? res : respostaOffline());
      salvar = fallbackRede.then(res => guardarResposta(cachePromise, req, res, true)).catch(() => {});
      return fallbackRede.catch(respostaOffline);
    });
    if (event.waitUntil) event.waitUntil(Promise.all([preload, respostaAlias.then(() => salvar)]));
    event.respondWith(respostaAlias);
    return;
  }

  const cached = cachePromise.then(async cache => {
    if (!cache) return undefined;
    const exact = await cache.match(req);
    if (respostaValida(exact, documento)) return exact;
    return entradaBusiness ? cache.match(shellURL) : undefined;
  }).catch(() => undefined);

  // Preload pendente já é a única requisição de navegação em voo. Só inicia fetch
  // quando o navegador confirma que não há resposta preload aproveitável.
  const network = Promise.resolve(navegacao ? event.preloadResponse : undefined)
    .catch(() => undefined)
    .then(preload => preload && preload.type !== 'error' ? preload : fetch(req))
    .then(res => respostaValida(res, documento) ? res : respostaOffline());
  const atualizacao = network.then(res => guardarResposta(cachePromise, req, res, documento)).catch(() => {});
  if (event.waitUntil) event.waitUntil(atualizacao);

  if (redePrimeiro) {
    event.respondWith((async () => {
      let timer;
      let terminou = false;
      const rede = network.then(async res => {
        if (!documento && (res.type === 'error' || res.status >= 500)) return (await cached) || res;
        return res;
      }, async () => (await cached) || respostaOffline());
      // Sem cache não há prazo artificial: a única resposta útil pode chegar tarde.
      const fallback = cached.then(copia => navegacao && copia && !terminou ? new Promise(resolve => {
        timer = setTimeout(() => resolve(copia), 3000);
      }) : new Promise(() => {}));
      try { return await Promise.race([rede, fallback]); }
      finally { terminou = true; if (timer !== undefined) clearTimeout(timer); }
    })());
    return;
  }
  event.respondWith(cached.then(copia => copia || network.catch(respostaOffline)));
});
