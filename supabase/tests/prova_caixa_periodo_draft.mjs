// Prova do SQL DRAFT ONLY do caixa por período. Extrai UP e DOWN do documento e roda em clones descartáveis
// do banco preparado por run.sh; não cria migration nem toca o banco de origem.
// Uso: TEST_DB=<banco com todas as migrations> node supabase/tests/prova_caixa_periodo_draft.mjs
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID as uuid } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';

const doc = readFileSync(new URL('../../docs/planning/CAIXA_PERIODO_DRAFT.md', import.meta.url), 'utf8');
const bloco = (nome, fonte = doc) => { const m = fonte.match(new RegExp(`<!-- ${nome} -->\\n\`\`\`sql\\n([\\s\\S]*?)\\n\`\`\``)); if (!m) throw new Error(`Bloco ${nome} ausente.`); return m[1]; };
const UP = readFileSync(new URL('../migrations/049_caixa_por_periodo.sql', import.meta.url), 'utf8');
const DOWN = readFileSync(new URL('../rollback/049_down.sql', import.meta.url), 'utf8');
if (UP.trimEnd() !== bloco('up') || DOWN.trimEnd() !== bloco('down')) throw new Error('049 diverge do contrato homologado.');
function cloneSemGuarda(origem, banco) {
  execFileSync('createdb', ['--template', origem, banco]);
  const args = ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', banco];
  // 049 e 048 já estão na base de CI. Os cenários isolados e compostos partem do clone limpo, na ordem inversa.
  for (const [tabela, arquivo] of [['caixa_periodos', '049_down.sql'], ['caixa_intencoes', '048_down.sql']]) {
    const presente = execFileSync('psql', [...args, '-c', `select to_regclass('public.${tabela}') is not null`], { encoding: 'utf8' }).trim();
    if (presente === 't') execFileSync('psql', args, { input: readFileSync(new URL(`../rollback/${arquivo}`, import.meta.url), 'utf8'), encoding: 'utf8' });
  }
}
const trocar = (sql, de, para) => { if (sql.split(de).length !== 2) throw new Error('Alvo do controle mudou: ' + de.slice(0, 70)); return sql.replace(de, () => para); };
process.env.PGCLIENTENCODING = 'UTF8';
const L = v => (v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);

