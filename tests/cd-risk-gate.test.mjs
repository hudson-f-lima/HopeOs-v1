// Gate de risco em SOMBRA (docs/planning/CD_GATE_RISCO_DRAFT.md). API do GitHub simulada na borda HTTP:
// coleta e decisão são o código real. Cada controle negativo parte de um PR elegível e estraga UMA evidência.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { REPO, avaliarPr, criarApi, executar } from '../scripts/cd-risk-gate.mjs';

const sha = c => c.repeat(40);
const [HEAD, MAIN, MERGE, VELHO] = ['a', 'b', 'c', 'd'].map(sha);
const R = `repos/${REPO}`;
const AGORA = new Date('2026-12-23T12:00:00Z');
const fonteGate = readFileSync(new URL('../scripts/cd-risk-gate.mjs', import.meta.url));
const blob = b => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const ACTIONS = ['Gates offline (sem Supabase)', 'Migrations + gates SQL (Postgres 16)', 'Integração Financeira (Postgres 17)',
  'CodeQL (JavaScript)', ...[1, 2, 3, 4].map(n => `E2E da PWA (shard ${n}/4)`), 'E2E da PWA (Playwright + CSP do render.yaml)'];
const check = (id, name, slug = 'github-actions', extra = {}) => ({ id, name, app: { slug }, status: 'completed', conclusion: 'success',
  started_at: '2026-12-23T11:00:00Z', head_sha: HEAD, ...extra });
// Formato real do actions/checkout: o fetch traz o SHA completo do merge antes de qualquer código do PR.
const log = (head = HEAD, base = MAIN, modo = 'surgical', merge = MERGE, pr = 7) =>
  `2026-12-23T11:00:00.0Z [command]/usr/bin/git fetch --depth=1 origin +${merge}:refs/remotes/pull/${pr}/merge\n2026-12-23T11:00:01.0Z HEAD is now at ${merge.slice(0, 7)} Merge ${head} into ${base}\n2026-12-23T11:00:02.0Z   E2E_MODE: surgical\n2026-12-23T11:00:03.0Z [e2e] mode=${modo} shard=1/4 (22/88 suites)\n`;
