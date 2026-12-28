const { createAppError } = require('../errors');
const { codigoReservado } = require('../engines/formasInternas');

const MODELOS_COMISSAO = new Set(['bruto_salao', 'dividido', 'bruto_staff']);
const ESTOQUE_TIPOS = new Set(['entrada', 'ajuste', 'perda']);

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj || {}, key);
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateUUID(value, field = 'id') {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw createAppError('INVALID_UUID', `${field} deve ser um UUID valido.`, 422, { field, value });
  }
  return value.trim().toLowerCase();
}

function rejectDangerousFields(payload, forbidden, code = 'FORBIDDEN_FIELD') {
  for (const field of forbidden) {
    if (hasOwn(payload, field)) {
      throw createAppError(code, `Campo proibido no payload: ${field}`, 422, { field });
    }
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw createAppError('INVALID_FIELD', `${field} obrigatorio.`, 422, { field });
  }
  return value.trim();
}

function optionalString(payload, inputKey, outputKey, out) {
  if (hasOwn(payload, inputKey)) out[outputKey] = payload[inputKey] === null ? null : String(payload[inputKey]).trim();
}

function intField(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw createAppError('INVALID_FIELD', `${field} obrigatorio.`, 422, { field });
    return undefined;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw createAppError('INVALID_FIELD', `${field} deve ser inteiro entre ${min} e ${max}.`, 422, { field, value });
  }
  return n;
}

function numberField(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw createAppError('INVALID_FIELD', `${field} obrigatorio.`, 422, { field });
    return undefined;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw createAppError('INVALID_FIELD', `${field} deve estar entre ${min} e ${max}.`, 422, { field, value });
  }
  return n;
}

function boolField(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'boolean') {
    throw createAppError('INVALID_FIELD', `${field} deve ser booleano.`, 422, { field, value });
  }
  return value;
}

function jsonObjectField(value, field) {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) {
    throw createAppError('INVALID_FIELD', `${field} deve ser objeto JSON.`, 422, { field });
  }
  return value;
}

function modeloComissao(value, field = 'modeloComissao') {
  if (value === undefined || value === null || value === '') return undefined;
  if (!MODELOS_COMISSAO.has(value)) {
    throw createAppError('INVALID_COMMISSION_MODEL', `${field} invalido.`, 422, { field, value });
  }
  return value;
}

function codeForma(value) {
  const code = nonEmptyString(value, 'code');
  if (!/^[a-z0-9_]+$/.test(code)) {
    throw createAppError('INVALID_PAYMENT_CODE', 'code deve ser minusculo, sem espacos, usando letras, numeros ou _.', 422, { code });
  }
  if (codigoReservado(code)) throw createAppError('PAYMENT_METHOD_RESERVED', 'Este código é usado pelo sistema para a carteira do cliente. Escolha outro.', 422, { code });
  return code;
}

const MODELOS_HERANCA = new Set(['FIXED_SERVICE', 'BY_CATEGORY', 'BY_ROLE']);

// Referência opcional a outra tabela da empresa (cargo, categoria): UUID ou null.
function optionalRef(payload, keys, field, column, out) {
  const key = keys.find(k => hasOwn(payload, k));
  if (!key) return;
  const value = payload[key];
  out[column] = value === null || value === '' ? null : validateUUID(value, field);
}

function optionalModeloHeranca(payload, out) {
  const key = ['modeloHeranca', 'modelo_heranca'].find(k => hasOwn(payload, k));
  if (!key) return;
  if (!MODELOS_HERANCA.has(payload[key])) {
    throw createAppError('INVALID_FIELD', 'modeloHeranca deve ser FIXED_SERVICE, BY_CATEGORY ou BY_ROLE.', 422, { field: 'modeloHeranca' });
  }
  out.modelo_heranca = payload[key];
}

function withUpdatedAt(out) {
  out.updated_at = new Date().toISOString();
  return out;
}

function rejectOverridesField(payload) {
  if (hasOwn(payload, 'overrides')) {
    throw createAppError(
      'OVERRIDES_FIELD_FORBIDDEN',
      'Use o endpoint dedicado de override do servico do profissional.',
      422,
      { field: 'overrides' }
    );
  }
}

const TIPOS_VINCULO = new Set(['clt', 'parceiro', 'autonomo', 'socio']);
const COR_HEX_RE = /^#[0-9a-fA-F]{6}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATA_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

