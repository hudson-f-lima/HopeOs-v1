// Comandas → checkout direto da lista, item da agenda visível desde a entrada (HOPE-CHECKOUT-UX-LAB-01).
// Só dados sintéticos. Roda sob a CSP de produção. Controles negativos (26/12/2026): sem o item na
// entrada, sem preservar o rascunho intacto, sem a guarda do profissional, sem a substituição pelo
// campo e com a ordem antiga dos blocos, cada um reprova.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { autorizacaoAdmin } = require('./sessao-fixture');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const uid = n => `9${n}000000-0000-4000-8000-000000000000`;
const PEZINHO = uid(1), UNICO = uid(2), GRUPO = uid(3), AG1 = uid(4), AG2 = uid(5), AG3 = uid(6);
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
    ...[['a', 'Sintetico Troca'], ['b', 'Sintetico Soma'], ['c', 'Sintetico SemProf'], ['9', 'Sintetico Edicao'], ['8', 'Sintetico Vendedor']].map(([n, nome]) => ({ id: uid(n), empresa_id: empresa, nome, ativo: true }))
  ]);
  const ag = (id, cliente, horario) => ({ id, empresa_id: empresa, profissional_id: bruno.id, servico_id: PEZINHO,
    cliente_id: cliente, data: HOJE, horario, duracao_min: 30, status: 'agendado', valor_centavos: 2000 });
  await plantar('agendamentos', [ag(AG1, UNICO, '15:00:00'), ag(AG2, GRUPO, '16:00:00'), ag(AG3, GRUPO, '17:00:00')]);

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
    assert.match(await itens(p).innerText(), /Pezinho · Bruno[\s\S]*20,00/);
    assert.equal(await p.inputValue('#coServico'), '', 'serviço não fica duplicado no campo');
    assert.equal(await p.inputValue('#coProfissional'), 'Bruno');
    assert.equal(await p.isVisible('#coCampoPendenteAviso'), false);
    await visivelSemRolar(p, 1);

    // Voltar devolve o foco à linha; reabrir não duplica.
    await p.click('#btnVoltarCheckoutComandas');
    await direto(p, AG1).waitFor();
    assert.equal(await p.locator(`[data-comandas-agenda="${AG1}"]`).evaluate(el => el === document.activeElement), true);
    await direto(p, AG1).click();
    assert.equal(await itens(p).count(), 1);

    // Remover o item não mexe na agenda e não deixa simular uma comanda vazia.
    await p.click('[data-remover-item="0"]');
    assert.equal(await itens(p).count(), 0);
    await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    await p.click('#btnSimular');
    await p.waitForFunction(() => /Adicione ao menos um serviço/.test(document.body.innerText));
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

    await tocar('#coFormaChips [data-forma-chip="dinheiro"]');
    await tocar('#btnSimular');
    await p.locator('#cardPreview').waitFor();
    assert.equal(posts.filter(x => x[0] === '/api/checkout/close').length, 0, 'simular não fecha');
    assert.equal(await itens(p).count(), 1, 'simular não duplica');
    await tocar('#btnFechar');
    await p.locator('#cardResultado').waitFor();
    assert.equal(toques, 5, 'Comandas, Abrir checkout, Dinheiro, Simular, Fechar');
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
    await p.click('[data-remover-item="1"]');
    assert.equal(await p.locator(`[data-co-ag="${AG3}"]`).isChecked(), false);
    assert.equal(await p.locator(`[data-co-ag="${AG2}"]`).isChecked(), true);
    await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    await p.click('#btnSimular');
    await p.locator('#cardPreview').waitFor();
    await p.click('#btnFechar');
    await p.locator('#cardResultado').waitFor();
    const corpo2 = posts.filter(x => x[0] === '/api/checkout/close')[1][1];
    assert.equal(corpo2.agendamentoId, AG2);
    assert.equal(corpo2.agendamentoIds, undefined);
    assert.equal(corpo2.itens.length, 1);
    const agenda = await db('agendamentos');
    assert.deepEqual([AG1, AG2, AG3].map(id => agenda.find(a => a.id === id).status), ['concluido', 'concluido', 'agendado']);

    // Profissional trocado só no campo não pode fechar a comissão no nome antigo em silêncio.
    await p.click('#btnVoltarCheckoutComandas');
    await direto(p, AG3).click();
    await p.fill('#coProfissional', 'Ana');
    await p.locator('#coProfissional ~ div [data-value]').filter({ hasText: 'Ana' }).first().click();
    await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    const antes = posts.length;
    await p.click('#btnSimular');
    await p.waitForFunction(() => /item da agenda segue com outro/.test(document.body.innerText));
    assert.equal(posts.length, antes, 'não chama o preview com o profissional divergente');
    await p.fill('#coProfissional', '');
    await p.click('#btnSimular');
    await p.locator('#cardPreview').waitFor();
    assert.equal(posts.at(-1)[1].itens[0].profissionalId, bruno.id);

    // Troca de serviço pelo campo substitui o da agenda (como na base); somar exige "+ Adicionar".
    // Um cliente por caso: dois horários do mesmo cliente no dia entram agrupados.
    await plantar('agendamentos', [ag(uid('d'), uid('a'), '19:00:00'), ag(uid('e'), uid('b'), '20:00:00'),
      { ...ag(uid('f'), uid('c'), '21:00:00'), profissional_id: null }]);
    const escolherServico = async nome => {
      await p.fill('#coServico', nome);
      await p.locator('#coServico ~ div [data-value]').filter({ hasText: nome }).first().click();
    };
    const nomes = () => itens(p).locator('.co-item-desc').allInnerTexts();
    const abrir = async agId => {
      await p.click('#btnVoltarCheckoutComandas');
      await p.click('#btnAtualizarComandas');
      await direto(p, agId).click();
      await p.locator('#comandasCheckout').waitFor();
    };

    await abrir(uid('d'));
    await escolherServico('Corte');
    assert.deepEqual(await nomes(), [], 'o serviço da agenda sai da lista enquanto é substituído');
    // A consulta de cobertura esconde o aviso enquanto roda.
    await p.waitForFunction(() => /Substitui o serviço da agenda/.test(document.getElementById('coCampoPendenteAviso').textContent));
    await p.waitForFunction(() => /60,00/.test(document.getElementById('coTotalVivo').textContent));
    await p.fill('#coServico', '');
    await p.waitForFunction(() => document.querySelectorAll('#coItensLista [data-item]').length === 1);
    assert.deepEqual(await nomes(), ['Pezinho · Bruno'], 'desistir da troca devolve o item');
    await escolherServico('Corte');
    await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    await p.click('#btnSimular');
    await p.locator('#cardPreview').waitFor();
    assert.deepEqual(await nomes(), ['Corte · Bruno']);
    await p.click('#btnFechar');
    await p.locator('#cardResultado').waitFor();
    const troca = posts.filter(x => x[0] === '/api/checkout/close').at(-1)[1];
    assert.deepEqual(troca.itens, [{ tipo: 'servico', servicoId: corte.id, profissionalId: bruno.id }]);
    assert.deepEqual(troca.payments, [{ formaCode: 'dinheiro', valorCentavos: 6000 }]);
    assert.equal(troca.agendamentoId, uid('d'));
    assert.equal(caixa(await db('caixa_movimentos')).at(-1), 6000);

    await abrir(uid('e'));
    await escolherServico('Corte');
    await p.click('#btnAddItem');
    assert.deepEqual(await nomes(), ['Pezinho · Bruno', 'Corte · Bruno'], 'somar é ação explícita');
    await p.waitForFunction(() => /80,00/.test(document.getElementById('coTotalVivo').textContent));

    // Profissional corrigido no ✎ continua valendo quando o serviço é trocado pelo campo.
    await plantar('agendamentos', [ag(uid('9'), uid('9'), '22:00:00')]);
    await abrir(uid('9'));
    await p.click('[data-editar-item="0"]');
    await p.selectOption('[data-edit-prof="0"]', ana.id);
    await p.click('[data-salvar-item="0"]');
    await escolherServico('Corte');
    await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    await p.click('#btnSimular');
    await p.locator('#cardPreview').waitFor();
    assert.deepEqual(posts.at(-1)[1].itens, [{ tipo: 'servico', servicoId: corte.id, profissionalId: ana.id }]);

    // Quem vendeu, escolhido de propósito no campo, não é trocado ao salvar o ✎ do serviço.
    await plantar('agendamentos', [ag(uid('8'), uid('8'), '23:00:00')]);
    await abrir(uid('8'));
    const escolher = async (campo, texto) => {
      await p.fill(campo, texto);
      await p.locator(`${campo} ~ div [data-value]`).filter({ hasText: texto }).first().click();
    };
    await escolher('#coProfissional', ana.nome);
    await escolher('#coProduto', 'Cera Sintetica');
    await p.click('[data-editar-item="0"]');
    await p.click('[data-salvar-item="0"]');
    await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    await p.click('#btnSimular');
    await p.locator('#cardPreview').waitFor();
    const vendidos = posts.at(-1)[1].itens;
    assert.equal(vendidos.find(i => i.tipo === 'produto').profissionalId, ana.id, 'o vendedor escolhido permanece');
    assert.equal(vendidos.find(i => i.tipo === 'servico').profissionalId, bruno.id);
    assert.ok(cera.id || cera.data?.id, 'produto sintético criado');

    // Sem profissional: segue no campo e a simulação continua bloqueada.
    await abrir(uid('f'));
    assert.equal(await itens(p).count(), 0);
    assert.match(await p.inputValue('#coServico'), /^Pezinho/);
    const enviados = posts.length;
    await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    await p.click('#btnSimular');
    await p.waitForFunction(() => /Selecione o profissional do serviço/.test(document.body.innerText));
    assert.equal(posts.length, enviados);

    // Plano de assinatura (consulta simulada): a cobertura não transforma a entrada intacta em "editada".
    await plantar('agendamentos', [ag(uid(7), UNICO, '18:00:00')]);
    await p.route('**/api/assinaturas/cobertura*', r => r.fulfill({ json: { ok: true, data: { melhor: {
      assinaturaId: uid(8), planoNome: 'Sintetico', situacaoUso: 'coberto', coberto: true, cobrarCentavos: 0,
      precoTabelaCentavos: 2000, consomeUso: true, usoDoCiclo: { usados: 0, limite: 4 }, motivos: []
    } } } }));
    await p.click('#btnVoltarCheckoutComandas');
    await p.click('#btnAtualizarComandas');
    await direto(p, uid(7)).click();
    await p.waitForFunction(() => /coberto \(1 de 4\)/.test(document.getElementById('coItensLista').textContent));
    perguntas = 0;
    await p.click('#btnVoltarCheckoutComandas');
    await direto(p, AG3).click();
    assert.equal(perguntas, 0, 'cobertura automática não pede descarte');

    assert.deepEqual(erros, []);
    console.log('OK atalho da lista, item visível, sem duplicar, grupo, RBAC e payload; toques=5');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
