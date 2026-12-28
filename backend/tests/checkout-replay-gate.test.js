const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { app } = require('../src/app');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { comandoIdDoAgendamento } = require('../src/services/CheckoutReplay');
const E = randomUUID(), B = randomUUID(), U = randomUUID(), U2 = randomUUID(), UB = randomUUID(), P = randomUUID(), PROF = randomUUID(), S = randomUUID(), G = randomUUID();
const usuarioProfissional = randomUUID();
const unidade = { id: randomUUID(), empresa_id: E, ativo: true };
let server, base, saved, originalPreview;
const body = { idempotencyKey: randomUUID(), itens: [{ tipo: 'produto', produtoId: P, quantidade: 1 }], payments: [{ formaCode: 'pix', valorCentavos: 1000 }], gorjetaCentavos: 0 };
const db = installMemoryBackend({
  unidades: [unidade],
  empresas: [{ id: E, nome: 'A' }, { id: B, nome: 'B' }],
  produtos: [{ id: P, empresa_id: E, nome: 'Produto', ativo: true, controla_estoque: true, estoque_atual: 1, preco_venda_centavos: 1000, custo_unitario_centavos: 200 }],
  servicos: [{ id: S, empresa_id: E, nome: 'Corte', ativo: true, valor_centavos: 1000, duracao_min: 30 }],
  profissionais: [{ id: PROF, empresa_id: E, nome: 'Profissional', ativo: true, comissao_padrao_pct: 50 }],
  agendamentos: [{ id: G, empresa_id: E, profissional_id: PROF, servico_id: S, data: '2026-11-17', horario: '10:00:00', status: 'confirmado' }],
  agendamento_eventos: [],
  clientes: [],
  formas_pagamento: [{ empresa_id: E, code: 'pix', label: 'Pix', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true }]
});
before(async () => {
  setIdentityStore(createMemoryIdentityStore({
    app_users: [U, U2, UB, usuarioProfissional].map(id => ({ id, email: id+'@example.test', ativo: true })),
    unidades: [unidade],
    membership_units: [{ membership_id: 'vinculo-p', unit_id: unidade.id }],
    empresa_memberships: [
      ...[[U,E],[U2,E],[UB,B]].map(([user_id,empresa_id]) => ({ id: randomUUID(), user_id, empresa_id, role: 'admin', status: 'ativo' })),
      { id: 'vinculo-p', user_id: usuarioProfissional, empresa_id: E, role: 'profissional', profissional_id: PROF, status: 'ativo' }
    ]
  }));
  setAuthProvider({ getUser: async jwt => ({ id: jwt === 'h.other.s' ? U2 : jwt === 'h.b.s' ? UB : jwt === 'h.prof.s' ? usuarioProfissional : U }) });
  server=http.createServer(app);server.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;
});
after(async () => { setIdentityStore();setAuthProvider();server.close();await once(server,'close'); });
async function post(payload, token='h.a.s', action='close') {
  const r=await fetch(base+`/api/checkout/${action}`,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(payload)});
  return { status:r.status, body:await r.json() };
}

test('fecha a última unidade e confirma o mesmo comando após estoque/preço mudarem', async () => {
  const first=await post(body);
  assert.equal(first.status,201,JSON.stringify(first.body));
  saved=first.body.data.saved.comandoId;originalPreview=first.body.data.preview;
  assert.equal(db.produtos[0].estoque_atual,0);
  db.produtos[0].preco_venda_centavos=5000;db.produtos[0].ativo=false;
  const retry=await post(body);
  assert.equal(retry.status,201,JSON.stringify(retry.body));
  assert.equal(retry.body.data.saved.comandoId,saved);
  assert.equal(retry.body.data.saved.idempotent,true);
  assert.deepEqual(retry.body.data.preview,originalPreview);
  assert.equal(db.comandos.length,1);assert.equal(db.comando_pagamentos.length,1);
  assert.equal(db.caixa_movimentos.length,1);assert.equal(db.produto_estoque_movimentos.length,1);
});
test('mesma chave não confirma outra intenção, outro ator nem outra empresa', async () => {
  const changed=await post({...body,payments:[{formaCode:'pix',valorCentavos:5000}]});
  assert.equal(changed.status,409);assert.equal(changed.body.error.code,'IDEMPOTENCY_MISMATCH');
  assert.notEqual(changed.body.error.details?.checkoutNotCommitted,true);
  const other=await post(body,'h.other.s');assert.equal(other.status,409);
  assert.equal(other.body.error.code,'IDEMPOTENCY_MISMATCH');
  const foreign=await post(body,'h.b.s');
  assert.notEqual(foreign.status,201);assert.equal(JSON.stringify(foreign.body).includes(saved),false);
  assert.equal(db.comandos.length,1);assert.equal(db.caixa_movimentos.length,1);
});

