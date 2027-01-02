// Prova do SQL DRAFT ONLY da guarda do fechamento de caixa. Extrai UP e DOWN do documento e roda em clones
// descartáveis do banco preparado por run.sh; não cria migration nem toca o banco de origem.
// Uso: TEST_DB=<banco com 001–046> node supabase/tests/prova_guarda_caixa_draft.mjs
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID as uuid } from 'node:crypto';
import { readFileSync } from 'node:fs';

const doc = readFileSync(new URL('../../docs/planning/CAIXA_GUARDA_FECHAMENTO_DRAFT.md', import.meta.url), 'utf8');
const bloco = nome => {
  const m = doc.match(new RegExp(`<!-- ${nome} -->\\n\`\`\`sql\\n([\\s\\S]*?)\\n\`\`\``));
  if (!m) throw new Error(`Bloco ${nome} ausente.`);
  return m[1];
};
const UP = readFileSync(new URL('../migrations/048_guarda_fechamento_caixa.sql', import.meta.url), 'utf8');
const DOWN = readFileSync(new URL('../rollback/048_down.sql', import.meta.url), 'utf8');
if (UP.trimEnd() !== bloco('up') || DOWN.trimEnd() !== bloco('down')) throw new Error('048 diverge do contrato homologado.');
function criarCloneSemGuarda(origem, banco) {
  execFileSync('createdb', ['--template', origem, banco]);
  const args = ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', banco];
  // O caixa por período (049) sai primeiro: a 048 recusa o DOWN fora de ordem.
  const periodo = execFileSync('psql', [...args, '-c', "select to_regclass('public.caixa_periodos') is not null"], { encoding: 'utf8' }).trim();
  if (periodo === 't') execFileSync('psql', args, { input: readFileSync(new URL('../rollback/049_down.sql', import.meta.url), 'utf8'), encoding: 'utf8' });
  const existe = execFileSync('psql', [...args, '-c', "select to_regclass('public.caixa_intencoes') is not null"], { encoding: 'utf8' }).trim();
  // Somente o clone descartável: volta ao schema 047 para reexercitar backfill e controles.
  if (existe === 't') execFileSync('psql', args, { input: DOWN, encoding: 'utf8' });
}
const trocar = (sql, de, para) => { if (sql.split(de).length !== 2) throw new Error('Alvo do controle mudou: ' + de.slice(0, 60)); return sql.replace(de, () => para); };
const espera = ms => new Promise(r => setTimeout(r, ms));
const abertas = new Set();
process.env.PGCLIENTENCODING = 'UTF8';

// Uma conexão psql persistente. Cada comando devolve { ok, sqlstate, erro, linhas }.
class Sessao {
  constructor(banco, papel = 'service_role') {
    this.fila = []; this.saida = '';
    this.p = spawn('psql', ['-XqAt', '-d', banco], { stdio: ['pipe', 'pipe', 'ignore'] });
    abertas.add(this);
    this.fim = new Promise(r => this.p.on('close', () => { abertas.delete(this); for (const f of this.fila.splice(0)) f.r({ ok: false, sqlstate: 'QUEDA', erro: 'conexão encerrada', linhas: [] }); r(); }));
    this.p.stdin.on('error', () => {});
    this.p.stdout.setEncoding('utf8').on('data', d => {
      this.saida += d;
      for (let m; this.fila.length && (m = this.saida.match(new RegExp(`(^|\\n)${this.fila[0].marca} (\\S+) (.*)\\n`)));) {
        const linhas = this.saida.slice(0, m.index).split('\n').filter(Boolean);
        this.saida = this.saida.slice(m.index + m[0].length);
        this.fila.shift().r({ ok: m[2] === '00000', sqlstate: m[2], erro: m[2] === '00000' ? '' : m[3], linhas });
      }
    });
    this.sql("set lock_timeout = '20s'"); if (papel) this.sql(`set role ${papel}`);
  }
  sql(texto) {
    const marca = 'fim_' + uuid().replaceAll('-', '');
    return new Promise(r => { this.fila.push({ marca, r }); this.p.stdin.write(`${texto};\n\\echo ${marca} :SQLSTATE :LAST_ERROR_MESSAGE\n`); });
  }
  fechar() { this.p.stdin.end(); return this.fim; }
}
const um = async (s, q) => { const r = await s.sql(q); if (!r.ok) throw new Error(`${r.sqlstate} ${r.erro}: ${q.slice(0, 90)}`); return r.linhas[0] ?? ''; };
const texto = v => (v === null ? 'null' : `'${String(v).replaceAll("'", "''")}'`);

