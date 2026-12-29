const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const raiz = resolve(__dirname, '../..');
const journalUrl = pathToFileURL(resolve(raiz, 'js/checkout-pending.js')).href;
const rascunhoUrl = pathToFileURL(resolve(raiz, 'js/checkout-rascunho.js')).href;
const numberMaskUrl = pathToFileURL(resolve(raiz, 'js/components/number-mask.js')).href;
const checkoutSource = readFileSync(resolve(raiz, 'js/ui/checkout.js'), 'utf8');
const sessao = { principal: 'user', user_id: 'prof-a', empresa_id: 'salao-a' };
const comanda = {
  idempotencyKey: 'tentativa-01',
  clienteId: 'cliente-1',
  clienteNome: 'Nome a excluir',
  access_token: 'token a excluir',
  itens: [
    { tipo: 'servico', servicoId: 'serv-1', profissionalId: 'prof-1', assinaturaId: 'plano-1', planoTexto: 'nome do plano a excluir' },
    { tipo: 'produto', produtoId: 'prod-1', quantidade: 2 }
  ],
  payments: [{ formaCode: 'pix', valorCentavos: 4000, telefone: 'telefone a excluir' }],
  gorjetaCentavos: 500,
  agendamentoId: 'agenda-1'
};

function armazenamentoEmMemoria() {
  const valores = new Map();
  let fila = Promise.resolve();
  // Mesmo contrato de `transacionar`: uma chave, ou uma lista decidida numa transação só.
  const transacao = (chave, gravar, decidir) => {
    const acao = fila.then(() => {
      const varias = Array.isArray(chave);
      const lidos = [].concat(chave).map(c => valores.get(c));
      const { retorno, registro, registros = [registro] } = decidir(varias ? lidos : lidos[0]);
      [].concat(chave).forEach((c, i) => {
        if (registros[i] === null) valores.delete(c);
        else if (registros[i] !== undefined) valores.set(c, registros[i]);
      });
      return retorno;
    });
    fila = acao.catch(() => {});
    return acao;
  };
  return { valores, transacao };
}

test('duas abas disputam uma pendência e contas/empresas diferentes ficam isoladas', async () => {
  const a = await import(journalUrl + '?aba=a');
  const b = await import(journalUrl + '?aba=b');
  const armazenamento = armazenamentoEmMemoria();
  const primeira = a.criarRegistroDeFechamentos(armazenamento.transacao);
  const segunda = b.criarRegistroDeFechamentos(armazenamento.transacao);
  const outroPedido = { ...comanda, idempotencyKey: 'tentativa-02' };
  const [salvou, encontrou] = await Promise.all([primeira.iniciar(sessao, comanda), segunda.iniciar(sessao, outroPedido)]);
  assert.equal(salvou.iniciou, true);
  assert.equal(encontrou.iniciou, false);
  assert.deepEqual(encontrou.payload, salvou.payload);
  const gravado = armazenamento.valores.get('checkout:prof-a:salao-a');
  assert.doesNotMatch(gravado, /excluir|access_token|clienteNome|telefone|planoTexto/);
  assert.equal(await segunda.ler({ ...sessao, user_id: 'prof-b' }), null);
  assert.equal(await segunda.ler({ ...sessao, empresa_id: 'salao-b' }), null);
  await primeira.confirmar(sessao, outroPedido);
  assert.equal(await segunda.ler(sessao).then(x => x.idempotencyKey), 'tentativa-01');
  await primeira.confirmar(sessao, salvou.payload);
  assert.equal(await segunda.ler(sessao), null);
});

test('recusas simultâneas liberam só após todas as tentativas, e cada tentativa conta uma vez', async () => {
  const { criarRegistroDeFechamentos } = await import(journalUrl);
  const { transacao } = armazenamentoEmMemoria();
  const abaA = criarRegistroDeFechamentos(transacao);
  const abaB = criarRegistroDeFechamentos(transacao);
  const a = await abaA.iniciar(sessao, comanda);
  const b = await abaB.iniciar(sessao, a.payload, true);
  assert.equal(b.iniciou, true);
  assert.equal(await b.recusar(), false);
  assert.equal(await b.recusar(), false, 'repetir a classificação não consome o envio da outra aba');
  assert.equal((await abaA.ler(sessao)).idempotencyKey, comanda.idempotencyKey);
  assert.equal(await a.recusar(), true);
  assert.equal(await abaB.ler(sessao), null);

  const antiga = await abaA.iniciar(sessao, comanda);
  await abaB.confirmar(sessao, antiga.payload);
  await abaB.iniciar(sessao, comanda);
  assert.equal(await antiga.recusar(), false, 'resposta de um registro anterior não altera o sucessor');
  assert.equal((await abaB.ler(sessao)).idempotencyKey, comanda.idempotencyKey);
});

function criaTela() {
  const elementos = new Map();
  function elemento() {
    const classes = new Set(['hidden']);
    const listeners = new Map();
    return {
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle: (c, sim) => (sim ? classes.add(c) : classes.delete(c))
      },
      before: node => elementos.set(node.id, node),
      setAttribute() {},
      querySelectorAll: () => [],
      addEventListener: (nome, callback) => listeners.set(nome, callback),
      click: event => listeners.get('click')?.(event),
      input: () => listeners.get('input')?.(),
      dataset: {}
    };
  }
  const document = {
    getElementById(id) {
      if (!elementos.has(id)) elementos.set(id, elemento());
      return elementos.get(id);
    },
    createElement: elemento,
    querySelector: () => null
  };
  return document;
}

// Compila checkout.js uma vez por conjunto de dependências; cada tela é uma instância com estado próprio.
const fabricas = new Map();
function instanciarCheckout(fixture) {
  const deps = Object.keys(fixture);
  const id = deps.join();
  if (!fabricas.has(id)) {
    const exportadas = [...checkoutSource.matchAll(/^export (?:async )?function (\w+)/gm)].map(m => m[1]);
    const corpo = checkoutSource.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
    fabricas.set(id, new Function(...deps, `'use strict';\n${corpo}\nreturn {${exportadas.join()}};`));
  }
  return fabricas.get(id)(...deps.map(d => fixture[d]));
}

const previewDe = (payload, revisaoFinanceira = 'revisao-1') => ({
  revisaoFinanceira,
  totals: { totalRecebidoCentavos: payload.payments.reduce((soma, p) => soma + p.valorCentavos, 0) }
});

async function montarCheckout(contexto, storage, enviar, opcoes = {}) {
  const { unmaskToCents } = await import(numberMaskUrl);
  const { criarRegistroDeFechamentos, dadosDoFechamento } = await import(journalUrl);
  const { criarRegistroDeRascunhos, novoRascunho } = await import(rascunhoUrl);
  const document = criaTela();
  const campo = (value = null) => ({
    getValue: () => value,
    setValue: novo => { value = novo; }
  });
  const state = {
    session: contexto,
    currentPayload: null,
    comandaItens: opcoes.vazia ? [] : [{ tipo: 'servico', servicoId: 'serv-1', profissionalId: 'prof-1' }],
    catalog: {
      clientes: [{ id: 'cliente-1', nome: 'Joana' }, { id: 'cliente-2', nome: 'Maria' }],
      profissionais: [{ id: 'prof-1', nome: 'Ana' }, { id: 'prof-2', nome: 'Bruno' }],
      servicos: [{ id: 'serv-1', nome: 'Corte', valor_centavos: 1000 }],
      produtos: [{ id: 'prod-1', nome: 'Pomada', preco_venda_centavos: 500 }],
      formas_pagamento: [{ code: 'pix', label: 'Pix' }, { code: 'dinheiro', label: 'Dinheiro' }]
    },
    tip: 0,
    splitEnabled: false,
    splits: [{ id: 's1', method: '', amount: '' }],
    fuzzyServico: campo(),
    fuzzyProduto: campo(),
    fuzzyProfissional: campo(),
    fuzzyCliente: campo(),
    fuzzyForma: campo(opcoes.vazia ? null : 'pix')
  };
  let ativa = { instance: 'sessao-' + contexto.user_id, empresa_id: contexto.empresa_id };
  const chamadas = [];
  const avisos = [];
  opcoes.catalogo?.(state.catalog);
  let chaves = 0;
  const fixture = {
    document, state, chamadas, avisos,
    stateBus: new EventTarget(),
    sessionIdentity: s => s?.instance,
    getSession: () => ativa,
    onAuthContextChanged: fn => { fixture.limpar = fn; },
    podeFecharAtendimento: () => true,
    sessionPode: codigo => codigo === 'assinatura:ver' && Boolean(opcoes.cobertura),
    genIdempotencyKey: () => 'nova-chave-' + (++chaves),
    findAgendaItemById: () => null,
    formatDDMM: value => value,
    window: { confirm: opcoes.confirmar || (() => true) },
    centsToBRL: value => String(value),
    unmaskToCents,
    escapeHtml: String,
    clearBanner() {},
    showBanner: (...args) => avisos.push(args),
    criarRegistroDeFechamentos: () => criarRegistroDeFechamentos(storage),
    dadosDoFechamento,
    transacionar: null,
    novoRascunho,
    // Sem `rascunhos`, cada tela tem o próprio armazenamento: os casos antigos medem só a pendência.
    criarRegistroDeRascunhos: () => criarRegistroDeRascunhos(opcoes.rascunhos || armazenamentoEmMemoria().transacao),
    api: async (rota, opcoes) => {
      chamadas.push({ rota, opcoes });
      if (rota === '/checkout/close') return enviar(opcoes.body);
      if (rota.endsWith('/reconciliar-agenda')) return fixture.reparar(rota, opcoes);
      if (rota === '/checkout/preview') return (fixture.preview || previewDe)(opcoes.body);
      if (rota.startsWith('/assinaturas/cobertura?')) return fixture.cobertura(rota);
      return { servicos: [], produtos: [] };
    }
  };
  Object.assign(fixture, opcoes.extras);
  fixture.preview = opcoes.preview;
  fixture.cobertura = opcoes.cobertura;
  // Troca apenas dependências de ambiente e transporte. A UI e o journal são módulos reais.
  fixture.mod = instanciarCheckout(fixture);
  fixture.mod.initCheckout();
  fixture.sair = () => {
    state.session = null;
    ativa = null;
    fixture.limpar();
  };
  return fixture;
}

test('logout após aceite, reabertura e retomada explícita reenviam o mesmo corpo sem segunda comanda', async () => {
  const armazenamento = armazenamentoEmMemoria();
  const liquidacoes = new Map();
  let foiAceito;
  let perdeuResposta;
  const aceito = new Promise(resolve => { foiAceito = resolve; });
  const primeira = await montarCheckout(sessao, armazenamento.transacao, payload => {
    assert.ok(armazenamento.valores.size, 'a tentativa precisa estar gravada antes da chamada');
    liquidacoes.set(payload.idempotencyKey, payload);
    foiAceito(payload);
    return new Promise((_, reject) => { perdeuResposta = reject; });
  });
  await primeira.mod.simular();
  const primeiraResposta = primeira.mod.fechar();
  const original = await Promise.race([aceito, primeiraResposta.then(() => assert.fail('nenhum fechamento foi aceito com a pendência gravada'))]);
  primeira.sair();
  perdeuResposta(new Error('A sessão mudou antes de receber a resposta.'));
  await primeiraResposta;

  for (const outro of [{ ...sessao, user_id: 'prof-b' }, { ...sessao, empresa_id: 'salao-b' }]) {
    const outroContexto = await montarCheckout(outro, armazenamento.transacao, () => assert.fail('envio automático'));
    await outroContexto.mod.simular();
    assert.equal(outroContexto.document.getElementById('checkoutPendente').classList.contains('hidden'), true);
    assert.equal(outroContexto.chamadas.filter(c => c.rota === '/checkout/preview').length, 1);
  }

  const reaberta = await montarCheckout(sessao, armazenamento.transacao, payload => {
    assert.deepEqual(payload, original, 'nenhuma edição ou nova chave pode chegar ao servidor');
    assert.ok(liquidacoes.has(payload.idempotencyKey));
    return { saved: { comandoId: 'fechada-01', idempotent: true } };
  }, { vazia: true });
  await reaberta.mod.simular();
  assert.equal(reaberta.document.getElementById('checkoutPendente').classList.contains('hidden'), false);
  assert.equal(reaberta.chamadas.length, 0, 'simular só consulta o journal nesta etapa');
  reaberta.state.currentPayload = { ...comanda, idempotencyKey: 'duplicada' };
  await reaberta.mod.fechar();
  assert.equal(reaberta.chamadas.length, 0, 'fechar com uma comanda nova não sobrepõe a pendente');
  await reaberta.document.getElementById('btnRetomarFechamento').click();
  assert.equal(reaberta.chamadas.filter(c => c.rota === '/checkout/close').length, 1);
  assert.equal(reaberta.document.getElementById('resComandaId').textContent, 'fechada-01');
  assert.equal(liquidacoes.size, 1);
  assert.equal(armazenamento.valores.size, 0, 'a confirmação remove a pendência desta tentativa');
});

test('armazenamento sem gravação impede o POST de fechamento', async () => {
  const storage = armazenamentoEmMemoria();
  const fixture = await montarCheckout(sessao, (chave, gravar, decidir) => {
    if (gravar) throw new Error('QuotaExceeded');
    return storage.transacao(chave, gravar, decidir);
  }, () => assert.fail('POST sem journal durável'));
  await fixture.mod.simular();
  await fixture.mod.fechar();
  assert.equal(fixture.chamadas.filter(c => c.rota === '/checkout/close').length, 0);
  assert.match(fixture.avisos.at(-1)[0], /armazenamento/);
});

