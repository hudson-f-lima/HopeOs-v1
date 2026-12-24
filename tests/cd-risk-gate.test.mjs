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
    pr: { number: 7, state: 'open', merged: false, draft: false, mergeable: true, merge_commit_sha: MERGE, changed_files: 1, title: 'docs: guia',
      body: 'Ajusta o guia.', user: { login: 'autora' }, base: { ref: 'main', sha: MAIN, repo: { full_name: REPO } }, head: { ref: 'x', sha: HEAD, repo: { full_name: REPO } } },
    main: { commit: { sha: MAIN }, protected: true, protection: { enabled: true, required_status_checks: { enforcement_level: 'everyone', checks: protegidos() } } },
    protecao: protecaoCompleta(),
    merge: { sha: MERGE, tree: { sha: sha('e') }, parents: [{ sha: MAIN }, { sha: HEAD }] },
    compare: { behind_by: 0, merge_base_commit: { sha: MAIN } }, files: [arquivo('docs/GUIA.md')], commits: [{ sha: HEAD }], abertos: [{ number: 7, head: { sha: HEAD } }],
    checks: [...ACTIONS.map((n, i) => check(i + 1, n)), check(20, 'CodeQL', 'github-advanced-security')],
    logs: {}, reviews: [revisao()], threads: [], alertas: [], outros: {},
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
    if (p.startsWith('compare/')) return m.compare;
    if (p === 'pulls/7/files') return fatia(m.files);
    if (p === 'pulls/7/commits') return fatia(m.commits);
    if (p === 'pulls/7/reviews') return fatia(m.reviews);
    if (p === 'pulls/7/ccr/review_threads') return m.threads;
    if (p === 'pulls') return fatia(m.abertos);
    if (p === `commits/${HEAD}/check-runs`) return { total_count: m.totalChecks ?? m.checks.length, check_runs: fatia(m.checks) };
    if (p === `commits/${MAIN}/check-runs`) return { total_count: m.baseChecks.length, check_runs: fatia(m.baseChecks) };
    if (p === 'code-scanning/alerts') return fatia(m.alertas);
    if (p === 'deployments') return m.deployments;
    if (p === 'deployments/5/statuses') return m.deployStatus;
    if (p === 'actions/workflows/monitor.yml/runs') return m.monitor;
    if (p === 'contents/scripts/cd-risk-gate.mjs') return m.gate;
    const job = /^actions\/jobs\/(\d+)\/logs$/.exec(p); if (job) return m.logs[job[1]] ?? '';
    const outro = /^pulls\/(\d+)$/.exec(p); if (outro && m.outros[outro[1]]) return m.outros[outro[1]];
    throw new Error('HTTP 404');
  };
  return { json: async c => responder(c), texto: async c => responder(c) };
}
// O bloqueio fixo do monitor (sem SHA de produção) fica fora só aqui, para exercitar as demais regras. A CLI não tem essa opção.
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