function cpfValido(digitos) {
  if (!/^\d{11}$/.test(digitos) || /^(\d)\1{10}$/.test(digitos)) return false;
  let soma = 0;
  for (let i = 0; i < 9; i++) soma += Number(digitos[i]) * (10 - i);
  let d1 = (soma * 10) % 11; if (d1 === 10) d1 = 0;
  if (d1 !== Number(digitos[9])) return false;
  soma = 0;
  for (let i = 0; i < 10; i++) soma += Number(digitos[i]) * (11 - i);
  let d2 = (soma * 10) % 11; if (d2 === 10) d2 = 0;
  return d2 === Number(digitos[10]);
}

function cnpjValido(digitos) {
  if (!/^\d{14}$/.test(digitos) || /^(\d)\1{13}$/.test(digitos)) return false;
  const calc = (base, pesos) => {
    const r = base.reduce((s, n, i) => s + n * pesos[i], 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const nums = digitos.split('').map(Number);
  const d1 = calc(nums.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  if (d1 !== nums[12]) return false;
  const d2 = calc(nums.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d2 === nums[13];
}

function optionalTrimmed(payload, keys, outputKey, out, { max = 200, field = keys[0] } = {}) {
  const key = keys.find(k => hasOwn(payload, k));
  if (!key) return;
  const raw = payload[key];
  if (raw === null || raw === '') { out[outputKey] = null; return; }
  const val = String(raw).trim();
  if (!val) { out[outputKey] = null; return; }
  if (val.length > max) {
    throw createAppError('INVALID_FIELD', `${field} deve ter no maximo ${max} caracteres.`, 422, { field });
  }
  out[outputKey] = val;
}

function optionalEmail(payload, keys, outputKey, out, field = 'email') {
  const key = keys.find(k => hasOwn(payload, k));
  if (!key) return;
  const raw = payload[key];
  if (raw === null || raw === '') { out[outputKey] = null; return; }
  const val = String(raw).trim().toLowerCase();
  if (!val) { out[outputKey] = null; return; }
  if (val.length > 160 || !EMAIL_RE.test(val)) {
    throw createAppError('INVALID_FIELD', `${field} invalido.`, 422, { field });
  }
  out[outputKey] = val;
}

function optionalCpf(payload, keys, outputKey, out, { aceitarCnpj = false, field = 'cpf' } = {}) {
  const key = keys.find(k => hasOwn(payload, k));
  if (!key) return;
  const raw = payload[key];
  if (raw === null || raw === '') { out[outputKey] = null; return; }
  const digitos = String(raw).replace(/\D/g, '');
  if (!digitos) { out[outputKey] = null; return; }
  const ok = digitos.length === 11 ? cpfValido(digitos) : (aceitarCnpj && digitos.length === 14 && cnpjValido(digitos));
  if (!ok) {
    throw createAppError('INVALID_FIELD', aceitarCnpj ? 'CPF ou CNPJ invalido.' : 'CPF invalido.', 422, { field });
  }
  out[outputKey] = digitos;
}

function optionalDateField(payload, keys, outputKey, out, { min = '1900-01-01', max = '2100-01-01', noFuture = false, field = keys[0] } = {}) {
  const key = keys.find(k => hasOwn(payload, k));
  if (!key) return;
  const raw = payload[key];
  if (raw === null || raw === '') { out[outputKey] = null; return; }
  const val = String(raw).trim();
  if (!DATA_ISO_RE.test(val) || new Date(`${val}T00:00:00Z`).toISOString().slice(0, 10) !== val) {
    throw createAppError('INVALID_FIELD', `${field} deve estar no formato AAAA-MM-DD.`, 422, { field });
  }
  const limiteMax = noFuture ? new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : max;
  if (val < min || val > limiteMax) {
    throw createAppError('INVALID_FIELD', `${field} fora da faixa permitida.`, 422, { field });
  }
  out[outputKey] = val;
}

function optionalCorHex(payload, keys, outputKey, out) {
  const key = keys.find(k => hasOwn(payload, k));
  if (!key) return;
  const raw = payload[key];
  if (raw === null || raw === '') { out[outputKey] = null; return; }
  const val = String(raw).trim();
  if (!COR_HEX_RE.test(val)) {
    throw createAppError('INVALID_FIELD', 'corAgenda deve ser um codigo hexadecimal (#RRGGBB).', 422, { field: 'corAgenda' });
  }
  out[outputKey] = val.toLowerCase();
}

function optionalTipoVinculo(payload, out) {
  const key = ['tipoVinculo', 'tipo_vinculo'].find(k => hasOwn(payload, k));
  if (!key) return;
  const raw = payload[key];
  if (raw === null || raw === '') { out.tipo_vinculo = null; return; }
  const val = String(raw).trim().toLowerCase();
  if (!TIPOS_VINCULO.has(val)) {
    throw createAppError('INVALID_FIELD', 'tipoVinculo deve ser clt, parceiro, autonomo ou socio.', 422, { field: 'tipoVinculo' });
  }
  out.tipo_vinculo = val;
}

function validateCreateClientePayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'opt_out_em', 'optOutEm', 'opt_out_origem', 'optOutOrigem']);
  const aceitaKey = ['aceitaMensagens', 'aceita_mensagens'].find(k => hasOwn(payload, k));
  const out = {
    nome: nonEmptyString(payload.nome, 'nome'),
    faltas: intField(payload.faltas ?? 0, 'faltas', { min: 0 }),
    ativo: payload.ativo === undefined ? true : boolField(payload.ativo, 'ativo'),
    aceita_mensagens: aceitaKey ? boolField(payload[aceitaKey], 'aceitaMensagens') : false
  };
  optionalString(payload, 'whatsapp', 'whatsapp', out);
  optionalString(payload, 'observacoes', 'observacoes', out);
  optionalTrimmed(payload, ['apelido'], 'apelido', out, { max: 60, field: 'apelido' });
  optionalEmail(payload, ['email'], 'email', out, 'email');
  optionalCpf(payload, ['cpf'], 'cpf', out, { aceitarCnpj: false, field: 'cpf' });
  optionalDateField(payload, ['aniversario'], 'aniversario', out, { min: '1900-01-01', noFuture: true, field: 'aniversario' });
  return withUpdatedAt(out);
}

function validateUpdateClientePayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'opt_out_em', 'optOutEm', 'opt_out_origem', 'optOutOrigem']);
  const out = {};
  if (hasOwn(payload, 'nome')) out.nome = nonEmptyString(payload.nome, 'nome');
  optionalString(payload, 'whatsapp', 'whatsapp', out);
  optionalString(payload, 'observacoes', 'observacoes', out);
  optionalTrimmed(payload, ['apelido'], 'apelido', out, { max: 60, field: 'apelido' });
  optionalEmail(payload, ['email'], 'email', out, 'email');
  optionalCpf(payload, ['cpf'], 'cpf', out, { aceitarCnpj: false, field: 'cpf' });
  optionalDateField(payload, ['aniversario'], 'aniversario', out, { min: '1900-01-01', noFuture: true, field: 'aniversario' });
  const aceitaKey = ['aceitaMensagens', 'aceita_mensagens'].find(k => hasOwn(payload, k));
  if (aceitaKey) out.aceita_mensagens = boolField(payload[aceitaKey], 'aceitaMensagens');
  if (hasOwn(payload, 'faltas')) out.faltas = intField(payload.faltas, 'faltas', { min: 0 });
  if (hasOwn(payload, 'ativo')) out.ativo = boolField(payload.ativo, 'ativo');
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  return withUpdatedAt(out);
}

