// Formas que só o servidor lança na comanda (D-146). Não são dinheiro recebido: dizem quanto da venda foi
// pago com crédito que o cliente já tinha e quanto ficou fiado. Ficam em comando_pagamentos (o total da
// comanda continua fechando e o estorno sabe o que devolver), mas nunca entram em "recebido".
const FORMA_CREDITO = 'carteira_credito';
const FORMA_FIADO = 'carteira_fiado';
const FORMAS_CARTEIRA = Object.freeze([
  Object.freeze({ code: FORMA_CREDITO, label: 'Crédito do cliente', taxa_pct: 0, taxa_fixa_centavos: 0 }),
  Object.freeze({ code: FORMA_FIADO, label: 'Fiado', taxa_pct: 0, taxa_fixa_centavos: 0 })
]);
const CODIGOS = new Set(FORMAS_CARTEIRA.map(f => f.code));

const ehFormaCarteira = code => CODIGOS.has(code);
const codigoReservado = code => typeof code === 'string' && CODIGOS.has(code.trim().toLowerCase());
const recebidos = linhas => (linhas || []).filter(l => !ehFormaCarteira(l.forma_code));

// Soma das partes de carteira de um conjunto de linhas (pagamentos, movimentos ou reembolsos).
function partesDaCarteira(linhas) {
  const soma = code => (linhas || []).reduce((s, l) => s + (l.forma_code === code ? Math.trunc(Number(l.valor_centavos) || 0) : 0), 0);
  const creditoUsadoCentavos = soma(FORMA_CREDITO);
  const fiadoCentavos = soma(FORMA_FIADO);
  return { creditoUsadoCentavos, fiadoCentavos, totalCentavos: creditoUsadoCentavos + fiadoCentavos };
}

module.exports = { FORMA_CREDITO, FORMA_FIADO, FORMAS_CARTEIRA, ehFormaCarteira, codigoReservado, recebidos, partesDaCarteira };
