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
  /^pulls\?[\w=&]+$/, /^git\/commits\/[0-9a-f]{40}$/, /^compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}$/, /^commits\/[0-9a-f]{40}\/check-runs\?[\w=&]+$/,
  /^actions\/jobs\/\d+\/logs$/, /^actions\/workflows\/monitor\.yml\/runs\?[\w=&]+$/, /^code-scanning\/alerts\?[\w=&/]+$/,
  /^deployments\?[\w=&-]+$/, /^deployments\/\d+\/statuses\?[\w=&]+$/, /^contents\/scripts\/cd-risk-gate\.mjs\?ref=main$/];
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
  [/^(apps\/business\/)?js\/ui\/(tema|toast|graficoComposicao|painelRitmo|painelPeriodo|painelPreferencias|components\/dateCalendar)\.js$/, 'MEDIO', 'UI'],
  [/auth|sess|login|permiss|rbac|tenant|context-storage|security|middleware/i, 'ALTO', 'AUTH'],
  [/caixa|checkout|comand|comiss|financ|finance|ledger|cotaParte|margem|estorno|pagamento|pagar|ganho|assinat|assinante|plano|carteira|meta|dinheiro|preco|gorjeta/i, 'ALTO', 'FINANCEIRO'],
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
      { nome: f.filename, status: f.status, patch: f.patch },
      ...(f.previous_filename ? [{ nome: f.previous_filename, status: 'removed', patch: f.patch ?? '', origemDeRename: true }] : [])])),
    fonte('commits', async () => { const l = await lista(`pulls/${numero}/commits`); return exigir(l.some(c => c.sha === head), l); }),
    fonte('reviews', () => lista(`pulls/${numero}/reviews`)),
    fonte('conversas', async () => { const t = await api.json(`${R}/pulls/${numero}/ccr/review_threads`); if (!Array.isArray(t)) throw new Error('formato'); return t; }),
    fonte('abertos', async () => { const l = await lista('pulls?state=open'); return exigir(ev.pr.state !== 'open' || l.some(o => o.number === numero), l); }),
    fonte('alertas', () => lista(`code-scanning/alerts?state=open&ref=refs/pull/${numero}/merge`)),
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
  await fonte('fim', async () => { const [p, m] = await Promise.all([lerPr(), lerMain()]); return { head: p.head.sha, main: m.commit.sha, draft: p.draft, estado: p.state }; });
  return { ev, falhas };
}