// Regras próprias do serviço (D-049, 024): vazio/null = segue a do salão.
function regrasDoServico(payload, out) {
  for (const [camel, snake] of [['antecedenciaMinOnline', 'antecedencia_min_online'], ['cancelamentoPrazoMin', 'cancelamento_prazo_min']]) {
    if (!hasOwn(payload, camel) && !hasOwn(payload, snake)) continue;
    const v = hasOwn(payload, camel) ? payload[camel] : payload[snake]; // null aqui é "limpar", não "ausente"
    out[snake] = v === null || v === '' ? null : intField(v, camel, { min: 0, max: 10080 });
  }
}

function validateCreateServicoPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId']);
  const out = {
    nome: nonEmptyString(payload.nome, 'nome'),
    categoria: payload.categoria ? String(payload.categoria).trim() : 'Sem categoria',
    valor_centavos: intField(payload.valorCentavos ?? payload.valor_centavos, 'valorCentavos', { min: 0, required: true }),
    duracao_min: intField(payload.duracaoMin ?? payload.duracao_min, 'duracaoMin', { min: 5, max: 480, required: true }),
    slot_min: intField(payload.slotMin ?? payload.slot_min ?? payload.duracaoMin ?? payload.duracao_min, 'slotMin', { min: 5, max: 480 }),
    comissao_pct: numberField(payload.comissaoPct ?? payload.comissao_pct ?? 0, 'comissaoPct', { min: 0, max: 100 }),
    ativo: payload.ativo === undefined ? true : boolField(payload.ativo, 'ativo')
  };
  optionalRef(payload, ['categoriaId', 'categoria_id'], 'categoriaId', 'categoria_id', out);
  optionalModeloHeranca(payload, out);
  regrasDoServico(payload, out);
  return withUpdatedAt(out);
}

function validateUpdateServicoPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId']);
  const out = {};
  if (hasOwn(payload, 'nome')) out.nome = nonEmptyString(payload.nome, 'nome');
  optionalString(payload, 'categoria', 'categoria', out);
  if (hasOwn(payload, 'valorCentavos') || hasOwn(payload, 'valor_centavos')) out.valor_centavos = intField(payload.valorCentavos ?? payload.valor_centavos, 'valorCentavos', { min: 0 });
  if (hasOwn(payload, 'duracaoMin') || hasOwn(payload, 'duracao_min')) out.duracao_min = intField(payload.duracaoMin ?? payload.duracao_min, 'duracaoMin', { min: 5, max: 480 });
  if (hasOwn(payload, 'slotMin') || hasOwn(payload, 'slot_min')) out.slot_min = intField(payload.slotMin ?? payload.slot_min, 'slotMin', { min: 5, max: 480 });
  if (hasOwn(payload, 'comissaoPct') || hasOwn(payload, 'comissao_pct')) out.comissao_pct = numberField(payload.comissaoPct ?? payload.comissao_pct, 'comissaoPct', { min: 0, max: 100 });
  if (hasOwn(payload, 'ativo')) out.ativo = boolField(payload.ativo, 'ativo');
  optionalRef(payload, ['categoriaId', 'categoria_id'], 'categoriaId', 'categoria_id', out);
  optionalModeloHeranca(payload, out);
  regrasDoServico(payload, out);
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  return withUpdatedAt(out);
}

function camposProfissional032(payload, out) {
  if (hasOwn(payload, 'comissaoPct') || hasOwn(payload, 'comissao_pct')) {
    throw createAppError('VALIDATION_ERROR', 'Defina o percentual de comissão no serviço, no cargo ou na regra de comissão.', 422);
  }
  optionalTrimmed(payload, ['apelido'], 'apelido', out, { max: 40, field: 'apelido' });
  optionalCorHex(payload, ['corAgenda', 'cor_agenda'], 'cor_agenda', out);
  optionalTrimmed(payload, ['bio'], 'bio', out, { max: 280, field: 'bio' });
  if (hasOwn(payload, 'ordemAgenda') || hasOwn(payload, 'ordem_agenda')) {
    out.ordem_agenda = intField(payload.ordemAgenda ?? payload.ordem_agenda, 'ordemAgenda', { min: 0, max: 9999 });
  }
  if (hasOwn(payload, 'aceitaOnline') || hasOwn(payload, 'aceita_online')) {
    out.aceita_online = boolField(payload.aceitaOnline ?? payload.aceita_online, 'aceitaOnline');
  }
  optionalEmail(payload, ['email'], 'email', out, 'email');
  for (const [campo, aliases, mascara] of [
    ['cpfCnpj', ['cpfCnpj', 'cpf_cnpj'], /^\*\*\*\.\*\*\*\.\*\*\*-/],
    ['chavePix', ['chavePix', 'chave_pix'], /^\*{4}/]
  ]) {
    if (aliases.some(k => typeof payload[k] === 'string' && mascara.test(payload[k].trim()))) {
      throw createAppError('MASKED_VALUE', 'Informe um valor completo para este campo.', 422, { field: campo });
    }
  }
  optionalCpf(payload, ['cpfCnpj', 'cpf_cnpj'], 'cpf_cnpj', out, { aceitarCnpj: true, field: 'cpfCnpj' });
  optionalTrimmed(payload, ['chavePix', 'chave_pix'], 'chave_pix', out, { max: 140, field: 'chavePix' });
  optionalTipoVinculo(payload, out);
  optionalDateField(payload, ['dataNascimento', 'data_nascimento'], 'data_nascimento', out, { min: '1900-01-01', noFuture: true, field: 'dataNascimento' });
  optionalDateField(payload, ['dataAdmissao', 'data_admissao'], 'data_admissao', out, { min: '1950-01-01', max: '2100-01-01', field: 'dataAdmissao' });
  optionalTrimmed(payload, ['observacoes'], 'observacoes', out, { max: 2000, field: 'observacoes' });
}

function validateCreateProfissionalPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'foto_path', 'fotoPath']);
  rejectOverridesField(payload);
  const out = {
    nome: nonEmptyString(payload.nome, 'nome'),
    modelo_comissao: modeloComissao(payload.modeloComissao ?? payload.modelo_comissao ?? 'bruto_salao'),
    horario: jsonObjectField(payload.horario ?? {}, 'horario') || {},
    overrides: {},
    ativo: payload.ativo === undefined ? true : boolField(payload.ativo, 'ativo'),
    ordem_agenda: 100,
    aceita_online: true
  };
  optionalString(payload, 'whatsapp', 'whatsapp', out);
  optionalRef(payload, ['cargoId', 'cargo_id'], 'cargoId', 'cargo_id', out);
  camposProfissional032(payload, out);
  return withUpdatedAt(out);
}

function validateUpdateProfissionalPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'foto_path', 'fotoPath']);
  rejectOverridesField(payload);
  const out = {};
  if (hasOwn(payload, 'nome')) out.nome = nonEmptyString(payload.nome, 'nome');
  optionalString(payload, 'whatsapp', 'whatsapp', out);
  if (hasOwn(payload, 'modeloComissao') || hasOwn(payload, 'modelo_comissao')) out.modelo_comissao = modeloComissao(payload.modeloComissao ?? payload.modelo_comissao);
  if (hasOwn(payload, 'horario')) out.horario = jsonObjectField(payload.horario, 'horario');
  if (hasOwn(payload, 'ativo')) out.ativo = boolField(payload.ativo, 'ativo');
  optionalRef(payload, ['cargoId', 'cargo_id'], 'cargoId', 'cargo_id', out);
  camposProfissional032(payload, out);
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  return withUpdatedAt(out);
}

function validateCreateProdutoPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'estoque_atual', 'estoqueAtual']);
  const custo = intField(payload.custoCentavos ?? payload.custo_centavos, 'custoCentavos', { min: 0, required: true });
  const preco = intField(payload.precoVendaCentavos ?? payload.preco_venda_centavos, 'precoVendaCentavos', { min: 0, required: true });
  const ativo = payload.ativo === undefined ? true : boolField(payload.ativo, 'ativo');
  if (ativo && preco < custo) throw createAppError('PRODUCT_BELOW_COST', 'Produto ativo nao pode vender abaixo do custo.', 422);
  const estoqueInicial = intField(payload.estoqueInicial ?? 0, 'estoqueInicial', { min: 0 });
  const out = {
    nome: nonEmptyString(payload.nome, 'nome'),
    categoria: payload.categoria ? String(payload.categoria).trim() : 'Sem categoria',
    custo_centavos: custo,
    preco_venda_centavos: preco,
    estoque_atual: 0,
    estoque_minimo: intField(payload.estoqueMinimo ?? payload.estoque_minimo ?? 0, 'estoqueMinimo', { min: 0 }),
    comissao_pct: numberField(payload.comissaoPct ?? payload.comissao_pct ?? 0, 'comissaoPct', { min: 0, max: 100 }),
    modelo_comissao: modeloComissao(payload.modeloComissao ?? payload.modelo_comissao ?? 'bruto_salao'),
    controla_estoque: payload.controlaEstoque === undefined && payload.controla_estoque === undefined ? true : boolField(payload.controlaEstoque ?? payload.controla_estoque, 'controlaEstoque'),
    ativo
  };
  optionalString(payload, 'sku', 'sku', out);
  optionalString(payload, 'codigoBarras', 'codigo_barras', out);
  optionalString(payload, 'codigo_barras', 'codigo_barras', out);
  return { produto: withUpdatedAt(out), estoqueInicial };
}

function validateUpdateProdutoPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'estoque_atual', 'estoqueAtual', 'estoqueInicial']);
  const out = {};
  if (hasOwn(payload, 'nome')) out.nome = nonEmptyString(payload.nome, 'nome');
  optionalString(payload, 'sku', 'sku', out);
  optionalString(payload, 'codigoBarras', 'codigo_barras', out);
  optionalString(payload, 'codigo_barras', 'codigo_barras', out);
  optionalString(payload, 'categoria', 'categoria', out);
  if (hasOwn(payload, 'custoCentavos') || hasOwn(payload, 'custo_centavos')) out.custo_centavos = intField(payload.custoCentavos ?? payload.custo_centavos, 'custoCentavos', { min: 0 });
  if (hasOwn(payload, 'precoVendaCentavos') || hasOwn(payload, 'preco_venda_centavos')) out.preco_venda_centavos = intField(payload.precoVendaCentavos ?? payload.preco_venda_centavos, 'precoVendaCentavos', { min: 0 });
  if (hasOwn(payload, 'estoqueMinimo') || hasOwn(payload, 'estoque_minimo')) out.estoque_minimo = intField(payload.estoqueMinimo ?? payload.estoque_minimo, 'estoqueMinimo', { min: 0 });
  if (hasOwn(payload, 'comissaoPct') || hasOwn(payload, 'comissao_pct')) out.comissao_pct = numberField(payload.comissaoPct ?? payload.comissao_pct, 'comissaoPct', { min: 0, max: 100 });
  if (hasOwn(payload, 'modeloComissao') || hasOwn(payload, 'modelo_comissao')) out.modelo_comissao = modeloComissao(payload.modeloComissao ?? payload.modelo_comissao);
  if (hasOwn(payload, 'controlaEstoque') || hasOwn(payload, 'controla_estoque')) out.controla_estoque = boolField(payload.controlaEstoque ?? payload.controla_estoque, 'controlaEstoque');
  if (hasOwn(payload, 'ativo')) out.ativo = boolField(payload.ativo, 'ativo');
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  if (out.preco_venda_centavos !== undefined && out.custo_centavos !== undefined && out.ativo !== false && out.preco_venda_centavos < out.custo_centavos) {
    throw createAppError('PRODUCT_BELOW_COST', 'Produto ativo nao pode vender abaixo do custo.', 422);
  }
  return withUpdatedAt(out);
}

function validateEstoqueAjustePayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'estoque_atual', 'estoqueAtual']);
  const tipo = nonEmptyString(payload.tipo, 'tipo');
  if (!ESTOQUE_TIPOS.has(tipo)) throw createAppError('INVALID_STOCK_ADJUSTMENT_TYPE', 'Tipo de ajuste de estoque invalido.', 422, { tipo });
  return {
    tipo,
    quantidade: intField(payload.quantidade, 'quantidade', { min: 1, required: true }),
    custo_unitario_centavos: intField(payload.custoUnitarioCentavos ?? payload.custo_unitario_centavos ?? 0, 'custoUnitarioCentavos', { min: 0 }),
    motivo: payload.motivo ? String(payload.motivo).trim() : null
  };
}

function validateCreateFormaPagamentoPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId']);
  return {
    code: codeForma(payload.code),
    label: nonEmptyString(payload.label ?? payload.nome, 'label'),
    icon: payload.icon ? String(payload.icon) : null,
    taxa_pct: numberField(payload.taxaPct ?? payload.taxa_pct ?? 0, 'taxaPct', { min: 0 }),
    taxa_fixa_centavos: intField(payload.taxaFixaCentavos ?? payload.taxa_fixa_centavos ?? 0, 'taxaFixaCentavos', { min: 0 }),
    dias_recebimento: intField(payload.diasRecebimento ?? payload.dias_recebimento ?? 0, 'diasRecebimento', { min: 0 }),
    ativo: payload.ativo === undefined ? true : boolField(payload.ativo, 'ativo')
  };
}

function validateUpdateFormaPagamentoPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'code']);
  const out = {};
  if (hasOwn(payload, 'label') || hasOwn(payload, 'nome')) out.label = nonEmptyString(payload.label ?? payload.nome, 'label');
  if (hasOwn(payload, 'icon')) out.icon = payload.icon ? String(payload.icon) : null;
  if (hasOwn(payload, 'taxaPct') || hasOwn(payload, 'taxa_pct')) out.taxa_pct = numberField(payload.taxaPct ?? payload.taxa_pct, 'taxaPct', { min: 0 });
  if (hasOwn(payload, 'taxaFixaCentavos') || hasOwn(payload, 'taxa_fixa_centavos')) out.taxa_fixa_centavos = intField(payload.taxaFixaCentavos ?? payload.taxa_fixa_centavos, 'taxaFixaCentavos', { min: 0 });
  if (hasOwn(payload, 'diasRecebimento') || hasOwn(payload, 'dias_recebimento')) out.dias_recebimento = intField(payload.diasRecebimento ?? payload.dias_recebimento, 'diasRecebimento', { min: 0 });
  if (hasOwn(payload, 'ativo')) out.ativo = boolField(payload.ativo, 'ativo');
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  return out;
}

