// Teste focal RED→GREEN (HOPE-CSV-NEGATIVOS-01):
// - Números monetários estritamente validados em centavos inteiros (via csvMoeda) saem como
//   números pt-BR legíveis (ex.: -20,00 e -10,00) sem apóstrofo, somando 0,00 com as vendas;
// - Defesa contra formula injection (=, +, -, @, \t, \r) preservada integralmente para texto livre,
//   inclusive strings que imitam moeda negativa ('-20,00', '-20,00+1', '-1+1', objetos forjados);
// - Preserva BOM UTF-8, separador ';', CRLF, aspas duplicadas e quebras de linha;
// - Valida parse RFC-4180/pt-BR real via python3 csv.reader (sem alegar Excel/LibreOffice real).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const utils = await import(path.join(ROOT, 'apps/business/js/utils.js'));
const { toCsv, centsToDecimal } = utils;

// Parser estrito pt-BR de célula monetária numérica (falha se vier apóstrofo ou texto).
function parsePtBrNumberToCents(cell) {
  const m = /^(-?)(0|[1-9]\d*),(\d{2})$/.exec(cell);
  if (!m) return null;
  const cents = Number(m[2]) * 100 + Number(m[3]);
  return m[1] === '-' ? -cents : cents;
}

// Simula importação RFC-4180 com delimitador ';' usando csv.reader da stdlib do Python 3.
function parseCsvPython(csvText) {
  const py = [
    'import sys, io, csv, json',
    'raw = sys.stdin.read()',
    'has_bom = raw.startswith("\\ufeff")',
    'body = raw[1:] if has_bom else raw',
    'rows = list(csv.reader(io.StringIO(body, newline=""), delimiter=";", quotechar=\'"\'))',
    'print(json.dumps({"has_bom": has_bom, "rows": rows}))'
  ].join('\n');
  const out = execFileSync('python3', ['-c', py], { input: csvText, encoding: 'utf8' });
  return JSON.parse(out);
}

test('CSV01 exportação contador (estornos -20,00 e -10,00): monetários via csvMoeda saem sem apóstrofo e reconciliam 0 centavos', () => {
  assert.equal(typeof utils.csvMoeda, 'function', 'utils.js deve exportar csvMoeda');
  const { csvMoeda } = utils;

  const cab = ['Data', 'Lançamento', 'Comanda', 'Tipo', 'Descrição', 'Profissional', 'Quantidade', 'Valor (R$)', 'Cota-parte profissional (R$)', 'Cota-parte salão (R$)', 'ID do profissional'];
  const linhas = [
    ['2026-12-26', 'venda', 'cmd-1', 'servico', 'Corte', 'Ana', 1, csvMoeda(3000), csvMoeda(2000), csvMoeda(1000), 'prof-1'],
    ['2026-12-26', 'estorno', 'cmd-1', 'servico', 'Corte', 'Ana', -1, csvMoeda(-3000), csvMoeda(-2000), csvMoeda(-1000), 'prof-1']
  ];
  const csv = toCsv(cab, linhas);
  assert.equal(csv.charCodeAt(0), 0xFEFF, 'BOM UTF-8 preservado');
  assert.ok(csv.endsWith('\r\n'), 'CRLF preservado');

  const parsed = parseCsvPython(csv);
  assert.equal(parsed.has_bom, true);
  assert.equal(parsed.rows.length, 3);

  const venda = parsed.rows[1];
  const estorno = parsed.rows[2];
  assert.deepEqual(venda.slice(7, 10), ['30,00', '20,00', '10,00']);
  assert.deepEqual(estorno.slice(7, 10), ['-30,00', '-20,00', '-10,00'], 'negativos monetários sem apóstrofo');
  assert.equal(estorno[6], '-1', 'quantidade negativa numérica preservada');

  // Tipagem numérica pt-BR estrita e soma = 0 centavos em todas as 3 colunas monetárias.
  for (const col of [7, 8, 9]) {
    const vPos = parsePtBrNumberToCents(venda[col]);
    const vNeg = parsePtBrNumberToCents(estorno[col]);
    assert.ok(Number.isSafeInteger(vPos) && Number.isSafeInteger(vNeg), `coluna ${col} deve tipar como número pt-BR`);
    assert.equal(vPos + vNeg, 0, `saldo líquido da coluna ${col} deve ser 0 centavos`);
  }

  // Casos de borda monetários: zero, -0, centavos menores que R$ 1,00.
  const bordas = parseCsvPython(toCsv(['V'], [[csvMoeda(0)], [csvMoeda(-0)], [csvMoeda(-5)], [csvMoeda(-99)], [csvMoeda(105)]]));
  assert.deepEqual(bordas.rows.slice(1).map(r => r[0]), ['0,00', '0,00', '-0,05', '-0,99', '1,05']);
});

