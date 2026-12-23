// Prova local da rota de cancelamento do caixa em PostgreSQL 17 e PostgREST reais, em containers descartáveis.
// O SQL da guarda NÃO está nesta branch: é lido do rascunho do PR #236 no SHA fixado abaixo e conferido por hash.
// Uso (Docker ligado; nada sai da máquina; dados sintéticos): node scripts/prova-caixa-cancelamento.mjs
//
// 1. antes da guarda: cancelar responde 503 e fechar segue igual;
// 2. depois: o mesmo roteiro no banco real e no memoryBackend precisa dar a mesma transcrição;
// 3. backends antigos (main e #235) não gravam uma tentativa cancelada, o que cobre a volta só da API;
// 4. gravação e cancelamento se cruzam nas duas ordens, com espera real, e em corrida.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../', import.meta.url));
const GUARDA = { sha: '417358a9292a81797fb14dd33ef64b3781f4288c', doc: 'docs/planning/CAIXA_GUARDA_FECHAMENTO_DRAFT.md', sha256: '7d08e796136784d17c591145f0089c6f7399d1954d5b5458abd1fc600e0832cb' };
const ANTIGOS = { main: '9251c38f93a4cbc98675ac3b156eab1cf2520cb4', pr235: 'b6cb10c09f57e1a07801ece26ae46860702dadf2' };
const CANCELAR = '/caixa/fechamentos/tentativa/cancelar';
const FECHAR = '/caixa/fechamentos';
const DIA = '2026-11-10';
const espera = ms => new Promise(r => setTimeout(r, ms));

// ---------- Processo filho: uma API (a desta branch ou uma antiga) sobre o banco real ou o dublê ----------
async function filho([raiz, modo, idsJson]) {
  const ids = JSON.parse(idsJson);
  const src = createRequire(join(raiz, 'backend/src/app.js'));
  let agora = Date.parse(`${DIA}T15:00:00Z`);
  src('./config/clock').definirRelogio(() => new Date(agora));
  process.on('message', ms => { agora += ms; process.send('relogio'); });
  const { createMemoryIdentityStore, setIdentityStore } = src('./auth/identityStore');
  const pessoas = { admin: ids.A, recepcao: ids.R, profissional: ids.P };
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(pessoas).map(id => ({ id, email: `${id}@example.test`, ativo: true })),
    unidades: [{ id: ids.U, empresa_id: ids.E, ativo: true }],
    empresa_memberships: Object.entries(pessoas).map(([role, id]) => ({ id: 'm' + id, user_id: id, empresa_id: ids.E, role, status: 'ativo' })),
    membership_units: [ids.R, ids.P].map(id => ({ membership_id: 'm' + id, unit_id: ids.U }))
  }));
  src('./auth/provider').setAuthProvider({ getUser: async t => ({ id: pessoas[t.split('.')[1]] }) });
  if (modo.startsWith('memoria')) src('./dev/memoryBackend').installMemoryBackend({ empresas: [{ id: ids.E, nome: 'F' }], ...(modo === 'memoria-guarda' ? { caixa_intencoes: [] } : {}) });
  const s = http.createServer(src('./app').app).listen(0, '127.0.0.1', () => process.send(s.address().port));
}

