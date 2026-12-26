import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const { criarLimitador, criarStoreLimiteJanela } = require(join(ROOT, 'backend/src/security/rateLimit.js'));

test('N1-RL-01 Store adapter (express-rate-limit v8): respeita tetos 60/60s e 30/60s, janela deslizante, Retry-After 60 e recusas não prolongam', () => {
  let agora = Date.parse('2026-11-10T15:00:00Z');
  const clock = () => agora;

  for (const max of [60, 30]) {
    const store = criarStoreLimiteJanela({ max, janelaMs: 60_000, clock });
    // Interface obrigatória validada por express-rate-limit v8.7.6 (source/rate-limit.ts:303-310)
    assert.equal(store.localKeys, true);
    for (const fn of ['init', 'increment', 'decrement', 'resetKey', 'resetAll']) {
      assert.equal(typeof store[fn], 'function', `store.${fn} obrigatório`);
    }

    const chave = `user|emp-a|actor-1`;
    for (let i = 1; i <= max; i++) {
      const r = store.increment(chave);
      assert.equal(r.totalHits, i);
      assert.ok(r.resetTime instanceof Date);
    }

    // Pedido max+1 excede; Retry-After calculado a partir de resetTime é 60s
    const excedido = store.increment(chave);
    assert.equal(excedido.totalHits, max + 1);
    const espera = Math.ceil((excedido.resetTime.getTime() - Date.now()) / 1000);
    assert.equal(espera, 60);

    // 59.999 ms depois ainda bloqueia (e recusas anteriores não prolongam a janela)
    agora += 59_999;
    const aindaBloq = store.increment(chave);
    assert.equal(aindaBloq.totalHits, max + 1);
    assert.equal(Math.ceil((aindaBloq.resetTime.getTime() - Date.now()) / 1000), 1);

    // +1 ms (60.000 ms) libera exatamente
    agora += 1;
    const liberado = store.increment(chave);
    assert.equal(liberado.totalHits, 1);

    // resetKey e resetAll limpam o estado
    store.resetKey(chave);
    assert.equal(store.tamanho, 0);
    store.increment(chave);
    assert.equal(store.tamanho, 1);
    store.resetAll();
    assert.equal(store.tamanho, 0);
  }
});

test('N1-RL-02 isolamento por ator/empresa/família, 200 chamadas concorrentes e teto de memória (maxChaves)', async () => {
  let agora = 1_700_000_000_000;
  const sConsulta = criarStoreLimiteJanela({ max: 60, janelaMs: 60_000, clock: () => agora });
  const sCancel = criarStoreLimiteJanela({ max: 30, janelaMs: 60_000, clock: () => agora });

  const rs = await Promise.all(Array.from({ length: 200 }, () => Promise.resolve(sConsulta.increment('user|E1|A1'))));
  assert.equal(rs.filter(r => r.totalHits <= 60).length, 60);
  assert.equal(rs.filter(r => r.totalHits > 60).length, 140);

  // Colega, outra empresa e outra família não são afetados
  assert.equal(sConsulta.increment('user|E1|A2').totalHits, 1);
  assert.equal(sConsulta.increment('user|E2|A1').totalHits, 1);
  assert.equal(sCancel.increment('user|E1|A1').totalHits, 1);

  // Controle negativo: teto não positivo recusa na criação; saturação de maxChaves falha fechado
  assert.throws(() => criarStoreLimiteJanela({ max: 0, janelaMs: 60_000 }), /positivo/);
  const pequeno = criarStoreLimiteJanela({ max: 1, janelaMs: 60_000, clock: () => agora, maxChaves: 2 });
  assert.equal(pequeno.increment('k1').totalHits, 1);
  assert.equal(pequeno.increment('k2').totalHits, 1);
  assert.equal(pequeno.increment('k3').totalHits, 2, 'chave excedente acima de maxChaves falha fechado');
});

