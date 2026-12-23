const test = require('node:test');
const assert = require('node:assert/strict');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');

// Mesmos IDs, competências e limite do pg_temp.seed em supabase/tests/gate_046.sql.
const id = n => '04600000-0000-4000-8000-' + String(n).padStart(12, '0');
function fixture() {
  const e = id(1), c = id(4), s = id(5), p = id(6);
  const ag = n => ({ id: id(n), empresa_id: e, cliente_id: c, unidade_id: id([19, 20].includes(n) ? 9 : 2),
    data: n < 15 ? '2026-11-30' : '2026-12-20' });
  const db = installMemoryBackend({
    unidades: [2, 9].map(n => ({ empresa_id: e, id: id(n) })),
    agendamentos: Array.from({ length: 25 }, (_, i) => ag(i + 11)),
    assinatura_planos: [{ empresa_id: e, id: id(7), periodicidade: 'mensal', fora_regra_acao: 'cobertura_total', fora_regra_teto_ciclo: 1 }],
    assinatura_plano_itens: [{ empresa_id: e, plano_id: id(7), servico_id: s, limite_por_ciclo: 1 }],
    assinaturas: [{ empresa_id: e, id: id(8), plano_id: id(7), cliente_id: c, inicio: '2026-11-01', status: 'ativa' }]
  });
  const repo = new SupabaseRepository(e);
  function fechar(n, agendas, opcoes = {}) {
    const { plano = false, ciclo = '2026-11-01', tipo = 'coberto', itens = 1 } = opcoes;
    const item = { tipo: 'servico', servicoId: s, profissionalId: p, precoUnitarioCentavos: plano ? 0 : 1000, valorLiquidoCentavos: plano ? 0 : 1000 };
    const payload = { id: id(n), idempotencyKey: '046-' + n, clienteId: c, data: '2026-12-20', agendamentoIds: agendas.map(id) };
    const preview = { itens: Array(itens).fill(item), payments: [{ formaCode: 'pix', valorCentavos: item.valorLiquidoCentavos }], totals: { totalRecebidoCentavos: item.valorLiquidoCentavos } };
    const uso = { assinaturaId: id(8), cicloInicio: ciclo, servicoId: s, profissionalId: p, precoUnitarioCentavos: 0,
      tipo, acao: tipo === 'coberto' ? null : 'cobertura_total', consomeUso: true };
    return plano ? repo.saveCheckoutCloseAssinatura({ payload, preview, usos: Array(itens).fill(uso) }) : repo.saveCheckoutClose({ payload, preview });
  }
  return { db, repo, fechar };
}

test('046: replay, estorno integral e vínculo permanente e exato', async () => {
  const { db, repo, fechar } = fixture();
  const clock = require('../src/config/clock');
  const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
  clock.definirRelogio(() => new Date('2026-12-20T15:00:00Z'));
  setIdentityStore(createMemoryIdentityStore({ empresa_memberships: [{ empresa_id: id(1), user_id: id(3), role: 'admin', status: 'ativo' }] }));
  const venda = await fechar(100, [11]);
  assert.equal((await fechar(100, [11])).idempotent, true);
  await repo.estornarComanda(venda.comandoId, { tipo: 'total', motivoCodigo: 'erro_lancamento', motivo: 'Estorno integral de teste', data: '2026-12-20', idempotencyKey: 'estorno-046-100' }, id(3));
  await assert.rejects(fechar(101, [11]), { code: 'AGENDAMENTO_COMANDA_JA_FECHADA' });
  assert.equal(await repo.temComandaDoAgendamento(id(11).slice(1)), false);
  assert.equal(db.caixa_movimentos.length, 2);
  assert.equal(db.comandos.length, 1);
});