const estoqueInsuficiente = () => Object.assign(new Error('Estoque insuficiente.'), {
  status: 422, details: { checkoutNotCommitted: true }
});

test('recusa comprovada do primeiro envio libera o operador para corrigir e simular', async () => {
  const storage = armazenamentoEmMemoria();
  const fixture = await montarCheckout(sessao, storage.transacao, () => { throw estoqueInsuficiente(); });
  await fixture.mod.simular();
  await fixture.mod.fechar();
  assert.equal(storage.valores.size, 0);
  assert.equal(fixture.chamadas.find(c => c.rota === '/checkout/close').opcoes.retryOnAuth, false);
  assert.match(fixture.avisos.at(-1)[0], /Corrija a comanda/);
  assert.equal(fixture.document.getElementById('checkoutPendente').classList.contains('hidden'), true);
  await fixture.mod.simular();
  assert.equal(fixture.state.currentPayload.idempotencyKey, 'nova-chave-2');
});

test('recusa comprovada da retomada preserva o primeiro envio incerto', async () => {
  const storage = armazenamentoEmMemoria();
  const primeira = await montarCheckout(sessao, storage.transacao, () => { throw new Error('Sem resposta do servidor.'); });
  await primeira.mod.simular();
  const chave = primeira.state.currentPayload.idempotencyKey;
  await primeira.mod.fechar();
  primeira.sair();

  let tentativas = 0;
  const reaberta = await montarCheckout(sessao, storage.transacao, payload => {
    assert.equal(payload.idempotencyKey, chave);
    if (++tentativas === 1) throw estoqueInsuficiente();
    return { saved: { comandoId: 'fechada-01', idempotent: true } };
  });
  await reaberta.mod.simular();
  await reaberta.document.getElementById('btnRetomarFechamento').click();
  assert.equal(storage.valores.size, 1);
  assert.equal(reaberta.document.getElementById('checkoutPendente').classList.contains('hidden'), false);
  await reaberta.document.getElementById('btnRetomarFechamento').click();
  assert.equal(storage.valores.size, 0);
});

test('comprovante permite reparar a agenda pela mesma intenção e mantém o caixa confirmado durante falhas', async () => {
  const storage = armazenamentoEmMemoria();
  const salvo = { saved: { comandoId: 'comanda-registrada', status: 'fechado' } };
  const pendente = { ...salvo, vinculoAgenda: { aplicado: false, motivo: 'FALHA_ATUALIZACAO' } };
  const fixture = await montarCheckout(sessao, storage.transacao, () => pendente);
  fixture.state.agendamentoIdParaCheckout = 'agenda-1';
  await fixture.mod.simular();
  await fixture.mod.fechar();
  const post = fixture.chamadas.find(c => c.rota === '/checkout/close');
  const btn = fixture.document.getElementById('btnRepararVinculo');
  const status = fixture.document.getElementById('resVinculoAgenda');
  assert.equal(fixture.document.getElementById('resComandaId').textContent, 'comanda-registrada');
  assert.equal(btn.classList.contains('hidden'), false);
  assert.equal(fixture.document.getElementById('cardResultado').classList.contains('hidden'), false);
  assert.match(fixture.avisos.at(-1)[0], /conclusão do agendamento ficou pendente/);
  assert.equal(storage.valores.size, 0);
  assert.match(status.textContent, /pendente/);
  let vezes = 0;
  const resposta = adiar();
  fixture.reparar = (rota, opcoes) => {
    assert.equal(rota, '/checkout/comandas/comanda-registrada/reconciliar-agenda');
    assert.deepEqual(opcoes.body, post.opcoes.body);
    assert.equal(opcoes.retryOnAuth, false);
    vezes++;
    if (vezes === 1) throw Error('sem rede');
    if (vezes === 2) return pendente;
    return resposta.promise;
  };
  await btn.click();
  assert.match(status.textContent, /Não foi possível confirmar/);
  assert.equal(btn.disabled, false);
  await btn.click();
  assert.match(status.textContent, /continua pendente/);
  const tentativa = btn.click();
  await btn.click();
  assert.equal(vezes, 3);
  resposta.resolve({ ...salvo, vinculoAgenda: { aplicado: true } });
  await tentativa;
  assert.match(status.textContent, /Agendamento concluído/);
  assert.equal(btn.classList.contains('hidden'), true);
  await btn.click();
  await fixture.mod.fechar();
  await fixture.document.getElementById('btnRetomarFechamento').click();
  assert.equal(storage.valores.size, 0);
  assert.equal(fixture.chamadas.filter(c => c.rota === '/checkout/close').length, 1);
  assert.equal(vezes, 3);
});

test('resposta tardia do reparo não altera o rascunho seguinte nem bloqueia nova simulação', async () => {
  const storage = armazenamentoEmMemoria();
  const salvo = { saved: { comandoId: 'comanda-anterior' }, vinculoAgenda: { aplicado: false } };
  const fixture = await montarCheckout(sessao, storage.transacao, () => salvo);
  fixture.state.agendamentoIdParaCheckout = 'agenda-1';
  await fixture.mod.simular();
  await fixture.mod.fechar();
  const resposta = adiar();
  fixture.reparar = () => resposta.promise;
  const btn = fixture.document.getElementById('btnRepararVinculo');
  const reparo = btn.click();
  await fixture.mod.prefillCheckoutFromAgendamento(agendaB);
  fixture.state.fuzzyForma.setValue('pix');
  await fixture.mod.simular();
  resposta.resolve({ ...salvo, vinculoAgenda: { aplicado: true } });
  await reparo;
  assert.equal(fixture.state.currentPayload.agendamentoId, agendaB.id);
  assert.equal(fixture.document.getElementById('btnFechar').disabled, false);
  assert.equal(fixture.document.getElementById('cardResultado').classList.contains('hidden'), true);
  await btn.click();
  assert.equal(fixture.chamadas.filter(c => c.rota.endsWith('/reconciliar-agenda')).length, 1);
});

function adiar() {
  let resolve;
  const promise = new Promise(f => { resolve = f; });
  return { resolve, promise };
}

const agendaA = { id: 'agenda-1', cliente_id: 'cliente-1', servico_id: 'serv-1', profissional_id: 'prof-1', data: '2026-11-25', horario: '10:00' };
const agendaB = { ...agendaA, id: 'agenda-2', cliente_id: 'cliente-2', profissional_id: 'prof-2', horario: '11:00' };
const visivel = (fixture, id) => !fixture.document.getElementById(id).classList.contains('hidden');
const chamadasClose = fixture => fixture.chamadas.filter(c => c.rota === '/checkout/close');

test('resposta antiga do preview não revalida o resumo após alterar forma e gorjeta', async () => {
  const storage = armazenamentoEmMemoria();
  const chegou = adiar();
  const antiga = adiar();
  let pedidos = 0;
  const fixture = await montarCheckout(sessao, storage.transacao, () => assert.fail('o resumo antigo não pode fechar'), {
    preview(payload) {
      if (++pedidos === 1) {
        chegou.resolve(payload);
        return antiga.promise;
      }
      return previewDe(payload, 'revisao-2');
    }
  });
  const simularPrimeira = fixture.mod.simular();
  const corpoAntigo = await chegou.promise;
  fixture.state.fuzzyForma.setValue('dinheiro');
  fixture.document.getElementById('coForma').input();
  fixture.mod.incrementTip();
  await fixture.mod.simular();
  antiga.resolve(previewDe(corpoAntigo));
  await simularPrimeira;
  assert.equal(fixture.document.getElementById('pvRecebido').textContent, '1100');
  assert.deepEqual(fixture.state.currentPayload.payments, [{ formaCode: 'dinheiro', valorCentavos: 1100 }]);
  assert.equal(fixture.state.currentPayload.revisaoFinanceira, 'revisao-2');
  fixture.state.fuzzyProduto.setValue('prod-1');
  fixture.document.getElementById('coProduto').input();
  assert.equal(visivel(fixture, 'cardPreview'), false);
  await fixture.mod.fechar();
  assert.equal(chamadasClose(fixture).length, 0);
});

test('protege edição no retorno ao mesmo atendimento e isola dados quando confirma a troca', async () => {
  const storage = armazenamentoEmMemoria();
  let autorizaTroca = false;
  let confirmacoes = 0;
  const fixture = await montarCheckout(sessao, storage.transacao, () => assert.fail('nenhuma tentativa de fechamento'), {
    vazia: true,
    confirmar() { confirmacoes++; return autorizaTroca; }
  });
  await fixture.mod.prefillCheckoutFromAgendamento(agendaA);
  fixture.document.getElementById('btnAddItem').click();
  fixture.state.comandaItens[0].assinaturaId = 'plano-a';
  fixture.state.fuzzyForma.setValue('pix');
  fixture.mod.incrementTip();
  fixture.mod.toggleSplitPayment();
  fixture.state.splits[0].amount = 'R$ 2,00';

  await fixture.mod.prefillCheckoutFromAgendamento(agendaA);
  assert.equal(confirmacoes, 0);
  assert.equal(fixture.state.comandaItens.length, 1);
  await fixture.mod.prefillCheckoutFromAgendamento(agendaB);
  assert.equal(confirmacoes, 1);
  assert.equal(fixture.state.agendamentoIdParaCheckout, 'agenda-1');
  assert.equal(fixture.state.comandaItens[0].assinaturaId, 'plano-a');
  assert.equal(fixture.state.tip, 100);

  autorizaTroca = true;
  await fixture.mod.prefillCheckoutFromAgendamento(agendaB);
  assert.equal(fixture.state.fuzzyCliente.getValue(), 'cliente-2');
  assert.equal(fixture.state.fuzzyProfissional.getValue(), 'prof-2');
  assert.equal(fixture.state.agendamentoIdParaCheckout, 'agenda-2');
  assert.deepEqual(JSON.parse(JSON.stringify(fixture.state.comandaItens)), [{ tipo: 'servico', servicoId: 'serv-1', profissionalId: 'prof-2' }]);
  assert.equal(fixture.state.tip, 0);
  assert.equal(fixture.state.splitEnabled, false);
  assert.deepEqual(fixture.state.splits, [{ id: 's1', method: '', amount: '' }]);
  assert.equal(fixture.state.fuzzyForma.getValue(), null);
});

test('consulta de plano que começou para A não altera B nem dispara preview tardio', async () => {
  const storage = armazenamentoEmMemoria();
  const chegou = adiar();
  const cobertura = adiar();
  const fixture = await montarCheckout(sessao, storage.transacao, () => assert.fail('nenhuma tentativa de fechamento'), {
    vazia: true,
    cobertura(rota) { chegou.resolve(rota); return cobertura.promise; }
  });
  await fixture.mod.prefillCheckoutFromAgendamento(agendaA);
  fixture.state.fuzzyForma.setValue('pix');
  const aguardandoA = fixture.mod.simular();
  const params = new URL(await chegou.promise, 'https://teste.local').searchParams;
  assert.equal(params.get('clienteId'), 'cliente-1');
  assert.equal(params.get('data'), agendaA.data, 'usa o dia do atendimento mesmo fora da semana da agenda');
  assert.equal(params.get('horario'), agendaA.horario);
  await fixture.mod.prefillCheckoutFromAgendamento(agendaB);
  cobertura.resolve({ melhor: {
    assinaturaId: 'plano-a', situacaoUso: 'coberto', planoNome: 'Plano A', cobrarCentavos: 0
  } });
  await aguardandoA;
  assert.equal(fixture.chamadas.filter(c => c.rota === '/checkout/preview').length, 0);
  assert.equal(fixture.state.fuzzyCliente.getValue(), 'cliente-2');
  assert.deepEqual(JSON.parse(JSON.stringify(fixture.state.comandaItens)), [{ tipo: 'servico', servicoId: 'serv-1', profissionalId: 'prof-2' }]);
  assert.equal(fixture.state.currentPayload, null);
  assert.equal(visivel(fixture, 'coPlanoAviso'), false);
});

test('subtotal e primeiro pedido de preview usam o preço específico do profissional', async () => {
  const storage = armazenamentoEmMemoria();
  const fixture = await montarCheckout(sessao, storage.transacao, () => assert.fail('só simula'), {
    preview(payload) {
      assert.equal(payload.payments[0].valorCentavos, 1800);
      assert.equal('precoCentavos' in payload.itens[0], false);
      return previewDe(payload);
    }
  });
  fixture.state.catalog.profissionais[0].overrides = '{"serv-1":{"valor_centavos":1800}}';
  fixture.mod.renderComandaItens();
  assert.equal(fixture.document.getElementById('coItensSubtotal').dataset.subtotal, '1800');
  await fixture.mod.simular();
  assert.equal(fixture.chamadas.filter(c => c.rota === '/checkout/preview').length, 1);
  assert.equal(visivel(fixture, 'cardPreview'), true);
  assert.equal(fixture.document.getElementById('pvFormas').textContent, 'Pix · 1800');
});

