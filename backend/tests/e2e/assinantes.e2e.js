// E2E (Playwright/Chromium): Gestão → Assinantes (assinatura, Onda A fase 2; D-043). O plano é criado
// pela API (a tela de planos tem o próprio E2E). A recepção assina o plano para um cliente com o 1º
// ciclo pago e vê "Em dia"; assina outro cliente com início há 40 dias, sem pagar, vê "Suspensa",
// registra os pagamentos e vê "Em dia". O proprietário pausa, retoma e agenda o cancelamento. A
// recepção não vê pausar nem cancelar. O profissional não vê a aba.
const { chromium } = require('playwright');
const { irParaGestao } = require('./navegacao');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const APP = `${process.env.E2E_WEB || 'http://127.0.0.1:5599'}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const fuso = d => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

(async () => {
  // Plano pela API, como o proprietário.
  const sessao = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@dev.local', password: 'dev12345' }) })).json();
  const token = sessao.data.access_token || sessao.data.session.access_token;
  const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const servicos = (await (await fetch(`${API}/api/catalog`, { headers: auth })).json()).data.servicos;
  const corte = servicos.find(s => s.nome === 'Corte');
  const plano = await (await fetch(`${API}/api/assinaturas/planos`, { method: 'POST', headers: auth, body: JSON.stringify({ nome: 'Clube Corte', precoCentavos: 11500, comissao: { regra: 'rateio', percentual: 50 }, itens: [{ servicoId: corte.id, limitePorCiclo: 4 }] }) })).json();
  console.log('PLANO PELA API:', plano.ok, plano.data && plano.data.nome);
  const novo = await (await fetch(`${API}/api/clientes`, { method: 'POST', headers: auth, body: JSON.stringify({ nome: 'Cliente Atrasado', whatsapp: '11 98888-7777' }) })).json();
  if (!novo.ok) console.log('CLIENTE NOVO falhou:', JSON.stringify(novo));
  const clientes = (await (await fetch(`${API}/api/catalog`, { headers: auth })).json()).data.clientes;
  console.log('CLIENTES NO SEED:', clientes.length);

  const b = await chromium.launch();
  const errs = []; const csp = [];
  const nova = async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push(e.message));
    p.on('console', m => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); else if (m.type() === 'error' && !/40[0-9]|Failed to load/.test(m.text())) errs.push(m.text()); });
    return p;
  };
  const login = async (p, email) => {
    await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
    await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
    await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  };
  const abrir = async p => {
    await irParaGestao(p);
    if (!(await p.locator('#subtabBtnAssinantes').isVisible())) return false;
    await p.click('#subtabBtnAssinantes');
    await p.waitForFunction(() => { const c = document.getElementById('assinantesConteudo'); return c && !/Carregando/.test(c.textContent); }, null, { timeout: 8000 });
    return true;
  };
  const cardDe = (p, nome) => p.locator('.assinante-card', { hasText: nome });

  // 1) Recepção vende com o 1º ciclo pago.
  const r = await nova();
  r.on('dialog', d => d.accept(d.type() === 'prompt' ? 'pix' : undefined));
  await login(r, 'recepcao@dev.local');
  if (!(await abrir(r))) errs.push('recepção não vê Assinantes');
  const [c1, c2] = clientes;
  await r.click('#btnAssNova');
  await r.selectOption('#assCliente', c1.id); await r.selectOption('#assPlano', plano.data.id);
  // Retorno ao app: uma leitura indisponível não pode apagar escolhas não enviadas.
  const inicioRascunho = fuso(new Date(Date.now() - 864e5));
  await r.fill('#assInicio', inicioRascunho); await r.uncheck('#assPagoAgora');
  const lerRascunho = () => r.evaluate(() => [
    ...['assCliente', 'assPlano', 'assInicio', 'assForma'].map(id => document.getElementById(id)?.value),
    document.getElementById('assPagoAgora')?.checked
  ]);
  const rascunhoAntes = await lerRascunho();
  await r.route('**/api/assinaturas', rota => rota.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":{"message":"fora do ar"}}' }));
  await r.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await r.waitForFunction(() => !document.getElementById('formAssinatura'));
  await r.unroute('**/api/assinaturas');
  await r.keyboard.press('Escape'); await irParaGestao(r); await r.click('#subtabBtnAssinantes');
  await r.waitForSelector('#formAssinatura');
  if (JSON.stringify(await lerRascunho()) !== JSON.stringify(rascunhoAntes)) errs.push('rascunho da assinatura perdido após falha no retorno ao app');
  await r.selectOption('#assCliente', c1.id); await r.selectOption('#assPlano', plano.data.id);
  await r.fill('#assInicio', fuso(new Date())); await r.check('#assPagoAgora');
  await r.click('#btnAssSalvar');
  await r.waitForSelector('.assinante-card', { timeout: 8000 });
  const t1 = (await cardDe(r, c1.nome).innerText()).replace(/\s+/g, ' ');
  console.log('VENDA PAGA:', t1.slice(0, 160));
  if (!/Em dia/.test(t1) || !/Corte: 0 de 4/.test(t1)) errs.push('venda paga não ficou em dia');

  // ASS-03: vender atualiza os mesmos cards da agenda que o GET canônico indica.
  const agendas = (await (await fetch(`${API}/api/agenda?data=${fuso(new Date())}&marcadores=1`, { headers: auth })).json()).data;
  const idsCobertos = agendas.filter(x => x.cliente_id === c1.id && x.marcadores.includes('assinatura')).map(x => x.id);
  if (!idsCobertos.length) throw Error('seed de agenda sem marcador canônico');
  const atualizaAgenda = await r.waitForFunction(async ids => {
    const url = performance.getEntriesByType('resource').map(x => x.name).find(n => /\/js\/state\.js(\?|$)/.test(n));
    const { state } = await import(url);
    const agenda = Object.values(state.weekAgenda).flat();
    return ids.every(id => agenda.some(x => x.id === id && x.marcadores?.includes('assinatura')));
  }, idsCobertos, { timeout: 4000 }).then(() => true, () => false);
  if (!atualizaAgenda) errs.push('ASS-03 venda não atualizou os marcadores canônicos da agenda');

  // 2) Outro cliente com início há 40 dias, sem pagar → suspensa; pagar os ciclos → em dia.
  await r.click('#btnAssNova');
  await r.selectOption('#assCliente', c2.id); await r.selectOption('#assPlano', plano.data.id);
  await r.fill('#assInicio', fuso(new Date(Date.now() - 40 * 864e5)));
  await r.uncheck('#assPagoAgora');
  await r.click('#btnAssSalvar');
  await r.waitForSelector(`.assinante-card:has-text("${c2.nome}")`, { timeout: 8000 });
  const t2 = (await cardDe(r, c2.nome).innerText()).replace(/\s+/g, ' ');
  console.log('SEM PAGAR:', t2.slice(0, 200));
  if (!/Suspensa/.test(t2)) errs.push('sem pagar não ficou suspensa');
  for (let i = 0; i < 3 && (await cardDe(r, c2.nome).locator('[data-ass-pagar]').count()); i++) {
    await cardDe(r, c2.nome).locator('[data-ass-pagar]').first().click(); await r.waitForTimeout(700);
  }
  const t3 = (await cardDe(r, c2.nome).innerText()).replace(/\s+/g, ' ');
  const pagas = (await db('assinatura_cobrancas')).filter(c => c.estado === 'paga');
  console.log('DEPOIS DE PAGAR:', t3.slice(0, 120), '| cobranças pagas no banco:', pagas.length, '| valores:', JSON.stringify([...new Set(pagas.map(p => p.valor_centavos))]));
  if (!/Em dia/.test(t3)) errs.push('pagar não deixou em dia');
  if (pagas.some(p => p.valor_centavos !== 11500)) errs.push('valor da cobrança diferente do plano');
  const resumoRecep = await r.locator('#assResumoMes').count();
  console.log('RECEPÇÃO vê o resumo do mês:', resumoRecep);
  if (resumoRecep) errs.push('recepção vê o resumo financeiro do mês');
  const botoesRecep = await r.locator('[data-ass-acao]').count();
  console.log('RECEPÇÃO vê pausar/cancelar:', botoesRecep);
  if (botoesRecep) errs.push('recepção vê pausar/cancelar');
  await r.screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-assinantes.png'), fullPage: true });
  const violR = await r.evaluate(() => window.__csp);

  // 3) Proprietário: pausar, retomar, cancelar no fim do ciclo.
  const [pix] = await db('formas_pagamento');
  await fetch(`${API}/__db/formas_pagamento`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ ...pix, code: 'dinheiro', label: 'Dinheiro' }]) });
  const a = await nova();
  a.on('dialog', d => d.accept());
  await login(a, 'admin@dev.local');
  await abrir(a);
  await a.waitForSelector('#assResumoTotais', { timeout: 8000 });
  const totais = (await a.textContent('#assResumoTotais')).trim();
  console.log('RESUMO DO MÊS (gestão):', totais);
  const aberto = (await a.locator('#assResumoAberto').count()) ? (await a.textContent('#assResumoAberto')).trim() : '';
  console.log('EM ABERTO (gestão):', aberto);
  // D-045: pagos hoje, os ciclos ainda não venceram → a comissão fica prevista, não liberada.
  if (!/^Liberado no mês: bruto R\$/.test(totais) || !/comissão prevista/.test(aberto)) errs.push('resumo do mês sem liberado/previsto');
  await cardDe(a, c1.nome).locator('[data-ass-acao="pausar"]').click(); await a.waitForTimeout(700);
  const pausada = (await cardDe(a, c1.nome).innerText()).replace(/\s+/g, ' ');
  await cardDe(a, c1.nome).locator('[data-ass-acao="retomar"]').click(); await a.waitForTimeout(700);
  const retomada = (await cardDe(a, c1.nome).innerText()).replace(/\s+/g, ' ');
  await cardDe(a, c1.nome).locator('[data-ass-acao="cancelar"]').click(); await a.waitForTimeout(800);
  const cancelada = (await cardDe(a, c1.nome).innerText()).replace(/\s+/g, ' ');
  const linha = (await db('assinaturas')).find(x => x.cliente_id === c1.id);
  console.log('PAUSADA:', /Pausada/.test(pausada), '| RETOMADA em dia:', /Em dia/.test(retomada), '| CANCELAMENTO:', cancelada.match(/Cancelamento agendado[^.]*\./)?.[0], '| banco:', linha.status, linha.cancelar_no_fim_do_ciclo);
  if (!/Pausada/.test(pausada) || !/Em dia/.test(retomada) || !/Cancelamento agendado/.test(cancelada) || linha.status !== 'cancelada' || !linha.cancelar_no_fim_do_ciclo) errs.push('pausar/retomar/cancelar falhou');

  // Dinheiro: a forma escolhida no cartão é a gravada, mesmo que o resumo chegue ou a busca mude depois da escolha.
  const c3 = (await (await fetch(`${API}/api/clientes`, { method: 'POST', headers: auth, body: JSON.stringify({ nome: 'Paula Forma', whatsapp: '11 97777-6666' }) })).json()).data;
  const s3 = await (await fetch(`${API}/api/assinaturas`, { method: 'POST', headers: auth, body: JSON.stringify({ clienteId: c3.id, planoId: plano.data.id, inicio: fuso(new Date(Date.now() - 40 * 864e5)) }) })).json();
  if (!s3.ok) errs.push('assinatura da forma não foi criada: ' + JSON.stringify(s3));
  await a.keyboard.press('Escape'); await abrir(a);
  let soltar; const segurar = new Promise(ok => { soltar = ok; });
  await a.route('**/api/assinaturas/relatorio*', async rota => { await segurar; await rota.continue(); });
  await a.keyboard.press('Escape'); await abrir(a).catch(() => {});
  const doisCiclos = cardDe(a, 'Paula Forma').locator('[data-ass-forma]');
  await doisCiclos.nth(1).waitFor();
  const opcoes = await doisCiclos.nth(1).locator('option').evaluateAll(os => os.map(o => o.value));
  const outra = opcoes[opcoes.length - 1];
  await doisCiclos.nth(1).selectOption(outra);
  soltar(); await a.waitForSelector('#assResumoTotais', { timeout: 8000 }); await a.unroute('**/api/assinaturas/relatorio*');
  const depoisResumo = await doisCiclos.evaluateAll(xs => xs.map(x => x.value));
  await a.fill('#assBusca', 'paula');
  const depoisBusca = await doisCiclos.evaluateAll(xs => xs.map(x => x.value));
  // A busca esconde o cartão e ele volta: a escolha continua.
  await a.fill('#assBusca', 'zzzz'); const escondido = await doisCiclos.count();
  await a.fill('#assBusca', '');
  // A lista falha ao carregar e volta: a escolha continua.
  await a.route('**/api/assinaturas', rota => rota.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":{"message":"fora do ar"}}' }));
  await a.keyboard.press('Escape'); await irParaGestao(a); await a.click('#subtabBtnAssinantes');
  await a.waitForFunction(() => !document.getElementById('assBusca')); await a.unroute('**/api/assinaturas');
  await a.keyboard.press('Escape'); await abrir(a); await doisCiclos.nth(1).waitFor();
  const depoisSumir = await doisCiclos.evaluateAll(xs => xs.map(x => x.value));
  const ciclo = await cardDe(a, 'Paula Forma').locator('[data-ass-pagar]').nth(1).getAttribute('data-ass-pagar');
  await cardDe(a, 'Paula Forma').locator('[data-ass-pagar]').nth(1).click(); await a.waitForTimeout(700);
  const gravada = (await db('assinatura_cobrancas')).find(c => c.assinatura_id === s3.data.id && c.estado === 'paga');
  console.log('FORMA ESCOLHIDA:', outra, '| depois do resumo:', depoisResumo.join(','), '| depois da busca:', depoisBusca.join(','), '| escondido e de volta:', escondido, depoisSumir.join(','), '| gravada:', gravada && gravada.forma, '| ciclo certo:', !!gravada && gravada.ciclo_inicio === ciclo);
  const esperado = [opcoes[0], outra].join();
  if (outra === opcoes[0] || depoisResumo.join() !== esperado || depoisBusca.join() !== esperado || escondido || depoisSumir.join() !== esperado || !gravada || gravada.forma !== outra || gravada.ciclo_inicio !== ciclo) errs.push('a forma gravada não é a escolhida no cartão');
  // A forma escolhida deixa de existir: o campo fica vazio e nada é gravado.
  await doisCiclos.nth(0).selectOption(outra);
  await a.evaluate(async code => {
    const url = performance.getEntriesByType('resource').map(x => x.name).find(n => /\/js\/state\.js(\?|$)/.test(n));
    const { state } = await import(url);
    state.catalog.formas_pagamento = state.catalog.formas_pagamento.filter(f => f.code !== code);
  }, outra);
  await a.fill('#assBusca', 'paula');
  const semForma = await doisCiclos.nth(0).inputValue();
  const pagasAntes = (await db('assinatura_cobrancas')).filter(c => c.estado === 'paga').length;
  await cardDe(a, 'Paula Forma').locator('[data-ass-pagar]').first().click(); await a.waitForTimeout(500);
  const pagasDepois = (await db('assinatura_cobrancas')).filter(c => c.estado === 'paga').length;
  console.log('FORMA QUE DEIXOU DE EXISTIR:', JSON.stringify(semForma), '| pagamentos gravados:', pagasDepois - pagasAntes);
  if (semForma !== '' || pagasDepois !== pagasAntes) errs.push('forma que deixou de existir foi trocada por outra');

  // Red Team ASS-02: a consulta de mês anterior chega após a do mês atual.
  const mesAgora = fuso(new Date()).slice(0, 7);
  let liberarMes, sinalizarMes;
  const esperaMes = new Promise(ok => { liberarMes = ok; });
  const mesCapturado = new Promise(ok => { sinalizarMes = ok; });
  const responderMes = (rota, centavos) => rota.fulfill({ contentType: 'application/json', body: JSON.stringify({
    ok: true, data: { planos: [], acimaDoPreco: [], emAberto: [{ estado: 'prevista', comissaoCentavos: 1 }], totais: { brutoCentavos: centavos } }
  }) });
  await a.route('**/api/assinaturas/relatorio?*', async rota => {
    if (new URL(rota.request().url()).searchParams.get('mes') === mesAgora) return responderMes(rota, 22222);
    sinalizarMes(); await esperaMes; return responderMes(rota, 11111);
  });
  await a.locator('#assMesSeletor [data-atalho="last_month"]').click();
  await mesCapturado;
  await a.locator('#assMesSeletor [data-atalho="this_month"]').click();
  await a.waitForFunction(() => /222,22/.test(document.querySelector('#assResumoTotais')?.textContent || ''));
  const antiga = a.waitForResponse(r => r.url().includes('/assinaturas/relatorio?') && !r.url().includes('mes=' + mesAgora));
  liberarMes(); await antiga;
  await a.waitForTimeout(150);
  if (!/222,22/.test(await a.textContent('#assResumoTotais'))) errs.push('ASS-02 relatório atrasado substituiu o mês selecionado');
  await a.unroute('**/api/assinaturas/relatorio?*');

  // A lista antiga sai ANTES da pausa real; a nova lista deve prevalecer após a resposta atrasada.
  const modulo = async () => a.evaluate(async () => {
    const url = performance.getEntriesByType('resource').map(x => x.name).find(n => /\/js\/ui\/assinantes\.js(\?|$)/.test(n));
    return Boolean(url);
  });
  if (!await modulo()) throw Error('módulo Assinantes não encontrado');
  const carregar = async (chave) => a.evaluate(async chave => {
    const url = performance.getEntriesByType('resource').map(x => x.name).find(n => /\/js\/ui\/assinantes\.js(\?|$)/.test(n));
    const m = await import(url); window[chave] = m.carregarAssinantes();
  }, chave);
  let liberarLista, sinalizarLista;
  const esperaLista = new Promise(ok => { liberarLista = ok; });
  const listaCapturada = new Promise(ok => { sinalizarLista = ok; });
  let primeiraLista = true;
  await a.route('**/api/assinaturas', async rota => {
    if (!primeiraLista) return rota.continue();
    primeiraLista = false;
    const resposta = await rota.fetch();
    sinalizarLista(); await esperaLista; return rota.fulfill({ response: resposta });
  });
  await carregar('__assVelha');
  await listaCapturada;
  const pausaReal = await fetch(`${API}/api/assinaturas/${s3.data.id}/pausar`, { method: 'POST', headers: auth });
  if (!pausaReal.ok) throw Error('pausa sintética falhou');
  const canonica = (await (await fetch(`${API}/api/assinaturas/${s3.data.id}`, { headers: auth })).json()).data;
  await carregar('__assNova');
  await a.evaluate(() => window.__assNova);
  console.log('ASS-02 estado canônico:', canonica.status);
  if (!/Pausada/.test(await cardDe(a, 'Paula Forma').innerText())) errs.push('nova leitura não mostrou pausa canônica');
  liberarLista(); await a.evaluate(() => window.__assVelha);
  if (canonica.status !== 'pausada' || !/Pausada/.test(await cardDe(a, 'Paula Forma').innerText())) errs.push('ASS-02 lista atrasada substituiu a fonte canônica');
  await a.unroute('**/api/assinaturas');

  // ASS-03 checkout real e estorno real em memória: o evento da UI deve refletir a contagem
  // da fonte canônica na lista aberta, com uma única leitura por evento.
  const emitir = evento => a.evaluate(async evento => {
    const url = performance.getEntriesByType('resource').map(x => x.name).find(n => /\/js\/state\.js(\?|$)/.test(n));
    const { stateBus } = await import(url);
    stateBus.dispatchEvent(new CustomEvent(evento));
  }, evento);
  await a.fill('#assBusca', '');
  const assinaturaC2 = (await db('assinaturas')).find(x => x.cliente_id === c2.id);
  const pro = (await db('profissionais')).find(x => x.nome === 'Bruno');
  const fechamento = await fetch(`${API}/api/checkout/close`, { method: 'POST', headers: auth, body: JSON.stringify({
    idempotencyKey: require('crypto').randomUUID(), clienteId: c2.id,
    itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: pro.id, assinaturaId: assinaturaC2.id }], payments: []
  }) });
  if (!fechamento.ok) throw Error('comanda sintética: ' + await fechamento.text());
  const fechado = (await fechamento.json()).data.saved.comandoId;
  let leituras = 0; let leiturasAgenda = 0;
  await a.route('**/api/assinaturas', rota => { leituras++; return rota.continue(); });
  await a.route('**/api/agenda/semana?*', rota => { leiturasAgenda++; return rota.continue(); });
  await emitir('checkout:closed');
  await cardDe(a, c2.nome).filter({ hasText: 'Corte: 1 de 4' }).waitFor();
  if (leituras !== 1 || leiturasAgenda !== 1) errs.push('ASS-03 checkout não fez uma única leitura de lista/agenda');
  const estorno = await fetch(`${API}/api/comandas/${fechado}/estorno`, { method: 'POST', headers: auth, body: JSON.stringify({
    idempotencyKey: require('crypto').randomUUID(), tipo: 'total', motivoCodigo: 'erro_lancamento', motivo: 'Teste sintético de atualização'
  }) });
  if (!estorno.ok) throw Error('estorno sintético: ' + await estorno.text());
  const usoCanonico = (await (await fetch(`${API}/api/assinaturas/${assinaturaC2.id}`, { headers: auth })).json()).data.usosDoCiclo[0].usados;
  await emitir('estorno:feito');
  const voltou = await cardDe(a, c2.nome).filter({ hasText: 'Corte: 0 de 4' }).waitFor({ timeout: 4000 }).then(() => true, () => false);
  console.log('ASS-03 uso canônico após estorno:', usoCanonico, '| tela atualizada:', voltou, '| leituras lista/agenda:', leituras, leiturasAgenda);
  if (usoCanonico !== 0 || !voltou || leituras !== 2 || leiturasAgenda !== 2) errs.push('ASS-03 estorno não revalidou uso/agenda uma única vez');
  await a.unroute('**/api/assinaturas');
  await a.unroute('**/api/agenda/semana?*');

  // 4) Profissional sem a aba.
  const pr = await nova();
  await login(pr, 'profissional@dev.local');
  await irParaGestao(pr);
  const vePro = await pr.locator('#subtabBtnAssinantes').isVisible().catch(() => false);
  console.log('PROFISSIONAL vê Assinantes:', vePro);
  if (vePro) errs.push('profissional vê Assinantes');

  const violacoes = [...violR, ...await a.evaluate(() => window.__csp), ...csp];
  console.log('VIOLAÇÕES CSP:', JSON.stringify(violacoes)); if (violacoes.length) process.exitCode = 1;
  console.log('ERROS:', JSON.stringify(errs)); if (errs.length) process.exitCode = 1;
  await b.close();
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