// Uma conexão psql persistente; cada comando devolve { estado, erro, linhas }.
class Sessao {
  constructor(banco, papel = 'service_role') {
    this.fila = []; this.saida = '';
    this.p = spawn('psql', ['-XqAt', '-d', banco], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.fim = new Promise(r => this.p.on('close', () => { for (const f of this.fila.splice(0)) f.r({ estado: 'QUEDA', erro: 'conexão encerrada', linhas: [] }); r(); }));
    this.p.stdin.on('error', () => {});
    this.p.stdout.setEncoding('utf8').on('data', d => {
      this.saida += d;
      for (let m; this.fila.length && (m = this.saida.match(new RegExp(`(^|\\n)${this.fila[0].marca} (\\S+) (.*)\\n`)));) {
        const linhas = this.saida.slice(0, m.index).split('\n').filter(Boolean);
        this.saida = this.saida.slice(m.index + m[0].length);
        this.fila.shift().r({ estado: m[2], erro: m[2] === '00000' ? '' : m[3], linhas });
      }
    });
    this.sql("set lock_timeout = '15s'; set timezone = 'America/Sao_Paulo'"); if (papel) this.sql(`set role ${papel}`);
  }
  sql(texto) { const marca = 'fim_' + uuid().replaceAll('-', ''); return new Promise(r => { this.fila.push({ marca, r }); this.p.stdin.write(`${texto};\n\\echo ${marca} :SQLSTATE :LAST_ERROR_MESSAGE\n`); }); }
  fechar() { this.p.stdin.end(); return this.fim; }
}
const um = async (s, q) => { const r = await s.sql(q); if (r.estado !== '00000') throw new Error(`${r.estado} ${r.erro}: ${q.slice(0, 120)}`); return r.linhas[0] ?? ''; };

async function provar(origem, nome, up) {
  const banco = `prova_caixa_periodo_${nome}_${process.pid}`;
  cloneSemGuarda(origem, banco);
  const falhas = []; const abertas = []; let total = 0;
  const T = (id, ok, extra = '') => { total++; if (!ok) falhas.push(id); if (nome === 'normal' && !ok) console.log(`FALHOU ${id} | ${JSON.stringify(extra)}`); };
  const S = papel => { const s = new Sessao(banco, papel); abertas.push(s); return s; };
  try {
    const adm = S(null);
    const [E, E2, U, U2, UX, A, B, FORA, CLI, SV, P] = Array.from({ length: 11 }, uuid);
    await um(adm, `insert into empresas (id, nome) values ('${E}', 'Fixture 1'), ('${E2}', 'Fixture 2')`);
    await um(adm, `insert into unidades (id, empresa_id, nome) values ('${U}', '${E}', 'U1'), ('${U2}', '${E}', 'U2'), ('${UX}', '${E2}', 'UX')`);
    await um(adm, `insert into app_users (id, nome) values ('${A}', 'Fixture A'), ('${B}', 'Fixture B'), ('${FORA}', 'Fixture C')`);
    await um(adm, `insert into empresa_memberships (empresa_id, user_id, role) values ('${E}', '${A}', 'admin'), ('${E}', '${B}', 'recepcao'), ('${E2}', '${A}', 'admin')`);
    await um(adm, `insert into clientes (id, empresa_id, nome) values ('${CLI}', '${E}', 'Cliente'); insert into servicos (id, empresa_id, nome) values ('${SV}', '${E}', 'Corte'); insert into profissionais (id, empresa_id, nome) values ('${P}', '${E}', 'Prof')`);
    await um(adm, `insert into formas_pagamento (empresa_id, code, label) select '${E}', c, c from unnest(array['dinheiro','pix']) c on conflict do nothing`);
    await um(adm, up);
    const [x, y] = [S(), S()];
    const erro = r => (r.estado === '00000' ? 'OK' : r.erro.split(' ')[0]);
    const json = async (s, q) => { const r = await s.sql(q); return r.estado === '00000' ? JSON.parse(r.linhas[0]) : { erro: erro(r), estado: r.estado }; };
    const abrir = (s, v, { m = null, k = uuid(), a = B, u = U, e = E } = {}) => json(s, `select caixa_abrir('${e}', '${u}', ${v}, ${L(m)}, '${k}', '${a}')`);
    const fechar = (s, p, v, { f = 0, d = v > f ? 'cofre' : null, m = null, k = uuid(), a = B, e = E, data = 'current_date', ciclo = p } = {}) => json(s, `select caixa_fechar('${e}', '${p}', ${v}, ${f}, ${L(d)}, ${L(m)}, ${data}, '${k}', '${a}', ${L(ciclo)})`);
    const conferir = (s, p, v, { k = uuid(), a = B } = {}) => json(s, `select caixa_conferir('${E}', '${p}', ${v}, '${k}', '${a}')`);
    const reabrir = (s, p, m = 'Contei errado', { k = uuid(), a = B } = {}) => json(s, `select caixa_reabrir('${E}', '${p}', ${L(m)}, '${k}', '${a}')`);
    // A mesma RPC que o backend chama hoje.
    const venda = (s, v, { forma = 'dinheiro', id = uuid(), u = U } = {}) => json(s, `select checkout_close_autoria('${E}', ${L(JSON.stringify({ id, data: '2026-12-20', hora: '10:00', clienteId: CLI, idempotencyKey: 'v-' + id, raw: { clienteId: CLI, unidadeOrigemId: u } }))}::jsonb, ${L(JSON.stringify({ totals: { subtotalServicosCentavos: v, servicosLiquidosCentavos: v, itensLiquidosCentavos: v, totalRecebidoCentavos: v, receitaEmpresaCentavos: v }, payments: [{ formaCode: forma, valorCentavos: v }], gorjetas: [], itens: [{ tipo: 'servico', servicoId: SV, profissionalId: P, quantidade: 1, precoUnitarioCentavos: v, valorBrutoCentavos: v, valorLiquidoCentavos: v, receitaEmpresaCentavos: v }] }))}::jsonb, '${A}', null)`);
    const ajuste = async (s, tipo, v, { id = uuid(), desfaz = null } = {}) => erro(await s.sql(`insert into caixa_ajustes (id, empresa_id, data, tipo, valor_centavos, motivo, idempotency_key, actor_id, desfaz_id) values ('${id}', '${E}', current_date, '${tipo}', ${v}, 'teste', '${uuid()}', '${B}', ${L(desfaz)})`));
    const receber = async (s, v) => erro(await adm.sql(`insert into caixa_recebimentos_carteira (empresa_id, unidade_id, cliente_id, data, operation_type, forma_code, amount_cents, credit_added_cents, idempotency_key, created_by_user_id, reason) values ('${E}', '${U}', '${CLI}', current_date, 'credit_deposit', 'dinheiro', ${v}, ${v}, '${uuid()}', '${B}', 'teste')`));
    const esperado = async p => Number(await um(x, `select caixa_periodo_esperado('${E}', '${p}')`));
    const bloqueada = async s => { const pid = s.pid; for (let i = 0; i < 100; i++) { if (await um(adm, `select cardinality(pg_blocking_pids(${pid})) > 0`) === 't') return true; await new Promise(r => setTimeout(r, 20)); } return false; };
    for (const s of [x, y]) s.pid = await um(s, 'select pg_backend_pid()');

    // 1. Antes da primeira abertura nada muda.
    T('antes: venda passa', (await venda(x, 1000)).comandoId);
    T('antes: ajuste passa', await ajuste(x, 'sangria', 100) === 'OK');
    T('antes: fechamento antigo passa', erro(await x.sql(`insert into caixa_fechamentos (empresa_id, data, esperado_dinheiro_centavos, contado_dinheiro_centavos, diferenca_centavos, idempotency_key, actor_id) values ('${E}', current_date, 0, 0, 0, 'antigo', '${B}')`)) === 'OK');
    // Venda em andamento durante a primeira abertura: a abertura espera.
    await um(x, 'begin'); await venda(x, 500); const k1 = uuid(); const primeira = abrir(y, 15000, { k: k1 });
    T('primeira abertura espera a venda em andamento', await bloqueada(y)); await um(x, 'commit');
    const p1 = (await primeira).periodoId;
    T('abriu', p1); T('fundo só o contado', await esperado(p1) === 15000, await esperado(p1));
    const rep = await abrir(x, 15000, { k: k1 });
    T('reenvio da abertura é o mesmo caixa', rep.periodoId === p1 && rep.idempotent === true, rep);
    T('mesma chave com outro valor recusa', (await abrir(x, 14000, { k: k1 })).erro === 'IDEMPOTENCY_MISMATCH');
    T('segundo aparelho não abre outro', (await abrir(x, 15000)).erro === 'CAIXA_JA_ABERTO');
    T('unidade de outra empresa', (await abrir(x, 0, { u: UX })).erro === 'CAIXA_UNIDADE_INVALIDA');
    T('pessoa de fora não abre', (await abrir(x, 0, { u: U2, a: FORA })).estado === 'P0001');

    // 2. Tudo que mexe na gaveta entra no período.
    const v1 = uuid(); T('venda em dinheiro', (await venda(x, 6000, { id: v1 })).comandoId === v1);
    T('pix não mexe na gaveta', (await venda(x, 9000, { forma: 'pix' })).comandoId && await esperado(p1) === 21000, await esperado(p1));
    const aj = uuid(); T('retirada', await ajuste(x, 'sangria', 2000, { id: aj }) === 'OK' && await esperado(p1) === 19000);
    T('desfazer com outro valor recusa', await ajuste(x, 'suprimento', 1999, { desfaz: aj }) === 'CAIXA_DESFAZER_INVALIDO');
    T('desfazer', await ajuste(x, 'suprimento', 2000, { desfaz: aj }) === 'OK' && await esperado(p1) === 21000);
    T('desfazer duas vezes recusa', await ajuste(x, 'suprimento', 2000, { desfaz: aj }) !== 'OK');
    T('crédito comprado entra', await receber(x, 3000) === 'OK' && await esperado(p1) === 24000);
    T('ninguém escolhe o período', erro(await x.sql(`insert into caixa_ajustes (empresa_id, data, tipo, valor_centavos, motivo, idempotency_key, actor_id, caixa_periodo_id) values ('${E}', current_date, 'sangria', 1, 'teste', '${uuid()}', '${B}', '${p1}')`)) === 'CAIXA_PERIODO_INFORMADO');
    T('app antigo não fecha por data', erro(await x.sql(`insert into caixa_fechamentos (empresa_id, data, esperado_dinheiro_centavos, contado_dinheiro_centavos, diferenca_centavos, idempotency_key, actor_id) values ('${E}', current_date, 0, 0, 0, '${uuid()}', '${B}')`)) === 'CAIXA_FECHAR_POR_PERIODO');
    const cf = await conferir(x, p1, 23000); T('conferir não fecha', cf.diferencaCentavos === -1000 && !(await um(x, `select fechado_em from caixa_periodos where id='${p1}'`)), cf);

    // 3. Fechar: não bate, conta de novo, motivo.
    const kn = uuid(); const n1 = await fechar(x, p1, 20000, { k: kn, m: 'chute' });
    T('primeira contagem errada não fecha nem com motivo', n1.resultado === 'nao_bateu', n1);
    T('reenvio da contagem devolve o mesmo', (await fechar(x, p1, 20000, { k: kn, m: 'chute' })).resultado === 'nao_bateu');
    T('contagem recusada: mesma chave, outro fica recusa', (await fechar(x, p1, 20000, { k: kn, m: 'chute', f: 100 })).erro === 'IDEMPOTENCY_MISMATCH');
    T('contagem recusada: mesma chave, outro destino recusa', (await fechar(x, p1, 20000, { k: kn, m: 'chute', d: 'banco' })).erro === 'IDEMPOTENCY_MISMATCH');
    T('contagem recusada: mesma chave, outro motivo recusa', (await fechar(x, p1, 20000, { k: kn, m: 'outro' })).erro === 'IDEMPOTENCY_MISMATCH');
    T('contagem recusada: mesma chave, outra data recusa', (await fechar(x, p1, 20000, { k: kn, m: 'chute', data: 'current_date - 1' })).erro === 'IDEMPOTENCY_MISMATCH');
    T('sem motivo não fecha', (await fechar(x, p1, 23500)).resultado === 'precisa_motivo');
    T('fica maior que o contado recusa', (await fechar(x, p1, 100, { f: 200, d: null })).erro === 'CAIXA_PEDIDO_INVALIDO');
    T('saída sem destino recusa', (await fechar(x, p1, 23500, { f: 0, d: null })).erro === 'CAIXA_PEDIDO_INVALIDO');
    const kf = uuid(); const f1 = await fechar(x, p1, 23500, { f: 15000, m: 'Troco errado', k: kf });
    T('fecha com diferença e motivo', f1.resultado === 'fechado' && f1.diferencaCentavos === -500, f1);
    T('guarda a primeira contagem e o destino', await um(x, `select primeira_contagem_centavos || '|' || fica_centavos || '|' || destino || '|' || fundo_troco_centavos from caixa_fechamentos where id='${f1.fechamentoId}'`) === '20000|15000|cofre|15000');
    T('reenvio do fechamento devolve o mesmo', (await fechar(y, p1, 23500, { f: 15000, m: 'Troco errado', k: kf })).fechamentoId === f1.fechamentoId);
    T('fechamento efetivado: mesma chave, outra data recusa', (await fechar(y, p1, 23500, { f: 15000, m: 'Troco errado', k: kf, data: 'current_date - 1' })).erro === 'IDEMPOTENCY_MISMATCH');
    T('contagem recusada continua idempotente após fechamento do período', (await fechar(y, p1, 20000, { k: kn, m: 'chute' })).resultado === 'nao_bateu');
    T('outro pedido recebe já fechado', (await fechar(y, p1, 23500, { f: 15000, m: 'Troco errado' })).erro === 'CAIXA_JA_FECHADO');

    // 4. Caixa fechado: nada entra; o que já entrou continua respondendo.
    for (const forma of ['dinheiro', 'pix']) T(`fechado: ${forma} recusa`, (await venda(x, 100, { forma })).erro === 'CAIXA_FECHADO');
    T('fechado: nada parcial', await um(x, `select count(*) from comandos where empresa_id='${E}'`) === '4');
    T('fechado: retirada recusa', await ajuste(x, 'sangria', 1) === 'CAIXA_FECHADO');
    T('fechado: crédito recusa', await receber(x, 1) === 'CAIXA_FECHADO');
    const estornar = () => json(x, `select comanda_estornar('${E}', '${v1}', ${L(JSON.stringify({ tipo: 'total', motivoCodigo: 'erro_lancamento', motivo: 'Estorno de teste', data: DIA, idempotencyKey: 'e1' }))}::jsonb, '${A}')`);
    const DIA = await um(x, 'select current_date');
    T('fechado: estorno recusa', (await estornar()).erro === 'CAIXA_FECHADO');
    T('fechado: comanda reenviada responde', (await venda(x, 6000, { id: v1 })).idempotent === true);

    // 5. Reabrir.
    T('reabrir sem motivo recusa', (await reabrir(x, p1, '')).erro === 'CAIXA_PEDIDO_INVALIDO');
    const kr = uuid(); const r1 = await reabrir(x, p1, 'Contei errado', { k: kr }); T('reabre', r1.periodoId === p1 && r1.cicloId && r1.cicloId !== p1);
    const replayR1 = await reabrir(x, p1, 'Contei errado', { k: kr }); T('reenvio da reabertura', replayR1.idempotent === true && replayR1.cicloId === r1.cicloId);
    T('o que saiu continua fora', await esperado(p1) === 15500, await esperado(p1));
    T('fechamento anterior guardado', await um(x, `select count(*) from caixa_fechamentos where id='${f1.fechamentoId}'`) === '1');
    T('depois de reabrir, recomeça a contagem', (await fechar(x, p1, 15000, { f: 15000, m: 'Troco errado', ciclo: r1.cicloId })).resultado === 'nao_bateu');
    const f2 = await fechar(x, p1, 15500, { f: 15000, ciclo: r1.cicloId }); T('fecha certo', f2.resultado === 'fechado' && f2.diferencaCentavos === 0, f2);

    // 6. Turno seguinte no mesmo dia; estorno do caixa antigo sai do novo.
    T('diferença na abertura pede motivo', (await abrir(x, 14000)).erro === 'CAIXA_MOTIVO_OBRIGATORIO');
    const p2 = (await abrir(x, 14000, { m: 'Usaram como troco' })).periodoId; T('segundo turno', p2 && p2 !== p1);
    T('não reabre o anterior', (await reabrir(x, p1)).erro === 'CAIXA_SEGUINTE_JA_ABERTO');
    const es = await estornar(); T('estorno sai do caixa de agora', !es.erro && await esperado(p2) === 8000 && await esperado(p1) === 15500, [es, await esperado(p2), await esperado(p1)]);

    // 7. Corridas entre venda e fechamento.
    await um(x, 'begin'); await venda(x, 1000); let f = fechar(y, p2, 8000, { f: 8000 });
    T('fechar espera a venda em andamento', await bloqueada(y)); await um(x, 'commit');
    T('a venda entrou na conta', (await f).resultado === 'nao_bateu' && await esperado(p2) === 9000, await f);
    await um(x, 'begin'); T('fecha em transação', (await fechar(x, p2, 9000, { f: 9000 })).resultado === 'fechado'); const tarde = venda(y, 700);
    T('venda espera o fechamento', await bloqueada(y)); await um(x, 'commit');
    T('venda atrasada é recusada', (await tarde).erro === 'CAIXA_FECHADO', await tarde);
    const [a1, a2] = await Promise.all([abrir(x, 9000), abrir(y, 9000)]);
    T('dois aparelhos, um caixa', [a1, a2].filter(r => r.periodoId).length === 1 && [a1, a2].some(r => r.erro === 'CAIXA_JA_ABERTO'), [a1, a2]);
    const p3 = a1.periodoId || a2.periodoId;
    const [c1, c2] = await Promise.all([fechar(x, p3, 9000, { f: 9000 }), fechar(y, p3, 9000, { f: 9000 })]);
    T('dois fechamentos, um grava', [c1, c2].filter(r => r.resultado === 'fechado').length === 1 && [c1, c2].some(r => r.erro === 'CAIXA_JA_FECHADO'), [c1, c2]);
    const [b1, b2] = await Promise.all([abrir(x, 9000), reabrir(y, p3)]);
    T('abrir o seguinte e reabrir o anterior: só um', [b1, b2].filter(r => r.periodoId).length === 1, [b1, b2]);
    T('nunca dois abertos na mesma gaveta', await um(x, `select count(*) from caixa_periodos where unidade_id='${U}' and fechado_em is null`) === '1');

    // 8. Vários dias e duas unidades.
    const pu = (await abrir(x, 5000, { u: U2 })).periodoId;
    T('venda vai para a unidade certa', (await venda(x, 400, { u: U2 })).comandoId && await esperado(pu) === 5400);
    T('sem unidade e dois abertos: recusa', (await venda(x, 400, { u: null })).erro === 'CAIXA_UNIDADE_INDETERMINADA');
    T('outra empresa não é afetada', erro(await x.sql(`insert into caixa_ajustes (empresa_id, data, tipo, valor_centavos, motivo, idempotency_key, actor_id) values ('${E2}', current_date, 'sangria', 1, 'teste', '${uuid()}', '${A}')`)) === 'OK');
    T('outra empresa não fecha este caixa', (await fechar(x, pu, 0, { e: E2, a: A })).erro === 'CAIXA_NAO_ENCONTRADO');

    // 9. Primeira abertura x fechamento legado, nas duas ordens.
    const legado = (s, e, a) => s.sql(`insert into caixa_fechamentos (empresa_id, data, esperado_dinheiro_centavos, contado_dinheiro_centavos, diferenca_centavos, idempotency_key, actor_id) values ('${e}', current_date, 0, 0, 0, '${uuid()}', '${a}')`);
    await um(x, 'begin'); T('fechamento legado em curso', erro(await legado(x, E2, A)) === 'OK');
    const inicioE2 = abrir(y, 0, { e: E2, u: UX, a: A });
    T('primeira abertura espera fechamento legado em curso', await bloqueada(y)); await um(x, 'commit');
    const pe2 = (await inicioE2).periodoId; T('primeira abertura após legado', pe2);
    const [E3, U3] = Array.from({ length: 2 }, uuid);
    await um(adm, `insert into empresas (id, nome) values ('${E3}', 'Fixture 3'); insert into unidades (id, empresa_id, nome) values ('${U3}', '${E3}', 'U3'); insert into empresa_memberships (empresa_id, user_id, role) values ('${E3}', '${A}', 'admin')`);
    await um(x, 'begin'); T('primeira abertura em curso', (await abrir(x, 0, { e: E3, u: U3, a: A })).periodoId);
    const legadoTarde = legado(y, E3, A);
    T('fechamento legado espera primeira abertura em curso', await bloqueada(y)); await um(x, 'commit');
    T('legado atrasado recusado', erro(await legadoTarde) === 'CAIXA_FECHAR_POR_PERIODO');

    // Fixture de desfechos históricos: sem relógio real avançado, representa respostas perdidas há 3 dias.
    const ka = uuid(); const krAntiga = uuid();
    await um(adm, `insert into caixa_fechamentos (empresa_id, data, fundo_troco_centavos, esperado_dinheiro_centavos, contado_dinheiro_centavos, diferenca_centavos, idempotency_key, actor_id, caixa_periodo_id, primeira_contagem_centavos, fica_centavos, destino) values ('${E2}', current_date-3, 0, 0, 0, 0, '${ka}', '${A}', '${pe2}', 0, 0, null)`);
    await um(adm, `insert into caixa_contagens (empresa_id, periodo_id, tipo, contado_centavos, esperado_centavos, chave, actor_id, pedido_fechamento, resultado_fechamento) values ('${E2}', '${pe2}', 'fechamento', 1, 0, '${krAntiga}', '${A}', jsonb_build_object('data', current_date-3, 'fica', 1, 'destino', null, 'motivo', null, 'cicloId', '${pe2}'::uuid), 'nao_bateu'), ('${E2}', '${pe2}', 'fechamento', 0, 0, '${ka}', '${A}', jsonb_build_object('data', current_date-3, 'fica', 0, 'destino', null, 'motivo', null, 'cicloId', '${pe2}'::uuid), 'fechado')`);
    const atraso = await fechar(x, pe2, 0, { e: E2, a: A, k: ka, data: 'current_date-3' });
    T('replay efetivado há 3 dias', atraso.resultado === 'fechado' && atraso.idempotent === true);
    const atrasoRecusado = await fechar(x, pe2, 1, { e: E2, a: A, k: krAntiga, f: 1, data: 'current_date-3' });
    T('replay contagem recusada há 3 dias', atrasoRecusado.resultado === 'nao_bateu' && atrasoRecusado.idempotent === true);
    T('novo pedido há 3 dias continua recusado', (await fechar(x, pe2, 0, { e: E2, a: A, data: 'current_date-3' })).erro === 'CAIXA_PEDIDO_INVALIDO');

    // 9b. Uma intenção de fechamento pertence ao ciclo em que foi criada.
    // Prova RED de contrato em uma empresa sintética própria: não envia a primeira intenção
    // até depois da reabertura. No RED anterior, a assinatura não identificava a geração.
    const [E4, U4] = Array.from({ length: 2 }, uuid);
    await um(adm, `insert into empresas (id, nome) values ('${E4}', 'Fixture ciclo'); insert into unidades (id, empresa_id, nome) values ('${U4}', '${E4}', 'U4'); insert into empresa_memberships (empresa_id, user_id, role) values ('${E4}', '${A}', 'admin')`);
    const p4 = (await abrir(x, 0, { e: E4, u: U4, a: A })).periodoId;
    const antigaChave = uuid();
    const concluidaChave = uuid();
    const fechado4 = await fechar(x, p4, 0, { e: E4, a: A, k: concluidaChave });
    T('ciclo original fecha', fechado4.resultado === 'fechado');
    const abriu4 = await json(x, `select caixa_reabrir('${E4}', '${p4}', 'Revisar contagem', '${uuid()}', '${A}')`);
    T('reabre o ciclo mantendo seu período', abriu4.periodoId === p4 && abriu4.cicloId && abriu4.cicloId !== p4);
    const rep4 = await fechar(y, p4, 0, { e: E4, a: A, k: concluidaChave });
    T('replay original conserva o desfecho após reabrir', rep4.fechamentoId === fechado4.fechamentoId && rep4.idempotent === true);
    const antiga4 = await fechar(y, p4, 0, { e: E4, a: A, k: antigaChave });
    T('intenção de ciclo anterior não fecha período reaberto', antiga4.erro === 'CAIXA_CICLO_ALTERADO' && !(await um(x, `select fechado_em from caixa_periodos where id='${p4}'`)), antiga4);
    T('replay original com ciclo trocado recusa', (await fechar(y, p4, 0, { e: E4, a: A, k: concluidaChave, ciclo: abriu4.cicloId })).erro === 'IDEMPOTENCY_MISMATCH');
    T('fechamento sem ciclo recusa', (await fechar(y, p4, 0, { e: E4, a: A, ciclo: null })).erro === 'CAIXA_PEDIDO_INVALIDO');
    T('intenção nova do ciclo vigente fecha', (await fechar(y, p4, 0, { e: E4, a: A, ciclo: abriu4.cicloId })).resultado === 'fechado');

    // 10. Permissões e histórico.
    for (const papel of ['anon', 'authenticated']) { const s = S(papel); T(`${papel} sem acesso`, (await s.sql('select * from caixa_periodos')).estado === '42501' && (await abrir(s, 1)).estado === '42501'); }
    T('service_role não grava direto', (await x.sql(`update caixa_periodos set fechado_em = now()`)).estado === '42501');
    T('histórico imutável', (await adm.sql(`update caixa_periodos set fundo_centavos = 1`)).estado === '55000' && (await adm.sql('delete from caixa_contagens')).estado === 'P0001');
    if (nome === 'normal') {
      let recusa = '';
      try { execFileSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', banco], { input: DOWN, stdio: 'pipe' }); } catch (e) { recusa = String(e.stderr); }
      T('rollback recusa com caixa gravado', /rollback recusado/.test(recusa) && Number(await um(adm, 'select count(*) from caixa_periodos')) > 0, recusa);
    }
  } catch (e) { falhas.push('EXCECAO ' + e.message); if (nome === 'normal') console.log(e); }
  await Promise.all(abertas.map(s => s.fechar()));
  execFileSync('dropdb', ['--force', banco]);
  return { falhas, total };
}

const origem = process.env.TEST_DB || 'hopeos_migrations_test';
const [normal, ...controles] = await Promise.all([
  provar(origem, 'normal', UP),
  // Cada controle tira uma proteção; a prova tem de falhar no ponto certo.
  ...[
    ['sem_ciclo', "if p_ciclo is distinct from v_ciclo then raise exception 'CAIXA_CICLO_ALTERADO' using errcode = 'HS409'; end if;", 'null;', 'intenção de ciclo anterior não fecha período reaberto'],
    ['sem_legado_share', "perform pg_advisory_xact_lock_shared(hashtextextended('caixa-inicio:' || new.empresa_id, 0));", 'null;', 'primeira abertura espera fechamento legado em curso'],
    ['sem_replay_antigo', 'if p_actor is null or p_contado is null or p_contado < 0 or p_fica is null or p_fica not between 0 and p_contado', 'if abs(p_data - current_date) > 1 or p_actor is null or p_contado is null or p_contado < 0 or p_fica is null or p_fica not between 0 and p_contado', 'replay efetivado há 3 dias'],
    ['sem_payload_recusado', 'or c.pedido_fechamento is distinct from v_pedido then', 'then', 'contagem recusada: mesma chave, outro fica recusa'],
    ['sem_share', 'order by p.id for share) abertos', 'order by p.id) abertos', 'venda atrasada é recusada'],
    ['sem_inicio', "perform pg_advisory_xact_lock(hashtextextended('caixa-inicio:' || p_empresa, 0));", 'null;', 'primeira abertura espera a venda em andamento'],
    ['sem_saida', "- coalesce((select sum(f.contado_dinheiro_centavos - f.fica_centavos)", '- 0 * coalesce((select sum(f.contado_dinheiro_centavos - f.fica_centavos)', 'o que saiu continua fora'],
    ['sem_reconta', '(v_antes = 0 or coalesce', '(false or coalesce', 'primeira contagem errada não fecha nem com motivo'],
    ['sem_trava', "raise exception 'CAIXA_FECHADO' using errcode = 'HS409', detail = 'abra o caixa para continuar';", 'return null;', 'fechado: dinheiro recusa'],
    ['sem_seguinte', 'n.ordem > v.ordem', 'false', 'não reabre o anterior'],
    ['estorno_antigo', "if new.comando_id is not null and new.tipo = 'entrada_pagamento' then", 'if true then', 'fechado: estorno recusa']
  ].map(async ([nome, de, para, alvo]) => { const r = await provar(origem, nome, trocar(UP, de, para)); return { nome, alvo, ok: r.falhas.includes(alvo), falhas: r.falhas }; })
]);

// Ciclo aplica → desfaz → reaplica, comparando o esquema.
const ciclo = `prova_caixa_periodo_ciclo_${process.pid}`;
cloneSemGuarda(origem, ciclo);
const roda = sql => execFileSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', ciclo], { input: sql, stdio: ['pipe', 'ignore', 'inherit'] });
const esquema = () => execFileSync('pg_dump', ['--schema-only', '-d', ciclo], { encoding: 'utf8', maxBuffer: 1 << 28 }).replace(/^\\(un)?restrict .*$/gm, '');
const antes = esquema(); roda(UP); const com = esquema(); roda(DOWN); const depois = esquema(); roda(UP);
const cicloOk = antes === depois && com !== antes && esquema() === com;
execFileSync('dropdb', ['--force', ciclo]);

// Composição opcional no mesmo runner: se a guarda estiver presente, os dois
// contratos são exercitados juntos em clones, sem criar uma segunda infraestrutura.
async function provarComposicao() {
  const caminho = new URL('../../docs/planning/CAIXA_GUARDA_FECHAMENTO_DRAFT.md', import.meta.url);
  if (!existsSync(caminho)) return true;
  const guarda = readFileSync(caminho, 'utf8');
  const gUP = bloco('up', guarda), gDOWN = bloco('down', guarda);
  const banco = `prova_caixa_composicao_${process.pid}`;
  cloneSemGuarda(origem, banco);
  const adm = new Sessao(banco, null);
  let total = 0;
  const T = (condicao, nome) => { if (!condicao) throw new Error(nome); total++; };
  try {
    await um(adm, gUP); await um(adm, UP);
    let recusa = '';
    try { execFileSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', banco], { input: gDOWN, stdio: 'pipe' }); } catch (e) { recusa = String(e.stderr); }
    T(recusa.includes('reverta primeiro'), 'DOWN fora de ordem deve recusar');
    await um(adm, DOWN); await um(adm, gDOWN);
    T(await um(adm, "select to_regclass('public.caixa_periodos') is null and to_regclass('public.caixa_intencoes') is null") === 't', 'DOWN inverso limpo');
    await um(adm, gUP);
    const [e,u,a,k,k2] = Array.from({ length: 5 }, uuid);
    await um(adm, `insert into empresas(id,nome) values('${e}','Fixture composição'); insert into unidades(id,empresa_id,nome) values('${u}','${e}','U'); insert into app_users(id,nome) values('${a}','Fixture'); insert into empresa_memberships(empresa_id,user_id,role) values('${e}','${a}','admin')`);
    const cancelar = chave => adm.sql(`select caixa_fechamento_cancelar('${e}','${a}','${chave}',current_date,9000,0,null)`);
    T((await cancelar(k)).linhas[0] === 'CANCELADA', 'cancelamento anterior preservado');
    await um(adm, UP);
    const p = JSON.parse(await um(adm, `select caixa_abrir('${e}','${u}',10000,null,'${uuid()}','${a}')`)).periodoId;
    const fechar = chave => adm.sql(`select caixa_fechar('${e}','${p}',9000,0,'cofre',null,current_date,'${chave}','${a}','${p}')`);
    const r = await fechar(k);
    T(r.estado === 'P0001' && r.erro === 'INTENCAO_CANCELADA', 'chave cancelada recusa fechamento');
    T(await um(adm, `select count(*) from caixa_contagens where empresa_id='${e}' and chave='${k}'`) === '0', 'sem contagem contraditória');
    T(JSON.parse((await fechar(k2)).linhas[0]).resultado === 'nao_bateu', 'contagem válida');
    const c = await cancelar(k2);
    T(c.estado === 'P0001' && c.erro === 'INTENCAO_PERIODO', 'contagem impede cancelamento');
    T(JSON.parse((await fechar(k2)).linhas[0]).resultado === 'nao_bateu', 'replay preservado');
    console.log(`prova de composição: ${total}/8`);
    return true;
  } catch(e) { console.error('FALHOU composição:', e.message); return false; }
  finally { await adm.fechar(); execFileSync('dropdb', ['--force', banco]); }
}
const composicaoOk = await provarComposicao();

for (const c of controles) console.log(`${c.ok ? 'OK    ' : 'FALHOU'} controle ${c.nome}: ${c.ok ? 'detectado em' : 'não detectado; falhas: ' + c.falhas.join('; ') + ' | esperado'} "${c.alvo}"`);
console.log(`${cicloOk ? 'OK    ' : 'FALHOU'} aplica, desfaz e reaplica`);
console.log(`prova do caixa por período: ${normal.total - normal.falhas.length}/${normal.total}; ${controles.filter(c => c.ok).length}/${controles.length} controles detectados`);
if (normal.falhas.length) console.log('Falhas: ' + normal.falhas.join('; '));
process.exit(normal.falhas.length || !cicloOk || !composicaoOk || controles.some(c => !c.ok) ? 1 : 0);