const linked = { idempotencyKey: randomUUID(), agendamentoId: G, itens: [{ tipo: 'servico', servicoId: S, profissionalId: PROF }], payments: [{ formaCode: 'pix', valorCentavos: 1000 }] };
test('retoma o vínculo da agenda após interrupção e recusa trocar o agendamento', async () => {
  const original=SupabaseRepository.prototype.atualizarStatusAgendamentoSe;
  SupabaseRepository.prototype.atualizarStatusAgendamentoSe=async()=>{throw new Error('interrupção simulada depois do financeiro');};
  let first;
  try { first=await post(linked); } finally { SupabaseRepository.prototype.atualizarStatusAgendamentoSe=original; }
  assert.equal(first.status,201,JSON.stringify(first.body));
  assert.equal(first.body.data.vinculoAgenda.aplicado,false);
  assert.equal(db.agendamentos[0].status,'confirmado');
  const retry=await post(linked);
  assert.equal(retry.status,201,JSON.stringify(retry.body));
  assert.equal(retry.body.data.saved.comandoId,first.body.data.saved.comandoId);
  assert.equal(retry.body.data.vinculoAgenda.aplicado,true);
  assert.equal(db.agendamentos[0].status,'concluido');
  assert.equal(db.agendamento_eventos.length,1);
  const changed=await post({...linked,agendamentoId:randomUUID()});
  assert.equal(changed.status,409);assert.equal(changed.body.error.code,'IDEMPOTENCY_MISMATCH');
  assert.equal(db.comandos.length,2);
});
test('vencedor idempotente da RPC é relido antes de confirmar intenção ou alterar agenda', async () => {
  const race={...linked,idempotencyKey:randomUUID(),agendamentoId:undefined};
  const winner={id:randomUUID(),empresa_id:E,actor_id:U2,idempotency_key:race.idempotencyKey,status:'fechado',snapshot:{request:{raw:race},preview:originalPreview}};
  db.comandos.push(winner);
  const original=SupabaseRepository.prototype.list;
  let firstRead=true;
  SupabaseRepository.prototype.list=async function(table,filters){
    if(table==='comandos'&&filters.idempotency_key===race.idempotencyKey&&firstRead){firstRead=false;return [];}
    return original.call(this,table,filters);
  };
  let result;
  try { result=await post(race); } finally { SupabaseRepository.prototype.list=original; }
  assert.equal(result.status,409,JSON.stringify(result.body));
  assert.equal(result.body.error.code,'IDEMPOTENCY_MISMATCH');
  assert.equal(JSON.stringify(result.body).includes(winner.id),false);
  assert.equal(db.caixa_movimentos.length,2);
});
test('recusa de pedido novo antes da RPC é marcada sem confundir fechamento confirmado', async () => {
  const before=db.comandos.length;
  const rejected=await post({...body,idempotencyKey:randomUUID()});
  assert.equal(rejected.status,422);
  assert.equal(rejected.body.error.details.checkoutNotCommitted,true);
  assert.equal(db.comandos.length,before);
});

function novoAgendamento(status = 'confirmado') {
  const agendamento = { ...db.agendamentos[0], id: randomUUID(), status };
  db.agendamentos.push(agendamento);
  return agendamento;
}

