import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizarHex,
  razaoContraste,
  derivarTokensMarca,
  extrairPaletaDePixels
} from '../packages/shared/src/brand-theme.js';

function criarBufferPixels(width, height, pixelFn) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y);
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
  return buf;
}

test('logo monocromático preto de barbearia sobre branco/transparente retorna #18181B (claro) e #FFFFFF (escuro)', () => {
  const rgba = criarBufferPixels(20, 20, (x, y) => {
    if (x < 5) return [0, 0, 0, 0]; // transparente (ignorado)
    if (x < 10) return [250, 250, 252, 255]; // branco > #F4F4F5 (ignorado)
    return [12, 12, 14, 255]; // preto absoluto da marca
  });
  const res = extrairPaletaDePixels(rgba, 20, 20);
  assert.equal(res.monocromatico, true);
  assert.equal(res.primariaSugerida, '#18181B');
  assert.equal(res.atmosferaSugerida, 'dark');
  assert.equal(res.amostras.length, 3);

  const tokens = derivarTokensMarca(res.primariaSugerida);
  assert.equal(tokens.primaryHex, '#18181B');
  assert.equal(tokens.onPrimaryHex, '#FFFFFF');
  assert.equal(tokens.darkPrimaryHex, '#FFFFFF');
  assert.equal(tokens.darkOnPrimaryHex, '#09090B');
  assert.ok(razaoContraste(tokens.primaryHex, tokens.onPrimaryHex) >= 4.5);
  assert.ok(razaoContraste(tokens.darkPrimaryHex, tokens.darkOnPrimaryHex) >= 4.5);
});

test('logo metálico dourado claro/bege ajusta luminosidade mantendo elegância e WCAG AA >= 4.5:1', () => {
  const rgba = criarBufferPixels(20, 20, (x) => {
    if (x < 8) return [255, 255, 255, 255]; // branco puro ignorado
    return [235, 217, 180, 255]; // #EBD9B4 dourado champagne lavado
  });
  const res = extrairPaletaDePixels(rgba, 20, 20);
  assert.equal(res.monocromatico, false);
  assert.notEqual(res.primariaSugerida, '#EBD9B4', 'tom metálico lavado deve ser ajustado para legibilidade');
  const tokens = derivarTokensMarca(res.primariaSugerida);
  assert.ok(tokens.contrasteBotao >= 4.5);
  assert.ok(razaoContraste(tokens.accentLightHex, '#FFFFFF') >= 4.5);
  assert.ok(razaoContraste(tokens.accentDarkHex, '#18181B') >= 4.5);
});

test('logo de spa verde-sálvia e salão terracota sugerem atmosfera clara e extraem cor fiel', () => {
  const spa = criarBufferPixels(16, 16, (x) => (x < 4 ? [0, 0, 0, 0] : [95, 141, 114, 255]));
  const resSpa = extrairPaletaDePixels(spa, 16, 16);
  assert.equal(resSpa.monocromatico, false);
  assert.equal(resSpa.atmosferaSugerida, 'light');

  const salao = criarBufferPixels(16, 16, (x) => (x < 4 ? [255, 255, 255, 255] : [196, 92, 62, 255]));
  const resSalao = extrairPaletaDePixels(salao, 16, 16);
  assert.equal(resSalao.monocromatico, false);
  assert.equal(resSalao.atmosferaSugerida, 'light');
});

test('blindagem WCAG AA garante >= 4.5:1 em todo o espectro de cores (inclusive fronteira de luminância)', () => {
  const paleta = ['#18181B', '#174536', '#6D28D9', '#7F1D1D', '#0C1445', '#C59B5F', '#D97706', '#EC4899', '#10B981', '#767676', '#888888', '#FACC15'];
  for (const hex of paleta) {
    const t = derivarTokensMarca(hex);
    assert.ok(t, `falhou derivação para ${hex}`);
    assert.ok(razaoContraste(t.primaryHex, t.onPrimaryHex) >= 4.5, `contraste claro < 4.5 para ${hex} (${t.primaryHex}/${t.onPrimaryHex})`);
    assert.ok(razaoContraste(t.darkPrimaryHex, t.darkOnPrimaryHex) >= 4.5, `contraste escuro < 4.5 para ${hex}`);
    assert.ok(razaoContraste(t.accentLightHex, '#FFFFFF') >= 4.5, `accent claro < 4.5 para ${hex}`);
    assert.ok(razaoContraste(t.accentDarkHex, '#18181B') >= 4.5, `accent escuro < 4.5 para ${hex}`);
    assert.match(t.hoverHex, /^#[0-9A-F]{6}$/);
    assert.match(t.subtleRgba, /^rgba\(\d{1,3},\d{1,3},\d{1,3},0\.\d{1,2}\)$/);
  }
});

test('controle negativo: hex inválido ou tentativa de CSS injection retorna null', () => {
  for (const ruim of ['', 'red', '#FFF', '#12345G', '#000000;}body{display:none}', 'javascript:alert(1)']) {
    assert.equal(normalizarHex(ruim), null, `aceitou ${ruim}`);
    assert.equal(derivarTokensMarca(ruim), null, `derivou ${ruim}`);
  }
});
