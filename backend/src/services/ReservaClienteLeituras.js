// O vínculo da 034 prova posse da reserva, inclusive em telefones compartilhados.
// Nem o telefone nem um identificador CRM fornecido pelo navegador autorizam leituras.
async function perfisVinculados(repo, userId) {
  const vinculos = await repo.listVinculosCliente(userId, repo.empresaId);
  if (!vinculos.length) return [];
  const clientes = await repo.list('clientes', {
    empresa_id: repo.empresaId, shared_phone_family: true, ativo: true
  }, { ids: [...new Set(vinculos.map(v => v.cliente_id))], campos: 'id,nome,merged_into_client_id' });
  return clientes.filter(c => !c.merged_into_client_id).map(c => {
    const nome = String(c.nome || '').trim().split(/\s+/u)[0];
    return { reserva_id: vinculos.find(v => v.cliente_id === c.id).agendamento_id,
      primeiro_nome: nome, rotulo: nome, shared_phone_family: true };
  });
}

// Saldo da reserva para o App Cliente: só lotes nascidos em reservas vinculadas a este login, na unidade
// do agendamento. `lotes` (aditivo) lista o cashback com validade ainda ativo, do vencimento mais próximo
// para o mais distante (a ordem FIFO do resgate no balcão). Leitura pura: nenhum dado de fiado ou limite.
async function saldoDasReservas(repo, userId, agendamento, agora) {
  const saldo = { cashback_expiring: 0n, free_credit_non_expiring: 0n };
  const porLote = new Map();
  if (agendamento.unidade_id && agendamento.cliente_id) {
    const vinculos = await repo.listVinculosCliente(userId, repo.empresaId);
    const ids = new Set(vinculos.filter(v => v.cliente_id === agendamento.cliente_id).map(v => v.agendamento_id));
    const linhas = await repo.list('client_wallet_ledger', {
      empresa_id: repo.empresaId, unidade_id: agendamento.unidade_id, cliente_id: agendamento.cliente_id
    }, { campos: 'id,agendamento_id,bucket_type,reference_ledger_id,amount_cents::text,expires_at', ordem: 'id' });
    const creditos = new Map(linhas.filter(l => !l.reference_ledger_id && ids.has(l.agendamento_id) &&
      Object.hasOwn(saldo, l.bucket_type) && (l.bucket_type !== 'cashback_expiring' || Date.parse(l.expires_at) > agora))
      .map(l => [l.id, l]));
    for (const linha of linhas) {
      const credito = creditos.get(linha.reference_ledger_id || linha.id);
      if (!credito) continue;
      saldo[credito.bucket_type] += BigInt(linha.amount_cents);
      if (credito.bucket_type === 'cashback_expiring') porLote.set(credito.id, (porLote.get(credito.id) || 0n) + BigInt(linha.amount_cents));
    }
    for (const [id, restante] of porLote) if (restante <= 0n) porLote.delete(id);
    const lotes = [...porLote].map(([id, restante]) => ({ id, restante, expira: new Date(creditos.get(id).expires_at) }))
      .sort((x, y) => x.expira - y.expira || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .map(l => ({ valor_centavos: l.restante.toString(), expira_em: l.expira.toISOString() }));
    return { cashback_expiring: saldo.cashback_expiring.toString(), free_credit_non_expiring: saldo.free_credit_non_expiring.toString(), lotes };
  }
  return { cashback_expiring: saldo.cashback_expiring.toString(), free_credit_non_expiring: saldo.free_credit_non_expiring.toString(), lotes: [] };
}

module.exports = { perfisVinculados, saldoDasReservas };