test('fechamento transmite a intenção revisada e a resposta anterior preserva outro atendimento', async () => {
  const storage = armazenamentoEmMemoria();
  const começou = adiar();
  const resposta = adiar();
  const fixture = await montarCheckout(sessao, storage.transacao, payload => {
    começou.resolve(payload);
    return resposta.promise;
  }, { vazia: true });
  await fixture.mod.prefillCheckoutFromAgendamento(agendaA);
  fixture.state.fuzzyForma.setValue('pix');
  await fixture.mod.simular();
  const revisada = fixture.state.currentPayload;
  const fechamento = fixture.mod.fechar();
  const enviada = await começou.promise;

  await fixture.mod.prefillCheckoutFromAgendamento(agendaB);
  fixture.document.getElementById('btnAddItem').click();
  fixture.state.fuzzyForma.setValue('dinheiro');
  fixture.mod.incrementTip();
  resposta.resolve({ saved: { comandoId: 'comanda-a' } });
  await fechamento;
  assert.equal(fixture.state.agendamentoIdParaCheckout, 'agenda-2');
  assert.equal(fixture.state.fuzzyCliente.getValue(), 'cliente-2');
  assert.equal(fixture.state.comandaItens[0].profissionalId, 'prof-2');
  assert.equal(fixture.state.tip, 100);
  assert.equal(fixture.state.fuzzyForma.getValue(), 'dinheiro');
  assert.equal(visivel(fixture, 'cardResultado'), false);
  assert.deepEqual(enviada, revisada);
  assert.equal(enviada.revisaoFinanceira, 'revisao-1');
  assert.equal(enviada.agendamentoId, 'agenda-1');
  assert.equal(chamadasClose(fixture).length, 1);
  assert.equal(storage.valores.size, 0);
});

test('recusa de revisão financeira desabilita o fechamento até exibir um novo resumo', async () => {
  const storage = armazenamentoEmMemoria();
  const fixture = await montarCheckout(sessao, storage.transacao, () => {
    throw Object.assign(new Error('O cálculo da comanda mudou.'), {
      status: 409, code: 'CHECKOUT_REVISAO_ALTERADA', details: { checkoutNotCommitted: true }
    });
  });
  await fixture.mod.simular();
  await fixture.mod.fechar();
  assert.equal(storage.valores.size, 0);
  assert.equal(visivel(fixture, 'cardPreview'), false);
  assert.equal(fixture.document.getElementById('btnFechar').disabled, true);
  await fixture.mod.fechar();
  assert.equal(chamadasClose(fixture).length, 1);
  await fixture.mod.simular();
  assert.equal(fixture.document.getElementById('btnFechar').disabled, false);
});

test('ao reconciliar o total do servidor, conserva cada valor fixo do pagamento dividido', async () => {
  const storage = armazenamentoEmMemoria();
  const valores = [];
  const fixture = await montarCheckout(sessao, storage.transacao, () => assert.fail('só simula'), {
    preview(payload) {
      // Captura os valores transmitidos, mesmo quando o cliente prepara nova tentativa.
      valores.push(payload.payments.map(p => p.valorCentavos));
      if (valores.length === 1) {
        throw Object.assign(new Error('Pagamento inconsistente'), {
          code: 'PAYMENT_TOTAL_MISMATCH', details: { expectedTotal: 1200 }
        });
      }
      return previewDe(payload);
    }
  });
  fixture.mod.toggleSplitPayment();
  fixture.state.splits[0].amount = 'R$ 3,00';
  fixture.state.splits[1].method = 'dinheiro';
  await fixture.mod.simular();
  assert.deepEqual(valores, [[300, 700], [300, 900]]);
  assert.equal(fixture.document.getElementById('pvFormas').textContent, 'Pix · 300 | Dinheiro · 900');
  fixture.state.splits[0].amount = 'R$ 4,00';
  fixture.mod.onCheckoutFieldChanged('forma');
  await fixture.mod.simular();
  assert.deepEqual(valores.at(-1), [400, 800], 'a base confirmada se mantém quando só muda o pagamento');
});

test('falha na cobertura bloqueia a cobrança, com nova consulta e opção explícita de não usar plano conhecido', async () => {
  const storage = armazenamentoEmMemoria();
  let falha = true;
  let consultas = 0;
  const fixture = await montarCheckout(sessao, storage.transacao, () => assert.fail('ninguém confirmou o fechamento'), {
    vazia: true,
    cobertura() {
      consultas++;
      if (falha) throw new Error('Conexão indisponível');
      return { melhor: { assinaturaId: 'plano-a', situacaoUso: 'coberto', planoNome: 'Plano A', cobrarCentavos: 0 } };
    }
  });
  await fixture.mod.prefillCheckoutFromAgendamento(agendaA);
  fixture.state.fuzzyForma.setValue('pix');
  await fixture.mod.simular();
  assert.equal(fixture.chamadas.filter(c => c.rota === '/checkout/preview').length, 0);
  assert.equal(fixture.state.comandaItens.length, 1);
  assert.equal(visivel(fixture, 'coPlanoAviso'), true);
  assert.match(fixture.document.getElementById('coPlanoAviso').textContent, /consultar a cobertura/);
  await fixture.mod.fechar();
  assert.equal(chamadasClose(fixture).length, 0);
  assert.equal(storage.valores.size, 0);

  falha = false;
  fixture.mod.toggleSplitPayment();
  // Teste de 13/12/2026: a cobertura que volta muda o preço do item; o Simular mostra o valor novo
  // e pede outra simulação, sem resumo nem fechamento com o total antigo.
  await fixture.mod.simular();
  assert.equal(fixture.state.currentPayload, null);
  assert.equal(visivel(fixture, 'cardPreview'), false);
  assert.equal(fixture.document.getElementById('btnFechar').disabled, true);
  assert.equal(fixture.state.comandaItens[0].assinaturaId, 'plano-a');
  assert.match(fixture.document.getElementById('coPlanoAviso').textContent, /Valores do plano atualizados/);
  await fixture.mod.simular();
  assert.equal(fixture.state.currentPayload.itens[0].assinaturaId, 'plano-a');
  assert.deepEqual(fixture.state.currentPayload.payments, []);
  assert.equal(visivel(fixture, 'cardPreview'), true);
  assert.equal(fixture.document.getElementById('btnFechar').disabled, false);
  assert.match(fixture.document.getElementById('splitDica').textContent, /coberta pelo plano/);

  falha = true;
  fixture.mod.toggleSplitPayment();
  fixture.document.getElementById('coItensLista').click({
    target: { closest: seletor => seletor === '[data-sem-plano]' ? { dataset: { semPlano: '0' } } : null }
  });
  const consultasAntes = consultas;
  await fixture.mod.simular();
  assert.equal(consultas, consultasAntes, 'a opção explícita de não usar o plano dispensa a consulta');
  assert.equal(fixture.state.currentPayload.itens[0].assinaturaId, undefined);
  assert.deepEqual(fixture.state.currentPayload.payments, [{ formaCode: 'pix', valorCentavos: 1000 }]);
});

test('cobertura do plano entra antes do Simular e bloqueia Simular/Fechar enquanto consulta (teste de 13/12/2026)', async () => {
  const storage = armazenamentoEmMemoria();
  const resposta = adiar();
  const fixture = await montarCheckout(sessao, storage.transacao, () => assert.fail('só simula'), {
    vazia: true,
    cobertura() { return resposta.promise; }
  });
  const tela = id => fixture.document.getElementById(id);
  const rodada = () => new Promise(r => setImmediate(r));
  await fixture.mod.prefillCheckoutFromAgendamento(agendaA);
  fixture.state.fuzzyForma.setValue('pix');
  await rodada();
  // Consulta pendente: nada fechável na tela.
  assert.equal(tela('btnSimular').disabled, true);
  assert.equal(tela('btnFechar').disabled, true);
  assert.match(tela('coTotalVivo').textContent, /calculando/);
  // Agendamento único: o serviço já abre na lista; a consulta o inclui.
  assert.equal(fixture.chamadas.filter(c => c.rota.startsWith('/assinaturas/cobertura?')).length, 1);
  resposta.resolve({ melhor: { assinaturaId: 'plano-a', situacaoUso: 'coberto', planoNome: 'Plano A', cobrarCentavos: 0 } });
  await rodada();
  // Sem Simular: o serviço já aparece coberto e o total vivo já é o final (0, não 1000).
  assert.equal(tela('btnSimular').disabled, false);
  assert.equal(tela('coTotalVivo').textContent, '0');
  assert.match(fixture.state.comandaItens[0].planoTexto, /Plano A: coberto/);
  assert.equal(fixture.chamadas.filter(c => c.rota === '/checkout/preview').length, 0);
  // Simular com a cobertura já na tela não muda preço nem pede outra simulação.
  await fixture.mod.simular();
  assert.equal(fixture.state.currentPayload.itens[0].assinaturaId, 'plano-a');
  assert.doesNotMatch(tela('coPlanoAviso').textContent, /Valores do plano atualizados/);
  assert.equal(visivel(fixture, 'cardPreview'), true);
});

test('prévia sem revisão financeira preserva o carrinho e exige uma simulação válida para fechar', async () => {
  const storage = armazenamentoEmMemoria();
  const fixture = await montarCheckout(sessao, storage.transacao, () => ({ saved: { comandoId: 'fechada-01' } }));
  for (const revisao of [undefined, '', '  ', {}]) {
    fixture.preview = payload => ({ ...previewDe(payload), revisaoFinanceira: revisao });
    await fixture.mod.simular();
    assert.equal(fixture.document.getElementById('btnFechar').disabled, true);
    assert.equal(fixture.state.currentPayload, null);
    assert.equal(fixture.state.comandaItens.length, 1);
    assert.match(fixture.avisos.at(-1)[0], /revisão financeira/i);
    await fixture.mod.fechar();
  }
  assert.equal(fixture.chamadas.filter(c => c.rota === '/checkout/close').length, 0);
  fixture.preview = previewDe;
  await fixture.mod.simular();
  await fixture.mod.fechar();
  const feitos = fixture.chamadas.filter(c => c.rota === '/checkout/close');
  assert.equal(feitos.length, 1);
  assert.equal(feitos[0].opcoes.body.revisaoFinanceira, 'revisao-1');
});

test('pendência de versão anterior sem revisão ainda pode ser retomada pela chave original', async () => {
  const storage = armazenamentoEmMemoria();
  const { criarRegistroDeFechamentos } = await import(journalUrl);
  const registro = criarRegistroDeFechamentos(storage.transacao);
  const anterior = await registro.iniciar(sessao, comanda);
  const fixture = await montarCheckout(sessao, storage.transacao, payload => {
    assert.deepEqual(payload, anterior.payload);
    return { saved: { comandoId: 'fechada-01', idempotent: true } };
  });
  await fixture.mod.simular();
  await fixture.document.getElementById('btnRetomarFechamento').click();
  assert.equal(await registro.ler(sessao), null);
  // Retomar conclui também o cashback, que não mexe em dinheiro e usa a chave da própria comanda.
  assert.deepEqual(fixture.chamadas.map(c => c.rota), ['/checkout/close', '/contas/checkout/ecossistema']);
  assert.deepEqual(fixture.chamadas[1].opcoes.body, { comandoId: 'fechada-01', clienteId: 'cliente-1', cashbackOffPeak: true, idempotencyKey: 'eco:tentativa-01' });
});

test('agrupa automaticamente todos os agendamentos abertos do mesmo cliente no dia e fecha todos', async () => {
  const storage = armazenamentoEmMemoria();
  const fixture = await montarCheckout(sessao, storage.transacao, () => ({ saved: { comandoId: 'fechada-grupo' } }), { vazia: true });
  const ag1 = { id: 'ag-grupo-1', cliente_id: 'cliente-1', servico_id: 'serv-1', profissional_id: 'prof-1', data: '2026-11-17', horario: '09:00:00', status: 'confirmado' };
  const ag2 = { id: 'ag-grupo-2', cliente_id: 'cliente-1', servico_id: 'serv-1', profissional_id: 'prof-2', data: '2026-11-17', horario: '09:45:00', status: 'agendado' };
  const agOutroCliente = { id: 'ag-outro', cliente_id: 'cliente-2', servico_id: 'serv-1', profissional_id: 'prof-1', data: '2026-11-17', horario: '10:30:00', status: 'confirmado' };
  const agCancelado = { id: 'ag-canc', cliente_id: 'cliente-1', servico_id: 'serv-1', profissional_id: 'prof-1', data: '2026-11-17', horario: '11:00:00', status: 'cancelado' };
  fixture.state.weekAgenda = { '2026-11-17': [ag2, ag1, agOutroCliente, agCancelado] };

  await fixture.mod.prefillCheckoutFromAgendamento(ag1);
  assert.deepEqual(fixture.state.agendamentoIdsParaCheckout, ['ag-grupo-1', 'ag-grupo-2']);
  assert.equal(fixture.state.comandaItens.length, 2);
  assert.match(fixture.document.getElementById('coVinculo').textContent, /2 horários/);

  fixture.state.fuzzyForma.setValue('pix');
  await fixture.mod.simular();
  await fixture.mod.fechar();
  const close = fixture.chamadas.find(c => c.rota === '/checkout/close');
  assert.ok(close, 'fechamento enviado');
  assert.deepEqual(close.opcoes.body.agendamentoIds, ['ag-grupo-1', 'ag-grupo-2']);
  assert.equal(close.opcoes.body.itens.length, 2);
});


// ---- Comanda em andamento guardada no aparelho (A7 do teste real de 27/12/2026) ----
const assentar = () => new Promise(r => setTimeout(r, 5));
const texto = (fixture, id) => fixture.document.getElementById(id).textContent;
// O app avisa "catálogo pronto" uma vez, na primeira pintura, com os campos já montados.
async function abrirApp(storage, opcoes = {}, contexto = sessao, enviar = () => assert.fail('nenhum fechamento esperado')) {
  const fixture = await montarCheckout(contexto, opcoes.pendencias || storage.transacao, enviar, { vazia: true, rascunhos: storage.transacao, ...opcoes });
  fixture.stateBus.dispatchEvent(new Event('catalog:updated'));
  await assentar();
  return fixture;
}
async function montarComanda(fixture, espera = assentar) {
  fixture.state.fuzzyCliente.setValue('cliente-1');
  fixture.mod.onCheckoutFieldChanged('cliente');
  fixture.state.fuzzyServico.setValue('serv-1');
  fixture.state.fuzzyProfissional.setValue('prof-1');
  fixture.document.getElementById('btnAddItem').click();
  fixture.state.fuzzyForma.setValue('pix');
  fixture.mod.onCheckoutFieldChanged('forma');
  fixture.mod.incrementTip();
  await espera();
}
const resumoDaTela = f => [f.state.fuzzyCliente.getValue(), f.state.comandaItens.map(i => [i.tipo, i.servicoId, i.profissionalId]), f.state.fuzzyForma.getValue(), f.state.tip];
const COMANDA = ['cliente-1', [['servico', 'serv-1', 'prof-1']], 'pix', 100];
const VAZIA = [null, [], null, 0];