// ---------- Roteiro único, para o banco real e para o dublê ----------
async function roteiro(post, guarda) {
  const saida = []; const pedido = { data: DIA, contadoDinheiroCentavos: 5000, fundoTrocoCentavos: 0, observacao: 'Sobra conferida' };
  const anota = (nome, r) => saida.push([nome, r.status, r.body.error?.code || r.body.data?.estado || (r.body.data?.idempotente === undefined ? '-' : `idempotente=${r.body.data.idempotente}`), r.body.error?.details ?? null]);
  const passo = async (nome, papel, rota, body) => { const r = await post(papel, rota, body); anota(nome, r); return r; };
  const a = { ...pedido, idempotencyKey: 'a' }; const b = { ...pedido, idempotencyKey: 'b' };
  await passo('recepção fecha', 'recepcao', FECHAR, a);
  await passo('repete o fechamento', 'recepcao', FECHAR, a);
  await passo('cancela', 'recepcao', CANCELAR, b);
  if (!guarda) { await passo('sem a guarda, o envio grava', 'recepcao', FECHAR, b); return saida; }
  await passo('cancela o já gravado', 'recepcao', CANCELAR, a);
  await passo('repete o cancelamento com espaços nas pontas', 'recepcao', CANCELAR, { ...b, observacao: '\u00a0 Sobra conferida \u3000' });
  await passo('envio atrasado do cancelado', 'recepcao', FECHAR, b);
  for (const [nome, papel, muda] of [['outra pessoa', 'admin', {}], ['outro valor', 'recepcao', { contadoDinheiroCentavos: 1 }], ['outro fundo', 'recepcao', { fundoTrocoCentavos: 1 }], ['outro dia', 'recepcao', { data: '2026-11-09' }], ['outro texto', 'recepcao', { observacao: 'vSobra conferida' }]]) {
    await passo(`cancela gravado: ${nome}`, papel, CANCELAR, { ...a, ...muda });
    await passo(`cancela cancelado: ${nome}`, papel, CANCELAR, { ...b, ...muda });
  }
  await passo('reenvia gravado alheio', 'admin', FECHAR, a);
  await passo('reenvia cancelado alheio', 'admin', FECHAR, b);
  const nulo = { ...pedido, observacao: undefined, idempotencyKey: 'c' };
  await passo('cancela sem justificativa', 'recepcao', CANCELAR, nulo);
  await passo('repete com texto vazio', 'recepcao', CANCELAR, { ...nulo, observacao: '' });
  await passo('repete só com espaços', 'recepcao', CANCELAR, { ...nulo, observacao: ' \n' });
  await passo('profissional não cancela', 'profissional', CANCELAR, b);
  await passo('campo proibido', 'recepcao', CANCELAR, { ...b, empresaId: 'x' });
  await passo('sem o dia', 'recepcao', CANCELAR, { ...b, data: undefined });
  await passo('fechamento novo, com outra chave', 'recepcao', FECHAR, { ...pedido, idempotencyKey: 'd' });
  return saida;
}

