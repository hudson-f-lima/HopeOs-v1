// Leva o laboratório HOPE-CLIENTES (labs/clientes-leitura) ao `test:architecture`, que o CI oficial já executa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import '../labs/clientes-leitura/metricas.test.cjs';

test('L01 isolamento: nenhum arquivo do produto referencia o laboratório', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const arquivos = execFileSync('git', ['ls-files', '*.js', '*.mjs', '*.cjs', '*.json', '*.html'], { cwd, encoding: 'utf8' }).split('\n');
  assert.ok(arquivos.includes('backend/src/engines/insights/piloto.js'), 'a listagem precisa cobrir o backend');
  let citam = '';
  try {
    citam = execFileSync('git', ['grep', '-l', 'clientes-leitura', '--', '*.js', '*.mjs', '*.cjs', '*.json', '*.html', ':!labs/clientes-leitura', ':!tests/clientes-leitura-lab.test.mjs'], { cwd, encoding: 'utf8' });
  } catch (erro) {
    if (erro.status !== 1) throw erro; // 1 = nenhuma ocorrência
  }
  assert.equal(citam, '');
});
