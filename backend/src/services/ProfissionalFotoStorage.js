// Armazenamento seguro de foto de colaborador (D-116, Q6 #4).
// - Valida formato exclusivamente por magic bytes (JPEG, PNG, WebP até 2 MB; recusa SVG/HTML/PDF).
// - Caminho canônico determinístico: <empresa_id>/<profissional_id>.<ext>.
// - Usa bucket privado `profissionais-fotos` no Supabase Storage via service_role; em dev/E2E
//   (memoryBackend) usa mapa em memória para testar upload/leitura/remoção sem Supabase real.
const { createAppError } = require('../errors');
const getSupabase = () => require('../db/supabaseClient').getSupabase();

const BUCKET = 'profissionais-fotos';
const MAX_FOTO_BYTES = 2 * 1024 * 1024;
const SAFE_PATH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;
const MIME_POR_EXT = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

let memoryStore = null;

function setMemoryFotoStore(map) {
  memoryStore = map || null;
}

function detectarFormatoFoto(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    throw createAppError('INVALID_IMAGE_FORMAT', 'Envie uma imagem JPEG, PNG ou WebP válida.', 422);
  }
  if (buffer.length > MAX_FOTO_BYTES) {
    throw createAppError('IMAGE_TOO_LARGE', 'A imagem deve ter no máximo 2 MB.', 413);
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  throw createAppError('INVALID_IMAGE_FORMAT', 'Formato de imagem não suportado. Use JPEG, PNG ou WebP.', 422);
}

function caminhoCanonicoFoto(empresaId, profissionalId, ext) {
  const path = `${String(empresaId).toLowerCase()}/${String(profissionalId).toLowerCase()}.${ext}`;
  if (!SAFE_PATH_RE.test(path)) {
    throw createAppError('INVALID_IMAGE_PATH', 'Caminho de imagem inválido.', 422);
  }
  return path;
}

function mimeDoPath(fotoPath) {
  if (!SAFE_PATH_RE.test(String(fotoPath || ''))) return null;
  const ext = String(fotoPath).split('.').pop().toLowerCase();
  return MIME_POR_EXT[ext] || null;
}

async function salvarFoto(empresaId, profissionalId, buffer, fotoPathAnterior = null) {
  const { mime, ext } = detectarFormatoFoto(buffer);
  const path = caminhoCanonicoFoto(empresaId, profissionalId, ext);
  if (memoryStore) {
    if (fotoPathAnterior && fotoPathAnterior !== path) memoryStore.delete(fotoPathAnterior);
    memoryStore.set(path, { buffer: Buffer.from(buffer), mime });
    return { path, mime };
  }
  const sb = getSupabase();
  const { error } = await sb.storage.from(BUCKET).upload(path, buffer, { contentType: mime, upsert: true });
  if (error) {
    throw createAppError(
      'STORAGE_UPLOAD_FAILED',
      'Não foi possível salvar a foto no armazenamento. Verifique se o bucket privado "profissionais-fotos" está criado no Supabase Storage.',
      502
    );
  }
  if (fotoPathAnterior && fotoPathAnterior !== path && SAFE_PATH_RE.test(fotoPathAnterior)) {
    await sb.storage.from(BUCKET).remove([fotoPathAnterior]).catch(() => {});
  }
  return { path, mime };
}

async function lerFoto(fotoPath) {
  const mime = mimeDoPath(fotoPath);
  if (!mime) return null;
  if (memoryStore) {
    const item = memoryStore.get(fotoPath);
    return item ? { buffer: item.buffer, mime: item.mime || mime } : null;
  }
  const sb = getSupabase();
  const { data, error } = await sb.storage.from(BUCKET).download(fotoPath);
  if (error || !data) return null;
  const arr = await data.arrayBuffer();
  return { buffer: Buffer.from(arr), mime };
}

async function removerFoto(fotoPath) {
  if (!SAFE_PATH_RE.test(String(fotoPath || ''))) return;
  if (memoryStore) {
    memoryStore.delete(fotoPath);
    return;
  }
  const sb = getSupabase();
  await sb.storage.from(BUCKET).remove([fotoPath]).catch(() => {});
}

module.exports = {
  BUCKET,
  MAX_FOTO_BYTES,
  SAFE_PATH_RE,
  setMemoryFotoStore,
  detectarFormatoFoto,
  caminhoCanonicoFoto,
  salvarFoto,
  lerFoto,
  removerFoto
};