test('duas chaves de operadores diferentes chegam à RPC, mas liquidam o agendamento uma só vez', async () => {
  const agendamento = novoAgendamento();
  Object.assign(db.produtos[0], { ativo: true, estoque_atual: 1, preco_venda_centavos: 1000 });
  const pedido = {
    ...linked, idempotencyKey: randomUUID(), agendamentoId: agendamento.id, id: randomUUID(),
    itens: [...linked.itens, ...body.itens], payments: [{ formaCode: 'pix', valorCentavos: 2000 }]
  };
  const concorrente = { ...pedido, idempotencyKey: randomUUID(), id: randomUUID(), agendamentoId: ` ${agendamento.id.toUpperCase()} ` };
  const original = SupabaseRepository.prototype.saveCheckoutClose;
  const recebidos = [];
  let liberar;
  let abortar;
  const ambosNaRpc = new Promise((resolve, reject) => { liberar = resolve; abortar = reject; });
  const timer = setTimeout(() => abortar(new Error('Os dois pedidos não chegaram à RPC.')), 5000);
  SupabaseRepository.prototype.saveCheckoutClose = async function (args) {
    recebidos.push([args.payload.id, args.payload.idempotencyKey]);
    if (recebidos.length === 2) liberar();
    await ambosNaRpc;
    return original.call(this, args);
  };
  let respostas;
  try { respostas = await Promise.all([post(pedido), post(concorrente, 'h.other.s')]); }
  finally {
    clearTimeout(timer);
    SupabaseRepository.prototype.saveCheckoutClose = original;
  }

  const id = comandoIdDoAgendamento(E, agendamento.id);
  assert.deepEqual(recebidos.map(([comandoId]) => comandoId), [id, id]);
  assert.deepEqual(new Set(recebidos.map(([, key]) => key)), new Set([pedido.idempotencyKey, concorrente.idempotencyKey]));
  assert.deepEqual(respostas.map(r => r.status).sort(), [201, 409]);
  const vencedora = respostas.find(r => r.status === 201);
  const perdedora = respostas.find(r => r.status === 409);
  assert.equal(vencedora.body.data.saved.comandoId, id);
  assert.equal(perdedora.body.error.code, 'AGENDAMENTO_COMANDA_JA_FECHADA');
  assert.equal(perdedora.body.error.details, null);
  assert.equal(JSON.stringify(perdedora.body).includes(id), false);
  assert.equal(db.comandos.filter(c => c.id === id).length, 1);
  assert.equal(db.comando_itens.filter(i => i.comando_id === id).length, 2);
  for (const tabela of ['comando_pagamentos', 'caixa_movimentos', 'produto_estoque_movimentos']) {
    assert.equal(db[tabela].filter(linha => linha.comando_id === id).length, 1, tabela);
  }
  assert.equal(db.produtos[0].estoque_atual, 0);
  assert.equal(agendamento.status, 'concluido');
  assert.equal(db.agendamento_eventos.filter(e => e.agendamento_id === agendamento.id).length, 1);
  const [originalPedido, token] = respostas[0].status === 201 ? [pedido, 'h.a.s'] : [concorrente, 'h.other.s'];
  const repeticao = await post(originalPedido, token);
  assert.equal(repeticao.status, 201);
  assert.equal(repeticao.body.data.saved.comandoId, id);
  assert.equal(repeticao.body.data.saved.idempotent, true);
  assert.equal(db.comandos.find(c => c.id === id).idempotency_key, originalPedido.idempotencyKey);
  const previa = await post(pedido, 'h.other.s', 'preview');
  assert.equal(previa.body.error.code, 'AGENDAMENTO_COMANDA_JA_FECHADA');
});

test('resposta da RPC perdida após o commit: outra chave não reabre e a original retoma a agenda', async () => {
  const agendamento = novoAgendamento();
  const pedido = { ...linked, idempotencyKey: randomUUID(), agendamentoId: agendamento.id };
  const original = SupabaseRepository.prototype.saveCheckoutClose;
  SupabaseRepository.prototype.saveCheckoutClose = async function (args) {
    await original.call(this, args);
    throw new Error('Resposta perdida antes de reconciliar agenda');
  };
  let interrompido;
  try { interrompido = await post(pedido); }
  finally { SupabaseRepository.prototype.saveCheckoutClose = original; }

  assert.equal(interrompido.status, 500);
  assert.equal(agendamento.status, 'confirmado');
  const comanda = db.comandos.find(c => c.idempotency_key === pedido.idempotencyKey);
  const outro = await post({ ...pedido, idempotencyKey: randomUUID() }, 'h.other.s');
  assert.equal(outro.status, 409);
  assert.equal(outro.body.error.code, 'AGENDAMENTO_COMANDA_JA_FECHADA');
  assert.equal(outro.body.error.details, null);
  assert.equal(agendamento.status, 'confirmado');
  const retoma = await post(pedido);
  assert.equal(retoma.status, 201);
  assert.equal(retoma.body.data.saved.comandoId, comanda.id);
  assert.equal(retoma.body.data.saved.idempotent, true);
  assert.equal(agendamento.status, 'concluido');
  assert.equal(db.caixa_movimentos.filter(m => m.comando_id === comanda.id).length, 1);
});

