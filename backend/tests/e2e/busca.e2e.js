// E2E (Playwright/Chromium, 390×844, CSP de produção): a mesma busca em todas as telas.
//   1) comanda: letra trocada, sobrenome antes e final do telefone; parecido com aviso, e a escolha é a pessoa tocada;
//   2) lista de clientes, busca da semana na agenda, assinantes e Gestão;
//   3) profissional, sem permissão de contato, não acha ninguém pelo telefone.
// A troca de cliente no card da agenda está em card-agendamento.e2e.js. Regras do módulo: busca-gate.test.js.
const { chromium } = require('playwright');
const { randomUUID } = require('crypto');
const { irParaGestao } = require('./navegacao');
const { autorizacaoAdmin } = require('./sessao-fixture');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const AVISO = 'Parecidos, confira';
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => {
  const r = await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) });
  if (!r.ok) throw new Error(`não plantou ${t}: ${r.status}`);
};
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const limpo = t => String(t || '').replace(/\s+/g, ' ').trim();
const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

(async () => {
  const empresa = (await db('empresas'))[0];
  const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const corte = (await db('servicos')).find(s => s.nome === 'Corte');
  const cliente = (nome, whatsapp, apelido) => ({ id: randomUUID(), empresa_id: empresa.id, nome, whatsapp, apelido, ativo: true });
  const jessica = cliente('Jéssica Gonçalves', '11988887777', null);
  const tiago = cliente('Tiago Rocha', '11966665555', null);
  const thiago = cliente('Thiago Melo', '11944443333', 'Alemão');
  await plantar('clientes', [jessica, tiago, thiago]);
  const agendamento = randomUUID();
  await plantar('agendamentos', [{ id: agendamento, empresa_id: empresa.id, profissional_id: ana.id, servico_id: corte.id, cliente_id: jessica.id, data: hoje, horario: '10:00:00', duracao_min: 30, status: 'agendado', valor_centavos: 6000 }]);
  const auth = { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' };
  const post = async (rota, corpo) => {
    const r = await (await fetch(`${API}/api${rota}`, { method: 'POST', headers: auth, body: JSON.stringify(corpo) })).json();
    if (!r.ok) throw new Error(`${rota}: ${JSON.stringify(r)}`);
    return r.data;
  };
  const plano = await post('/assinaturas/planos', { nome: 'Clube', precoCentavos: 10000, comissao: { regra: 'rateio', percentual: 50 }, itens: [{ servicoId: corte.id, limitePorCiclo: 4 }] });
  for (const c of [tiago, jessica]) await post('/assinaturas', { clienteId: c.id, planoId: plano.id });

  const b = await chromium.launch();
  const erros = [];
  const paginas = [];
  const entrar = async email => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
    const p = await ctx.newPage();
    p.on('dialog', d => d.accept()); // trocar o cliente de uma comanda começada pede confirmação
    p.on('pageerror', e => erros.push(e.message));
    p.on('response', r => { if (r.status() >= 500) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
    await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
    await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
    paginas.push(p);
    return p;
  };

  // 1) Comanda.
  const a = await entrar('admin@dev.local');
  await a.click('#navCheckout'); await a.click('#btnNovaComanda'); await a.click('#coTileCliente');
  const lista = '#coBuscaCliente-options';
  const digitar = async q => { await a.fill('#coBuscaCliente', q); await a.waitForSelector(`${lista}:visible`); return limpo(await a.textContent(lista)); };
  confere('comanda: letras trocadas e sem cedilha acham, com aviso de parecido', await digitar('jesscia gonsalves') === `${AVISO} Jéssica Gonçalves · final 7777`, await digitar('jesscia gonsalves'));
  confere('comanda: sobrenome antes do nome', await digitar('goncalves jessica') === 'Jéssica Gonçalves · final 7777', await digitar('goncalves jessica'));
  confere('comanda: final do telefone', await digitar('7777') === 'Jéssica Gonçalves · final 7777');
  const dois = await digitar('tiago');
  confere('comanda: quem está escrito igual vem antes; o parecido vem depois do aviso, com o apelido', dois === `Tiago Rocha · final 5555 ${AVISO} Thiago Melo · Alemão · final 3333`, dois);
  confere('comanda: nada parecido', await digitar('xyzw') === 'Sem resultados');
  await digitar('tiago');
  await a.keyboard.press('ArrowDown'); await a.keyboard.press('ArrowDown'); await a.keyboard.press('Enter');
  confere('comanda: a seta chega ao parecido e a comanda mostra o nome de quem foi escolhido', await a.textContent('#coTileClienteNome') === 'Thiago Melo' && await a.isHidden(lista), await a.textContent('#coTileClienteNome'));
  await a.click('#coTileCliente'); await digitar('7777'); await a.click(`${lista} [data-value="${jessica.id}"]`);
  confere('comanda: o toque escolhe a pessoa mostrada', await a.textContent('#coTileClienteNome') === 'Jéssica Gonçalves', await a.textContent('#coTileClienteNome'));

  // 2) As outras buscas.
  await irParaGestao(a);
  await a.fill('#buscaGestao', 'escalsa');
  const atalhos = () => a.evaluate(() => [...document.querySelectorAll('#subtabRow .gestao-atalho')].filter(x => x.getClientRects().length).map(x => x.textContent.trim()));
  confere('Gestão: letra invertida acha o atalho, com aviso', (await atalhos()).includes('Horários e escalas') && await a.isVisible('#gestaoSemResultados') && await a.textContent('#gestaoSemResultados') === AVISO, JSON.stringify(await atalhos()));
  await a.fill('#buscaGestao', 'xyzw');
  confere('Gestão: nada parecido', (await atalhos()).length === 0 && await a.textContent('#gestaoSemResultados') === 'Nenhum recurso encontrado.');
  await a.fill('#buscaGestao', '');
  confere('Gestão: campo vazio mostra tudo de novo, sem aviso', (await atalhos()).length > 10 && await a.isHidden('#gestaoSemResultados'));

  await a.click('.gestao-atalho[data-subtab="clientes"]'); await a.waitForSelector('#buscaClientes');
  const clientes = async q => { await a.fill('#buscaClientes', q); return a.evaluate(() => [...document.querySelectorAll('#listClientes > *')].map(x => x.matches('[data-parecidos]') ? 'AVISO' : x.querySelector('.nome').textContent)); };
  confere('clientes: escrito igual, aviso, parecido', JSON.stringify(await clientes('tiago')) === JSON.stringify(['Tiago Rocha', 'AVISO', 'Thiago Melo']), JSON.stringify(await clientes('tiago')));
  confere('clientes: telefone com máscara', JSON.stringify(await clientes('(11) 98888-7777')) === JSON.stringify(['Jéssica Gonçalves']));
  confere('clientes: apelido', JSON.stringify(await clientes('alemao')) === JSON.stringify(['Thiago Melo']));
  confere('sem rolagem lateral no celular', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await a.keyboard.press('Escape');

  await irParaGestao(a);
  await a.click('#subtabBtnAssinantes'); await a.waitForSelector('#assBusca'); await a.waitForSelector('.assinante-card');
  await a.click('#assBusca'); await a.keyboard.type('rocha tiago', { delay: 30 });
  const assinantes = () => a.evaluate(() => [...document.querySelectorAll('.assinante-card')].map(x => x.textContent));
  confere('assinantes: aceita nome e sobrenome com espaço', await a.inputValue('#assBusca') === 'rocha tiago' && (await assinantes()).length === 1 && /Tiago Rocha/.test((await assinantes())[0]), await a.inputValue('#assBusca'));
  // O resumo do mês chega depois da lista e redesenha a tela: quem está digitando continua no campo.
  let soltar;
  const segurar = new Promise(r => { soltar = r; });
  await a.route('**/api/assinaturas/relatorio*', async r => { await segurar; await r.continue(); });
  await a.keyboard.press('Escape'); await irParaGestao(a);
  await a.click('#subtabBtnAssinantes'); await a.waitForSelector('.assinante-card');
  await a.fill('#assBusca', ''); await a.click('#assBusca'); await a.keyboard.type('rcha');
  await a.keyboard.press('Home'); await a.keyboard.press('ArrowRight');
  const resumo = a.waitForResponse('**/api/assinaturas/relatorio*');
  soltar(); await resumo; await a.waitForTimeout(200);
  await a.keyboard.type('o');
  confere('assinantes: o resumo que chega depois não tira o cursor de quem digita', await a.inputValue('#assBusca') === 'rocha' && await a.evaluate(() => document.activeElement.id) === 'assBusca', await a.inputValue('#assBusca'));
  await a.unroute('**/api/assinaturas/relatorio*');
  // Teclado do celular: a palavra fica em composição e cada letra reescreve o trecho. Trocar o campo no meio
  // corta a composição e a letra some ou se repete.
  const teclado = await a.context().newCDPSession(a);
  const compor = t => teclado.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
  await a.fill('#assBusca', ''); await a.click('#assBusca');
  for (const t of ['r', 'ro', 'roc']) await compor(t);
  const denovo = a.waitForResponse('**/api/assinaturas/relatorio*'); // o resumo é redesenhado no meio da palavra
  await a.evaluate(() => [...document.querySelectorAll('#assMesSeletor button')].find(b => b.textContent.trim() === 'Mês anterior').click());
  await denovo; await a.waitForFunction(() => !document.getElementById('assResumoMes').textContent.includes('Carregando'));
  for (const t of ['roch', 'rocha']) await compor(t);
  await teclado.send('Input.insertText', { text: 'rocha' });
  confere('assinantes: teclado do celular não perde nem repete letra', await a.inputValue('#assBusca') === 'rocha' && (await assinantes()).length === 1, await a.inputValue('#assBusca'));
  await a.fill('#assBusca', 'jesica');
  confere('assinantes: letra faltando, com aviso', (await assinantes()).length === 1 && await a.locator('#assinantesConteudo [data-parecidos]').count() === 1);
  await a.keyboard.press('Escape');

  const naSemana = async (p, q) => { await p.fill('#agBuscaTermo', q); return limpo(await p.textContent('#agBuscaResultado')); };
  const abrirBusca = async p => { await p.click('#navAgenda'); await p.waitForTimeout(600); await p.click('#btnAgBuscar'); await p.waitForSelector('#agBuscaTermo:visible'); };
  const r = await entrar('recepcao@dev.local');
  await abrirBusca(r);
  confere('semana: cliente e serviço juntos, em qualquer ordem', /Jéssica Gonçalves/.test(await naSemana(r, 'corte jessica')) && !(await naSemana(r, 'corte jessica')).includes(AVISO));
  confere('semana: letra errada, com aviso', (await naSemana(r, 'jessoca')).startsWith(AVISO) && await r.locator(`[data-agb-id="${agendamento}"]`).count() === 1, await naSemana(r, 'jessoca'));
  confere('semana: a recepção acha pelo telefone', /Jéssica Gonçalves/.test(await naSemana(r, '7777')));

  // 3) Sem permissão.
  const pro = await entrar('profissional@dev.local');
  await irParaGestao(pro);
  await pro.fill('#buscaGestao', 'convites');
  confere('profissional: atalho sem permissão não aparece nem conta', await pro.isHidden('#subtabBtnEquipe') && await pro.isVisible('#gestaoSemResultados') && await pro.textContent('#gestaoSemResultados') === 'Nenhum recurso encontrado.', await pro.textContent('#gestaoSemResultados'));
  await abrirBusca(pro);
  confere('profissional vê o próprio agendamento pelo nome', /Jéssica Gonçalves/.test(await naSemana(pro, 'jessica')), await naSemana(pro, 'jessica'));
  confere('profissional não acha ninguém pelo telefone', await naSemana(pro, '7777') === 'Nada encontrado nesta semana.', await naSemana(pro, '7777'));

  const csp = (await Promise.all(paginas.map(p => p.evaluate(() => window.__csp)))).flat();
  confere('sem violação de CSP', csp.length === 0, JSON.stringify(csp));
  confere('sem erro de página ou 5xx', erros.length === 0, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