test('A7: fechar o app e reabrir devolve a comanda, e ela fecha uma vez só', async () => {
  const storage = armazenamentoEmMemoria();
  const antes = await abrirApp(storage);
  await montarComanda(antes);
  assert.match(texto(antes, 'coRascunhoStatus'), /^Salvo neste aparelho às \d\d:\d\d$/);
  const gravado = [...storage.valores.values()].join();
  assert.doesNotMatch(gravado, /Joana|Corte|Ana|Pix|token/, 'só ids e valores');

  const fechadas = [];
  const depois = await abrirApp(storage, {}, sessao, payload => { fechadas.push(payload); return { saved: { comandoId: 'c1' } }; });
  assert.deepEqual(resumoDaTela(depois), COMANDA);
  assert.equal(depois.mod.temRascunhoCheckout(), true);
  assert.equal(visivel(depois, 'cardPreview'), false, 'o resumo não volta: é preciso simular de novo');
  await depois.mod.fechar();
  assert.equal(fechadas.length, 0);
  await depois.mod.simular();
  await depois.mod.fechar();
  await assentar();
  assert.equal(fechadas.length, 1);
  assert.equal(storage.valores.size, 0);
  assert.deepEqual(resumoDaTela(await abrirApp(storage)), VAZIA, 'comanda fechada não volta');
});

test('preço combinado volta com o cliente dele; se o cliente saiu do cadastro, volta à tabela e a tela diz', async () => {
  const ajustes = f => f.state.comandaItens.map(i => i.ajustePreco);
  for (const [centavos, ajuste] of [[0, { tipo: 'cortesia' }], [700, { tipo: 'combinado', valorCentavos: 700 }]]) {
    const storage = armazenamentoEmMemoria();
    const antes = await abrirApp(storage);
    await montarComanda(antes);
    antes.mod.mudarPreco(0, centavos);
    await assentar();
    assert.deepEqual(ajustes(await abrirApp(storage)), [ajuste], 'mesmo cliente: nada se perde');

    // O campo de verdade só aceita quem está no cadastro.
    const depois = await montarCheckout(sessao, storage.transacao, () => assert.fail('nenhum fechamento esperado'), { vazia: true, rascunhos: storage.transacao });
    const campo = depois.state.fuzzyCliente;
    const gravar = campo.setValue;
    campo.setValue = id => gravar(id === 'cliente-1' ? null : id);
    depois.stateBus.dispatchEvent(new Event('catalog:updated'));
    await assentar();
    assert.equal(depois.state.comandaItens.length, 1);
    const aviso = texto(depois, 'coRascunhoAviso');
    campo.setValue('cliente-2');
    depois.mod.onCheckoutFieldChanged('cliente');
    assert.deepEqual(ajustes(depois), [undefined], 'não passa para outra pessoa');
    assert.match(aviso, /o cliente não está mais disponível; o preço combinado ou a cortesia desse cliente voltou à tabela; o total mudou de/);
  }

  // Comanda que nunca teve cliente mantém o que foi combinado.
  const storage = armazenamentoEmMemoria();
  const semCliente = await abrirApp(storage);
  await montarComanda(semCliente);
  semCliente.state.fuzzyCliente.setValue(null);
  semCliente.mod.onCheckoutFieldChanged('cliente');
  semCliente.mod.mudarPreco(0, 0);
  await assentar();
  assert.deepEqual(ajustes(await abrirApp(storage)), [{ tipo: 'cortesia' }]);
});

test('rascunho não aparece para outra pessoa nem outra empresa, e sobrevive ao logout de quem criou', async () => {
  const storage = armazenamentoEmMemoria();
  const antes = await abrirApp(storage);
  await montarComanda(antes);
  antes.state.comandaItens = [];
  antes.state.fuzzyCliente.setValue(null);
  antes.sair(); // a tela esvazia na troca de conta
  await assentar();
  for (const outro of [{ ...sessao, user_id: 'prof-b' }, { ...sessao, empresa_id: 'salao-b' }]) {
    const f = await abrirApp(storage, {}, outro);
    assert.deepEqual(resumoDaTela(f), VAZIA);
    assert.equal(f.avisos.length, 0);
  }
  assert.deepEqual(resumoDaTela(await abrirApp(storage)), COMANDA);
});

test('fechamento sem resposta: ao reabrir só há a pendência, e a comanda não vira uma segunda', async () => {
  const storage = armazenamentoEmMemoria();
  const antes = await abrirApp(storage, {}, sessao, () => { throw new Error('Sem resposta do servidor.'); });
  await montarComanda(antes);
  await antes.mod.simular();
  const { idempotencyKey } = antes.state.currentPayload;
  await antes.mod.fechar();
  antes.mod.incrementTip();
  await assentar();
  assert.match(texto(antes, 'coRascunhoStatus'), /não são salvas/, 'mudança depois do envio não finge que salvou');

  const chaves = [];
  const depois = await abrirApp(storage, {}, sessao, p => { chaves.push(p.idempotencyKey); return { saved: { comandoId: 'c1', idempotent: true } }; });
  assert.deepEqual(resumoDaTela(depois), VAZIA);
  assert.equal(visivel(depois, 'checkoutPendente'), true);
  await depois.document.getElementById('btnRetomarFechamento').click();
  await assentar();
  assert.deepEqual(chaves, [idempotencyKey]);
  assert.equal(storage.valores.size, 0);
  assert.deepEqual(resumoDaTela(await abrirApp(storage)), VAZIA);
});

test('recusa da retomada mantém a pendência; recusa do primeiro envio devolve a edição', async () => {
  const storage = armazenamentoEmMemoria();
  const antes = await abrirApp(storage, {}, sessao, () => { throw new Error('Sem resposta do servidor.'); });
  await montarComanda(antes);
  await antes.mod.simular();
  await antes.mod.fechar();
  // O primeiro envio segue incerto: a recusa da retomada não libera a comanda.
  const incerta = await abrirApp(storage, {}, sessao, () => { throw estoqueInsuficiente(); });
  await incerta.document.getElementById('btnRetomarFechamento').click();
  assert.deepEqual(resumoDaTela(incerta), VAZIA);
  assert.equal(visivel(incerta, 'checkoutPendente'), true);

  const outro = armazenamentoEmMemoria();
  const direta = await abrirApp(outro, {}, sessao, () => { throw estoqueInsuficiente(); });
  await montarComanda(direta);
  await direta.mod.simular();
  await direta.mod.fechar();
  direta.mod.incrementTip();
  await assentar();
  assert.match(texto(direta, 'coRascunhoStatus'), /^Salvo/, 'recusa comprovada libera a edição e o salvamento');
  assert.deepEqual(resumoDaTela(await abrirApp(outro)), [...COMANDA.slice(0, 3), 200]);
});

test('marca sem pendência (janela da versão anterior confirmou): a comanda não volta como nova', async () => {
  const storage = armazenamentoEmMemoria();
  await montarComanda(await abrirApp(storage));
  const [[chave, bruto]] = storage.valores;
  storage.valores.set(chave, JSON.stringify({ ...JSON.parse(bruto), chave: 'enviada' }));
  const depois = await abrirApp(storage);
  assert.deepEqual(resumoDaTela(depois), VAZIA);
  assert.match(depois.avisos.at(-1)[0], /Confira no Histórico/);
  assert.equal(storage.valores.size, 0);
});

test('fechamento aceito com o aparelho falhando ao apagar o rascunho: sobra a pendência, nunca a comanda solta', async () => {
  const storage = armazenamentoEmMemoria();
  let falhar = false;
  const f = await abrirApp({ transacao: (chave, gravar, decidir) => {
    if (falhar && gravar) throw new Error('disco');
    return storage.transacao(chave, gravar, decidir);
  } }, {}, sessao, () => { falhar = true; return { saved: { comandoId: 'c1' } }; });
  await montarComanda(f);
  await f.mod.simular();
  await f.mod.fechar();
  const depois = await abrirApp(storage);
  assert.deepEqual(resumoDaTela(depois), VAZIA);
  assert.equal(visivel(depois, 'checkoutPendente'), true);
});

test('retomar um envio antigo não solta a comanda nova: ela fecha uma vez e não volta', async () => {
  const storage = armazenamentoEmMemoria();
  const x = await abrirApp(storage, {}, sessao, () => { throw new Error('Sem resposta do servidor.'); });
  await montarComanda(x);
  await x.mod.simular();
  await x.mod.fechar();
  storage.valores.delete('checkout-rascunho:prof-a:salao-a'); // o app caiu depois de apagar o rascunho de X
  const enviados = [];
  const f = await abrirApp(storage, {}, sessao, p => { enviados.push(p.gorjetaCentavos); return { saved: { comandoId: 'c' + enviados.length } }; });
  await montarComanda(f);
  f.mod.incrementTip();
  await f.mod.simular(); // mostra a pendência em vez do resumo
  await f.document.getElementById('btnRetomarFechamento').click();
  await assentar();
  assert.deepEqual(resumoDaTela(f), [...COMANDA.slice(0, 3), 200], 'a comanda nova continua na tela');
  assert.match(texto(f, 'coRascunhoStatus'), /^Salvo/);
  await f.mod.simular();
  await f.mod.fechar();
  await assentar();
  assert.deepEqual(enviados, [100, 200]);
  assert.deepEqual(resumoDaTela(await abrirApp(storage)), VAZIA);
});

test('abrir outro atendimento não herda o conflito da comanda fechada em outra janela', async () => {
  const storage = armazenamentoEmMemoria();
  const fechar = () => ({ saved: { comandoId: 'c' } });
  const a = await abrirApp(storage, {}, sessao, fechar);
  await montarComanda(a);
  const b = await abrirApp(storage, {}, sessao, fechar);
  await a.mod.simular();
  await a.mod.fechar();
  await b.mod.prefillCheckoutFromAgendamento(agendaB);
  b.state.fuzzyForma.setValue('pix');
  b.mod.onCheckoutFieldChanged('forma');
  await assentar();
  assert.match(texto(b, 'coRascunhoStatus'), /^Salvo/);
  await b.mod.simular();
  await b.mod.fechar();
  assert.equal(chamadasClose(b).length, 1);
});

test('mudança durante o envio não aparece como salva, e o envio espera a gravação em curso', async () => {
  const storage = armazenamentoEmMemoria();
  let responder;
  let liberar = () => {};
  let trava = Promise.resolve();
  const f = await abrirApp({ transacao: async (chave, gravar, decidir) => {
    if (gravar && !Array.isArray(chave)) await trava; // só a gravação do rascunho
    return storage.transacao(chave, gravar, decidir);
  } }, {}, sessao, () => new Promise(r => { responder = r; }));
  trava = new Promise(r => { liberar = r; });
  await montarComanda(f);
  await f.mod.simular();
  const envio = f.mod.fechar();
  await assentar();
  assert.equal(responder, undefined, 'não envia antes de a comanda estar guardada e marcada');
  liberar();
  await assentar();
  assert.ok(JSON.parse(storage.valores.get('checkout-rascunho:prof-a:salao-a')).chave);
  f.mod.incrementTip();
  await assentar();
  assert.match(texto(f, 'coRascunhoStatus'), /ainda não estão salvas/);
  responder({ saved: { comandoId: 'c1' } });
  await envio;
  await assentar();
  assert.deepEqual(resumoDaTela(f), VAZIA, 'a comanda enviada não fica na tela para ser cobrada de novo');
  assert.match(f.avisos.at(-1)[0], /O que você mudou depois do envio não entrou/);
});

test('envio que nem começou devolve a edição e o salvamento', async () => {
  const storage = armazenamentoEmMemoria();
  const f = await abrirApp(storage, { pendencias: (chave, gravar, decidir) => {
    if (gravar) throw new Error('QuotaExceeded');
    return storage.transacao(chave, gravar, decidir);
  } });
  await montarComanda(f);
  await f.mod.simular();
  await f.mod.fechar();
  f.mod.incrementTip();
  await assentar();
  assert.match(texto(f, 'coRascunhoStatus'), /^Salvo/);
});

test('duas janelas com a mesma comanda: a segunda não fecha nem sobrescreve', async () => {
  const storage = armazenamentoEmMemoria();
  const a = await abrirApp(storage, {}, sessao, () => ({ saved: { comandoId: 'c1' } }));
  await montarComanda(a);
  const b = await abrirApp(storage);
  assert.deepEqual(resumoDaTela(b), COMANDA);
  await b.mod.simular();
  a.mod.incrementTip();
  await assentar();
  await b.mod.fechar();
  assert.match(texto(b, 'coRascunhoStatus'), /mudou em outra janela/);
  await a.mod.simular();
  await a.mod.fechar();
  await assentar();
  await b.mod.fechar();
  assert.equal(chamadasClose(a).length, 1);
  assert.equal(chamadasClose(b).length, 0);
  assert.match(texto(b, 'coRascunhoStatus'), /fechada ou descartada em outra janela/);
  b.mod.incrementTip();
  await assentar();
  assert.equal(storage.valores.size, 0, 'a cópia velha não volta para o aparelho');
});