async function provar(origem, nome, up) {
  const banco = `prova_guarda_caixa_${nome}_${process.pid}`;
  criarCloneSemGuarda(origem, banco);
  const falhas = []; let total = 0;
  const confere = (id, ok, extra = '') => { total++; if (!ok) falhas.push(id); if (nome === 'normal') console.log(`${ok ? 'OK    ' : 'FALHOU'} ${id}${extra === '' ? '' : ' | ' + extra}`); };
  try {
    const adm = new Sessao(banco, null);
    const [E1, E2, A, B, FORA] = Array.from({ length: 5 }, uuid);
    await um(adm, `insert into empresas (id, nome) values ('${E1}', 'Fixture 1'), ('${E2}', 'Fixture 2')`);
    await um(adm, `insert into app_users (id, nome) values ('${A}', 'Fixture A'), ('${B}', 'Fixture B'), ('${FORA}', 'Fixture C')`);
    await um(adm, `insert into empresa_memberships (empresa_id, user_id, role) values ('${E1}', '${A}', 'admin'), ('${E1}', '${B}', 'admin'), ('${E2}', '${A}', 'admin')`);
    // Mesmo insert do backend atual: nada nele conhece a guarda.
    const gravar = async (s, k, { e = E1, a = A, d = '2026-11-10', c = 5000, o = null } = {}) => {
      const r = await s.sql(`insert into caixa_fechamentos (empresa_id, data, esperado_dinheiro_centavos, contado_dinheiro_centavos, diferenca_centavos, observacao, idempotency_key, actor_id) values ('${e}', '${d}', 0, ${c}, ${c}, ${texto(o)}, '${k}', '${a}')`);
      return r.ok ? 'GRAVOU' : `${r.sqlstate} ${r.erro}`;
    };
    const cancelar = async (s, k, { e = E1, a = A, d = '2026-11-10', c = 5000, o = null } = {}) => {
      const r = await s.sql(`select caixa_fechamento_cancelar('${e}', '${a}', '${k}', '${d}', ${c}, 0, ${texto(o)})`);
      return r.ok ? r.linhas[0] : `${r.sqlstate} ${r.erro}`;
    };
    const linhas = async k => Number(await um(adm, `select count(*) from caixa_fechamentos where idempotency_key = '${k}'`));
    const estado = k => um(adm, `select string_agg(estado, ',' order by estado) from caixa_intencoes where chave = '${k}'`);
    const [x, y] = [new Sessao(banco), new Sessao(banco)];

    const [legado, vazio, unicode, emCurso] = [uuid(), uuid(), uuid(), uuid()];
    await gravar(x, legado); await gravar(x, vazio, { o: '' }); await gravar(x, unicode, { o: '\u00a0\u3000Sobra\u000b' });
    await um(x, 'begin'); await gravar(x, emCurso);
    const mig = new Sessao(banco, null); let aplicou = false;
    const aplicando = mig.sql(`\\set ON_ERROR_STOP on\n${up.replace(/;\s*$/, '')}`).then(r => { aplicou = true; return r; });
    await espera(300); const esperou = !aplicou; await um(x, 'commit');
    const r0 = await aplicando; if (!r0.ok) throw new Error('UP falhou: ' + r0.sqlstate + ' ' + r0.erro);
    await mig.fechar();
    confere('M1 UP espera o fechamento em curso', esperou);
    confere('M2 histórico e em curso entram como EFETIVADA', await cancelar(x, legado) === 'EFETIVADA' && await cancelar(x, emCurso) === 'EFETIVADA');
    confere('M3 justificativa vazia no histórico equivale a nula', await cancelar(x, vazio) === 'EFETIVADA');

    confere('M4 histórico com espaços Unicode nas pontas equivale ao texto aparado', await cancelar(x, unicode, { o: 'Sobra' }) === 'EFETIVADA' && await cancelar(x, unicode, { o: 'vSobra' }) === 'P0001 INTENCAO_DIVERGENTE');

    { // Contrato de texto() do backend: String.prototype.trim(), e nada além disso.
      const cp = c => String.fromCodePoint(c); const js = [];
      for (let c = 1; c <= 0x10ffff; c++) if ((c < 0xd800 || c > 0xdfff) && cp(c).trim() === '') js.push(c);
      const h = t => `public.caixa_pedido_hash('2026-11-10', 1, 0, ${t})`;
      // Os controles varrem só a faixa que contém todos os espaços; a prova principal varre o Unicode inteiro.
      const faixa = nome === 'normal' ? 'generate_series(1, 1114111)' : '(select generate_series(1, 12543) union all select 65279)';
      const sql = await um(adm, `with base as materialized (select ${h("'Sobra'")} sobra, ${h('null')} nulo) select string_agg(c::text, ',' order by c) from ${faixa} v(c), base where c not between 55296 and 57343 and (${h("chr(c) || 'Sobra'")} = sobra or ${h("'Sobra' || chr(c)")} = sobra or ${h('chr(c)')} = nulo)`);
      confere('H1 apara exatamente os caracteres do trim() do JavaScript', sql === js.join(), `${js.length} caracteres`);
      const bordas = js.map(cp).join(''); const miolo = 'vírgula,  ação\u00a0日本 é e\u0301 😀 v'; const iguais = [];
      for (const o of [`${bordas}${miolo}${bordas}`, miolo]) for (const reenvio of [miolo, `${bordas}${miolo}`]) { const k = uuid(); await gravar(x, k, { o }); iguais.push(await cancelar(y, k, { o: reenvio })); }
      confere('H2 gatilho e RPC dão o mesmo hash, com ou sem espaços nas pontas', iguais.every(q => q === 'EFETIVADA'), iguais.join());
      const k = uuid(); await gravar(x, k, { o: 'Sobra' }); const kn = uuid(); await gravar(x, kn); const distintas = [];
      for (const o of ['vSobra', 'Sobrav', 'vSobrav', 'VSobra', '\u200bSobra']) distintas.push(await cancelar(y, k, { o }));
      distintas.push(await cancelar(y, kn, { o: 'v' }), await cancelar(y, kn, { o: 'vvv' }));
      confere('H3 letra v e outros caracteres visíveis nas pontas não colidem', distintas.every(q => q === 'P0001 INTENCAO_DIVERGENTE'), distintas.join());
      const km = uuid(); await gravar(x, km, { o: miolo }); const internos = [];
      for (const o of [miolo.replace('  ', ' '), miolo.replace('\u00a0', ' '), miolo.replace('ç', 'c'), miolo.replace('e\u0301', 'é'), miolo.replace('😀', '')]) internos.push(await cancelar(y, km, { o }));
      confere('H4 miolo, acentos e Unicode são preservados', internos.every(q => q === 'P0001 INTENCAO_DIVERGENTE'), internos.join());
    }

    const corrida = async (primeiro, segundo, desfecho) => {
      const k = uuid(); await um(x, 'begin'); const r1 = await primeiro(x, k);
      let pronto = false; const p = segundo(y, k).then(r => { pronto = true; return r; });
      await espera(120); const presa = !pronto; await um(x, desfecho);
      return { k, r1, r2: await p, presa };
    };
    let c = await corrida(gravar, cancelar, 'commit');
    confere('C1 gravação antes: cancelamento espera e perde', c.presa && c.r2 === 'EFETIVADA' && await linhas(c.k) === 1, c.r2);
    c = await corrida(cancelar, gravar, 'commit');
    confere('C2 cancelamento antes: gravação espera e é recusada', c.presa && c.r2 === 'P0001 INTENCAO_CANCELADA' && await linhas(c.k) === 0, c.r2);
    c = await corrida(gravar, cancelar, 'rollback');
    confere('C3 gravação desfeita: cancela e recusa o reenvio tardio', c.r2 === 'CANCELADA' && (await gravar(x, c.k)).includes('INTENCAO_CANCELADA') && await linhas(c.k) === 0, c.r2);
    c = await corrida(cancelar, gravar, 'rollback');
    confere('C4 cancelamento desfeito: gravação vale', c.r2 === 'GRAVOU' && await estado(c.k) === 'EFETIVADA', c.r2);
    {
      const z = new Sessao(banco); const k = uuid(); const pid = await um(z, 'select pg_backend_pid()');
      await um(z, 'begin'); await gravar(z, k); const p = cancelar(y, k); await espera(80);
      await um(adm, `select pg_terminate_backend(${pid})`);
      confere('C5 queda antes do commit: cancela com zero efeito', await p === 'CANCELADA' && await linhas(k) === 0); await z.fechar();
    }
    {
      const k = uuid(); await um(x, 'begin isolation level repeatable read'); await um(x, 'select count(*) from empresas'); await cancelar(y, k);
      const r = await gravar(x, k); await x.sql('rollback');
      confere('C6 retrato antigo (repeatable read) não grava', r !== 'GRAVOU' && await linhas(k) === 0, r);
    }
    {
      const s = Array.from({ length: 6 }, () => new Sessao(banco)); const N = nome === 'normal' ? 100 : 25; let ambos = 0, nenhum = 0, efetivadas = 0;
      for (let i = 0; i < N; i++) {
        const k = uuid(); const rs = await Promise.all(s.map((q, j) => ((i + j) % 2 ? cancelar : gravar)(q, k)));
        const n = await linhas(k); const cancelou = rs.includes('CANCELADA'); efetivadas += n;
        if (n > 1 || (n && cancelou)) ambos++; if ((!n && !cancelou) || await estado(k) !== (n ? 'EFETIVADA' : 'CANCELADA')) nenhum++;
      }
      confere(`C7 ${N} corridas de 6 conexões: um só desfecho`, !ambos && !nenhum, `efetivadas ${efetivadas}, ambos ${ambos}, divergentes ${nenhum}`);
      await Promise.all(s.map(q => q.fechar()));
    }
    {
      const k = uuid(); await cancelar(x, k, { o: null });
      confere('R1 repetir o cancelamento (nulo, vazio ou espaços) devolve CANCELADA', await cancelar(y, k, { o: '' }) === 'CANCELADA' && await cancelar(y, k, { o: '  \n' }) === 'CANCELADA');
      confere('R2 chave nova com justificativa, no mesmo dia, grava', await gravar(x, uuid(), { o: 'Sobra conferida' }) === 'GRAVOU');
      confere('R3 mesma chave em outra empresa é independente', await gravar(x, k, { e: E2 }) === 'GRAVOU');
      const j = uuid(); await gravar(x, j); const r = await gravar(y, j);
      confere('R4 repetir a gravação dá 23505, como hoje', r.startsWith('23505') && await linhas(j) === 1);
      const foto = await um(adm, `select md5(f::text) from caixa_fechamentos f where idempotency_key = '${j}'`); await cancelar(x, j);
      confere('R5 cancelar não altera fechamento gravado', foto === await um(adm, `select md5(f::text) from caixa_fechamentos f where idempotency_key = '${j}'`));
      const div = [{ a: B }, { c: 1 }, { d: '2026-11-09' }, { o: 'Outro texto' }]; const rs = [];
      for (const m of div) rs.push(await cancelar(x, j, m));
      confere('S1 outro ator, valor, dia ou texto é recusado', rs.every(q => q === 'P0001 INTENCAO_DIVERGENTE'), rs.join());
      const kf = uuid();
      confere('S2 pessoa sem vínculo ativo não cancela', await cancelar(x, kf, { a: FORA }) === 'P0001 ATOR_SEM_VINCULO' && await cancelar(x, kf, { e: E2, a: B }) === 'P0001 ATOR_SEM_VINCULO' && await estado(kf) === '');
    }
    for (const papel of ['anon', 'authenticated']) {
      const z = new Sessao(banco, papel);
      confere(`S3 ${papel} não lê nem cancela`, (await z.sql('select * from caixa_intencoes')).sqlstate === '42501' && (await cancelar(z, uuid())).startsWith('42501')); await z.fechar();
    }
    {
      const rs = [];
      for (const q of [`insert into caixa_intencoes values ('${E1}', 'fechamento', 'z', 'CANCELADA', '${A}', '2026-11-10', 1, 0, repeat('0', 64))`, "update caixa_intencoes set estado = 'EFETIVADA'", 'delete from caixa_intencoes', 'truncate caixa_intencoes', `select caixa_pedido_hash('2026-11-10', 1, 0, null)`]) rs.push((await x.sql(q)).sqlstate);
      confere('S4 service_role só lê e cancela pela função', rs.every(q => q === '42501'), rs.join());
      const dono = []; for (const q of ["update caixa_intencoes set estado = 'EFETIVADA'", 'delete from caixa_intencoes', 'truncate caixa_intencoes']) dono.push((await adm.sql(q)).sqlstate);
      confere('S5 registro imutável até para o dono', dono.every(q => q === 'P0001'), dono.join());
      confere('S6 RLS ligada', await um(adm, "select relrowsecurity from pg_class where oid = 'caixa_intencoes'::regclass") === 't');
    }
    if (nome === 'normal') {
      const d = new Sessao(banco, null); const r = await d.sql(`\\set ON_ERROR_STOP on\n${DOWN.replace(/;\s*$/, '')}`); await d.fechar();
      confere('D1 DOWN recusado havendo cancelamento', !r.ok && await um(adm, "select to_regclass('caixa_intencoes') is not null") === 't');
    }
    await Promise.all([x, y, adm].map(s => s.fechar()));
  } finally {
    for (const s of abertas) s.p.kill();
    execFileSync('dropdb', ['--if-exists', '--force', banco]);
  }
  return { falhas, total };
}

