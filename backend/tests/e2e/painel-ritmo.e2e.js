// E2E do Ritmo de hoje (D-094, parte 2): o gestor vê o bloco nas folhas Dinheiro e Caixa e a linha curta
// na face do cartão Caixa; os números da tela são os da resposta de GET /cockpit/ritmo (a rota é
// capturada no próprio teste e comparada); a barra tem as 2 partes e a estimativa vem marcada.
// Sem meta: aparece o motivo e nenhum R$ do ritmo. Meta coberta pela agenda ≠ meta batida; vitória só pelo realizado. Recepção: a
// rota nem é chamada. Controle negativo: a mesma conferência, com um número adulterado, reprova; e o
// nome de profissional com HTML aparece como texto.
//
// Horário: o "já na agenda" depende do relógio (o seed tem horários 10:00/11:00 e a grade fecha às 13:00).
// Para o teste valer a qualquer hora, o agendamento semeado está "aguardando" (cliente já na cadeira):
// conta enquanto o dia não acabou, sem depender do horário. Os números esperados vêm sempre da resposta
// da rota; o teste só fixa o que ele mesmo gravou (um checkout de 40,00 e um agendamento de 60,00).
// Uso: node backend/tests/e2e/run-all.js painel-ritmo   (E2E_SHOT_DIR=pasta guarda as capturas)
const { autorizacaoAdmin } = require('./sessao-fixture');
const path = require('path');
const { randomUUID } = require('crypto');
const { chromium } = require('playwright');
const { abrirFolha, fecharFolhas } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API = BASE.split('apiBase=')[1].replace(/\/api$/, '');
const SHOTS = process.env.E2E_SHOT_DIR;
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const semear = (t, linhas) => fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) }).then(r => r.json());
const preparar = async (p, body) => fetch(`${API}/api${p}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const digitos = t => String(t).replace(/\D/g, '');
const reais = c => digitos((c / 100).toFixed(2));
const ROTA_RITMO = r => new URL(r.url()).pathname === '/api/cockpit/ritmo';

async function entrar(b, email) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
  p.errs = [];
  p.chamadasRitmo = 0;
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`); });
  p.on('request', q => { if (new URL(q.url()).pathname === '/api/cockpit/ritmo') p.chamadasRitmo++; });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  return p;
}

// Abre o Painel (saindo e voltando, para a aba buscar de novo) e devolve o JSON da rota do ritmo.
async function painelComRitmo(p) {
  await fecharFolhas(p);
  if (await p.isVisible('#painelBento')) await p.click('#navAgenda');
  const resposta = p.waitForResponse(ROTA_RITMO, { timeout: 10000 });
  await p.click('#navDashboard');
  const r = await resposta;
  const corpo = (await r.json()).data;
  await p.waitForFunction(() => !/Calculando/.test(document.getElementById('ritmoDinheiro').textContent), null, { timeout: 8000 });
  return corpo;
}

// Compara o bloco `#<id>` com a resposta da rota. Devolve a lista do que não bate (vazia = tudo certo).
async function divergencias(p, id, r) {
  const m = r.salao.meta;
  const lista = [];
  const lido = chave => p.evaluate(({ id, chave }) => {
    const n = document.querySelector(`#${id} [data-ritmo="${chave}"]`);
    return n ? { texto: n.textContent, centavos: n.dataset.centavos } : null;
  }, { id, chave });
  for (const [chave, campo] of [['meta', 'metaDiaCentavos'], ['feito', 'feitoHojeCentavos'], ['agenda', 'jaNaAgendaCentavos'], ['falta', 'faltaCentavos']]) {
    const v = await lido(chave);
    if (!v) { lista.push(`${chave}: ausente`); continue; }
    if (digitos(v.texto) !== reais(m[campo]) || Number(v.centavos) !== m[campo]) lista.push(`${chave}: tela ${v.texto.trim()} (${v.centavos}) × rota ${m[campo]}`);
  }
  const porCliente = await lido('porCliente');
  const devia = m.faltaPorClienteCentavos !== null && m.faltaCentavos > 0;
  if (devia !== Boolean(porCliente)) lista.push(`porCliente: ${porCliente ? 'aparece' : 'não aparece'} mas a rota diz ${m.faltaPorClienteCentavos}`);
  if (devia && porCliente && (digitos(porCliente.texto) !== reais(m.faltaPorClienteCentavos) || !/^\+\s*R\$/.test(porCliente.texto.trim()))) lista.push(`porCliente: tela ${porCliente.texto.trim()} × rota ${m.faltaPorClienteCentavos}`);
  return lista;
}

