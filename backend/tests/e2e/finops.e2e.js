// E2E (Playwright/Chromium): caixa com fundo, sangria/suprimento e fechamento salvo
// (recepção) + saldo de comissão com vale, estorno e pagamento acima do saldo (admin),
// e visão só de leitura do profissional. Migration 010 (D-017), sob a CSP de produção.
const { autorizacaoAdmin } = require('./sessao-fixture');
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

async function entrar(b, email, esperados = []) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  p.erros = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => { const rota = `${r.status()} ${new URL(r.url()).pathname}`; if (r.status() >= 400 && !esperados.includes(rota)) p.erros.push(rota); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  return p;
}
const num = async (p, sel, attr) => Number(await p.getAttribute(sel, attr));

(async () => {
  await preparar('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const barba = servicos.find(s => s.nome === 'Barba'); const ana = profs.find(p => p.nome === 'Ana');
  // Barba 40,00 + gorjeta 10,00, tudo em dinheiro → 50,00 na gaveta; ganho da Ana = gorjeta líquida.
  const c1 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-fo-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'dinheiro', valorCentavos: 5000 }], gorjetaCentavos: 1000 });
  confere('checkout do seed', c1.ok, JSON.stringify(c1.error));
  const ganhoAna = (await db('comando_itens')).filter(i => i.profissional_id === ana.id).reduce((s, i) => s + i.comissao_centavos, 0) + (await db('comando_gorjetas')).filter(g => g.profissional_id === ana.id).reduce((s, g) => s + g.valor_liquido_centavos, 0);

  const b = await chromium.launch();

  // ---- Gestão: caixa (a recepção conta às cegas desde a D-099: roteiro caixa-cego) ----
  const r = await entrar(b, 'admin@dev.local');
  await r.click('#navDashboard'); await abrirFolha(r, 'caixa'); await r.waitForSelector('#caixaEsperado');
  confere('caixa: esperado inicial = vendas em dinheiro', await num(r, '#caixaEsperado', 'data-esperado') === 5000);
  confere('caixa: dia ainda não fechado', await r.getAttribute('#caixaStatusFechamento', 'data-fechado') === '0');
  await r.selectOption('#caixaAjusteTipo', 'suprimento'); await r.fill('#caixaAjusteValor', '20,00'); await r.fill('#caixaAjusteMotivo', 'Troco do banco');
  await r.click('#btnLancarAjuste'); await r.waitForSelector('[data-ajuste="suprimento"]');
  await r.fill('#caixaFundo', '100,00'); await r.fill('#caixaContado', '170,00'); await r.click('#btnConferirCaixa'); await r.waitForSelector('#caixaDiferenca');
  confere('caixa: fundo 100 + vendas 50 + suprimento 20 = 170', await num(r, '#caixaEsperado', 'data-esperado') === 17000);
  confere('caixa: conferência confere', await r.getAttribute('#caixaDiferenca', 'data-diferenca') === '0');
  await r.click('#btnFecharCaixa'); await r.click('#confirm-action-ok'); await r.waitForSelector('#caixaStatusFechamento[data-fechado="1"]');
  const fechamentos = await db('caixa_fechamentos');
  confere('caixa: fechamento gravado com esperado do servidor e autor', fechamentos.length === 1 && fechamentos[0].esperado_dinheiro_centavos === 17000 && fechamentos[0].diferenca_centavos === 0 && Boolean(fechamentos[0].actor_id), JSON.stringify(fechamentos.map(f => [f.esperado_dinheiro_centavos, f.diferenca_centavos])));
  confere('caixa: status "fechado" sem aviso', await r.getAttribute('#caixaStatusFechamento', 'data-desatualizado') === '0');
  await r.selectOption('#caixaAjusteTipo', 'sangria'); await r.fill('#caixaAjusteValor', '30,00'); await r.fill('#caixaAjusteMotivo', 'Depósito');
  await r.click('#btnLancarAjuste'); await r.waitForSelector('#caixaStatusFechamento[data-desatualizado="1"]');
  confere('caixa: sangria depois do fechamento avisa "feche de novo"', /feche de novo/.test(await r.textContent('#caixaStatusFechamento')));
  await r.fill('#caixaAjusteValor', ''); await r.click('#btnLancarAjuste');
  confere('caixa: ajuste sem valor é barrado na tela', /Informe o valor/.test(await r.textContent('#caixaAjusteMsg')) && (await db('caixa_ajustes')).length === 2);
  await r.locator('#cardCaixa').screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-finops-caixa.png') });
  console.log('CAIXA (admin) erros:', JSON.stringify(r.erros));

  // ---- M16: escrita exclusiva no drawer, vale limitado e fechamento auditável ----
  const unidade=(await db('unidades'))[0].id;
  const saldo=async()=> (await db('professional_wallet_ledger')).filter(l=>l.professional_id===ana.id&&l.unidade_id===unidade).reduce((n,l)=>n+BigInt(l.net_cents),0n);
  const brl=n=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(n)/100).replace(/\s/g,'');
  const inicial=await saldo();
  const a=await entrar(b,'admin@dev.local',[`422 /api/contas/colaborador/${ana.id}/vales`]);
  await a.click('#navGestao');await a.click('#navMetas');await a.locator(`#metasEquipe [data-equipe-prof="${ana.id}"]`).click();await a.waitForSelector('#o5ProfDisponivel');
  confere('M16: saldo inicial do ledger',(await a.innerText('#o5ProfDisponivel')).replace(/\s/g,'')===brl(inicial));
  await a.click('#mgVale');await a.fill('#o5ValeValor','20,00');
  const refresh=a.waitForResponse(r=>new URL(r.url()).pathname==='/api/contas/colaborador/'+ana.id&&r.request().method()==='GET');
  await a.click('#btnO5LancarVale');await refresh;
  await a.waitForFunction(()=>document.querySelector('#o5ValeMsg')?.textContent.includes('registrado'));
  confere('M16: vale reduz saldo real',await saldo()===inicial-2000n);
  confere('M16: vale persistido',(await db('professional_advances')).some(v=>v.professional_id===ana.id&&v.total_amount_cents==='2000'));
  await a.click('#mgVale');await a.fill('#o5ValeValor','999999,00');await a.click('#btnO5LancarVale');await a.waitForSelector('#o5ValeMsg.co5-status-err');
  confere('M16: teto de 80% recusado sem gravar',await saldo()===inicial-2000n);
  await a.click('#mgLote');await a.fill('#o5LoteNfse','E2E-REF-SEM-ENVIO');await a.click('#btnO5GerarLote');await a.waitForFunction(()=>document.querySelector('#o5LoteMsg')?.textContent.includes('Lote'));
  confere('M16: lote e referência fiscal persistidos',(await db('professional_settlement_batches')).some(x=>x.professional_id===ana.id&&x.nfse_reference==='E2E-REF-SEM-ENVIO'));
  confere('M16: sem overflow móvel',await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  confere('M16: sem erro inesperado',a.erros.length===0,JSON.stringify(a.erros));
  const p=await entrar(b,'profissional@dev.local');await p.click('#navAvatar');await p.click('#navMetas');await p.locator('#metasEquipe [data-equipe-prof]').click();await p.waitForSelector('#o5ProfDisponivel');
  confere('profissional: próprio saldo do ledger',(await p.innerText('#o5ProfDisponivel')).replace(/\s/g,'')===brl(await saldo()));
  confere('profissional: sem escrita',await p.locator('#o5ValeForm').count()===0&&!(await p.isVisible('#mgLote')));
  confere('profissional: sem erro',p.erros.length===0,JSON.stringify(p.erros));

  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})();
