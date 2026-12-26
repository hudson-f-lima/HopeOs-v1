#!/usr/bin/env node
// Classificador de risco de PR em SOMBRA (docs/planning/CD_GATE_RISCO_DRAFT.md).
// Só lê a API do GitHub e imprime PASS_CANDIDATE, HALT ou REQUIRES_OWNER. Não mescla, não publica, não escreve.
// Texto do PR (corpo, título, etiquetas) só pode restringir. Fonte sem resposta é HALT.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const REPO = 'hudson-f-lima/HopeOs-v1';
const R = `repos/${REPO}`;
const GATE = 'scripts/cd-risk-gate.mjs';
const FONTE = readFileSync(new URL(import.meta.url));
const GATE_BLOB = createHash('sha1').update(`blob ${FONTE.length}\0`).update(FONTE).digest('hex');
const MONITOR_MAX_MIN = 60; // o cron do monitor é de 30 em 30 minutos

// ---------- Cliente somente leitura ----------
const CAMINHOS = [/^branches\/main$/, /^branches\/main\/protection$/, /^pulls\/\d+$/, /^pulls\/\d+\/(files|commits|reviews)\?[\w=&]+$/, /^pulls\/\d+\/ccr\/review_threads$/,
  /^pulls\?[\w=&]+$/, /^git\/(commits|trees)\/[0-9a-f]{40}$/, /^compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}$/, /^commits\/[0-9a-f]{40}\/check-runs\?[\w=&]+$/,
  /^actions\/jobs\/\d+\/logs$/, /^actions\/workflows\/monitor\.yml\/runs\?[\w=&]+$/, /^code-scanning\/alerts\?[\w=&/]+$/,
  /^deployments\?[\w=&-]+$/, /^deployments\/\d+\/statuses\?[\w=&]+$/, /^contents\/scripts\/cd-risk-gate\.mjs\?ref=main$/,
  /^contents\/backend\/src\/routes\/index\.js\?ref=[0-9a-f]{40}$/,
  /^actions\/runs\/\d+\/attempts\/\d+\/jobs\?per_page=100$/, /^contents\/\.github\/workflows\/monitor\.yml\?ref=[0-9a-f]{40}$/];