test('N1-RL-03 contrato estrutural de financeiroOps.js: express-rate-limit padrão antes de authorize, sem duplicação e sem nova dependência', () => {
  const src = readFileSync(join(ROOT, 'backend/src/routes/financeiroOps.js'), 'utf8');
  const pkg = JSON.parse(readFileSync(join(ROOT, 'backend/package.json'), 'utf8'));

  assert.equal(pkg.dependencies['express-rate-limit'], '8.7.6', 'reutiliza express-rate-limit 8.7.6 já existente');

  function validarRotasCaixa(codigo) {
    const erros = [];
    if (!/require\(['"]express-rate-limit['"]\)/.test(codigo)) erros.push('falta import direto de express-rate-limit');
    if (/criarLimiteDeRota/.test(codigo)) erros.push('proteção duplicada ou legado criarLimiteDeRota ainda presente em financeiroOps.js');
    for (const [rota, lim, perm] of [
      ["'/caixa/ajustes/tentativa'", 'limiteConsultaAjuste', "'caixa:movimentar'"],
      ["'/caixa/fechamentos/tentativa'", 'limiteConsultaFechamento', "'caixa:fechar'"],
      ["'/caixa/fechamentos/tentativa/cancelar'", 'limiteCancelamento', "'caixa:fechar'"]
    ]) {
      const re = new RegExp(`router\\.(?:get|post)\\(${rota},\\s*exigirAtorTentativaCaixa,\\s*${lim},\\s*authorize\\(${perm}\\)`);
      if (!re.test(codigo)) erros.push(`ordem inválida na rota ${rota}`);
    }
    if (!/const limiteConsultaAjuste = rateLimit\(\{[\s\S]*?limit:\s*60/.test(codigo)) erros.push('limiteConsultaAjuste fora do padrão rateLimit(60)');
    if (!/const limiteConsultaFechamento = rateLimit\(\{[\s\S]*?limit:\s*60/.test(codigo)) erros.push('limiteConsultaFechamento fora do padrão rateLimit(60)');
    if (!/const limiteCancelamento = rateLimit\(\{[\s\S]*?limit:\s*30/.test(codigo)) erros.push('limiteCancelamento fora do padrão rateLimit(30)');
    if (/keyGenerator[\s\S]*req\.ip/.test(codigo)) erros.push('keyGenerator não pode depender de req.ip');
    return erros;
  }

  assert.deepEqual(validarRotasCaixa(src), []);

  // Controles negativos: omitir rateLimit ou inverter ordem com authorize falha imediatamente.
  const semLimite = src.replace('exigirAtorTentativaCaixa, limiteCancelamento, authorize(', 'exigirAtorTentativaCaixa, authorize(');
  assert.ok(validarRotasCaixa(semLimite).some(e => e.includes('cancelar')));
  const ordemInvertida = src.replace('exigirAtorTentativaCaixa, limiteConsultaAjuste, authorize(', 'authorize(\'caixa:movimentar\'), limiteConsultaAjuste, exigirAtorTentativaCaixa, (');
  assert.ok(validarRotasCaixa(ordemInvertida).some(e => e.includes('ajustes/tentativa')));
});

test('N1-RL-04 micro-benchmark local: overhead do Store adapter vs criarLimitador direto', () => {
  let agora = 1_700_000_000_000;
  const N = 50_000;
  const lim = criarLimitador();
  const t0 = performance.now();
  for (let i = 0; i < N; i++) lim.excedeu(`k${i & 255}`, 60, 60_000, agora + i);
  const directMs = performance.now() - t0;

  const store = criarStoreLimiteJanela({ max: 60, janelaMs: 60_000, clock: () => agora });
  const t1 = performance.now();
  for (let i = 0; i < N; i++) {
    agora += 1;
    store.increment(`k${i & 255}`);
  }
  const storeMs = performance.now() - t1;
  assert.ok(Number.isFinite(directMs) && Number.isFinite(storeMs) && storeMs < 2000, `direct=${directMs.toFixed(2)}ms store=${storeMs.toFixed(2)}ms`);
});