async function principal() {
  let ruim = 0; const ok = (nome, v, extra = '') => { if (!v) ruim++; console.log(`${v ? 'OK    ' : 'FALHOU'} ${nome}${extra === '' ? '' : ' | ' + extra}`); };
  const git = (...a) => execFileSync('git', ['-C', RAIZ, ...a], { maxBuffer: 1 << 28 });
  const doc = git('show', `${GUARDA.sha}:${GUARDA.doc}`);
  const hash = createHash('sha256').update(doc).digest('hex');
  if (hash !== GUARDA.sha256) throw new Error(`O rascunho da guarda não é o esperado: ${hash}`);
  const UP = doc.toString().match(/<!-- up -->\n```sql\n([\s\S]*?)\n```/)[1];

  const pasta = mkdtempSync(join(tmpdir(), 'prova-caixa-')); const nome = `prova-caixa-${process.pid}`; const filhos = []; const servidores = [];
  const segredo = randomBytes(32).toString('hex'); const [portaPg, portaRest] = [20000 + process.pid % 20000, 40001 + process.pid % 20000];
  const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const psql = (sql, banco = 'prova') => execFileSync('docker', ['exec', '-i', `${nome}-pg`, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(portaPg), '-U', 'postgres', '-d', banco], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  try {
    docker('run', '-d', '--name', `${nome}-pg`, '--network', 'host', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17', '-c', 'listen_addresses=127.0.0.1', '-c', `port=${portaPg}`);
    for (let i = 0; ; i++) { try { psql('select 1', 'postgres'); break; } catch (err) { if (i > 60) throw err; await espera(500); } }
    psql('create database prova', 'postgres');
    const migrations = readdirSync(join(RAIZ, 'supabase/migrations')).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort();
    for (const f of ['supabase/tests/supabase_shim.sql', ...migrations.map(m => `supabase/migrations/${m}`)]) psql(readFileSync(join(RAIZ, f), 'utf8'));
    psql('create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator; grant usage on schema public to anon, authenticated, service_role;');
    docker('run', '-d', '--name', `${nome}-rest`, '--network', 'host', '-e', `PGRST_DB_URI=postgres://authenticator@127.0.0.1:${portaPg}/prova`, '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', `PGRST_JWT_SECRET=${segredo}`, '-e', 'PGRST_SERVER_HOST=127.0.0.1', '-e', `PGRST_SERVER_PORT=${portaRest}`, 'postgrest/postgrest:v12.2.12');
    console.log(`Base: PostgreSQL ${psql('show server_version')}, PostgREST 12.2.12, ${migrations.length} migrations, guarda de ${GUARDA.sha.slice(0, 7)}`);

    // O supabase-js chama /rest/v1; o PostgREST puro atende na raiz.
    const gw = http.createServer((q, r) => { const p = http.request({ host: '127.0.0.1', port: portaRest, path: q.url.replace('/rest/v1', '') || '/', method: q.method, headers: q.headers }, z => { r.writeHead(z.statusCode, z.headers); z.pipe(r); }); p.on('error', () => { r.writeHead(502); r.end(); }); q.pipe(p); }).listen(0, '127.0.0.1');
    servidores.push(gw); await new Promise(r => gw.once('listening', r));
    const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const cab = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 3600 })}`;
    const env = { PATH: process.env.PATH, HOME: pasta, APP_TIMEZONE: 'America/Sao_Paulo', NO_PROXY: '127.0.0.1', SUPABASE_URL: `http://127.0.0.1:${gw.address().port}`, SUPABASE_SECRET_KEY: `${cab}.${createHmac('sha256', segredo).update(cab).digest('base64url')}` };
    const rest = (caminho, init = {}) => fetch(env.SUPABASE_URL + '/rest/v1' + caminho, { ...init, headers: { authorization: 'Bearer ' + env.SUPABASE_SECRET_KEY, 'content-type': 'application/json' } });

    // Cada API sobe com uma empresa própria.
    async function subir(raiz, modo) {
      const ids = Object.fromEntries(['E', 'A', 'R', 'P', 'U'].map(k => [k, randomUUID()]));
      if (modo === 'real') psql(`insert into empresas (id, nome) values ('${ids.E}', 'F'); insert into app_users (id, nome) values ('${ids.A}', 'F'), ('${ids.R}', 'F'), ('${ids.P}', 'F'); insert into empresa_memberships (empresa_id, user_id, role) values ('${ids.E}', '${ids.A}', 'admin'), ('${ids.E}', '${ids.R}', 'recepcao'), ('${ids.E}', '${ids.P}', 'profissional');`);
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--filho', raiz, modo, JSON.stringify(ids)], { env, cwd: raiz, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      filhos.push(p); let erros = ''; p.stderr.on('data', d => { erros += d; });
      const porta = await new Promise((r, j) => { p.once('message', r); p.once('exit', c => j(new Error(`API não subiu (${c}): ${erros.slice(-400)}`))); });
      const post = async (papel, rota, body) => {
        const r = await fetch(`http://127.0.0.1:${porta}/api${rota}`, { method: 'POST', headers: { authorization: `Bearer h.${papel}.s`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => ({})) }; // rota inexistente responde HTML
      };
      const avancar = ms => new Promise(r => { p.once('message', r); p.send(ms); });
      return { ids, post, avancar, linhas: k => Number(psql(`select count(*) from caixa_fechamentos where empresa_id = '${ids.E}' and idempotency_key = '${k}'`)) };
    }
    const doctor = async () => {
      const { runDoctor } = createRequire(import.meta.url)(join(RAIZ, 'backend/scripts/ops/doctor.js'));
      const r = await runDoctor({ env: { ...env, SUPABASE_URL: 'https://provaprovaprovaprova.supabase.co' }, expectedRef: 'provaprovaprovaprova', supabaseEndpoint: env.SUPABASE_URL });
      return r.checks.find(c => c.id === 'db.caixa_guarda')?.level;
    };

    for (let i = 0; (await rest('/').catch(() => ({}))).status !== 200; i++) { if (i > 40) throw new Error('PostgREST não subiu.'); await espera(250); }

    // 1. Antes da guarda.
    const nova = await subir(RAIZ, 'real'); const semGuarda = await subir(RAIZ, 'memoria');
    const antes = await roteiro(nova.post, false);
    ok('sem a guarda: cancelar dá 503 e o envio ainda grava', antes[2][2] === 'CAIXA_CANCELAMENTO_INDISPONIVEL' && antes[3][1] === 201 && nova.linhas('b') === 1);
    ok('sem a guarda: banco real e dublê iguais', JSON.stringify(antes) === JSON.stringify(await roteiro(semGuarda.post, false)));
    ok('doctor: guarda ausente é aviso, não falha', await doctor() === 'INFO', await doctor());

    psql(UP);
    ok('banco à frente da API: tentativa anterior à guarda aparece como EFETIVADA', psql(`select estado from caixa_intencoes where empresa_id = '${nova.ids.E}' and chave = 'b'`) === 'EFETIVADA');
    psql("notify pgrst, 'reload schema'");
    for (let i = 0; (await rest('/rpc/caixa_fechamento_cancelar', { method: 'POST', body: '{}' })).status === 404 && !(await (await rest('/')).json()).paths['/rpc/caixa_fechamento_cancelar']; i++) { if (i > 40) throw new Error('PostgREST não recarregou.'); await espera(250); }
    ok('doctor: guarda presente', await doctor() === 'OK');

    // 2. Depois da guarda: paridade.
    const real = await subir(RAIZ, 'real'); const memoria = await subir(RAIZ, 'memoria-guarda');
    const [tReal, tMemoria] = [await roteiro(real.post, true), await roteiro(memoria.post, true)];
    const diferente = tReal.findIndex((l, i) => JSON.stringify(l) !== JSON.stringify(tMemoria[i]));
    ok(`${tReal.length} passos iguais no banco real e no dublê`, diferente < 0 && tReal.length === tMemoria.length, diferente < 0 ? '' : JSON.stringify([tReal[diferente], tMemoria[diferente]]));
    const passo = n => tReal.find(l => l[0] === n);
    ok('cancelada, já gravada e envio atrasado', passo('cancela')[2] === 'CANCELADA' && passo('cancela o já gravado')[2] === 'EFETIVADA' && passo('envio atrasado do cancelado')[2] === 'CAIXA_TENTATIVA_NAO_ACEITA' && real.linhas('b') === 0 && real.linhas('a') === 1);
    ok('pessoa, valor, fundo, dia ou texto diferente: recusa igual para gravada e cancelada', tReal.filter(l => /^cancela (gravado|cancelado):/.test(l[0])).every(l => l[2] === 'CAIXA_TENTATIVA_DIVERGENTE'));
    ok('reenvio alheio não revela o desfecho', JSON.stringify(passo('reenvia gravado alheio').slice(1)) === JSON.stringify(passo('reenvia cancelado alheio').slice(1)));
    ok('nulo, vazio e espaços são o mesmo pedido', ['cancela sem justificativa', 'repete com texto vazio', 'repete só com espaços'].every(n => passo(n)[2] === 'CANCELADA'));
    ok('papel e validação', passo('profissional não cancela')[1] === 403 && passo('campo proibido')[2] === 'FORBIDDEN_FIELD' && passo('sem o dia')[2] === 'INVALID_DATE');
    ok('fechamento novo grava', passo('fechamento novo, com outra chave')[1] === 201);

    // 3. Backends antigos sobre o banco com a guarda.
    const corpo = (k, contado = 5000) => ({ data: DIA, contadoDinheiroCentavos: contado, fundoTrocoCentavos: 0, observacao: 'Sobra conferida', idempotencyKey: k });
    for (const [rotulo, sha] of Object.entries(ANTIGOS)) {
      const raiz = resolve(pasta, rotulo); mkdirSync(raiz);
      const t = spawnSync('tar', ['-x', '-C', raiz], { input: git('archive', sha, 'backend', 'package.json') }); if (t.status) throw new Error('Falha ao extrair ' + rotulo);
      symlinkSync(join(RAIZ, 'backend/node_modules'), join(raiz, 'backend/node_modules'));
      const v = await subir(raiz, 'real'); const k = randomUUID();
      const rota = await v.post('admin', CANCELAR, corpo(k));
      const normal = await v.post('admin', FECHAR, corpo(randomUUID()));
      const estado = psql(`set role service_role; select caixa_fechamento_cancelar('${v.ids.E}', '${v.ids.A}', '${k}', '${DIA}', 5000, 0, 'Sobra conferida')`);
      const tarde = await v.post('admin', FECHAR, corpo(k));
      ok(`API antiga (${rotulo}): sem a rota (404), fecha normalmente e não grava a cancelada`, rota.status === 404 && normal.status === 201 && estado === 'CANCELADA' && tarde.status === 422 && !tarde.body.error.details?.caixaNaoGravado && v.linhas(k) === 0, `${rota.status}, ${tarde.status} ${tarde.body.error?.code}`);
    }

    // 4. Cruzamento com espera real: o gatilho de teste segura a transação que chegou primeiro.
    psql(`create function prova_pausa() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(4242); return new; end $$;
      create trigger z_pausa after insert on caixa_fechamentos for each row when (new.contado_dinheiro_centavos = 4242) execute function prova_pausa();
      create trigger z_pausa after insert on caixa_intencoes for each row when (new.contado_centavos = 4343 and new.estado = 'CANCELADA') execute function prova_pausa();`);
    const presos = () => Number(psql("select count(*) from pg_stat_activity where datname = 'prova' and wait_event_type = 'Lock'"));
    for (const [titulo, contado, primeira, segunda, confere] of [
      ['gravação primeiro: o cancelamento espera e responde EFETIVADA', 4242, FECHAR, CANCELAR, (a, b, n) => a.status === 201 && b.body.data?.estado === 'EFETIVADA' && n === 1],
      ['cancelamento primeiro: a gravação espera e é recusada', 4343, CANCELAR, FECHAR, (a, b, n) => a.body.data?.estado === 'CANCELADA' && b.status === 409 && n === 0]
    ]) {
      const k = randomUUID();
      const trava = spawn('docker', ['exec', '-i', `${nome}-pg`, 'psql', '-XqAt', '-h', '127.0.0.1', '-p', String(portaPg), '-U', 'postgres', '-d', 'prova'], { stdio: ['pipe', 'pipe', 'ignore'] });
      trava.stdin.write("select pg_advisory_lock(4242); select 'pronto';\n"); await new Promise(r => trava.stdout.on('data', d => /pronto/.test(d) && r()));
      const ate = async n => { for (let i = 0; presos() < n; i++) { if (i > 40) throw new Error('A espera não aconteceu.'); await espera(100); } };
      const a = real.post('admin', primeira, corpo(k, contado)); await ate(1);
      const b = real.post('admin', segunda, corpo(k, contado)); await ate(2);
      trava.stdin.end();
      const [ra, rb] = [await a, await b];
      ok(titulo, confere(ra, rb, real.linhas(k)), `${ra.status} e ${rb.status}`);
    }
    // Limite focal: o pedido 31 do minuto é recusado sem chegar ao banco; depois da janela, a mesma tentativa resolve.
    await real.avancar(61_000);
    const repetida = randomUUID(); const barrada = randomUUID();
    const ate30 = []; for (let i = 0; i < 30; i++) ate30.push((await real.post('admin', CANCELAR, corpo(repetida))).body.data?.estado);
    const recusa = await real.post('admin', CANCELAR, corpo(barrada));
    const semRegistro = psql(`select count(*) from caixa_intencoes where chave = '${barrada}'`) === '0';
    await real.avancar(60_000);
    const depois = await real.post('admin', CANCELAR, corpo(barrada));
    ok('limite: 30 cancelamentos iguais, o 31º dá 429 sem registro no banco, e a mesma chave resolve depois', ate30.every(e => e === 'CANCELADA') && recusa.status === 429 && recusa.body.error?.code === 'API_RATE_LIMITED' && semRegistro && depois.body.data?.estado === 'CANCELADA', `${recusa.status}`);

    let ambos = 0; let nenhum = 0; let gravadas = 0; const N = 60;
    const chaves = Array.from({ length: N }, () => randomUUID());
    const rs = [];
    for (let i = 0; i < N; i += 30) { await real.avancar(61_000); rs.push(...await Promise.all(chaves.slice(i, i + 30).map(k => { const t = f => espera(Math.random() * 400).then(f); return Promise.all([real.post('admin', FECHAR, corpo(k)), t(() => real.post('admin', CANCELAR, corpo(k))), t(() => real.post('admin', FECHAR, corpo(k)))]); }))); }
    chaves.forEach((k, i) => { const n = real.linhas(k); const c = rs[i].some(r => r.body.data?.estado === 'CANCELADA'); gravadas += n; if (n > 1 || (n && c)) ambos++; if (!n && !c) nenhum++; });
    ok(`${N} corridas por HTTP: um só desfecho, dos dois tipos`, rs.flat().every(r => r.status !== 429) && !ambos && !nenhum && gravadas > 0 && gravadas < N, `gravadas ${gravadas}, canceladas ${N - gravadas}`);
  } finally {
    for (const p of filhos) p.kill();
    for (const s of servidores) { s.close(); s.closeAllConnections(); }
    spawnSync('docker', ['rm', '-f', '-v', `${nome}-rest`, `${nome}-pg`], { stdio: 'ignore' });
    rmSync(pasta, { recursive: true, force: true });
  }
  console.log(ruim ? `${ruim} falha(s).` : 'OK cancelamento do caixa provado em PostgreSQL 17 e PostgREST locais.');
  process.exitCode = ruim ? 1 : 0;
}

if (process.argv[2] === '--filho') await filho(process.argv.slice(3)); else await principal();