async function ciclo(origem) {
  const banco = `prova_guarda_caixa_ciclo_${process.pid}`;
  criarCloneSemGuarda(origem, banco);
  try {
    const rodar = sql => execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', banco], { input: sql, encoding: 'utf8' });
    const esquema = () => rodar("select md5(coalesce(string_agg(x, '|' order by x), '')) from (select 'f' || oid::regprocedure::text x from pg_proc where pronamespace = 'public'::regnamespace union all select 'r' || relname || relkind::text from pg_class where relnamespace = 'public'::regnamespace union all select 't' || tgname || tgrelid::regclass::text from pg_trigger) s");
    const antes = esquema(); rodar(UP); rodar(DOWN); const depois = esquema(); rodar(UP);
    if (antes !== depois) throw new Error('DOWN não restaurou o esquema.');
    console.log('OK     D2 UP, DOWN e UP: esquema restaurado');
  } finally { execFileSync('dropdb', ['--if-exists', '--force', banco]); }
}

const origem = process.env.TEST_DB || 'hopeos_migrations_test';
await ciclo(origem);
const base = await provar(origem, 'normal', UP);
// Cada controle retira uma defesa e precisa derrubar exatamente a prova dela.
const conflito = '  on conflict (empresa_id, operacao, chave) do nothing;';
const semUnico = trocar(UP, ",\n  primary key (empresa_id, operacao, chave)\n", '\n').replaceAll(conflito, ';')
  .replaceAll('into strict', 'into').replaceAll("i.chave = new.idempotency_key;", "i.chave = new.idempotency_key order by i.estado desc limit 1;").replaceAll('i.chave = p_chave;', 'i.chave = p_chave order by i.estado limit 1;');