test('CSV02 formula injection e escaping preservados para TODO texto livre (inclusive strings com cara de negativo)', () => {
  const { csvMoeda } = utils;
  assert.equal(typeof csvMoeda, 'function', 'utils.js deve exportar csvMoeda');

  const payloads = [
    '=1+1',
    '=HYPERLINK("http://evil.test","clique")',
    '+10,00',
    '+cmd|\' /C calc\'!A0',
    '-20,00',
    '-10,00',
    '-20,00+1',
    '-1+1',
    '-@SUM(A1:A2)',
    '@SUM(1+1)*cmd',
    '\t=1+1',
    '\r=1+1',
    '\t-20,00',
    '\r-10,00'
  ];

  const csv = toCsv(['Texto', 'Valor'], payloads.map(p => [p, csvMoeda(-2000)]));
  const parsed = parseCsvPython(csv);
  assert.equal(parsed.rows.length, payloads.length + 1);

  for (let i = 0; i < payloads.length; i++) {
    const [celTexto, celValor] = parsed.rows[i + 1];
    assert.equal(celTexto, "'" + payloads[i], `payload de texto deve ser neutralizado com apóstrofo: ${JSON.stringify(payloads[i])}`);
    assert.equal(celValor, '-20,00', 'coluna monetária via csvMoeda sai numérica pt-BR');
  }

  // Objeto comum tentando forjar célula monetária ou caixa String não pode burlar neutralização.
  const forjado = { csvMoeda: -2000, toString: () => '=1+1' };
  const csvExtras = toCsv(['A', 'B', 'C', 'D', 'E'], [[forjado, new String('-1+1'), -Infinity, null, undefined]]);
  assert.deepEqual(parseCsvPython(csvExtras).rows[1], ["'=1+1", "'-1+1", "'-Infinity", '', '']);

  // Ponto e vírgula, aspas duplas e quebra de linha preservados em RFC-4180.
  const especial = 'Corte; "VIP"\n2ª linha';
  const csvEsp = toCsv(['Desc', 'Valor'], [[especial, csvMoeda(-1000)]]);
  const pEsp = parseCsvPython(csvEsp);
  assert.deepEqual(pEsp.rows[1], [especial, '-10,00']);

  // csvMoeda rejeita estritamente tudo que não for inteiro seguro em centavos.
  for (const invalido of ['-20,00', '2000', 12.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, null, undefined, {}, []]) {
    assert.throws(() => csvMoeda(invalido), TypeError, `csvMoeda deve rejeitar ${String(invalido)}`);
  }

  // centsToDecimal mantém contrato string legado inalterado.
  assert.equal(centsToDecimal(-2000), '-20,00');
  assert.equal(centsToDecimal(0), '0,00');
});

test('CSV03 dashboard.js usa csvMoeda nas 3 colunas monetárias do contador e ganhos.e2e.js exige negativo sem apóstrofo', () => {
  const dash = fs.readFileSync(path.join(ROOT, 'apps/business/js/ui/dashboard.js'), 'utf8');
  assert.match(dash, /csvMoeda\(l\.valorCentavos\)/);
  assert.match(dash, /csvMoeda\(l\.cotaParteProfissionalCentavos\)/);
  assert.match(dash, /csvMoeda\(l\.cotaParteSalaoCentavos\)/);

  const e2e = fs.readFileSync(path.join(ROOT, 'backend/tests/e2e/ganhos.e2e.js'), 'utf8');
  assert.ok(e2e.includes("['estorno', '-60,00']") || e2e.includes("['estorno','-60,00']"), 'ganhos.e2e.js deve exigir -60,00 sem apóstrofo');
  assert.ok(!e2e.includes("'-60,00\""), 'ganhos.e2e.js não deve mais esperar apóstrofo em valor monetário');
});
