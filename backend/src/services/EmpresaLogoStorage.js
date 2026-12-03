// Armazenamento seguro de logotipo de estabelecimento e unidades (D-119).
// - Valida formato exclusivamente por magic bytes (JPEG, PNG, WebP até 2 MB; recusa SVG/HTML/PDF contra XSS).
// - Caminho canônico determinístico:
//     empresa: <empresa_id>/logo.<ext>
//     unidade: <empresa_id>/unidades/<unidade_id>.<ext>
// - Bucket privado dedicado `empresas-logos` no Supabase Storage via service_role;
//   em dev/E2E (memoryBackend) usa mapa em memória.
const { createAppError } = require('../errors');
const { detectarFormatoFoto } = require('./ProfissionalFotoStorage');
const getSupabase = () => require('../db/supabaseClient').getSupabase();

const BUCKET = 'empresas-logos';
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const SAFE_EMPRESA_LOGO_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/logo\.(jpg|png|webp)$/i;
const SAFE_UNIDADE_LOGO_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/unidades\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;
const MIME_POR_EXT = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

let memoryLogoStore = null;

function setMemoryLogoStore(map) {
  memoryLogoStore = map || null;
}

function pathValido(logoPath) {
  const s = String(logoPath || '');
  return SAFE_EMPRESA_LOGO_RE.test(s) || SAFE_UNIDADE_LOGO_RE.test(s);
}

function caminhoCanonicoLogo(empresaId, ext, unidadeId = null) {
  const emp = String(empresaId).toLowerCase();
  const path = unidadeId
    ? `${emp}/unidades/${String(unidadeId).toLowerCase()}.${ext}`
    : `${emp}/logo.${ext}`;
  if (!pathValido(path)) {
    throw createAppError('INVALID_IMAGE_PATH', 'Caminho do logotipo inválido.', 422);
  }
  return path;
}

function mimeDoPath(logoPath) {
  if (!pathValido(logoPath)) return null;
  const ext = String(logoPath).split('.').pop().toLowerCase();
  return MIME_POR_EXT[ext] || null;
}

async function salvarLogo(empresaId, buffer, { logoPathAnterior = null, unidadeId = null } = {}) {
  const { mime, ext } = detectarFormatoFoto(buffer);
  const path = caminhoCanonicoLogo(empresaId, ext, unidadeId);
  if (memoryLogoStore) {
    if (logoPathAnterior && logoPathAnterior !== path) memoryLogoStore.delete(logoPathAnterior);
    memoryLogoStore.set(path, { buffer: Buffer.from(buffer), mime });
    return { path, mime };
  }
  const sb = getSupabase();
  const { error } = await sb.storage.from(BUCKET).upload(path, buffer, { contentType: mime, upsert: true });
  if (error) {
    throw createAppError(
      'STORAGE_UPLOAD_FAILED',
      'Não foi possível salvar o logotipo no armazenamento. Verifique se o bucket privado "empresas-logos" está criado no Supabase Storage.',
      502
    );
  }
  if (logoPathAnterior && logoPathAnterior !== path && pathValido(logoPathAnterior)) {
    await sb.storage.from(BUCKET).remove([logoPathAnterior]).catch(() => {});
  }
  return { path, mime };
}

async function lerLogo(logoPath) {
  const mime = mimeDoPath(logoPath);
  if (!mime) return null;
  if (memoryLogoStore) {
    const item = memoryLogoStore.get(logoPath);
    return item ? { buffer: item.buffer, mime: item.mime || mime } : null;
  }
  const sb = getSupabase();
  const { data, error } = await sb.storage.from(BUCKET).download(logoPath);
  if (error || !data) return null;
  const arr = await data.arrayBuffer();
  return { buffer: Buffer.from(arr), mime };
}

async function removerLogo(logoPath) {
  if (!pathValido(logoPath)) return;
  if (memoryLogoStore) {
    memoryLogoStore.delete(logoPath);
    return;
  }
  const sb = getSupabase();
  await sb.storage.from(BUCKET).remove([logoPath]).catch(() => {});
}

module.exports = {
  BUCKET,
  MAX_LOGO_BYTES,
  SAFE_EMPRESA_LOGO_RE,
  SAFE_UNIDADE_LOGO_RE,
  setMemoryLogoStore,
  pathValido,
  caminhoCanonicoLogo,
  salvarLogo,
  lerLogo,
  removerLogo
};
