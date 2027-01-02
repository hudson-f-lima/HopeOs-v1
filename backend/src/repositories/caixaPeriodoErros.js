// Erros da migration 049 (gatilhos e RPCs do caixa por período) → erro da API. O texto do banco nunca vai ao cliente.
const { createAppError } = require('../errors');

const ERROS = {
  CAIXA_FECHADO: [409, 'O caixa está fechado. Abra o caixa para continuar.'],
  CAIXA_UNIDADE_INDETERMINADA: [409, 'Há mais de um caixa aberto. Escolha a unidade para continuar.'],
  CAIXA_FECHAR_POR_PERIODO: [409, 'O fechamento por dia foi substituído. Atualize o app para fechar o caixa.'],
  CAIXA_JA_ABERTO: [409, 'O caixa já está aberto.'],
  CAIXA_JA_FECHADO: [409, 'Este caixa já foi fechado. Nada foi gravado de novo.'],
  CAIXA_CICLO_ALTERADO: [409, 'Este caixa foi fechado e reaberto depois desta contagem. Atualize a tela e conte de novo.'],
  CAIXA_SEGUINTE_JA_ABERTO: [409, 'O caixa seguinte já foi aberto. Este não pode mais ser reaberto.'],
  CAIXA_MOTIVO_OBRIGATORIO: [422, 'O valor contado é diferente do esperado. Escreva o motivo.'],
  CAIXA_PEDIDO_INVALIDO: [422, 'Confira os valores e a data do caixa.'],
  CAIXA_UNIDADE_INVALIDA: [422, 'Unidade inválida para abrir o caixa.'],
  CAIXA_PERIODO_INFORMADO: [422, 'O caixa do lançamento é definido pelo servidor.'],
  CAIXA_DESFAZER_INVALIDO: [422, 'Só dá para desfazer um lançamento deste caixa, uma vez.'],
  CAIXA_NAO_ENCONTRADO: [404, 'Caixa não encontrado.'],
  INTENCAO_CANCELADA: [409, 'Esta tentativa de fechamento foi cancelada. Conte de novo.']
};

// Devolve o próprio erro quando não é do caixa por período.
function mapCaixaError(error) {
  const e = Object.hasOwn(ERROS, error?.message) && !error.statusCode ? ERROS[error.message] : null;
  return e ? createAppError(error.message, e[1], e[0]) : error;
}

// Só nas RPCs do caixa: a mesma mensagem existe em outras RPCs, com outro tratamento.
function mapCaixaRpcError(error) {
  if (error?.code === 'HS409' && error.message === 'IDEMPOTENCY_MISMATCH') return createAppError('IDEMPOTENCY_MISMATCH', 'idempotencyKey já usada com outro pedido.', 409);
  // Mesma chave em dois pedidos simultâneos: o índice único decide; repetir devolve o gravado.
  if (error?.code === '23505') return createAppError('CAIXA_EM_ANDAMENTO', 'Outro pedido do caixa acabou de ser gravado. Atualize a tela.', 409);
  return mapCaixaError(error);
}

module.exports = { mapCaixaError, mapCaixaRpcError };