const gh = args => new Promise((ok, erro) => execFile('gh', args, { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
  (e, stdout, stderr) => e ? erro(new Error(/HTTP \d{3}/.exec(stderr)?.[0] ?? 'sem resposta')) : ok(stdout)));
export function criarApi(rodar = gh) {
  const texto = async caminho => {
    if (!caminho.startsWith(`${R}/`) || !CAMINHOS.some(c => c.test(caminho.slice(R.length + 1)))) throw new Error('caminho recusado');
    return rodar(['api', '--method', 'GET', caminho]);
  };
  return { texto, json: async caminho => JSON.parse(await texto(caminho)) };
}

// ---------- Matriz de risco: vale a maior classe entre todos os arquivos; desconhecido é ALTO ----------
const ORDEM = ['BAIXO', 'MEDIO', 'ALTO', 'IRREVERSIVEL'];
const PROVAS = {
  BANCO: ['PG17 isolado: up, down e reaplicação', 'concorrência e lock_timeout', 'compatibilidade N/N-1 da API', 'invariantes e conciliação', 'pré-checagem somente leitura em produção', 'backup recente com restauração conferida', 'correção por migration nova'],
  FINANCEIRO: ['conciliação em centavos', 'ledger imutável e cotaParte (D-013)', 'idempotência e concorrência', 'Playwright com usuário fictício'],
  AUTH: ['RBAC e isolamento por empresa/unidade', 'Supabase Auth/PostgREST isolado', 'Red Team'],
  GATE: ['revisão de quem não executou', 'controle negativo do gate alterado', 'execução do gate da main, não o do PR'],
  DEPENDENCIA: ['homologação de Auth e PostgREST com a versão nova', 'procedência e SHA fixado', 'npm audit'],
  PLATAFORMA: ['CSP/CORS e cache conferidos', 'smoke após publicação', 'reversão da publicação ensaiada'],
  BACKEND: ['contrato da API N/N-1', 'commit publicado conhecido', 'smoke após publicação'],
  EVIDENCIA: ['confirmar que nenhuma auditoria ou evidência do Owner foi perdida'],
  DESCONHECIDO: ['classificar o caminho na matriz antes de liberar']
};
const PROIBIDO = /(^|\/)\.env(?!\.example$)(\.|$)|^(backend\/)?data\/.*\.json$/;
const SEGREDO = /-----BEGIN [A-Z ]*PRIVATE KEY|\bsb_secret_\w{16,}|\bgh[pousr]_\w{30,}|\bgithub_pat_\w{30,}|\bAKIA[0-9A-Z]{16}\b|\bsk_live_\w{16,}/;
const REGRAS = [
  [/^supabase\/(migrations|rollback)\/|^supabase\/migrations\.lock$|^backend\/.*\.sql$/, 'ALTO', 'BANCO'],
  [/^\.github\/|^scripts\/|^\.claude|^(AGENTS|CLAUDE|CODEX|TESTING)\.md$|^docs\/DECISIONS\.md$|^supabase\/tests\/|^tests\/cd-risk-gate|^backend\/tests\/e2e\/(run-all|select-cases|navegacao)\.js$|^backend\/scripts\//, 'ALTO', 'GATE'],
  [/(^|\/)package(-lock)?\.json$|(^|\/)vendor\/|^\.node-version$/, 'ALTO', 'DEPENDENCIA'],
  [/^render\.yaml$|(^|\/)Dockerfile$|(^|\/)(service-worker|sw-cliente)\.js$|\.html$|(^|\/)config\.json$|(^|\/)manifest[\w-]*\.json$/, 'ALTO', 'PLATAFORMA', f => !f.nome.startsWith('docs/')],
  [/^docs\/.+\.md$/, 'ALTO', 'EVIDENCIA', f => f.status === 'removed' || /^docs\/(audit|historico)\//.test(f.nome)],
  [/^(docs\/.+|CHANGELOG|README|ARCHITECTURE|RUNBOOK|TASKS|HANDOFF)\.md$/, 'BAIXO', 'DOCUMENTACAO'],
  [/^(tests|backend\/tests)\/.+\.(test\.mjs|test\.js|e2e\.js)$/, 'MEDIO', 'TESTE_NOVO', f => f.status === 'added'],
  [/^(tests|backend\/tests)\//, 'ALTO', 'GATE'],
  [/^(apps\/(business|client)\/)?css\/[\w-]+\.css$/, 'MEDIO', 'UI'],
  [/^(apps\/business\/)?js\/ui\/(tema|toast|painelPeriodo|painelPreferencias|components\/dateCalendar)\.js$/, 'MEDIO', 'UI'],
  [/auth|sess|login|permiss|rbac|tenant|context-storage|security|middleware/i, 'ALTO', 'AUTH'],
  [/caixa|checkout|comand|comiss|financ|finance|ledger|cotaParte|margem|estorno|pagamento|pagar|ganho|assinat|assinante|plano|carteira|meta|dinheiro|preco|gorjeta|graficoComposicao|painelRitmo|cashflow|margin|receita|commission|payment|money|deposit|tipsplit/i, 'ALTO', 'FINANCEIRO'],
  [/^backend\//, 'ALTO', 'BACKEND']
];
// Heurística que só sobe o risco: SQL dinâmico ou ilegível conta como destrutivo.
const DESTRUTIVO = /\b(drop\s+(table|column|schema|type|function|trigger|policy|constraint|view|materialized)|truncate|delete\s+from|update\s+[\w."]+\s+(\w+\s+)?set|alter\s+column|disable\s+(trigger|row)|session_replication_role|execute\s+(?!function|procedure|on\b)|rename\s+(to|column))/i;
const linhas = (patch, sinal) => patch.split('\n').filter(l => l.startsWith(sinal)).map(l => l.slice(1));
const soVersaoDoCache = f => /(^|\/)service-worker\.js$/.test(f.nome) && f.status === 'modified' && Boolean(f.patch)
  && [...linhas(f.patch, '+'), ...linhas(f.patch, '-')].every(l => /^const CACHE_NAME = '[\w.-]+';$/.test(l));
function classificarArquivo(f) {
  if (soVersaoDoCache(f)) return ['MEDIO', 'UI'];
  const [, classe, dominio] = REGRAS.find(([re, , , se]) => re.test(f.nome) && (!se || se(f))) ?? [null, 'ALTO', 'DESCONHECIDO'];
  if (/^supabase\/migrations\//.test(f.nome)) {
    const sql = f.patch && linhas(f.patch, '+').join('\n').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
    if (!sql || DESTRUTIVO.test(sql)) return ['IRREVERSIVEL', dominio];
  }
  return [classe, dominio];
}

// ---------- Classe candidata por EFEITO ----------
// Só informa: não rebaixa a classe, não muda a decisão e não homologa. Lê apenas o diff; texto, etiqueta e campo do PR não entram.
// REPROVADA: achou efeito proibido. A_CONFERIR: há linha que o gate não reconhece, e o revisor precisa atestar cada uma.
// COMPROVADA: toda linha é de forma reconhecida como inofensiva. Na dúvida, A_CONFERIR; nunca o contrário.
const TELA = /^(apps\/business\/)?(js\/ui\/[\w/-]+\.js|css\/[\w-]+\.css|index\.html|service-worker\.js)$/;
const MOTOR = /^backend\/src\/engines\/insights\/[\w-]+\.js$/, SERVICO = /^backend\/src\/services\/(ProfissionalFoto|EmpresaLogo)Storage\.js$/, TESTE = /^backend\/tests\/[\w-]+\.test\.js$/;
const SENSIVEL = ['FINANCEIRO', 'AUTH', 'BANCO'];
const nucleo = (re, f) => re.test(f.nome) && !SENSIVEL.includes(f.dominio);
const semTexto = l => l.replace(/(['"])(?:\\.|(?!\1).)*\1/g, "''").replace(/\/\/.*$/, '');
const CONTA = /[\w)\]]\s*[*/%]\s*[\w(]|[\w)\]]\s*-\s*[\w(]|[+*/-]=|\+\+|--|\+\s*\d|Math\.|\breduce\(|toFixed|parseInt|parseFloat|\bNumber\(|centsToBRL\([^()]*[^\w.()\s\]]|(entavos|[cC]ents)\s*=[^=]/;
const PERSISTE = [/\.(upload|remove|insert|update|upsert|delete|rpc|set|from)\(/g, /writeFile|appendFile/g, /\bfetch\(/g, /process\.env/g, /\bcatch\b/g];
const GUARDAS = [/\bif\s*\(/g, /\bthrow\b/g, /Buffer\.isBuffer/g, /_RE\.test\(/g, /\btypeof\b/g, /\bauthorize\b/g, /\breturn null\b/g, /empresa_?id/gi, /createAppError/g];
const inerte = l => /^\s*(\/\/.*)?$/.test(l);
const LINHA_MAX = 2000; // acima disso ninguém confere e a busca fica lenta
const conta = (ls, re) => (ls.join('\n').match(re) ?? []).length;
const achados = (ls, re) => ls.flatMap(l => [...l.matchAll(re)].map(m => m[0].replace(/\s+/g, '')));
/** package.json só pode ganhar, num script test:*, arquivos de teste criados neste mesmo PR. */
function soRegistraTeste(f, novos) {
  const a = linhas(f.patch, '+'), d = linhas(f.patch, '-');
  return a.length > 0 && a.length === d.length && a.every((l, i) => /^\s*"test:[\w:-]+": "/.test(l) && l !== d[i] && novos.reduce((s, n) => s.replace(` ${n.nome.slice('backend/'.length)}`, ''), l) === d[i]);
}
// ---------- UI_CONSULTA_EXISTENTE (HOPE-CD-003) ----------
// Contrato fechado: só consulta GET que a BASE já serve com o RBAC indicado. Endpoint novo entra aqui por PR próprio do gate.
const ROTAS_ARQUIVO = 'backend/src/routes/index.js';
const CONSULTAS_APROVADAS = { '/insights/capacity-history': 'painel:financeiro' };
const rotaNaBase = (fonte, rota, permissao) => (fonte ?? '').split('\n').some(l => l.startsWith(`router.get('${rota}',`) && l.includes(`authorize('${permissao}')`));
const MODULO = /^(apps\/business\/)?js\/ui\/[\w/-]+\.js$/, TELA_CONSULTA = /^(apps\/business\/)?(js\/(api|app|ui\/[\w/-]+)\.js|css\/[\w-]+\.css|index\.html|service-worker\.js)$/;
const E2E = /^backend\/tests\/e2e\/[\w-]+\.e2e\.js$/, MANIFESTO = 'scripts/public-assets.json', RUNNER = 'backend/tests/e2e/run-all.js', SELETOR = 'tests/e2e-select.test.mjs';
const moduloNovo = f => MODULO.test(f.nome) && f.status === 'added';
const HTML_ATIVO = /<(script|form|iframe|object|embed|meta|link|base)\b|(^|[\s/"'])on\w+\s*=|formaction|https?:|javascript:/i;
/** Transporte é contrato fechado: a única troca aceita em api.js é o AbortSignal opt-in, nesta ordem (indentação e comentário de linha à parte). */
const TRANSPORTE_ANTES = `const { res, json } = await fetchWithTimeout(API_BASE + path, {
headers: {
'Content-Type': 'application/json',
...(options.headers || {}),
...authHeaders(active)
},
method: options.method || 'GET',
body: options.body ? JSON.stringify(options.body) : undefined,
timeoutMs: options.timeoutMs,
cache: 'no-store',
signal: context.signal
});`;
const TRANSPORTE_DEPOIS = `let requestSignal = context.signal;
let cleanupAbort = null;
if (options.signal) {
if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
requestSignal = AbortSignal.any([context.signal, options.signal]);
} else {
const merged = new AbortController();
const abortMerged = () => merged.abort();
if (context.signal.aborted || options.signal.aborted) abortMerged();
else {
context.signal.addEventListener('abort', abortMerged, { once: true });
options.signal.addEventListener('abort', abortMerged, { once: true });
cleanupAbort = () => {
context.signal.removeEventListener('abort', abortMerged);
options.signal.removeEventListener('abort', abortMerged);
};
}
requestSignal = merged.signal;
}
}
let res;
let json;
try {
({ res, json } = await fetchWithTimeout(API_BASE + path, {
headers: {
'Content-Type': 'application/json',
...(options.headers || {}),
...authHeaders(active)
},
method: options.method || 'GET',
body: options.body ? JSON.stringify(options.body) : undefined,
timeoutMs: options.timeoutMs,
cache: 'no-store',
signal: requestSignal
}));
} finally {
if (cleanupAbort) cleanupAbort();
}`;
const sequencia = ls => ls.filter(l => !inerte(l)).map(l => l.trim()).join('\n');
// Import do módulo novo: só a linha inteira nesta forma. O que mencionar import/from de outro jeito reprova.
const IMPORTA = /^\s*(import\b|\}\s*from\b)|\bfrom\s*['"]|\bimport\s*['"]/, IMPORT_LIMPO = /^\s*import \{ ([\w ,]+) \} from '(\.{1,2}\/[\w./-]+\.js)';\s*$/;
const DO_CLIENTE = ['api', 'onAuthContextChanged', 'StaleContextError'];
const MUTA_SESSAO = /(state\??\.session(\??\.\w+)*\s*(\[|(\?\?|\|\||&&)?=(?!=))|Object\.assign\(\s*state\b|state\??\.session[\w?.]*\.(push|splice)\(|\b(sessionPode|podeVer)\s*=[^=])/;
/** Linhas pareadas que só diferem em números, todos somados da mesma quantidade de casos novos. */
const soContagem = (a, d, k) => a.length === d.length && a.every((l, i) => {
  const x = l.split(/(\d+)/), y = d[i].split(/(\d+)/);
  return /\b(length|size|suites)\b/.test(d[i]) && x.length === y.length && x.every((p, j) => p === y[j] || (j % 2 === 1 && Number(p) === Number(y[j]) + k));
}) && a.some((l, i) => l !== d[i]);
/** Única remoção aceita em E2E: a mesma linha volta logo abaixo com a contagem de elementos da tela maior, e o arquivo ganha asserção nova. Nunca parte de zero. */
const CONTAGEM_TELA = /(\.locator\((?:'[^']*'|"[^"]*")\)\.count\(\) === )(\d+)(?![\w.])/;
function soAmpliaContagem(patch) {
  const ls = patch.split('\n'), novas = ls.filter(l => /^\+\s*(confere|assert(\.\w+)?|r\.check)\(/.test(l)).length;
  let pares = 0;
  for (let i = 0; i < ls.length; i++) {
    if (ls[i][0] !== '-') continue;
    let n = 1; while (ls[i + n]?.[0] === '-') n++;
    for (let j = i; j < i + n; j++) {
      const antes = CONTAGEM_TELA.exec(ls[j]), depois = CONTAGEM_TELA.exec(ls[j + n] ?? '');
      if (!antes || !depois || !(Number(antes[2]) >= 1 && Number(depois[2]) > Number(antes[2])) || ls[j + n] !== `+${ls[j].slice(1).replace(CONTAGEM_TELA, `$1${depois[2]}`)}`) return false;
      pares++;
    }
    i += 2 * n - 1;
  }
  return pares > 0 && novas > pares;
}
const CLASSES = {
  UI_CONSULTA_EXISTENTE: {
    seleciona: arqs => arqs.some(f => moduloNovo(f) && linhas(f.patch ?? '', '+').some(l => /from\s+'\.\.\/(\.\.\/)*api\.js'/.test(l))),
    cabe: f => nucleo(TELA_CONSULTA, f),
    extra: f => E2E.test(f.nome) || [MANIFESTO, RUNNER, SELETOR].includes(f.nome) || (/^tests\/[\w-]+\.test\.mjs$/.test(f.nome) && f.status === 'added'),
    atesta: ['o endpoint devolve a este papel o mesmo que já devolvia na base: nenhum dado financeiro novo na tela', 'nenhum caminho do módulo escreve, inclusive por função importada',
      'método, corpo, cabeçalhos, autenticação e cache do transporte são os de antes, com e sem sinal', 'o E2E novo exercita o papel sem permissão', 'nenhum endereço é montado em tempo de execução (a busca só vê literais que começam com /)', 'o bloco do transporte está dentro de send() e nada mais chama o endpoint com outro método'],
    conferir(arqs, rep, duvida, todos, base) {
      const modulos = todos.filter(moduloNovo), publicos = modulos.filter(f => !f.nome.startsWith('apps/')).map(f => f.nome);
      const e2eNovos = todos.filter(f => E2E.test(f.nome) && f.status === 'added').map(f => f.nome.split('/').pop().slice(0, -'.e2e.js'.length));
      const usadas = new Set();
      /** O arquivo acrescenta exatamente estas linhas, uma vez cada, e não remove nada. */
      const exatas = (a, d, esperadas) => !d.length && a.map(l => l.trim().replace(/,$/, '')).sort().join('\n') === [...esperadas].sort().join('\n');
      for (const f of arqs) {
        const a = linhas(f.patch, '+'), d = linhas(f.patch, '-'), novas = a.filter(l => !inerte(l)), tem = re => novas.some(l => re.test(l));
        if (f.nome === MANIFESTO) { if (!exatas(a, d, publicos.map(n => `"${n}"`))) rep('MANIFESTO_INCOERENTE', f.nome); continue; }
        if (f.nome === RUNNER) { if (!exatas(a, d, e2eNovos.map(n => `{ nome: '${n}' }`))) rep('RUNNER_ALTERADO', f.nome); continue; }
        if (f.nome === SELETOR) { if (!soContagem(a, d, e2eNovos.length)) rep('TESTE_ENFRAQUECIDO', f.nome); continue; }
        if (/^(backend\/)?tests\//.test(f.nome)) {
          // Teste novo do repositório termina em process.exit(<resultado>); saída fixa em verde é que reprova.
          if (f.status !== 'added' || tem(/\.(skip|only|todo)\b|process\.exit\(\s*0?\s*\)|child_process|^return\b/)) rep('TESTE_ENFRAQUECIDO', f.nome);
          duvida(f, novas);
          continue;
        }
        const gemeo = f.nome.startsWith('apps/business/') ? f.nome.slice(14) : `apps/business/${f.nome}`;
        if (!f.sha || todos.find(o => o.nome === gemeo)?.sha !== f.sha) rep('ESPELHO_DIVERGENTE', f.nome);
        if (/service-worker\.js$/.test(f.nome)) {
          const cache = l => /^const CACHE_NAME = 'hope-os-shell-v1-\d+-[\w-]+';$/.test(l), versao = ls => Number(/-v1-(\d+)-/.exec(ls.find(cache) ?? '')?.[1] ?? NaN);
          const shell = modulos.filter(m => m.nome.startsWith('apps/') === f.nome.startsWith('apps/')).map(m => `'./${m.nome.replace('apps/business/', '')}'`);
          if (!(versao(a) > versao(d))) rep('CACHE_NAO_AVANCOU', f.nome);
          if (!exatas(a.filter(l => !cache(l)), d.filter(l => !cache(l)), shell)) rep('SERVICE_WORKER_ALEM_DO_CACHE', f.nome);
          continue;
        }
        if (/\.css$/.test(f.nome)) { if (d.length) rep('CSS_ALEM_DO_ACRESCIMO', f.nome); if (tem(/url\(|@import|expression/i)) rep('DEPENDENCIA_NOVA', f.nome); duvida(f, novas); continue; }
        if (/\.html$/.test(f.nome)) { if (d.length) rep('HTML_REMOVIDO', f.nome); if (tem(HTML_ATIVO)) rep('CODIGO_ATIVO', f.nome); duvida(f, a); continue; }
        if (tem(/localStorage|sessionStorage|indexedDB|\bcaches\b|\.cookie|setInterval|serviceWorker|postMessage/)) rep('EFEITO_PERSISTENTE', f.nome);
        if (tem(/\beval\b|\bFunction\(|document\.write|globalThis|window\[|createElement\(\s*'script|setAttribute\(\s*'on|\blocation\b|\bimport\s*\(/)) rep('CODIGO_ATIVO', f.nome);
        if (tem(/\b(XMLHttpRequest|sendBeacon|WebSocket|EventSource)\b|\.submit\(|requestSubmit|\.click\(/) || tem(/['"`](POST|PUT|PATCH|DELETE)['"`]/i)) rep('ESCRITA', f.nome);
        if (/(^|\/)js\/api\.js$/.test(f.nome)) { if (sequencia(d) !== TRANSPORTE_ANTES || sequencia(a) !== TRANSPORTE_DEPOIS) rep('TRANSPORTE_ALTERADO', f.nome); duvida(f, [...a, ...d]); continue; }
        if (/(^|\/)js\/app\.js$/.test(f.nome)) {
          const inicia = modulos.flatMap(m => {
            const caminho = m.nome.replace(/^(apps\/business\/)?js\//, './');
            if (m.nome.startsWith('apps/') !== f.nome.startsWith('apps/')) return [];
            const nome = a.map(l => /^import \{ (init\w+) \} from '([^']+)';$/.exec(l)).find(x => x?.[2] === caminho)?.[1];
            return nome ? [`import { ${nome} } from '${caminho}';`, `${nome}();`] : [];
          });
          if (!inicia.length || !exatas(a, d, inicia)) rep('APP_ALEM_DO_INICIALIZADOR', f.nome);
          duvida(f, a);
          continue;
        }
        if (!moduloNovo(f)) rep('MODULO_EXISTENTE_ALTERADO', f.nome);
        if (tem(/\b(method|body)\b|\bfetch\b/)) rep('ESCRITA', f.nome);
        if (tem(/centsToBRL|R\$|entavos|[cC]ents\b|comiss|pre[cç]o|receita|fatur|saldo|margem|ticket|\bvalor_/i)) rep('DADO_FINANCEIRO', f.nome);
        if (tem(MUTA_SESSAO) || novas.some(l => [...l.matchAll(/sessionPode\(([^)]*)\)/g)].some(m => !Object.values(CONSULTAS_APROVADAS).some(p => m[1] === `'${p}'`)))) rep('RBAC_ALTERADO', f.nome);
        for (const l of novas) {
          if (IMPORTA.test(l)) {
            const imp = IMPORT_LIMPO.exec(l);
            if (!imp) rep('DEPENDENCIA_NOVA', f.nome);
            else if (/(^|\/)api\.js$/.test(imp[2]) && imp[1].split(',').some(n => !DO_CLIENTE.includes(n.trim()))) rep('ESCRITA', f.nome);
            if (imp) continue;
          }
          if (/https?:\/\//.test(l)) rep('DEPENDENCIA_NOVA', f.nome);
          for (const m of l.matchAll(/['"`](\/[^'"`?\s>]*)/g)) if (Object.hasOwn(CONSULTAS_APROVADAS, m[1])) usadas.add(m[1]); else rep('ENDPOINT_NAO_APROVADO', f.nome);
        }
        duvida(f, novas);
      }
      if (!todos.some(f => f.nome === MANIFESTO)) rep('MANIFESTO_INCOERENTE', 'módulo novo fora de scripts/public-assets.json');
      if (!e2eNovos.length) rep('TESTE_AUSENTE', 'falta E2E novo');
      if (!usadas.size) rep('ENDPOINT_NAO_APROVADO', 'nenhuma consulta do contrato é usada');
      for (const rota of usadas) if (!rotaNaBase(base, rota, CONSULTAS_APROVADAS[rota])) rep('ENDPOINT_NAO_COMPROVADO', `${rota} com ${CONSULTAS_APROVADAS[rota]} não lido na base`);
    }
  },
  UI_LEITURA: {
    cabe: f => nucleo(TELA, f), extra: f => /^backend\/tests\/e2e\/[\w-]+\.e2e\.js$/.test(f.nome),
    atesta: ['cada número exibido tem a mesma fonte e o mesmo recorte de antes', 'nenhum papel passou a ver mais', 'nenhum pedido novo por caminho indireto', 'cada contagem ampliada no E2E corresponde a um item novo pedido, não a um elemento repetido'],
    conferir(arqs, rep, duvida) {
      for (const f of arqs) {
        const a = linhas(f.patch, '+'), d = linhas(f.patch, '-'), tem = (re, ls = a) => ls.some(l => re.test(l));
        if (/^backend\//.test(f.nome)) {
          if ((d.length && !soAmpliaContagem(f.patch)) || tem(/\.(skip|only)\b|process\.exit|^\s*return\s*;/)) rep('TESTE_ENFRAQUECIDO', f.nome);
          else if (d.length) duvida(f, a);
          continue;
        }
        const gemeo = f.nome.startsWith('apps/business/') ? f.nome.slice(14) : `apps/business/${f.nome}`;
        if (!f.sha || arqs.find(o => o.nome === gemeo)?.sha !== f.sha) rep('ESPELHO_DIVERGENTE', f.nome);
        if (/service-worker\.js$/.test(f.nome)) { if (!soVersaoDoCache(f)) rep('SERVICE_WORKER_ALEM_DO_CACHE', f.nome); continue; }
        if (/\.css$/.test(f.nome)) { if (tem(/url\(|@import|expression/i)) rep('DEPENDENCIA_NOVA', f.nome); duvida(f, [...d, ...a.filter(l => /hidden|!important|display|visibility|content|opacity|position|z-index|\/\*|\*\//i.test(l))]); continue; }
        if (/\.html$/.test(f.nome)) {
          if (d.length) rep('HTML_REMOVIDO', f.nome);
          if (tem(/<(script|form|iframe|object|embed|meta|link|base)\b|(^|[\s/"'])on\w+\s*=|formaction|https?:|javascript:/i)) rep('CODIGO_ATIVO', f.nome);
          duvida(f, [...a, ...d]);
          continue;
        }
        const muda = [...a, ...d], imp = l => /^\s*import\b/.test(l);
        if (a.some(l => imp(l) && !/from\s+'\.{1,2}\/[\w./-]+';?\s*$/.test(l))) rep('DEPENDENCIA_NOVA', f.nome);
        if (tem(/\b(api|fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|URLSearchParams)\b|\bimport\s*\(|['"`]\/\w|\bmethod\s*:|\.click\(|\b(requestS|s)ubmit\(/, muda)) rep('CONSULTA_OU_ESCRITA', f.nome);
        if (tem(/sessionPode|\bpode\w*|permiss|authorize|papel|\brole\b|ehAdmin/i, d) || tem(/\.hidden\s*=\s*false/) || tem(/sessionPode[^;]*\|\||\|\|[^;]*sessionPode|(sessionPode|state\.session|podeVer)\s*=[^=]/)) rep('RBAC_ALTERADO', f.nome);
        if (a.some(l => !imp(l) && CONTA.test(semTexto(l))) || a.some(l => imp(l) && /\bas\b/.test(l)) || d.some(l => !imp(l) && (CONTA.test(semTexto(l)) || /centsToBRL|centavos|cents|escrever\(|textContent|pct\(|dinheiro/i.test(l)))) rep('VALOR_ALTERADO', f.nome);
        if (tem(/localStorage|sessionStorage|indexedDB|\bcaches\b|\.cookie|setInterval|serviceWorker|postMessage/, muda)) rep('EFEITO_PERSISTENTE', f.nome);
        if (tem(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|\bFunction\(|globalThis|window\[|createElement\('script|setAttribute\('on|\blocation\b|\\x[0-9a-f]{2}|\\u[0-9a-f{]/i)) rep('CODIGO_ATIVO', f.nome);
        duvida(f, muda.filter(l => !inerte(l) && !(imp(l) && /from\s+'\.\.\/(utils|state)\.js';?\s*$/.test(l))));
      }
      const versao = (f, sinal) => Number(/-v1-(\d+)-/.exec(linhas(f.patch, sinal).join('\n'))?.[1] ?? NaN);
      if (!arqs.some(f => /service-worker\.js$/.test(f.nome) && versao(f, '+') > versao(f, '-'))) rep('CACHE_NAO_AVANCOU', 'service-worker.js');
    }
  },
  MOTOR_PURO_NAO_EXPOSTO: {
    cabe: f => nucleo(MOTOR, f) && ['added', 'modified'].includes(f.status), backend: true,
    atesta: ['sem a opção nova, a saída do motor em uso é idêntica (testes antigos intactos e verdes)', 'nenhuma rota, tela ou tarefa alcança o motor novo'],
    conferir(arqs, rep, duvida, todos) {
      for (const f of arqs.filter(x => MOTOR.test(x.nome))) {
        const a = linhas(f.patch, '+'), d = linhas(f.patch, '-');
        if (a.some(l => /\bprocess\b|\bconsole\b|\bfetch\b|\basync\b|\bawait\b|Date\.now|new Date\b(?!\s*\([^)\s])|\bperformance\b|\bcrypto\b|Math\.random|\bglobal(This)?\b|\beval\b|\bFunction\(|setTimeout|setInterval|\bPromise\b/.test(l))) rep('MOTOR_IMPURO', f.nome);
        for (const l of a) {
          if (/\bimport\b/.test(semTexto(l))) rep('DEPENDENCIA_NOVA', f.nome);
          if (!/\brequire\b/.test(semTexto(l))) continue;
          const alvos = [...l.matchAll(/\brequire\('(\.{1,2}\/[\w./-]+)'\)/g)].map(m => new URL(m[1], `file:///${f.nome}`).pathname);
          if (alvos.length !== conta([semTexto(l)], /\brequire\b/g) || alvos.some(x => !x.startsWith('/backend/src/engines/'))) rep('DEPENDENCIA_NOVA', f.nome);
        }
        if (f.status === 'added') {
          const nome = f.nome.split('/').pop().slice(0, -3);
          for (const o of todos) if (o !== f && !o.nome.startsWith('backend/tests/') && linhas(o.patch ?? '', '+').some(l => o.nome !== 'backend/package.json' && l.includes(nome))) rep('NOVO_CHAMADOR', o.nome);
          continue;
        }
        if ([...a, ...d].some(l => CONTA.test(semTexto(l)))) rep('VALOR_ALTERADO', f.nome);
        const ASSINA = /^\s*(?:async\s+)?function\s+(\w+)\((.*)\)\s*\{\s*$/, params = s => s.split(',').map(x => x.trim()).filter(Boolean);
        const reconhecidas = new Set(), opcoes = new Set();
        for (const l of d) {
          const antes = ASSINA.exec(l);
          if (!antes) { if (/\breturn\b|=>|module\.exports|\bfunction\b/.test(l)) rep('SAIDA_ALTERADA', f.nome); continue; }
          const depois = a.map(x => ASSINA.exec(x)).find(x => x?.[1] === antes[1]), velhos = params(antes[2]), novos = params(depois?.[2] ?? '');
          reconhecidas.add(l);
          if (!depois || velhos.some((v, i) => novos[i] !== v) || novos.slice(velhos.length).some(x => !/^\w+ = (false|\{\})$/.test(x))) rep('SAIDA_ALTERADA', f.nome);
          else { reconhecidas.add(depois[0]); for (const x of novos.slice(velhos.length)) opcoes.add(x.split(' ')[0]); }
        }
        // Linha nova só é reconhecida dentro de `if (<opção nova>) { ... }`, contíguo no diff e sem outro bloco dentro.
        const sobra = d.filter(l => !reconhecidas.has(l)), corpo = f.patch.split('\n');
        for (let i = 0, dentro = false; i < corpo.length; i++) {
          const l = corpo[i].slice(1), nova = corpo[i][0] === '+';
          if (dentro) { if (nova && /^\s*\}\s*$/.test(l)) dentro = false; else if (!nova || /[{}]|\b(return|throw|continue|break)\b/.test(l)) { dentro = false; sobra.push(l); } continue; }
          if (!nova || inerte(l) || reconhecidas.has(l)) continue;
          const abre = /^\s*if \((\w+)\) \{\s*$/.exec(l);
          if (abre && opcoes.has(abre[1])) dentro = true; else sobra.push(l);
        }
        duvida(f, sobra);
      }
    }
  },
  SEGURANCA_RESTRITIVA: {
    cabe: f => nucleo(SERVICO, f) && f.status === 'modified', backend: true,
    atesta: ['toda entrada recusada antes continua recusada, com o mesmo erro', 'nenhuma entrada inválida passou a ser aceita', 'o alerta fechou por correção, não por dispensa'],
    conferir(arqs, rep, duvida) {
      for (const f of arqs.filter(x => SERVICO.test(x.nome))) {
        const vivas = s => linhas(f.patch, s).filter(l => !inerte(l)), a = vivas('+'), d = vivas('-'), falta = re => { const tem = new Set(achados(a, re)); return achados(d, re).some(x => !tem.has(x)); };
        if (GUARDAS.some(re => conta(a, re) < conta(d, re)) || falta(/(?<!=)[<>]=?\s*[\w.]+/g) || d.some(l => /^\s*const [A-Z_]+ =/.test(l)) || falta(/'[A-Z]+(?:_[A-Z]+)+'|\b[45]\d\d\b/g)
          || a.some(l => /\bif\s*\(.*!\s*[\w.]+.*&&|\bif\s*\(.*&&\s*!|\b(true|false)\s*(&&|\|\|)|(&&|\|\|)\s*(true|false)\b|\bif\s*\(\s*(true|false|0|1)\b/.test(l))) rep('GUARDA_REMOVIDA', f.nome);
        if (PERSISTE.some(re => conta(a, re) > conta(d, re))) rep('EFEITO_PERSISTENTE', f.nome);
        if (a.some(l => /\brequire\b|\bimport\b/.test(semTexto(l)))) rep('DEPENDENCIA_NOVA', f.nome);
        duvida(f, [...a, ...d]); // nenhuma troca de guarda é reconhecida sozinha: contar guardas não prova que recusam o mesmo
      }
    }
  }
};
const classeDe = arquivos => Object.keys(CLASSES).find(c => CLASSES[c].seleciona?.(arquivos) ?? arquivos.some(CLASSES[c].cabe));
function avaliarEfeito(arquivos, rotasBase) {
  const nome = classeDe(arquivos);
  if (!nome) return null;
  const c = CLASSES[nome], reprovas = new Set(), rep = (codigo, onde) => reprovas.add(`${codigo}: ${onde}`);
  const aConferir = [], duvida = (f, ls) => { const n = ls.filter(l => l.trim()).length; if (n) aConferir.push(`${f.nome}: ${n} linha(s)`); };
  const novos = arquivos.filter(f => TESTE.test(f.nome) && f.status === 'added');
  const legiveis = arquivos.filter(f => { const ok = Boolean(f.patch) && f.patch.split('\n').every(l => l.length <= LINHA_MAX); if (!ok) rep('DIFF_ILEGIVEL', f.nome); return ok; });
  for (const f of legiveis) {
    if (f.status === 'removed' || f.origemDeRename || f.status === 'renamed') rep('ARQUIVO_REMOVIDO_OU_RENOMEADO', f.nome);
    if (linhas(f.patch, '+').some(l => /codeql\s*\[|\blgtm\b|eslint-disable|nosemgrep|@ts-(ignore|nocheck)|NOSONAR/i.test(l))) rep('SCANNER_SILENCIADO', f.nome);
    if (c.backend && f.nome === 'backend/package.json') { if (!soRegistraTeste(f, novos)) rep('DEPENDENCIA_NOVA', f.nome); }
    else if (!c.cabe(f) && !c.extra?.(f) && !(c.backend && novos.includes(f))) rep('FORA_DA_CLASSE', f.nome);
  }
  if (c.backend) {
    const pacote = linhas(legiveis.find(f => f.nome === 'backend/package.json')?.patch ?? '', '+').join('\n'), corpo = f => linhas(f.patch ?? '', '+').join('\n');
    if (!novos.some(f => /\b(test|it)\(/.test(corpo(f)) && /\bassert\b/.test(corpo(f)) && pacote.includes(f.nome.slice('backend/'.length)))) rep('TESTE_AUSENTE', 'falta teste novo, com asserção e registrado');
    for (const f of novos) if (/child_process|process\.exit/.test(corpo(f))) rep('DEPENDENCIA_NOVA', f.nome);
  }
  c.conferir(legiveis.filter(f => c.cabe(f) || c.extra?.(f)), rep, duvida, legiveis, rotasBase);
  return { classe: nome, homologada: false, situacao: reprovas.size ? 'REPROVADA' : aConferir.length ? 'A_CONFERIR' : 'COMPROVADA', reprovas: [...reprovas].sort(), a_conferir: aConferir.filter(x => !aConferir.includes(`apps/business/${x}`)), revisor_atesta: c.atesta };
}

// ---------- Coleta ----------
const GATES = ['Gates offline (sem Supabase)', 'Migrations + gates SQL (Postgres 16)', 'Integração Financeira (Postgres 17)', 'CodeQL (JavaScript)',
  ...[1, 2, 3, 4].map(n => `E2E da PWA (shard ${n}/4)`)];
const AGREGADOR = 'E2E da PWA (Playwright + CSP do render.yaml)'; // sem checkout próprio: vale junto dos shards
const ACTIONS = 'github-actions';
// Nome e app que a proteção da main precisa exigir. O CodeQL vale pelo resultado (57789), não pelo job, que passa mesmo com alerta.
const PROTEGIDOS = [[GATES[0], 15368], [GATES[1], 15368], [AGREGADOR, 15368], [GATES[2], 15368], ['CodeQL', 57789]];
const EXIGIDOS = [...[...GATES, AGREGADOR].map(n => [n, ACTIONS]), ['CodeQL', 'github-advanced-security']];
/** Última execução por app+nome. Uma reexecução vermelha invalida o verde anterior do mesmo SHA. */
function ultimos(checks) {
  const m = new Map();
  for (const c of [...checks].sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)) || a.id - b.id)) m.set(`${c.app?.slug}|${c.name}`, c);
  return m;
}
const exigeOs5 = s => PROTEGIDOS.every(([n, app]) => s?.checks?.some(c => c.context === n && c.app_id === app));
/** O que falta na proteção detalhada. Só o valor exato conta: campo ausente é falta, inclusive a lista de quem pode pular o PR. */
function faltasDaProtecao(p) {
  const bypass = p.required_pull_request_reviews?.bypass_pull_request_allowances;
  return [['5 gates com o app de origem', exigeOs5(p.required_status_checks)], ['branch atualizada (strict)', p.required_status_checks.strict === true],
    ['regra vale para administradores', p.enforce_admins?.enabled === true],
    ['PR obrigatório, com lista de bypass informada e vazia', ['users', 'teams', 'apps'].every(k => Array.isArray(bypass?.[k]) && bypass[k].length === 0)],
    ['force push desligado', p.allow_force_pushes?.enabled === false], ['exclusão desligada', p.allow_deletions?.enabled === false]].filter(([, ok]) => !ok).map(([n]) => n);
}
const passou = c => c.status === 'completed' && c.conclusion === 'success';

const ehSha = v => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
const exigir = (ok, v) => { if (!ok) throw new Error('payload incompleto'); return v; };

// O Render publica a API a partir de backend/ (rootDir), com a configuração do render.yaml. Commit que não muda essas entradas serve o mesmo código.
const COMPONENTE_API = ['backend', 'render.yaml', '.node-version'];
async function arvoreDaApi(api, sha) {
  const c = await api.json(`${R}/git/commits/${sha}`), raiz = exigir(c?.sha === sha && ehSha(c.tree?.sha), c).tree.sha;
  const t = await api.json(`${R}/git/trees/${raiz}`), partes = COMPONENTE_API.map(p => t?.tree?.find(e => e.path === p));
  return exigir(t?.sha === raiz && t.truncated === false && partes.every(p => ehSha(p?.sha)), partes.map(p => `${p.mode} ${p.type} ${p.sha}`).join());
}
/** Mesmo commit ou mesma árvore da API. Árvore sem leitura não é igualdade. */
async function mesmaApi(api, a, b) {
  if (!ehSha(a) || !ehSha(b)) return false;
  if (a === b) return true;
  try { const [x, y] = await Promise.all([arvoreDaApi(api, a), arvoreDaApi(api, b)]); return x === y; } catch { return false; }
}

async function coletar(numero, api) {
  const ev = {}, falhas = [];
  const fonte = async (nome, ler) => {
    try { ev[nome] = await ler(); } catch (e) { falhas.push(`${nome}: ${/^HTTP \d{3}/.exec(e?.message)?.[0] ?? 'sem resposta válida'}`); }
  };
  const lista = async (caminho, extrair = x => x) => {
    const tudo = [];
    for (let pagina = 1; pagina <= 30; pagina++) {
      const bruto = await api.json(`${R}/${caminho}${caminho.includes('?') ? '&' : '?'}per_page=100&page=${pagina}`);
      const parte = extrair(bruto);
      if (!Array.isArray(parte)) throw new Error('formato');
      tudo.push(...parte);
      if (parte.length < 100) {
        if (Number.isInteger(bruto.total_count) && bruto.total_count !== tudo.length) throw new Error('truncado');
        return tudo;
      }
    }
    throw new Error('truncado');
  };
  const checksDe = async sha => { const l = await lista(`commits/${sha}/check-runs?filter=all`, x => x.check_runs); return exigir(l.every(c => c.head_sha === sha), l); };
  const lerPr = async () => { const p = await api.json(`${R}/pulls/${numero}`); return exigir(p?.number === numero && ehSha(p.head?.sha), p); };
  const lerMain = async () => { const m = await api.json(`${R}/branches/main`); return exigir(ehSha(m?.commit?.sha), m); };

  await Promise.all([fonte('pr', lerPr), fonte('main', lerMain)]);
  if (!ev.pr || !ev.main) return { ev, falhas };
  const head = ev.pr.head.sha, main = ev.main.commit.sha;
  await Promise.all([
    fonte('protecao', async () => { const p = await api.json(`${R}/branches/main/protection`); return exigir(p?.required_status_checks && typeof p.required_status_checks === 'object', p); }),
    fonte('merge', async () => {
      const m = await api.json(`${R}/git/commits/${ev.pr.merge_commit_sha}`);
      return exigir(ehSha(m?.sha) && ehSha(m.tree?.sha) && Array.isArray(m.parents) && m.parents.every(p => ehSha(p?.sha)), m);
    }),
    fonte('compare', async () => {
      const c = await api.json(`${R}/compare/${main}...${head}`);
      return exigir(Number.isInteger(c?.behind_by) && ehSha(c.merge_base_commit?.sha), c);
    }),
    fonte('arquivos', async () => (await lista(`pulls/${numero}/files`)).flatMap(f => [
      { nome: f.filename, status: f.status, patch: typeof f.patch === 'string' ? f.patch : undefined, sha: f.sha },
      ...(f.previous_filename ? [{ nome: f.previous_filename, status: 'removed', patch: typeof f.patch === 'string' ? f.patch : '', origemDeRename: true }] : [])])),
    fonte('commits', async () => { const l = await lista(`pulls/${numero}/commits`); return exigir(l.some(c => c.sha === head), l); }),
    fonte('reviews', () => lista(`pulls/${numero}/reviews`)),
    fonte('conversas', async () => { const t = await api.json(`${R}/pulls/${numero}/ccr/review_threads`); if (!Array.isArray(t)) throw new Error('formato'); return t; }),
    fonte('abertos', async () => { const l = await lista('pulls?state=open'); return exigir(ev.pr.state !== 'open' || l.some(o => o.number === numero), l); }),
    fonte('alertas', () => lista(`code-scanning/alerts?state=open&ref=refs/pull/${numero}/merge`)),
    fonte('alertasMain', () => lista('code-scanning/alerts?state=open&ref=refs/heads/main')),
    // Deploys do serviço no Render, em leitura. A CLI não tem essa fonte: sem ela, backend segue HALT. Os deployments do Render no GitHub são de outro serviço e não valem.
    ...(api.render ? [fonte('render', async () => { const l = await api.render(); return exigir(Array.isArray(l) && l.length > 0 && l.every(x => ehSha(x?.commit?.id) && x.status && !Number.isNaN(Date.parse(x.createdAt))), l); })] : []),
    fonte('checks', () => checksDe(head)),
    fonte('checksBase', () => checksDe(main)),
    fonte('publicacao', async () => {
      const [d] = await api.json(`${R}/deployments?environment=github-pages&per_page=1`);
      if (!d) return null;
      const [s] = await api.json(`${R}/deployments/${d.id}/statuses?per_page=1`);
      return { sha: d.sha, estado: s?.state, em: s?.created_at };
    }),
    fonte('monitor', async () => (await api.json(`${R}/actions/workflows/monitor.yml/runs?per_page=1`)).workflow_runs[0] ?? null),
    fonte('gateMain', async () => (await api.json(`${R}/contents/${GATE}?ref=main`)).sha)
  ]);
  const live = ev.render?.find(d => d.status === 'live')?.commit.id;
  if (live) ev.apiEfetiva = await mesmaApi(api, live, main) ? live : null;
  // Só a classe de consulta precisa provar a rota, e só pela base: o código do PR não entra.
  if (ev.arquivos && classeDe(ev.arquivos) === 'UI_CONSULTA_EXISTENTE') await fonte('rotasBase', async () => {
    const r = await api.json(`${R}/contents/${ROTAS_ARQUIVO}?ref=${main}`);
    return exigir(r?.encoding === 'base64' && typeof r.content === 'string' && r.content.length > 0, Buffer.from(r.content, 'base64').toString('utf8'));
  });
  // O log do checkout diz qual merge o job testou: SHA completo no fetch, pais no HEAD. Só a primeira ocorrência vale: vem antes de qualquer código do PR.
  if (ev.checks) {
    ev.ci = {};
    const atuais = ultimos(ev.checks);
    await Promise.all(GATES.map(async nome => {
      const c = atuais.get(`${ACTIONS}|${nome}`);
      if (c) await fonte(`log ${nome}`, async () => {
        const texto = await api.texto(`${R}/actions/jobs/${c.id}/logs`);
        const f = /\+([0-9a-f]{40}):refs\/remotes\/pull\/(\d+)\/merge\b/.exec(texto);
        const m = /HEAD is now at ([0-9a-f]{7,40}) Merge ([0-9a-f]{40}) into ([0-9a-f]{40})/.exec(texto);
        ev.ci[nome] = { merge: f && m && Number(f[2]) === numero && f[1].startsWith(m[1]) ? f[1] : null, head: m?.[2] ?? null, base: m?.[3] ?? null, e2e: /\[e2e\] mode=(\w+) /.exec(texto)?.[1] ?? null };
      });
    }));
  }
  const refs = [...new Set([...`${ev.pr.title}\n${ev.pr.body ?? ''}`.matchAll(/(?:depend\w*|ap[óo]s|aguard\w*|requer\w*|bloquead\w* por|blocked by)[^.\n]{0,60}?#(\d+)/gi)].map(x => Number(x[1])))].filter(n => n !== numero);
  ev.dependencias = await Promise.all(refs.map(async n => {
    try { return { n, mesclado: (await api.json(`${R}/pulls/${n}`)).merged === true }; } catch { return { n, mesclado: false }; }
  }));
  await fonte('fim', async () => { const [p, m] = await Promise.all([lerPr(), lerMain()]); return { head: p.head.sha, main: m.commit.sha, merge: p.merge_commit_sha, draft: p.draft, estado: p.state }; });
  return { ev, falhas };
}

// ---------- Decisão ----------
const novosAlertas = ev => ev.alertas.filter(a => !ev.alertasMain.some(b => b.number === a.number));
/** Só vale se o deploy mais recente é o único live e publica a base ou um commit com a mesma árvore da API. */
function apiNaBase({ render: deploys, apiEfetiva }) {
  const [ultimo] = [...(deploys ?? [])].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return ultimo?.status === 'live' && ultimo.commit.id === apiEfetiva && deploys.filter(d => d.status === 'live').length === 1;
}

// ---------- Saúde do monitor em SOMBRA ----------
// Lê o commit que a API informou ao monitor da main. Único efeito: sem leitura válida, MONITOR_SEM_SHA_DE_PRODUCAO é HALT.
// O log só é lido depois de run, job, etapas e workflow conferidos pela API do GitHub. Formato diferente do esperado é INDISPONIVEL.
const MONITOR = '.github/workflows/monitor.yml', MONITOR_BLOB = '24ab37adb0f45cc7310d79867280dcc3e6381044';
const MONITOR_PASSOS = ['Set up job', 'API responde (tolera o serviço acordando)', 'Login alcança o Supabase (401 = no ar; 503 = banco pausado ou fora)', 'PWA publicada', 'Complete job'];
const CURL_SAUDE = 'curl --fail --silent --show-error --retry 4 --retry-delay 15 --retry-all-errors --max-time 60 \\';
const ETAPA_SAUDE = [`##[group]Run ${CURL_SAUDE}`, `\u001b[36;1m${CURL_SAUDE}\u001b[0m`, '\u001b[36;1m  https://hopeos-v1.onrender.com/api/health\u001b[0m', 'shell: /usr/bin/bash -e {0}', '##[endgroup]'];
const negar = codigo => { throw Object.assign(new Error(codigo), { codigo }); };
function lerSaude(texto, passo) {
  const ls = texto.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map(l => /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z) (.*)$/.exec(l) ?? negar('LOG_FORMATO'));
  const grupos = ls.flatMap((l, i) => l[2].startsWith('##[group]Run ') ? [i] : []), [ini, fim] = grupos;
  if (grupos.length !== 3 || ETAPA_SAUDE.some((t, i) => ls[ini + i][2] !== t)) negar('LOG_FORMATO');
  const saida = ls.slice(ini + ETAPA_SAUDE.length, fim);
  if (!saida.length) negar('SAUDE_AUSENTE');
  if (ls.filter(l => l[2].includes('"commit_sha"')).length > 1) negar('SAUDE_DUPLICADA');
  if (saida.length !== 1) negar('LOG_FORMATO');
  const [, impresso, bruto] = saida[0];
  let s; try { s = JSON.parse(bruto); } catch { negar('SAUDE_MALFORMADA'); }
  // Reescrever e comparar recusa chave repetida, campo a mais e ordem diferente.
  if (s?.ok !== true || s.app !== 'HOPE OS V1 API' || bruto !== JSON.stringify({ ok: s.ok, app: s.app, time: s.time, commit_sha: s.commit_sha })) negar('SAUDE_MALFORMADA');
  const hora = Date.parse(s.time), linha = Date.parse(impresso);
  if (Number.isNaN(hora) || new Date(hora).toISOString() !== s.time) negar('SAUDE_MALFORMADA');
  if (!ehSha(s.commit_sha)) negar('SAUDE_SEM_SHA');
  // As etapas vêm em segundos inteiros. A API responde no máximo 60 s (--max-time) antes de a linha sair; 5 s de folga entre relógios.
  if (!(linha >= Date.parse(passo.started_at) && linha < Date.parse(passo.completed_at) + 1000 && hora <= linha + 5000 && hora >= linha - 60_000)) negar('HORARIO_INCOERENTE');
  return { commit: s.commit_sha, hora };
}
async function saudeEmSombra(ev, api, agora) {
  const motivos = new Set(), base = ev.main?.commit?.sha, head = ev.pr?.head?.sha, run = ev.monitor;
  const tentar = async (codigo, f) => { try { return await f(); } catch (e) { motivos.add(e?.codigo ?? codigo); return null; } };
  const doMonitor = x => x?.head_sha === base && x.head_branch === 'main' && passou(x);
  const igual = (m, h) => { if (m !== base) motivos.add('MAIN_MUDOU'); if (h !== head) motivos.add('HEAD_MUDOU'); };
  const ler = async () => {
    if (!base || !head || !ev.fim) negar('FONTE_BASE');
    igual(ev.fim.main, ev.fim.head);
    if (motivos.size) return null;
    if (!Number.isInteger(run?.id) || !Number.isInteger(run.run_attempt) || run.path !== MONITOR || !['schedule', 'workflow_dispatch'].includes(run.event)
      || run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO || !doMonitor(run)) negar('RUN_INVALIDO');
    const [j, w] = await Promise.all([tentar('FONTE_JOB', () => api.json(`${R}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)), tentar('FONTE_WORKFLOW', () => api.json(`${R}/contents/${MONITOR}?ref=${base}`))]);
    // Resposta vazia ou nula também reprova: só o objeto com os três valores exatos passa.
    if (w?.type !== 'file' || w.path !== MONITOR || w.sha !== MONITOR_BLOB) motivos.add('WORKFLOW_DIFERENTE');
    const job = j?.jobs?.[0];
    if (j?.total_count !== 1 || j.jobs?.length !== 1 || !Number.isInteger(job?.id) || job.run_id !== run.id || job.run_attempt !== run.run_attempt || job.name !== 'producao' || !doMonitor(job)
      || job.steps?.length !== MONITOR_PASSOS.length || job.steps.some((p, i) => p.name !== MONITOR_PASSOS[i] || p.number !== i + 1 || !passou(p))) motivos.add('JOB_INVALIDO');
    if (motivos.size) return null;
    const texto = await tentar('FONTE_LOG', () => api.texto(`${R}/actions/jobs/${job.id}/logs`));
    return motivos.size ? null : { ...lerSaude(texto, job.steps[1]), job: job.id };
  };
  const lida = await tentar('LOG_FORMATO', ler);
  const live = ev.render?.find(d => d.status === 'live');
  if (lida) {
    const idade = agora - lida.hora, antes = quando => Date.parse(quando) <= lida.hora;
    if (!await mesmaApi(api, lida.commit, base)) motivos.add('SAUDE_DE_OUTRO_SHA');
    if (!(idade >= 0)) motivos.add('SAUDE_FUTURA'); else if (idade > MONITOR_MAX_MIN * 60_000) motivos.add('SAUDE_VENCIDA');
    if (ev.render && (!apiNaBase(ev) || live?.commit.id !== lida.commit || !antes(live.finishedAt))) motivos.add('DEPLOY_NAO_CONFIRMA');
    if (ev.publicacao?.sha !== base || ev.publicacao.estado !== 'success' || !antes(ev.publicacao.em)) motivos.add('PAGES_NAO_CONFIRMA');
  }
  // Última leitura: a saúde só vale para a main e o PR (head, merge, estado e rascunho) que ainda são os atuais depois de colhidas todas as fontes.
  if (lida) await tentar('FONTE_FIM', async () => {
    const [p, m] = await Promise.all([api.json(`${R}/pulls/${ev.pr.number}`), api.json(`${R}/branches/main`)]);
    exigir(ehSha(p?.head?.sha) && ehSha(m?.commit?.sha), 0); igual(m.commit.sha, p.head.sha);
    for (const [campo, codigo] of [['merge_commit_sha', 'MERGE_MUDOU'], ['state', 'ESTADO_MUDOU'], ['draft', 'DRAFT_MUDOU']]) if (p[campo] !== ev.pr[campo]) motivos.add(codigo);
  });
  if (!lida || motivos.size) return { efeito: 'SO_COMMIT_DA_API', estado: 'INDISPONIVEL', motivos: [...motivos].sort() };
  return { efeito: 'SO_COMMIT_DA_API', estado: 'COMPROVADA', motivos: [], commit_sha: lida.commit, observado_em: new Date(lida.hora).toISOString(), expira_em: new Date(lida.hora + MONITOR_MAX_MIN * 60_000).toISOString(),
    run_id: run.id, job_id: lida.job, deploy: live ? { estado: 'CONFIRMADO', id: live.id } : { estado: 'SEM_FONTE', id: null } };
}
const SEM_GATE = /^(CHECK_|CI_DE_OUTRO_SHA|MERGE_NAO_TESTADO|MERGE_DIVERGENTE|BASE_DIVERGENTE|BRANCH_ATRASADA|E2E_PARCIAL)/, SEM_ALVO = /^(BASE_NAO_VERDE|CD_|MONITOR_)/;
const INSTAVEL = /^(MUDOU_DURANTE_COLETA|ARQUIVOS_INCOMPLETOS|CONVERSA_ABERTA|REVISAO_REPROVA|CERTIFICADO_VENCIDO)$/;
/** O que falta para a classe. O ensaio de volta não tem fonte legível, então consta sempre. */
const ausentes = (ev, halts, independente) => {
  const tem = re => halts.some(h => re.test(h.codigo)), sem = (...ns) => ns.some(n => !(n in ev));
  return [['FONTES', tem(/^FONTE_/)], ['PR_ESTAVEL', tem(INSTAVEL)], ['REVISOR_INDEPENDENTE', !independente], ['GATES_NO_MERGE', tem(SEM_GATE) || sem('checks', 'merge', 'compare') || GATES.some(n => !ev.ci?.[n])], ['ALERTAS', tem(/^ALERTA_/) || sem('alertas', 'alertasMain')],
    ['RECUPERACAO_SEM_ALVO', tem(SEM_ALVO) || sem('checksBase', 'publicacao')], ['RECUPERACAO_NAO_ENSAIADA', true]].filter(([, falta]) => falta).map(([n]) => n);
};
// Fixo no código: nenhuma API prova um ensaio de volta, então nenhum campo de PR ou evidência o declara feito.
const BLOQUEIOS_AUTOMACAO = ['ROLLBACK_NAO_ENSAIADO: não há fonte verificável de reversão ensaiada', 'POLITICA_NAO_ATIVADA: modo sombra'];
// O commit em produção vem do log do monitor (/api/health). Só a saúde COMPROVADA retira o HALT. A falta do Render consta em saude.deploy
// e para o PR de backend em CD_API_DESCONHECIDO. Só os testes passam outra lista; a CLI não.
const bloqueiosDoMonitor = ({ estado, motivos }) => estado !== 'COMPROVADA' ? [['MONITOR_SEM_SHA_DE_PRODUCAO', `o monitor não comprova o commit que a API está servindo: ${motivos.join(', ')}`]] : [];
const canonico = v => Array.isArray(v) ? v.map(canonico) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonico(v[k])])) : v;
export async function avaliarPr(numero, { api = criarApi(), agora = new Date(), bloqueiosDeFonte = null, confirma = null } = {}) {
  const { ev, falhas } = await coletar(numero, api);
  const saude = await saudeEmSombra(ev, api, agora);
  const halts = [], notas = [];
  const halt = (codigo, detalhe = '') => halts.push({ codigo, detalhe: String(detalhe) });
  for (const f of falhas) halt('FONTE_DESCONHECIDA', f);
  for (const [codigo, detalhe] of bloqueiosDeFonte ?? bloqueiosDoMonitor(saude)) halt(codigo, detalhe);
  const { pr, main, merge } = ev;
  const arquivos = (ev.arquivos ?? []).map(f => { const [classe, dominio] = classificarArquivo(f); return { ...f, classe, dominio }; });
  const classe = arquivos.length ? ORDEM[Math.max(...arquivos.map(f => ORDEM.indexOf(f.classe)))] : 'IRREVERSIVEL';
  const alto = ORDEM.indexOf(classe) >= ORDEM.indexOf('ALTO');
  const candidata = avaliarEfeito(arquivos, ev.rotasBase);
  let independente = false;
  const dominios = [...new Set(arquivos.map(f => f.dominio))].sort();

  if (pr?.head?.sha && main?.commit?.sha) {
    const head = pr.head.sha, base = main.commit.sha;
    // 1. Identidade do que seria mesclado
    if (merge) {
      const pais = merge.parents.map(p => p.sha);
      if (pais[0] !== base) halt('BASE_DIVERGENTE', 'o merge calculado não parte da main atual');
      if (merge.sha !== pr.merge_commit_sha || pais.length !== 2 || pais[1] !== head) halt('MERGE_DIVERGENTE', 'o merge calculado não é o deste PR com o head atual');
    }
    if (ev.compare && (ev.compare.behind_by !== 0 || ev.compare.merge_base_commit.sha !== base)) halt('BRANCH_ATRASADA', `${ev.compare.behind_by} commit(s) atrás da main`);
    if (ev.fim && (ev.fim.head !== head || ev.fim.main !== base || ev.fim.merge !== pr.merge_commit_sha || ev.fim.draft !== pr.draft || ev.fim.estado !== pr.state)) halt('MUDOU_DURANTE_COLETA');
    // Reconferência imediatamente antes do merge: os quatro SHAs do certificado lido pelo Owner ainda são os atuais.
    if (confirma && confirma.join() !== [head, base, merge?.sha, merge?.tree?.sha].join()) halt('CERTIFICADO_VENCIDO', 'head, base, merge ou árvore mudou');
    // 2. Estado e dependências
    if (pr.state !== 'open') halt('PR_NAO_ABERTO', pr.state);
    if (pr.draft !== false) halt('PR_DRAFT');
    if (pr.mergeable !== true) halt('CONFLITO_OU_DESCONHECIDO', `mergeable=${pr.mergeable}`);
    if (pr.base?.ref !== 'main') halt('PR_EMPILHADO', pr.base?.ref);
    if (pr.head.repo?.full_name !== REPO) halt('PR_DE_FORK');
    for (const d of ev.dependencias ?? []) if (!d.mesclado) halt('DEPENDENCIA_ABERTA', `#${d.n}`);
    const meus = new Set((ev.commits ?? []).map(c => c.sha));
    for (const o of ev.abertos ?? []) if (o.number !== numero && meus.has(o.head.sha)) halt('CONTEM_PR_ABERTO', `#${o.number}`);
    const texto = `${pr.title}\n${pr.body ?? ''}`;
    if (/n[ãa]o\s+(mescl|fazer\s+merge)|do\s+not\s+merge/i.test(texto) || /^\s*[-*]\s*\[ \]/m.test(texto)) halt('BLOQUEIO_DECLARADO', 'corpo ou título do PR');
    // 3. Gates no SHA
    if (ev.checks) {
      const atuais = ultimos(ev.checks);
      const exigidos = new Set();
      for (const [nome, app] of EXIGIDOS) {
        const c = atuais.get(`${app}|${nome}`); exigidos.add(`${app}|${nome}`);
        if (!c) halt('CHECK_AUSENTE', nome);
        else if (!passou(c)) halt('CHECK_NAO_PASS', `${nome}: ${c.conclusion ?? c.status}`);
      }
      for (const [chave, c] of atuais) if (!exigidos.has(chave) && !passou(c)) {
        if (c.status === 'completed' && ['skipped', 'neutral'].includes(c.conclusion)) notas.push(`${c.name}: ${c.conclusion}, não conta como prova`);
        else halt('CHECK_EXTRA_NAO_PASS', `${c.name}: ${c.conclusion ?? c.status}`);
      }
      for (const [nome, ci] of Object.entries(ev.ci)) {
        if (ci.head !== head || ci.base !== base) halt('CI_DE_OUTRO_SHA', nome);
        // SHA igual implica a mesma árvore, que é a do certificado.
        if (!ci.merge || ci.merge !== merge?.sha) halt('MERGE_NAO_TESTADO', nome);
        if (classe !== 'BAIXO' && nome.startsWith('E2E') && ci.e2e !== 'full') halt('E2E_PARCIAL', `${nome}: ${ci.e2e}`);
      }
    }
    // 4. Revisão, conversas e alertas. Só conta quem tem vínculo com o repositório público.
    const porPessoa = new Map();
    for (const r of [...(ev.reviews ?? [])].sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at))))
      if (['OWNER', 'MEMBER', 'COLLABORATOR'].includes(r.author_association) && r.state !== 'COMMENTED') porPessoa.set(r.user?.login, r);
    const vigentes = [...porPessoa.values()];
    if (vigentes.some(r => r.state === 'CHANGES_REQUESTED')) halt('REVISAO_REPROVA');
    // Independente = pessoa que não abriu o PR nem escreveu ou coassinou commit nele. Autoria desconhecida ou lista cortada impede a prova.
    const autores = [pr.user?.login, ...(ev.commits ?? []).flatMap(c => [c.author?.login, c.committer?.login])].map(l => l?.toLowerCase());
    const coautor = (ev.commits ?? []).some(c => [...String(c.commit?.message ?? '').matchAll(/^co-authored-by:.*$/gim)].some(m => !/<noreply@anthropic\.com>\s*$/i.test(m[0])));
    independente = Boolean(ev.commits) && ev.commits.length === pr.commits && !coautor && autores.every(Boolean)
      && vigentes.some(r => r.state === 'APPROVED' && r.commit_id === head && r.user?.login && r.user.type !== 'Bot' && !autores.includes(r.user.login.toLowerCase()));
    if (!alto && !independente) halt('REVISAO_INDEPENDENTE_AUSENTE');
    const conversas = (ev.conversas ?? []).filter(t => t.resolved !== true).length;
    if (conversas) halt('CONVERSA_ABERTA', conversas);
    for (const a of ev.alertas ?? []) if (!['low', 'medium'].includes(a.rule?.security_severity_level)) halt('ALERTA_ABERTO', `#${a.number}`);
    if (ev.alertas && ev.alertasMain) for (const a of novosAlertas(ev)) halt('ALERTA_NOVO', `#${a.number}`);
    // 5. Produção e ponto de partida. Base verde é pré-condição; não prova que a volta funciona.
    if ('publicacao' in ev && (ev.publicacao?.sha !== base || ev.publicacao?.estado !== 'success')) halt('CD_DESCONHECIDO', 'GitHub Pages não confirma a main atual');
    if (arquivos.some(f => f.nome.startsWith('backend/') && !f.nome.startsWith('backend/tests/')) && !apiNaBase(ev)) halt('CD_API_DESCONHECIDO', 'nenhuma fonte legível confirma a main atual na API em produção');
    if ('monitor' in ev) {
      const idade = (agora - new Date(ev.monitor?.created_at ?? NaN)) / 60_000;
      if (!ev.monitor || !passou(ev.monitor) || !(idade >= 0 && idade <= MONITOR_MAX_MIN)) halt('MONITOR_NAO_PASS', ev.monitor ? `${ev.monitor.conclusion}, há ${Math.round(idade)} min` : 'sem execução');
      // Liga a sondagem à main atual e à publicação da PWA. O commit da API vem da saúde.
      if (ev.monitor && (ev.monitor.head_sha !== base || ev.monitor.head_branch !== 'main' || !(new Date(ev.monitor.created_at) >= new Date(ev.publicacao?.em ?? NaN)))) halt('MONITOR_DE_OUTRO_SHA', 'não rodou na main atual depois da publicação dela');
    }
    if (ev.checksBase) {
      const daBase = ultimos(ev.checksBase);
      const ruins = EXIGIDOS.filter(([n, app]) => { const c = daBase.get(`${app}|${n}`); return !c || !passou(c); }).map(([n]) => n);
      if (ruins.length) halt('BASE_NAO_VERDE', `a main atual não tem verde: ${ruins.join(', ')}`);
    }
    const exigidosMain = main.protection?.required_status_checks;
    if (!main.protected || exigidosMain?.enforcement_level !== 'everyone' || !exigeOs5(exigidosMain)) halt('PROTECAO_INSUFICIENTE', 'a main precisa exigir de todos os 5 gates, com o app de origem');
    const faltas = ev.protecao ? faltasDaProtecao(ev.protecao) : [];
    if (faltas.length) halt('PROTECAO_INSUFICIENTE', `falta provar: ${faltas.join('; ')}`);
    // 6. O próprio gate precisa ser o da main, não o da branch avaliada
    if ('gateMain' in ev && ev.gateMain !== GATE_BLOB) halt('GATE_FORA_DA_MAIN');
    // 7. Conteúdo
    if (ev.arquivos && ev.arquivos.filter(f => !f.origemDeRename).length !== pr.changed_files) halt('ARQUIVOS_INCOMPLETOS');
    for (const f of arquivos) {
      if (PROIBIDO.test(f.nome) || SEGREDO.test(linhas(f.patch ?? '', '+').join('\n'))) halt('CONTEUDO_PROIBIDO', f.nome);
      if (f.patch === undefined && ORDEM.indexOf(f.classe) < ORDEM.indexOf('ALTO')) halt('PATCH_AUSENTE', f.nome);
      if (/^supabase\/migrations\//.test(f.nome) && f.status !== 'added') halt('MIGRATION_PUBLICADA_ALTERADA', f.nome);
    }
  }
  if (candidata && halts.some(h => ['ARQUIVOS_INCOMPLETOS', 'MUDOU_DURANTE_COLETA'].includes(h.codigo))) { candidata.situacao = 'REPROVADA'; candidata.reprovas.push('DIFF_INCOMPLETO: a lista de arquivos não é confiável'); }
  const decisao = halts.length ? 'HALT' : alto ? 'REQUIRES_OWNER' : 'PASS_CANDIDATE';
  return {
    modo: 'SOMBRA', autoriza_release: false, pr: numero, decisao, classe, exige_owner: alto, dominios,
    automacao_permitida: false, bloqueios_automacao: BLOQUEIOS_AUTOMACAO,
    candidata: candidata && { ...candidata, evidencias_ausentes: ausentes(ev, halts, independente) },
    alertas: ev.alertas && ev.alertasMain ? { novos: novosAlertas(ev).length, legados: ev.alertas.length - novosAlertas(ev).length } : null,
    saude_sombra: saude,
    halts, notas, provas_exigidas: [...new Set(dominios.flatMap(d => PROVAS[d] ?? []))],
    certificado: {
      head_sha: pr?.head?.sha ?? null, base_sha: main?.commit?.sha ?? null, merge_sha: merge?.sha ?? null, merge_tree: merge?.tree?.sha ?? null,
      gate_blob: GATE_BLOB, saude,
      checks: [...ultimos(ev.checks ?? []).values()].map(c => ({ id: c.id, app: c.app?.slug, nome: c.name, resultado: c.conclusion ?? c.status })),
      emitido_em: agora.toISOString(), evidencia_sha256: createHash('sha256').update(JSON.stringify(canonico({ ev, saude, falhas: [...falhas].sort() }))).digest('hex')
    }
  };
}

export async function executar(args, dependencias) {
  const confirma = args.length === 4 && args[2] === '--confirma' && /^[0-9a-f]{40}(:[0-9a-f]{40}){3}$/.test(args[3]) ? args[3].split(':') : null;
  if ((args.length !== 2 && !confirma) || args[0] !== '--pr' || !/^[1-9]\d{0,6}$/.test(args[1])) return { exit: 2, saida: 'Uso: node scripts/cd-risk-gate.mjs --pr <número> [--confirma <head>:<base>:<merge>:<árvore>]' };
  const r = await avaliarPr(Number(args[1]), { ...dependencias, confirma });
  return { exit: { PASS_CANDIDATE: 0, HALT: 1, REQUIRES_OWNER: 4 }[r.decisao], saida: JSON.stringify(r, null, 2) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await executar(process.argv.slice(2)).catch(() => ({ exit: 1, saida: '{"modo":"SOMBRA","decisao":"HALT","halts":[{"codigo":"FALHA_INTERNA"}]}' }));
  (r.exit === 2 ? console.error : console.log)(r.saida);
  process.exitCode = r.exit;
}