function validateProfissionalServicosPayload(payload = {}) {
  if (!Array.isArray(payload.servicoIds)) {
    throw createAppError('INVALID_SERVICE_LINKS', 'servicoIds deve ser uma lista.', 422);
  }
  if (payload.servicoIds.length === 0 && payload.confirmarSubstituicaoTotal !== true) {
    throw createAppError('EMPTY_SERVICE_LINKS', 'Lista vazia apagara todos os vinculos. Envie confirmarSubstituicaoTotal: true se for intencional.', 422);
  }
  const servicoIds = payload.servicoIds.map(id => validateUUID(String(id), 'servicoIds'));
  if (new Set(servicoIds).size !== servicoIds.length) {
    throw createAppError('DUPLICATE_SERVICE_LINK', 'servicoIds nao pode conter duplicidade.', 422);
  }
  return { servicoIds };
}

function validateProfissionalServicoOverridePayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'servico_id', 'profissional_id']);
  if (payload.remover === true) return { remover: true };
  const override = {};
  if (hasOwn(payload, 'valorCentavos') || hasOwn(payload, 'valor_centavos')) override.valor_centavos = intField(payload.valorCentavos ?? payload.valor_centavos, 'valorCentavos', { min: 0 });
  if (hasOwn(payload, 'duracaoMin') || hasOwn(payload, 'duracao_min')) override.duracao_min = intField(payload.duracaoMin ?? payload.duracao_min, 'duracaoMin', { min: 5, max: 480 });
  if (hasOwn(payload, 'comissaoPct') || hasOwn(payload, 'comissao_pct')) override.comissao_pct = numberField(payload.comissaoPct ?? payload.comissao_pct, 'comissaoPct', { min: 0, max: 100 });
  if (!Object.keys(override).length) throw createAppError('EMPTY_OVERRIDE', 'Informe ao menos um campo de override ou remover=true.', 422);
  return { override };
}

// Cargos (migration 008): comissão e modelo de taxa padrão por função.
function validateCargoPayload(payload = {}, { parcial = false } = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId']);
  const out = {};
  if (!parcial || hasOwn(payload, 'nome')) out.nome = nonEmptyString(payload.nome, 'nome');
  if (!parcial || hasOwn(payload, 'comissaoPct') || hasOwn(payload, 'comissao_pct')) {
    out.comissao_pct = numberField(payload.comissaoPct ?? payload.comissao_pct, 'comissaoPct', { min: 0, max: 100, required: true });
  }
  if (!parcial || hasOwn(payload, 'modeloComissao') || hasOwn(payload, 'modelo_comissao')) {
    out.modelo_comissao = modeloComissao(payload.modeloComissao ?? payload.modelo_comissao ?? 'dividido');
  }
  if (hasOwn(payload, 'ativo')) out.ativo = boolField(payload.ativo, 'ativo');
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  return withUpdatedAt(out);
}

// Categorias de serviço (migration 008): comissão opcional usada por BY_CATEGORY.
function validateCategoriaPayload(payload = {}, { parcial = false } = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId']);
  const out = {};
  if (!parcial || hasOwn(payload, 'nome')) out.nome = nonEmptyString(payload.nome, 'nome');
  if (hasOwn(payload, 'comissaoPct') || hasOwn(payload, 'comissao_pct')) {
    const v = payload.comissaoPct ?? payload.comissao_pct;
    out.comissao_pct = v === null || v === '' ? null : numberField(v, 'comissaoPct', { min: 0, max: 100 });
  }
  if (hasOwn(payload, 'ativo')) out.ativo = boolField(payload.ativo, 'ativo');
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  return withUpdatedAt(out);
}

// F4.4 — lista_espera (001_init.sql): sem coluna updated_at, nao usar withUpdatedAt aqui.
const LISTA_ESPERA_STATUS = new Set(['aguardando', 'contatado', 'agendado', 'cancelado']);

