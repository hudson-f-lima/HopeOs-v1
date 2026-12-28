// Preço combinado e cortesia por serviço (D-150). A tela manda a escolha, nunca um preço solto:
//   item.ajustePreco = { tipo: 'combinado', valorCentavos } | { tipo: 'cortesia' } | ausente ou null (preço de tabela).
// Zero só entra como cortesia escolhida. O preço de tabela fica no item, para o recibo e para voltar atrás.
const { createAppError } = require('../errors');

const PRECO_MAX_CENTAVOS = 100000000; // R$ 1.000.000,00, como nos outros lançamentos

function normalizarAjuste(item, itemIndex) {
  const ajuste = item.ajustePreco;
  if (ajuste === undefined || ajuste === null) return null;
  const invalido = message => createAppError('AJUSTE_PRECO_INVALIDO', `Item ${itemIndex + 1}: ${message}`, 422, { itemIndex });
  if ((item.tipo || item.type) !== 'servico') throw invalido('preço combinado e cortesia valem só para serviço.');
  if (item.assinaturaId) throw createAppError('AJUSTE_PRECO_COM_PLANO', `Item ${itemIndex + 1}: use o plano ou mude o preço, não os dois.`, 422, { itemIndex });
  if (typeof ajuste !== 'object' || Array.isArray(ajuste)) throw invalido('ajuste de preço inválido.');
  const { tipo, valorCentavos, ...extra } = ajuste;
  if (Object.keys(extra).length) throw invalido('ajuste de preço com campo desconhecido.');
  if (tipo === 'cortesia' && valorCentavos === undefined) return { tipo };
  if (tipo !== 'combinado') throw invalido('ajuste de preço deve ser combinado ou cortesia (sem valor).');
  if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0 || valorCentavos > PRECO_MAX_CENTAVOS) {
    throw invalido('informe o preço combinado em centavos, maior que zero. Para não cobrar, use cortesia.');
  }
  return { tipo, valorCentavos };
}

// Troca o preço do item já resolvido pelo servidor. Comissão e taxa saem do valor efetivo, como em qualquer item.
function aplicarAjuste(item, ajuste) {
  if (!ajuste) return item;
  const preco = ajuste.tipo === 'cortesia' ? 0 : ajuste.valorCentavos;
  // Preço igual ao de tabela não muda nada. Marcá-lo confundiria o item com outro igual, sem ajuste, no histórico.
  if (preco === item.precoUnitarioCentavos) return item;
  return { ...item, precoTabelaCentavos: item.precoUnitarioCentavos, ajustePreco: ajuste,
    precoUnitarioCentavos: preco, totalVendaCentavos: preco, valorBrutoCentavos: preco, lucroBrutoCentavos: preco };
}

// O uso do plano é preso ao item por serviço, profissional e valor. Um item ajustado igual poderia ficar com ele.
function conferirAjusteComPlano(itens, usos) {
  const igual = (item, uso) => item.servicoId === uso.servicoId && item.profissionalId === uso.profissionalId &&
    item.precoUnitarioCentavos === uso.precoUnitarioCentavos;
  if (itens.some(item => item.ajustePreco && usos.some(uso => igual(item, uso)))) {
    throw createAppError('AJUSTE_PRECO_COM_PLANO', 'O mesmo serviço já entra pelo plano nesta comanda. Feche a cortesia ou o preço combinado em outra comanda.', 422);
  }
}

const mudaPreco = payload => (payload.itens || []).some(item => item.ajustePreco);

module.exports = { normalizarAjuste, aplicarAjuste, conferirAjusteComPlano, mudaPreco };
