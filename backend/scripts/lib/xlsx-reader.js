// Leitor mínimo e seguro de planilhas .xlsx em Node.js puro (sem dependência externa).
// Substitui `xlsx@0.18.5` (CVE-2023-30533 Prototype Pollution e CVE-2024-22363 ReDoS — D-120).
// Limites anti-zip-bomb e proteção estrita contra chaves de protótipo (__proto__/constructor/prototype).
const fs = require('fs');
const zlib = require('zlib');

const MAX_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = 512;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function decodeXmlEntities(str) {
  return String(str).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, code) => {
    if (code === 'amp') return '&';
    if (code === 'lt') return '<';
    if (code === 'gt') return '>';
    if (code === 'quot') return '"';
    if (code === 'apos') return "'";
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = parseInt(code.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (code.startsWith('#')) {
      const cp = parseInt(code.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

function parseAttributes(tagAttrs) {
  const attrs = Object.create(null);
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tagAttrs))) {
    const key = m[1];
    if (!FORBIDDEN_KEYS.has(key)) attrs[key] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('Arquivo XLSX inválido (buffer curto).');
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset < 0) throw new Error('Arquivo XLSX inválido (assinatura ZIP EOCD ausente).');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries > MAX_ENTRIES) throw new Error(`XLSX excede limite de ${MAX_ENTRIES} entradas.`);

  const entries = new Map();
  let pos = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('Cabeçalho central ZIP inválido.');
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (uncompSize > MAX_ENTRY_BYTES || totalUncompressed + uncompSize > MAX_TOTAL_BYTES) {
      throw new Error('XLSX excede o limite de segurança de descompactação.');
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('Cabeçalho local ZIP inválido.');
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);

    let out;
    if (method === 0) {
      out = compData;
    } else if (method === 8) {
      out = zlib.inflateRawSync(compData, { maxOutputLength: MAX_ENTRY_BYTES });
    } else {
      throw new Error(`Método ZIP não suportado: ${method}`);
    }
    totalUncompressed += out.length;
    if (totalUncompressed > MAX_TOTAL_BYTES) {
      throw new Error('XLSX excede o limite total de segurança de descompactação.');
    }
    entries.set(name.replace(/^\/+/, ''), out);
  }
  return entries;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = siRe.exec(xml))) {
    let text = '';
    let tm;
    tRe.lastIndex = 0;
    while ((tm = tRe.exec(m[1]))) text += decodeXmlEntities(tm[1]);
    strings.push(text);
  }
  return strings;
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseSheetRows(xml, sharedStrings) {
  const matrix = [];
  const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
  const cellRe = /<c(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const rowArr = [];
    let cm;
    cellRe.lastIndex = 0;
    let autoCol = 0;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = parseAttributes(cm[1] || '');
      const body = cm[2] || '';
      const refMatch = attrs.r ? /^([A-Z]+)/.exec(attrs.r) : null;
      const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : autoCol;
      autoCol = colIdx + 1;

      const type = attrs.t || '';
      let val = '';
      if (type === 'inlineStr') {
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(body))) val += decodeXmlEntities(tm[1]);
      } else {
        const vm = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body);
        if (vm) {
          const raw = decodeXmlEntities(vm[1]);
          if (type === 's') {
            val = sharedStrings[Number(raw)] ?? '';
          } else if (type === 'b') {
            val = raw === '1';
          } else if (type === 'str' || type === 'e') {
            val = raw;
          } else {
            const num = Number(raw);
            val = raw !== '' && Number.isFinite(num) ? num : raw;
          }
        }
      }
      rowArr[colIdx] = val;
    }
    matrix.push(rowArr);
  }
  return matrix;
}

function readBuffer(buf) {
  const entries = readZipEntries(buf);
  const wbXml = entries.get('xl/workbook.xml')?.toString('utf8');
  if (!wbXml) throw new Error('Arquivo XLSX inválido (xl/workbook.xml ausente).');

  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';
  const relMap = new Map();
  const relRe = /<Relationship\s+([^>]*?)\/?>/g;
  let rm;
  while ((rm = relRe.exec(relsXml))) {
    const attrs = parseAttributes(rm[1]);
    if (attrs.Id && attrs.Target) relMap.set(attrs.Id, attrs.Target.replace(/^\/+/, ''));
  }

  const ssXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  const sharedStrings = parseSharedStrings(ssXml);

  const SheetNames = [];
  const Sheets = Object.create(null);
  const sheetRe = /<sheet\s+([^>]*?)\/?>/g;
  let sm;
  let fallbackIdx = 1;
  while ((sm = sheetRe.exec(wbXml))) {
    const attrs = parseAttributes(sm[1]);
    const name = attrs.name;
    if (!name || FORBIDDEN_KEYS.has(name)) continue;
    const rid = attrs['r:id'] || attrs.id;
    let target = rid ? relMap.get(rid) : `worksheets/sheet${fallbackIdx}.xml`;
    fallbackIdx++;
    if (target && !target.startsWith('xl/')) target = `xl/${target}`;
    const sheetXml = target ? entries.get(target)?.toString('utf8') : null;
    SheetNames.push(name);
    Sheets[name] = { _rows: sheetXml ? parseSheetRows(sheetXml, sharedStrings) : [] };
  }
  return { SheetNames, Sheets };
}

function readFile(filePath) {
  return readBuffer(fs.readFileSync(filePath));
}

function sheet_to_json(sheet, { defval = '' } = {}) {
  const rows = sheet && Array.isArray(sheet._rows) ? sheet._rows : [];
  if (rows.length < 2) return [];
  const headers = rows[0].map((h, i) => {
    const clean = String(h ?? '').trim();
    if (!clean || FORBIDDEN_KEYS.has(clean)) return `__col_${i}`;
    return clean;
  });
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const line = rows[r] || [];
    const obj = Object.create(null);
    let hasAny = false;
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (FORBIDDEN_KEYS.has(key)) continue;
      const val = line[c] !== undefined ? line[c] : defval;
      if (line[c] !== undefined && line[c] !== '') hasAny = true;
      obj[key] = val;
    }
    if (hasAny) out.push(obj);
  }
  return out;
}

module.exports = {
  readFile,
  readBuffer,
  utils: { sheet_to_json }
};