// Só o dia, AAAA-MM-DD, e que exista: Date.parse aceita 30/02 e empurra para março.
// De 1900 a 2199: o banco não tem o ano 0000, e somar dias perto de 9999 passa de 4 dígitos.
function dataExiste(v) {
  if (typeof v !== 'string' || !/^(19|2[01])\d{2}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

function dateOnlyField(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!dataExiste(String(value))) {
    throw createAppError('INVALID_FIELD', `${field} deve ser uma data que existe, no formato YYYY-MM-DD.`, 422, { field, value });
  }
  return String(value);
}

// Faixa de horário preferida (025, D-054): as duas pontas ou nenhuma; null limpa.
const HORA_FAIXA = /^([01]\d|2[0-3]):[0-5]\d$/;
function faixaDe(payload, out) {
  const temI = hasOwn(payload, 'faixaInicio'); const temF = hasOwn(payload, 'faixaFim');
  if (!temI && !temF) return;
  const i = payload.faixaInicio === '' ? null : payload.faixaInicio ?? null;
  const f = payload.faixaFim === '' ? null : payload.faixaFim ?? null;
  if (i === null && f === null) { out.faixa_inicio = null; out.faixa_fim = null; return; }
  if (!HORA_FAIXA.test(String(i)) || !HORA_FAIXA.test(String(f))) throw createAppError('INVALID_FIELD', 'Faixa de horário: informe início e fim no formato HH:MM.', 422, { field: 'faixaInicio' });
  if (String(i) >= String(f)) throw createAppError('INVALID_FIELD', 'Faixa de horário: o fim deve ser depois do início.', 422, { field: 'faixaFim' });
  out.faixa_inicio = String(i); out.faixa_fim = String(f);
}

function validateCreateListaEsperaPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'status', 'created_at']);
  const out = {
    cliente_id: validateUUID(payload.clienteId ?? payload.cliente_id, 'clienteId'),
    servico_id: validateUUID(payload.servicoId ?? payload.servico_id, 'servicoId'),
    status: 'aguardando'
  };
  if (hasOwn(payload, 'profissionalId') || hasOwn(payload, 'profissional_id')) {
    out.profissional_id = validateUUID(payload.profissionalId ?? payload.profissional_id, 'profissionalId');
  }
  const dataPreferencia = dateOnlyField(payload.dataPreferencia ?? payload.data_preferencia, 'dataPreferencia');
  if (dataPreferencia !== undefined) out.data_preferencia = dataPreferencia;
  optionalString(payload, 'observacoes', 'observacoes', out);
  faixaDe(payload, out);
  return out;
}

function validateUpdateListaEsperaPayload(payload = {}) {
  rejectDangerousFields(payload, ['id', 'empresa_id', 'empresaId', 'unit_id', 'unitId', 'clienteId', 'cliente_id', 'servicoId', 'servico_id', 'created_at']);
  const out = {};
  if (hasOwn(payload, 'status')) {
    const status = nonEmptyString(payload.status, 'status');
    if (!LISTA_ESPERA_STATUS.has(status)) throw createAppError('INVALID_WAITLIST_STATUS', 'status invalido.', 422, { status });
    out.status = status;
  }
  if (hasOwn(payload, 'profissionalId') || hasOwn(payload, 'profissional_id')) {
    const raw = payload.profissionalId ?? payload.profissional_id;
    out.profissional_id = raw === null ? null : validateUUID(raw, 'profissionalId');
  }
  const dataPreferencia = dateOnlyField(payload.dataPreferencia ?? payload.data_preferencia, 'dataPreferencia');
  if (dataPreferencia !== undefined) out.data_preferencia = dataPreferencia;
  optionalString(payload, 'observacoes', 'observacoes', out);
  faixaDe(payload, out);
  if (!Object.keys(out).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo valido para atualizar.', 422);
  return out;
}

module.exports = {
  dataExiste,
  validateUUID,
  validateCreateClientePayload,
  validateUpdateClientePayload,
  validateCreateServicoPayload,
  validateUpdateServicoPayload,
  validateCreateProfissionalPayload,
  validateUpdateProfissionalPayload,
  validateCreateProdutoPayload,
  validateUpdateProdutoPayload,
  validateEstoqueAjustePayload,
  validateCreateFormaPagamentoPayload,
  validateUpdateFormaPagamentoPayload,
  validateProfissionalServicosPayload,
  validateProfissionalServicoOverridePayload,
  validateCreateListaEsperaPayload,
  validateUpdateListaEsperaPayload,
  validateCargoPayload,
  validateCategoriaPayload
};
