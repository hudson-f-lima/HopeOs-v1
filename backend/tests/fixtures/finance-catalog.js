// Catálogo sintético com valores escolhidos para os cenários dos gates.
const servicoIds = {
  corte: 'servico-corte-gate',
  barba: 'servico-barba-gate',
  manicure: 'servico-manicure-gate'
};
const profissionalId = 'profissional-gate';
const produtoId = 'produto-pomada-gate';

const servicos = [
  { id: servicoIds.corte, nome: 'Corte teste', valor_centavos: 5000, duracao_min: 30, comissao_pct: 45, ativo: true },
  { id: servicoIds.barba, nome: 'Barba teste', valor_centavos: 5500, duracao_min: 30, comissao_pct: 45, ativo: true },
  { id: servicoIds.manicure, nome: 'Manicure teste', valor_centavos: 4000, duracao_min: 30, comissao_pct: 45, ativo: true }
];
const profissionais = [
  { id: profissionalId, nome: 'Profissional teste', modelo_comissao: 'dividido', ativo: true }
];
const profissionalServicos = [
  { profissional_id: profissionalId, servico_id: servicoIds.corte },
  { profissional_id: profissionalId, servico_id: servicoIds.barba }
];
const produtos = [{
  id: produtoId,
  nome: 'Pomada teste',
  preco_venda_centavos: 4500,
  custo_centavos: 1800,
  estoque_atual: 10,
  controla_estoque: true,
  comissao_pct: 10,
  ativo: true
}];
const formasPagamento = [
  { code: 'dinheiro', taxa_pct: 0, taxa_fixa_centavos: 0 },
  { code: 'credito', taxa_pct: 2, taxa_fixa_centavos: 0 },
  { code: 'pix_pos', taxa_pct: 0.75, taxa_fixa_centavos: 30 },
  { code: 'online', taxa_pct: 0, taxa_fixa_centavos: 50 }
];

module.exports = {
  servicoIds,
  profissionalId,
  produtoId,
  servicos,
  produtos,
  profissionais,
  profissionalServicos,
  formasPagamento
};