test('respeita comprovante histórico com ID aleatório, inclusive grafia antiga do vínculo', async () => {
  const agendamento = novoAgendamento();
  const pedido = { ...linked, idempotencyKey: randomUUID(), agendamentoId: agendamento.id };
  const id = randomUUID();
  db.comandos.push({ id, empresa_id: E, actor_id: U, idempotency_key: pedido.idempotencyKey, status: 'fechado',
    snapshot: { request: { raw: { ...pedido, agendamentoId: ` ${agendamento.id.toUpperCase()} ` } }, preview: originalPreview } });

  // Recibo pré-046 já alcançado pela carga histórica da migration.
  db.checkout_agendamentos_046.push({ empresa_id: E, agendamento_id: agendamento.id, comando_id: id, unidade_id: agendamento.unidade_id ?? null });
  const outro = await post({ ...pedido, idempotencyKey: randomUUID() }, 'h.other.s');
  assert.equal(outro.status, 409);
  assert.equal(outro.body.error.code, 'AGENDAMENTO_COMANDA_JA_FECHADA');
  assert.equal(agendamento.status, 'confirmado');
  assert.equal((await post(pedido, 'h.b.s')).status, 404);
  const anterior = await post(pedido);
  assert.equal(anterior.status, 201);
  assert.equal(anterior.body.data.saved.comandoId, id);
  assert.equal(agendamento.status, 'concluido');
});

test('agendamento já finalizado sem comprovante de vínculo exige conferência e avulsa respeita a reserva do UUID', async () => {
  const finalizado = novoAgendamento('fechado');
  const ativo = novoAgendamento();
  const antes = db.comandos.length;
  const finalizadoPedido = { ...linked, idempotencyKey: randomUUID(), agendamentoId: finalizado.id };
  const finalizadoResposta = await post(finalizadoPedido);
  assert.equal(finalizadoResposta.status, 409);
  assert.equal(finalizadoResposta.body.error.code, 'AGENDAMENTO_COMANDA_JA_FECHADA');
  assert.equal(finalizadoResposta.body.error.details, null);

  const avulso = { ...linked, idempotencyKey: randomUUID(), agendamentoId: null };
  const reservado = await post({ ...avulso, id: comandoIdDoAgendamento(E, ativo.id) });
  assert.equal(reservado.status, 422);
  assert.equal(reservado.body.error.code, 'FORBIDDEN_FIELD');
  assert.equal(db.comandos.length, antes);
  const id = randomUUID();
  const aceito = await post({ ...avulso, id });
  assert.equal(aceito.status, 201);
  assert.equal(aceito.body.data.saved.comandoId, id);
  assert.equal(ativo.status, 'confirmado');
});

test('mudança de taxa com mesmo total exige nova revisão antes de gravar', async () => {
  const pedido = { ...linked, agendamentoId: undefined, idempotencyKey: randomUUID() };
  const forma = db.formas_pagamento[0];
  const taxaOriginal = forma.taxa_fixa_centavos;
  const tamanho = db.comandos.length;
  try {
    const anterior = await post(pedido, 'h.a.s', 'preview');
    assert.equal(anterior.status, 200);
    const revisao = anterior.body.data.revisaoFinanceira;
    assert.match(revisao, /^[0-9a-f]{64}$/);
    forma.taxa_fixa_centavos = 50;
    const vencido = await post({ ...pedido, revisaoFinanceira: revisao });
    assert.equal(vencido.body.error.code, 'CHECKOUT_REVISAO_ALTERADA');
    assert.equal(db.comandos.length, tamanho);
    const atual = await post(pedido, 'h.a.s', 'preview');
    assert.notEqual(atual.body.data.revisaoFinanceira, revisao);
    const aceito = await post({ ...pedido, revisaoFinanceira: atual.body.data.revisaoFinanceira });
    assert.equal(aceito.status, 201, JSON.stringify(aceito.body));
  } finally { forma.taxa_fixa_centavos = taxaOriginal; }
});

test('cliente alterado na agenda exige reabrir o atendimento antes do fechamento', async () => {
  const ag = novoAgendamento();
  const anterior = randomUUID();
  ag.cliente_id = randomUUID();
  const pedido = { ...linked, agendamentoId: ag.id, clienteId: anterior, idempotencyKey: randomUUID() };
  const total = db.comandos.length;
  assert.equal((await post(pedido)).body.error.code, 'AGENDAMENTO_CLIENTE_ALTERADO');
  assert.equal(db.comandos.length, total);
});