test('sem armazenamento a tela diz que não salvou, uma vez, e nunca diz que salvou', async () => {
  const storage = armazenamentoEmMemoria();
  const f = await abrirApp({ transacao: (chave, gravar, decidir) => {
    if (gravar) throw new Error('QuotaExceeded');
    return storage.transacao(chave, gravar, decidir);
  } });
  await montarComanda(f);
  assert.match(texto(f, 'coRascunhoStatus'), /^Não salvo/);
  assert.equal(f.avisos.filter(a => /^Não salvo/.test(a[0])).length, 1);
});

test('enquanto a gravação não termina, a tela diz "Salvando…"', async () => {
  const storage = armazenamentoEmMemoria();
  let liberar;
  const trava = new Promise(r => { liberar = r; });
  const f = await abrirApp({ transacao: async (chave, gravar, decidir) => {
    if (gravar) await trava;
    return storage.transacao(chave, gravar, decidir);
  } }, { pendencias: storage.transacao });
  await montarComanda(f);
  assert.equal(texto(f, 'coRascunhoStatus'), 'Salvando…');
  liberar();
  await assentar();
  assert.match(texto(f, 'coRascunhoStatus'), /^Salvo/);
});

test('catálogo que mudou com a comanda guardada: preço novo na tela, com aviso, e item fora do catálogo sai', async () => {
  const storage = armazenamentoEmMemoria();
  await montarComanda(await abrirApp(storage));
  const caro = await abrirApp(storage, { catalogo: c => { c.servicos[0].valor_centavos = 1500; } });
  assert.match(texto(caro, 'coRascunhoAviso'), /total de tabela mudou de 1000 para 1500/);
  await caro.mod.simular();
  assert.equal(caro.chamadas.find(c => c.rota === '/checkout/preview').opcoes.body.payments[0].valorCentavos, 1600);
  const semProfissional = await abrirApp(storage, { catalogo: c => { c.profissionais[0].ativo = false; } });
  await semProfissional.mod.simular();
  assert.match(semProfissional.avisos.at(-1)[0], /sem profissional/);
  const semItem = await abrirApp(storage, { catalogo: c => { c.servicos[0].ativo = false; } });
  assert.deepEqual(semItem.state.comandaItens, []);
  assert.match(texto(semItem, 'coRascunhoAviso'), /não está mais no catálogo/);
});

test('descartar apaga do aparelho; mais de 24 horas sem mudança também não volta', async () => {
  const storage = armazenamentoEmMemoria();
  const f = await abrirApp(storage);
  await montarComanda(f);
  f.document.getElementById('btnDescartarComanda').click();
  await assentar();
  assert.equal(storage.valores.size, 0);
  assert.equal(texto(f, 'coRascunhoStatus'), '');
  await montarComanda(f);
  const [[chave, bruto]] = storage.valores;
  storage.valores.set(chave, JSON.stringify({ ...JSON.parse(bruto), em: Date.now() - 25 * 3600e3 }));
  const velha = await abrirApp(storage);
  assert.deepEqual(resumoDaTela(velha), VAZIA);
  assert.match(velha.avisos.at(-1)[0], /24 horas/);
  assert.equal(storage.valores.size, 0);
});

test('vínculo com a agenda e pagamento dividido voltam, e a entrada intacta segue sem pedir confirmação', async () => {
  const storage = armazenamentoEmMemoria();
  const antes = await abrirApp(storage);
  await antes.mod.prefillCheckoutFromAgendamento(agendaA);
  await assentar();
  let confirmacoes = 0;
  const intacta = await abrirApp(storage, { confirmar: () => { confirmacoes++; return true; } });
  assert.equal(intacta.state.agendamentoIdParaCheckout, 'agenda-1');
  assert.equal(texto(intacta, 'coVinculo'), 'Agenda de 2026-11-25, 10:00');
  await intacta.mod.prefillCheckoutFromAgendamento(agendaB);
  assert.equal(confirmacoes, 0);
  await assentar();
  intacta.mod.toggleSplitPayment();
  Object.assign(intacta.state.splits[0], { method: 'pix', amount: 'R$ 2,00' });
  intacta.state.splits[1].method = 'dinheiro';
  intacta.mod.incrementTip();
  await assentar();
  const dividida = await abrirApp(storage, { confirmar: () => { confirmacoes++; return false; } });
  assert.equal(dividida.state.agendamentoIdParaCheckout, 'agenda-2');
  assert.deepEqual(dividida.state.splits.map(({ method, amount }) => [method, amount]), [['pix', 'R$ 2,00'], ['dinheiro', '']]);
  await dividida.mod.prefillCheckoutFromAgendamento(agendaA);
  assert.equal(confirmacoes, 1, 'comanda editada pede confirmação antes de ser trocada');
});

const RASCUNHO = 'checkout-rascunho:prof-a:salao-a';

test('envio incerto de comanda que o aparelho não tinha guardado: ela não passa a ser guardada solta', async () => {
  const storage = armazenamentoEmMemoria();
  let falhar = true;
  const f = await abrirApp({ transacao: (chave, gravar, decidir) => {
    if (falhar && gravar) throw new Error('QuotaExceeded');
    return storage.transacao(chave, gravar, decidir);
  } }, { pendencias: storage.transacao }, sessao, () => { throw new Error('Sem resposta do servidor.'); });
  await montarComanda(f);
  await f.mod.simular();
  await f.mod.fechar();
  falhar = false;
  f.mod.incrementTip();
  await assentar();
  assert.equal(storage.valores.has(RASCUNHO), false);
  assert.match(texto(f, 'coRascunhoStatus'), /fechamento pendente/);
});

test('ao abrir, ler e limpar o que sobrou é uma transação só: outra janela não muda nada no meio', async () => {
  const storage = armazenamentoEmMemoria();
  await montarComanda(await abrirApp(storage));
  let acessos = 0;
  const f = await abrirApp({ transacao: (...a) => { acessos++; return storage.transacao(...a); } });
  assert.deepEqual(resumoDaTela(f), COMANDA);
  assert.equal(acessos, 1);
});

test('marca que sobrou com o app já aberto não impede a comanda nova de ser salva', async () => {
  const storage = armazenamentoEmMemoria();
  await montarComanda(await abrirApp(storage));
  const sobra = JSON.stringify({ ...JSON.parse(storage.valores.get(RASCUNHO)), chave: 'confirmada-pela-versao-anterior' });
  storage.valores.clear();
  const f = await abrirApp(storage);
  storage.valores.set(RASCUNHO, sobra);
  await montarComanda(f);
  assert.match(texto(f, 'coRascunhoStatus'), /^Salvo/);
  assert.deepEqual(resumoDaTela(await abrirApp(storage)), COMANDA);
});

// ---- Prova de fechamento único em duas janelas ----
// Telas reais, com cada acesso ao aparelho e cada ida e volta ao servidor parados num portão. O teste solta um
// portão por vez e percorre TODAS as ordens possíveis entre as duas janelas: isso inclui a janela congelada
// entre dois passos quaisquer. O servidor é idempotente por chave, como o real, e a comanda não tem agendamento
// (com agendamento o banco já barra a segunda).
const girar = () => new Promise(r => setImmediate(r));
const parar = async () => { for (let i = 0; i < 4; i++) await girar(); };

