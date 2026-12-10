// Offline: query adapter applies PostgREST ordering before slicing each page.
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'pagination-fixture';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');

const ordem = [{ coluna: 'created_at', ascending: false }, { coluna: 'id', ascending: false }];
function adapter(linhas, chamadas) {
  return { from() {
    const pedidos = [];
    const filtros = [];
    const q = {
      select() { return q; },
      eq(c, v) { filtros.push(r => r[c] === v); return q; },
      gte(c, v) { filtros.push(r => r[c] >= v); return q; },
      lte(c, v) { filtros.push(r => r[c] <= v); return q; },
      order(c, opcoes = {}) { pedidos.push({ c, ...opcoes }); return q; },
      async range(inicio, fim) {
        chamadas.push({ inicio, fim, pedidos });
        const dados = linhas.filter(r => filtros.every(f => f(r))).sort((a, b) => {
          for (const { c, ascending } of pedidos) {
            const diferenca = String(a[c]).localeCompare(String(b[c]));
            if (diferenca) return ascending === false ? -diferenca : diferenca;
          }
          return 0;
        });
        return { data: dados.slice(inicio, fim + 1), error: null };
      }
    };
    return q;
  } };
}

test('Histórico pagina created_at DESC e id DESC com empate na fronteira de 1000 linhas', async () => {
  const linhas = Array.from({ length: 1002 }, (_, i) => ({
    id: String(i).padStart(4, '0'), empresa_id: 'empresa-a', data: '2026-11-20',
    created_at: i === 1001 ? '2026-11-21T01:00:00Z' : '2026-11-20T01:00:00Z'
  }));
  linhas.push({ id: 'estranha', empresa_id: 'empresa-b', data: '2026-11-20', created_at: '2026-11-22T00:00:00Z' });
  const consultas = [];
  const repo = new SupabaseRepository('empresa-a');
  repo.supabase = adapter(linhas, consultas);
  const resultado = await repo.list('comandos', { empresa_id: 'empresa-a' }, { inicio: '2026-11-20', fim: '2026-11-20', ordem });
  assert.deepEqual(resultado.map(r => r.id), Array.from({ length: 1002 }, (_, i) => String(1001 - i).padStart(4, '0')));
  assert.equal(new Set(resultado.map(r => r.id)).size, 1002);
  assert.deepEqual(consultas.map(q => [q.inicio, q.fim]), [[0, 999], [1000, 1999]]);
  assert.ok(consultas.every(q => q.pedidos.length === 2));
  // Negative control: without the unique tie breaker the same fixture returns
  // ascending IDs inside the timestamp tie, including the page boundary.
  const semDesempate = await repo.list('comandos', { empresa_id: 'empresa-a' }, { ordem: [ordem[0]] });
  assert.notDeepEqual(semDesempate.map(r => r.id), resultado.map(r => r.id));
});