test('só a revisão efetivamente fechada confirma a venda e repara a agenda na retomada', async () => {
  const ag = novoAgendamento();
  const pedido = { ...linked, agendamentoId: ag.id, idempotencyKey: randomUUID() };
  const forma = db.formas_pagamento[0];
  const taxaOriginal = forma.taxa_fixa_centavos;
  const reconciliar = SupabaseRepository.prototype.atualizarStatusAgendamentoSe;
  try {
    const primeira = await post(pedido, 'h.a.s', 'preview');
    assert.equal(primeira.status, 200);
    forma.taxa_fixa_centavos = taxaOriginal + 25;
    const segunda = await post(pedido, 'h.a.s', 'preview');
    assert.equal(segunda.status, 200);
    assert.notEqual(primeira.body.data.revisaoFinanceira, segunda.body.data.revisaoFinanceira);
    const autorizado = { ...pedido, revisaoFinanceira: segunda.body.data.revisaoFinanceira };
    SupabaseRepository.prototype.atualizarStatusAgendamentoSe = async () => null;
    const venda = await post(autorizado);
    assert.equal(venda.status, 201);
    assert.equal(venda.body.data.vinculoAgenda.aplicado, false);
    SupabaseRepository.prototype.atualizarStatusAgendamentoSe = reconciliar;
    for (const outra of [{ ...pedido, revisaoFinanceira: primeira.body.data.revisaoFinanceira }, pedido]) {
      const resposta = await post(outra);
      assert.equal(resposta.status, 409);
      assert.equal(resposta.body.error.code, 'IDEMPOTENCY_MISMATCH');
      assert.equal(ag.status, 'confirmado');
    }
    forma.taxa_fixa_centavos = taxaOriginal;
    const retomada = await post(autorizado);
    assert.equal(retomada.status, 201);
    assert.equal(retomada.body.data.saved.comandoId, venda.body.data.saved.comandoId);
    assert.deepEqual(retomada.body.data.preview, venda.body.data.preview);
    assert.equal(ag.status, 'concluido');
    assert.equal(db.caixa_movimentos.filter(m => m.comando_id === venda.body.data.saved.comandoId).length, 1);
    assert.equal(db.agendamento_eventos.filter(e => e.agendamento_id === ag.id).length, 1);
  } finally {
    SupabaseRepository.prototype.atualizarStatusAgendamentoSe = reconciliar;
    forma.taxa_fixa_centavos = taxaOriginal;
  }
});

test('reconstrói revisão antiga sem plano a partir do comprovante, mesmo após reordenação JSONB', async () => {
  const ag = novoAgendamento();
  const pedido = { ...linked, agendamentoId: ag.id, idempotencyKey: randomUUID() };
  const simulacao = await post(pedido, 'h.a.s', 'preview');
  assert.equal(simulacao.status, 200);
  const { revisaoFinanceira, comparativoFormas, assinaturas, ...preview } = simulacao.body.data;
  const reordenado = JSON.parse(JSON.stringify(preview, (_chave, valor) => {
    if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return valor;
    return Object.fromEntries(Object.entries(valor).sort(([a], [b]) => a.localeCompare(b)));
  }));
  const comando = { id: randomUUID(), empresa_id: E, actor_id: U, idempotency_key: pedido.idempotencyKey,
    status: 'fechado', snapshot: { request: { raw: { ...pedido } }, preview: reordenado } };
  db.comandos.push(comando);
  const divergente = await post({ ...pedido, revisaoFinanceira: '0'.repeat(64) });
  assert.equal(divergente.status, 409);
  assert.equal(ag.status, 'confirmado');
  const confirmado = await post({ ...pedido, revisaoFinanceira });
  assert.equal(confirmado.status, 201, JSON.stringify(confirmado.body));
  assert.equal(confirmado.body.data.saved.comandoId, comando.id);
  assert.equal(ag.status, 'concluido');

  const comPlano = { ...pedido, agendamentoId: novoAgendamento().id, idempotencyKey: randomUUID(),
    itens: pedido.itens.map(item => ({ ...item, assinaturaId: randomUUID() })) };
  db.comandos.push({ ...comando, id: randomUUID(), idempotency_key: comPlano.idempotencyKey,
    snapshot: { request: { raw: comPlano }, preview: reordenado } });
  const semProva = await post({ ...comPlano, revisaoFinanceira });
  assert.equal(semProva.status, 409);
  assert.equal(semProva.body.error.code, 'IDEMPOTENCY_MISMATCH');
  assert.notEqual(semProva.body.error.details?.checkoutNotCommitted, true);
  assert.equal(db.agendamentos.find(a => a.id === comPlano.agendamentoId).status, 'confirmado');
});


