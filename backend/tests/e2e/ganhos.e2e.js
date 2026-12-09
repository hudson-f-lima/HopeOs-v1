// E2E (Playwright/Chromium): Gestão > Ganhos (profissional vê só os seus; admin escolhe)
// e Dashboard > "Exportar para o contador (CSV)" sob a CSP de produção.
// Requer: node backend/scripts/dev-memory-api.js (seed padrão) + PWA em :5599.
const { autorizacaoAdmin } = require('./sessao-fixture');
const fs = require('fs');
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
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => { if (r.status() >= 400) p.erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  return p;
}

(async () => {
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const corte = servicos.find(s => s.nome === 'Corte'); const barba = servicos.find(s => s.nome === 'Barba');
  const ana = profs.find(p => p.nome === 'Ana'); const outro = profs.find(p => p.id !== ana.id);
  const c1 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-gn-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 5000 }], gorjetaCentavos: 1000 });
  const c2 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-gn-2', itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: outro.id }], payments: [{ formaCode: 'pix', valorCentavos: 6500 }], gorjetaCentavos: 500 });
  confere('checkouts do seed', c1.ok && c2.ok, JSON.stringify([c1.error, c2.error]));
  const itens = await db('comando_itens'); const gorjetas = await db('comando_gorjetas');
  const esperadoAna = itens.filter(i => i.profissional_id === ana.id).reduce((s, i) => s + i.comissao_centavos, 0) + gorjetas.filter(g => g.profissional_id === ana.id).reduce((s, g) => s + g.valor_liquido_centavos, 0);
  const esperadoOutro = itens.filter(i => i.profissional_id === outro.id).reduce((s, i) => s + i.comissao_centavos, 0) + gorjetas.filter(g => g.profissional_id === outro.id).reduce((s, g) => s + g.valor_liquido_centavos, 0);

  const b = await chromium.launch();

  // Profissional: vê a aba, não vê seletor de colega, total = só o dela.
  const prof = await entrar(b, 'profissional@dev.local');
  const equipeProf = []; prof.on('request', rq => { if (new URL(rq.url()).pathname === '/api/contas/equipe') equipeProf.push(rq.method()); });
  await prof.click('#navAvatar');
  confere('profissional: "Meu mês" visível em Minha conta', await prof.isVisible('#navMetas') && await prof.textContent('#navMetasLabel') === 'Meu mês');
  await prof.click('#navMetas'); await prof.waitForSelector('#ganhosTotal');
  confere('profissional: sem seletor de profissional', !(await prof.isVisible('#ganhosProfissional')));
  confere('profissional: sem consolidado da equipe e sem consulta', !(await prof.isVisible('#ganhosEquipeConsolidado')) && equipeProf.length === 0, JSON.stringify(equipeProf));
  const totalProf = Number(await prof.getAttribute('#ganhosTotal', 'data-total'));
  confere('profissional: total = comissão + gorjeta dela', totalProf === esperadoAna && esperadoAna > 0, `tela ${totalProf} × banco ${esperadoAna}`);
  // D-095: lista por linha, 3 meses e etapas; as linhas do ganho somam o total e a gorjeta é a dela.
  const linhasProf = await prof.$$eval('#ganhosLinhas [data-linha]', ls => ls.map(l => [l.dataset.linha, Number(l.dataset.valor)]));
  confere('profissional: linhas por linha somam o total', linhasProf.length >= 2 && linhasProf.reduce((t, [, v]) => t + v, 0) === totalProf, JSON.stringify(linhasProf));
  const gorjetaAna = gorjetas.filter(g => g.profissional_id === ana.id).reduce((t, g) => t + g.valor_liquido_centavos, 0);
  confere('profissional: linha de gorjetas = gorjeta líquida dela', (linhasProf.find(([c]) => c === 'gorjetas') || [])[1] === gorjetaAna && gorjetaAna > 0, JSON.stringify(linhasProf));
  // A comissão de serviço do seed pode ser 0 (regra da comissão do dev); o que vale é bater com o banco.
  const comissaoServicoAna = itens.filter(i => i.profissional_id === ana.id && i.tipo === 'servico').reduce((s, i) => s + i.comissao_centavos, 0);
  confere('profissional: linha de serviços = comissão de serviço dela no banco', (linhasProf.find(([c]) => c === 'servicos') || [])[1] === comissaoServicoAna, `tela ${JSON.stringify(linhasProf)} × banco ${comissaoServicoAna}`);
  // D-106: extrato do mês, uma linha por lançamento; a soma é o total e a gorjeta aparece como lançamento.
  await prof.click('#ganhosExtrato summary');
  const extrato = await prof.$$eval('#ganhosExtrato [data-extrato-tipo]', ls => ls.map(l => [l.dataset.extratoTipo, Number(l.dataset.valor)]));
  confere('profissional: extrato do mês soma o total', extrato.length >= 2 && extrato.reduce((t, [, v]) => t + v, 0) === totalProf, JSON.stringify(extrato));
  confere('profissional: extrato tem a gorjeta como lançamento próprio', extrato.filter(([t]) => t === 'gorjeta').reduce((t, [, v]) => t + v, 0) === gorjetaAna);
  confere('profissional: 3 meses de evolução', await prof.locator('#ganhosEvolucao [data-mes]').count() === 3);
  confere('profissional: etapas Em aberto e Pago, sem Nota nem Pix', await prof.locator('#ganhosEtapas [data-etapa]').count() === 2 && !/\b(Pix|Nota)\b/.test(await prof.textContent('#ganhosResultado')));
  confere('profissional: sem mês anterior não mostra variação', await prof.locator('#ganhosLinhas .gl-var').count() === 0);
  confere('profissional: não vê botão do contador', !(await prof.isVisible('#btnExportarContador')));
  await prof.locator('#tab-metas').screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-ganhos.png') });
  console.log('PROFISSIONAL erros:', JSON.stringify(prof.erros));

  // Recepção: sem a aba.
  const recep = await entrar(b, 'recepcao@dev.local');
  await recep.click('#navGestao');
  confere('recepção: sem Metas e ganhos em Gestão', !(await recep.isVisible('#navMetas')));
  await recep.click('#navAvatar');
  confere('recepção: sem Meu mês em Minha conta', !(await recep.isVisible('#sheetConta #navMetas')));
  console.log('RECEPCAO erros:', JSON.stringify(recep.erros));

  // Admin: escolhe o profissional; exporta o CSV.
  const admin = await entrar(b, 'admin@dev.local');
  await admin.click('#navGestao'); await admin.click('#navMetas'); await admin.waitForSelector('#ganhosProfissional');
  // Consolidado da equipe (Onda 07A, PR 4a): o que a API calcula, linhas de 44 px; um toque escolhe o profissional.
  await admin.waitForSelector('#ganhosEquipeConsolidado .gequipe-lista', { timeout: 10000 });
  const api = await preparar('/contas/equipe');
  const brl = c => 'R$ ' + (Number(c) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const tela = await admin.$$eval('#ganhosEquipeConsolidado [data-gequipe-prof]', bs => bs.map(x => ({ id: x.dataset.gequipeProf,
    textos: [...x.querySelectorAll('span')].map(s => s.textContent.replace(/\s/g, ' ').trim()), h: x.getBoundingClientRect().height,
    tab: getComputedStyle(x.querySelector('.gequipe-num')).fontVariantNumeric })));
  const esperado = api.data.colaboradores.map(c => ({ id: c.profissional_id, textos: [c.nome, brl(c.disponivel_centavos), brl(c.vales_aberto_centavos)] }));
  confere('admin: consolidado mostra o que a API calcula', JSON.stringify(tela.map(({ id, textos }) => ({ id, textos }))) === JSON.stringify(esperado), JSON.stringify(tela));
  confere('admin: linhas do consolidado >= 44px e tabular-nums', tela.length >= 2 && tela.every(t => t.h >= 44 && /tabular-nums/.test(t.tab)));
  const totalTela = (await admin.textContent('#ganhosEquipeConsolidado .gequipe-totais')).replace(/\s/g, ' ');
  confere('admin: total líquido da unidade', totalTela.includes(brl(api.data.totais.total_liquido_centavos)), totalTela);
  await admin.click(`#ganhosEquipeConsolidado [data-gequipe-prof="${outro.id}"]`);
  await admin.waitForSelector(`#ganhosEquipeConsolidado [data-gequipe-prof="${outro.id}"][aria-pressed="true"]`);
  confere('admin: um toque escolhe o profissional', await admin.inputValue('#ganhosProfissional') === outro.id);
  await admin.waitForSelector('#ganhosTotal');
  const totalOutro = Number(await admin.getAttribute('#ganhosTotal', 'data-total'));
  confere('admin: ganhos do profissional escolhido', totalOutro === esperadoOutro && esperadoOutro > 0 && esperadoOutro !== esperadoAna, `tela ${totalOutro} × banco ${esperadoOutro}`);
  const linhasAdmin = await admin.$$eval('#ganhosLinhas [data-linha]', ls => ls.reduce((t, l) => t + Number(l.dataset.valor), 0));
  confere('admin: linhas do profissional escolhido somam o total', linhasAdmin === totalOutro, `${linhasAdmin} × ${totalOutro}`);
  await admin.click('#navDashboard'); await abrirFolha(admin, 'dinheiro'); await admin.waitForSelector('#dbCotaPartePanel:not(.hidden)', { timeout: 10000 });
  const [download] = await Promise.all([admin.waitForEvent('download', { timeout: 10000 }), admin.click('#btnExportarContador')]);
  const csv = fs.readFileSync(await download.path(), 'utf8');
  const linhas = csv.trim().split('\r\n');
  confere('CSV: nome do arquivo', download.suggestedFilename() === `servicos-prestados-${hojeSP.slice(0, 7)}.csv`, download.suggestedFilename());
  confere('CSV: BOM + cabeçalho + 2 linhas', csv.charCodeAt(0) === 0xFEFF && linhas.length === 3 && linhas[0].includes('Cota-parte salão (R$)'), `${linhas.length} linhas`);
  confere('CSV: valores em reais com vírgula', linhas.some(l => l.includes(';40,00;')) && linhas.some(l => l.includes(';60,00;')), linhas.slice(1).join(' | '));
  confere('CSV: mensagem de confirmação', /2 linha\(s\) exportada/.test(await admin.textContent('#exportarContadorMsg')));
  console.log('ADMIN erros:', JSON.stringify(admin.erros));

  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})();
