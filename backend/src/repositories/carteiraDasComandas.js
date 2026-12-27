// Marca em cada comanda e em cada estorno quanto foi pago ou devolvido pela carteira do cliente (D-146), para
// o "recebido" dos painéis contar só dinheiro que entrou. São só as linhas das duas formas internas.
const { FORMAS_CARTEIRA } = require('../engines/formasInternas');

async function anexarCarteira(repo, { comandos, estornos }) {
  const ler = (tabela, campos) => Promise.all(FORMAS_CARTEIRA.map(f =>
    repo.list(tabela, { empresa_id: repo.empresaId, forma_code: f.code }, { campos, ordem: 'id' }))).then(l => l.flat());
  const [pagamentos, reembolsos] = await Promise.all([ler('comando_pagamentos', 'comando_id,valor_centavos'), ler('comanda_estorno_pagamentos', 'estorno_id,valor_centavos')]);
  const somar = (linhas, chave) => linhas.reduce((m, l) => m.set(l[chave], (m.get(l[chave]) || 0) + Number(l.valor_centavos || 0)), new Map());
  const marcar = (lista, porId) => (porId.size ? lista.map(x => (porId.has(x.id) ? { ...x, carteira_centavos: porId.get(x.id) } : x)) : lista);
  return { comandos: marcar(comandos, somar(pagamentos, 'comando_id')), estornos: marcar(estornos, somar(reembolsos, 'estorno_id')) };
}

module.exports = { anexarCarteira };