(async () => {
  // ---- Preparo: um checkout hoje (Ana, Barba 40,00) e um cliente já aguardando hoje (Ana, Corte 60,00) ----
  const barba = (await db('servicos')).find(x => x.nome === 'Barba'); const corte = (await db('servicos')).find(x => x.nome === 'Corte');
  const profs = await db('profissionais'); const ana = profs.find(x => x.nome === 'Ana'); const bruno = profs.find(x => x.nome === 'Bruno');
  const cliente = (await db('clientes'))[0];
  const c = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-ritmo-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 4000 }] });
  confere('preparo: checkout de hoje fechado', c.ok === true, JSON.stringify(c.error || ''));
  const ag = await semear('agendamentos', [{ id: randomUUID(), empresa_id: ana.empresa_id, profissional_id: ana.id, servico_id: corte.id, cliente_id: cliente.id, data: hojeSP, horario: '09:00:00', duracao_min: 60, status: 'aguardando', valor_centavos: 6000 }]);
  const xssNome = 'Zé <i id="xss-ritmo">teste</i>';
  const xss = await semear('profissionais', [{ id: randomUUID(), empresa_id: ana.empresa_id, nome: xssNome, ativo: true, horario: ana.horario, overrides: {} }]);
  confere('preparo: agendamento aguardando e profissional com HTML no nome semeados', ag.ok === true && xss.ok === true);
  const profXss = (await db('profissionais')).find(x => x.nome === xssNome);

  const b = await chromium.launch();
  const a = await entrar(b, 'admin@dev.local');
  const definir = async (profissionalId, valor) => a.evaluate(async ({ id, mes, valor }) => {
    const { api } = await import('/js/api.js');
    try { await api('/metas', { method: 'PUT', body: { profissionalId: id, mes, tipo: 'faturamento', valorAlvo: valor, motivo: 'E2E (D-104: depois do corte o motivo é exigido)' } }); return { ok: true }; } catch (e) { return { ok: false, erro: e.message }; }
  }, { id: profissionalId, mes: hojeSP.slice(0, 7), valor });

  // ---- A) Sem meta: o motivo, nenhum número, e o caminho para cadastrar ----
  const semMeta = await painelComRitmo(a);
  confere('sem meta: a rota devolve meta null e o motivo', semMeta.salao.meta === null && /Cadastre a meta do mês/.test(semMeta.salao.motivo || ''), JSON.stringify(semMeta.salao));
  await abrirFolha(a, 'dinheiro');
  const textoSem = await a.textContent('#ritmoDinheiro');
  confere('sem meta (Dinheiro): mostra o motivo', /Cadastre a meta do mês/.test(textoSem), textoSem.replace(/\s+/g, ' '));
  confere('sem meta (Dinheiro): nenhum R$ nem linha do ritmo', !/R\$/.test(textoSem) && (await a.locator('#ritmoDinheiro [data-ritmo="meta"], #ritmoDinheiro .ritmo-barra').count()) === 0, textoSem.replace(/\s+/g, ' '));
  confere('sem meta (Dinheiro): botão para cadastrar a meta, com 44px', await a.isVisible('#ritmoDinheiro [data-ritmo-metas]') && (await a.locator('#ritmoDinheiro [data-ritmo-metas]').boundingBox()).height >= 44);
  if (SHOTS) { await a.waitForTimeout(400); await a.screenshot({ path: path.join(SHOTS, 'painel-ritmo-sem-meta.png') }); }
  await a.click('#ritmoDinheiro [data-ritmo-metas]');
  await a.waitForSelector('#tab-metas:not(.hidden)');
  confere('sem meta: o botão abre Metas, com o foco no título e o app respondendo', await a.evaluate(() => document.activeElement.id) === 'metasTitulo' && await a.evaluate(() => document.getElementById('appRoot').inert === false));
  await a.click('#btnVoltarMetas');
  await a.waitForSelector('#painelBento', { state: 'visible' });
  confere('sem meta: voltar de Metas devolve o foco ao cartão Dinheiro', await a.evaluate(() => document.activeElement.id) === 'bentoDinheiro');
  await abrirFolha(a, 'caixa');
  confere('sem meta (Caixa): o bloco também mostra o motivo, sem R$', /Cadastre a meta do mês/.test(await a.textContent('#ritmoCaixa')) && !/R\$/.test(await a.textContent('#ritmoCaixa')));
  await fecharFolhas(a);
  confere('sem meta: a face do Caixa não muda', !(await a.isVisible('#bentoCaixaRitmo')) && !/meta de hoje/i.test(await a.textContent('#bentoCaixa')), await a.textContent('#bentoCaixa'));

  // ---- B) Com meta: Ana 30.000,00, Bruno 15.000,00 e o profissional com HTML no nome 1.000,00 ----
  const gravou = [await definir(ana.id, 3000000), await definir(bruno.id, 1500000), await definir(profXss.id, 100000)];
  confere('preparo: metas do mês gravadas', gravou.every(g => g.ok), JSON.stringify(gravou));
  const r = await painelComRitmo(a);
  const m = r.salao.meta;
  confere('a rota traz meta, feito de hoje e agenda (números do que o teste gravou)', m && m.estimativa === true && m.feitoHojeCentavos === 4000 && m.jaNaAgendaCentavos >= 6000 && m.faltaCentavos > 0, JSON.stringify(m));
  confere('a meta do mês é a soma das metas do teste', m.metaMesCentavos === 4600000, String(m && m.metaMesCentavos));
  await abrirFolha(a, 'dinheiro');
  confere('Dinheiro: o bloco "Ritmo de hoje" está no topo, abaixo do atalho de Desempenho', await a.evaluate(() => {
    const folha = document.getElementById('folhaDinheiro');
    const filhos = [...folha.querySelector('.sheet-box').children].map(n => n.id);
    return filhos.indexOf('ritmoDinheiro') === filhos.indexOf('btnAbrirDesempenho') + 1;
  }));
  confere('Dinheiro: números da tela = resposta da rota', (await divergencias(a, 'ritmoDinheiro', r)).length === 0, (await divergencias(a, 'ritmoDinheiro', r)).join(' | '));
  const tag = await a.textContent('#ritmoDinheiro .ritmo-tag');
  const linhaPorCliente = await a.locator('#ritmoDinheiro .ritmo-linha', { has: a.locator('[data-ritmo="porCliente"]') }).first().textContent({ timeout: 2000 }).catch(() => '');
  confere('Dinheiro: "por cliente que ainda vem" existe e vem marcado como estimativa', r.salao.meta.faltaPorClienteCentavos !== null && /Por cliente que ainda vem/.test(linhaPorCliente) && /\(estimativa\)/.test(linhaPorCliente), linhaPorCliente.replace(/\s+/g, ' '));
  confere('Dinheiro: o bloco inteiro é marcado "estimativa"', /estimativa/i.test(tag));
  const nota = await a.textContent('#ritmoDinheiro [data-ritmo="nota"]');
  confere('Dinheiro: nota com meta do mês, realizado até ontem e dias de trabalho restantes', nota.includes('Meta do mês') && digitos(nota).includes(reais(m.metaMesCentavos)) && /realizado até ontem/.test(nota) && new RegExp(`${m.diasRestantes} dias? de trabalho restantes?`).test(nota), nota);
  const barra = await a.evaluate(() => {
    const feito = document.querySelector('#ritmoDinheiro .ritmo-barra-feito'); const agenda = document.querySelector('#ritmoDinheiro .ritmo-barra-agenda');
    if (!feito || !agenda) return null;
    const cf = getComputedStyle(feito); const ca = getComputedStyle(agenda);
    return { feito: parseFloat(feito.style.width), agenda: parseFloat(agenda.style.width), corFeito: cf.backgroundColor, imagemFeito: cf.backgroundImage, corAgenda: ca.backgroundColor, imagemAgenda: ca.backgroundImage, rotulo: document.querySelector('#ritmoDinheiro .ritmo-barra').getAttribute('aria-label') };
  });
  const esperadoFeito = Math.min(100, m.feitoHojeCentavos * 100 / m.metaDiaCentavos);
  const esperadoAgenda = Math.min(100 - esperadoFeito, m.jaNaAgendaCentavos * 100 / m.metaDiaCentavos);
  confere('barra do dia: 2 partes, proporcionais à meta de hoje', barra && Math.abs(barra.feito - esperadoFeito) < 0.01 && Math.abs(barra.agenda - esperadoAgenda) < 0.01 && barra.feito > 0 && barra.agenda > 0, JSON.stringify(barra) + ` esperado ${esperadoFeito.toFixed(2)}/${esperadoAgenda.toFixed(2)}`);
  confere('barra do dia: "feito" e "na agenda" em tons diferentes', barra && barra.imagemFeito === 'none' && /gradient/.test(barra.imagemAgenda) && barra.corFeito !== 'rgba(0, 0, 0, 0)', JSON.stringify(barra));
  confere('barra do dia: rótulo acessível com os dois valores e legenda "Feito / Na agenda"', barra && /Feito R\$ 40,00/.test(barra.rotulo) && /Feito/.test(await a.textContent('#ritmoDinheiro .ritmo-legenda')) && /Na agenda/.test(await a.textContent('#ritmoDinheiro .ritmo-legenda')), barra && barra.rotulo);

  // Por profissional: recolhida; ao abrir, uma linha por profissional com meta, e o nome com HTML vira texto.
  confere('por profissional: recolhida até tocar', !(await a.isVisible('#ritmoDinheiro .ritmo-prof')) && await a.locator('#ritmoDinheiro details.ritmo-profs:not([open])').count() === 1);
  confere('por profissional: o resumo tem 44px', (await a.locator('#ritmoDinheiro .ritmo-profs summary').boundingBox()).height >= 44);
  await a.click('#ritmoDinheiro .ritmo-profs summary');
  const linhasProf = await a.locator('#ritmoDinheiro [data-ritmo-prof]').evaluateAll(ns => ns.map(n => ({ nome: n.querySelector('.ritmo-prof-nome').textContent, centavos: [...n.querySelectorAll('dd .ritmo-valor')].map(v => Number(v.dataset.centavos)) })));
  const esperadasProf = r.profissionais.map(p => ({ nome: p.nome, centavos: [p.meta.metaDiaCentavos, p.meta.feitoHojeCentavos + p.meta.jaNaAgendaCentavos, p.meta.faltaCentavos] }));
  confere('por profissional: 3 linhas (nome, meta, feito + agenda, falta) = resposta da rota', r.profissionais.length === 3 && JSON.stringify(linhasProf) === JSON.stringify(esperadasProf), JSON.stringify(linhasProf));
  confere('por profissional: a Ana tem o feito de hoje (40,00) e o Bruno, zero', r.profissionais.find(p => p.nome === 'Ana').meta.feitoHojeCentavos === 4000 && r.profissionais.find(p => p.nome === 'Bruno').meta.feitoHojeCentavos === 0);
  confere('por profissional: nome com HTML aparece como texto e não vira elemento', linhasProf.some(l => l.nome === xssNome) && (await a.locator('#xss-ritmo').count()) === 0);
  confere('a soma das metas de hoje dos profissionais não passa a do salão em mais de 1 centavo por profissional', r.profissionais.reduce((s, p) => s + p.meta.metaDiaCentavos, 0) - m.metaDiaCentavos <= r.profissionais.length);
  confere('sem rolagem horizontal em 390px', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#folhaDinheiro .sheet-box').scrollWidth <= document.querySelector('#folhaDinheiro .sheet-box').clientWidth));
  if (SHOTS) { await a.locator('#ritmoDinheiro').scrollIntoViewIfNeeded(); await a.waitForTimeout(400); await a.screenshot({ path: path.join(SHOTS, 'painel-ritmo-dinheiro.png') }); }

  // Caixa: o mesmo bloco, no topo da folha, com os mesmos números.
  await abrirFolha(a, 'caixa');
  confere('Caixa: o bloco é o primeiro da folha', await a.evaluate(() => document.querySelector('#folhaCaixa .sheet-box').children[2]?.id === 'ritmoCaixa'));
  confere('Caixa: números da tela = resposta da rota', (await divergencias(a, 'ritmoCaixa', r)).length === 0, (await divergencias(a, 'ritmoCaixa', r)).join(' | '));
  confere('Caixa: estimativa marcada', /estimativa/i.test(await a.textContent('#ritmoCaixa .ritmo-tag')) && /\(estimativa\)/.test(await a.textContent('#ritmoCaixa')));
  confere('Caixa: o fechamento de caixa continua na folha', await a.isVisible('#folhaCaixa #cardCaixa'));
  if (SHOTS) { await a.waitForTimeout(300); await a.screenshot({ path: path.join(SHOTS, 'painel-ritmo-caixa.png') }); }
  await fecharFolhas(a);
  const face = await a.textContent('#bentoCaixaRitmo');
  confere('face do Caixa: "Falta R$ W após agenda para a meta de hoje" com o W da rota', await a.isVisible('#bentoCaixaRitmo') && new RegExp('^Falta R\\$').test(face.trim()) && /após agenda para a meta de hoje$/.test(face.trim()) && digitos(face) === reais(m.faltaCentavos), face);

  // Controle negativo: a mesma conferência, com um número adulterado, tem de reprovar.
  const adulterada = JSON.parse(JSON.stringify(r)); adulterada.salao.meta.faltaCentavos += 1;
  const dif = await divergencias(a, 'ritmoDinheiro', adulterada);
  confere('controle negativo: com a "falta" da rota adulterada em 1 centavo a conferência reprova', dif.length >= 1 && /falta/.test(dif[0]), dif.join(' | '));
  const adulterada2 = JSON.parse(JSON.stringify(r)); adulterada2.salao.meta.faltaPorClienteCentavos = null;
  confere('controle negativo: sem o "por cliente" na rota, a tela que o mostra reprova', (await divergencias(a, 'ritmoDinheiro', adulterada2)).some(x => /porCliente/.test(x)));

  // ---- C) A agenda cobre a previsão mas não comprova venda; depois a venda cobre de fato.
  const alvoPrevisto = m.realizadoAteOntemCentavos + (m.feitoHojeCentavos + Math.floor(m.jaNaAgendaCentavos / 2)) * m.diasRestantes;
  const previstas = [await definir(ana.id, alvoPrevisto - 200), await definir(bruno.id, 100), await definir(profXss.id, 100)];
  confere('preparo: alvo de hoje acima do feito e coberto pela agenda', previstas.every(g => g.ok));
  const coberta = await painelComRitmo(a);
  confere('rota: falta zero, mas realizado abaixo da meta de hoje', coberta.salao.meta.faltaCentavos === 0 && coberta.salao.meta.feitoHojeCentavos < coberta.salao.meta.metaDiaCentavos, JSON.stringify(coberta.salao.meta));
  await abrirFolha(a, 'dinheiro');
  confere('previsão: sem selo de vitória no detalhe', /coberta pela agenda/i.test(await a.textContent('#ritmoDinheiro [data-ritmo="prevista"]')) && (await a.locator('#ritmoDinheiro [data-ritmo="alcancada"]').count()) === 0 && (await divergencias(a, 'ritmoDinheiro', coberta)).length === 0);
  await fecharFolhas(a);
  confere('previsão: face não declara vitória', /coberta pela agenda/i.test(await a.textContent('#bentoCaixaRitmo')));
  const alvoReal = m.realizadoAteOntemCentavos + Math.max(1, m.feitoHojeCentavos - 1) * m.diasRestantes;
  const baixas = [await definir(ana.id, alvoReal - 200), await definir(bruno.id, 100), await definir(profXss.id, 100)];
  confere('preparo: metas baixas gravadas', baixas.every(g => g.ok), JSON.stringify(baixas));
  const batida = await painelComRitmo(a);
  confere('a rota diz falta 0 e a tela diz "Meta de hoje alcançada"', batida.salao.meta.faltaCentavos === 0 && batida.salao.meta.feitoHojeCentavos >= batida.salao.meta.metaDiaCentavos, JSON.stringify(batida.salao.meta));
  await abrirFolha(a, 'dinheiro');
  confere('falta 0 (Dinheiro): "Meta de hoje alcançada", sem "por cliente"', /Meta de hoje alcançada/.test(await a.textContent('#ritmoDinheiro [data-ritmo="alcancada"]')) && (await a.locator('#ritmoDinheiro [data-ritmo="porCliente"]').count()) === 0
    && (await divergencias(a, 'ritmoDinheiro', batida)).length === 0, (await divergencias(a, 'ritmoDinheiro', batida)).join(' | '));
  await fecharFolhas(a);
  confere('falta 0: a face do Caixa diz "Meta de hoje alcançada"', /Meta de hoje alcançada/.test(await a.textContent('#bentoCaixaRitmo')) && await a.isVisible('#bentoCaixaRitmo'));
  console.log('ADMIN erros:', JSON.stringify(a.errs));

  // ---- Recepção: nada do ritmo, e a rota nem é chamada ----
  const rc = await entrar(b, 'recepcao@dev.local');
  await rc.click('#navDashboard');
  await rc.waitForFunction(() => !/…/.test(document.getElementById('bentoAgendaValor').textContent), null, { timeout: 10000 });
  await rc.waitForTimeout(800);
  await abrirFolha(rc, 'caixa');
  confere('recepção: a rota /cockpit/ritmo não é chamada', rc.chamadasRitmo === 0, String(rc.chamadasRitmo));
  confere('recepção: nenhum bloco do ritmo no DOM com conteúdo e nada visível', await rc.evaluate(() => [...document.querySelectorAll('[data-ritmo-bloco]')].every(n => n.classList.contains('hidden') && n.textContent.trim() === '')) && !(await rc.isVisible('#ritmoCaixa')));
  confere('recepção: o Caixa dela segue (fechamento) e a face não traz o ritmo', await rc.isVisible('#folhaCaixa #cardCaixa') && !(await rc.isVisible('#bentoCaixaRitmo')) && !/meta de hoje/i.test(await rc.textContent('#bentoCaixa')));
  if (SHOTS) { await rc.waitForTimeout(300); await rc.screenshot({ path: path.join(SHOTS, 'painel-ritmo-recepcao.png') }); }
  await fecharFolhas(rc);
  confere('recepção: o texto do Painel não cita "Ritmo de hoje"', !/Ritmo de hoje/.test(await rc.evaluate(() => document.getElementById('tab-dashboard').innerText)));
  // Controle negativo da checagem de requisições: o admin chamou a rota (o contador conta de fato).
  confere('controle negativo: o contador de requisições enxerga a chamada do gestor', a.chamadasRitmo >= 3, String(a.chamadasRitmo));
  console.log('RECEPÇÃO erros:', JSON.stringify(rc.errs));
  if (a.errs.length || rc.errs.length) falhas++;
  await b.close();
  if (falhas) { console.log(`E2E FALHOU (${falhas})`); process.exit(1); }
  console.log('E2E painel-ritmo OK');
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
