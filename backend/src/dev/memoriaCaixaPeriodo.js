// Espelho em memória da migration 049 (caixa por período), para testes e dev. NUNCA usar em produção.
// Mesma ordem de checagens e mesmos códigos das RPCs; a trava do banco vira código sem await.
const { randomUUID } = require('crypto');
const clock = require('../config/clock');
const { periodoAberto } = require('../engines/CaixaPeriodoEngine');

const erroSql = (code, message, details = null) => Object.assign(new Error(message), { code, details });
const DESTINOS = ['cofre', 'banco', 'dono'];
const limpo = v => String(v ?? '').trim() || null;
const CARIMBADAS = new Set(['comandos', 'caixa_movimentos', 'caixa_ajustes']);

function criarCaixaPeriodo(rows) {
  let ordem = 0;
  const proxima = () => { ordem += 1; return ordem; };
  const agora = () => clock.agora().toISOString();
  const unidadeDaComanda = c => c?.snapshot?.request?.raw?.unidadeOrigemId || null;
  const acha = (t, E, campos) => rows(t).find(r => r.empresa_id === E && Object.entries(campos).every(([k, v]) => r[k] === v));
  const reabertos = E => new Set(rows('caixa_reaberturas').filter(r => r.empresa_id === E).map(r => r.fechamento_id));
  const fechamentoVigente = (E, periodoId) => {
    const fora = reabertos(E);
    return rows('caixa_fechamentos').find(f => f.empresa_id === E && f.caixa_periodo_id === periodoId && !fora.has(f.id));
  };
  const cicloVigente = (E, periodoId) => rows('caixa_reaberturas').filter(r => r.empresa_id === E && r.periodo_id === periodoId)
    .reduce((m, r) => (!m || r.ordem > m.ordem ? r : m), null)?.id || periodoId;

  // Gatilhos trg_caixa_periodo e trg_caixa_fechar_por_periodo.
  function carimbar(tabela, linha) {
    const E = linha.empresa_id;
    if (tabela === 'caixa_fechamentos') {
      if (!linha.caixa_periodo_id && rows('caixa_periodos').some(p => p.empresa_id === E)) throw erroSql('HS409', 'CAIXA_FECHAR_POR_PERIODO');
      return;
    }
    if (!CARIMBADAS.has(tabela)) return;
    if (linha.caixa_periodo_id) throw erroSql('HS422', 'CAIXA_PERIODO_INFORMADO');
    let unidade = null; let periodo;
    if (tabela === 'comandos') unidade = unidadeDaComanda(linha);
    if (tabela === 'caixa_movimentos') {
      const comanda = linha.comando_id ? acha('comandos', E, { id: linha.comando_id }) : null;
      unidade = unidadeDaComanda(comanda);
      if (linha.comando_id && linha.tipo === 'entrada_pagamento') periodo = comanda?.caixa_periodo_id || null;
    }
    if (periodo === undefined) periodo = periodoAberto(rows('caixa_periodos'), E, unidade);
    if (tabela === 'caixa_ajustes' && linha.desfaz_id) {
      const o = acha('caixa_ajustes', E, { id: linha.desfaz_id });
      if (!o || o.desfaz_id || o.valor_centavos !== linha.valor_centavos || o.tipo === linha.tipo || (o.caixa_periodo_id || null) !== periodo) {
        throw erroSql('HS422', 'CAIXA_DESFAZER_INVALIDO');
      }
      if (rows('caixa_ajustes').some(a => a.desfaz_id === linha.desfaz_id)) throw erroSql('23505', 'duplicate key value violates unique constraint on caixa_ajustes');
    }
    if (periodo) linha.caixa_periodo_id = periodo;
  }

  function esperado(E, periodoId) {
    const p = acha('caixa_periodos', E, { id: periodoId });
    const do_ = t => rows(t).filter(r => r.empresa_id === E && r.caixa_periodo_id === periodoId);
    const soma = (lista, f) => lista.reduce((s, r) => s + Number(f(r)), 0);
    const fora = reabertos(E);
    return p.fundo_centavos
      + soma(do_('caixa_movimentos').filter(m => m.forma_code === 'dinheiro'), m => m.valor_centavos)
      + soma(do_('caixa_ajustes'), a => (a.tipo === 'sangria' ? -a.valor_centavos : a.valor_centavos))
      + soma(do_('caixa_recebimentos_carteira').filter(r => r.forma_code === 'dinheiro'), r => r.amount_cents)
      - soma(do_('caixa_fechamentos').filter(f => fora.has(f.id)), f => f.contado_dinheiro_centavos - f.fica_centavos);
  }

  const invalido = () => erroSql('HS422', 'CAIXA_PEDIDO_INVALIDO');
  const divergente = () => erroSql('HS409', 'IDEMPOTENCY_MISMATCH');
  const buscar = (E, id) => { const p = acha('caixa_periodos', E, { id }); if (!p) throw erroSql('HS404', 'CAIXA_NAO_ENCONTRADO'); return p; };
  const inteiro = v => Number.isInteger(v) && v >= 0;

  function abrir(E, { unidadeId, contado, motivo, chave, actorId }) {
    const m = limpo(motivo);
    if (!actorId || !inteiro(contado) || !limpo(chave)) throw invalido();
    if (!rows('unidades').some(u => u.id === unidadeId && u.empresa_id === E)) throw erroSql('HS422', 'CAIXA_UNIDADE_INVALIDA');
    const ja = acha('caixa_periodos', E, { chave });
    if (ja) {
      if (ja.unidade_id !== unidadeId || ja.fundo_centavos !== contado || ja.aberto_por !== actorId || ja.motivo_abertura !== m) throw divergente();
      return { periodoId: ja.id, cicloId: ja.id, idempotent: true };
    }
    const ultimo = rows('caixa_periodos').filter(p => p.empresa_id === E && p.unidade_id === unidadeId).reduce((a, p) => (!a || p.ordem > a.ordem ? p : a), null);
    let sugerido = null;
    if (ultimo) {
      if (!ultimo.fechado_em) throw erroSql('HS409', 'CAIXA_JA_ABERTO', ultimo.id);
      sugerido = fechamentoVigente(E, ultimo.id).fica_centavos;
      if (sugerido !== contado && (m || '').length < 3) throw erroSql('HS422', 'CAIXA_MOTIVO_OBRIGATORIO');
    }
    const p = { id: randomUUID(), empresa_id: E, unidade_id: unidadeId, gaveta: 1, ordem: proxima(), fundo_centavos: contado, sugerido_centavos: sugerido,
      motivo_abertura: m, chave, aberto_por: actorId, aberto_em: agora(), fechado_em: null };
    rows('caixa_periodos').push(p);
    return { periodoId: p.id, cicloId: p.id, idempotent: false };
  }

  function contar(E, linha) {
    const c = { id: randomUUID(), empresa_id: E, ordem: proxima(), pedido_fechamento: null, resultado_fechamento: null, created_at: agora(), ...linha };
    rows('caixa_contagens').push(c);
    return c;
  }

  function conferir(E, { periodoId, contado, chave, actorId }) {
    if (!actorId || !inteiro(contado) || !limpo(chave)) throw invalido();
    const p = buscar(E, periodoId);
    let c = acha('caixa_contagens', E, { chave });
    const repetido = Boolean(c);
    if (c) {
      if (c.periodo_id !== periodoId || c.contado_centavos !== contado || c.tipo !== 'conferencia' || c.actor_id !== actorId) throw divergente();
    } else {
      if (p.fechado_em) throw erroSql('HS409', 'CAIXA_JA_FECHADO', p.id);
      c = contar(E, { periodo_id: periodoId, tipo: 'conferencia', contado_centavos: contado, esperado_centavos: esperado(E, periodoId), chave, actor_id: actorId });
    }
    return { esperadoCentavos: c.esperado_centavos, diferencaCentavos: c.contado_centavos - c.esperado_centavos, idempotent: repetido };
  }

  function fechar(E, { periodoId, cicloId, contado, fica, destino = null, motivo, data, chave, actorId }) {
    const m = limpo(motivo);
    if (!actorId || !inteiro(contado) || !inteiro(fica) || fica > contado || !cicloId || !limpo(chave) || (destino !== null) !== (fica < contado)
      || (destino !== null && !DESTINOS.includes(destino)) || (m || '').length > 500 || !data) throw invalido();
    const p = buscar(E, periodoId);
    if (rows('caixa_intencoes').some(i => i.empresa_id === E && i.operacao === 'fechamento' && i.chave === chave && i.estado === 'CANCELADA')) throw erroSql('P0001', 'INTENCAO_CANCELADA');
    const pedido = JSON.stringify({ data, fica, destino, motivo: m, cicloId });
    const c = acha('caixa_contagens', E, { chave });
    const f = acha('caixa_fechamentos', E, { idempotency_key: chave });
    if (c || f) {
      if (!c || c.periodo_id !== periodoId || c.contado_centavos !== contado || c.tipo !== 'fechamento' || c.actor_id !== actorId || JSON.stringify(c.pedido_fechamento) !== pedido) throw divergente();
      return { resultado: c.resultado_fechamento, ...(f ? { fechamentoId: f.id } : {}), esperadoCentavos: c.esperado_centavos, diferencaCentavos: c.contado_centavos - c.esperado_centavos, idempotent: true };
    }
    const hojeUtc = agora().slice(0, 10);
    if (Math.abs(Date.parse(`${data}T00:00:00Z`) - Date.parse(`${hojeUtc}T00:00:00Z`)) > 864e5) throw invalido();
    if (p.fechado_em) throw erroSql('HS409', 'CAIXA_JA_FECHADO', p.id);
    if (cicloId !== cicloVigente(E, periodoId)) throw erroSql('HS409', 'CAIXA_CICLO_ALTERADO');
    const doCiclo = () => rows('caixa_contagens').filter(x => x.empresa_id === E && x.periodo_id === periodoId && x.tipo === 'fechamento' && x.pedido_fechamento.cicloId === cicloId);
    const antes = doCiclo().length;
    const esp = esperado(E, periodoId);
    const resultado = contado !== esp && (antes === 0 || (m || '').length < 3) ? (antes === 0 ? 'nao_bateu' : 'precisa_motivo') : 'fechado';
    contar(E, { periodo_id: periodoId, tipo: 'fechamento', contado_centavos: contado, esperado_centavos: esp, chave, actor_id: actorId, pedido_fechamento: JSON.parse(pedido), resultado_fechamento: resultado });
    const volta = { resultado, esperadoCentavos: esp, diferencaCentavos: contado - esp, idempotent: false };
    if (resultado !== 'fechado') return volta;
    const total = rows('caixa_movimentos').filter(x => x.empresa_id === E && x.caixa_periodo_id === periodoId && x.tipo === 'entrada_pagamento'
      && !['carteira_credito', 'carteira_fiado'].includes(x.forma_code)).reduce((s, x) => s + x.valor_centavos, 0);
    const novo = { id: randomUUID(), empresa_id: E, data, fundo_troco_centavos: p.fundo_centavos, esperado_dinheiro_centavos: esp, contado_dinheiro_centavos: contado,
      diferenca_centavos: contado - esp, total_bruto_centavos: total, quantidade_comandas: rows('comandos').filter(x => x.empresa_id === E && x.caixa_periodo_id === periodoId).length,
      observacao: m, snapshot: {}, idempotency_key: chave, actor_id: actorId, created_at: agora(), caixa_periodo_id: periodoId,
      primeira_contagem_centavos: doCiclo().reduce((a, x) => (!a || x.ordem < a.ordem ? x : a), null).contado_centavos, fica_centavos: fica, destino };
    rows('caixa_fechamentos').push(novo);
    p.fechado_em = agora();
    return { ...volta, fechamentoId: novo.id };
  }

  function reabrir(E, { periodoId, motivo, chave, actorId }) {
    const m = limpo(motivo);
    if (!actorId || (m || '').length < 3 || m.length > 500 || !limpo(chave)) throw invalido();
    const p = buscar(E, periodoId);
    const ja = acha('caixa_reaberturas', E, { chave });
    if (ja) {
      if (ja.periodo_id !== periodoId || ja.motivo !== m || ja.actor_id !== actorId) throw divergente();
      return { periodoId, cicloId: ja.id, idempotent: true };
    }
    if (!p.fechado_em) throw erroSql('HS409', 'CAIXA_JA_ABERTO', p.id);
    if (rows('caixa_periodos').some(n => n.empresa_id === E && n.unidade_id === p.unidade_id && n.gaveta === p.gaveta && n.ordem > p.ordem)) throw erroSql('HS409', 'CAIXA_SEGUINTE_JA_ABERTO');
    const x = { id: randomUUID(), ordem: proxima(), empresa_id: E, periodo_id: periodoId, fechamento_id: fechamentoVigente(E, periodoId).id, motivo: m, chave, actor_id: actorId, created_at: agora() };
    rows('caixa_reaberturas').push(x);
    p.fechado_em = null;
    return { periodoId, cicloId: x.id, idempotent: false };
  }

  return { carimbar, esperado, abrir, conferir, fechar, reabrir, periodoAberto: (E, unidade) => periodoAberto(rows('caixa_periodos'), E, unidade) };
}

module.exports = { criarCaixaPeriodo };
