// SQLSTATE 25006: a operação precisaria de uma transação de escrita no PostgreSQL.
function assertWritable(tx) {
  if (tx.readOnly === true) {
    throw Object.assign(new Error('Transação somente leitura.'), { code: '25006' });
  }
}

module.exports = { assertWritable };