async function duasJanelas(ordem, vistos, { resposta, falhas = 1, guardada, edita, outra, queda }) {
  const storage = armazenamentoEmMemoria();
  const gravadas = new Map(); // o caixa
  let posts = 0;
  let portoes = false;
  let chaves = 0;
  let comandas = 0;
  const janelas = {};
  const janela = nome => (janelas[nome] = { fila: [], fases: [], livre: true, viu: [], passos: 0 });
  const portao = nome => (portoes && janelas[nome] ? new Promise(r => janelas[nome].fila.push(r)) : null);
  const abrir = async (nome, vazia) => {
    const anotar = x => { janelas[nome]?.viu.push(JSON.stringify(x ?? null)); return x; };
    const transacao = async (...a) => { await portao(nome); return anotar(await storage.transacao(...a)); };
    const semGuardar = async (chave, gravar, decidir) => {
      if (gravar && !guardada && nome === 'A') throw new Error('QuotaExceeded');
      return transacao(chave, gravar, decidir);
    };
    const f = await montarCheckout(sessao, transacao, async payload => {
      await portao(nome);
      const primeiro = ++posts <= falhas;
      anotar(['post', primeiro, gravadas.has(payload.idempotencyKey)]);
      if (!gravadas.has(payload.idempotencyKey)) {
        if (primeiro && resposta === 'recusa') { await portao(nome); throw estoqueInsuficiente(); }
        gravadas.set(payload.idempotencyKey, payload);
      }
      await portao(nome);
      if (primeiro && resposta === 'perdida') throw new Error('Sem resposta do servidor.');
      return { saved: { comandoId: 'c-' + payload.idempotencyKey } };
    }, { vazia, rascunhos: semGuardar, extras: {
      genIdempotencyKey: () => 'k' + (++chaves), novoRascunho: () => ({ id: 'comanda-' + (++comandas), rev: 0 })
    } });
    const abrirTela = () => f.stateBus.dispatchEvent(new Event('catalog:updated'));
    const fechou = () => visivel(f, 'cardResultado');
    // O que uma pessoa insistente faz: abre a comanda, simula, fecha, e retoma quando a tela pede.
    const insistir = async () => {
      if (fechou()) return;
      f.stateBus.dispatchEvent(new Event('checkout:new'));
      await f.mod.simular();
      if (visivel(f, 'checkoutPendente')) await f.document.getElementById('btnRetomarFechamento').click();
      else await f.mod.fechar();
    };
    return { f, abrirTela, insistir };
  };

  const a = await abrir('A', true);
  a.abrirTela();
  await parar();
  const b = await abrir('B', true);
  if (outra) {
    // Cada janela com a sua comanda: a de B está guardada e a de A, por isso, só existe na tela de A.
    b.abrirTela();
    await parar();
    await montarComanda(b.f, parar);
    b.f.mod.incrementTip();
    await parar();
  }
  await montarComanda(a.f, parar);
  if (outra) janela('B').fases = [b.insistir, b.insistir];
  else if (!edita) janela('B').fases = [b.abrirTela, b.insistir, b.insistir];
  else { b.abrirTela(); await parar(); janela('B').fases = [() => b.f.mod.temRascunhoCheckout() && b.f.mod.incrementTip(), b.insistir, b.insistir]; }
  janela('A').fases = [a.insistir, a.insistir];
  portoes = true;

  const escolhas = [];
  let caiu = false;
  for (;;) {
    await parar();
    const prontas = Object.keys(janelas).sort().filter(n => (n !== 'A' || !caiu) &&
      (janelas[n].fila.length || (janelas[n].livre && janelas[n].fases.length)));
    if (!prontas.length) break;
    if (queda && prontas.includes('A')) prontas.push('queda'); // a janela A morre aqui, no meio do que fazia
    if (escolhas.length >= ordem.length) {
      // O que cada janela fez até aqui, o que ela leu, o aparelho e o caixa definem o futuro: estado repetido
      // já teve todas as continuações percorridas.
      const estado = JSON.stringify([[...storage.valores], [...gravadas.keys()], posts, caiu, Object.entries(janelas).map(([n, w]) => [n, w.viu, w.passos])]).replace(/em\\*":\d+|\d+-\d+-\d+-\d+/g, ''); // sem relógio nem id sorteado
      if (vistos.has(estado)) return { repetido: true, escolhas };
      vistos.add(estado);
    }
    const i = escolhas.length < ordem.length ? ordem[escolhas.length] : 0;
    escolhas.push([i, prontas.length]);
    if (prontas[i] === 'queda') { caiu = true; continue; }
    const w = janelas[prontas[i]];
    w.passos++;
    if (w.fila.length) w.fila.shift()();
    else { w.livre = false; Promise.resolve(w.fases.shift()()).then(() => { w.livre = true; }); }
  }
  // Fim do dia: quem continua aberto insiste, e o que sobrou no aparelho é reaberto e concluído por alguém.
  portoes = false;
  for (let i = 0; i < 3; i++) for (const w of caiu ? [b] : [a, b]) { await w.insistir(); await parar(); }
  const c = await abrir('C', true);
  c.abrirTela();
  await parar();
  await c.insistir();
  await c.insistir();
  const cobrancas = gorjeta => [...gravadas.values()].filter(p => p.gorjetaCentavos === gorjeta).length;
  return { fechadas: outra ? [cobrancas(100), cobrancas(200)] : [gravadas.size], total: gravadas.size, caiu, escolhas };
}

// Próxima ordem na busca em profundidade; null quando todas foram vistas.
function proximaOrdem(escolhas) {
  for (let i = escolhas.length - 1; i >= 0; i--) {
    if (escolhas[i][0] + 1 < escolhas[i][1]) return [...escolhas.slice(0, i).map(e => e[0]), escolhas[i][0] + 1];
  }
  return null;
}

// Rodam sempre os casos que contêm os demais (com queda estão também todas as ordens sem queda). A lista inteira
// leva alguns minutos: TODAS_AS_ORDENS=1 node --test backend/tests/checkout-recovery-gate.test.js
const cenarios = [];
for (const resposta of ['ok', 'perdida', 'recusa']) {
  for (const forma of [{ guardada: true }, { guardada: false }, { guardada: true, edita: true }, { guardada: true, outra: true }]) {
    const leve = resposta === 'ok' || !forma.guardada || (resposta === 'perdida' && !forma.edita);
    const queda = leve && !(resposta === 'perdida' && forma.outra);
    if (process.env.TODAS_AS_ORDENS) cenarios.push({ resposta, ...forma, queda: true });
    else if (leve || !(forma.edita || forma.outra)) cenarios.push({ resposta, ...forma, queda });
  }
  if (process.env.TODAS_AS_ORDENS && resposta !== 'ok') cenarios.push({ resposta, falhas: 2, guardada: false }, { resposta, falhas: 2, guardada: true, outra: true });
}
for (const c of cenarios) {
  const caso = [`resposta ${c.resposta}${c.falhas ? ' duas vezes' : ''}`,
    c.outra ? 'uma comanda em cada janela' : c.guardada ? 'guardada' : 'nunca guardada', c.edita && 'B edita', c.queda && 'A pode cair'].filter(Boolean).join(', ');
  test('duas janelas, todas as ordens, cada comanda fecha uma vez: ' + caso, async () => {
    let completas = 0;
    const vistos = new Set();
    for (let ordem = []; ordem;) {
      const { fechadas, total, caiu, escolhas, repetido } = await duasJanelas(ordem, vistos, c);
      if (!repetido) {
        const onde = `ordem ${escolhas.map(e => e[0]).join('')}: ${fechadas}`;
        assert.equal(total, fechadas.reduce((x, y) => x + y), onde);
        // Só na tela de A: se A cai antes de registrar o envio, não há o que recuperar, mas também não há cobrança.
        const podeSumir = caiu && (c.outra || !c.guardada);
        assert.ok(podeSumir ? fechadas[0] <= 1 : fechadas[0] === 1, onde);
        if (c.outra) assert.equal(fechadas[1], 1, onde);
        completas++;
      }
      ordem = proximaOrdem(escolhas);
    }
    console.log(`${caso}: ${completas} ordens completas, ${vistos.size} estados`);
  });
}

test('plano recusado, quantidade, produto no campo, item da agenda e recebimento voltam; o que não volta é dito', async () => {
  const storage = armazenamentoEmMemoria();
  let extras = { valorRecebidoCentavos: 5000, gorjetas: [['prof-1', 300], ['prof-2', 200]], tinhaResgate: false };
  const restaurados = [];
  const eco = { extras: { _lerExtrasDoRascunho: () => extras, _restaurarExtrasDoRascunho: x => { restaurados.push(x); } } };
  const antes = await abrirApp(storage, eco);
  await antes.mod.prefillCheckoutFromAgendamento(agendaA);
  antes.state.comandaItens[0].semPlano = true;
  antes.state.comandaItens.push({ tipo: 'produto', produtoId: 'prod-1', quantidade: 3, profissionalId: 'prof-2' });
  antes.state.fuzzyProduto.setValue('prod-1');
  antes.document.getElementById('coProdutoQtd').value = '2';
  antes.mod.renderComandaItens();
  await assentar();
  const depois = await abrirApp(storage, eco);
  assert.deepEqual(depois.state.comandaItens.map(i => [i.tipo, i.semPlano, i.quantidade, i.profissionalId]),
    [['servico', true, undefined, 'prof-1'], ['produto', undefined, 3, 'prof-2']]);
  assert.equal(depois.state.fuzzyProduto.getValue(), 'prod-1');
  assert.equal(depois.document.getElementById('coProdutoQtd').value, '2');
  // O valor volta, mas a gorjeta antiga saiu do total: precisa ser confirmado antes de fechar.
  assert.deepEqual(restaurados.at(-1), { valorRecebidoCentavos: 5000, recebidoBaseCentavos: null, recebidoAConfirmar: true, recebidoAntesCentavos: 5000 });
  // Rascunho de versão anterior com gorjeta por profissional: o valor não volta e a tela pede de novo.
  assert.match(texto(depois, 'coRascunhoAviso'), /^Comanda recuperada, mas confira: informe a gorjeta de novo/);
  depois.state.fuzzyServico.setValue('serv-1');
  depois.mod.renderComandaItens();
  assert.equal(visivel(depois, 'btnSubstituirServico'), true, 'o item da agenda segue sendo o alvo da troca');
  depois.state.fuzzyServico.setValue(null);

  extras = { ...extras, gorjetas: [['prof-9', 100]], tinhaResgate: true };
  depois.mod.toggleSplitPayment();
  depois.state.splits[0].method = 'dinheiro';
  depois.mod.renderSplitRows();
  depois.mod.incrementTip();
  await assentar();
  const mudou = await abrirApp(storage, { ...eco, catalogo: c => { c.formas_pagamento[1].ativo = false; c.produtos[0].preco_venda_centavos = 700; } });
  assert.deepEqual(restaurados.at(-1), { valorRecebidoCentavos: null, recebidoBaseCentavos: null, recebidoAConfirmar: true, recebidoAntesCentavos: 5000 });
  assert.match(texto(mudou, 'coRascunhoAviso'), /forma da divisão.*gorjeta de novo.*uso da carteira.*total de tabela mudou de 3500 para 4500/);
  assert.equal(mudou.state.splits[0].method, '');
});

test('nenhum texto do app diz que a comanda foi salva no servidor', () => {
  const html = readFileSync(resolve(raiz, 'index.html'), 'utf8');
  assert.doesNotMatch(checkoutSource + html, /salv[oa] no servidor|sincronizad[oa] com o servidor/i);
});

// D-146: crédito, fiado e troco no pedido de fechamento. A divisão é a do módulo real da carteira.
const carteiraSource = readFileSync(resolve(raiz, 'js/ui/contasOnda05.js'), 'utf8').replace(/^import [\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const comoServidor = b => {
  const recebidoCentavos = b.payments.reduce((t, x) => t + x.valorCentavos, 0);
  return { revisaoFinanceira: 'r1', totals: { totalRecebidoCentavos: recebidoCentavos + (b.carteira?.resgateCentavos || 0) + (b.carteira?.fiadoCentavos || 0) },
    ...(b.carteira ? { carteira: { ...b.carteira, recebidoCentavos } } : {}) };
};
async function abrirComCarteira({ contaNoServidor = null, credito = 0, limite = 0, tetoTroco, permissao = true, storage = armazenamentoEmMemoria(), enviar, preview } = {}) {
  const nomes = ['carteiraDigitada', 'dividirComCarteira', 'carteiraDoFechamento', 'atualizarCarteiraCliente', 'atualizarPreviewDelta', 'resetarEcossistemaCheckout', 'exibirResultadoEcossistema', 'relerContaRecusada'];
  const previews = [];
  const extras = {
    sessionPode: codigo => codigo === 'comanda:carteira' && permissao,
    ...Object.fromEntries(nomes.map(n => ['_' + n, (...a) => (conta ? conta[n](...a) : n === 'dividirComCarteira' ? { dinheiroCentavos: a[0], trocoCentavos: 0 } : undefined)]))
  };
  let conta;
  const pedidos = [];
  const fixture = await montarCheckout(sessao, storage.transacao, body => { pedidos.push(body); return (enviar || (() => ({ saved: { comandoId: 'fechada-01' } })))(body); }, {
    extras, preview: body => { previews.push(body); return (preview || (b => comoServidor(b)))(body); }
  });
  const { document, state, stateBus } = fixture;
  const campo = document.getElementById('coValorRecebido');
  const deps = { document, state, stateBus, sessionPode: extras.sessionPode, onAuthContextChanged() {}, navigator: { onLine: true }, window: { addEventListener() {} },
    api: async rota => (rota.endsWith('/simular-resgate') ? {} : { total_available_cents: String(contaNoServidor ? contaNoServidor.credito : credito), remaining_credit_limit_cents: String(limite), ...(tetoTroco ? { troco_max_cents: String(tetoTroco) } : {}), entries: [] }),
    readCents: e => (e.centavos === undefined ? null : e.centavos), setMasked: (e, v) => { e.centavos = v; }, resetMasked: e => { e.centavos = undefined; }, maskAttrs: () => '',
    escapeHtml: String, centsToBRL: String, genIdempotencyKey: () => 'k', showBanner() {}, todayStr: () => '2026-12-27', addDays: d => d };
  conta = new Function(...Object.keys(deps), `'use strict';\n${carteiraSource}\nreturn { ${nomes.join()}, initContasOnda05, creditoAntesDoFiado };`)(...Object.values(deps));
  conta.initContasOnda05();
  state.fuzzyCliente.setValue('cliente-1');
  await conta.atualizarCarteiraCliente('cliente-1');
  fixture.mod.renderComandaItens();
  const digitar = (id, centavos) => { const e = document.getElementById(id); e.centavos = centavos; e.input(); };
  return Object.assign(fixture, { pedidos, previews, campo, usar: v => digitar('coCarteiraUsar', v), receber: v => digitar('coValorRecebido', v),
    carteira: conta, fixtureSimular: () => fixture.mod.simular(),
    fecharTudo: async () => { await fixture.mod.simular(); await fixture.mod.fechar(); return pedidos.at(-1); } });
}

test('a barra diz "Recebe agora" e o total quando o que entra não é o total da comanda', async () => {
  const meta = async (preparar, conta) => {
    const t = await abrirComCarteira(conta);
    preparar(t);
    const antes = t.document.getElementById('coTotalMeta').textContent;
    await t.fixtureSimular();
    return [t.document.getElementById('coTotalVivo').textContent, antes, t.document.getElementById('coTotalMeta').textContent];
  };
  assert.deepEqual(await meta(t => t.receber(400), { limite: 5000 }), ['400', 'Recebe agora · total 1000', 'Recebe agora · total 1000']);
  assert.deepEqual(await meta(t => t.usar(300), { credito: 300 }), ['700', 'Recebe agora · total 1000', 'Recebe agora · total 1000']);
  assert.deepEqual(await meta(t => t.receber(1500), {}), ['1500', 'Recebe agora · total 1000', 'Recebe agora · total 1000']);
  assert.deepEqual(await meta(() => {}, { credito: 300 }), ['1000', 'Total · 1 item', 'Total conferido']);
});

test('com crédito sobrando a tela pede o crédito antes do fiado, e só envia depois de usar tudo', async () => {
  const t = await abrirComCarteira({ credito: 300, limite: 5000 });
  t.receber(400);
  assert.equal(t.carteira.creditoAntesDoFiado(), 300);
  assert.match(t.document.getElementById('coDeltaPreview').textContent, /Faltam 600: use antes 300 do crédito/);
  assert.equal(t.document.getElementById('coDeltaErro').classList.contains('hidden'), true, 'não é recusa: há o que fazer');
  await t.fixtureSimular();
  assert.equal(t.previews.length, 0, 'nada vai ao servidor');
  t.usar(300);
  assert.equal(t.carteira.creditoAntesDoFiado(), 0);
  assert.deepEqual(dinheiroECarteira(await t.fecharTudo()), [[{ formaCode: 'pix', valorCentavos: 400 }], parte(300, 300, 0)]);
  // Sem limite de fiado, o crédito que cobre o que falta ainda resolve; o que passa dele é recusado.
  const semLimite = await abrirComCarteira({ credito: 600, limite: 0 });
  semLimite.receber(400);
  assert.deepEqual([semLimite.carteira.creditoAntesDoFiado(), semLimite.document.getElementById('coDeltaErro').classList.contains('hidden')], [600, true]);
  semLimite.receber(300);
  assert.equal(semLimite.document.getElementById('coDeltaErro').classList.contains('hidden'), false);
});

test('troco em Pix numa comanda paga só com crédito: a tela de fechada diz Pix, com e sem a prévia', async () => {
  const comFormas = b => ({ ...comoServidor(b), payments: [...b.payments.map(p => ({ ...p, label: 'Rótulo da prévia' })), { formaCode: 'carteira_credito', label: 'Crédito do cliente', valorCentavos: 1000 }] });
  const t = await abrirComCarteira({ credito: 1000, preview: comFormas });
  t.usar(1000); t.receber(150);
  const pedido = await t.fecharTudo();
  assert.deepEqual(pedido.payments, []);
  assert.equal(t.document.getElementById('resForma').textContent, 'Entrou 150 · Pix · Joana');
  // Retomada depois de recarregar: o pedido volta do registro, sem prévia, e o rótulo sai do cadastro.
  const storage = armazenamentoEmMemoria();
  const caiu = await abrirComCarteira({ credito: 1000, preview: comFormas, storage, enviar: () => { throw new Error('sem resposta'); } });
  caiu.usar(1000); caiu.receber(150);
  await caiu.fecharTudo();
  const r = await montarCheckout(sessao, storage.transacao, () => ({ saved: { comandoId: 'fechada-01' } }), { vazia: true });
  await r.mod.simular(); // mostra a pendência
  await r.document.getElementById('btnRetomarFechamento').click();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(r.document.getElementById('resForma').textContent, 'Entrou 150 · Pix · Joana');
});

// O saldo mudou depois de aberta a comanda: a recusa relê a conta, e a tela oferece o que vale agora.
test('recusa por saldo relê a conta na conferência e no fechamento, e a pessoa consegue seguir', async () => {
  const recusar = (code, extra = {}) => { throw Object.assign(new Error(code), { code, status: 422, details: { checkoutNotCommitted: true }, ...extra }); };
  const espera = () => new Promise(r => setTimeout(r, 5));
  const servidorDe = conta => b => {
    if ((b.carteira?.resgateCentavos || 0) > conta.credito) recusar('INSUFFICIENT_WALLET_BALANCE');
    if (b.carteira?.fiadoCentavos && conta.credito > b.carteira.resgateCentavos) recusar('CREDITO_DISPONIVEL');
    return comoServidor(b);
  };
  // A: entrou crédito depois de abrir.
  const entrou = { credito: 0 };
  const a = await abrirComCarteira({ contaNoServidor: entrou, limite: 5000, preview: servidorDe(entrou) });
  entrou.credito = 300;
  a.receber(400);
  await a.fixtureSimular(); await espera();
  assert.equal(a.carteira.creditoAntesDoFiado(), 300, 'a tela passa a oferecer o crédito novo');
  a.usar(300);
  assert.deepEqual(dinheiroECarteira(await a.fecharTudo())[1], parte(300, 300, 0));
  // B: o crédito que a tela via acabou; o fiado volta a ser possível.
  const saiu = { credito: 300 };
  const b = await abrirComCarteira({ contaNoServidor: saiu, limite: 5000, preview: servidorDe(saiu) });
  saiu.credito = 0;
  b.receber(400); b.usar(300);
  await b.fixtureSimular(); await espera();
  assert.equal(b.carteira.creditoAntesDoFiado(), 0);
  b.receber(400);
  assert.deepEqual(dinheiroECarteira(await b.fecharTudo())[1], parte(0, 600, 0));
  // C: mudou entre a conferência e o fechamento.
  const meio = { credito: 0 };
  let recusou = false;
  const c = await abrirComCarteira({ contaNoServidor: meio, limite: 5000,
    enviar: () => { if (!recusou) { recusou = true; meio.credito = 300; recusar('CREDITO_DISPONIVEL'); } return { saved: { comandoId: 'fechada-01' } }; } });
  c.receber(400);
  await c.fecharTudo(); await espera();
  assert.equal(c.carteira.creditoAntesDoFiado(), 300);
});

const dinheiroECarteira = p => [p.payments, p.carteira];
const parte = (resgateCentavos, fiadoCentavos, trocoCentavos, trocoFormaCode = null) => ({ resgateCentavos, fiadoCentavos, trocoCentavos, trocoFormaCode });

test('crédito, fiado e troco vão no próprio fechamento; payments leva só o dinheiro que entrou', async () => {
  const pix = v => [{ formaCode: 'pix', valorCentavos: v }];
  for (const [nome, preparar, esperado, entrou] of [
    ['sem carteira', () => {}, [pix(1000), null], 1000],
    ['fiado parcial', t => t.receber(400), [pix(400), parte(0, 600, 0)], 400],
    ['fiado inteiro', t => t.receber(0), [[], parte(0, 1000, 0)], 0],
    ['crédito parcial', t => t.usar(300), [pix(700), parte(300, 0, 0)], 700],
    ['crédito inteiro, sem escolher forma', t => { t.usar(1000); t.state.fuzzyForma.setValue(null); }, [[], parte(1000, 0, 0)], 0],
    ['crédito inteiro e troco', t => { t.usar(1000); t.receber(100); }, [[], parte(1000, 0, 100, 'pix')], 100],
    ['troco', t => t.receber(1500), [pix(1000), parte(0, 0, 500, 'pix')], 1500],
    ['crédito e troco', t => { t.usar(300); t.receber(1000); }, [pix(700), parte(300, 0, 300, 'pix')], 1000],
    ['dividido', t => { t.usar(200); t.receber(900); t.state.splitEnabled = true; t.state.splits = [{ method: 'dinheiro', amount: '3,00' }, { method: 'pix', amount: '' }]; },
      [[{ formaCode: 'dinheiro', valorCentavos: 300 }, { formaCode: 'pix', valorCentavos: 500 }], parte(200, 0, 100, 'dinheiro')], 900]
  ]) {
    const tela = await abrirComCarteira({ credito: /fiado/.test(nome) ? 0 : 1000, limite: 5000 });
    preparar(tela);
    assert.deepEqual(dinheiroECarteira(await tela.fecharTudo()), esperado, nome + ' ' + JSON.stringify(tela.avisos));
    const { resValor, resForma } = Object.fromEntries(['resValor', 'resForma'].map(id => [id, tela.document.getElementById(id).textContent]));
    assert.equal(resValor, '1000', nome + ': o número grande é o total da comanda');
    assert.match(resForma, entrou === 1000 ? /^(?!.*Entrou)/ : entrou ? new RegExp('^Entrou ' + entrou + ' · ') : /^Nada recebido agora/, nome + ': se entrou outro valor, a tela diz quanto');
    const eco = tela.chamadas.filter(c => c.rota === '/contas/checkout/ecossistema');
    assert.deepEqual(eco.map(c => Object.keys(c.opcoes.body)), [['comandoId', 'clienteId', 'cashbackOffPeak', 'idempotencyKey']], nome + ': a segunda chamada é só cashback');
  }
});

test('troco acima do teto do servidor avisa na tela e não segue; no teto, fecha', async () => {
  const tela = await abrirComCarteira({ limite: 5000, tetoTroco: 500 });
  tela.receber(1501);
  assert.match(tela.document.getElementById('coDeltaErro').textContent, /até 500 de troco/);
  await tela.fecharTudo();
  assert.deepEqual([tela.previews.length, tela.pedidos.length], [0, 0], 'nada é enviado');
  tela.receber(1500);
  assert.equal(tela.document.getElementById('coDeltaErro').textContent, '');
  assert.deepEqual(dinheiroECarteira(await tela.fecharTudo())[1], parte(0, 0, 500, 'pix'));
});

test('mudar o crédito ou o valor recebido depois de simular exige simular de novo', async () => {
  const tela = await abrirComCarteira({ limite: 5000 });
  await tela.mod.simular();
  assert.equal(tela.document.getElementById('btnFechar').disabled, false);
  tela.receber(400);
  assert.equal(tela.document.getElementById('btnFechar').disabled, true);
  await tela.mod.fechar();
  assert.equal(tela.pedidos.length, 0);
  assert.deepEqual(dinheiroECarteira(await tela.fecharTudo())[1], parte(0, 600, 0));
});

test('o destaque do resumo é o que entra agora; servidor sem a carteira na resposta não fecha', async () => {
  const tela = await abrirComCarteira({ credito: 300, limite: 5000 });
  tela.usar(300);
  tela.receber(900);
  await tela.mod.simular();
  assert.equal(tela.document.getElementById('pvRecebido').textContent, '900');
  const antigo = await abrirComCarteira({ limite: 5000, preview: b => ({ ...comoServidor(b), carteira: undefined }) });
  antigo.receber(1500);
  await antigo.fecharTudo();
  assert.equal(antigo.pedidos.length, 0);
  assert.match(antigo.avisos.at(-1)[0], /ainda não confirma/);
});

test('sem a permissão ou acima do limite nada de carteira é enviado', async () => {
  const semPermissao = await abrirComCarteira({ credito: 1000, limite: 5000, permissao: false });
  semPermissao.campo.centavos = 0;
  assert.deepEqual(dinheiroECarteira(await semPermissao.fecharTudo()), [[{ formaCode: 'pix', valorCentavos: 1000 }], null]);
  assert.equal(semPermissao.document.getElementById('coDeltaDetails').classList.contains('hidden'), true);
  const semLimite = await abrirComCarteira({ limite: 500 });
  semLimite.receber(400);
  await semLimite.mod.simular();
  assert.equal(semLimite.previews.length, 0);
  assert.match(semLimite.avisos.at(-1)[0], /excede o limite/);
});

test('total corrigido pelo servidor refaz a divisão; resposta perdida retoma o mesmo pedido, com a carteira', async () => {
  const storage = armazenamentoEmMemoria();
  let recusou = false;
  const tela = await abrirComCarteira({ limite: 5000, storage, preview: b => {
    if (comoServidor(b).totals.totalRecebidoCentavos === 1200) return comoServidor(b);
    recusou = true;
    throw Object.assign(new Error('total'), { code: 'PAYMENT_TOTAL_MISMATCH', details: { expectedTotal: 1200 } });
  }, enviar: () => { throw new Error('sem resposta'); } });
  tela.receber(400);
  const enviado = await tela.fecharTudo();
  assert.equal(recusou, true);
  assert.deepEqual(dinheiroECarteira(enviado), [[{ formaCode: 'pix', valorCentavos: 400 }], parte(0, 800, 0)]);
  assert.match(tela.document.getElementById('checkoutPendenteTotal').textContent, /1200 \| Fiado · 800/);
  const reaberta = await abrirComCarteira({ limite: 5000, storage });
  await reaberta.mod.simular();
  await reaberta.document.getElementById('btnRetomarFechamento').click();
  assert.deepEqual(reaberta.pedidos, [enviado]);
  assert.equal(storage.valores.size, 0);
});

// ---- Depois de fechar: só o resultado, e o retorno do cliente em dia aberto ----
test('fechar esconde o formulário e avisa o retorno; sair e qualquer edição desfazem os dois', async () => {
  const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => ({ saved: { comandoId: 'fechada-02' } }));
  const avisos = [];
  f.stateBus.addEventListener('checkout:resultado', e => avisos.push(e.detail));
  const fechada = () => f.document.getElementById('coGrade').classList.contains('co-fechada');
  f.state.fuzzyCliente.setValue('cliente-1');
  await f.mod.simular();
  assert.equal(fechada(), false);
  await f.mod.fechar();
  assert.equal(fechada(), true);
  assert.equal(visivel(f, 'cardResultado'), true);
  assert.match(f.document.getElementById('resForma').textContent, /Pix · Joana/);
  assert.deepEqual([avisos.at(-1).clienteId, avisos.at(-1).itens.map(i => i.servicoId)], ['cliente-1', ['serv-1']]);
  const saidas = [];
  f.stateBus.addEventListener('checkout:sair', e => saidas.push(e.detail.titulo));
  f.document.getElementById('btnSairDaComanda').click();
  assert.match(saidas.join(), /^Comanda fechada, \d/);
  assert.equal(fechada(), false);
  assert.equal(visivel(f, 'cardResultado'), false);
  assert.equal(avisos.at(-1), null);
});

test('preço combinado e cortesia: a escolha chega à conferência, ao fechamento e à recuperação; trocar o serviço volta à tabela', async () => {
  // O servidor de teste recalcula como o de verdade: a tela manda a escolha, nunca o preço solto.
  const preco = i => (i.ajustePreco ? i.ajustePreco.valorCentavos ?? 0 : 1000);
  const preview = p => ({ revisaoFinanceira: 'r', totals: { totalRecebidoCentavos: p.itens.reduce((t, i) => t + preco(i), 0) } });
  const rascunhos = armazenamentoEmMemoria();
  const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => ({}), { preview, rascunhos: rascunhos.transacao,
    catalogo: c => c.servicos.push({ id: 'serv-2', nome: 'Barba', valor_centavos: 700 }) });
  const conferir = async () => { await f.mod.simular(); return f.chamadas.filter(c => c.rota === '/checkout/preview').at(-1).opcoes.body; };
  assert.ok(!('ajustePreco' in (await conferir()).itens[0]), 'sem ajuste, o pedido é o de antes');

  f.mod.mudarPreco(0, 1500);
  assert.equal(visivel(f, 'cardPreview'), false, 'mudar o preço derruba a conferência anterior');
  let pedido = await conferir();
  assert.deepEqual([pedido.itens[0].ajustePreco, pedido.payments[0].valorCentavos], [{ tipo: 'combinado', valorCentavos: 1500 }, 1500]);

  f.mod.mudarPreco(0, 0);
  pedido = await conferir();
  assert.deepEqual([pedido.itens[0].ajustePreco, pedido.payments], [{ tipo: 'cortesia' }, []], 'zero vira cortesia, sem pagamento');
  assert.deepEqual([f.mod.situacaoDaComanda().semCobranca, f.mod.situacaoDaComanda().cortesia], [true, true]);
  await f.mod.fechar();
  assert.deepEqual(f.chamadas.find(c => c.rota === '/checkout/close').opcoes.body.itens[0].ajustePreco, { tipo: 'cortesia' });

  const g = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => ({}), { preview, catalogo: c => c.servicos.push({ id: 'serv-2', nome: 'Barba', valor_centavos: 700 }) });
  const item = () => g.state.comandaItens[0];
  g.mod.mudarPreco(0, 1500);
  g.mod.mudarPreco(0, 1000);
  assert.equal(item().ajustePreco, undefined, 'o preço de tabela não é ajuste');
  for (const invalido of [-1, 10.5, '900', undefined]) g.mod.mudarPreco(0, invalido);
  assert.equal(item().ajustePreco, undefined);
  g.mod.mudarPreco(0, 0);
  g.mod.mudarPreco(0, null);
  assert.equal(item().ajustePreco, undefined, 'dá para voltar à tabela');
  g.mod.mudarPreco(0, 1500);
  g.mod.trocarServico(0, 'serv-2');
  assert.equal(item().ajustePreco, undefined, 'o preço era do serviço que saiu');
  const voltou = () => g.avisos.filter(([texto]) => /voltou à tabela/.test(texto)).length;
  assert.equal(voltou(), 1, 'a tela avisa que o preço combinado saiu com o serviço');
  g.mod.trocarServico(0, 'serv-1');
  assert.equal(voltou(), 1, 'sem preço combinado, não há o que avisar');
  g.mod.mudarPreco(0, 0);
  g.state.fuzzyCliente.setValue('cliente-1');
  g.mod.onCheckoutFieldChanged('cliente');
  assert.deepEqual(item().ajustePreco, { tipo: 'cortesia' }, 'escolher o cliente depois não desfaz a cortesia');
  g.state.fuzzyCliente.setValue('cliente-2');
  g.mod.onCheckoutFieldChanged('cliente');
  assert.equal(item().ajustePreco, undefined, 'a cortesia de uma pessoa não passa para outra');
  assert.equal(voltou(), 2, 'a tela avisa que a cortesia saiu com o cliente');
});

