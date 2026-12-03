import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const xlsxReader = require(path.join(ROOT, 'backend/scripts/lib/xlsx-reader.js'));
const { MIN_NODE_VERSION, isNodeVersionSafe } = require(path.join(ROOT, 'backend/scripts/ops/doctor.js'));

// Monta um arquivo ZIP (XLSX mínimo) válido em memória sem dependência externa.
function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, compBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + compBuf.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

test('AppSec runtime: .node-version, render.yaml e engines.node exigem Node >= 22.23.5 (mitiga CVE-2026-111497 e Nov/2026)', () => {
  const nodeVer = fs.readFileSync(path.join(ROOT, '.node-version'), 'utf8').trim();
  assert.strictEqual(isNodeVersionSafe(nodeVer, '22.23.5'), true, `.node-version (${nodeVer}) abaixo de 22.23.5`);
  assert.strictEqual(isNodeVersionSafe('22.22.0', MIN_NODE_VERSION), false, 'controle negativo: 22.22.0 deve falhar');
  assert.strictEqual(isNodeVersionSafe('22.23.4', MIN_NODE_VERSION), false, 'controle negativo: 22.23.4 deve falhar');
  assert.strictEqual(isNodeVersionSafe('22.23.5', MIN_NODE_VERSION), true);

  const renderYaml = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');
  const matches = [...renderYaml.matchAll(/key:\s*NODE_VERSION\s*\n\s*value:\s*([0-9.]+)/g)].map(m => m[1]);
  assert.ok(matches.length >= 2, 'esperado NODE_VERSION em backend e frontend no render.yaml');
  for (const v of matches) {
    assert.strictEqual(isNodeVersionSafe(v, '22.23.5'), true, `render.yaml NODE_VERSION=${v} abaixo de 22.23.5`);
  }

  for (const rel of ['package.json', 'backend/package.json']) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    assert.match(String(pkg.engines?.node || ''), /22\.23\.5/, `${rel} deve exigir >=22.23.5`);
  }
});

test('AppSec dependências: xlsx@0.18.5 (CVE-2023-30533 / CVE-2024-22363) ausente do backend/package.json e package-lock.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'backend/package.json'), 'utf8'));
  assert.strictEqual(pkg.dependencies?.xlsx, undefined);
  assert.strictEqual(pkg.devDependencies?.xlsx, undefined);

  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'backend/package-lock.json'), 'utf8'));
  assert.strictEqual(lock.packages?.['node_modules/xlsx'], undefined);
  assert.strictEqual(lock.packages?.['']?.devDependencies?.xlsx, undefined);
});

test('AppSec xlsx-reader puro: lê planilhas válidas e bloqueia Prototype Pollution (__proto__)', () => {
  const zip = buildZip([
    ['xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Clientes" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', '<?xml version="1.0"?><sst><si><t>Nome</t></si><si><t>__proto__</t></si><si><t>Maria &amp; Silva</t></si><si><t>polluted</t></si></sst>'],
    ['xl/worksheets/sheet1.xml', '<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Valor</t></is></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>65.5</v></c></row></sheetData></worksheet>']
  ]);

  const wb = xlsxReader.readBuffer(zip);
  assert.deepStrictEqual(wb.SheetNames, ['Clientes']);
  const rows = xlsxReader.utils.sheet_to_json(wb.Sheets.Clientes, { defval: '' });
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].Nome, 'Maria & Silva');
  assert.strictEqual(rows[0].Valor, 65.5);
  assert.strictEqual(({}).polluted, undefined, 'Object.prototype não pode ser poluído');
  assert.strictEqual(Object.getPrototypeOf(rows[0]), null);
});