const semCarga = trocar(UP, UP.slice(UP.indexOf('insert into public.caixa_intencoes (empresa_id, operacao, chave, estado, actor_id, competencia, contado_centavos, fundo_centavos, pedido_hash, created_at)'), UP.indexOf('-- Devolve só o desfecho')), '');
const APARAR = UP.match(/btrim\(p_observacao, (E'[^']+')\)/)[1];
const controles = [
  ['sem_unicidade', semUnico, ['C1', 'C2', 'C7']],
  ['sem_gatilho', trocar(UP, UP.match(/create trigger trg_caixa_fechamento_efetivar[\s\S]*?;/)[0], ''), ['C2', 'C3', 'C6']],
  ['sem_carga', semCarga, ['M2', 'M3']],
  ['vazio_diferente_de_nulo', trocar(UP, `nullif(btrim(p_observacao, ${APARAR}), '')`, 'p_observacao'), ['M3', 'R1']],
  // Expressão anterior deste rascunho; até o PG16 ela também retirava a letra v.
  ['aparar_antigo', trocar(UP, APARAR, "E' \\t\\n\\r\\f\\v'"), ['M4', 'H1', 'H2']],
  // A mesma colisão do PG16, escrita sem escape para falhar em qualquer versão.
  ['aparar_letra_v', trocar(UP, APARAR, `${APARAR} || 'v'`), ['M4', 'H1', 'H3']],
  ['sem_ator', trocar(UP, 'v.actor_id <> p_actor_id or ', ''), ['S1']],
  ['sem_vinculo', trocar(UP, "    raise exception 'ATOR_SEM_VINCULO' using errcode = 'P0001';", '    null;'), ['S2']],
];
let erro = base.falhas.length > 0;
for (const [nome, sql, esperadas] of controles) {
  const { falhas } = await provar(origem, nome, sql); const ids = falhas.map(f => f.split(' ')[0]);
  const ok = esperadas.every(e => ids.includes(e)); erro ||= !ok;
  console.log(`${ok ? 'OK    ' : 'FALHOU'} controle ${nome}: derruba ${ids.join(', ') || 'nada'}`);
}
{ // A verificação da carga aborta o UP inteiro quando a cópia diverge.
  const banco = `prova_guarda_caixa_carga_${process.pid}`; criarCloneSemGuarda(origem, banco);
  try {
    const e = uuid(), a = uuid();
    execFileSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', banco], { input: `insert into empresas (id, nome) values ('${e}', 'F'); insert into app_users (id, nome) values ('${a}', 'F'); insert into caixa_fechamentos (empresa_id, data, esperado_dinheiro_centavos, contado_dinheiro_centavos, diferenca_centavos, idempotency_key, actor_id) values ('${e}', '2026-11-10', 0, 1, 1, 'k', '${a}');` });
    const s = new Sessao(banco, null); const r = await s.sql(`\\set ON_ERROR_STOP on\n${trocar(UP, 'from public.caixa_fechamentos f;', 'from public.caixa_fechamentos f where false;').replace(/;\s*$/, '')}`); await s.fechar();
    const ficou = execFileSync('psql', ['-XqAt', '-d', banco, '-c', "select to_regclass('caixa_intencoes') is null"], { encoding: 'utf8' }).trim();
    const ok = !r.ok && ficou === 't'; erro ||= !ok; console.log(`${ok ? 'OK    ' : 'FALHOU'} controle carga_incompleta: UP abortado e nada criado`);
  } finally { execFileSync('dropdb', ['--if-exists', '--force', banco]); }
}
if (erro) { console.error('Prova da guarda do caixa reprovada.'); process.exit(1); }
console.log(`OK prova da guarda do caixa (048): ${base.total + 1} verificações e ${controles.length + 1} controles`);