test('item com preço combinado não consulta nem usa o plano; voltar à tabela consulta de novo', async () => {
  const consultas = [];
  const cobertura = rota => { consultas.push(rota); return { melhor: { assinaturaId: 'ass-1', planoNome: 'Clube', situacaoUso: 'coberto', coberto: true, cobrarCentavos: 0, precoTabelaCentavos: 1000, consomeUso: true, usoDoCiclo: { usados: 0, limite: 4 } } }; };
  const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => ({}), { cobertura });
  f.mod.mudarPreco(0, 800);
  f.state.fuzzyCliente.setValue('cliente-1'); // o preço já combinado fica quando o cliente é identificado
  f.mod.renderComandaItens();
  await new Promise(setImmediate);
  assert.equal(consultas.length, 0);
  assert.equal(f.state.comandaItens[0].assinaturaId, undefined);
  f.mod.mudarPreco(0, null);
  await new Promise(setImmediate);
  assert.equal(f.state.comandaItens[0].assinaturaId, 'ass-1');
  f.mod.mudarPreco(0, 800);
  assert.equal(f.state.comandaItens[0].ajustePreco, undefined, 'com o plano no item, primeiro se dispensa o plano');
});

test('sem internet, o botão fica parado e diz por quê; volta com a conexão', async () => {
  let offline = true;
  const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => ({}), { extras: { _isOfflineCheckoutBlocked: () => offline } });
  const btn = f.document.getElementById('btnSimular');
  f.mod.updateSubmitButtonState();
  assert.deepEqual([btn.disabled, btn.textContent], [true, 'Fechar quando a internet voltar']);
  offline = false;
  f.mod.updateSubmitButtonState();
  assert.deepEqual([btn.disabled, btn.textContent], [false, 'Conferir o total']);
});

