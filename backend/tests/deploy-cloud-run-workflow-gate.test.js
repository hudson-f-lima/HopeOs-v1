// Gate D-139 — workflow de deploy no Cloud Run (estático, offline, sem Google nem GitHub).
// Garante: só disparo manual, aprovação via environment, ações fixadas por SHA, sem chave JSON,
// sem acesso público concedido pelo workflow, 1 instância no máximo, segredos só por referência.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ARQUIVO = path.join(__dirname, '..', '..', '.github', 'workflows', 'deploy-cloud-run.yml');

function analisar(texto) {
  const linhas = texto.split('\n').filter(l => !/^\s*#/.test(l));
  const semComentario = linhas.join('\n');
  const usos = [...semComentario.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map(m => m[1]);
  return { semComentario, usos };
}

function falhas(texto) {
  const { semComentario: t, usos } = analisar(texto);
  const f = [];
  if (!/^on:\s*\n\s+workflow_dispatch:\s*$/m.test(t)) f.push('gatilho deve ser só workflow_dispatch');
  if (/pull_request|push:|schedule:|workflow_run/.test(t)) f.push('gatilho automático proibido');
  if (!/^\s+environment:\s*production\s*$/m.test(t)) f.push('environment production ausente');
  if (usos.length < 3 || usos.some(u => !/@[0-9a-f]{40}$/.test(u))) f.push('uses sem SHA de 40 hex');
  const idTokens = t.match(/id-token:\s*write/g) || [];
  const topo = t.split(/^jobs:/m)[0];
  if (idTokens.length !== 1 || /id-token/.test(topo)) f.push('id-token: write só no job');
  if (!/^permissions:\s*\n\s+contents:\s*read\s*$/m.test(topo)) f.push('permissions de topo devem ser contents: read');
  if (/credentials_json|GOOGLE_CREDENTIALS|"private_key"/i.test(t)) f.push('chave JSON proibida');
  if (/allow-unauthenticated|add-iam-policy-binding|allUsers/.test(t)) f.push('workflow não pode alterar acesso público');
  if (/secrets\./.test(t)) f.push('segredo do GitHub não é usado; segredos ficam no Secret Manager');
  if ((t.match(/--max-instances=1\b/g) || []).length !== 2) f.push('max-instances=1 nos dois serviços');
  if (/--min-instances=[1-9]/.test(t)) f.push('min-instances deve ser 0');
  if (!/api:\$\{GITHUB_SHA\}/.test(t)) f.push('imagem deve usar o SHA completo como tag');
  if (/:latest\b(?!")/.test(t.replace(/=[A-Z_]+:latest/g, ''))) f.push('imagem :latest proibida');
  if (!/hopeos-api-run@/.test(t) || !/hopeos-lembretes-run@/.test(t)) f.push('contas de serviço de execução ausentes');
  if (/hopeos-deploy@[^\s]*[\s\S]*--service-account="hopeos-deploy/.test(t)) f.push('serviço não roda com a conta de deploy');
  if (/API_ACCESS_TOKEN|LEGACY_TOKEN=|apiBase/.test(t)) f.push('token legado e apiBase não migram');
  if (!/--args=src\/servidorLembretes\.js/.test(t)) f.push('lembretes deve rodar servidorLembretes.js');
  const lem = t.split('Deploy hopeos-lembretes')[1] || '';
  if (/DATABASE_URL|CORS_ORIGIN/.test(lem)) f.push('lembretes não recebe DATABASE_URL nem CORS_ORIGIN');
  if (/\$\{\{\s*(vars|github\.event|inputs)\.[^}]*\}\}[^\n]*gcloud|run:[^\n]*\$\{\{\s*vars/.test(t)) f.push('vars em run: só via env');
  if (/ENV_VARS="\^@\^|\$\{ENV_VARS\}@/.test(t)) f.push('delimitador @ proibido: VAPID_SUBJECT (mailto:) contém @');
  if (/SERVER_TIMING_ENABLED=true/.test(lem)) f.push('server timing só na API');
  if (/DEFAULT_EMPRESA_ID:\?/.test(t)) f.push('DEFAULT_EMPRESA_ID é opcional (o Render não a define)');
  if ((t.match(/if \[ -n "\$\{DEFAULT_EMPRESA_ID:-\}" \]/g) || []).length !== 2) f.push('DEFAULT_EMPRESA_ID só entra se definida, nos dois serviços');
  if ((t.match(/--set-env-vars="\$ENV_VARS"/g) || []).length !== 2) f.push('env vars montadas em ENV_VARS nos dois serviços');
  return f;
}

const base = fs.readFileSync(ARQUIVO, 'utf8');

test('D139-W1: workflow real não tem nenhuma falha de política', () => {
  assert.deepEqual(falhas(base), []);
});

test('D139-W2: controle negativo — gatilho pull_request é detectado', () => {
  const ruim = base.replace('on:\n  workflow_dispatch:', 'on:\n  pull_request:\n  workflow_dispatch:');
  assert.notDeepEqual(falhas(ruim), []);
});

test('D139-W3: controle negativo — ação sem SHA, chave JSON e acesso público são detectados', () => {
  assert.ok(falhas(base.replace(/auth@[0-9a-f]{40}/, 'auth@v3')).some(x => /SHA/.test(x)));
  assert.ok(falhas(base.replace('--quiet\n\n      - name: Deploy hopeos-lembretes', '--allow-unauthenticated --quiet\n\n      - name: Deploy hopeos-lembretes')).some(x => /público/.test(x)));
  assert.ok(falhas(base.replace('service_account: ${{ env.DEPLOY_SA }}', 'credentials_json: x')).some(x => /JSON/.test(x)));
});

test('D139-W4: controle negativo — environment, max-instances e id-token no topo', () => {
  assert.ok(falhas(base.replace('    environment: production\n', '')).some(x => /environment/.test(x)));
  assert.ok(falhas(base.replace('--max-instances=1', '--max-instances=5')).some(x => /max-instances/.test(x)));
  assert.ok(falhas(base.replace('permissions:\n  contents: read\n\nconcurrency', 'permissions:\n  contents: read\n  id-token: write\n\nconcurrency')).some(x => /id-token/.test(x)));
});

test('D139-W5: controle negativo — lembretes com DATABASE_URL e tag :latest', () => {
  const lem = base.replace('VAPID_PRIVATE_KEY=VAPID_PRIVATE_KEY:latest" \\\n            --set-env-vars', 'VAPID_PRIVATE_KEY=VAPID_PRIVATE_KEY:latest,DATABASE_URL=DATABASE_URL:latest" \\\n            --set-env-vars');
  assert.notEqual(lem, base);
  assert.ok(falhas(lem).some(x => /lembretes não recebe/.test(x)));
  assert.ok(falhas(base.replace('api:${GITHUB_SHA}', 'api:latest')).some(x => /SHA completo/.test(x)));
});

test('D139-W6: controle negativo — DEFAULT_EMPRESA_ID obrigatória ou sempre enviada é detectada', () => {
  const obrig = base.replace('          # DEFAULT_EMPRESA_ID é opcional', '          : "${DEFAULT_EMPRESA_ID:?falta}"\n          # DEFAULT_EMPRESA_ID é opcional');
  assert.ok(falhas(obrig).some(x => /opcional/.test(x)));
  const sempre = base.replace('if [ -n "${DEFAULT_EMPRESA_ID:-}" ]; then', 'if true; then');
  assert.ok(falhas(sempre).some(x => /só entra se definida/.test(x)));
});

test('D139-W7: controle negativo — delimitador @ do gcloud quebra com VAPID_SUBJECT mailto', () => {
  assert.ok(falhas(base.replace('ENV_VARS="^;;^', 'ENV_VARS="^@^')).some(x => /delimitador/.test(x)));
  assert.match(base, /ENV_VARS="\^;;\^NODE_ENV/);
});


test('D139-W8: o build recebe apenas o SHA do checkout para identidade da imagem', () => {
  assert.match(base, /docker build[^\n]*--build-arg HOPEOS_BUILD_SHA="\$GITHUB_SHA"/);
  assert.deepEqual([...analisar(base).semComentario.matchAll(/\bHOPEOS_BUILD_SHA\b/g)].map(m => m[0]), ['HOPEOS_BUILD_SHA']);
  const adulterado = base.replace('ENV_VARS="^;;^NODE_ENV', 'ENV_VARS="^;;^HOPEOS_BUILD_SHA=fixture;;NODE_ENV');
  assert.notDeepEqual([...analisar(adulterado).semComentario.matchAll(/\bHOPEOS_BUILD_SHA\b/g)].map(m => m[0]), ['HOPEOS_BUILD_SHA']);
});
