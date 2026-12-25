import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const readBuf = (rel) => readFileSync(join(ROOT, rel));

// Proveniência fixada: https://github.com/rsms/inter tag v4.1 (commit e3a3d4c57d5ecc01453a575621882a384c1995a3)
const EXPECTED_FONT_SHA256 = '693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3';
const EXPECTED_FONT_BYTES = 352240;
const EXPECTED_LICENSE_SHA256 = '262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a';
const EXTERNAL_FONT_RE = /fonts\.googleapis\.com|fonts\.gstatic\.com/i;

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function extrairMetaCsp(html) {
  const m = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  return m ? m[1] : '';
}

function extrairRenderCsp(yaml) {
  const m = yaml.match(/name:\s*Content-Security-Policy\s*\n\s*value:\s*"([^"]+)"/);
  return m ? m[1] : '';
}

function parseCspDirectives(csp) {
  const map = new Map();
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    map.set(tokens[0].toLowerCase(), new Set(tokens.slice(1)));
  }
  return map;
}

function validarTipografiaOffline({ html, css, sw, renderYaml, assets, fontBytes, licenseText }) {
  const erros = [];
  if (EXTERNAL_FONT_RE.test(html)) erros.push('HTML ainda referencia origem externa de fonte');
  if (EXTERNAL_FONT_RE.test(css)) erros.push('CSS ainda referencia origem externa de fonte');
  if (EXTERNAL_FONT_RE.test(renderYaml)) erros.push('render.yaml ainda referencia origem externa de fonte');

  const metaCsp = extrairMetaCsp(html);
  const metaDir = parseCspDirectives(metaCsp);
  if (!metaCsp) erros.push('index.html sem <meta Content-Security-Policy>');
  if (metaDir.get('font-src')?.size !== 1 || !metaDir.get('font-src')?.has("'self'")) {
    erros.push("meta CSP deve restringir font-src a 'self'");
  }
  if (EXTERNAL_FONT_RE.test(metaCsp)) erros.push('meta CSP não deve liberar Google Fonts');
  if (!html.includes('href="fonts/InterVariable.woff2"')) erros.push('index.html deve pré-carregar fonts/InterVariable.woff2');

  const renderCsp = extrairRenderCsp(renderYaml);
  const renderDir = parseCspDirectives(renderCsp);
  if (!renderCsp) erros.push('render.yaml sem Content-Security-Policy');
  if (renderDir.get('font-src')?.size !== 1 || !renderDir.get('font-src')?.has("'self'")) {
    erros.push("render.yaml CSP deve restringir font-src a 'self'");
  }
  if (!renderDir.get('frame-ancestors')?.has("'none'")) erros.push("render.yaml CSP perdeu frame-ancestors 'none'");
  if (!renderDir.get('connect-src')?.has('https://hopeos-v1.onrender.com')) erros.push('render.yaml CSP perdeu origem da API');

  if (!/@font-face\s*\{[\s\S]*font-family:\s*'Inter'[\s\S]*url\('\.\.\/fonts\/InterVariable\.woff2'\)\s*format\('woff2'\)/.test(css)) {
    erros.push('app.css deve declarar @font-face local para InterVariable.woff2');
  }
  if (!/body\{[^}]*font-family:'Inter',system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif/.test(css)) {
    erros.push('app.css deve preservar fallback de tipografia de sistema');
  }

  const versaoSw = Number((sw.match(/CACHE_NAME\s*=\s*'hope-os-shell-v1-(\d+)-/) || [])[1]);
  if (!Number.isInteger(versaoSw) || versaoSw < 165) erros.push('CACHE_NAME do SW deve ser >= v1-165');
  if (!sw.includes("'./fonts/InterVariable.woff2'")) erros.push('SW SHELL_ASSETS deve pré-cachear ./fonts/InterVariable.woff2');

  if (!Array.isArray(assets.business) || !assets.business.includes('fonts/InterVariable.woff2')) {
    erros.push('public-assets.json deve listar fonts/InterVariable.woff2 em business');
  }
  if (!Array.isArray(assets.business) || !assets.business.includes('fonts/INTER-LICENSE.txt')) {
    erros.push('public-assets.json deve listar fonts/INTER-LICENSE.txt em business');
  }
  if (Array.isArray(assets.client) && assets.client.some((p) => p.startsWith('fonts/'))) {
    erros.push('apps/client não deve acoplar fontes do business');
  }

  if (!Buffer.isBuffer(fontBytes) || fontBytes.length !== EXPECTED_FONT_BYTES || fontBytes.subarray(0, 4).toString('ascii') !== 'wOF2') {
    erros.push('InterVariable.woff2 inválido (magic wOF2 ou tamanho divergente)');
  }
  if (sha256(fontBytes) !== EXPECTED_FONT_SHA256) {
    erros.push('SHA-256 de InterVariable.woff2 divergente do artefato oficial rsms/inter v4.1');
  }
  if (!licenseText.includes('SIL OPEN FONT LICENSE Version 1.1') || sha256(Buffer.from(licenseText, 'utf8')) !== EXPECTED_LICENSE_SHA256) {
    erros.push('INTER-LICENSE.txt ausente ou divergente da licença OFL 1.1 oficial');
  }

  return erros;
}

test('HOPE-PWA-OFFLINE-FONT-01: tipografia Inter v4.1 OFL local, zero origens externas, SW/CSP/espelhos coerentes', () => {
  const estado = {
    html: read('apps/business/index.html'),
    css: read('apps/business/css/app.css'),
    sw: read('apps/business/service-worker.js'),
    renderYaml: read('render.yaml'),
    assets: JSON.parse(read('scripts/public-assets.json')),
    fontBytes: readBuf('apps/business/fonts/InterVariable.woff2'),
    licenseText: read('apps/business/fonts/INTER-LICENSE.txt'),
  };

  assert.deepEqual(validarTipografiaOffline(estado), []);

  // Inventário completo: nenhuma superfície cliente, manifest ou espelho raiz referencia Google Fonts.
  for (const rel of [
    'index.html',
    'css/app.css',
    'service-worker.js',
    'apps/business/manifest.json',
    'manifest.json',
    'apps/client/agendar.html',
    'apps/client/meu-horario.html',
    'apps/client/manifest-cliente.json',
    'apps/client/css/agendar.css',
  ]) {
    assert.equal(EXTERNAL_FONT_RE.test(read(rel)), false, `${rel} não deve referenciar Google Fonts`);
  }

  // Paridade binária dos espelhos raiz sincronizados por compat:sync.
  assert.deepEqual(readBuf('fonts/InterVariable.woff2'), estado.fontBytes);
  assert.equal(read('fonts/INTER-LICENSE.txt'), estado.licenseText);
});

test('HOPE-PWA-OFFLINE-FONT-01 controles negativos: regressões de fonte externa, CSP, SW, hash e fallback são bloqueadas', () => {
  const base = {
    html: read('apps/business/index.html'),
    css: read('apps/business/css/app.css'),
    sw: read('apps/business/service-worker.js'),
    renderYaml: read('render.yaml'),
    assets: JSON.parse(read('scripts/public-assets.json')),
    fontBytes: readBuf('apps/business/fonts/InterVariable.woff2'),
    licenseText: read('apps/business/fonts/INTER-LICENSE.txt'),
  };

  // 1) Reintroduzir Google Fonts no HTML
  const comGoogleFonts = validarTipografiaOffline({
    ...base,
    html: base.html.replace('</head>', '<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet"/></head>'),
  });
  assert.ok(comGoogleFonts.some((e) => /HTML ainda referencia/.test(e)));

  // 2) Afrouxar CSP (render.yaml e meta) para fonts.gstatic.com
  const cspFrouxa = validarTipografiaOffline({
    ...base,
    renderYaml: base.renderYaml.replace("font-src 'self'", 'font-src https://fonts.gstatic.com'),
  });
  assert.ok(cspFrouxa.some((e) => /render\.yaml CSP deve restringir font-src/.test(e)));

  // 3) Omitir fonte do precache do Service Worker
  const semSw = validarTipografiaOffline({
    ...base,
    sw: base.sw.replace("  './fonts/InterVariable.woff2',\n", ''),
  });
  assert.ok(semSw.some((e) => /SHELL_ASSETS/.test(e)));

  // 4) Adulterar um byte da fonte quebra integridade SHA-256
  const adulterada = Buffer.from(base.fontBytes);
  adulterada[adulterada.length - 1] ^= 0xff;
  const hashQuebrado = validarTipografiaOffline({ ...base, fontBytes: adulterada });
  assert.ok(hashQuebrado.some((e) => /SHA-256/.test(e)));

  // 5) Remover fallback de sistema no body
  const semFallback = validarTipografiaOffline({
    ...base,
    css: base.css.replace("font-family:'Inter',system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif", "font-family:'Inter'"),
  });
  assert.ok(semFallback.some((e) => /fallback de tipografia de sistema/.test(e)));
});
