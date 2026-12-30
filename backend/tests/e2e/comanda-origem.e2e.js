// E2E: a comanda volta para a tela de onde a pessoa veio (Agenda ou Comandas), no mesmo dia e na
// mesma altura, com um toque: "Fechar sem reagendar", um horário de retorno ou "Voltar".
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { fecharComanda, escolherForma, adicionarItem, escolherCliente } = require('./montar-comanda');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${process.env.E2E_WEB || 'http://127.0.0.1:5599'}/index.html?apiBase=${API}/api`;
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => assert.equal((await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) })).status, 200);

(async () => {
  const empresa = (await db('empresas'))[0].id;
  const corte = (await db('servicos')).find(s => s.nome === 'Corte');
  const [ana, bruno] = ['Ana', 'Bruno'];
  const equipe = await db('profissionais');
  const quem = nome => equipe.find(x => x.nome === nome).id;
  const clientes = Array.from({ length: 14 }, (_, i) => ({ id: randomUUID(), empresa_id: empresa, nome: `Origem ${String(i).padStart(2, '0')}`, ativo: true }));
  await plantar('clientes', clientes);
  const horario = (c, prof, hora) => ({ id: randomUUID(), empresa_id: empresa, profissional_id: quem(prof), servico_id: corte.id, cliente_id: c.id, data: HOJE, horario: hora + ':00', duracao_min: 15, status: 'agendado', valor_centavos: 6000 });
  // Bruno tem o dia cheio: a lista e a grade precisam rolar.
  const ags = clientes.slice(0, 12).map((c, i) => horario(c, bruno, `${String(10 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`));
  const daAna = horario(clientes[12], ana, '07:00');
  const anonimo = { ...horario(clientes[13], ana, '08:40'), cliente_id: null, status: 'confirmado', deposit_status: 'none' };
  await plantar('agendamentos', [...ags, daAna, anonimo]);

  const b = await chromium.launch();
  const erros = [];
  const entrar = async papel => {
    const p = await (await b.newContext({ viewport: { width: 360, height: 640 }, serviceWorkers: 'block' })).newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', e => erros.push(e.message));
    p.on('dialog', d => d.accept());
    await p.goto(BASE);
    await p.fill('#loginEmail', `${papel}@dev.local`); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
    await p.waitForSelector('#appRoot:not(.hidden)');
    return p;
  };
  try {
    const p = await entrar('recepcao');
    const aba = () => p.locator('.nav-btn.active').getAttribute('data-tab');
    const altura = () => p.evaluate(() => [Math.round(window.scrollY), Math.round(document.getElementById('timelineContainer').scrollTop)]);
    const aviso = texto => p.locator('.toast').filter({ hasText: texto }).last();
    const situacao = async id => (await db('agendamentos')).find(a => a.id === id).status;
    const cobrarNaAgenda = async ag => {
      const card = p.locator(`.ag-card[data-ag-id="${ag.id}"]`);
      await card.scrollIntoViewIfNeeded();
      await card.click();
      const antes = await altura();
      await p.click('[data-sheet-action="checkout"]');
      await p.waitForSelector('#comandasCheckout:not(.hidden)');
      return antes;
    };

    // #327: identificação real antes de cobrar, no mesmo ID, outra sessão lê o mesmo nome.
    const cardAnonimo = pagina => pagina.locator(`.ag-card[data-ag-id="${anonimo.id}"]`);
    await cobrarNaAgenda(anonimo);
    const lerAnonimo = async () => (await db('agendamentos')).find(a => a.id === anonimo.id);
    await escolherCliente(p, clientes[13].nome);
    await aviso('Agenda atualizada').waitFor();
    await p.click('#navAgenda');
    await cardAnonimo(p).waitFor();
    await p.waitForFunction(({ id, nome }) => document.querySelector(`.ag-card[data-ag-id="${id}"]`)?.getAttribute('aria-label')?.includes(nome), { id: anonimo.id, nome: clientes[13].nome });
    assert.equal((await lerAnonimo()).cliente_id, clientes[13].id);
    const outroAparelho = await entrar('recepcao');
    await cardAnonimo(outroAparelho).waitFor();
    assert.match(await cardAnonimo(outroAparelho).getAttribute('aria-label'), new RegExp(clientes[13].nome));
    await outroAparelho.close();
    await cobrarNaAgenda(anonimo);
    await escolherCliente(p, clientes[12].nome);
    await aviso('Agenda atualizada').waitFor();
    await p.waitForFunction(id => document.querySelector('#coTileCliente')?.innerText.includes('Origem 12'), anonimo.id);
    assert.equal((await lerAnonimo()).cliente_id, clientes[12].id);
    // Recuperar o rascunho mantém a prova da identificação, inclusive após recarregar.
    await p.waitForFunction(() => /^Salvo/.test(document.getElementById('coRascunhoStatus').textContent));
    await p.reload(); await p.waitForSelector('#appRoot:not(.hidden)');
    await p.click('#navAgenda'); await cardAnonimo(p).waitFor();
    assert.match(await cardAnonimo(p).getAttribute('aria-label'), new RegExp(clientes[12].nome));
    await p.click('#navCheckout'); await p.click('#btnNovaComanda');
    await escolherCliente(p, clientes[13].nome);
    await p.waitForFunction(() => document.querySelector('#coTileCliente')?.innerText.includes('Origem 13'));
    await aviso('Agenda atualizada').waitFor();
    assert.equal((await lerAnonimo()).cliente_id, clientes[13].id);
    await escolherForma(p, 'pix'); await fecharComanda(p);
    await p.click('#btnSairDaComanda'); await p.click('#navAgenda');
    assert.equal((await lerAnonimo()).cliente_id, clientes[13].id);
    assert.equal((await lerAnonimo()).status, 'concluido');

    // ---- Agenda: "Fechar sem reagendar" é um toque, e a grade volta na mesma altura ----
    await p.locator(`.ag-card[data-ag-id="${ags[9].id}"]`).waitFor();
    let antes = await cobrarNaAgenda(ags[9]);
    assert.ok(antes[0] + antes[1] > 0, 'o teste precisa de uma Agenda rolada');
    await escolherForma(p, 'pix'); await fecharComanda(p);
    assert.equal(await p.textContent('#btnSairDaComanda'), 'Fechar sem reagendar');
    assert.equal(await p.getByText('Nova comanda', { exact: true }).isVisible().catch(() => false), false);
    await p.click('#btnSairDaComanda');
    assert.equal(await aba(), 'agenda');
    await aviso('Comanda fechada, R$').waitFor();
    assert.match(await aviso('Comanda fechada').innerText(), /60,00/);
    await p.waitForTimeout(500); // a grade relê a agenda depois do fechamento
    assert.deepEqual(await altura(), antes, 'mesma altura');
    assert.equal(await situacao(ags[9].id), 'concluido');

    // ---- Agenda: "Voltar" antes de fechar guarda a comanda e volta para a Agenda ----
    antes = await cobrarNaAgenda(ags[8]);
    await p.click('#btnVoltarCheckoutComandas');
    assert.equal(await aba(), 'agenda');
    assert.deepEqual(await altura(), antes);
    assert.equal(await situacao(ags[8].id), 'agendado');
    // A comanda guardada abre por Comandas e, dali, "Voltar" fica em Comandas.
    await p.click('#navCheckout');
    assert.match(await p.textContent('#btnNovaComanda'), /Continuar/);
    await p.click('#btnNovaComanda'); await p.click('#btnVoltarCheckoutComandas');
    assert.equal(await aba(), 'checkout');
    assert.equal(await p.isVisible('#comandasHome'), true);

    // ---- Agenda: marcar o retorno também volta sozinho, com Desfazer na chegada ----
    await p.click('#navAgenda');
    await cobrarNaAgenda(ags[7]);
    await escolherForma(p, 'pix'); await fecharComanda(p);
    const total = (await db('agendamentos')).length;
    await p.locator('.co-retorno-vaga:not([disabled])').first().click();
    await aviso('Retorno marcado').waitFor();
    assert.equal(await aba(), 'agenda');
    assert.equal((await db('agendamentos')).length, total + 1);
    // O aviso continua na tela enquanto some: dois toques seguidos são um pedido só.
    const cancelamentos = [];
    p.on('request', r => { if (r.method() === 'PATCH' && /\/agenda\/[^/]+\/status$/.test(r.url())) cancelamentos.push(r.url()); });
    await aviso('Retorno marcado').locator('.toast-action-btn').evaluate(n => { n.click(); n.click(); });
    await aviso('Retorno desfeito').waitFor();
    assert.equal((await db('agendamentos')).at(-1).status, 'cancelado');
    assert.equal(await aba(), 'agenda');
    await p.waitForTimeout(300);
    assert.equal(cancelamentos.length, 1, 'dois toques, um cancelamento');

    // A resposta do Desfazer se perdeu: a tela não afirma que falhou nem que deu certo.
    await cobrarNaAgenda(ags[6]);
    await escolherForma(p, 'pix'); await fecharComanda(p);
    await p.locator('.co-retorno-vaga:not([disabled])').first().click();
    await aviso('Retorno marcado').waitFor();
    await p.route('**/api/agenda/*/status', r => r.abort());
    await aviso('Retorno marcado').locator('.toast-action-btn').click();
    await aviso('Não sei se o retorno foi desfeito').waitFor();
    await p.unroute('**/api/agenda/*/status');

    // ---- Comandas: volta para a lista, com foco na venda que acabou de fechar ----
    const adm = await entrar('admin');
    await adm.click('#navCheckout');
    await adm.locator(`[data-comandas-checkout="${ags[4].id}"]`).first().click();
    await escolherForma(adm, 'pix'); await fecharComanda(adm);
    const venda = (await adm.textContent('#resComandaId')).trim();
    await adm.click('#btnSairDaComanda');
    await adm.waitForFunction(id => document.activeElement?.dataset.comandasHistorico === id, venda);
    assert.equal(await adm.locator('.nav-btn.active').getAttribute('data-tab'), 'checkout');
    assert.equal(await situacao(ags[4].id), 'concluido');
    await adm.close();
    await p.click('#navCheckout');

    // ---- Venda sem cliente: não há retorno, e o botão diz só "Fechar" ----
    await p.click('#btnNovaComanda');
    await adicionarItem(p, 'Corte', 'Bruno'); await escolherForma(p, 'pix'); await fecharComanda(p);
    assert.equal(await p.textContent('#btnSairDaComanda'), 'Fechar');
    await p.click('#btnSairDaComanda');
    assert.equal(await p.isVisible('#comandasHome'), true);

    // ---- Recarregar perde a origem: cai em Comandas, sem travar ----
    await p.click('#navAgenda');
    await cobrarNaAgenda(ags[2]);
    await p.waitForFunction(() => /^Salvo/.test(document.getElementById('coRascunhoStatus').textContent));
    await p.reload(); await p.waitForSelector('#appRoot:not(.hidden)');
    await p.click('#navCheckout'); await p.click('#btnNovaComanda'); await p.click('#btnVoltarCheckoutComandas');
    assert.equal(await aba(), 'checkout');

    // ---- Outra pessoa entrou neste navegador: o Desfazer antigo não grava nada em nome dela ----
    await p.click('#navAgenda');
    await cobrarNaAgenda(ags[1]);
    await escolherForma(p, 'pix'); await fecharComanda(p);
    await p.locator('.co-retorno-vaga:not([disabled])').first().click();
    await aviso('Retorno marcado').waitFor();
    const outra = await entrar('admin');
    const acesso = await outra.evaluate(() => Object.entries(localStorage).filter(([k]) => /^hopeos\.(session|auth\.)/.test(k)));
    await outra.close();
    assert.ok(acesso.some(([k]) => k === 'hopeos.session'), 'o teste precisa da sessão da outra pessoa');
    const gravacoes = [];
    p.on('request', r => { if (r.url().startsWith(API) && r.method() !== 'GET') gravacoes.push(r.method() + ' ' + r.url()); });
    // Sem evento de troca: o toque chega antes de o app perceber que o acesso mudou.
    await p.evaluate(itens => {
      for (const [k, v] of itens) localStorage.setItem(k, v);
      [...document.querySelectorAll('.toast-action-btn')].at(-1).click();
    }, acesso);
    await p.waitForTimeout(1200);
    await aviso('O acesso ou a empresa mudou').waitFor();
    assert.deepEqual(gravacoes, [], 'nenhuma gravação com o acesso novo');
    assert.equal((await db('agendamentos')).at(-1).status, 'agendado', 'o retorno continua marcado');
    await p.close();

    // ---- Quem atende cobra pelo cartão de agora, no alto da Agenda, e volta já vendo o próximo ----
    const pro = await entrar('profissional');
    const cartao = pro.locator('#btnAgoraAcao');
    await cartao.waitFor();
    const primeiro = await cartao.getAttribute('data-agora-id');
    for (let i = 0; i < 5 && !(await pro.isVisible('#comandasCheckout')); i++) { await cartao.click(); await pro.waitForTimeout(400); }
    await pro.waitForSelector('#comandasCheckout');
    await escolherForma(pro, 'pix'); await fecharComanda(pro);
    await pro.click('#btnSairDaComanda');
    assert.equal(await pro.locator('.nav-btn.active').getAttribute('data-tab'), 'agenda');
    await pro.waitForFunction(id => document.getElementById('btnAgoraAcao')?.dataset.agoraId !== id, primeiro);
    assert.deepEqual(erros, []);
    console.log('E2E comanda-origem OK');
  } finally { await b.close(); }
})().catch(e => { console.error('E2E FALHOU', e); process.exit(1); });