// ---------- Decisão ----------
// Fixo no código: nenhuma API prova um ensaio de volta, então nenhum campo de PR ou evidência o declara feito.
const BLOQUEIOS_AUTOMACAO = ['ROLLBACK_NAO_ENSAIADO: não há fonte verificável de reversão ensaiada', 'POLITICA_NAO_ATIVADA: modo sombra'];
// Fato conferido em 2026-12-24: monitor.yml só testa se API, login e PWA respondem; /api/health não traz commit, e o head_sha do run é o do workflow.
// Fica fixo até existir uma fonte real. Só os testes passam outra lista; a CLI não.
const BLOQUEIOS_DE_FONTE = [['MONITOR_SEM_SHA_DE_PRODUCAO', 'o monitor não informa o commit que a API está servindo']];
const canonico = v => Array.isArray(v) ? v.map(canonico) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonico(v[k])])) : v;
export async function avaliarPr(numero, { api = criarApi(), agora = new Date(), bloqueiosDeFonte = BLOQUEIOS_DE_FONTE } = {}) {
  const { ev, falhas } = await coletar(numero, api);
  const halts = [], notas = [];
  const halt = (codigo, detalhe = '') => halts.push({ codigo, detalhe: String(detalhe) });
  for (const f of falhas) halt('FONTE_DESCONHECIDA', f);
  for (const [codigo, detalhe] of bloqueiosDeFonte) halt(codigo, detalhe);
  const { pr, main, merge } = ev;
  const arquivos = (ev.arquivos ?? []).map(f => { const [classe, dominio] = classificarArquivo(f); return { ...f, classe, dominio }; });
  const classe = arquivos.length ? ORDEM[Math.max(...arquivos.map(f => ORDEM.indexOf(f.classe)))] : 'IRREVERSIVEL';
  const alto = ORDEM.indexOf(classe) >= ORDEM.indexOf('ALTO');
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
    if (ev.fim && (ev.fim.head !== head || ev.fim.main !== base || ev.fim.draft !== pr.draft || ev.fim.estado !== pr.state)) halt('MUDOU_DURANTE_COLETA');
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
    if (!alto && !vigentes.some(r => r.state === 'APPROVED' && r.commit_id === head && r.user?.login && pr.user?.login && r.user.login !== pr.user.login)) halt('REVISAO_INDEPENDENTE_AUSENTE');
    const conversas = (ev.conversas ?? []).filter(t => t.resolved !== true).length;
    if (conversas) halt('CONVERSA_ABERTA', conversas);
    for (const a of ev.alertas ?? []) if (!['low', 'medium'].includes(a.rule?.security_severity_level)) halt('ALERTA_ABERTO', `#${a.number}`);
    // 5. Produção e ponto de partida. Base verde é pré-condição; não prova que a volta funciona.
    if ('publicacao' in ev && (ev.publicacao?.sha !== base || ev.publicacao?.estado !== 'success')) halt('CD_DESCONHECIDO', 'GitHub Pages não confirma a main atual');
    if (arquivos.some(f => f.nome.startsWith('backend/') && !f.nome.startsWith('backend/tests/'))) halt('CD_API_DESCONHECIDO', 'nenhuma fonte legível informa o commit da API em produção');
    if ('monitor' in ev) {
      const idade = (agora - new Date(ev.monitor?.created_at ?? NaN)) / 60_000;
      if (!ev.monitor || !passou(ev.monitor) || !(idade >= 0 && idade <= MONITOR_MAX_MIN)) halt('MONITOR_NAO_PASS', ev.monitor ? `${ev.monitor.conclusion}, há ${Math.round(idade)} min` : 'sem execução');
      // Liga a sondagem à main atual e à publicação da PWA. O commit da API segue sem fonte (BLOQUEIOS_DE_FONTE).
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
  const decisao = halts.length ? 'HALT' : alto ? 'REQUIRES_OWNER' : 'PASS_CANDIDATE';
  return {
    modo: 'SOMBRA', autoriza_release: false, pr: numero, decisao, classe, exige_owner: alto, dominios,
    automacao_permitida: false, bloqueios_automacao: BLOQUEIOS_AUTOMACAO,
    halts, notas, provas_exigidas: [...new Set(dominios.flatMap(d => PROVAS[d] ?? []))],
    certificado: {
      head_sha: pr?.head?.sha ?? null, base_sha: main?.commit?.sha ?? null, merge_sha: merge?.sha ?? null, merge_tree: merge?.tree?.sha ?? null,
      gate_blob: GATE_BLOB,
      checks: [...ultimos(ev.checks ?? []).values()].map(c => ({ id: c.id, app: c.app?.slug, nome: c.name, resultado: c.conclusion ?? c.status })),
      emitido_em: agora.toISOString(), evidencia_sha256: createHash('sha256').update(JSON.stringify(canonico({ ev, falhas: [...falhas].sort() }))).digest('hex')
    }
  };
}

export async function executar(args, dependencias) {
  if (args.length !== 2 || args[0] !== '--pr' || !/^[1-9]\d{0,6}$/.test(args[1])) return { exit: 2, saida: 'Uso: node scripts/cd-risk-gate.mjs --pr <número>' };
  const r = await avaliarPr(Number(args[1]), dependencias);
  return { exit: { PASS_CANDIDATE: 0, HALT: 1, REQUIRES_OWNER: 4 }[r.decisao], saida: JSON.stringify(r, null, 2) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await executar(process.argv.slice(2)).catch(() => ({ exit: 1, saida: '{"modo":"SOMBRA","decisao":"HALT","halts":[{"codigo":"FALHA_INTERNA"}]}' }));
  (r.exit === 2 ? console.error : console.log)(r.saida);
  process.exitCode = r.exit;
}
