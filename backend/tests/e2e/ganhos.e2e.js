// E2E (Playwright/Chromium): Gestão > Ganhos (profissional vê só os seus; admin escolhe)
// e Dashboard > "Exportar para o contador (CSV)" sob a CSP de produção.
// Requer: node backend/scripts/dev-memory-api.js (seed padrão) + PWA em :5599.
const { autorizacaoAdmin } = require('./sessao-fixture');
const fs = require('fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { abrirFolha } = require('./navegacao');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (path, body) => fetch(`${API}/api${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };

async function entrar(b, email) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.erros = [];
  p.on('pageerror', e => {p.erros.push(e.message);console.error('RUNTIME',e.stack);});
  p.on('response', r => { if (r.status() >= 400) p.erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  return p;
}

(async () => {
  // P1.6: somente o runner local com a API de memória e dados sintéticos.
  for (const origem of [API, WEB]) assert.match(origem, /^http:\/\/127\.0\.0\.1:\d+$/, 'destino deve ser loopback');
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const corte = servicos.find(s => s.nome === 'Corte'); const barba = servicos.find(s => s.nome === 'Barba');
  const ana = profs.find(p => p.nome === 'Ana'); const outro = profs.find(p => p.id !== ana.id);
  const c1 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-gn-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 5000 }], gorjetaCentavos: 1000 });
  const ag = (await db('agendamentos')).find(a => a.data === hojeSP && a.status === 'agendado' && a.servico_id === corte.id && a.profissional_id === outro.id);
  assert.ok(ag, 'agenda sintética do mesmo cliente/profissional');
  const pedido = { data: hojeSP, clienteId: ag.cliente_id, agendamentoId: ag.id, idempotencyKey: 'e2e-gn-2', itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: outro.id }], payments: [{ formaCode: 'pix', valorCentavos: 6500 }], gorjetaCentavos: 500 };
  const c2 = await preparar('/checkout/close', pedido);
  assert.ok(c2.ok, JSON.stringify(c2.error));
  const id = c2.data.saved.comandoId;
  const vinculos = async () => (await db('checkout_agendamentos_046')).filter(v => v.agendamento_id === ag.id);
  assert.equal((await vinculos()).length, 1);
  assert.equal((await vinculos())[0].comando_id, id);
  assert.equal((await db('agendamentos')).find(a => a.id === ag.id).status, 'concluido');
  const tabelas = ['comandos', 'comando_itens', 'comando_pagamentos', 'caixa_movimentos', 'checkout_agendamentos_046'];
  const contagens = async () => Promise.all(tabelas.map(async t => (await db(t)).length));
  const antesReplay = await contagens();
  const replay = await preparar('/checkout/close', pedido);
  assert.ok(replay.ok);
  assert.equal(replay.data.saved.comandoId, id);
  const conflito = await preparar('/checkout/close', { ...pedido, agendamentoId: require('node:crypto').randomUUID() });
  assert.equal(conflito.ok, false);
  assert.equal(conflito.error.code, 'IDEMPOTENCY_MISMATCH');
  assert.deepEqual(await contagens(), antesReplay, 'replay e chave divergente não geram efeitos novos');
  const fechamento = await preparar('/caixa/fechamentos', { data: hojeSP, contadoDinheiroCentavos: 0, idempotencyKey: 'p16-caixa' });
  assert.ok(fechamento.ok, JSON.stringify(fechamento.error));
  assert.equal(fechamento.data.quantidadeComandas, 2);
  assert.equal(fechamento.data.diferencaCentavos, 0);
  console.log('P1.6 memória: vínculo único, replay, conflito e fechamento persistido OK');
  confere('checkouts do seed', c1.ok && c2.ok, JSON.stringify([c1.error, c2.error]));
  const itens = await db('comando_itens'); const gorjetas = await db('comando_gorjetas');
  const esperadoAna = itens.filter(i => i.profissional_id === ana.id).reduce((s, i) => s + i.comissao_centavos, 0) + gorjetas.filter(g => g.profissional_id === ana.id).reduce((s, g) => s + g.valor_liquido_centavos, 0);
  const esperadoOutro = itens.filter(i => i.profissional_id === outro.id).reduce((s, i) => s + i.comissao_centavos, 0) + gorjetas.filter(g => g.profissional_id === outro.id).reduce((s, g) => s + g.valor_liquido_centavos, 0);

  // O saldo exibido vem do ledger M16 (não da soma visual de relatórios antigos).
  for (const c of [c1,c2]) {
    const eco = await preparar('/contas/checkout/ecossistema', { comandoId:c.data.saved.comandoId, idempotencyKey:'eco:'+c.data.saved.comandoId });
    confere('integração M16 do fechamento',eco.ok,JSON.stringify(eco.error||''));
  }
  const unidade=(await db('unidades'))[0].id;
  const ledger=await db('professional_wallet_ledger');
  const saldo=id=>ledger.filter(l=>l.professional_id===id&&l.unidade_id===unidade).reduce((n,l)=>n+Number(l.net_cents),0);
  const brl=v=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(v)/100).replace(/\s/g,'');
  const b = await chromium.launch();
  const prof=await entrar(b,'profissional@dev.local');
  await prof.click('#navAvatar');await prof.click('#navMetas');
  await prof.waitForSelector('#metasEquipe [data-equipe-prof]');
  confere('profissional: apenas sua linha',await prof.locator('#metasEquipe [data-equipe-prof]').count()===1);
  confere('profissional: período e unidade visíveis',await prof.isVisible('#mgPeriodo')&&await prof.isVisible('#mgEscopo'));
  const minha=prof.locator(`#metasEquipe [data-equipe-prof="${ana.id}"]`);
  confere('profissional: saldo da linha é ledger', (await minha.innerText()).replace(/\s/g,'').includes(brl(saldo(ana.id))));
  await minha.locator('button').focus();await prof.keyboard.press('Enter');await prof.waitForSelector('#mgDrawer[open] #o5ProfDisponivel');
  confere('profissional: extrato só leitura',!(await prof.isVisible('#mgVale'))&&!(await prof.isVisible('#mgLote'))&&await prof.locator('#o5ValeForm').count()===0);
  confere('profissional: saldo do drawer é ledger',(await prof.innerText('#o5ProfDisponivel')).replace(/\s/g,'')===brl(saldo(ana.id)));
  const extratoAna=prof.locator('#mgDrawer .mg-extrato');
  confere('profissional: extrato abre no resumo',await extratoAna.locator('details[open]').count()===0&&/Gorjetas/.test(await extratoAna.innerText())&&!/Salão-Parceiro/.test(await extratoAna.innerText()));
  await extratoAna.locator('details[data-grupo="gorjetas"] summary').click();
  const gorjetasAna=(await extratoAna.locator('details[data-grupo="gorjetas"]').innerText()).replace(/\s+/g,' ');
  confere('profissional: um toque mostra dia e comanda',/Gorjeta \d\d\/\d\d · comanda das \d\d:\d\d R\$ 10,00/.test(gorjetasAna),gorjetasAna);
  await prof.locator('#mgDrawer .mg-extrato').scrollIntoViewIfNeeded();
  await prof.screenshot({path:'/tmp/hopeos-extrato-profissional-mobile.png'});
  await prof.keyboard.press('Escape');
  confere('profissional: foco volta à linha',await minha.locator('button').evaluate(n=>n===document.activeElement));
  confere('profissional: sem overflow móvel',await prof.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  confere('profissional: sem erros',prof.erros.length===0,JSON.stringify(prof.erros));
  const recep=await entrar(b,'recepcao@dev.local');await recep.click('#navGestao');
  confere('recepção: sem acesso a Ganhos',!(await recep.isVisible('#navMetas')));
  const admin=await entrar(b,'admin@dev.local');await admin.click('#navGestao');await admin.click('#navMetas');
  await admin.waitForSelector('#metasEquipe [data-equipe-prof]');
  confere('gestão: quatro colunas',await admin.locator('.mg-equipe thead th').count()===4);
  await admin.click('[data-mg-sort="saldo"]');
  confere('gestão: ordenação a um toque',await admin.getAttribute('[data-mg-sort="saldo"]','aria-pressed')==='true');
  await admin.screenshot({path:'/tmp/hopeos-s03-equipe-mobile.png'});
  await admin.locator(`#metasEquipe [data-equipe-prof="${outro.id}"]`).click();
  await admin.waitForSelector('#o5ProfDisponivel');
  confere('gestão: saldo do colega vem do ledger',(await admin.innerText('#o5ProfDisponivel')).replace(/\s/g,'')===brl(saldo(outro.id)));
  confere('gestão: ações ficam no drawer',await admin.isVisible('#mgVale')&&await admin.isVisible('#mgLote'));
  const ergonomia=await admin.evaluate(()=>{
    const botoes=[...document.querySelectorAll('.mg-ordem button,.mg-acoes button,.mg-pessoa,[data-mg-close]')].filter(n=>n.getClientRects().length);
    const cor=s=>(s.match(/[\d.]+/g)||[]).slice(0,3).map(Number);
    const lum=rgb=>rgb.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
    const contrast=n=>{const st=getComputedStyle(n);let p=n,bg=st.backgroundColor;while(bg==='rgba(0, 0, 0, 0)'&&p.parentElement){p=p.parentElement;bg=getComputedStyle(p).backgroundColor;}const a=lum(cor(st.color)),b=lum(cor(bg));return(Math.max(a,b)+.05)/(Math.min(a,b)+.05);};
    return{toque:botoes.every(n=>n.getBoundingClientRect().height>=48&&n.getBoundingClientRect().width>=44),contraste:botoes.every(n=>contrast(n)>=4.5),blur:getComputedStyle(document.getElementById('mgDrawer')).backdropFilter};
  });
  confere('mobile: ações >=48px e contraste AA',ergonomia.toque&&ergonomia.contraste,JSON.stringify(ergonomia));
  confere('mobile: dinheiro sem backdrop-filter',ergonomia.blur==='none');
  await admin.locator('#mgDrawer').evaluate(n=>{n.scrollTop=n.scrollHeight;});
  confere('drawer: período e saldo permanecem visíveis ao rolar',await admin.locator('#mgDrawer').evaluate(n=>{const d=n.getBoundingClientRect();return ['mgDrawerPeriodo','mgDrawerSaldo'].every(id=>{const r=document.getElementById(id).getBoundingClientRect();return r.top>=d.top&&r.bottom<=d.bottom;});}));
  await admin.locator('#mgDrawer').evaluate(n=>{n.scrollTop=0;});
  await admin.screenshot({path:'/tmp/hopeos-s03-drawer-mobile.png'});
  await admin.setViewportSize({width:1280,height:900});
  confere('desktop: drawer lateral sem overflow',await admin.locator('#mgDrawer').evaluate(n=>{const r=n.getBoundingClientRect();return r.width<=540&&Math.abs(r.right-innerWidth)<=1&&document.documentElement.scrollWidth<=innerWidth+1;}));
  await admin.screenshot({path:'/tmp/hopeos-s03-drawer-desktop.png'});
  await admin.setViewportSize({width:390,height:844});

  await admin.click('[data-mg-close]');
  await admin.click('#navDashboard'); await abrirFolha(admin, 'dinheiro'); await admin.waitForSelector('#dbCotaPartePanel:not(.hidden)', { timeout: 10000 });
  const [download] = await Promise.all([admin.waitForEvent('download', { timeout: 10000 }), admin.click('#btnExportarContador')]);
  const csv = fs.readFileSync(await download.path(), 'utf8');
  const linhas = csv.trim().split('\r\n');
  confere('CSV: nome do arquivo', download.suggestedFilename() === `servicos-prestados-${hojeSP.slice(0, 7)}.csv`, download.suggestedFilename());
  confere('CSV: BOM + cabeçalho + 2 linhas', csv.charCodeAt(0) === 0xFEFF && linhas.length === 3 && linhas[0].includes('Cota-parte salão (R$)'), `${linhas.length} linhas`);
  confere('CSV: valores em reais com vírgula', linhas.some(l => l.includes(';40,00;')) && linhas.some(l => l.includes(';60,00;')), linhas.slice(1).join(' | '));
  confere('CSV: mensagem de confirmação', /2 linha\(s\) exportada/.test(await admin.textContent('#exportarContadorMsg')));
  // Mesma comanda: estorno total preserva venda original, vínculo e fechamento.
  const original = (await db('comando_itens')).filter(i => i.comando_id === id);
  const movComanda = async () => (await db('caixa_movimentos')).filter(m => m.comando_id === id);
  const estorno = await preparar(`/comandas/${id}/estorno`, { tipo: 'total', idempotencyKey: 'p16-estorno', motivoCodigo: 'erro_lancamento', motivo: 'Estorno da jornada sintética' });
  assert.ok(estorno.ok, JSON.stringify(estorno.error));
  assert.deepEqual((await db('comando_itens')).filter(i => i.comando_id === id), original);
  assert.equal((await vinculos()).length, 1);
  assert.equal((await vinculos())[0].comando_id, id);
  assert.equal((await movComanda()).reduce((n,m) => n + Number(m.valor_centavos), 0), 0);
  assert.equal((await db('caixa_fechamentos')).filter(f => f.id === fechamento.data.id).length, 1);
  const ganhos = await preparar(`/relatorios/meus-ganhos?mes=${hojeSP.slice(0,7)}&profissionalId=${outro.id}`);
  assert.ok(ganhos.ok, JSON.stringify(ganhos.error));
  const extrato = ganhos.data.extrato.linhas.filter(l => l.comandaId === id);
  assert.ok(extrato.some(l => l.lancamento === 'venda' && l.valorCentavos > 0));
  assert.ok(extrato.some(l => l.lancamento === 'estorno' && l.valorCentavos < 0));
  assert.equal(extrato.reduce((n,l) => n + l.valorCentavos, 0), 0);
  const [apos] = await Promise.all([admin.waitForEvent('download', { timeout: 10000 }), admin.click('#btnExportarContador')]);
  const linhasApos = fs.readFileSync(await apos.path(), 'utf8').trim().split('\r\n').slice(1).map(l => l.split(';')).filter(l => l[2] === id);
  // Valores monetários validados em centavos (csvMoeda) saem como número pt-BR sem apóstrofo;
  // texto livre iniciado por =/+/-/@/\t/\r segue neutralizado contra formula injection.
  assert.deepEqual(linhasApos.map(l => [l[1], l[7]]).sort(), [['estorno', '-60,00'], ['venda', '60,00']]);
  const relatorio = await preparar(`/relatorios/servicos-prestados?mes=${hojeSP.slice(0,7)}`);
  assert.ok(relatorio.ok, JSON.stringify(relatorio.error));
  const valoresApi = relatorio.data.linhas.filter(l => l.comandaId === id).map(l => [l.lancamento, l.valorCentavos]).sort();
  assert.deepEqual(valoresApi, [['estorno', -6000], ['venda', 6000]]);
  const valoresCsv = linhasApos.map(l => {
    const decimal = /^(-?)([0-9]+),([0-9]{2})$/.exec(l[7]);
    assert.ok(decimal, 'decimal numérico pt-BR sem apóstrofo na fixture CSV');
    return [l[1], (decimal[1] === '-' ? -1 : 1) * (Number(decimal[2]) * 100 + Number(decimal[3]))];
  }).sort();
  assert.deepEqual(valoresCsv, valoresApi);
  assert.equal(valoresCsv.reduce((n,l) => n + l[1], 0), 0);
  console.log('P1.6 memória: estorno, extrato, caixa e CSV da mesma comanda reconciliados');
  // Estorno com comissão: a linha negativa diz serviço, comanda e motivo.
  const comissao = await fetch(`${API}/api/servicos/${corte.id}`, { method: 'PATCH', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify({ comissaoPct: 40 }) });
  assert.equal(comissao.status, 200);
  const c3 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-gn-3', itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: outro.id }], payments: [{ formaCode: 'pix', valorCentavos: 6000 }] });
  assert.ok(c3.ok, JSON.stringify(c3.error));
  const estorno3 = await preparar(`/comandas/${c3.data.saved.comandoId}/estorno`, { tipo: 'total', idempotencyKey: 'e2e-gn-3-est', motivoCodigo: 'erro_lancamento', motivo: 'Estorno da jornada sintética' });
  assert.ok(estorno3.ok, JSON.stringify(estorno3.error));
  const contaOutro = await preparar(`/contas/colaborador/${outro.id}?inicio=${hojeSP.slice(0,7)}-01&fim=${hojeSP}`);
  assert.ok(contaOutro.ok, JSON.stringify(contaOutro.error));
  await admin.reload(); await admin.waitForSelector('#appRoot:not(.hidden)');
  await admin.click('#navGestao'); await admin.click('#navMetas');
  await admin.locator(`#metasEquipe [data-equipe-prof="${outro.id}"]`).click();
  const extratoTela = admin.locator('#mgDrawer .mg-extrato');
  confere('extrato: toque com 44px ou mais', await extratoTela.locator('summary').evaluateAll(ns => ns.every(n => n.getBoundingClientRect().height >= 44)));
  await extratoTela.scrollIntoViewIfNeeded();
  await admin.screenshot({ path: '/tmp/hopeos-extrato-resumo-mobile.png' });
  await extratoTela.locator('details[data-grupo="estornos"] summary').click();
  const linhaEstorno = (await extratoTela.locator('li').filter({ hasText: 'Corte estornado' }).innerText()).replace(/\s+/g, ' ');
  confere('extrato: estorno com serviço, comanda e motivo', /^Corte estornado \d\d\/\d\d · comanda das \d\d:\d\d · Erro de lançamento -R\$ 24,00$/.test(linhaEstorno), linhaEstorno);
  confere('extrato: saldo do fim do período é o saldo disponível', contaOutro.data.saldo_final_cents === contaOutro.data.account.available_balance_cents);
  confere('extrato: sem overflow móvel', await admin.locator('#mgDrawer').evaluate(n => n.scrollWidth <= n.clientWidth + 1));
  await extratoTela.scrollIntoViewIfNeeded();
  await admin.screenshot({ path: '/tmp/hopeos-extrato-estorno-mobile.png' });
  console.log('ADMIN erros:', JSON.stringify(admin.erros));

  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})();