test('reparo do comprovante exige venda, revisão, ator e escopo atuais; perda da resposta permite repetir só a agenda', async () => {
  const ag = novoAgendamento();
  const pedido = { ...linked, clienteId: null, idempotencyKey: randomUUID(), agendamentoId: ag.id };
  const token = 'h.prof.s';
  const previa = await post(pedido, token, 'preview');
  assert.equal(previa.status, 200);
  pedido.revisaoFinanceira = previa.body.data.revisaoFinanceira;
  const id = comandoIdDoAgendamento(E, ag.id);
  const rota = 'comandas/' + id + '/reconciliar-agenda';
  const reparar = (body = pedido, credencial = token) => post(body, credencial, rota);
  const comandosAntes = db.comandos.length;
  const caixaAntes = db.caixa_movimentos.length;
  const cas = SupabaseRepository.prototype.atualizarStatusAgendamentoSe;
  try {
    assert.equal((await reparar()).status, 409);
    assert.equal(db.comandos.length, comandosAntes);
    SupabaseRepository.prototype.atualizarStatusAgendamentoSe = async () => null;
    const salvo = await post(pedido, token);
    assert.equal(salvo.status, 201);
    assert.equal(salvo.body.data.vinculoAgenda.aplicado, false);
    assert.equal(salvo.body.data.saved.comandoId, id);
    assert.equal((await post(pedido, token, 'comandas/' + randomUUID() + '/reconciliar-agenda')).status, 409);
    assert.equal((await reparar({ ...pedido, revisaoFinanceira: 'outra' })).status, 409);
    assert.equal((await reparar(pedido, 'h.a.s')).status, 409);
    assert.equal((await reparar(pedido, 'h.b.s')).status, 409);
    assert.equal(ag.status, 'confirmado');
    // Mesmo status; a atribuição muda depois da leitura de escopo e antes do CAS.
    SupabaseRepository.prototype.atualizarStatusAgendamentoSe = function (...args) {
      ag.profissional_id = randomUUID();
      return cas.apply(this, args);
    };
    const corrida = await reparar();
    assert.equal(corrida.body.data.vinculoAgenda.aplicado, false);
    assert.equal(ag.status, 'confirmado');
    assert.equal((await reparar()).status, 403, 'a agenda passou para outro profissional');
    ag.profissional_id = PROF;
    ag.cliente_id = randomUUID();
    assert.equal((await reparar()).body.data.vinculoAgenda.motivo, 'AGENDAMENTO_CLIENTE_ALTERADO');
    const semCliente = { ...pedido };
    delete semCliente.clienteId;
    assert.equal((await reparar(semCliente)).body.data.vinculoAgenda.motivo, 'AGENDAMENTO_CLIENTE_ALTERADO');
    assert.equal(ag.status, 'confirmado');
    ag.cliente_id = null;
  } finally {
    SupabaseRepository.prototype.atualizarStatusAgendamentoSe = cas;
  }
  // O HTTP perde a resposta depois da atualização e do registro do evento.
  server.prependOnceListener('request', (_req, res) => {
    res.end = () => res.destroy();
  });
  await assert.rejects(reparar(), /fetch failed/);
  assert.equal(ag.status, 'concluido');
  const replay = await reparar();
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.saved.comandoId, id);
  assert.equal(replay.body.data.vinculoAgenda.jaConcluido, true);
  assert.equal(db.comandos.length, comandosAntes + 1);
  assert.equal(db.caixa_movimentos.length, caixaAntes + 1);
  assert.equal(db.agendamento_eventos.filter(e => e.agendamento_id === ag.id).length, 1);
});

