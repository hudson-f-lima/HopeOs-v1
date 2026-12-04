import test from 'node:test';
import assert from 'node:assert/strict';
import { maskRTL, unmaskToCents, unmaskToNumber, formatCents, formatReais, formatPercent } from '../apps/business/js/components/number-mask.js';

const nbsp = s => s.replace(/\u00a0/g, ' ');

test('máscara RTL: 150 → 1,50 e moeda/percentual', () => {
  assert.equal(nbsp(maskRTL('150', { type: 'currency' })), 'R$ 1,50');
  assert.equal(nbsp(maskRTL('125050', { type: 'currency' })), 'R$ 1.250,50');
  assert.equal(maskRTL('1250', { type: 'percent' }), '12,50%');
});
test('vazio vira zero, nunca NaN', () => {
  assert.equal(nbsp(maskRTL('', { type: 'currency' })), 'R$ 0,00');
  assert.equal(maskRTL('', { type: 'percent' }), '0,00%');
  assert.equal(unmaskToCents(''), 0);
});
test('unmask devolve centavos inteiros e number', () => {
  assert.equal(unmaskToCents('R$ 1.250,50'), 125050);
  assert.equal(unmaskToNumber('12,50%'), 12.5);
});
test('hidratação sem dividir por 100 indevidamente', () => {
  assert.equal(nbsp(formatReais(50)), 'R$ 50,00');
  assert.equal(nbsp(formatReais('50.00')), 'R$ 50,00');
  assert.equal(nbsp(formatCents(5000)), 'R$ 50,00');
  assert.equal(formatPercent(50), '50,00%');
});
test('allowNegative', () => {
  assert.equal(unmaskToCents('-5,00'), 500);
  assert.equal(unmaskToCents('-5,00', { allowNegative: true }), -500);
});