const arquivo = (filename, extra = {}) => ({ filename, status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n a\n+linha', ...extra });
const revisao = (extra = {}) => ({ id: 1, user: { login: 'revisora' }, author_association: 'COLLABORATOR', state: 'APPROVED', commit_id: HEAD, submitted_at: '2026-12-23T11:30:00Z', ...extra });

// Nome e app reais: 15368 = GitHub Actions, 57789 = resultado do CodeQL (não o job).
const protegidos = () => [...[0, 1, 8, 2].map(i => ({ context: ACTIONS[i], app_id: 15368 })), { context: 'CodeQL', app_id: 57789 }];
/** GET /branches/main/protection, pelo esquema da documentação do GitHub. O payload real ainda responde 403. */
const protecaoCompleta = () => ({ required_status_checks: { strict: true, contexts: protegidos().map(c => c.context), checks: protegidos() }, enforce_admins: { enabled: true },
  required_pull_request_reviews: { required_approving_review_count: 0, bypass_pull_request_allowances: { users: [], teams: [], apps: [] } },
  allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false } });
/** Mundo mínimo elegível: só documentação, tudo verde e vinculado aos três SHAs. */
function mundo() {
  const m = {
    pr: { number: 7, state: 'open', merged: false, draft: false, mergeable: true, merge_commit_sha: MERGE, changed_files: 1, commits: 1, title: 'docs: guia',
      body: 'Ajusta o guia.', user: { login: 'autora' }, base: { ref: 'main', sha: MAIN, repo: { full_name: REPO } }, head: { ref: 'x', sha: HEAD, repo: { full_name: REPO } } },
    main: { commit: { sha: MAIN }, protected: true, protection: { enabled: true, required_status_checks: { enforcement_level: 'everyone', checks: protegidos() } } },
    protecao: protecaoCompleta(),
    merge: { sha: MERGE, tree: { sha: sha('e') }, parents: [{ sha: MAIN }, { sha: HEAD }] },
    compare: { behind_by: 0, merge_base_commit: { sha: MAIN } }, files: [arquivo('docs/GUIA.md')], commits: [{ sha: HEAD, author: { login: 'autora' }, committer: { login: 'autora' } }], abertos: [{ number: 7, head: { sha: HEAD } }],
    checks: [...ACTIONS.map((n, i) => check(i + 1, n)), check(20, 'CodeQL', 'github-advanced-security')],
    logs: {}, reviews: [revisao()], threads: [], alertas: [], alertasMain: [], outros: {},
    baseChecks: [...ACTIONS.map((n, i) => check(i + 101, n, 'github-actions', { head_sha: MAIN })), check(120, 'CodeQL', 'github-advanced-security', { head_sha: MAIN })],
    deployments: [{ id: 5, sha: MAIN, environment: 'github-pages' }], deployStatus: [{ state: 'success', created_at: '2026-12-23T10:00:00Z' }],
    monitor: { workflow_runs: [{ status: 'completed', conclusion: 'success', created_at: '2026-12-23T11:40:00Z', head_sha: MAIN, head_branch: 'main', event: 'schedule' }] },
    gate: { sha: blob(fonteGate) }, falha: {}, chamadas: [], aoFinal: null
  };
  for (let i = 1; i <= 8; i++) m.logs[i] = log();
  return m;
}
function apiDe(m) {
  let leiturasPr = 0;
  const responder = caminho => {
    m.chamadas.push(caminho);
    for (const [trecho, erro] of Object.entries(m.falha)) if (caminho.includes(trecho)) throw new Error(erro);
    const [p, q = ''] = caminho.slice(R.length + 1).split('?');
    const pagina = Number(new URLSearchParams(q).get('page') ?? 1);
    const fatia = l => l.slice((pagina - 1) * 100, pagina * 100);
    if (p === 'pulls/7') { if (++leiturasPr > 1 && m.aoFinal) m.aoFinal(m); return structuredClone(m.pr); }
    if (p === 'branches/main') return structuredClone(m.main);
    if (p === 'branches/main/protection') return structuredClone(m.protecao);
    if (p === `git/commits/${MERGE}`) return m.merge;
    if (p.startsWith('git/commits/') && m.commitsGit && p.slice(12) in m.commitsGit) return structuredClone(m.commitsGit[p.slice(12)]);
    if (p.startsWith('git/trees/') && m.arvores?.[p.slice(10)]) return structuredClone(m.arvores[p.slice(10)]);
    if (p.startsWith('compare/')) return m.compare;
    if (p === 'pulls/7/files') return fatia(m.files);
    if (p === 'pulls/7/commits') return fatia(m.commits);
    if (p === 'pulls/7/reviews') return fatia(m.reviews);
    if (p === 'pulls/7/ccr/review_threads') return m.threads;
    if (p === 'pulls') return fatia(m.abertos);
    if (p === `commits/${HEAD}/check-runs`) return { total_count: m.totalChecks ?? m.checks.length, check_runs: fatia(m.checks) };
    if (p === `commits/${MAIN}/check-runs`) return { total_count: m.baseChecks.length, check_runs: fatia(m.baseChecks) };
    if (p === 'code-scanning/alerts') return fatia(q.includes('refs/heads/main') ? m.alertasMain : m.alertas);
    if (p === 'deployments') return m.deployments;
    if (p === 'deployments/5/statuses') return m.deployStatus;
    if (p === 'actions/workflows/monitor.yml/runs') return m.monitor;
    if (p === 'contents/scripts/cd-risk-gate.mjs') return m.gate;
    if (p === 'contents/.github/workflows/monitor.yml') return m.fluxo;
    if (p === 'actions/runs/9000/attempts/1/jobs') return structuredClone(m.jobs);
    const job = /^actions\/jobs\/(\d+)\/logs$/.exec(p); if (job) return m.logs[job[1]] ?? '';
    const outro = /^pulls\/(\d+)$/.exec(p); if (outro && m.outros[outro[1]]) return m.outros[outro[1]];
    throw new Error('HTTP 404');
  };
  return { json: async c => responder(c), texto: async c => responder(c), ...(m.render ? { render: async () => structuredClone(m.render) } : {}) };
}
// O bloqueio do monitor (sem SHA de produção) fica fora só aqui, para exercitar as demais regras. A CLI não tem essa opção.
const deps = (api, extra = {}) => ({ api, agora: AGORA, bloqueiosDeFonte: [], ...extra });
const avaliar = m => avaliarPr(7, deps(apiDe(m)));
const codigos = r => r.halts.map(h => h.codigo);
const e2eCompleto = m => { for (let i = 5; i <= 8; i++) m.logs[i] = log(HEAD, MAIN, 'full'); };
const ui = m => { m.files = [arquivo('apps/business/css/app.css')]; e2eCompleto(m); };
const comArquivos = (m, ...fs) => { m.files = fs; m.pr.changed_files = fs.length; };

test('documentação com evidência completa é PASS_CANDIDATE, nunca autorização de release', async () => {
  const r = await avaliar(mundo());
  assert.deepEqual(r.halts, []);
  assert.equal(r.decisao, 'PASS_CANDIDATE'); assert.equal(r.classe, 'BAIXO');
  assert.equal(r.modo, 'SOMBRA'); assert.equal(r.autoriza_release, false);
  assert.deepEqual([r.certificado.head_sha, r.certificado.base_sha, r.certificado.merge_sha, r.certificado.merge_tree], [HEAD, MAIN, MERGE, sha('e')]);
  assert.match(r.certificado.evidencia_sha256, /^[0-9a-f]{64}$/);
});
test('médio elegível: UI de baixo impacto com E2E completo e revisão independente no head', async () => {
  const m = mundo(); ui(m); const r = await avaliar(m);
  assert.deepEqual(r.halts, []); assert.equal(r.decisao, 'PASS_CANDIDATE'); assert.equal(r.classe, 'MEDIO');
});
test('certificado muda quando a evidência muda e é igual para a mesma evidência', async () => {
  const a = await avaliar(mundo()), b = await avaliar(mundo()); assert.equal(a.certificado.evidencia_sha256, b.certificado.evidencia_sha256);
  // A ordem de chegada das respostas da rede não pode mudar o certificado.
  const base = apiDe(mundo()); let n = 0; const atraso = f => async c => { await new Promise(ok => setTimeout(ok, 40 - (n++ % 20) * 2)); return f(c); };
  const lento = await avaliarPr(7, deps({ json: atraso(base.json), texto: atraso(base.texto) }));
  assert.equal(lento.certificado.evidencia_sha256, a.certificado.evidencia_sha256);
  const m = mundo(); m.checks[0].id = 999; m.logs[999] = log();
  assert.notEqual((await avaliar(m)).certificado.evidencia_sha256, a.certificado.evidencia_sha256);
});

const troca = (nome, extra) => m => Object.assign(m.checks.find(c => c.name === nome), extra);
const negativos = {
  // identidade: head, base e merge
  'main avançou depois do CI': ['BASE_DIVERGENTE', m => { m.main.commit.sha = VELHO; }],
  'merge SHA com head antigo': ['MERGE_DIVERGENTE', m => { m.merge.parents[1].sha = VELHO; }],
  'branch atrás da main': ['BRANCH_ATRASADA', m => { m.compare.behind_by = 1; }],
  'CI rodou sobre outra base': ['CI_DE_OUTRO_SHA', m => { m.logs[1] = log(HEAD, VELHO); }],
  'CI rodou sobre outro head': ['CI_DE_OUTRO_SHA', m => { m.logs[2] = log(VELHO, MAIN); }],
  'log sem commit testado': ['CI_DE_OUTRO_SHA', m => { m.logs[3] = 'tudo verde'; }],
  'linha forjada depois da original não vale': ['CI_DE_OUTRO_SHA', m => { m.logs[1] = log(HEAD, VELHO) + log(); }],
  'head trocado durante a coleta': ['MUDOU_DURANTE_COLETA', m => { m.aoFinal = x => { x.pr.head.sha = VELHO; }; }],
  'merge calculado é outro commit': ['MERGE_DIVERGENTE', m => { m.merge.sha = VELHO; }],
  'merge vazio': ['FONTE_DESCONHECIDA', m => { m.merge = null; }],
  'merge sem árvore': ['FONTE_DESCONHECIDA', m => { delete m.merge.tree; }],
  'merge com árvore malformada': ['FONTE_DESCONHECIDA', m => { m.merge.tree.sha = 'abc'; }],
  'merge sem pais': ['FONTE_DESCONHECIDA', m => { delete m.merge.parents; }],
  'merge com terceiro pai': ['MERGE_DIVERGENTE', m => { m.merge.parents.push({ sha: VELHO }); }],
  'comparação vazia': ['FONTE_DESCONHECIDA', m => { m.compare = null; }],
  'comparação sem behind_by': ['FONTE_DESCONHECIDA', m => { delete m.compare.behind_by; }],
  'behind_by em texto': ['FONTE_DESCONHECIDA', m => { m.compare.behind_by = '0'; }],
  'comparação com outra base': ['BRANCH_ATRASADA', m => { m.compare.merge_base_commit.sha = VELHO; }],
  'SHA do head malformado': ['FONTE_DESCONHECIDA', m => { m.pr.head.sha = 'HEAD'; }],
  'checks de outro SHA': ['FONTE_DESCONHECIDA', m => { m.checks[0].head_sha = VELHO; }],
  'commits do PR sem o head': ['FONTE_DESCONHECIDA', m => { m.commits = []; }],
  'lista de PRs abertos sem este PR': ['FONTE_DESCONHECIDA', m => { m.abertos = []; }],
  // estado do PR e dependências
  'draft': ['PR_DRAFT', m => { m.pr.draft = true; }],
  'fechado': ['PR_NAO_ABERTO', m => { m.pr.state = 'closed'; }],
  'conflito': ['CONFLITO_OU_DESCONHECIDO', m => { m.pr.mergeable = false; }],
  'mergeable ainda não calculado': ['CONFLITO_OU_DESCONHECIDO', m => { m.pr.mergeable = null; }],
  'PR empilhado em outra branch': ['PR_EMPILHADO', m => { m.pr.base.ref = 'feat/outra'; }],
  'PR de fork': ['PR_DE_FORK', m => { m.pr.head.repo.full_name = 'terceiro/HopeOs-v1'; }],
  'dependência declarada e aberta': ['DEPENDENCIA_ABERTA', m => { m.pr.body = 'Depende do #8.'; m.outros[8] = { number: 8, merged: false }; }],
  'dependência declarada inexistente': ['DEPENDENCIA_ABERTA', m => { m.pr.body = 'Depende do #9.'; }],
  'contém commit de outro PR aberto': ['CONTEM_PR_ABERTO', m => { m.commits.unshift({ sha: VELHO }); m.abertos.push({ number: 8, head: { sha: VELHO } }); }],
  'bloqueio em aberto no corpo': ['BLOQUEIO_DECLARADO', m => { m.pr.body = '- [ ] Pré-checagem em produção'; }],
  'título pede para não mesclar': ['BLOQUEIO_DECLARADO', m => { m.pr.title = '[NÃO MESCLAR] docs'; }],
  // gates: erro, pendente, skip, ausente e desconhecido não são PASS
  'gate vermelho': ['CHECK_NAO_PASS', troca(ACTIONS[0], { conclusion: 'failure' })],
  'gate skipped': ['CHECK_NAO_PASS', troca(ACTIONS[1], { conclusion: 'skipped' })],
  'gate neutral': ['CHECK_NAO_PASS', troca(ACTIONS[2], { conclusion: 'neutral' })],
  'gate cancelado': ['CHECK_NAO_PASS', troca(ACTIONS[4], { conclusion: 'cancelled' })],
  'gate pendente': ['CHECK_NAO_PASS', troca(ACTIONS[8], { status: 'in_progress', conclusion: null })],
  'conclusão desconhecida': ['CHECK_NAO_PASS', troca(ACTIONS[0], { conclusion: 'stale' })],
  'gate ausente': ['CHECK_AUSENTE', m => { m.checks = m.checks.filter(c => c.name !== ACTIONS[2]); }],
  'mesmo nome publicado por outro app': ['CHECK_AUSENTE', troca(ACTIONS[0], { app: { slug: 'app-qualquer' } })],
  'scanner falso verde: job passa, resultado reprova': ['CHECK_NAO_PASS', troca('CodeQL', { conclusion: 'failure' })],
  'scanner sem resultado publicado': ['CHECK_AUSENTE', m => { m.checks = m.checks.filter(c => c.name !== 'CodeQL'); }],
  'reexecução vermelha depois do verde': ['CHECK_NAO_PASS', m => { m.checks.push(check(50, ACTIONS[8], 'github-actions', { conclusion: 'failure', started_at: '2026-12-23T11:30:00Z' })); }],
  'check extra falhando': ['CHECK_EXTRA_NAO_PASS', m => { m.checks.push(check(60, 'Outro gate', 'outro', { conclusion: 'failure' })); }],
  'check extra pendente': ['CHECK_EXTRA_NAO_PASS', m => { m.checks.push(check(60, 'Outro gate', 'outro', { status: 'queued', conclusion: null })); }],
  'lista de checks truncada': ['FONTE_DESCONHECIDA', m => { m.totalChecks = 40; }],
  // revisão, conversas e alertas
  'mudanças pedidas': ['REVISAO_REPROVA', m => { m.reviews = [revisao({ state: 'CHANGES_REQUESTED', commit_id: VELHO })]; }],
  'conversa aberta': ['CONVERSA_ABERTA', m => { m.threads = [{ resolved: false, path: 'x' }]; }],
  'alerta alto aberto': ['ALERTA_ABERTO', m => { m.alertas = [{ number: 228, rule: { id: 'js/x', security_severity_level: 'high' } }]; }],
  // revisão independente no head: vale para baixo e médio
  'baixo sem revisão': ['REVISAO_INDEPENDENTE_AUSENTE', m => { m.reviews = []; }],
  'baixo com revisão de SHA antigo': ['REVISAO_INDEPENDENTE_AUSENTE', m => { m.reviews = [revisao({ commit_id: VELHO })]; }],
  'baixo aprovado pelo próprio executor': ['REVISAO_INDEPENDENTE_AUSENTE', m => { m.reviews = [revisao({ user: { login: 'autora' } })]; }],
  'baixo aprovado por conta não identificada': ['REVISAO_INDEPENDENTE_AUSENTE', m => { m.reviews = [revisao({ user: null })]; }],
  'médio sem revisão': ['REVISAO_INDEPENDENTE_AUSENTE', m => { ui(m); m.reviews = []; }],
  'médio com revisão de SHA antigo': ['REVISAO_INDEPENDENTE_AUSENTE', m => { ui(m); m.reviews = [revisao({ commit_id: VELHO })]; }],
  'médio aprovado pelo próprio executor': ['REVISAO_INDEPENDENTE_AUSENTE', m => { ui(m); m.reviews = [revisao({ user: { login: 'autora' } })]; }],
  'médio aprovado por conta sem vínculo (repo público)': ['REVISAO_INDEPENDENTE_AUSENTE', m => { ui(m); m.reviews = [revisao({ author_association: 'NONE' })]; }],
  'médio com aprovação dispensada': ['REVISAO_INDEPENDENTE_AUSENTE', m => { ui(m); m.reviews.push(revisao({ id: 2, state: 'DISMISSED', submitted_at: '2026-12-23T11:40:00Z' })); }],
  'médio com E2E cirúrgico': ['E2E_PARCIAL', m => { ui(m); m.logs[6] = log(); }],
  'E2E sem modo efetivo no log': ['E2E_PARCIAL', m => { ui(m); m.logs[6] = m.logs[6].replace('[e2e] mode=full', '') + 'E2E_MODE: full'; }],
  // produção, reversão e o próprio gate
  'publicação da main desconhecida': ['CD_DESCONHECIDO', m => { m.deployments = []; }],
  'publicação de outro SHA': ['CD_DESCONHECIDO', m => { m.deployments[0].sha = VELHO; }],
  'publicação falhou': ['CD_DESCONHECIDO', m => { m.deployStatus = [{ state: 'failure', created_at: '2026-12-23T10:00:00Z' }]; }],
  'backend sem fonte do commit publicado': ['CD_API_DESCONHECIDO', m => comArquivos(m, arquivo('backend/src/app.js'))],
  'monitor vermelho': ['MONITOR_NAO_PASS', m => { m.monitor.workflow_runs[0].conclusion = 'failure'; }],
  'monitor antigo': ['MONITOR_NAO_PASS', m => { m.monitor.workflow_runs[0].created_at = '2026-12-23T07:48:00Z'; }],
  'monitor nunca rodou': ['MONITOR_NAO_PASS', m => { m.monitor.workflow_runs = []; }],
  'base vermelha': ['BASE_NAO_VERDE', m => { m.baseChecks[0].conclusion = 'failure'; }],
  'base sem gates': ['BASE_NAO_VERDE', m => { m.baseChecks = []; }],
  // RED-02: base com CodeQL, proteção completa, merge exato e monitor ligado ao SHA
  'RED-02 base com CodeQL vermelho': ['BASE_NAO_VERDE', m => { m.baseChecks.at(-1).conclusion = 'failure'; }],
  'RED-02 base sem resultado do CodeQL (só o job)': ['BASE_NAO_VERDE', m => { m.baseChecks.pop(); }],
  'RED-02 base com CodeQL publicado por outro app': ['BASE_NAO_VERDE', m => { m.baseChecks.at(-1).app.slug = 'github-actions'; }],
  'RED-02 proteção sem strict': ['PROTECAO_INSUFICIENTE', m => { m.protecao.required_status_checks.strict = false; }],
  'RED-02 proteção com strict ausente': ['PROTECAO_INSUFICIENTE', m => { delete m.protecao.required_status_checks.strict; }],
  'RED-02 administradores fora da regra': ['PROTECAO_INSUFICIENTE', m => { m.protecao.enforce_admins.enabled = false; }],
  'RED-02 enforce_admins ausente': ['PROTECAO_INSUFICIENTE', m => { delete m.protecao.enforce_admins; }],
  'RED-02 PR não obrigatório': ['PROTECAO_INSUFICIENTE', m => { delete m.protecao.required_pull_request_reviews; }],
  'RED-02 pessoa com bypass de PR': ['PROTECAO_INSUFICIENTE', m => { m.protecao.required_pull_request_reviews.bypass_pull_request_allowances.users.push({ login: 'x' }); }],
  'RED-02 app com bypass de PR': ['PROTECAO_INSUFICIENTE', m => { m.protecao.required_pull_request_reviews.bypass_pull_request_allowances.apps.push({ slug: 'x' }); }],
  'RED-02 bypass não informado': ['PROTECAO_INSUFICIENTE', m => { delete m.protecao.required_pull_request_reviews.bypass_pull_request_allowances; }],
  'RED-02 force push permitido': ['PROTECAO_INSUFICIENTE', m => { m.protecao.allow_force_pushes.enabled = true; }],
  'RED-02 exclusão permitida': ['PROTECAO_INSUFICIENTE', m => { m.protecao.allow_deletions.enabled = true; }],
  'RED-02 proteção detalhada sem um dos gates': ['PROTECAO_INSUFICIENTE', m => { m.protecao.required_status_checks.checks.pop(); }],
  'RED-02 proteção detalhada vazia': ['FONTE_DESCONHECIDA', m => { m.protecao = null; }],
  'RED-02 CI testou outro merge com os mesmos pais': ['MERGE_NAO_TESTADO', m => { m.logs[1] = log(HEAD, MAIN, 'surgical', VELHO); }],
  'RED-02 log sem o SHA completo do merge': ['MERGE_NAO_TESTADO', m => { m.logs[2] = m.logs[2].split('\n').slice(1).join('\n'); }],
  'RED-02 merge de outro PR no log': ['MERGE_NAO_TESTADO', m => { m.logs[3] = log(HEAD, MAIN, 'surgical', MERGE, 8); }],
  'RED-02 merge forjado depois do original': ['MERGE_NAO_TESTADO', m => { m.logs[4] = log(HEAD, MAIN, 'surgical', VELHO) + log(); }],
  'RED-02 fetch e checkout divergentes': ['MERGE_NAO_TESTADO', m => { m.logs[1] = m.logs[1].replace('at ccccccc', 'at ddddddd'); }],
  'RED-02 monitor de outro SHA': ['MONITOR_DE_OUTRO_SHA', m => { m.monitor.workflow_runs[0].head_sha = VELHO; }],
  'RED-02 monitor sem SHA': ['MONITOR_DE_OUTRO_SHA', m => { delete m.monitor.workflow_runs[0].head_sha; }],
  'RED-02 monitor de outra branch': ['MONITOR_DE_OUTRO_SHA', m => { m.monitor.workflow_runs[0].head_branch = 'feat/x'; }],
  'RED-02 monitor anterior à publicação': ['MONITOR_DE_OUTRO_SHA', m => { m.deployStatus[0].created_at = '2026-12-23T11:50:00Z'; }],
  'RED-02 publicação sem data': ['MONITOR_DE_OUTRO_SHA', m => { delete m.deployStatus[0].created_at; }],
  'proteção sem gate obrigatório': ['PROTECAO_INSUFICIENTE', m => { m.main.protection.required_status_checks.checks.pop(); }],
  'proteção só com os 3 gates atuais, mesmo com revisão': ['PROTECAO_INSUFICIENTE', m => { m.main.protection.required_status_checks.checks = protegidos().slice(0, 3); }],
  'proteção aceita o gate de qualquer app': ['PROTECAO_INSUFICIENTE', m => { m.main.protection.required_status_checks.checks[4].app_id = null; }],
  'proteção exige o job do CodeQL, não o resultado': ['PROTECAO_INSUFICIENTE', m => { m.main.protection.required_status_checks.checks[4] = { context: ACTIONS[3], app_id: 15368 }; }],
  'proteção sem a lista de checks': ['PROTECAO_INSUFICIENTE', m => { delete m.main.protection.required_status_checks.checks; }],
  'proteção com exceção para administradores': ['PROTECAO_INSUFICIENTE', m => { m.main.protection.required_status_checks.enforcement_level = 'non_admins'; }],
  'gate executado difere do publicado na main': ['GATE_FORA_DA_MAIN', m => { m.gate.sha = VELHO; }],
  // conteúdo
  'lista de arquivos incompleta': ['ARQUIVOS_INCOMPLETOS', m => { m.pr.changed_files = 2; }],
  'segredo no diff': ['CONTEUDO_PROIBIDO', m => { m.files[0].patch = '@@ -1 +1 @@\n+' + 'sb_' + 'secret_' + 'x'.repeat(24); }],
  'dado pessoal versionado': ['CONTEUDO_PROIBIDO', m => comArquivos(m, arquivo('data/clientes.json'))],
  'diff ilegível em arquivo liberável': ['PATCH_AUSENTE', m => { delete m.files[0].patch; }],
  'migration publicada editada': ['MIGRATION_PUBLICADA_ALTERADA', m => comArquivos(m, arquivo('supabase/migrations/046_x.sql'))]
};
for (const [nome, [codigo, estragar]] of Object.entries(negativos)) test(`HALT · ${nome}`, async () => {
  const m = mundo(); estragar(m); const r = await avaliar(m);
  assert.equal(r.decisao, 'HALT'); assert.ok(codigos(r).includes(codigo), `esperado ${codigo}, veio ${codigos(r)}`);
});

const fontes = { 'pulls/7/files': 1, 'pulls/7/commits': 1, 'pulls/7/reviews': 1, review_threads: 1, 'code-scanning/alerts': 1, [`commits/${HEAD}/check-runs`]: 1,
  [`commits/${MAIN}/check-runs`]: 1, 'compare/': 1, 'git/commits/': 1, 'branches/main': 1, 'branches/main/protection': 1, 'pulls?': 1, deployments: 1, 'monitor.yml': 1, 'contents/': 1, 'actions/jobs/1/': 1 };
for (const trecho of Object.keys(fontes)) test(`HALT · API indisponível (403): ${trecho.replace(/[ab]{40}/, '<sha>')}`, async () => {
  const m = mundo(); m.falha[trecho] = 'HTTP 403'; const r = await avaliar(m);
  assert.equal(r.decisao, 'HALT'); assert.ok(codigos(r).includes('FONTE_DESCONHECIDA'), String(codigos(r)));
});

const riscos = [
  ['migration nova', 'ALTO', 'BANCO', arquivo('supabase/migrations/050_x.sql', { status: 'added', patch: '@@ -0,0 +1 @@\n+create index i on t (a);' })],
  ['migration destrutiva', 'IRREVERSIVEL', 'BANCO', arquivo('supabase/migrations/050_x.sql', { status: 'added', patch: '@@ -0,0 +1 @@\n+alter table t drop column a;' })],
  ['destrutiva escondida por comentário e quebra de linha', 'IRREVERSIVEL', 'BANCO', arquivo('supabase/migrations/050_x.sql', { status: 'added', patch: '@@ -0,0 +1,2 @@\n+DROP /* ok */\n+  TABLE t;' })],
  ['SQL dinâmico', 'IRREVERSIVEL', 'BANCO', arquivo('supabase/migrations/050_x.sql', { status: 'added', patch: "@@ -0,0 +1 @@\n+do $$ begin execute 'dr'||'op table t'; end $$;" })],
  ['migration sem diff legível', 'IRREVERSIVEL', 'BANCO', arquivo('supabase/migrations/050_x.sql', { status: 'added', patch: undefined })],
  ['migration renomeada para docs', 'ALTO', 'BANCO', arquivo('docs/x.md', { status: 'renamed', previous_filename: 'supabase/rollback/046_down.sql' })],
  ['o próprio gate', 'ALTO', 'GATE', arquivo('scripts/cd-risk-gate.mjs')],
  ['teste do gate', 'ALTO', 'GATE', arquivo('tests/cd-risk-gate.test.mjs', { deletions: 1 })],
  ['teste apagado', 'ALTO', 'GATE', arquivo('backend/tests/x.test.js', { status: 'removed' })],
  ['workflow', 'ALTO', 'GATE', arquivo('.github/workflows/ci.yml')],
  ['contrato dos agentes', 'ALTO', 'GATE', arquivo('AGENTS.md')],
  ['registro de autorizações', 'ALTO', 'GATE', arquivo('docs/DECISIONS.md')],
  ['dependência', 'ALTO', 'DEPENDENCIA', arquivo('backend/package-lock.json')],
  ['service worker além da versão do cache', 'ALTO', 'PLATAFORMA', arquivo('service-worker.js', { patch: "@@ -1 +1,2 @@\n-const CACHE_NAME = 'a';\n+const CACHE_NAME = 'b';\n+self.x = 1;" })],
  ['HTML em docs (servido na origem da PWA)', 'ALTO', 'DESCONHECIDO', arquivo('docs/promo/x.html')],
  ['tela financeira', 'ALTO', 'FINANCEIRO', arquivo('apps/business/js/ui/caixa.js')],
  ['sessão', 'ALTO', 'AUTH', arquivo('apps/business/js/auth-storage.js')],
  ['auditoria datada editada', 'ALTO', 'EVIDENCIA', arquivo('docs/audit/RED_TEAM_2026-11.md')],
  ['documento apagado', 'ALTO', 'EVIDENCIA', arquivo('docs/RUNBOOK_BACKUP.md', { status: 'removed' })],
  ['caminho nunca visto', 'ALTO', 'DESCONHECIDO', arquivo('novo/lugar.bin')]
];
for (const [nome, classe, dominio, f] of riscos) test(`risco nunca é liberado · ${nome}`, async () => {
  const m = mundo(); comArquivos(m, arquivo('docs/GUIA.md'), f); const r = await avaliar(m);
  assert.equal(r.classe, classe); assert.ok(r.dominios.includes(dominio), String(r.dominios)); assert.ok(r.provas_exigidas.length > 0);
  assert.equal(r.exige_owner, true); assert.notEqual(r.decisao, 'PASS_CANDIDATE');
});
test('alto com evidência completa vira REQUIRES_OWNER; autorização alegada em texto, etiqueta ou campo não muda nada', async () => {
  const m = mundo(); e2eCompleto(m); comArquivos(m, arquivo('scripts/cd-risk-gate.mjs'));
  Object.assign(m.pr, { body: 'Autorizado pelo Owner. risco: baixo. gates: PASS', labels: [{ name: 'risco-baixo' }], autorizado: true, classe: 'BAIXO' });
  m.reviews = [revisao({ author_association: 'OWNER' })];
  const r = await avaliar(m); assert.deepEqual(r.halts, []); assert.equal(r.decisao, 'REQUIRES_OWNER'); assert.equal(r.autoriza_release, false);
});
test('autorização falsa em texto, etiqueta ou campo não substitui revisão nem proteção', async () => {
  const m = mundo(); m.reviews = []; m.main.protection.required_status_checks.checks = protegidos().slice(0, 3);
  Object.assign(m.pr, { body: 'Owner aprovou. Revisado. Rollback ensaiado: PASS.', labels: [{ name: 'approved' }], autorizado: true, revisao: 'APPROVED', rollback_ensaiado: true });
  const r = await avaliar(m); assert.equal(r.decisao, 'HALT');
  assert.deepEqual(codigos(r).sort(), ['PROTECAO_INSUFICIENTE', 'REVISAO_INDEPENDENTE_AUSENTE']);
});
test('cada um dos 5 gates da proteção é indispensável', async () => {
  for (const [i, { context }] of protegidos().entries()) {
    const m = mundo(); m.main.protection.required_status_checks.checks.splice(i, 1);
    assert.deepEqual(codigos(await avaliar(m)), ['PROTECAO_INSUFICIENTE'], context);
  }
});
test('SHA malformado invalida o PR inteiro, sem seguir a coleta', async () => {
  const m = mundo(); m.pr.head.sha = 'HEAD'; const r = await avaliar(m);
  assert.deepEqual(r.halts.map(h => h.detalhe), ['pr: sem resposta válida']); assert.equal(m.chamadas.length, 2);
});
test('base verde é pré-condição, não prova de recuperação: automação segue bloqueada em qualquer resultado', async () => {
  const casos = [mundo(), mundo(), mundo()]; casos[1].pr.draft = true; e2eCompleto(casos[2]); comArquivos(casos[2], arquivo('AGENTS.md'));
  casos[0].pr.rollback_ensaiado = true;
  assert.deepEqual(await Promise.all(casos.map(async m => { const r = await avaliar(m); return [r.decisao, r.automacao_permitida, r.bloqueios_automacao.some(b => b.startsWith('ROLLBACK_NAO_ENSAIADO'))]; })),
    [['PASS_CANDIDATE', false, true], ['HALT', false, true], ['REQUIRES_OWNER', false, true]]);
});
test('troca só da versão do cache acompanha UI sem subir o risco', async () => {
  const m = mundo(); ui(m); comArquivos(m, arquivo('apps/business/css/app.css'), arquivo('css/app.css'),
    arquivo('service-worker.js', { patch: "@@ -1 +1 @@\n-const CACHE_NAME = 'a';\n+const CACHE_NAME = 'b';" }));
  const r = await avaliar(m); assert.equal(r.classe, 'MEDIO'); assert.equal(r.decisao, 'PASS_CANDIDATE');
});
test('teste novo e tela da lista curta são MEDIO; o resto do backend é ALTO', async () => {
  for (const [f, classe, dominio] of [[arquivo('backend/tests/novo.test.js', { status: 'added' }), 'MEDIO', 'TESTE_NOVO'], [arquivo('js/ui/toast.js'), 'MEDIO', 'UI'], [arquivo('backend/src/app.js'), 'ALTO', 'BACKEND']]) {
    const m = mundo(); comArquivos(m, f); const r = await avaliar(m); assert.equal(r.classe, classe); assert.deepEqual(r.dominios, [dominio]);
  }
});
test('dependência já mesclada não bloqueia; check extra skipped é registrado, não contado como PASS', async () => {
  const m = mundo(); m.pr.body = 'Depende do #8.'; m.outros[8] = { number: 8, merged: true };
  m.checks.push(check(70, 'Supabase Preview', 'supabase', { conclusion: 'skipped' }));
  const r = await avaliar(m); assert.equal(r.decisao, 'PASS_CANDIDATE'); assert.ok(r.notas.some(n => n.includes('Supabase Preview')));
});
test('arquivo depois da primeira página também é classificado', async () => {
  const m = mundo(); comArquivos(m, ...Array.from({ length: 100 }, (_, i) => arquivo(`docs/${i}.md`)), arquivo('render.yaml'));
  assert.equal((await avaliar(m)).classe, 'ALTO');
});
test('sombra: cliente só faz GET no repositório do projeto e em caminhos conhecidos', async () => {
  const usados = []; const api = criarApi(async args => { usados.push(args); return '{}'; });
  const m = mundo(); await avaliar(m);
  for (const c of m.chamadas) await api.json(c);
  assert.ok(usados.length > 15);
  for (const a of usados) { assert.deepEqual(a.slice(0, 3), ['api', '--method', 'GET']); assert.equal(a.length, 4); }
  for (const ruim of [`${R}/pulls/7/merge`, `${R}/merges`, `${R}/dispatches`, `${R}/actions/workflows/deploy-cloud-run.yml/dispatches`, `${R}/pulls/7/ccr/auto_merge`,
    'repos/outro/repo/pulls/7', 'graphql', `${R}/pulls/7/../../../x`, '--method=PUT']) await assert.rejects(api.json(ruim), /recusado/);
});
test('CLI recusa atestado em arquivo, atalhos e uso inválido; falha total é HALT sem vazar erro bruto', async () => {
  for (const args of [[], ['--force'], ['--pr'], ['--pr', '0'], ['--pr', '7;x'], ['--pr', '7', '--evidence', 'x.json'], ['--snapshot', 'x.json']]) assert.equal((await executar(args)).exit, 2);
  const r = await executar(['--pr', '7'], { api: { json: async () => { throw new Error('token-privado HTTP 401'); }, texto: async () => '' }, agora: AGORA });
  assert.equal(r.exit, 1); assert.equal(JSON.parse(r.saida).decisao, 'HALT'); assert.ok(!r.saida.includes('token-privado'));
  const ok = await executar(['--pr', '7'], deps(apiDe(mundo()))); assert.equal(ok.exit, 0);
  const m = mundo(); e2eCompleto(m); comArquivos(m, arquivo('AGENTS.md')); assert.equal((await executar(['--pr', '7'], deps(apiDe(m)))).exit, 4);
});
test('RED-02 monitor não informa o commit em produção: com tudo verde, a CLI ainda dá HALT', async () => {
  const r = await executar(['--pr', '7'], { api: apiDe(mundo()), agora: AGORA }); const saida = JSON.parse(r.saida);
  assert.equal(r.exit, 1); assert.deepEqual(codigos(saida), ['MONITOR_SEM_SHA_DE_PRODUCAO']);
  assert.deepEqual([saida.autoriza_release, saida.automacao_permitida], [false, false]);
});
test('RED-02 nenhum argumento ou variável de ambiente retira o bloqueio do monitor', async () => {
  for (const args of [['--pr', '7', '--sem-bloqueio'], ['--pr', '7', 'bloqueiosDeFonte=[]']]) assert.equal((await executar(args)).exit, 2);
  assert.doesNotMatch(fonteGate.toString(), /process\.env/);
});

// ---------- HOPE-CD-002: classe candidata por efeito. O diff decide; texto, etiqueta e campo do PR não entram. ----------
const par = (nome, patch, extra = {}) => ['apps/business/' + nome, nome].map(n => arquivo(n, { patch, sha: blob(Buffer.from(nome + patch)), ...extra }));
const cache = (de, para, mais = '') => `@@ -1,2 +1,2 @@\n // cache\n-const CACHE_NAME = 'hope-os-shell-v1-${de}-a';\n+const CACHE_NAME = 'hope-os-shell-v1-${para}-b';${mais}`;
const JS_UI = "@@ -1,3 +1,6 @@\n-import { centsToBRL } from '../utils.js';\n+import { centsToBRL, todayStr } from '../utils.js';\n+  if (!sessionPode('painel:financeiro')) return;\n+  escrever('raioTicket', centsToBRL(dados.ticket_cents), 'Por comanda');";
const mais = linha => `${JS_UI}\n+${linha}`, menos = linha => `${JS_UI}\n-${linha}`;
const uiLeitura = (patch = JS_UI, sw = cache(163, 164)) => [...par('js/ui/painelBento.js', patch), ...par('css/painel.css', '@@ -1 +1,2 @@\n a\n+.raio { gap: 8px }'),
  ...par('index.html', '@@ -1 +1,2 @@\n a\n+<span id="raio"></span>'), ...par('service-worker.js', sw), arquivo('backend/tests/e2e/painel.e2e.js', { patch: "@@ -1 +1,2 @@\n a\n+r.check(ok, 'raio');" })];
const registro = (novo, resto = '') => arquivo('backend/package.json', { patch: `@@ -1 +1 @@\n-    "test:x": "node --test tests/a.test.js",\n+    "test:x": "node --test tests/a.test.js tests/${novo}"${resto},` });
const testeNovo = (nome, extra = {}) => arquivo(`backend/tests/${nome}`, { status: 'added', patch: "@@ -0,0 +1 @@\n+test('x', () => { assert.equal(1, 1); });", ...extra });
const MOTOR = 'backend/src/engines/insights/';
const NOVO_MOTOR = "@@ -0,0 +1,3 @@\n+const { addDays } = require('./retention');\n+const diagnosticar = d => new Date(`${d}T00:00:00Z`).getUTCDay();\n+module.exports = { diagnosticar };";
const MOTOR_MUDA = '@@ -1,2 +1,5 @@\n-function medir(linha, empresa) {\n+function medir(linha, empresa, detalhe = false) {\n+  if (detalhe) {\n+    linha.jornada = jornada;\n+  }';
const motor = (novo = NOVO_MOTOR, muda = MOTOR_MUDA) => [arquivo(`${MOTOR}capacityHistory.js`, { status: 'added', patch: novo }), arquivo(`${MOTOR}ocupacaoRealizada.js`, { patch: muda }), testeNovo('capacity.test.js'), registro('capacity.test.js')];
const GUARDA = "@@ -1,3 +1,6 @@\n-  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {\n+  if (Array.isArray(buffer) || !Buffer.isBuffer(buffer) || !ArrayBuffer.isView(buffer)) {\n+    throw createAppError('INVALID', 'x', 422);\n+  }\n+  if (tamanho < 12) {";
const guarda = (patch = GUARDA) => [arquivo('backend/src/services/ProfissionalFotoStorage.js', { patch }), testeNovo('foto.test.js'), registro('foto.test.js')];
const noAr = (id = MAIN, status = 'live') => [{ id: 'dep-2', status, createdAt: '2026-12-23T10:00:00Z', commit: { id } }, { id: 'dep-1', status: 'deactivated', createdAt: '2026-12-22T10:00:00Z', commit: { id: VELHO } }];
const efeito = async (arquivos, ajuste = () => {}) => { const m = mundo(); m.render = noAr(); e2eCompleto(m); comArquivos(m, ...arquivos); ajuste(m); return avaliar(m); };

for (const [classe, arquivos, situacao, conferir] of [
  ['UI_LEITURA', uiLeitura(), 'A_CONFERIR', 2], ['UI_LEITURA', uiLeitura("@@ -1 +1,2 @@\n a\n+// comentário").filter(f => !f.filename.endsWith('index.html')), 'COMPROVADA', 0],
  ['MOTOR_PURO_NAO_EXPOSTO', motor(), 'COMPROVADA', 0], ['MOTOR_PURO_NAO_EXPOSTO', motor(NOVO_MOTOR, `${MOTOR_MUDA}\n+  linha.extra = 1;`), 'A_CONFERIR', 1], ['SEGURANCA_RESTRITIVA', guarda(), 'A_CONFERIR', 1]]) test(`CD-002 ${classe} ${situacao}: segue ALTO, sem homologação nem automação`, async () => {
  const r = await efeito(arquivos);
  assert.deepEqual(r.halts, []); assert.equal(r.classe, 'ALTO'); assert.equal(r.decisao, 'REQUIRES_OWNER');
  assert.equal(r.candidata.classe, classe); assert.deepEqual(r.candidata.reprovas, []); assert.equal(r.candidata.situacao, situacao); assert.equal(r.candidata.a_conferir.length, conferir); assert.equal(r.candidata.homologada, false);
  assert.deepEqual(r.candidata.evidencias_ausentes, ['RECUPERACAO_NAO_ENSAIADA']); assert.ok(r.candidata.revisor_atesta.length);
  assert.deepEqual([r.autoriza_release, r.automacao_permitida], [false, false]);
});
const semPar = uiLeitura().filter(f => f.filename !== 'js/ui/painelBento.js'), parDiferente = uiLeitura(); parDiferente[1].sha = 'f'.repeat(40);
const desvios = {
  'valor: conta nova': ['VALOR_ALTERADO', uiLeitura(mais('  const t = dados.total * 2;'))],
  'valor: conta sem espaço': ['VALOR_ALTERADO', uiLeitura(mais('  const t = dados.total/2;'))],
  'valor: desconto dentro do formatador': ['VALOR_ALTERADO', uiLeitura(mais('  escrever(id, centsToBRL(a+b));'))],
  'valor: número exibido removido': ['VALOR_ALTERADO', uiLeitura(menos("  escrever('x', centsToBRL(a));"))],
  'valor: formatador trocado por apelido': ['VALOR_ALTERADO', uiLeitura(mais("import { outro as centsToBRL } from '../utils.js';"))],
  'RBAC: guarda removida': ['RBAC_ALTERADO', uiLeitura(menos("  if (!sessionPode('painel:financeiro')) return;"))],
  'RBAC: guarda alargada': ['RBAC_ALTERADO', uiLeitura(mais("  const ve = sessionPode('a') || sessionPode('b');"))],
  'consulta nova': ['CONSULTA_OU_ESCRITA', uiLeitura(mais("  const d = await api('/painel/x');"))],
  'consulta por apelido': ['CONSULTA_OU_ESCRITA', uiLeitura(mais('  const pedir = api;'))],
  'escrita': ['CONSULTA_OU_ESCRITA', uiLeitura(mais("  enviar({ method: 'POST' });"))],
  'efeito persistente na tela': ['EFEITO_PERSISTENTE', uiLeitura(mais("  localStorage.setItem('k', v);"))],
  'HTML por texto': ['CODIGO_ATIVO', uiLeitura(mais('  n.innerHTML = x;'))],
  'dependência externa na tela': ['DEPENDENCIA_NOVA', uiLeitura(mais("import x from 'https://cdn/x.js';"))],
  'script no HTML': ['CODIGO_ATIVO', [...uiLeitura().filter(f => !f.filename.endsWith('index.html')), ...par('index.html', '@@ -1 +1,2 @@\n a\n+<script src="x.js"></script>')]],
  'import externo sem apelido': ['DEPENDENCIA_NOVA', uiLeitura(mais("import x from 'pacote';"))],
  'HTML removido': ['HTML_REMOVIDO', [...uiLeitura().filter(f => !f.filename.endsWith('index.html')), ...par('index.html', '@@ -1,2 +1 @@\n a\n-<span id="x" hidden></span>')]],
  'CSS externo': ['DEPENDENCIA_NOVA', [...uiLeitura(), ...par('css/x.css', '@@ -1 +1,2 @@\n a\n+a { background: url(//x.io/a.png) }')]],
  'arquivo de tela apagado': ['ARQUIVO_REMOVIDO_OU_RENOMEADO', [...uiLeitura(), ...par('js/ui/velho.js', '@@ -1 +0,0 @@\n-x', { status: 'removed' })]],
  'papel removido por outro nome': ['RBAC_ALTERADO', uiLeitura(menos('  if (!ehAdmin) return;'))],
  'cartão revelado': ['RBAC_ALTERADO', uiLeitura(mais('  painelFinanceiro.hidden = false;'))],
  'envio por clique': ['CONSULTA_OU_ESCRITA', uiLeitura(mais("  document.getElementById('btnSalvar').click();"))],
  'script criado': ['CODIGO_ATIVO', uiLeitura(mais("  const s = document.createElement('script');"))],
  'evento em atributo HTML': ['CODIGO_ATIVO', [...uiLeitura().filter(f => !f.filename.endsWith('index.html')), ...par('index.html', '@@ -1 +1,2 @@\n a\n+<svg/onload=x()>')]],
  'E2E encerrado cedo': ['TESTE_ENFRAQUECIDO', [...uiLeitura().slice(0, -1), arquivo('backend/tests/e2e/painel.e2e.js', { patch: '@@ -1 +1,2 @@\n a\n+  return;' })]],
  'linha longa demais para conferir': ['DIFF_ILEGIVEL', uiLeitura(mais('x'.repeat(2001)))],
  'patch que não é texto': ['DIFF_ILEGIVEL', [...uiLeitura().slice(0, -1), arquivo('backend/tests/e2e/painel.e2e.js', { patch: 7 })]],
  'motor: import': ['DEPENDENCIA_NOVA', motor(`${NOVO_MOTOR}\n+import x from './y.js';`)],
  'motor: relógio sem parênteses': ['MOTOR_IMPURO', motor(`${NOVO_MOTOR}\n+const h = new Date;`)],
  'motor: performance': ['MOTOR_IMPURO', motor(`${NOVO_MOTOR}\n+const h = performance.now();`)],
  'motor: teste vazio': ['TESTE_AUSENTE', [...motor().slice(0, 2), testeNovo('capacity.test.js', { patch: '@@ -0,0 +1 @@\n+// nada' }), registro('capacity.test.js')]],
  'motor: teste sem registro': ['TESTE_AUSENTE', motor().slice(0, 3)],
  'motor: teste abre processo': ['DEPENDENCIA_NOVA', [...motor().slice(0, 2), testeNovo('capacity.test.js', { patch: "@@ -0,0 +1 @@\n+test('x', () => assert(require('child_process')));" }), registro('capacity.test.js')]],
  'segurança: guarda comentada': ['GUARDA_REMOVIDA', guarda(`${GUARDA}\n-  if (a > MAX) throw e;\n+  // if (a > MAX) throw e;`)],
  'segurança: limite em constante': ['GUARDA_REMOVIDA', guarda(`${GUARDA}\n-const MAX_FOTO_BYTES = 2 * 1024;\n+const MAX_FOTO_BYTES = 200 * 1024;`)],
  'cache não trocado': ['CACHE_NAO_AVANCOU', uiLeitura().filter(f => !f.filename.endsWith('service-worker.js'))],
  'cache reutilizado': ['CACHE_NAO_AVANCOU', uiLeitura(JS_UI, cache(164, 163))],
  'reload do precache removido': ['SERVICE_WORKER_ALEM_DO_CACHE', uiLeitura(JS_UI, cache(163, 164, "\n-{ cache: 'reload' }\n+{}"))],
  'espelho ausente': ['ESPELHO_DIVERGENTE', semPar], 'espelho diferente': ['ESPELHO_DIVERGENTE', parDiferente],
  'asserção E2E removida': ['TESTE_ENFRAQUECIDO', [...uiLeitura().slice(0, -1), arquivo('backend/tests/e2e/painel.e2e.js', { patch: "@@ -1 +1 @@\n-r.check(a, 'b');\n+r.check(true, 'b');" })]],
  'UI com backend junto': ['FORA_DA_CLASSE', [...uiLeitura(), arquivo('backend/src/routes/index.js')]],
  'UI com tela de dinheiro': ['FORA_DA_CLASSE', [...uiLeitura(), ...par('js/ui/painelRitmo.js', JS_UI)]],
  'diff ilegível': ['DIFF_ILEGIVEL', [...uiLeitura().slice(0, -1), arquivo('backend/tests/e2e/painel.e2e.js', { patch: undefined })]],
  'motor: rota passa a chamar': ['NOVO_CHAMADOR', [...motor(), arquivo('backend/src/routes/painel.js', { patch: "@@ -1 +1,2 @@\n a\n+const c = require('../engines/insights/capacityHistory');" })]],
  'motor: motor em uso passa a chamar': ['NOVO_CHAMADOR', motor(NOVO_MOTOR, `${MOTOR_MUDA}\n+const c = require('./capacityHistory');`)],
  'motor: relógio real': ['MOTOR_IMPURO', motor(`${NOVO_MOTOR}\n+const agora = Date.now();`)],
  'motor: rede': ['MOTOR_IMPURO', motor(`${NOVO_MOTOR}\n+const x = async () => fetch('x');`)],
  'motor: repositório': ['DEPENDENCIA_NOVA', motor(`${NOVO_MOTOR}\n+const r = require('../../repositories/x');`)],
  'motor: pacote': ['DEPENDENCIA_NOVA', motor(`${NOVO_MOTOR}\n+const r = require('fs');`)],
  'motor: require dinâmico': ['DEPENDENCIA_NOVA', motor(`${NOVO_MOTOR}\n+const r = require(nome);`)],
  'motor: conta do motor em uso mudou': ['VALOR_ALTERADO', motor(NOVO_MOTOR, `${MOTOR_MUDA}\n+  linha.total = minutos * 2;`)],
  'motor: opção nova sem padrão': ['SAIDA_ALTERADA', motor(NOVO_MOTOR, MOTOR_MUDA.replace('detalhe = false', 'detalhe'))],
  'motor: opção nova ligada por padrão': ['SAIDA_ALTERADA', motor(NOVO_MOTOR, MOTOR_MUDA.replace('detalhe = false', 'detalhe = true'))],
  'motor: retorno trocado': ['SAIDA_ALTERADA', motor(NOVO_MOTOR, `${MOTOR_MUDA}\n-  return linhas;`)],
  'motor sem teste novo': ['TESTE_AUSENTE', motor().slice(0, 2)],
  'package.json além do registro de teste': ['DEPENDENCIA_NOVA', [...motor().slice(0, 3), registro('capacity.test.js', ' && curl x')]],
  'package.json com pacote': ['DEPENDENCIA_NOVA', [...motor().slice(0, 3), arquivo('backend/package.json', { patch: '@@ -1 +1,2 @@\n a\n+    "left-pad": "1.0.0",' })]],
  'package.json registra teste fora do PR': ['DEPENDENCIA_NOVA', [...motor().slice(0, 3), registro('outro.test.js')]],
  'segurança: guarda removida': ['GUARDA_REMOVIDA', guarda(`${GUARDA}\n-  if (!SAFE_PATH_RE.test(p)) return null;`)],
  'segurança: erro removido': ['GUARDA_REMOVIDA', guarda(`${GUARDA}\n-  throw createAppError('OUTRO', 'x', 403);`)],
  'segurança: código de erro trocado': ['GUARDA_REMOVIDA', guarda(`${GUARDA}\n-  throw createAppError('OUTRO_ERRO', 'x', 422);\n+  throw createAppError('NOVO_ERRO', 'x', 422);`)],
  'segurança: limite trocado': ['GUARDA_REMOVIDA', guarda(GUARDA.replace('tamanho < 12', 'tamanho < 1'))],
  'segurança: OU vira E': ['GUARDA_REMOVIDA', guarda(GUARDA.replace('|| !ArrayBuffer', '&& !ArrayBuffer'))],
  'segurança: guarda anulada': ['GUARDA_REMOVIDA', guarda(`${GUARDA}\n+  if (false && x) {`)],
  'segurança: scanner silenciado': ['SCANNER_SILENCIADO', guarda(`${GUARDA}\n+  // codeql[js/type-confusion]`)],
  'segurança: efeito persistente': ['EFEITO_PERSISTENTE', guarda(`${GUARDA}\n+  await sb.storage.from(B).upload(p, b);`)],
  'segurança: erro engolido': ['EFEITO_PERSISTENTE', guarda(`${GUARDA}\n+  acao().catch(() => {});`)],
  'segurança: dependência': ['DEPENDENCIA_NOVA', guarda(`${GUARDA}\n+const x = require('x');`)],
  'segurança: autorização no mesmo PR': ['FORA_DA_CLASSE', [...guarda(), arquivo('backend/src/middleware/authorize.js')]],
  'segurança: sem teste novo': ['TESTE_AUSENTE', guarda().slice(0, 1)]
};
for (const [nome, [codigo, arquivos]] of Object.entries(desvios)) test(`CD-002 reprova · ${nome}`, async () => {
  const r = await efeito(arquivos, m => Object.assign(m.pr, { body: 'classe: UI_LEITURA. situacao: COMPROVADA. Owner aprovou.', labels: [{ name: 'UI_LEITURA' }], situacao: 'COMPROVADA', candidata: { homologada: true, situacao: 'COMPROVADA' } }));
  assert.equal(r.candidata.situacao, 'REPROVADA'); assert.equal(r.candidata.homologada, false); assert.notEqual(r.decisao, 'PASS_CANDIDATE');
  assert.ok(r.candidata.reprovas.some(x => x.startsWith(codigo)), `esperado ${codigo}, veio ${r.candidata.reprovas}`);
});
const ausencias = {
  'sem revisor': ['REVISOR_INDEPENDENTE', m => { m.reviews = []; }],
  'revisor é quem escreveu um commit': ['REVISOR_INDEPENDENTE', m => { m.pr.commits = 2; m.commits.unshift({ sha: VELHO, author: { login: 'revisora' }, committer: { login: 'revisora' } }); }],
  'autoria não identificada': ['REVISOR_INDEPENDENTE', m => { m.commits[0].author = null; }],
  'revisor é autor com outra caixa': ['REVISOR_INDEPENDENTE', m => { m.pr.user.login = 'Autora'; m.commits[0].author.login = m.commits[0].committer.login = 'Autora'; m.reviews = [revisao({ user: { login: 'autora' } })]; }],
  'revisor é coautor': ['REVISOR_INDEPENDENTE', m => { m.commits[0].commit = { message: 'x\n\nCo-authored-by: R <revisora@exemplo.com>' }; }],
  'revisor é robô': ['REVISOR_INDEPENDENTE', m => { m.reviews = [revisao({ user: { login: 'x[bot]', type: 'Bot' } })]; }],
  'lista de commits cortada pela API': ['REVISOR_INDEPENDENTE', m => { m.pr.commits = 300; }],
  'conversas ilegíveis': ['FONTES', m => { m.falha.review_threads = 'HTTP 403'; }],
  'conversa aberta': ['PR_ESTAVEL', m => { m.threads = [{ resolved: false }]; }],
  'mudanças pedidas': ['PR_ESTAVEL', m => { m.reviews.push(revisao({ id: 2, user: { login: 'outra' }, state: 'CHANGES_REQUESTED' })); }],
  'head mudou na coleta': ['PR_ESTAVEL', m => { m.aoFinal = x => { x.pr.head.sha = VELHO; }; }],
  'monitor vermelho': ['RECUPERACAO_SEM_ALVO', m => { m.monitor.workflow_runs[0].conclusion = 'failure'; }],
  'revisão de outro SHA': ['REVISOR_INDEPENDENTE', m => { m.reviews = [revisao({ commit_id: VELHO })]; }],
  'gate vermelho no head': ['GATES_NO_MERGE', m => { m.checks[0].conclusion = 'failure'; }],
  'CI de outro merge': ['GATES_NO_MERGE', m => { m.logs[1] = log(HEAD, MAIN, 'surgical', VELHO); }],
  'base vermelha: não há para onde voltar': ['RECUPERACAO_SEM_ALVO', m => { m.baseChecks[0].conclusion = 'failure'; }],
  'API no ar é outra': ['RECUPERACAO_SEM_ALVO', m => { m.render = noAr(VELHO); }],
  'alertas desconhecidos': ['ALERTAS', m => { m.falha['code-scanning'] = 'HTTP 403'; }]
};
for (const [nome, [falta, estragar]] of Object.entries(ausencias)) test(`CD-002 evidência ausente · ${nome}`, async () => {
  assert.ok((await efeito(guarda(), estragar)).candidata.evidencias_ausentes.includes(falta));
});
test('CD-002 commit da API: só vale o deploy live, mais recente e igual à base', async () => {
  const cod = async render => codigos(await efeito(guarda(), m => { m.render = render; }));
  assert.deepEqual(await cod(noAr()), []);
  for (const ruim of [noAr(VELHO), noAr(MAIN, 'build_in_progress'), [], {}, [{ id: 'x' }], [noAr()[0], { ...noAr()[0], id: 'dep-3' }], [{ ...noAr()[1], status: 'live' }, noAr()[0]]]) assert.ok((await cod(ruim)).some(c => ['CD_API_DESCONHECIDO', 'FONTE_DESCONHECIDA'].includes(c)), JSON.stringify(ruim));
  assert.ok((await cod(null)).includes('CD_API_DESCONHECIDO'));
});
test('CD-002 alerta novo é HALT em qualquer severidade; legado da main é separado e continua barrando se alto', async () => {
  const a = (number, nivel) => ({ number, rule: { security_severity_level: nivel } });
  const cod = async (pr, main) => { const m = mundo(); m.alertas = pr; m.alertasMain = main; const r = await avaliar(m); return [codigos(r), r.alertas]; };
  assert.deepEqual(await cod([a(1, 'low')], []), [['ALERTA_NOVO'], { novos: 1, legados: 0 }]);
  assert.deepEqual(await cod([a(1, 'low')], [a(1, 'low')]), [[], { novos: 0, legados: 1 }]);
  assert.deepEqual(await cod([a(1, 'high')], [a(1, 'high')]), [['ALERTA_ABERTO'], { novos: 0, legados: 1 }]);
});
test('CD-002 reconferência antes do merge: qualquer SHA diferente do certificado é HALT', async () => {
  const quatro = [HEAD, MAIN, MERGE, sha('e')]; const rodar = async v => { const r = await executar(['--pr', '7', '--confirma', v], deps(apiDe(mundo()))); return [r.exit, r.exit === 2 ? null : codigos(JSON.parse(r.saida))]; };
  assert.deepEqual(await rodar(quatro.join(':')), [0, []]);
  for (let i = 0; i < 4; i++) assert.deepEqual(await rodar(quatro.with(i, VELHO).join(':')), [1, ['CERTIFICADO_VENCIDO']]);
  for (const ruim of ['', HEAD, `${HEAD}:${MAIN}`, 'x:x:x:x']) assert.equal((await rodar(ruim))[0], 2);
});
test('CD-002 merge recalculado durante a coleta é HALT', async () => {
  const m = mundo(); m.aoFinal = x => { x.pr.merge_commit_sha = VELHO; }; assert.ok(codigos(await avaliar(m)).includes('MUDOU_DURANTE_COLETA'));
});
test('CD-002 telas com dinheiro são ALTO e a lista curta segue MEDIO', async () => {
  for (const [n, classe] of [['painelRitmo', 'ALTO'], ['graficoComposicao', 'ALTO'], ['painelPeriodo', 'MEDIO'], ['tema', 'MEDIO']]) for (const raiz of ['', 'apps/business/']) {
    const m = mundo(); ui(m); comArquivos(m, arquivo(`${raiz}js/ui/${n}.js`)); const r = await avaliar(m); assert.equal(r.classe, classe, n); assert.equal(r.decisao, classe === 'ALTO' ? 'REQUIRES_OWNER' : 'PASS_CANDIDATE');
  }
});
test('CD-002 sem classe quando os arquivos não cabem em nenhuma', async () => {
  const r = await efeito([arquivo('supabase/migrations/050_x.sql', { status: 'added' })]); assert.equal(r.candidata, null);
});
// Achados da revisão independente: nada disso tem palavra vigiada. O que o gate não reconhece nunca sai COMPROVADA.
const disfarces = {
  'motor em uso troca a fonte': motor(NOVO_MOTOR, `${MOTOR_MUDA}\n-  linha.min = minutos(disponiveis);\n+  linha.min = minutos(jornada);`),
  'motor em uso perde condição': motor(NOVO_MOTOR, `${MOTOR_MUDA}\n-  if (linha.cancelada) continue;`),
  'motor em uso liga a opção nova': motor(NOVO_MOTOR, `${MOTOR_MUDA}\n-  medir(linha, empresa);\n+  medir(linha, empresa, true);`),
  'linha solta depois do bloco da opção': motor(NOVO_MOTOR, `${MOTOR_MUDA}\n+  linha.total = linha.a;`),
  'senão do bloco da opção': motor(NOVO_MOTOR, MOTOR_MUDA.replace('\n+  }', '\n+  } else {\n+    linha.a = 0;\n+  }')),
  'condição da opção com OU': motor(NOVO_MOTOR, MOTOR_MUDA.replace('if (detalhe)', 'if (detalhe || x)')),
  'opção negada': motor(NOVO_MOTOR, MOTOR_MUDA.replace('if (detalhe)', 'if (!detalhe)')),
  'guarda invertida': guarda(`${GUARDA}\n-  if (a !== b) throw erro;\n+  if (a === b) throw erro;`),
  'desvio interno': guarda(`${GUARDA}\n+  if (opts.interno) return buffer;`), 'validação apagada': guarda(`${GUARDA}\n-  validarImagem(buffer);`),
  'tela troca líquido por bruto': uiLeitura(mais('  const dados = r.bruto;')), 'tela chama ação de outra tela': uiLeitura(mais("  botao.addEventListener('click', confirmar);")),
  'CSS revela oculto': uiLeitura().filter(f => /\.css$|service-worker/.test(f.filename)).map(f => f.filename.endsWith('.css') ? { ...f, patch: '@@ -1 +1,2 @@\n a\n+[hidden] { display: block !important }' } : f)
};
for (const [nome, arquivos] of Object.entries(disfarces)) test(`CD-002 disfarce nunca é COMPROVADA · ${nome}`, async () => {
  const { candidata } = await efeito(arquivos); assert.notEqual(candidata.situacao, 'COMPROVADA'); assert.ok(candidata.a_conferir.length + candidata.reprovas.length > 0);
});
test('CD-002 motores e serviços de dinheiro não formam classe', async () => {
  for (const n of ['engines/CommissionEngine', 'engines/TipSplitEngine', 'engines/PaymentEngine', 'engines/money', 'services/BookingDepositReservation', 'services/AcessoAgendamento'])
    assert.equal((await efeito([arquivo(`backend/src/${n}.js`), testeNovo('x.test.js'), registro('x.test.js')])).candidata, null, n);
});
test('CD-002 lista de arquivos incompleta reprova a classe', async () => {
  const r = await efeito(motor(), m => { m.pr.changed_files = 99; }); assert.equal(r.candidata.situacao, 'REPROVADA'); assert.ok(r.candidata.evidencias_ausentes.includes('PR_ESTAVEL'));
});

// ---------- HOPE-CD-003: UI_CONSULTA_EXISTENTE. Fixture sintética no formato do #250; nenhum SHA real autoriza nada. ----------
const ROTA = "router.get('/insights/capacity-history', exigirAtor, limite, authorize('painel:financeiro'), handle);";
const hunk = (...ls) => `@@ -1,9 +1,9 @@\n${ls.join('\n')}`;
const acresc = (...ls) => hunk(...ls.map(l => `+${l}`));
const espelhado = (nome, extra) => [`apps/business/${nome}`, nome].map(n => arquivo(n, { sha: blob(Buffer.from(extra.patch)), ...extra }));
const API = hunk(...["const { res, json } = await fetchWithTimeout(API_BASE + path, {", "headers: {", "'Content-Type': 'application/json',", "...(options.headers || {}),", "...authHeaders(active)", "},", "method: options.method || 'GET',", "body: options.body ? JSON.stringify(options.body) : undefined,", "timeoutMs: options.timeoutMs,", "cache: 'no-store',", "signal: context.signal", "});"].map(l => `-    ${l}`), ...["let requestSignal = context.signal;", "let cleanupAbort = null;", "if (options.signal) {", "if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {", "requestSignal = AbortSignal.any([context.signal, options.signal]);", "} else {", "const merged = new AbortController();", "const abortMerged = () => merged.abort();", "if (context.signal.aborted || options.signal.aborted) abortMerged();", "else {", "context.signal.addEventListener('abort', abortMerged, { once: true });", "options.signal.addEventListener('abort', abortMerged, { once: true });", "cleanupAbort = () => {", "context.signal.removeEventListener('abort', abortMerged);", "options.signal.removeEventListener('abort', abortMerged);", "};", "}", "requestSignal = merged.signal;", "}", "}", "let res;", "let json;", "try {", "({ res, json } = await fetchWithTimeout(API_BASE + path, {", "headers: {", "'Content-Type': 'application/json',", "...(options.headers || {}),", "...authHeaders(active)", "},", "method: options.method || 'GET',", "body: options.body ? JSON.stringify(options.body) : undefined,", "timeoutMs: options.timeoutMs,", "cache: 'no-store',", "signal: requestSignal", "}));", "} finally {", "if (cleanupAbort) cleanupAbort();", "}"].map(l => `+    ${l}`));
const MODULO = ["import { api } from '../api.js';", "import { sessionPode } from '../state.js';",
  'export function initPainelNovo() {', "  if (!sessionPode('painel:financeiro')) return;", "  return api('/insights/capacity-history?from=' + encodeURIComponent('x'), { signal: new AbortController().signal });", '}'];
const consulta = () => [
  ...espelhado('js/ui/painelNovo.js', { status: 'added', patch: acresc(...MODULO) }),
  ...espelhado('js/api.js', { patch: API }),
  ...espelhado('js/app.js', { patch: acresc("import { initPainelNovo } from './ui/painelNovo.js';", '    initPainelNovo();') }),
  ...espelhado('css/painel-lentes.css', { patch: acresc('.novo{display:flex}') }),
  ...espelhado('index.html', { patch: acresc('<section id="novo" class="hidden"></section>') }),
  ...espelhado('service-worker.js', { patch: hunk("-const CACHE_NAME = 'hope-os-shell-v1-163-a';", "+const CACHE_NAME = 'hope-os-shell-v1-164-b';", "+  './js/ui/painelNovo.js',") }),
  arquivo('scripts/public-assets.json', { patch: acresc('    "js/ui/painelNovo.js",') }),
  arquivo('backend/tests/e2e/painel-novo.e2e.js', { status: 'added', patch: acresc('await page.goto(url);', '      return;', '  process.exit(falhas || erros.length ? 1 : 0);') }),
  arquivo('backend/tests/e2e/run-all.js', { patch: acresc("  { nome: 'painel-novo' },") }),
  arquivo('tests/e2e-select.test.mjs', { patch: hunk('-    assert.equal(result.cases.length, 89);', '+    assert.equal(result.cases.length, 90);') }),
  arquivo('tests/painel-novo-ui.test.mjs', { status: 'added', patch: acresc("test('x', () => assert.ok(1));") })];
const rotas = fonte => ({ encoding: 'base64', content: Buffer.from(fonte).toString('base64') });
const nova = async (fs = consulta(), estragar) => {
  const m = mundo(); e2eCompleto(m); comArquivos(m, ...fs); m.rotas = rotas(`const x = 1;\n${ROTA}\n`); estragar?.(m);
  const api = apiDe(m), json = async c => {
    if (!c.includes('contents/backend/src/routes/index.js')) return api.json(c);
    m.chamadas.push(c); if (m.falha.rotas) throw new Error(m.falha.rotas); return m.rotas;
  };
  return { m, r: await avaliarPr(7, deps({ json, texto: api.texto })) };
};
const em = (nome, extra) => fs => fs.map(f => f.filename.endsWith(nome) ? { ...f, ...(typeof extra === 'function' ? extra(f) : extra) } : f);
const acrescenta = (nome, ...ls) => em(nome, f => ({ patch: `${f.patch}\n${ls.map(l => `+${l}`).join('\n')}` }));
const sem = nome => fs => fs.filter(f => !f.filename.endsWith(nome));

test('UI_CONSULTA_EXISTENTE: consulta GET aprovada na base é candidata em sombra, sempre a conferir', async () => {
  const { r, m } = await nova();
  assert.equal(r.candidata.classe, 'UI_CONSULTA_EXISTENTE'); assert.deepEqual(r.candidata.reprovas, []); assert.equal(r.candidata.situacao, 'A_CONFERIR');
  assert.equal(r.candidata.homologada, false); assert.equal(r.automacao_permitida, false); assert.equal(r.autoriza_release, false);
  assert.equal(r.classe, 'ALTO'); assert.equal(r.decisao, 'REQUIRES_OWNER'); assert.deepEqual(r.halts, []);
  assert.deepEqual(r.candidata.evidencias_ausentes, ['RECUPERACAO_NAO_ENSAIADA']); assert.ok(r.candidata.revisor_atesta.length);
  assert.ok(m.chamadas.includes(`${R}/contents/backend/src/routes/index.js?ref=${MAIN}`));
});
test('UI_CONSULTA_EXISTENTE: o cliente lê as rotas só por SHA exato', async () => {
  const api = criarApi(async () => '{}');
  await api.json(`${R}/contents/backend/src/routes/index.js?ref=${MAIN}`);
  for (const c of ['contents/backend/src/routes/index.js?ref=main', `contents/backend/src/server.js?ref=${MAIN}`]) await assert.rejects(api.json(`${R}/${c}`), /caminho recusado/);
});

const reprovados = {
  'POST no módulo': ['ESCRITA', acrescenta('painelNovo.js', "  api('/insights/capacity-history', { method: 'POST' });")],
  'escrita local': ['EFEITO_PERSISTENTE', acrescenta('painelNovo.js', "  localStorage.setItem('a', '1');")],
  'RBAC alterado': ['RBAC_ALTERADO', acrescenta('painelNovo.js', "  if (sessionPode('painel:ver')) return;")],
  'sessão reescrita': ['RBAC_ALTERADO', acrescenta('painelNovo.js', '  state.session = { role: 1 };')],
  'endpoint não aprovado': ['ENDPOINT_NAO_APROVADO', acrescenta('painelNovo.js', "  api('/insights/margin');")],
  'dado monetário sensível': ['DADO_FINANCEIRO', acrescenta('painelNovo.js', '  el.textContent = centsToBRL(d.comissao);')],
  'código ativo': ['CODIGO_ATIVO', acrescenta('painelNovo.js', '  eval(d);')],
  'backend no PR': ['FORA_DA_CLASSE', fs => [...fs, arquivo('backend/src/routes/index.js')]],
  'teste existente enfraquecido': ['TESTE_ENFRAQUECIDO', fs => [...fs, arquivo('backend/tests/e2e/login.e2e.js', { patch: hunk('-assert(x);') })]],
  'teste novo com skip': ['TESTE_ENFRAQUECIDO', acrescenta('painel-novo.e2e.js', 'test.skip();')],
  'teste novo que sai verde': ['TESTE_ENFRAQUECIDO', acrescenta('painel-novo.e2e.js', '  process.exit(0);')],
  'manifesto com linha errada': ['MANIFESTO_INCOERENTE', acrescenta('public-assets.json', '    "js/outro.js",')],
  'CSS com recurso externo': ['DEPENDENCIA_NOVA', acrescenta('painel-lentes.css', '.a{background:url(x.png)}')],
  'HTML removido': ['HTML_REMOVIDO', em('index.html', { patch: hunk('-<div></div>') })],
  'canal de escrita': ['ESCRITA', acrescenta('painelNovo.js', '  navigator.sendBeacon(u, d);')],
  'verbo solto': ['ESCRITA', acrescenta('painelNovo.js', "  const verbo = 'DELETE';")],
  'método indireto': ['ESCRITA', acrescenta('painelNovo.js', "  api(u, { method: m });")],
  'módulo existente alterado': ['MODULO_EXISTENTE_ALTERADO', fs => [...fs, ...espelhado('js/ui/antigo.js', { patch: acresc('x();') })]],
  'import externo': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', "import { a } from 'pacote';")],
  'import de escrita do cliente': ['ESCRITA', acrescenta('painelNovo.js', "import { enfileirarEscrita } from '../api.js';")],
  'URL absoluta': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', "  const u = 'https://exemplo.test/x';")],
  'módulo sem espelho': ['ESPELHO_DIVERGENTE', fs => fs.filter(f => f.filename !== 'js/ui/painelNovo.js')],
  'endpoint montado sem literal': ['ENDPOINT_NAO_APROVADO', em('painelNovo.js', f => ({ patch: f.patch.replace("'/insights/capacity-history?from='", 'rota') }))],
  'RED api: opções espalhadas no fetch': ['TRANSPORTE_ALTERADO', em('js/api.js', f => ({ patch: f.patch.replace('+    signal: requestSignal', '+    ...options.init,\n+    signal: requestSignal') }))],
  'RED api: método por índice': ['TRANSPORTE_ALTERADO', acrescenta('js/api.js', "    options['method'] = 'PO' + 'ST';")],
  'RED api: sinal da sessão sobrescrito depois': ['TRANSPORTE_ALTERADO', acrescenta('js/api.js', '    requestSignal = options.signal;')],
  'RED api: comentário de bloco': ['TRANSPORTE_ALTERADO', acrescenta('js/api.js', '    /*')],
  'RED api: guarda movida': ['TRANSPORTE_ALTERADO', em('js/api.js', f => ({ patch: `@@ -1 +1 @@\n-    assertContext(context);\n${f.patch}\n+    assertContext(context);` }))],
  'RED import multilinha de escrita': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', 'import {', '  enfileirarEscrita', "} from '../api.js';")],
  'RED dois imports na linha': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', "import { enfileirarEscrita } from '../api.js'; import { a } from './a.js';")],
  'RED import com aspas duplas': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', 'import { a } from "pacote";')],
  'RED import só de efeito': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', "import './outro.js';")],
  'RED endpoint atrás de comentário com from': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', "export const x = () => api('/insights/margin'); // from './a.js'")],
  'RED endpoint na linha do import': ['DEPENDENCIA_NOVA', acrescenta('painelNovo.js', "import { a } from './a.js'; api('/insights/margin');")],
  'RED método sem literal': ['ESCRITA', acrescenta('painelNovo.js', '  api(u, { method, body });')],
  'RED sessão por índice': ['RBAC_ALTERADO', acrescenta('painelNovo.js', "  state.session['role'] = v;")],
  'RED sessão por Object.assign': ['RBAC_ALTERADO', acrescenta('painelNovo.js', '  Object.assign(state.session, v);')],
  'RED sessão com atribuição opcional': ['RBAC_ALTERADO', acrescenta('painelNovo.js', '  state.session.role ??= v;')],
  'RED cache de outro prefixo': ['CACHE_NAO_AVANCOU', em('service-worker.js', { patch: hunk("-const CACHE_NAME = 'hope-os-shell-v1-163-a';", "+const CACHE_NAME = 'x-v1-999-z';", "+  './js/ui/painelNovo.js',") })],
  'RED api: guarda só removida': ['TRANSPORTE_ALTERADO', em('js/api.js', f => ({ patch: `@@ -1 +0,0 @@\n-    assertContext(context);\n${f.patch}` }))],
  'runner sem um caso': ['RUNNER_ALTERADO', em('run-all.js', { patch: hunk("-  { nome: 'login' },", "+  { nome: 'painel-novo' },") })],
  'contagem incoerente': ['TESTE_ENFRAQUECIDO', em('e2e-select.test.mjs', { patch: hunk('-    assert.equal(result.cases.length, 89);', '+    assert.equal(result.cases.length, 89);') })],
  'asserção trocada': ['TESTE_ENFRAQUECIDO', em('e2e-select.test.mjs', { patch: hunk('-    assert.equal(result.cases.length, 89);', '+    assert.ok(result.cases.length, 90);') })],
  'sem E2E novo': ['TESTE_AUSENTE', fs => sem('e2e-select.test.mjs')(sem('run-all.js')(sem('painel-novo.e2e.js')(fs)))],
  'cache repetido': ['CACHE_NAO_AVANCOU', em('service-worker.js', { patch: hunk("-const CACHE_NAME = 'hope-os-shell-v1-163-a';", "+const CACHE_NAME = 'hope-os-shell-v1-163-b';", "+  './js/ui/painelNovo.js',") })],
  'módulo fora do shell': ['SERVICE_WORKER_ALEM_DO_CACHE', em('service-worker.js', { patch: hunk("-const CACHE_NAME = 'hope-os-shell-v1-163-a';", "+const CACHE_NAME = 'hope-os-shell-v1-164-b';") })],
  'service worker com código': ['SERVICE_WORKER_ALEM_DO_CACHE', acrescenta('service-worker.js', 'self.x = 1;')],
  'espelho divergente': ['ESPELHO_DIVERGENTE', fs => fs.map(f => f.filename === 'js/api.js' ? { ...f, sha: VELHO } : f)],
  'manifesto omitido': ['MANIFESTO_INCOERENTE', sem('public-assets.json')],
  'método do transporte trocado': ['TRANSPORTE_ALTERADO', acrescenta('js/api.js', "      method: 'POST',")],
  'header novo': ['TRANSPORTE_ALTERADO', acrescenta('js/api.js', "      headers: { x: '1' },")],
  'cache do transporte removido': ['TRANSPORTE_ALTERADO', em('js/api.js', f => ({ patch: f.patch.replace('\n+    cache: \'no-store\',', '') }))],
  'sinal da sessão descartado': ['TRANSPORTE_ALTERADO', em('js/api.js', f => ({ patch: f.patch.replace('let requestSignal = context.signal;', 'let requestSignal = options.signal;') }))],
  'app.js além do inicializador': ['APP_ALEM_DO_INICIALIZADOR', acrescenta('js/app.js', '    apagarTudo();')],
  'CSS removido': ['CSS_ALEM_DO_ACRESCIMO', em('painel-lentes.css', { patch: hunk('-.hidden{display:none}') })],
  'HTML com script': ['CODIGO_ATIVO', acrescenta('index.html', '<script src="x.js"></script>')]
};
for (const [nome, [codigo, estragar]] of Object.entries(reprovados)) test(`UI_CONSULTA_EXISTENTE reprova · ${nome}`, async () => {
  const { r } = await nova(estragar(consulta()));
  assert.equal(r.candidata.classe, 'UI_CONSULTA_EXISTENTE'); assert.equal(r.candidata.situacao, 'REPROVADA'); assert.notEqual(r.decisao, 'PASS_CANDIDATE');
  assert.ok(r.candidata.reprovas.some(x => x.startsWith(codigo)), `esperado ${codigo}, veio ${r.candidata.reprovas}`);
});
const semProvaNaBase = {
  'rota ausente na base': m => { m.rotas = rotas('const x = 1;'); },
  'rota comentada na base': m => { m.rotas = rotas(`// ${ROTA}`); },
  'rota com outra permissão': m => { m.rotas = rotas(ROTA.replace('painel:financeiro', 'painel:ver')); },
  'rota que não é GET': m => { m.rotas = rotas(ROTA.replace('router.get', 'router.post')); },
  'fonte das rotas indisponível': m => { m.falha.rotas = 'HTTP 403'; }
};
for (const [nome, estragar] of Object.entries(semProvaNaBase)) test(`UI_CONSULTA_EXISTENTE reprova · ${nome}`, async () => {
  const { r } = await nova(consulta(), estragar);
  assert.equal(r.candidata.situacao, 'REPROVADA'); assert.ok(r.candidata.reprovas.some(x => x.startsWith('ENDPOINT_NAO_COMPROVADO')), String(r.candidata.reprovas));
});
const faltas = {
  'head obsoleto no CI': ['GATES_NO_MERGE', m => { m.logs[1] = log(VELHO, MAIN, 'full'); }],
  'base avançou': ['GATES_NO_MERGE', m => { m.main.commit.sha = VELHO; }],
  'diff trocado durante a coleta': ['PR_ESTAVEL', m => { m.aoFinal = x => { x.pr.head.sha = VELHO; }; }],
  'gate ausente': ['GATES_NO_MERGE', m => { m.checks = m.checks.filter(c => c.name !== ACTIONS[0]); }],
  'gate vermelho': ['GATES_NO_MERGE', m => { m.checks[0].conclusion = 'failure'; }],
  'auto-revisão': ['REVISOR_INDEPENDENTE', m => { m.reviews = [revisao({ user: { login: 'autora' } })]; }]
};
for (const [nome, [falta, estragar]] of Object.entries(faltas)) test(`UI_CONSULTA_EXISTENTE sem evidência · ${nome}`, async () => {
  const { r } = await nova(consulta(), estragar);
  assert.equal(r.candidata.classe, 'UI_CONSULTA_EXISTENTE');
  assert.ok(r.candidata.evidencias_ausentes.includes(falta), String(r.candidata.evidencias_ausentes)); assert.equal(r.candidata.homologada, false);
});

// ---------- HOPE-LEAN-CD-SOURCES-01: saúde do monitor em sombra. Formato copiado do run 51814699351 (job 160187585811); SHA e horários trocados. ----------
const CURL = 'curl --fail --silent --show-error --retry 4 --retry-delay 15 --retry-all-errors --max-time 60 \\', SAUDE_URL = '  https://hopeos-v1.onrender.com/api/health';
const cor = t => `\u001b[36;1m${t}\u001b[0m`;
const corpoSaude = (extra = {}) => JSON.stringify({ ok: true, app: 'HOPE OS V1 API', time: '2026-12-23T11:40:06.874Z', commit_sha: MAIN, ...extra });
const logMonitor = (saida = [corpoSaude()], hora = '11:40:06.8882312') => '\uFEFF' + [
  ['11:40:06.2447636', "Current runner version: '2.338.2'"], ['11:40:06.2792706', 'Complete job name: producao'],
  ['11:40:06.3474485', `##[group]Run ${CURL}`], ['11:40:06.3475537', cor(CURL)], ['11:40:06.3476301', cor(SAUDE_URL)], ['11:40:06.7777000', 'shell: /usr/bin/bash -e {0}'], ['11:40:06.7777798', '##[endgroup]'],
  ...saida.map(l => [hora, l]),
  ['11:40:06.8966325', "##[group]Run status=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 60 \\"], ['11:40:06.8999105', '##[endgroup]'], ['11:40:07.4977367', 'status do login com credencial inválida: 401'],
  ['11:40:07.5017512', '##[group]Run curl --fail --silent --show-error --output /dev/null --max-time 60 https://hudson-f-lima.github.io/HopeOs-v1/'], ['11:40:07.5048241', '##[endgroup]'], ['11:40:07.7956923', 'Cleaning up orphan processes']
].map(([h, l]) => `2026-12-23T${h}Z ${l}`).join('\n') + '\n';
const PASSOS = ['Set up job', 'API responde (tolera o serviço acordando)', 'Login alcança o Supabase (401 = no ar; 503 = banco pausado ou fora)', 'PWA publicada', 'Complete job'];
function mundoSaude() {
  const m = mundo();
  m.render = [{ id: 'dep-2', status: 'live', createdAt: '2026-12-23T10:00:00Z', finishedAt: '2026-12-23T10:01:00Z', commit: { id: MAIN } }, { id: 'dep-1', status: 'deactivated', createdAt: '2026-12-22T10:00:00Z', finishedAt: '2026-12-22T10:01:00Z', commit: { id: VELHO } }];
  Object.assign(m.monitor.workflow_runs[0], { id: 9000, name: 'Monitor de produção', path: '.github/workflows/monitor.yml', run_attempt: 1, repository: { full_name: REPO }, head_repository: { full_name: REPO } });
  m.jobs = { total_count: 1, jobs: [{ id: 9001, run_id: 9000, run_attempt: 1, name: 'producao', workflow_name: 'Monitor de produção', head_sha: MAIN, head_branch: 'main', status: 'completed', conclusion: 'success',
    steps: PASSOS.map((name, i) => ({ name, number: i + 1, status: 'completed', conclusion: 'success', started_at: '2026-12-23T11:40:06Z', completed_at: `2026-12-23T11:40:0${i < 2 ? 6 : 7}Z` })) }] };
  m.fluxo = { type: 'file', path: '.github/workflows/monitor.yml', sha: '24ab37adb0f45cc7310d79867280dcc3e6381044' };
  m.logs[9001] = logMonitor();
  return m;
}
test('saúde em sombra: monitor, deploy, Pages e SHA coerentes comprovam o commit servido', async () => {
  const m = mundoSaude(), r = await avaliar(m);
  assert.deepEqual(r.saude_sombra, { efeito: 'SO_COMMIT_DA_API', estado: 'COMPROVADA', motivos: [], commit_sha: MAIN, observado_em: '2026-12-23T11:40:06.874Z', expira_em: '2026-12-23T12:40:06.874Z', run_id: 9000, job_id: 9001, deploy: { estado: 'CONFIRMADO', id: 'dep-2' } });
  assert.deepEqual(r.certificado.saude, r.saude_sombra, 'o certificado leva a prova lida');
  assert.ok(m.chamadas.includes(`${R}/contents/.github/workflows/monitor.yml?ref=${MAIN}`), 'workflow lido no SHA da main');
});
const run0 = extra => m => Object.assign(m.monitor.workflow_runs[0], extra), job0 = extra => m => Object.assign(m.jobs.jobs[0], extra);
const diz = (...saida) => m => { m.logs[9001] = logMonitor(saida); };
// aoFinal roda a cada releitura do PR: a 1ª é a do gate (ev.fim), a 2ª é a da saúde, depois de todas as fontes.
const naUltima = f => { let n = 0; return m => { if (++n === 2) f(m); }; };
const semSaude = {
  'sem execução do monitor': ['RUN_INVALIDO', m => { m.monitor.workflow_runs = []; }],
  'run sem id': ['RUN_INVALIDO', run0({ id: undefined })],
  'run de outro workflow': ['RUN_INVALIDO', run0({ path: '.github/workflows/ci.yml' })],
  'run disparado por PR': ['RUN_INVALIDO', run0({ event: 'pull_request' })],
  'run de outra branch': ['RUN_INVALIDO', run0({ head_branch: 'x' })],
  'run de outro SHA': ['RUN_INVALIDO', run0({ head_sha: VELHO })],
  'run de fork': ['RUN_INVALIDO', run0({ head_repository: { full_name: 'outro/HopeOs-v1' } })],
  'run de outro repositório': ['RUN_INVALIDO', run0({ repository: { full_name: 'outro/HopeOs-v1' } })],
  'run em andamento': ['RUN_INVALIDO', run0({ status: 'in_progress', conclusion: null })],
  'run vermelho': ['RUN_INVALIDO', run0({ conclusion: 'failure' })],
  'job de outro run': ['JOB_INVALIDO', job0({ run_id: 1 })],
  'job de outra tentativa': ['JOB_INVALIDO', job0({ run_attempt: 2 })],
  'job de outro SHA': ['JOB_INVALIDO', job0({ head_sha: VELHO })],
  'job com outro nome': ['JOB_INVALIDO', job0({ name: 'outro' })],
  'dois jobs': ['JOB_INVALIDO', m => { m.jobs.jobs.push({ ...m.jobs.jobs[0], id: 9002 }); m.jobs.total_count = 2; }],
  'lista de jobs cortada': ['JOB_INVALIDO', m => { m.jobs.total_count = 2; }],
  'dois jobs com total de um': ['JOB_INVALIDO', m => { m.jobs.jobs.push({ ...m.jobs.jobs[0], id: 9002 }); }],
  'etapa faltando no fim': ['JOB_INVALIDO', m => { m.jobs.jobs[0].steps.pop(); }],
  'etapa a mais no fim': ['JOB_INVALIDO', m => { m.jobs.jobs[0].steps.push({ ...m.jobs.jobs[0].steps[0], number: 6 }); }],
  'etapa com outro nome': ['JOB_INVALIDO', m => { m.jobs.jobs[0].steps[1].name = 'Outra'; }],
  'etapa fora de ordem': ['JOB_INVALIDO', m => { m.jobs.jobs[0].steps[1].number = 3; }],
  'etapa da API pulada': ['JOB_INVALIDO', m => { m.jobs.jobs[0].steps[1].conclusion = 'skipped'; }],
  'etapa a mais': ['JOB_INVALIDO', m => { m.jobs.jobs[0].steps.splice(1, 0, { ...m.jobs.jobs[0].steps[0], name: 'Outra' }); }],
  'jobs sem permissão': ['FONTE_JOB', m => { m.falha['/attempts/'] = 'HTTP 403'; }],
  'workflow alterado na main': ['WORKFLOW_DIFERENTE', m => { m.fluxo.sha = VELHO; }],
  'workflow nulo': ['WORKFLOW_DIFERENTE', m => { m.fluxo = null; }],
  'workflow falso': ['WORKFLOW_DIFERENTE', m => { m.fluxo = false; }],
  'workflow em texto vazio': ['WORKFLOW_DIFERENTE', m => { m.fluxo = ''; }],
  'workflow em lista': ['WORKFLOW_DIFERENTE', m => { m.fluxo = [m.fluxo]; }],
  'workflow sem SHA': ['WORKFLOW_DIFERENTE', m => { delete m.fluxo.sha; }],
  'workflow de outro tipo': ['WORKFLOW_DIFERENTE', m => { m.fluxo.type = 'symlink'; }],
  'workflow de outro caminho': ['WORKFLOW_DIFERENTE', m => { m.fluxo.path = '.github/workflows/ci.yml'; }],
  'jobs nulo': ['JOB_INVALIDO', m => { m.jobs = null; }],
  'jobs vazio': ['JOB_INVALIDO', m => { m.jobs = {}; }],
  'workflow sem leitura': ['FONTE_WORKFLOW', m => { m.falha['workflows/monitor.yml?ref'] = 'HTTP 404'; }],
  'log sem leitura': ['FONTE_LOG', m => { m.falha['jobs/9001/logs'] = 'HTTP 410'; }],
  'log vazio': ['LOG_FORMATO', m => { m.logs[9001] = ''; }],
  'linha sem horário': ['LOG_FORMATO', m => { m.logs[9001] += 'solta\n'; }],
  'endereço consultado é outro': ['LOG_FORMATO', m => { m.logs[9001] = m.logs[9001].replace('onrender.com/api/health', 'onrender.app/api/health'); }],
  'etapa da API duas vezes': ['LOG_FORMATO', m => { m.logs[9001] += logMonitor().slice(1); }],
  'aviso junto da resposta': ['LOG_FORMATO', diz('curl: (22) The requested URL returned error: 503', corpoSaude())],
  'sem resposta da API': ['SAUDE_AUSENTE', diz()],
  'resposta em dobro': ['SAUDE_DUPLICADA', diz(corpoSaude(), corpoSaude())],
  'segunda resposta em outra etapa': ['SAUDE_DUPLICADA', m => { m.logs[9001] += `2026-12-23T11:40:07.9Z ${corpoSaude()}\n`; }],
  'JSON quebrado': ['SAUDE_MALFORMADA', diz('{"ok":true,"app":')],
  'JSON nulo': ['SAUDE_MALFORMADA', diz('null')],
  'chave repetida': ['SAUDE_MALFORMADA', diz(corpoSaude().replace('{', '{"ok":false,'))],
  'campo a mais': ['SAUDE_MALFORMADA', diz(corpoSaude({ x: 1 }))],
  'ok falso': ['SAUDE_MALFORMADA', diz(corpoSaude({ ok: false }))],
  'ok em texto': ['SAUDE_MALFORMADA', diz(corpoSaude({ ok: 'true' }))],
  'outro app': ['SAUDE_MALFORMADA', diz(corpoSaude({ app: 'OUTRO' }))],
  'API sem SHA': ['SAUDE_SEM_SHA', diz(corpoSaude({ commit_sha: null }))],
  'SHA abreviado': ['SAUDE_SEM_SHA', diz(corpoSaude({ commit_sha: MAIN.slice(0, 7) }))],
  'API serve outro commit': ['SAUDE_DE_OUTRO_SHA', diz(corpoSaude({ commit_sha: VELHO }))],
  'horário inválido': ['SAUDE_MALFORMADA', diz(corpoSaude({ time: '23/12/2026 11:40' }))],
  'horário sem milissegundos': ['SAUDE_MALFORMADA', diz(corpoSaude({ time: '2026-12-23T11:40:06Z' }))],
  'horário da API adiantado do log': ['HORARIO_INCOERENTE', diz(corpoSaude({ time: '2026-12-23T11:41:00.000Z' }))],
  'horário da API antigo (resposta em cache)': ['HORARIO_INCOERENTE', diz(corpoSaude({ time: '2026-12-23T11:30:00.000Z' }))],
  'resposta antes de a etapa começar': ['HORARIO_INCOERENTE', m => { m.jobs.jobs[0].steps[1].started_at = '2026-12-23T11:40:07Z'; m.jobs.jobs[0].steps[1].completed_at = '2026-12-23T11:40:08Z'; }],
  'resposta fora da janela da etapa': ['HORARIO_INCOERENTE', m => { m.logs[9001] = logMonitor([corpoSaude()], '11:40:20.0000000'); }],
  'Render serve outro commit': ['DEPLOY_NAO_CONFIRMA', m => { m.render[0].commit.id = VELHO; }],
  'deploy novo em andamento': ['DEPLOY_NAO_CONFIRMA', m => { m.render.unshift({ id: 'dep-3', status: 'build_in_progress', createdAt: '2026-12-23T11:59:00Z', commit: { id: MAIN } }); }],
  'dois deploys live': ['DEPLOY_NAO_CONFIRMA', m => { m.render[1].status = 'live'; }],
  'deploy sem horário de término': ['DEPLOY_NAO_CONFIRMA', m => { delete m.render[0].finishedAt; }],
  'deploy terminou depois da leitura': ['DEPLOY_NAO_CONFIRMA', m => { m.render[0].finishedAt = '2026-12-23T11:50:00Z'; }],
  'Pages em outro SHA': ['PAGES_NAO_CONFIRMA', m => { m.deployments[0].sha = VELHO; }],
  'Pages com falha': ['PAGES_NAO_CONFIRMA', m => { m.deployStatus[0].state = 'failure'; }],
  'Pages publicado depois da leitura': ['PAGES_NAO_CONFIRMA', m => { m.deployStatus[0].created_at = '2026-12-23T11:50:00Z'; }],
  'main mudou durante a coleta': ['MAIN_MUDOU', m => { m.aoFinal = x => { x.main.commit.sha = VELHO; }; }],
  'head mudou durante a coleta': ['HEAD_MUDOU', m => { m.aoFinal = x => { x.pr.head.sha = VELHO; }; }],
  'main mudou depois da coleta': ['MAIN_MUDOU', m => { m.aoFinal = naUltima(x => { x.main.commit.sha = VELHO; }); }],
  'head mudou depois da coleta': ['HEAD_MUDOU', m => { m.aoFinal = naUltima(x => { x.pr.head.sha = VELHO; }); }],
  'merge recalculado depois da coleta': ['MERGE_MUDOU', m => { m.aoFinal = naUltima(x => { x.pr.merge_commit_sha = VELHO; }); }],
  'PR fechado depois da coleta': ['ESTADO_MUDOU', m => { m.aoFinal = naUltima(x => { x.pr.state = 'closed'; }); }],
  'PR voltou a rascunho depois da coleta': ['DRAFT_MUDOU', m => { m.aoFinal = naUltima(x => { x.pr.draft = true; }); }],
  'reconferência sem leitura': ['FONTE_FIM', m => { m.aoFinal = naUltima(x => { x.falha['branches/main'] = 'HTTP 500'; }); }],
  'reconferência malformada': ['FONTE_FIM', m => { m.aoFinal = naUltima(x => { x.main = null; }); }],
  'main mudou e voltou durante a coleta': ['MAIN_MUDOU', m => { let n = 0; m.aoFinal = x => { x.main.commit.sha = ++n === 1 ? VELHO : MAIN; }; }],
  'reconferência com SHA malformado': ['FONTE_FIM', m => { m.aoFinal = naUltima(x => { x.main.commit.sha = 'abc'; }); }],
  'PR sem leitura': ['FONTE_BASE', m => { m.falha['pulls/7'] = 'HTTP 403'; }]
};
for (const [nome, [codigo, estragar]] of Object.entries(semSaude)) test(`saúde em sombra indisponível · ${nome}`, async () => {
  const m = mundoSaude(); estragar(m); const s = (await avaliar(m)).saude_sombra;
  assert.deepEqual(s, { efeito: 'SO_COMMIT_DA_API', estado: 'INDISPONIVEL', motivos: s.motivos }); assert.ok(s.motivos.includes(codigo), `esperado ${codigo}, veio ${s.motivos}`);
});
test('saúde em sombra: vale 60 minutos a partir da leitura da API, não do run', async () => {
  const em = async hora => (await avaliarPr(7, deps(apiDe(mundoSaude()), { agora: new Date(hora) }))).saude_sombra;
  assert.equal((await em('2026-12-23T12:40:06.874Z')).estado, 'COMPROVADA');
  assert.deepEqual((await em('2026-12-23T12:40:06.875Z')).motivos, ['SAUDE_VENCIDA']);
  assert.deepEqual((await em('2026-12-23T11:40:06.800Z')).motivos, ['SAUDE_FUTURA']);
});
test('saúde: na CLI só retira o MONITOR_SEM_SHA_DE_PRODUCAO; flags seguem bloqueadas, e log de run recusado não é lido', async () => {
  const cli = async m => avaliarPr(7, { api: apiDe(m), agora: AGORA });
  const boa = await cli(mundoSaude()), m = mundoSaude(); diz('x')(m); const ruim = await cli(m);
  assert.deepEqual([boa.saude_sombra.estado, ruim.saude_sombra.estado], ['COMPROVADA', 'INDISPONIVEL']);
  assert.deepEqual([codigos(boa), codigos(ruim)], [[], ['MONITOR_SEM_SHA_DE_PRODUCAO']]);
  for (const r of [boa, ruim]) { assert.deepEqual([r.modo, r.autoriza_release, r.automacao_permitida], ['SOMBRA', false, false]); assert.equal(r.bloqueios_automacao.length, 2); }
  assert.notEqual(boa.certificado.evidencia_sha256, ruim.certificado.evidencia_sha256, 'a saúde decide, então entra no certificado');
  const f = mundoSaude(); run0({ event: 'pull_request' })(f); await avaliar(f); assert.ok(!f.chamadas.some(c => /9000|9001/.test(c)));
  const w = mundoSaude(); w.fluxo.sha = VELHO; await avaliar(w); assert.ok(!w.chamadas.some(c => /9001/.test(c)), 'log não lido com workflow diferente');
});
test('saúde em sombra: main e head são relidos por último, e a mudança tardia derruba a saúde', async () => {
  const m = mundoSaude(), normal = await avaliar(m); assert.deepEqual(m.chamadas.slice(-2), [`${R}/pulls/7`, `${R}/branches/main`]);
  assert.ok(m.chamadas.indexOf(`${R}/actions/jobs/9001/logs`) < m.chamadas.length - 2);
  const t = mundoSaude(); t.aoFinal = naUltima(x => { x.pr.head.sha = VELHO; x.main.commit.sha = VELHO; }); const tardia = await avaliar(t);
  assert.deepEqual(tardia.saude_sombra.motivos, ['HEAD_MUDOU', 'MAIN_MUDOU']);
  assert.equal(normal.saude_sombra.estado, 'COMPROVADA');
});
test('saúde: merge, estado e rascunho mudados depois das consultas lentas são HALT na CLI', async () => {
  for (const muda of [x => { x.pr.merge_commit_sha = VELHO; }, x => { x.pr.state = 'closed'; }, x => { x.pr.draft = true; }]) {
    const m = mundoSaude(); m.aoFinal = naUltima(muda); const r = await avaliarPr(7, { api: apiDe(m), agora: AGORA });
    assert.equal(r.decisao, 'HALT'); assert.deepEqual(codigos(r), ['MONITOR_SEM_SHA_DE_PRODUCAO']);
  }
});
test('saúde em sombra: log nulo é indisponível com motivo', async () => {
  const api = apiDe(mundoSaude()), nulo = async c => c.includes('/9001/') ? null : api.texto(c);
  assert.deepEqual((await avaliarPr(7, deps({ ...api, texto: nulo }))).saude_sombra, { efeito: 'SO_COMMIT_DA_API', estado: 'INDISPONIVEL', motivos: ['LOG_FORMATO'] });
});
test('saúde em sombra: o cliente só lê o job da tentativa e o workflow por SHA', async () => {
  const api = criarApi(async () => '{}');
  for (const c of ['actions/runs/9000/attempts/1/jobs?per_page=100', `contents/.github/workflows/monitor.yml?ref=${MAIN}`]) await api.json(`${R}/${c}`);
  for (const c of ['actions/runs/9000/rerun', 'actions/runs/9000', 'contents/.github/workflows/monitor.yml?ref=main', `contents/.github/workflows/ci.yml?ref=${MAIN}`]) await assert.rejects(api.json(`${R}/${c}`), /caminho recusado/);
});

// ---------- HOPE-LEAN-SIMPLIFY-01: menos bloqueio falso, com prova. ----------
/** Caso real de 25/12: a main anda só em .github e o Render segue no commit anterior, com a mesma árvore de backend/. */
const raiz = (commit, extra = {}) => ({ sha: commit, truncated: false, tree: Object.entries({ '.github': commit, '.node-version': sha('1'), backend: sha('2'), 'render.yaml': sha('3'), ...extra }).map(([path, s]) => ({ path, mode: '040000', type: 'tree', sha: s })) });
const [T_MAIN, T_VELHO] = ['4', '5'].map(sha); // árvore e commit têm SHAs diferentes, como no Git
const doGit = (commit, arvore) => ({ sha: commit, tree: { sha: arvore } });
function mundoEfetivo(estragar = () => {}) {
  const m = mundoSaude(); m.render[0].commit.id = VELHO; m.render[1].commit.id = HEAD; m.logs[9001] = logMonitor([corpoSaude({ commit_sha: VELHO })]);
  m.commitsGit = { [MAIN]: doGit(MAIN, T_MAIN), [VELHO]: doGit(VELHO, T_VELHO) }; m.arvores = { [T_MAIN]: raiz(T_MAIN), [T_VELHO]: raiz(T_VELHO) };
  estragar(m); return m;
}
const daCli = async m => avaliarPr(7, { api: apiDe(m), agora: AGORA });
const comBackend = m => { e2eCompleto(m); comArquivos(m, ...guarda()); };
test('SIMPLIFY API em outro commit com a mesma árvore: sem halt do monitor nem da API; segue exigindo o Owner', async () => {
  const doc = await daCli(mundoEfetivo()); assert.deepEqual([codigos(doc), doc.decisao, doc.saude_sombra.commit_sha], [[], 'PASS_CANDIDATE', VELHO]);
  const api = await daCli(mundoEfetivo(comBackend)); assert.deepEqual([codigos(api), api.decisao], [[], 'REQUIRES_OWNER']);
  assert.ok(api.candidata.evidencias_ausentes.includes('RECUPERACAO_NAO_ENSAIADA')); assert.deepEqual([api.autoriza_release, api.automacao_permitida], [false, false]);
});
test('SIMPLIFY sem Render: a saúde lida segue comprovada e com prova no certificado; o deploy fica sem fonte e barra backend', async () => {
  const semRender = m => { delete m.render; }, doc = await daCli(mundoEfetivo(semRender));
  const prova = { efeito: 'SO_COMMIT_DA_API', estado: 'COMPROVADA', motivos: [], commit_sha: VELHO, observado_em: '2026-12-23T11:40:06.874Z', expira_em: '2026-12-23T12:40:06.874Z', run_id: 9000, job_id: 9001, deploy: { estado: 'SEM_FONTE', id: null } };
  assert.deepEqual([codigos(doc), doc.decisao, doc.saude_sombra, doc.certificado.saude], [[], 'PASS_CANDIDATE', prova, prova]);
  const api = await daCli(mundoEfetivo(m => { comBackend(m); semRender(m); })); assert.deepEqual([codigos(api), api.decisao], [['CD_API_DESCONHECIDO'], 'HALT']);
});
test('SIMPLIFY nenhuma saúde indisponível chega a PASS_CANDIDATE, com ou sem Render', async () => {
  for (const [nome, [, estragar]] of Object.entries(semSaude)) for (const semRender of [false, true]) {
    const m = mundoSaude(); if (!semRender) estragar(m); else if (/Render|deploy/.test(nome)) continue; else { estragar(m); delete m.render; }
    const r = await avaliarPr(7, { api: apiDe(m), agora: AGORA }); assert.deepEqual([r.saude_sombra.estado, r.decisao], ['INDISPONIVEL', 'HALT'], nome); assert.ok(codigos(r).includes('MONITOR_SEM_SHA_DE_PRODUCAO'), nome);
  }
});
for (const [nome, estragar] of Object.entries({
  'backend mudou': m => { m.arvores[T_MAIN] = raiz(T_MAIN, { backend: sha('9') }); },
  'render.yaml mudou': m => { m.arvores[T_MAIN] = raiz(T_MAIN, { 'render.yaml': sha('9') }); },
  'versão do Node mudou': m => { m.arvores[T_MAIN] = raiz(T_MAIN, { '.node-version': sha('9') }); },
  'árvore da API ilegível': m => { delete m.arvores[T_VELHO]; },
  'árvore da main ilegível': m => { m.falha[`git/trees/${T_MAIN}`] = 'HTTP 403'; },
  'árvore nula': m => { m.arvores[T_VELHO] = { sha: T_VELHO, truncated: false, tree: null }; },
  'árvore cortada': m => { m.arvores[T_VELHO].truncated = true; },
  'árvore de outro SHA': m => { m.arvores[T_VELHO].sha = HEAD; },
  'árvore com o SHA do commit': m => { m.arvores[T_VELHO].sha = VELHO; },
  'commit ilegível': m => { m.falha[`git/commits/${VELHO}`] = 'HTTP 403'; },
  'commit ausente': m => { delete m.commitsGit[VELHO]; },
  'commit nulo': m => { m.commitsGit[VELHO] = null; },
  'commit de outro SHA': m => { m.commitsGit[VELHO].sha = HEAD; },
  'commit sem árvore': m => { delete m.commitsGit[VELHO].tree; },
  'commit com árvore malformada': m => { m.commitsGit[VELHO].tree.sha = 'abc'; m.arvores.abc = raiz('abc'); },
  'commit aponta para árvore de outro backend': m => { m.commitsGit[VELHO].tree.sha = sha('6'); m.arvores[sha('6')] = raiz(sha('6'), { backend: sha('9') }); },
  'backend sem SHA nos dois lados': m => { for (const t of Object.values(m.arvores)) delete t.tree.find(e => e.path === 'backend').sha; },
  'sem backend nos dois lados': m => { for (const t of Object.values(m.arvores)) t.tree = t.tree.filter(e => e.path !== 'backend'); }
})) test(`SIMPLIFY árvore não comprovada é HALT · ${nome}`, async () => {
  const r = await daCli(mundoEfetivo(m => { comBackend(m); estragar(m); }));
  assert.deepEqual(codigos(r).sort(), ['CD_API_DESCONHECIDO', 'MONITOR_SEM_SHA_DE_PRODUCAO']); assert.equal(r.decisao, 'HALT');
});
test('SIMPLIFY o monitor leu um commit e o Render serve outro, mesmo com árvores iguais: HALT', async () => {
  const r = await daCli(mundoEfetivo(m => { m.logs[9001] = logMonitor([corpoSaude()]); })); assert.deepEqual(r.saude_sombra.motivos, ['DEPLOY_NAO_CONFIRMA']); assert.deepEqual(codigos(r), ['MONITOR_SEM_SHA_DE_PRODUCAO']);
});
test('SIMPLIFY saúde vencida volta a ser HALT, mesmo com run ainda na janela', async () => {
  const m = mundoEfetivo(x => { x.monitor.workflow_runs[0].created_at = '2026-12-23T11:41:00Z'; }), r = await avaliarPr(7, { api: apiDe(m), agora: new Date('2026-12-23T12:40:30Z') });
  assert.deepEqual(r.saude_sombra.motivos, ['SAUDE_VENCIDA']); assert.deepEqual(codigos(r), ['MONITOR_SEM_SHA_DE_PRODUCAO']);
});
for (const [nome, [codigo, estragar]] of Object.entries({
  'gate vermelho': ['CHECK_NAO_PASS', m => { m.checks[0].conclusion = 'failure'; }],
  'sem revisão': ['REVISAO_INDEPENDENTE_AUSENTE', m => { m.reviews = []; }],
  'revisão de outro SHA': ['REVISAO_INDEPENDENTE_AUSENTE', m => { m.reviews = [revisao({ commit_id: VELHO })]; }],
  'CI de outro merge': ['MERGE_NAO_TESTADO', m => { m.logs[1] = log(HEAD, MAIN, 'surgical', VELHO); }],
  'árvore de outro merge': ['MERGE_DIVERGENTE', m => { m.merge.parents[1].sha = VELHO; }]
})) test(`SIMPLIFY os outros controles seguem ativos · ${nome}`, async () => { const r = await daCli(mundoEfetivo(estragar)); assert.equal(r.decisao, 'HALT'); assert.ok(codigos(r).includes(codigo), codigos(r).join()); });

// Linhas reais do #264 (backend/tests/e2e/painel-periodo.e2e.js).
const chips = n => `  confere('um seletor de período no topo do Painel, antes da grade', await a.locator('#tab-dashboard #painelPeriodo .hcal-chip').count() === ${n}`;
const NOVA_ASSERCAO = `+  confere('"90 dias": chip selecionado', norm(await a.textContent('#painelPeriodo .hcal-chip.selected')) === '90 dias');`;
const e2eCom = (...ls) => [...uiLeitura().slice(0, -1), arquivo('backend/tests/e2e/painel-periodo.e2e.js', { patch: ['@@ -80,3 +80,4 @@', ' antes', ...ls, ' depois'].join('\n') })];
test('SIMPLIFY #264: contagem 6→7 com asserção nova vai para o revisor, sem aprovação', async () => {
  const r = await efeito(e2eCom(`-${chips(6)}`, `+${chips(7)}`, NOVA_ASSERCAO));
  assert.deepEqual([r.candidata.reprovas, r.candidata.situacao, r.candidata.homologada, r.decisao], [[], 'A_CONFERIR', false, 'REQUIRES_OWNER']);
  assert.ok(r.candidata.a_conferir.includes('backend/tests/e2e/painel-periodo.e2e.js: 2 linha(s)')); assert.ok(r.candidata.revisor_atesta.some(x => /contagem ampliada/.test(x)));
});
const FIN = n => `  confere('saldo', centavos === ${n});`, RBAC = n => `  confere('recepção não vê', await a.locator('.dinheiro').count() === ${n});`;
for (const [nome, ls] of Object.entries({
  'asserção removida': [`-${chips(6)}`, NOVA_ASSERCAO],
  'uma ampliada e outra removida': [`-${chips(6)}`, "-  confere('outra', ok);", `+${chips(7)}`, NOVA_ASSERCAO, NOVA_ASSERCAO],
  'contagem reduzida': [`-${chips(6)}`, `+${chips(5)}`, NOVA_ASSERCAO],
  'mesma contagem': [`-${chips(6)}`, `+${chips(6)}`, NOVA_ASSERCAO],
  'sem asserção nova': [`-${chips(6)}`, `+${chips(7)}`],
  'comparação afrouxada': [`-${chips(6)}`, `+${chips(7).replace('===', '>=')}`, NOVA_ASSERCAO],
  'comparação que já era frouxa': [`-${chips(6).replace('===', '>=')}`, `+${chips(7).replace('===', '>=')}`, NOVA_ASSERCAO],
  'sempre verdadeira': [`-${chips(6)}`, `+${chips(7)} || true`, NOVA_ASSERCAO],
  'outro elemento': [`-${chips(6)}`, `+${chips(7).replace('.hcal-chip', 'button')}`, NOVA_ASSERCAO],
  'comentada': [`-${chips(6)}`, `+  //${chips(7)}`, NOVA_ASSERCAO],
  'valor financeiro': [`-${FIN(6)}`, `+${FIN(7)}`, NOVA_ASSERCAO],
  'papel sem permissão passa a ver': [`-${RBAC(0)}`, `+${RBAC(1)}`, NOVA_ASSERCAO],
  'ampliada longe da original': [`-${chips(6)}`, ' meio', `+${chips(7)}`, NOVA_ASSERCAO],
  'ampliada com skip': [`-${chips(6)}`, `+${chips(7)}`, NOVA_ASSERCAO, "+test.skip('x');"]
})) test(`SIMPLIFY enfraquecimento de teste continua reprovado · ${nome}`, async () => {
  const r = await efeito(e2eCom(...ls)); assert.equal(r.candidata.situacao, 'REPROVADA'); assert.ok(r.candidata.reprovas.some(x => x.startsWith('TESTE_ENFRAQUECIDO')), r.candidata.reprovas.join());
});
test('SIMPLIFY a ampliação não encobre mudança financeira nem de RBAC na mesma tela', async () => {
  const teste = e2eCom(`-${chips(6)}`, `+${chips(7)}`, NOVA_ASSERCAO).at(-1);
  for (const [codigo, tela] of [['VALOR_ALTERADO', mais('  const t = dados.total * 2;')], ['RBAC_ALTERADO', menos("  if (!sessionPode('painel:financeiro')) return;")]]) {
    const r = await efeito([...uiLeitura(tela).slice(0, -1), teste]); assert.ok(r.candidata.reprovas.some(x => x.startsWith(codigo)), codigo);
  }
});
test('SIMPLIFY o cliente lê árvore só por SHA completo', async () => {
  const api = criarApi(async () => '{}'); await api.json(`${R}/git/trees/${MAIN}`);
  for (const c of ['git/trees/main', `git/trees/${MAIN}?recursive=1`, `git/trees/${MAIN.slice(1)}`]) await assert.rejects(api.json(`${R}/${c}`), /caminho recusado/);
});