test('046: data do atendimento, replay do plano e cota global após outra venda', async () => {
  const { db, fechar } = fixture();
  await fechar(102, [12], { plano: true });
  assert.equal((await fechar(102, [12], { plano: true })).idempotent, true);
  assert.equal(db.comandos[0].data, '2026-12-20');
  assert.equal(db.assinatura_usos[0].data, '2026-11-30');
  await assert.rejects(fechar(103, [13], { plano: true }), { code: 'ASSINATURA_REGRA_ALTERADA' });
  assert.equal(db.checkout_agendamentos_046.length, 1);
  assert.equal(db.assinatura_usos.length, 1);
});

test('046: grupo sobreposto, multiunidade e até 20 agendas distintas', async () => {
  const { db, fechar } = fixture();
  await fechar(104, [12, 13]);
  await assert.rejects(fechar(105, [11, 13]), { code: 'AGENDAMENTO_COMANDA_JA_FECHADA' });
  await assert.rejects(fechar(106, [17, 19]), { code: 'AGENDAMENTO_ESCOPO_INVALIDO' });
  await assert.rejects(fechar(107, Array.from({ length: 21 }, (_, i) => i + 11)), { code: 'AGENDAMENTO_LISTA_INVALIDA' });
  assert.equal(db.checkout_agendamentos_046.length, 2);
  assert.equal(db.comandos.length, 1);
  assert.equal(db.comando_itens.length, 1);
});

test('046: o segundo item da mesma venda reconta o primeiro e aborta tudo', async () => {
  const { db, fechar } = fixture();
  await assert.rejects(fechar(108, [12], { plano: true, itens: 2 }), { code: 'ASSINATURA_REGRA_ALTERADA' });
  assert.equal(db.comandos.length, 0);
  assert.equal(db.assinatura_usos.length, 0);
});

test('046: teto de exceção global inclui usos em outra filial', async () => {
  const { db, fechar } = fixture();
  db.assinatura_plano_itens[0].limite_por_ciclo = 2;
  const excecao = { plano: true, ciclo: '2026-12-01', tipo: 'fora_da_regra' };
  await fechar(163, [18], excecao);
  await assert.rejects(fechar(164, [19], excecao), { code: 'ASSINATURA_REGRA_ALTERADA' });
  assert.equal(db.assinatura_usos.length, 1);
});

test('046: intervalo mínimo atravessa a virada do ciclo e ignora uso estornado', async () => {
  const { db, fechar } = fixture();
  db.assinatura_plano_itens[0].intervalo_min_dias = 2;
  await fechar(160, [12], { plano: true });
  db.agendamentos.find(a => a.id === id(15)).data = '2026-12-01';
  await assert.rejects(fechar(161, [15], { plano: true, ciclo: '2026-12-01' }), { code: 'ASSINATURA_REGRA_ALTERADA' });
  db.assinatura_usos_estornos.push({ empresa_id: id(1), uso_id: db.assinatura_usos[0].id });
  await fechar(162, [15], { plano: true, ciclo: '2026-12-01' });
  assert.equal(db.assinatura_usos.length, 2);
});

test('046: grupo de assinatura exige o mesmo cliente e dia antes de escrever', async () => {
  const { db, fechar } = fixture();
  await assert.rejects(fechar(163, [12, 17], { plano: true }), { code: 'ASSINATURA_REGRA_ALTERADA' });
  db.agendamentos.find(a => a.id === id(13)).cliente_id = id(99);
  await assert.rejects(fechar(164, [12, 13], { plano: true }), { code: 'ASSINATURA_REGRA_ALTERADA' });
  assert.equal(db.comandos.length, 0);
  assert.equal(db.checkout_agendamentos_046.length, 0);
});

test('046: PK de venda avulsa não inventa vínculo na listagem por agenda', async () => {
  const { repo, fechar } = fixture();
  await fechar(170, []);
  assert.deepEqual(await repo.list('comandos', { empresa_id: id(1) }, {
    vinculosAgenda: [{ agendaId: id(18), comandaId: id(170) }]
  }), []);
  await fechar(171, [18]);
  const links = await repo.list('comandos', { empresa_id: id(1) }, {
    vinculosAgenda: [{ agendaId: id(18), comandaId: id(170) }]
  });
  assert.deepEqual(links.map(c => c.id), [id(171)]);
});
