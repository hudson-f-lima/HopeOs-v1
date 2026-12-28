const { createAppError } = require('../errors');

// Mesma regra do fechamento (CheckoutInputResolver): sem nenhum vínculo cadastrado na empresa, todos fazem
// tudo; havendo vínculos, o par precisa existir. Assim a agenda não aceita o que a comanda recusaria.
async function exigirServicoDoProfissional(repo, profissionalId, servicoId) {
  const filtro = { empresa_id: repo.empresaId };
  const [par] = await repo.list('profissional_servicos', { ...filtro, profissional_id: profissionalId, servico_id: servicoId });
  if (par) return;
  const [algum] = await repo.list('profissional_servicos', filtro, { limite: 1 });
  if (algum) throw createAppError('SERVICE_NOT_ALLOWED_FOR_PROFESSIONAL', 'Esse profissional não faz esse serviço.', 422, { servicoId, profissionalId });
}

module.exports = { exigirServicoDoProfissional };
