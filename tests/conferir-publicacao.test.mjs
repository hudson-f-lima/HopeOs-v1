import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/conferir-publicacao.sh', import.meta.url));
const workflow = readFileSync(new URL('../.github/workflows/publicar-pwa.yml', import.meta.url), 'utf8');
const NOVA = 'a'.repeat(40);
const ANTIGA = 'b'.repeat(40);

function conferir(t, revisao, { ponta = NOVA, verdes = '1', falha = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hope-publicar-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // gh simulado: responde à ponta da main e à consulta do CI daquele SHA, nesta ordem.
  writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash
case "$2" in
  repos/dono/repo/commits/main) [ "$FALHA" != ponta ] || exit 1; echo "$PONTA" ;;
  "repos/dono/repo/actions/workflows/ci.yml/runs?head_sha=${revisao}&branch=main&event=push&status=success") [ "$FALHA" != ci ] || exit 1; echo "$VERDES" ;;
  *) exit 9 ;;
esac
`, { mode: 0o755 });
  return spawnSync('bash', [script, revisao], {
    encoding: 'utf8',
    env: { PATH: `${dir}${delimiter}${process.env.PATH}`, GITHUB_REPOSITORY: 'dono/repo', PONTA: ponta, VERDES: verdes, FALHA: falha },
  }).status;
}

test('só a ponta da main com CI verde pode ser publicada', (t) => {
  assert.equal(conferir(t, NOVA), 0);
  assert.equal(conferir(t, NOVA, { verdes: '2' }), 0);
  assert.equal(conferir(t, ANTIGA), 3, 'revisão superada na fila não publica');
  for (const verdes of ['0', '', 'null']) assert.equal(conferir(t, NOVA, { verdes }), 1, `CI "${verdes}"`);
  assert.equal(conferir(t, NOVA, { ponta: '' }), 1, 'ponta vazia não publica');
  for (const falha of ['ponta', 'ci']) assert.notEqual(conferir(t, NOVA, { falha }), 0, `consulta ${falha} falhou`);
});

test('a conferência se repete dentro da fila, no passo imediatamente anterior ao deploy', () => {
  const publicar = workflow.slice(workflow.indexOf('\n  publicar:'));
  assert.match(publicar, /concurrency:\n      group: publicar-pwa\n      queue: max/);
  const passos = publicar.split(/\n      - /).slice(1);
  const deploy = passos.findIndex((passo) => passo.startsWith('uses: actions/deploy-pages@'));
  assert.ok(deploy > 0);
  const conferencia = passos[deploy - 1];
  assert.match(conferencia, /\n        run: bash scripts\/conferir-publicacao\.sh "\$\(git rev-parse HEAD\)"\s*$/);
  assert.doesNotMatch(conferencia, /^if:|\n        if:|continue-on-error/, 'roda em toda execução e barra o deploy');
  assert.doesNotMatch(passos[deploy], /^if:|\n        if:/);
  assert.match(publicar, /permissions:\n      contents: read\n      actions: read\n/, 'a consulta do CI precisa de actions: read');
  assert.match(workflow, /\n            3\) echo "Há revisão mais nova[^\n]*GITHUB_STEP_SUMMARY" ;;\n/, 'superada nunca pede publicação');
});