test('comanda agrupada do dia: fecha e conclui todos os agendamentos do mesmo cliente, barra duplicação e valida cliente/dia/RBAC', async () => {
  const cli1 = randomUUID(), cli2 = randomUUID(), prof2 = randomUUID();
  db.profissionais.push({ id: prof2, empresa_id: E, nome: 'Outro Prof', ativo: true, comissao_padrao_pct: 40 });
  const a1 = { id: randomUUID(), empresa_id: E, cliente_id: cli1, profissional_id: PROF, servico_id: S, data: '2026-11-18', horario: '09:00:00', status: 'confirmado' };
  const a2 = { id: randomUUID(), empresa_id: E, cliente_id: cli1, profissional_id: prof2, servico_id: S, data: '2026-11-18', horario: '09:30:00', status: 'agendado' };
  const aOutroCli = { id: randomUUID(), empresa_id: E, cliente_id: cli2, profissional_id: PROF, servico_id: S, data: '2026-11-18', horario: '10:00:00', status: 'confirmado' };
  const aOutroDia = { id: randomUUID(), empresa_id: E, cliente_id: cli1, profissional_id: PROF, servico_id: S, data: '2026-11-19', horario: '09:00:00', status: 'confirmado' };
  db.agendamentos.push(a1, a2, aOutroCli, aOutroDia);

  const itensDois = [
    { tipo: 'servico', servicoId: S, profissionalId: PROF },
    { tipo: 'servico', servicoId: S, profissionalId: prof2 }
  ];
  const antes = db.comandos.length;

  // Controles negativos antes do fechamento
  const diffCli = await post({
    idempotencyKey: randomUUID(), clienteId: cli1, agendamentoIds: [a1.id, aOutroCli.id],
    itens: itensDois, payments: [{ formaCode: 'pix', valorCentavos: 2000 }]
  });
  assert.equal(diffCli.status, 409);
  assert.equal(diffCli.body.error.code, 'AGENDAMENTO_CLIENTE_ALTERADO');

  const diffDia = await post({
    idempotencyKey: randomUUID(), clienteId: cli1, agendamentoIds: [a1.id, aOutroDia.id],
    itens: itensDois, payments: [{ formaCode: 'pix', valorCentavos: 2000 }]
  });
  assert.equal(diffDia.status, 422);
  assert.equal(diffDia.body.error.code, 'AGENDAMENTOS_DIAS_DIFERENTES');

  const profTentandoColega = await post({
    idempotencyKey: randomUUID(), clienteId: cli1, agendamentoIds: [a1.id, a2.id],
    itens: itensDois, payments: [{ formaCode: 'pix', valorCentavos: 2000 }]
  }, 'h.prof.s');
  assert.equal(profTentandoColega.status, 403);
  assert.equal(db.comandos.length, antes);

  // Fechamento agrupado válido
  const chave = randomUUID();
  const fechado = await post({
    idempotencyKey: chave, clienteId: cli1, agendamentoId: a1.id, agendamentoIds: [a1.id, a2.id],
    itens: itensDois, payments: [{ formaCode: 'pix', valorCentavos: 2000 }]
  });
  assert.equal(fechado.status, 201, JSON.stringify(fechado.body));
  assert.equal(fechado.body.data.agendamentosConcluidos.length, 2);
  assert.equal(fechado.body.data.vinculoAgenda.aplicado, true);
  assert.equal(a1.status, 'concluido');
  assert.equal(a2.status, 'concluido');
  const cmd = db.comandos.find(c => c.id === fechado.body.data.saved.comandoId);
  assert.deepEqual(cmd.snapshot.request.raw.agendamentoIds, [a1.id, a2.id]);

  // Anti-duplicação: tentar fechar o 2º agendamento de novo (mesmo isolado) é recusado
  const dupSegundo = await post({
    idempotencyKey: randomUUID(), clienteId: cli1, agendamentoId: a2.id,
    itens: [{ tipo: 'servico', servicoId: S, profissionalId: prof2 }],
    payments: [{ formaCode: 'pix', valorCentavos: 1000 }]
  });
  assert.equal(dupSegundo.status, 409);
  assert.equal(dupSegundo.body.error.code, 'AGENDAMENTO_COMANDA_JA_FECHADA');
  assert.equal(db.comandos.length, antes + 1);
});


test('fechamento exige chave, forma ativa e cliente da empresa; recusa não grava nada', async () => {
  const cliente = randomUUID(), deOutraEmpresa = randomUUID();
  db.clientes.push({ id: cliente, empresa_id: E, nome: 'Cliente A' }, { id: deOutraEmpresa, empresa_id: B, nome: 'Cliente B' });
  const velha = { empresa_id: E, code: 'velha', label: 'Velha', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true };
  db.formas_pagamento.push(velha);
  const venda = extra => ({ idempotencyKey: randomUUID(), clienteId: cliente, itens: [{ tipo: 'servico', servicoId: S, profissionalId: PROF }],
    payments: [{ formaCode: 'pix', valorCentavos: 1000 }], ...extra });
  const comVelha = venda({ payments: [{ formaCode: 'velha', valorCentavos: 1000 }] });
  const fechada = await post(comVelha);
  assert.equal(fechada.status, 201, JSON.stringify(fechada.body));

  velha.ativo = false;
  const quantos = () => ['comandos', 'comando_itens', 'comando_pagamentos', 'caixa_movimentos'].map(t => db[t].length);
  const antes = quantos();
  const recusa = async (extra, action) => { const r = await post(venda(extra), 'h.a.s', action); return [r.status, r.body.error?.code]; };
  for (const chave of [undefined, null, '', '   ', 7, 'x'.repeat(201)]) {
    assert.deepEqual(await recusa({ idempotencyKey: chave }), [422, 'IDEMPOTENCY_KEY_REQUIRED'], String(chave));
  }
  for (const action of ['preview', 'close']) {
    assert.deepEqual(await recusa({ payments: [{ formaCode: 'velha', valorCentavos: 1000 }] }, action), [422, 'PAYMENT_METHOD_INACTIVE'], action);
    assert.deepEqual(await recusa({ clienteId: randomUUID() }, action), [404, 'CLIENT_NOT_FOUND'], action);
    assert.deepEqual(await recusa({ clienteId: deOutraEmpresa }, action), [404, 'CLIENT_NOT_FOUND'], action);
    assert.deepEqual(await recusa({ clienteId: '', cliente_id: deOutraEmpresa }, action), [404, 'CLIENT_NOT_FOUND'], action);
    assert.deepEqual(await recusa({ clienteId: 'nao-e-uuid' }, action), [422, 'INVALID_UUID'], action);
  }
  assert.deepEqual(quantos(), antes);

  assert.equal((await post(venda({ idempotencyKey: undefined }), 'h.a.s', 'preview')).status, 200, 'a prévia não grava: dispensa a chave');
  db.clientes.splice(db.clientes.findIndex(c => c.id === cliente), 1);
  const repetida = await post(comVelha);
  assert.deepEqual([repetida.status, repetida.body.data?.saved.comandoId], [201, fechada.body.data.saved.comandoId], 'forma desativada e cliente removido não derrubam a retomada');
  assert.equal((await post(venda({ clienteId: undefined }))).status, 201, 'venda sem cliente continua valendo');
});

