// Gate focal — HOPE-CD-UNBLOCK-01: guarda de tipo real (Buffer / ArrayBufferView / string)
// em ProfissionalFotoStorage (remediação CodeQL js/type-confusion-through-parameter-tampering).
// Fixtures sintéticas em memória, sem banco real, sem rede, sem mutar produção.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const {
  MAX_FOTO_BYTES,
  setMemoryFotoStore,
  detectarFormatoFoto,
  caminhoCanonicoFoto,
  salvarFoto,
  lerFoto,
  removerFoto
} = require('../src/services/ProfissionalFotoStorage');
const { salvarLogo, setMemoryLogoStore } = require('../src/services/EmpresaLogoStorage');

const EMP_A = '11111111-1111-4111-8111-111111111111';
const EMP_B = '22222222-2222-4222-8222-222222222222';
const PROF_1 = 'aaaaaaaa-1111-4111-8111-111111111111';

const PNG_VALIDO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);
const JPEG_VALIDO = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const WEBP_VALIDO = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38]);

test('rejeita type confusion (arrays, objetos forjados, strings, Uint8Array e Buffer.prototype forjado)', async () => {
  const spoofedJpeg = Object.create(Buffer.prototype, {
    length: { value: 12 },
    byteLength: { value: 12 },
    0: { value: 0xff },
    1: { value: 0xd8 },
    2: { value: 0xff }
  });
  const bareSpoofed = Object.create(Buffer.prototype);
  const invalidos = [
    ['fake', 'array'],
    [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0],
    { length: 12, byteLength: 12, 0: 0xff, 1: 0xd8, 2: 0xff },
    'RIFF1234WEBP',
    123456789012,
    true,
    null,
    undefined,
    new Uint8Array(JPEG_VALIDO),
    spoofedJpeg,
    bareSpoofed
  ];

  for (const entrada of invalidos) {
    assert.throws(
      () => detectarFormatoFoto(entrada),
      err => err && err.statusCode === 422 && err.code === 'INVALID_IMAGE_FORMAT'
    );
    await assert.rejects(
      () => salvarFoto(EMP_A, PROF_1, entrada),
      err => err && err.statusCode === 422 && err.code === 'INVALID_IMAGE_FORMAT'
    );
    await assert.rejects(
      () => salvarLogo(EMP_A, entrada),
      err => err && err.statusCode === 422 && err.code === 'INVALID_IMAGE_FORMAT'
    );
  }
});

test('rejeita parameter tampering com arrays/não-strings em caminhoCanonicoFoto, lerFoto e removerFoto', async () => {
  assert.throws(() => caminhoCanonicoFoto([EMP_A], PROF_1, 'png'), { statusCode: 422, code: 'INVALID_IMAGE_PATH' });
  assert.throws(() => caminhoCanonicoFoto(EMP_A, [PROF_1], 'png'), { statusCode: 422, code: 'INVALID_IMAGE_PATH' });
  assert.throws(() => caminhoCanonicoFoto(EMP_A, PROF_1, ['png']), { statusCode: 422, code: 'INVALID_IMAGE_PATH' });
  assert.throws(() => caminhoCanonicoFoto(EMP_A, '../outro', 'png'), { statusCode: 422, code: 'INVALID_IMAGE_PATH' });

  const store = new Map();
  setMemoryFotoStore(store);
  try {
    const salvo = await salvarFoto(EMP_A, PROF_1, PNG_VALIDO);
    assert.equal(await lerFoto([salvo.path]), null);
    assert.equal(await lerFoto({ toString: () => salvo.path }), null);
    await removerFoto([salvo.path]);
    assert.ok(store.has(salvo.path), 'removerFoto com array não deve apagar objeto salvo');
  } finally {
    setMemoryFotoStore(null);
  }
});

test('preserva formatos permitidos (JPEG, PNG, WebP), bloqueia SVG/HTML/PDF e respeita limites 12 B .. 2 MB', () => {
  assert.deepEqual(detectarFormatoFoto(JPEG_VALIDO), { mime: 'image/jpeg', ext: 'jpg' });
  assert.deepEqual(detectarFormatoFoto(PNG_VALIDO), { mime: 'image/png', ext: 'png' });
  assert.deepEqual(detectarFormatoFoto(WEBP_VALIDO), { mime: 'image/webp', ext: 'webp' });

  // Limites exatos: 11 B rejeitado (422), 12 B aceito, 2 MB aceito, 2 MB + 1 rejeitado (413).
  assert.throws(() => detectarFormatoFoto(JPEG_VALIDO.subarray(0, 11)), { statusCode: 422, code: 'INVALID_IMAGE_FORMAT' });
  const exatoMax = Buffer.alloc(MAX_FOTO_BYTES);
  JPEG_VALIDO.copy(exatoMax, 0);
  assert.deepEqual(detectarFormatoFoto(exatoMax), { mime: 'image/jpeg', ext: 'jpg' });
  const acimaMax = Buffer.alloc(MAX_FOTO_BYTES + 1);
  JPEG_VALIDO.copy(acimaMax, 0);
  assert.throws(() => detectarFormatoFoto(acimaMax), { statusCode: 413, code: 'IMAGE_TOO_LARGE' });

  // Formatos inseguros / truncados continuam bloqueados (422).
  for (const ruim of [
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    Buffer.from('<html><body>xss</body></html>'),
    Buffer.from('%PDF-1.7\n1 0 obj\n'),
    Buffer.from('RIFF1234AVI '),
    Buffer.alloc(12)
  ]) {
    assert.throws(() => detectarFormatoFoto(ruim), { statusCode: 422, code: 'INVALID_IMAGE_FORMAT' });
  }
});

