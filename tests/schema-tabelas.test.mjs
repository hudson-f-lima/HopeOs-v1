// Gate estático: toda tabela/view lida ou escrita pelo backend por nome literal precisa existir
// nas migrations versionadas. O backend em memória (dev/E2E) aceita qualquer nome de tabela e
// devolve lista vazia, então um nome errado só quebrava em produção (PostgREST → 500).
// Regressão real: GET /api/clientes/:id/ficha consultava `comando_estornos` (a tabela da 009 é
// `comanda_estornos`) e falhava para todo cliente com pelo menos uma comanda.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const migrationsDir = join(root, 'supabase', 'migrations');
const srcDir = join(root, 'backend', 'src');

function objetosDoSchema() {
  const sql = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(join(migrationsDir, f), 'utf8'))
    .join('\n');
  const nomes = new Set();
  const re = /create\s+(?:or\s+replace\s+)?(?:table|view|materialized\s+view)\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_0-9]+)/gi;
  for (const m of sql.matchAll(re)) nomes.add(m[1].toLowerCase());
  return nomes;
}

function arquivosDoBackend(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    // dev/ é o backend em memória: ele próprio declara as tabelas que simula.
    if (e.isDirectory()) { if (e.name !== 'dev') arquivosDoBackend(p, out); }
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const CHAMADAS = /\b(?:list|listDasComandas|getById|getByIdScoped|insert|insertScoped|update|updateScoped|upsert|upsertScoped|delete|deleteScoped|from|contarDesde)\(\s*'([a-z_0-9]+)'|\brequireScopedEntity\(\s*[^,()]+,\s*'([a-z_0-9]+)'/g;

function tabelasUsadas() {
  const usos = new Map();
  for (const arquivo of arquivosDoBackend(srcDir)) {
    const fonte = readFileSync(arquivo, 'utf8');
    for (const m of fonte.matchAll(CHAMADAS)) {
      const nome = m[1] || m[2];
      if (!usos.has(nome)) usos.set(nome, new Set());
      usos.get(nome).add(relative(root, arquivo));
    }
  }
  return usos;
}

test('toda tabela referenciada por nome no backend existe nas migrations', () => {
  const schema = objetosDoSchema();
  const usos = tabelasUsadas();
  assert.ok(schema.size > 30, 'o parser de migrations deveria encontrar as tabelas da fundação');
  assert.ok(usos.size > 30, 'o scanner deveria encontrar as consultas do backend');
  const inexistentes = [...usos]
    .filter(([nome]) => !schema.has(nome))
    .map(([nome, arquivos]) => `${nome} (${[...arquivos].join(', ')})`);
  assert.deepEqual(inexistentes, [], `tabelas sem migration: ${inexistentes.join('; ')}`);
});

test('a ficha do cliente lê os estornos da tabela real comanda_estornos', () => {
  const rotas = readFileSync(join(srcDir, 'routes', 'index.js'), 'utf8');
  const inicio = rotas.indexOf("router.get('/clientes/:id/ficha'");
  assert.ok(inicio >= 0, 'rota da ficha do cliente não encontrada');
  const fim = rotas.indexOf('router.', inicio + 10);
  const trecho = rotas.slice(inicio, fim);
  assert.match(trecho, /listDasComandas\('comanda_estornos'/);
  assert.doesNotMatch(trecho, /comando_estornos/);
});
