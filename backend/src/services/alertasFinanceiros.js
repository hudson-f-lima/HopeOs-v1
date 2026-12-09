// Alertas financeiros do Cockpit (Onda 07A, PR 5): só exceções reais, prontas para 1 toque.
// Leitura pura (FlowStore.readOnly: sem FOR UPDATE, sem escrita), três consultas em lote, sem N+1.
//  - fiado_alto: clientes com fiado em aberto (escopo empresa: o fiado é da empresa).
//  - cashback_expirando: lotes com validade em até 7 dias e saldo (escopo unidade).
//  - passivo_repasse: saldo disponível da equipe a repassar (escopo unidade).
// Quem não pode ver um bloco recebe null nele; sem unidade em uso, os blocos da unidade vêm null.
const repo = require('../repositories/Onda05Repository');

const JANELA_CASHBACK_DIAS = 7;

async function carregarAlertasFinanceiros(store, { empresa_id, unidade_id = null }, { agora, verFiadoCashback, verRepasse }) {
  const run = async tx => {
    const out = { fiado_alto: null, cashback_expirando: null, passivo_repasse: null };
    if (verFiadoCashback) {
      const f = await repo.debtorsSummaryReadOnly(tx, empresa_id);
      out.fiado_alto = { escopo: 'empresa', ...f };
    }
    if (verFiadoCashback && unidade_id) {
      const de = new Date(agora).toISOString();
      const ate = new Date(agora + JANELA_CASHBACK_DIAS * 864e5).toISOString();
      const lotes = await repo.expiringCashbackLotsReadOnly(tx, { empresa_id, unidade_id }, de, ate);
      const porCliente = new Map();
      for (const l of lotes) {
        const g = porCliente.get(l.cliente_id) || { cliente_id: l.cliente_id, nome: l.nome, valor: 0n, expires_at: l.expires_at };
        g.valor += BigInt(l.available);
        if (l.expires_at < g.expires_at) g.expires_at = l.expires_at;
        porCliente.set(l.cliente_id, g);
      }
      const lista = [...porCliente.values()].sort((a, b) => a.expires_at.localeCompare(b.expires_at) || (a.valor > b.valor ? -1 : 1));
      out.cashback_expirando = {
        escopo: 'unidade', janela_dias: JANELA_CASHBACK_DIAS,
        total_clientes: lista.length,
        total_centavos: lista.reduce((s, c) => s + c.valor, 0n).toString(),
        proximo_vencimento: lista.length ? lista[0].expires_at : null,
        top: lista.slice(0, 3).map(c => ({ cliente_id: c.cliente_id, nome: c.nome, valor_centavos: c.valor.toString(), expires_at: c.expires_at }))
      };
    }
    if (verRepasse && unidade_id) {
      const equipe = (await repo.listTeamAccountsReadOnly(tx, { empresa_id, unidade_id }))
        .map(r => ({ professional_id: r.professional_id, nome: r.nome, disp: BigInt(r.available_balance_cents ?? 0) }))
        .filter(r => r.disp > 0n)
        .sort((a, b) => (a.disp === b.disp ? String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR') : (a.disp > b.disp ? -1 : 1)));
      out.passivo_repasse = {
        escopo: 'unidade',
        total_profissionais: equipe.length,
        total_centavos: equipe.reduce((s, r) => s + r.disp, 0n).toString(),
        top: equipe.slice(0, 3).map(r => ({ professional_id: r.professional_id, nome: r.nome, available_balance_cents: r.disp.toString() }))
      };
    }
    return out;
  };
  return typeof store.readOnly === 'function' ? store.readOnly(run) : store.transaction(run);
}

module.exports = { carregarAlertasFinanceiros, JANELA_CASHBACK_DIAS };