test('D-152: comanda não fecha horário de dia futuro; hoje mais tarde e dia passado fecham; repetição responde igual', async t => {
  const relogio = require('../src/config/clock');
  t.after(() => relogio.definirRelogio(null));
  // 1/12 às 22h30 no salão, quando em UTC já é dia 2: o dia que vale é o do salão.
  relogio.definirRelogio(() => new Date('2026-12-02T01:30:00Z'));
  const cli = randomUUID();
  db.clientes.push({ id: cli, empresa_id: E, nome: 'Cliente D-152', ativo: true });
  const horario = (data, hora = '10:00:00') => {
    const ag = { id: randomUUID(), empresa_id: E, cliente_id: cli, profissional_id: PROF, servico_id: S, data, horario: hora, status: 'confirmado' };
    db.agendamentos.push(ag);
    return ag;
  };
  const pedir = (ags, action) => post({
    idempotencyKey: randomUUID(), clienteId: cli, agendamentoId: ags[0].id, ...(ags.length > 1 ? { agendamentoIds: ags.map(a => a.id) } : {}),
    itens: ags.map(() => ({ tipo: 'servico', servicoId: S, profissionalId: PROF })), payments: [{ formaCode: 'pix', valorCentavos: 1000 * ags.length }]
  }, 'h.a.s', action);
  const gravado = () => ['comandos', 'comando_itens', 'comando_pagamentos', 'caixa_movimentos', 'agendamento_eventos'].map(tab => db[tab].length);

  const amanha = horario('2026-12-02'), amanhaDepois = horario('2026-12-02', '11:00:00');
  const antes = gravado();
  for (const action of ['preview', 'close']) {
    for (const ags of [[amanha], [amanha, amanhaDepois]]) {
      const r = await pedir(ags, action);
      assert.deepEqual([r.status, r.body.error?.code], [409, 'AGENDAMENTO_FUTURO'], `${action} com ${ags.length}`);
      assert.match(r.body.error.message, /02\/12/);
      if (action === 'close') assert.equal(r.body.error.details.checkoutNotCommitted, true, 'recusa certa libera nova tentativa');
    }
  }
  assert.deepEqual(gravado(), antes, 'nada foi gravado');
  assert.deepEqual([amanha.status, amanhaDepois.status], ['confirmado', 'confirmado']);

  const maisTarde = horario('2026-12-01', '23:30:00'), ontem = horario('2026-11-30');
  for (const ag of [maisTarde, ontem]) {
    const r = await pedir([ag]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(ag.status, 'concluido');
  }

  // Comanda gravada antes da regra: a repetição devolve o mesmo comprovante, sem gravar de novo.
  const antiga = { idempotencyKey: randomUUID(), clienteId: cli, agendamentoId: amanha.id, itens: [{ tipo: 'servico', servicoId: S, profissionalId: PROF }], payments: [{ formaCode: 'pix', valorCentavos: 1000 }] };
  relogio.definirRelogio(() => new Date('2026-12-02T12:00:00Z'));
  const fechada = await post(antiga);
  assert.equal(fechada.status, 201, JSON.stringify(fechada.body));
  relogio.definirRelogio(() => new Date('2026-12-02T01:30:00Z'));
  const depois = gravado();
  const repetida = await post(antiga);
  assert.deepEqual([repetida.status, repetida.body.data?.saved.comandoId, repetida.body.data?.saved.idempotent], [201, fechada.body.data.saved.comandoId, true]);
  assert.deepEqual(gravado(), depois);
});