test('retorno: dias abertos mais perto da data, hora mais perto da de costume, e outra pessoa só à parte', async () => {
  const { acharHorarios, diasEmVolta } = await import(pathToFileURL(resolve(raiz, 'apps/business/js/ui/retornoCliente.js')).href);
  assert.deepEqual(diasEmVolta('2027-01-01', 2), ['2027-01-01', '2027-01-02', '2026-12-31', '2027-01-03', '2026-12-30']);
  const vaga = inicio => ({ inicio, etapas: [] });
  const agenda = { '2026-12-31': { opcoes: [vaga('09:00'), vaga('13:30'), vaga('18:00')] }, '2027-01-02': { opcoes: [vaga('10:00')], semOpcaoComEscolhido: true, alternativas: true }, '2027-01-04': { opcoes: [vaga('15:00')] } };
  const consultas = [];
  const achar = dados => { consultas.length = 0; return acharHorarios({ alvo: '2027-01-01', hora: '14:00', itens: [], consultar: async ({ data }) => { consultas.push(data); return dados[data] || { opcoes: [] }; } }); };
  const { certos, outros } = await achar(agenda);
  assert.deepEqual(certos.map(o => [o.data, o.inicio]), [['2026-12-31', '13:30'], ['2027-01-04', '15:00']]);
  assert.deepEqual(outros.map(o => o.data), ['2027-01-02']);
  assert.equal(consultas.length, 11, 'agenda quase cheia: para no alcance de 5 dias');
  const aberta = Object.fromEntries(diasEmVolta('2027-01-01').map(d => [d, { opcoes: [vaga('14:00')] }]));
  assert.deepEqual((await achar(aberta)).certos.map(o => o.data), ['2026-12-31', '2027-01-01', '2027-01-02']);
  assert.equal(consultas.length, 3, 'agenda aberta: uma rodada de consultas basta');
});

test('P0 #324: identificar cliente de horário anônimo conserva o vínculo no fechamento', async () => {
  const fixture = await montarCheckout(sessao, armazenamentoEmMemoria().transacao,
    () => ({ saved: { comandoId: 'venda-324' }, vinculoAgenda: { aplicado: true } }), { vazia: true });
  await fixture.mod.prefillCheckoutFromAgendamento({ ...agendaA, cliente_id: null });
  fixture.state.fuzzyCliente.setValue('cliente-1');
  fixture.mod.onCheckoutFieldChanged('cliente');
  assert.equal(fixture.state.agendamentoIdParaCheckout, agendaA.id);
  fixture.state.fuzzyForma.setValue('pix');
  await fixture.mod.simular();
  await fixture.mod.fechar();
  const close = fixture.chamadas.find(c => c.rota === '/checkout/close');
  assert.equal(close.opcoes.body.agendamentoId, agendaA.id);
  assert.equal(close.opcoes.body.clienteId, 'cliente-1');
});

test('P0 #324: horário com titular mantém a regra de troca explícita', async () => {
  const fixture = await montarCheckout(sessao, armazenamentoEmMemoria().transacao,
    () => assert.fail('não deve gravar'), { vazia: true, confirmar: () => false });
  await fixture.mod.prefillCheckoutFromAgendamento(agendaA);
  fixture.state.fuzzyCliente.setValue('cliente-2');
  fixture.mod.onCheckoutFieldChanged('cliente');
  assert.equal(fixture.state.fuzzyCliente.getValue(), agendaA.cliente_id);
  assert.equal(fixture.state.agendamentoIdParaCheckout, agendaA.id);
});

test('identificar o cliente de horário anônimo mantém a cortesia e o vínculo; trocar esse cliente desfaz e avisa', async () => {
  const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => ({}), { vazia: true,
    preview: () => ({ revisaoFinanceira: 'r', totals: { totalRecebidoCentavos: 0 } }) });
  await f.mod.prefillCheckoutFromAgendamento({ ...agendaA, cliente_id: null });
  f.mod.mudarPreco(0, 0);
  f.state.fuzzyCliente.setValue('cliente-1');
  f.mod.onCheckoutFieldChanged('cliente');
  const voltou = () => f.avisos.filter(([texto]) => /voltou à tabela/.test(texto)).length;
  assert.equal(voltou(), 0);
  await f.mod.simular();
  const pedido = f.chamadas.filter(c => c.rota === '/checkout/preview').at(-1).opcoes.body;
  assert.deepEqual([pedido.agendamentoId, pedido.clienteId, pedido.itens[0].ajustePreco], [agendaA.id, 'cliente-1', { tipo: 'cortesia' }]);
  f.state.fuzzyCliente.setValue('cliente-2');
  f.mod.onCheckoutFieldChanged('cliente');
  assert.equal(f.state.comandaItens[0].ajustePreco, undefined);
  assert.equal(voltou(), 1);
});

test('preço combinado espera a resposta do plano; sem resposta, só depois de dispensar o plano', async () => {
  const cobre = { melhor: { assinaturaId: 'ass-1', planoNome: 'Clube', situacaoUso: 'coberto', coberto: true, cobrarCentavos: 0, precoTabelaCentavos: 1000, consomeUso: true, usoDoCiclo: { usados: 0, limite: 4 } } };
  for (const [resposta, depois] of [[cobre, null], [{ melhor: null }, null], [null, 'indisponivel']]) {
    let responder;
    const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => ({}), { cobertura: () => new Promise(ok => { responder = ok; }) });
    const item = () => f.state.comandaItens[0];
    f.state.fuzzyCliente.setValue('cliente-1');
    f.mod.onCheckoutFieldChanged('cliente');
    assert.equal(f.mod.planoSemResposta(item()), 'consultando');
    for (const centavos of [800, 0]) f.mod.mudarPreco(0, centavos);
    assert.equal(item().ajustePreco, undefined, 'antes da resposta, o preço não dispensa o plano');
    responder(resposta);
    await new Promise(setImmediate);
    assert.equal(f.mod.planoSemResposta(item()), depois);
    if (resposta === cobre) assert.equal(item().assinaturaId, 'ass-1', 'o plano do cliente vale');
    if (!resposta) f.mod.mudarPreco(0, 800);
    if (!resposta) assert.equal(item().ajustePreco, undefined);
    if (resposta !== cobre && resposta) {
      f.mod.mudarPreco(0, 800);
      assert.deepEqual(item().ajustePreco, { tipo: 'combinado', valorCentavos: 800 }, 'sem plano, o preço vale direto');
      continue;
    }
    f.mod.dispensarPlano(0);
    f.mod.mudarPreco(0, 800);
    assert.deepEqual(item().ajustePreco, { tipo: 'combinado', valorCentavos: 800 }, 'dispensar o plano libera o preço');
  }
});

test('327: identificação persistida muda mesma agenda, troca/desfaz com prova e sem fechar enquanto aguarda', async () => {
  // Extras não mudam a UI real; trocamos somente a resposta do transporte da identificação.
  const horario = { ...agendaA, cliente_id: null, status: 'confirmado' };
  let atual = null;
  let podeEditar = true;
  let anteriorEvento = null;
  let liberar;
  const primeiraResposta = new Promise(resolve => { liberar = resolve; });
  const pedidos = [];
  const toasts = [];
  const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => assert.fail('não deve fechar'), {
    vazia: true,
    extras: { sessionPode: codigo => codigo === 'agenda:editar' ? podeEditar : codigo === 'comanda:preco', findAgendaItemById: id => id === horario.id ? horario : null,
      showToast: t => toasts.push(t), api: async (rota, opcoes) => {
        if (rota.endsWith('/identificar-cliente')) {
          const body = opcoes.body;
          pedidos.push(body);
          assert.equal(body.anteriorId, atual);
          assert.equal(body.eventoId, anteriorEvento);
          if (pedidos.length === 1) await primeiraResposta;
          atual = body.clienteId;
          anteriorEvento = atual ? 'evento-' + pedidos.length : null;
          return { id: horario.id, cliente_id: atual, eventoId: 'evento-' + pedidos.length };
        }
        if (rota === '/checkout/close') assert.fail('não deve fechar');
        return { servicos: [], produtos: [] };
      }
    }
  });
  await f.mod.prefillCheckoutFromAgendamento(horario);
  f.mod.mudarPreco(0, 0);
  assert.deepEqual(f.state.comandaItens[0].ajustePreco, { tipo: 'cortesia' });
  f.state.fuzzyCliente.setValue('cliente-1');
  const pendente = f.mod.onCheckoutFieldChanged('cliente');
  assert.equal(horario.cliente_id, null);
  assert.equal(f.mod.situacaoDaComanda().ocupada, true);
  await f.mod.fechar();
  liberar(); await pendente;
  assert.equal(horario.cliente_id, 'cliente-1');
  assert.deepEqual(f.state.comandaItens[0].ajustePreco, { tipo: 'cortesia' }, 'primeira identificação preserva a cortesia');
  assert.equal(f.state.agendamentoIdParaCheckout, horario.id);
  podeEditar = false;
  f.state.fuzzyCliente.setValue('cliente-2'); await f.mod.onCheckoutFieldChanged('cliente');
  assert.equal(f.state.fuzzyCliente.getValue(), 'cliente-1', 'sem edição, não exibe titular divergente');
  assert.equal(horario.cliente_id, 'cliente-1');
  assert.equal(pedidos.length, 1);
  assert.deepEqual(f.state.comandaItens[0].ajustePreco, { tipo: 'cortesia' });
  podeEditar = true;
  f.state.fuzzyCliente.setValue('cliente-2'); await f.mod.onCheckoutFieldChanged('cliente');
  assert.equal(horario.cliente_id, 'cliente-2');
  assert.equal(f.state.comandaItens[0].ajustePreco, undefined, 'troca confirmada não herda cortesia');
  toasts[0].action.onClick(); await Promise.resolve();
  assert.equal(pedidos.length, 2, 'desfazer antigo não muda a segunda escolha');
  f.state.fuzzyCliente.setValue(null); await f.mod.onCheckoutFieldChanged('cliente');
  assert.equal(horario.cliente_id, null);
  assert.equal(f.state.agendamentoIdParaCheckout, horario.id);
  assert.equal(pedidos.length, 3);
});


test('327: resposta perdida repete a mesma chave, e logout durante a espera não repete nem altera outra sessão', async () => {
  const horario = { ...agendaA, cliente_id: null };
  let contagem = 0;
  const pedidos = [];
  const f = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => assert.fail('não deve fechar'), { vazia: true,
    extras: { sessionPode: codigo => codigo === 'agenda:editar', findAgendaItemById: id => id === horario.id ? horario : null,
      api: async (rota, opcoes) => {
        if (!rota.endsWith('/identificar-cliente')) return { servicos: [], produtos: [] };
        pedidos.push(opcoes.body);
        if (++contagem === 1) throw new Error('resposta perdida');
        return { id: horario.id, cliente_id: 'cliente-1', eventoId: 'e1' };
      }
    } });
  await f.mod.prefillCheckoutFromAgendamento(horario);
  f.state.fuzzyCliente.setValue('cliente-1'); await f.mod.onCheckoutFieldChanged('cliente');
  assert.equal(pedidos.length, 2);
  assert.deepEqual(pedidos[0], pedidos[1]);
  assert.equal(horario.cliente_id, 'cliente-1');
  let rejeitar;
  const falhou = new Promise((_, reject) => { rejeitar = reject; });
  let enviou = 0;
  const outro = { ...agendaA, cliente_id: null };
  const g = await montarCheckout(sessao, armazenamentoEmMemoria().transacao, () => assert.fail('não deve fechar'), { vazia: true,
    extras: { sessionPode: codigo => codigo === 'agenda:editar', findAgendaItemById: id => id === outro.id ? outro : null,
      api: async rota => { if (rota.endsWith('/identificar-cliente')) { enviou++; return falhou; } return { servicos: [], produtos: [] }; }
    } });
  await g.mod.prefillCheckoutFromAgendamento(outro);
  g.state.fuzzyCliente.setValue('cliente-1'); const aguardando = g.mod.onCheckoutFieldChanged('cliente');
  g.sair(); rejeitar(new Error('rede')); await aguardando;
  assert.equal(enviou, 1);
  assert.equal(outro.cliente_id, null);
});
