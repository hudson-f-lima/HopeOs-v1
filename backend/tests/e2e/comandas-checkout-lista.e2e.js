// Comandas → checkout direto da lista, item da agenda visível desde a entrada (HOPE-CHECKOUT-UX-LAB-01).
// Só dados sintéticos. Roda sob a CSP de produção. Controles negativos (26/12/2026): sem o item na
// entrada e sem preservar o rascunho intacto, cada um reprova. Tela de blocos (27/12/2026): somar é "Outro item",
// trocar é tocar no item; nada fica pela metade em campo.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { autorizacaoAdmin } = require('./sessao-fixture');
const { buscarEm, escolherCliente, adicionarItem, trocarQuemFez, removerItem, escolherForma, esperarConferido, fecharComanda } = require('./montar-comanda');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const uid = n => `9${n}000000-0000-4000-8000-000000000000`;
const BARBA = '9b000000-0000-4000-8000-000000000000', PEZINHO = uid(1), UNICO = uid(2), GRUPO = uid(3), AG1 = uid(4), AG2 = uid(5), AG3 = uid(6);
const CLIENTE_HTML = '9a100000-0000-4000-8000-000000000000', AG_HTML = '9a200000-0000-4000-8000-000000000000';
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => assert.equal((await fetch(`${API}/__db/${t}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas)
})).status, 200);
const caixa = c => c.filter(m => m.tipo === 'entrada_pagamento').map(m => m.valor_centavos);

async function entrar(b, papel, erros) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', e => erros.push(e.message));
  p.on('console', m => { if (/Content Security Policy/i.test(m.text())) erros.push(m.text()); });
  p.on('response', r => { if (r.status() >= 400 && r.url().startsWith(API)) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await p.goto(BASE);
  await p.fill('#loginEmail', `${papel}@dev.local`);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)');
  return p;
}

const direto = (p, id) => p.locator(`[data-comandas-checkout="${id}"]`);
const itens = p => p.locator('#coItensLista [data-item]');
// Medição atômica: a consulta de cobertura redesenha a lista e desprenderia um handle do Playwright.
const visivelSemRolar = async (p, quantos) => {
  const m = await p.evaluate(() => ({
    rolagem: window.scrollY,
    fundos: [...document.querySelectorAll('#coItensLista [data-item]')].map(e => e.getBoundingClientRect().bottom),
    nav: document.querySelector('#navCheckout').closest('nav').getBoundingClientRect().top
  }));
  assert.equal(m.fundos.length, quantos);
  assert.ok(m.rolagem === 0 && m.fundos.every(f => f > 0 && f <= m.nav), `itens visíveis sem rolar ${JSON.stringify(m)}`);
};

(async () => {
  assert.equal((await fetch(`${API}/api/formas-pagamento`, {
    method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'dinheiro', label: 'Dinheiro' })
  })).status < 300, true);
  const empresa = (await db('empresas'))[0].id;
  const bruno = (await db('profissionais')).find(x => x.nome === 'Bruno');
  const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const corte = (await db('servicos')).find(x => x.nome === 'Corte');
  const agAna = (await db('agendamentos')).find(a => a.data === HOJE && a.profissional_id === ana.id);
  const agSeedBruno = (await db('agendamentos')).find(a => a.data === HOJE && a.profissional_id === bruno.id);
  await plantar('servicos', [{ ...corte, id: PEZINHO, nome: 'Pezinho', valor_centavos: 2000, comissao_pct: 50 }]);
  await plantar('profissional_servicos', [{ empresa_id: empresa, profissional_id: bruno.id, servico_id: PEZINHO }]);
  await plantar('clientes', [
    { id: UNICO, empresa_id: empresa, nome: 'Sintetico Unico', ativo: true },
    { id: GRUPO, empresa_id: empresa, nome: 'Sintetico Grupo', ativo: true },
    // Casos de troca/soma/sem profissional. Antes do login: o catálogo de clientes carrega na entrada.
    ...[['a', 'Sintetico Troca'], ['b', 'Sintetico Soma'], ['c', 'Sintetico SemProf'], ['9', 'Sintetico Edicao'], ['8', 'Sintetico Vendedor']].map(([n, nome]) => ({ id: uid(n), empresa_id: empresa, nome, ativo: true })),
    { id: CLIENTE_HTML, empresa_id: empresa, nome: 'Sintetico Html', ativo: true }
  ]);
  const ag = (id, cliente, horario) => ({ id, empresa_id: empresa, profissional_id: bruno.id, servico_id: PEZINHO,
    cliente_id: cliente, data: HOJE, horario, duracao_min: 30, status: 'agendado', valor_centavos: 2000 });
  await plantar('agendamentos', [ag(AG1, UNICO, '15:00:00'), ag(AG2, GRUPO, '16:00:00'), ag(AG3, GRUPO, '17:00:00')]);

  // Barba: catálogo R$ 55,00 e R$ 65,00 com Bruno (preço por profissional, como no atendimento real).
  await plantar('servicos', [{ ...corte, id: BARBA, nome: 'Barba Sintetica', valor_centavos: 5500 }]);
  await plantar('profissional_servicos', [bruno, ana].map(x => ({ empresa_id: empresa, profissional_id: x.id, servico_id: BARBA })));
  assert.equal((await fetch(`${API}/api/profissionais/${bruno.id}/servicos/${BARBA}/override`, {
    method: 'PATCH', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' },
    body: JSON.stringify({ valorCentavos: 6500 })
  })).status, 200);

  const browser = await chromium.launch();
  const erros = [];
  try {
    // RBAC: o profissional com agenda:ver da equipe só ganha o atalho no próprio atendimento.
    const admin = await entrar(browser, 'admin', erros);
    const membro = (await db('empresa_memberships')).find(m => m.role === 'profissional');
    await admin.evaluate(async id => {
      const { api } = await import('/js/api.js');
      await api('/equipe/permissoes/' + id, { method: 'PUT', body: { permissoes: ['agenda:ver'] } });
    }, membro.id);
    const cera = await admin.evaluate(async () => {
      const { api } = await import('/js/api.js');
      return api('/produtos', { method: 'POST', body: { nome: 'Cera Sintetica', custoCentavos: 500, precoVendaCentavos: 1000, estoqueInicial: 5, comissaoPct: 10 } });
    });
    const prof = await entrar(browser, 'profissional', erros);
    await prof.click('#navCheckout');
    await prof.locator(`[data-comandas-agenda="${agSeedBruno.id}"]`).waitFor();
    assert.equal(await direto(prof, agSeedBruno.id).count(), 0, 'sem atalho no atendimento de colega');
    assert.equal(await direto(prof, agAna.id).count(), 1, 'atalho no próprio atendimento');

    const p = await entrar(browser, 'recepcao', erros);
    const posts = [];
    p.on('request', r => {
      if (r.method() === 'POST' && r.url().startsWith(API)) posts.push([new URL(r.url()).pathname, r.postDataJSON()]);
    });
    let toques = 0;
    const tocar = async alvo => { toques++; await (typeof alvo === 'string' ? p.click(alvo) : alvo.click()); };

    await tocar('#navCheckout');
    await direto(p, AG1).waitFor();
    const caixaBtn = await direto(p, AG1).boundingBox();
    assert.ok(caixaBtn.width >= 44 && caixaBtn.height >= 44, 'alvo do atalho >= 44px');
    assert.match(await direto(p, AG1).getAttribute('aria-label'), /Sintetico Unico/);
    assert.equal(await p.locator('#comandasRegistros [style]').count(), 0, 'sem estilo inline');

    await tocar(direto(p, AG1));
    await p.locator('#comandasCheckout').waitFor();
    assert.equal(await itens(p).count(), 1, 'item da agenda visível na entrada');
    assert.match(await itens(p).innerText(), /Pezinho\s+Bruno[\s\S]*20,00/);
    assert.equal(await p.textContent('#coTileColaboradorNome'), 'Bruno');
    assert.match(await p.textContent('#coVinculo'), /15:00/, 'o bloco Cliente diz o horário da agenda');
    await visivelSemRolar(p, 1);

    // Voltar devolve o foco à linha; reabrir não duplica.
    await p.click('#btnVoltarCheckoutComandas');
    await direto(p, AG1).waitFor();
    assert.equal(await p.locator(`[data-comandas-agenda="${AG1}"]`).evaluate(el => el === document.activeElement), true);
    await direto(p, AG1).click();
    assert.equal(await itens(p).count(), 1);

    // Remover o item não mexe na agenda e não deixa conferir uma comanda vazia.
    await removerItem(p, 0);
    assert.equal(await itens(p).count(), 0);
    assert.equal(await p.textContent('#btnFalta'), 'Adicione um serviço ou produto');
    await p.waitForTimeout(600);
    assert.equal(posts.length, 0);
    assert.equal((await db('agendamentos')).find(a => a.id === AG1).status, 'agendado');

    // Outro atendimento sem edição pendente abre direto; voltar ao primeiro reconstrói o item.
    await p.click('#btnVoltarCheckoutComandas');
    let perguntas = 0;
    p.on('dialog', d => { perguntas++; d.accept(); });
    await direto(p, AG2).click();
    await p.click('#btnVoltarCheckoutComandas');
    await direto(p, AG1).click();
    assert.equal(perguntas, 1, 'só o rascunho editado (item removido) pede confirmação');
    assert.equal(await itens(p).count(), 1);

    await tocar('#coTilePagamento');
    await tocar('#coFormaChips [data-forma-chip="dinheiro"]');
    await esperarConferido(p);
    assert.equal(posts.filter(x => x[0] === '/api/checkout/close').length, 0, 'conferir não fecha');
    assert.equal(posts.filter(x => x[0] === '/api/checkout/preview').length, 1, 'uma conferência só');
    assert.equal(await itens(p).count(), 1, 'conferir não duplica');
    await tocar('#btnFechar');
    await p.locator('#cardResultado').waitFor();
    assert.equal(toques, 5, 'Comandas, Abrir checkout, Pagamento, Dinheiro, Fechar');
    const corpo = posts.find(x => x[0] === '/api/checkout/close')[1];
    assert.deepEqual(corpo.itens, [{ tipo: 'servico', servicoId: PEZINHO, profissionalId: bruno.id }]);
    assert.deepEqual(corpo.payments, [{ formaCode: 'dinheiro', valorCentavos: 2000 }]);
    assert.equal(corpo.agendamentoId, AG1);
    assert.equal(corpo.agendamentoIds, undefined);
    assert.deepEqual((await db('comando_itens')).map(i => [i.valor_liquido_centavos, i.comissao_centavos]), [[2000, 1000]]);
    assert.deepEqual(caixa(await db('caixa_movimentos')), [2000]);

    // Dois serviços iguais, agendamentos distintos: remover um deixa o outro horário aberto.
    await p.click('#btnVoltarCheckoutComandas');
    await direto(p, AG2).click();
    await p.waitForFunction(() => document.querySelectorAll('#coItensLista [data-item]').length === 2);
    await visivelSemRolar(p, 2);
    await removerItem(p, 1);
    assert.deepEqual(await p.locator('#coHorariosFora [data-incluir-horario]').evaluateAll(ns => ns.map(n => n.dataset.incluirHorario)), [AG3], 'só o removido fica de fora');
    await escolherForma(p, 'dinheiro');
    await fecharComanda(p);
    const corpo2 = posts.filter(x => x[0] === '/api/checkout/close')[1][1];
    assert.equal(corpo2.agendamentoId, AG2);
    assert.equal(corpo2.agendamentoIds, undefined);
    assert.equal(corpo2.itens.length, 1);
    const agenda = await db('agendamentos');
    assert.deepEqual([AG1, AG2, AG3].map(id => agenda.find(a => a.id === id).status), ['concluido', 'concluido', 'agendado']);

    // Trocar o colaborador pelo bloco troca no item: a comissão vai para quem está na tela.
    await plantar('agendamentos', [ag(uid('d'), uid('a'), '19:00:00'), ag(uid('e'), uid('b'), '20:00:00'),
      { ...ag(uid('f'), uid('c'), '21:00:00'), profissional_id: null }, { ...ag(uid('9'), uid('9'), '22:00:00'), servico_id: BARBA }]);
    const nomes = () => itens(p).locator('.co-item-desc').evaluateAll(ns => ns.map(n => [...n.children].map(x => x.textContent).join(' · ')));
    const abrir = async agId => {
      await p.click('#btnVoltarCheckoutComandas');
      await p.click('#navCheckout'); // tocar na aba lê de novo
      await direto(p, agId).click();
      await p.locator('#comandasCheckout').waitFor();
    };
    const total = valor => p.waitForFunction(v => document.getElementById('coTotalVivo').textContent.includes(v), valor);
    const enviados = () => posts.filter(x => x[0] === '/api/checkout/close').at(-1)[1];
    await abrir(uid('9'));
    await total('65,00');
    await p.click('#coTileColaborador');
    await p.locator('#coColaboradorOpcoes [data-colaborador]').filter({ hasText: 'Ana' }).click();
    assert.deepEqual(await nomes(), ['Barba Sintetica · Ana']);
    await total('55,00');
    await escolherForma(p, 'dinheiro');
    await esperarConferido(p);
    assert.equal(posts.at(-1)[1].itens[0].profissionalId, ana.id);

    // Trocar o serviço do item: horário e colaborador ficam, o preço acompanha quem faz.
    await abrir(uid('d'));
    await itens(p).first().click();
    await p.click('#btnTrocarServico');
    await p.fill('#coBuscaItem', 'Barba Sintetica');
    assert.match(await p.locator('#coBuscaItem-options [data-value]').first().innerText(), /65,00/, 'a busca mostra o preço de quem está na comanda');
    await buscarEm(p, '#coBuscaItem', 'Barba Sintetica');
    assert.deepEqual(await nomes(), ['Barba Sintetica · Bruno']);
    await escolherForma(p, 'dinheiro');
    await total('65,00');
    await fecharComanda(p);
    assert.deepEqual(enviados().itens, [{ tipo: 'servico', servicoId: BARBA, profissionalId: bruno.id }]);
    assert.deepEqual(enviados().payments, [{ formaCode: 'dinheiro', valorCentavos: 6500 }]);
    assert.equal(enviados().agendamentoId, uid('d'));
    assert.equal(caixa(await db('caixa_movimentos')).at(-1), 6500);

    // Somar é "Outro item". A recusa do plano era do serviço antigo: não passa para o que entra no lugar.
    await abrir(uid('e'));
    await adicionarItem(p, 'Barba Sintetica');
    assert.deepEqual(await nomes(), ['Pezinho · Bruno', 'Barba Sintetica · Bruno']);
    await total('85,00');
    await p.evaluate(async () => { const { state } = await import('/js/state.js'); state.comandaItens[0].semPlano = true; });
    await itens(p).first().click(); await p.click('#btnTrocarServico'); await buscarEm(p, '#coBuscaItem', 'Corte');
    assert.deepEqual(await nomes(), ['Corte · Bruno', 'Barba Sintetica · Bruno'], 'troca só o item tocado');
    assert.equal(await p.evaluate(async () => { const { state } = await import('/js/state.js'); return state.comandaItens[0].semPlano; }), undefined);
    // Quem vendeu, escolhido de propósito, não muda quando se troca quem fez o serviço.
    await adicionarItem(p, 'Cera Sintetica', ana.nome);
    await trocarQuemFez(p, 1, ana.nome);
    await escolherForma(p, 'dinheiro');
    await esperarConferido(p);
    assert.deepEqual(posts.at(-1)[1].itens.map(i => i.profissionalId), [bruno.id, ana.id, ana.id]);
    assert.ok(cera.id || cera.data?.id, 'produto sintético criado');

    // Preço que varia entre colaboradores não é afirmado sem saber quem fez; zero é preço; ausente não se inventa.
    const precoNaBusca = async () => {
      await p.click('#btnOutroItem'); await p.fill('#coBuscaItem', 'Barba Sintetica');
      const texto = await p.locator('#coBuscaItem-options [data-value]').first().innerText();
      await p.keyboard.press('Escape');
      return texto;
    };
    await p.evaluate(async ([b, br]) => { const { state } = await import('/js/state.js'); state.catalog.profissionais.find(x => x.id === br).overrides = { [b]: { valor_centavos: 0 } }; state.fuzzyProfissional.setValue(br); }, [BARBA, bruno.id]);
    assert.match(await precoNaBusca(), /R\$\s0,00/);
    await p.evaluate(async b => { const { state } = await import('/js/state.js'); delete state.catalog.servicos.find(x => x.id === b).valor_centavos; for (const x of state.catalog.profissionais) delete x.overrides; }, BARBA);
    assert.match(await precoNaBusca(), /A confirmar/);
    await p.reload(); // devolve o catálogo real
    await p.click('#navCheckout');
    await direto(p, uid('f')).waitFor();
    await direto(p, uid('f')).click();
    await p.locator('#comandasCheckout').waitFor();

    // Horário sem profissional: o serviço aparece na lista, marcado, e nada é conferido até alguém dizer quem fez.
    assert.deepEqual(await nomes(), ['Pezinho · Falta quem fez']);
    assert.match(await precoNaBusca(), /A confirmar/);
    const antes = posts.length;
    await escolherForma(p, 'dinheiro');
    await p.waitForTimeout(600);
    assert.equal(posts.length, antes);
    assert.equal(await p.textContent('#btnFalta'), 'Escolha quem fez Pezinho');
    await p.click('#btnFalta');
    await p.locator('#coColaboradorOpcoes [data-colaborador]').filter({ hasText: 'Bruno' }).click();
    await esperarConferido(p);
    assert.deepEqual([posts.at(-1)[1].itens[0].profissionalId, posts.at(-1)[1].agendamentoId], [bruno.id, uid('f')]);

    // Trocar o cliente de um horário da agenda: pergunta, os itens ficam e a comanda segue sem o horário.
    perguntas = 0;
    await escolherCliente(p, 'Sintetico Vendedor');
    assert.equal(perguntas, 1);
    assert.deepEqual(await nomes(), ['Pezinho · Bruno']);
    assert.equal(await p.isVisible('#coVinculo'), false);
    await fecharComanda(p);
    assert.deepEqual([enviados().clienteId, enviados().agendamentoId], [uid('8'), undefined]);
    assert.equal((await db('agendamentos')).find(a => a.id === uid('f')).status, 'agendado', 'o horário de quem marcou continua aberto');

    // Nomes com HTML aparecem como texto em todos os pontos, sem criar elemento.
    await plantar('agendamentos', [ag(AG_HTML, CLIENTE_HTML, '23:30:00')]);
    await abrir(AG_HTML);
    const NOME_SERVICO = '<img data-xss="s" src="x">Barba', NOME_PRO = '<i data-xss="p">Bruno</i>', NOME_ATUAL = '<b data-xss="a">Pezinho</b>', NOME_CLIENTE = '<u data-xss="c">Html</u>';
    await p.evaluate(async ([ids, nomesComHtml]) => {
      const { state, stateBus } = await import('/js/state.js');
      [state.catalog.servicos, state.catalog.profissionais, state.catalog.servicos, state.catalog.clientes].forEach((lista, i) => { lista.find(x => x.id === ids[i]).nome = nomesComHtml[i]; });
      stateBus.dispatchEvent(new CustomEvent('catalog:updated'));
    }, [[BARBA, bruno.id, PEZINHO, CLIENTE_HTML], [NOME_SERVICO, NOME_PRO, NOME_ATUAL, NOME_CLIENTE]]);
    const semElemento = async onde => assert.equal(await p.locator('[data-xss]').count(), 0, `HTML virou elemento: ${onde}`);
    await p.waitForFunction(t => document.getElementById('coTileClienteNome').textContent === t, NOME_CLIENTE);
    assert.deepEqual([await p.textContent('#coTileColaboradorNome'), await nomes()], [NOME_PRO, [`${NOME_ATUAL} · ${NOME_PRO}`]]);
    await semElemento('blocos, itens e atalhos');
    await itens(p).first().click();
    assert.equal(await p.textContent('#dlgItemTitulo'), NOME_ATUAL);
    await semElemento('janela do item');
    await p.click('#btnTrocarServico'); await p.fill('#coBuscaItem', 'Barba');
    assert.ok((await p.locator('#coBuscaItem-options').innerText()).includes(NOME_SERVICO));
    await semElemento('busca de item');
    await buscarEm(p, '#coBuscaItem', 'Barba', 'data-xss');
    assert.deepEqual(await nomes(), [`${NOME_SERVICO} · ${NOME_PRO}`]);
    await p.click('#coTileColaborador');
    assert.ok((await p.locator('#coColaboradorOpcoes button').allTextContents()).includes(NOME_PRO));
    await semElemento('quem atendeu');
    await p.keyboard.press('Escape');
    await p.click('#coTileCliente');
    await p.fill('#coBuscaCliente', 'Html');
    assert.ok((await p.locator('#coBuscaCliente-options').innerText()).includes(NOME_CLIENTE));
    await semElemento('busca de cliente');
    await p.reload();
    await p.click('#navCheckout');
    await direto(p, AG3).waitFor();
    await direto(p, AG3).click();
    await p.locator('#comandasCheckout').waitFor();

    // Plano de assinatura (consulta simulada): a cobertura não transforma a entrada intacta em "editada".
    await plantar('agendamentos', [ag(uid(7), UNICO, '18:00:00')]);
    await p.route('**/api/assinaturas/cobertura*', r => r.fulfill({ json: { ok: true, data: { melhor: {
      assinaturaId: uid(8), planoNome: 'Sintetico', situacaoUso: 'coberto', coberto: true, cobrarCentavos: 0,
      precoTabelaCentavos: 2000, consomeUso: true, usoDoCiclo: { usados: 0, limite: 4 }, motivos: []
    } } } }));
    await p.click('#btnVoltarCheckoutComandas');
    await p.click('#navCheckout');
    await direto(p, uid(7)).click();
    await p.waitForFunction(() => /coberto \(1 de 4\)/.test(document.getElementById('coItensLista').textContent));
    perguntas = 0;
    await p.click('#btnVoltarCheckoutComandas');
    await direto(p, AG3).click();
    assert.equal(perguntas, 0, 'cobertura automática não pede descarte');

    assert.deepEqual(erros, []);
    console.log('OK atalho da lista, item visível, sem duplicar, grupo, RBAC e payload; toques=5, trocas por item, cliente trocado e HTML como texto');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