test('preserva ciclo de upload/substituição/remoção, isolamento por tenant e guarda fotoPathAnterior em memória', async () => {
  const store = new Map();
  const logoStore = new Map();
  setMemoryFotoStore(store);
  setMemoryLogoStore(logoStore);
  try {
    // Chave arbitrária, caminho de outro tenant ou de outro profissional nunca deve ser apagado via fotoPathAnterior.
    const PROF_2 = 'bbbbbbbb-1111-4111-8111-111111111111';
    store.set('../chave-arbitraria', { buffer: PNG_VALIDO, mime: 'image/png' });
    const salvoB = await salvarFoto(EMP_B, PROF_1, PNG_VALIDO);
    const salvoAProf2 = await salvarFoto(EMP_A, PROF_2, PNG_VALIDO);
    const salvoA1 = await salvarFoto(EMP_A, PROF_1, PNG_VALIDO, '../chave-arbitraria');
    await salvarFoto(EMP_A, PROF_1, JPEG_VALIDO, salvoB.path);
    await salvarFoto(EMP_A, PROF_1, PNG_VALIDO, salvoAProf2.path);
    assert.equal(salvoA1.path, `${EMP_A}/${PROF_1}.png`);
    assert.equal(salvoA1.mime, 'image/png');
    assert.ok(store.has('../chave-arbitraria'), 'fotoPathAnterior inválido não deve ser removido');
    assert.ok(store.has(salvoB.path), 'foto de outro tenant não deve ser removida por fotoPathAnterior');
    assert.ok(store.has(salvoAProf2.path), 'foto de outro profissional não deve ser removida por fotoPathAnterior');

    // Substituição PNG -> JPEG (inclusive via Buffer.subarray com byteOffset > 0) remove apenas o caminho anterior do mesmo profissional.
    const sliceJpeg = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x00]), JPEG_VALIDO]).subarray(4);
    const salvoA2 = await salvarFoto(EMP_A, PROF_1, sliceJpeg, salvoA1.path);
    assert.equal(salvoA2.path, `${EMP_A}/${PROF_1}.jpg`);
    assert.equal(store.has(salvoA1.path), false);
    assert.ok(store.has(salvoB.path));
    assert.ok(store.has(salvoAProf2.path));

    const lida = await lerFoto(salvoA2.path);
    assert.equal(lida.mime, 'image/jpeg');
    assert.deepEqual(lida.buffer, JPEG_VALIDO);

    await removerFoto(salvoA2.path);
    assert.equal(await lerFoto(salvoA2.path), null);

    // Chamador EmpresaLogoStorage continua funcionando com Buffer válido.
    const logo = await salvarLogo(EMP_A, WEBP_VALIDO);
    assert.equal(logo.path, `${EMP_A}/logo.webp`);
    assert.equal(logo.mime, 'image/webp');
  } finally {
    setMemoryFotoStore(null);
    setMemoryLogoStore(null);
  }
});

test('chamadores HTTP mantêm authorize, escopo por req.auth.empresa_id e express.raw 2mb', () => {
  const indexSrc = readFileSync(resolve(__dirname, '../src/routes/index.js'), 'utf8');
  const onboardingSrc = readFileSync(resolve(__dirname, '../src/routes/onboarding.js'), 'utf8');
  assert.match(indexSrc, /express\.raw\(\{\s*type:\s*\['image\/jpeg',\s*'image\/png',\s*'image\/webp'\],\s*limit:\s*'2mb'\s*\}\)/);
  assert.match(indexSrc, /router\.post\('\/profissionais\/:id\/foto',\s*authorize\('catalogo:editar'\),\s*lerImagemBinaria/);
  assert.match(indexSrc, /salvarFoto\(repo\.empresaId,\s*id,\s*req\.body,\s*prof\.foto_path \|\| null\)/);
  assert.match(onboardingSrc, /router\.put\('\/empresa\/logo',\s*authorize\('empresa:configurar'\),\s*lerLogoBinario/);
  assert.match(onboardingSrc, /router\.put\('\/empresa\/unidades\/:id\/logo',\s*authorize\('empresa:configurar'\),\s*lerLogoBinario/);
});
