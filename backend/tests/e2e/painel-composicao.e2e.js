// E2E do Painel, D-091 parte 2 (tela): barra segmentada assinatura / avulso / produtos no cartão Dinheiro e na
// folha, ranking da equipe com o ticket médio contra o alvo, e "N no alvo de M" no cartão Equipe.
// Dados reais do dev-memory-api (checkouts com sessão de administrador, assinatura paga pela API e dois meses de histórico) e,
// para os casos que o seed não alcança (as 4 faixas, alvo sem base, total zero, nome com HTML), a mesma rota
// respondida com números controlados. A recepção não pode chamar /cockpit/composicao.
// Controle negativo: o mesmo conferidor de proporção reprova quando a barra não segue os valores da rota.
// Uso: node backend/tests/e2e/run-all.js painel-composicao   (E2E_SHOT_DIR=pasta guarda as capturas)
const { autorizacaoAdmin } = require('./sessao-fixture');
const path = require('path');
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
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const mesTxt = m => `${MESES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const brl = c => 'R$ ' + (c / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const digitos = t => String(t).replace(/\D/g, '');
const norm = t => String(t).replace(/\s+/g, ' ').replace(/ /g, ' ').trim();
const FAIXA_TXT = { abaixo: 'abaixo do alvo', perto: 'perto do alvo', no_alvo: 'no alvo', sem_dado: 'sem atendimento no mês' };

async function entrar(b, email, { rota } = {}) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
  p.errs = []; p.pedidos = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`); });
  p.on('request', r => p.pedidos.push(new URL(r.url()).pathname));
  if (rota) await p.route('**/api/cockpit/composicao*', rota);
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  return p;
}
// Abre o Painel e devolve o JSON que a rota mandou (o que a tela recebeu).
async function abrirPainel(p) {
  const resposta = p.waitForResponse(r => new URL(r.url()).pathname === '/api/cockpit/composicao' && r.ok(), { timeout: 15000 });
  await p.click('#navDashboard');
  const dados = (await (await resposta).json()).data;
  await p.waitForFunction(() => !document.getElementById('bentoDinheiroComp').classList.contains('hidden'), null, { timeout: 8000 });
  return dados;
}
// Larguras reais das partes (px) de uma barra contra os valores que a rota mandou: a proporção tem de bater.
async function proporcaoSegue(p, seletorBarra, valores) {
  const segs = await p.locator(`${seletorBarra} .comp-seg`).evaluateAll(ns => ns.map(n => ({ w: n.getBoundingClientRect().width, v: Number(n.dataset.centavos) })));
  const esperados = valores.filter(v => v > 0);
  if (segs.length !== esperados.length || !segs.length) return false;
  const somaW = segs.reduce((s, x) => s + x.w, 0); const somaV = esperados.reduce((s, v) => s + v, 0);
  return segs.every((s, i) => s.v === esperados[i] && Math.abs(s.w / somaW - esperados[i] / somaV) < 0.01);
}
const partes = s => [s.assinaturaCentavos, s.avulsoCentavos, s.produtosCentavos];
const partesDe = x => [x.assinaturaAtribuidaCentavos, x.avulsoCentavos, x.produtosCentavos];
const rotaCom = mutar => async route => {
  const r = await route.fetch(); const j = await r.json(); mutar(j.data); await route.fulfill({ response: r, json: j });
};

(async () => {
  // ---- Preparo: checkouts de hoje, assinatura paga e dois meses de histórico ----
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const corte = servicos.find(s => s.nome === 'Corte'); const barba = servicos.find(s => s.nome === 'Barba');
  const ana = profs.find(x => x.nome === 'Ana'); const bruno = profs.find(x => x.nome === 'Bruno');
  const pomada = await preparar('/produtos', { nome: 'Pomada', custoCentavos: 1000, precoVendaCentavos: 3000, estoqueInicial: 10 });
  const c1 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-comp-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 4000 }] });
  const c2 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-comp-2', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }, { tipo: 'produto', produtoId: pomada.data.id, quantidade: 1, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 7000 }] });
  const c3 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-comp-3', itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: bruno.id }, { tipo: 'produto', produtoId: pomada.data.id, quantidade: 1, profissionalId: bruno.id }], payments: [{ formaCode: 'pix', valorCentavos: 9000 }] });
  confere('preparo: 3 comandas fechadas hoje', c1.ok && c2.ok && c3.ok, JSON.stringify([c1.error, c2.error, c3.error]));
  const sessao = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@dev.local', password: 'dev12345' }) })).json();
  const token = sessao.data.access_token || sessao.data.session.access_token;
  const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const cat = (await (await fetch(`${API}/api/catalog`, { headers: auth })).json()).data;
  const plano = await (await fetch(`${API}/api/assinaturas/planos`, { method: 'POST', headers: auth, body: JSON.stringify({ nome: 'Clube Corte', precoCentavos: 11500, comissao: { regra: 'rateio', percentual: 50 }, itens: [{ servicoId: corte.id, limitePorCiclo: 4 }] }) })).json();
  const ass = await (await fetch(`${API}/api/assinaturas`, { method: 'POST', headers: auth, body: JSON.stringify({ clienteId: cat.clientes[0].id, planoId: plano.data.id, pagamento: { forma: 'pix' } }) })).json();
  confere('preparo: assinatura com cobrança paga', ass.ok === true, JSON.stringify(ass.error || ''));
  // Mês anterior: Ana com ticket de R$ 50,00 e Bruno de R$ 110,00. O alvo é a média dos dois: R$ 80,00.
  const [ano, mes] = hojeSP.split('-').map(Number);
  const dia10 = new Date(Date.UTC(ano, mes - 2, 10)).toISOString().slice(0, 10);
  const mesAnterior = dia10.slice(0, 7);
  const h1 = await semear('comandos', [{ id: 'hist-a', empresa_id: ana.empresa_id, data: dia10 }, { id: 'hist-b', empresa_id: ana.empresa_id, data: dia10 }]);
  const h2 = await semear('comando_itens', [
    { id: 'hist-ia', empresa_id: ana.empresa_id, comando_id: 'hist-a', tipo: 'servico', profissional_id: ana.id, quantidade: 1, valor_liquido_centavos: 5000 },
    { id: 'hist-ib', empresa_id: ana.empresa_id, comando_id: 'hist-b', tipo: 'servico', profissional_id: bruno.id, quantidade: 1, valor_liquido_centavos: 11000 }
  ]);
  confere('preparo: histórico do mês anterior semeado', h1.ok && h2.ok);

  const b = await chromium.launch();

  // ---- Gestor: dados reais ----
  const a = await entrar(b, 'admin@dev.local');
  const dados = await abrirPainel(a);
  const independente = (await (await fetch(`${API}/api/cockpit/composicao?mes=${dados.mes}`, { headers: auth })).json()).data;
  confere('o que a tela recebeu é o que a rota devolve', JSON.stringify(independente.salao) === JSON.stringify(dados.salao) && JSON.stringify(independente.alvo) === JSON.stringify(dados.alvo));
  const s = dados.salao;
  confere('seed tem as 3 partes e valor não atribuído', s.assinaturaCentavos > 0 && s.avulsoCentavos > 0 && s.produtosCentavos > 0 && s.naoAtribuidoCentavos > 0, JSON.stringify(s));
  confere('alvo do seed: R$ 80,00 sobre os 2 do mês anterior', dados.alvo.centavos === 8000 && dados.alvo.n === 2 && dados.alvo.baseMes === mesAnterior, JSON.stringify(dados.alvo));

  // Face do cartão Dinheiro
  const face = '#bentoDinheiro #bentoDinheiroComp';
  confere('face Dinheiro: barra fina com as 3 partes dentro do cartão', await a.locator(`${face} .comp-barra .comp-seg`).count() === 3);
  const alturaBarra = (await a.locator(`${face} .comp-barra`).boundingBox()).height;
  confere('face Dinheiro: barra fina (≤ 10px)', alturaBarra > 0 && alturaBarra <= 10, String(alturaBarra));
  const yValor = (await a.locator('#bentoDinheiroValor').boundingBox()).y; const yBarra = (await a.locator(`${face} .comp-barra`).boundingBox()).y;
  confere('face Dinheiro: a barra fica abaixo do valor', yBarra > yValor, `${yBarra} > ${yValor}`);
  confere('face Dinheiro: legenda "Assinatura · Avulso · Produtos"', norm(await a.textContent(`${face} .comp-face-legenda`)) === 'Assinatura · Avulso · Produtos');
  confere('face Dinheiro: largura das partes segue os valores da rota', await proporcaoSegue(a, face, partes(s)), JSON.stringify(partes(s)));
  confere('face Dinheiro: o valor grande segue sendo o faturamento do Cockpit', /R\$/.test(await a.textContent('#bentoDinheiroValor')));
  const cores = await a.locator(`${face} .comp-seg`).evaluateAll(ns => ns.map(n => getComputedStyle(n).backgroundColor));
  confere('as 3 partes têm cores diferentes', new Set(cores).size === 3, cores.join(' | '));
  confere('sem rolagem horizontal em 390px', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const alturaCartao = await a.locator('#bentoDinheiro').boundingBox();
  confere('cartão Dinheiro segue como alvo de toque', alturaCartao.height >= 44 && alturaCartao.width <= 390);
  if (SHOTS) await a.screenshot({ path: path.join(SHOTS, 'composicao-face.png'), fullPage: true });

  // Folha Dinheiro
  await abrirFolha(a, 'dinheiro');
  await a.waitForSelector('#compDinheiro:not(.hidden)');
  confere('folha Dinheiro: bloco "De onde veio o dinheiro"', norm(await a.textContent('#compDinheiroTitulo')) === 'De onde veio o dinheiro' && await a.isVisible('#compDinheiro .comp-barra'));
  confere('folha Dinheiro: largura das partes segue os valores da rota', await proporcaoSegue(a, '#compDinheiro', partes(s)));
  const linhas = await a.locator('#compDinheiro .comp-lista li').evaluateAll(ns => ns.map(n => [...n.children].map(c => c.textContent).join(' ').replace(/\s+/g, ' ').trim()));
  const soma = partes(s).reduce((x, y) => x + y, 0);
  const rotulos = ['Assinatura', 'Avulso', 'Produtos'];
  confere('folha Dinheiro: 3 linhas com R$ e % de cada parte', linhas.length === 3 && linhas.every((l, i) => l.includes(rotulos[i]) && digitos(l.replace(/\s\d+%$/, '')) === digitos(brl(partes(s)[i])) && l.endsWith(Math.round(partes(s)[i] * 100 / soma) + '%')), JSON.stringify(linhas));
  confere('folha Dinheiro: total do mês', digitos(await a.textContent('#compDinheiro .comp-total')) === digitos(brl(s.totalCentavos)), await a.textContent('#compDinheiro .comp-total'));
  const textoBloco = norm(await a.textContent('#compDinheiro'));
  confere('folha Dinheiro: frase simples sobre a assinatura e o Cockpit', /A assinatura entra pela cobrança paga, já sem a taxa, e por isso não soma com a receita do Cockpit/.test(textoBloco));
  confere('folha Dinheiro: nota do servidor em "Como a conta fecha"', norm(await a.textContent('#compDinheiro .comp-detalhe')).includes(s.conciliacaoCockpit.nota));
  confere('folha Dinheiro: explica o valor sem profissional', textoBloco.includes(brl(s.naoAtribuidoCentavos) + ' não estão em nenhum profissional'), textoBloco.slice(0, 400));
  confere('folha Dinheiro: "Como a conta fecha" com alvo de toque ≥ 44px', (await a.locator('#compDinheiro .comp-detalhe summary').boundingBox()).height >= 44);
  confere('blocos de antes seguem na folha Dinheiro', await a.isVisible('#folhaDinheiro #ckCards .ck-card') && await a.isVisible('#folhaDinheiro #dbMarginWidget'));
  if (SHOTS) { await a.evaluate(() => document.getElementById('compDinheiro').scrollIntoView({ block: 'start' })); await a.waitForTimeout(400); await a.screenshot({ path: path.join(SHOTS, 'composicao-folha-dinheiro.png') }); }
  await fecharFolhas(a);

  // Folha Equipe: ranking
  await abrirFolha(a, 'equipe');
  await a.waitForSelector('#compEquipe:not(.hidden)');
  const esperada = [...dados.profissionais].sort((x, y) => y.totalCentavos - x.totalCentavos || x.nome.localeCompare(y.nome));
  const nomes = await a.locator('#compEquipeLista .comp-pessoa-nome').allTextContents();
  confere('ranking: uma linha por profissional, ordenada por total', JSON.stringify(nomes) === JSON.stringify(esperada.map(x => x.nome)) && nomes.length === 2, JSON.stringify(nomes));
  const selos = await a.locator('#compEquipeLista .comp-selo').evaluateAll(ns => ns.map(n => n.textContent.replace(/\s+/g, ' ').trim()));
  confere('ranking: selo de texto com a faixa de cada um', selos.every((t, i) => t.endsWith(FAIXA_TXT[esperada[i].faixa])) && selos.length === esperada.length, JSON.stringify(selos));
  confere('seed cobre "abaixo" e "no alvo"', esperada.map(x => x.faixa).sort().join() === 'abaixo,no_alvo', JSON.stringify(esperada.map(x => [x.nome, x.faixa])));
  const totais = await a.locator('#compEquipeLista .comp-pessoa-total').allTextContents();
  confere('ranking: total de cada um', totais.every((t, i) => digitos(t) === digitos(brl(esperada[i].totalCentavos))), JSON.stringify(totais));
  const tickets = await a.locator('#compEquipeLista .comp-ticket').allTextContents();
  confere('ranking: ticket médio de cada um', tickets.every((t, i) => digitos(t) === digitos(brl(esperada[i].ticketMedioCentavos))), JSON.stringify(tickets));
  confere('ranking: alvo do ticket no topo, com N e o mês anterior', norm(await a.textContent('#compEquipeAlvo')) === `Alvo do ticket: R$ 80,00 (média dos 2 que mais faturaram em ${mesTxt(mesAnterior)})`, await a.textContent('#compEquipeAlvo'));
  const barras = await a.locator('#compEquipeLista .comp-pessoa').evaluateAll(ns => ns.map(n => { const t = n.querySelector('.comp-trilho').getBoundingClientRect().width; const bar = n.querySelector('.comp-barra').getBoundingClientRect().width; return bar / t; }));
  const somas = esperada.map(x => partesDe(x).reduce((u, v) => u + v, 0));
  confere('ranking: barra de cada um na escala do maior total', barras.every((r, i) => Math.abs(r - somas[i] / somas[0]) < 0.02), `${barras.map(r => r.toFixed(3))} × ${somas.map(v => (v / somas[0]).toFixed(3))}`);
  let segOk = true;
  for (let i = 0; i < esperada.length; i++) segOk = segOk && await proporcaoSegue(a, `#compEquipeLista .comp-pessoa:nth-child(${i + 1}) .comp-barra`, partesDe(esperada[i]));
  confere('ranking: as partes de cada barra seguem os valores da rota', segOk);
  confere('ranking: legenda em texto', JSON.stringify(await a.locator('#compEquipe .comp-legenda-item').allTextContents()) === JSON.stringify(['Assinatura', 'Avulso', 'Produtos']));
  confere('ranking: existem a lista antiga (#ckEquipe) e o atalho Metas e ganhos', await a.isVisible('#ckEquipe') && await a.isVisible('#btnEquipeMetas'));
  confere('sem rolagem horizontal com a folha Equipe', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#folhaEquipe .sheet-box').scrollWidth <= document.querySelector('#folhaEquipe .sheet-box').clientWidth));
  if (SHOTS) { await a.evaluate(() => document.getElementById('compEquipe').scrollIntoView({ block: 'start' })); await a.waitForTimeout(400); await a.screenshot({ path: path.join(SHOTS, 'composicao-folha-equipe.png') }); }
  await fecharFolhas(a);
  const noAlvo = dados.profissionais.filter(x => x.faixa === 'no_alvo').length; const comAtend = dados.profissionais.filter(x => x.faixa !== 'sem_dado').length;
  confere('face Equipe: "N no alvo de M" conforme a rota', norm(await a.textContent('#bentoEquipeAlvo')) === `${noAlvo} no alvo de ${comAtend} · ticket médio` && await a.isVisible('#bentoEquipeAlvo'), await a.textContent('#bentoEquipeAlvo'));
  console.log('GESTOR erros:', JSON.stringify(a.errs));
  const errosGestor = a.errs.length;

  // ---- Controle negativo: o conferidor reprova quando a barra não segue os valores ----
  confere('controle negativo: valores trocados reprovam a proporção da face', !(await proporcaoSegue(a, face, [s.produtosCentavos, s.assinaturaCentavos, s.avulsoCentavos])));
  confere('controle negativo: uma parte a mais reprova', !(await proporcaoSegue(a, face, [...partes(s), 1])));
  confere('controle negativo: sem barra no seletor, reprova', !(await proporcaoSegue(a, '#bentoEquipeAlvo', partes(s))));

  // ---- Casos que o seed não alcança: a mesma rota com números controlados ----
  const base = d => ({ ...d });
  const falso = (nome, faixa, total, ticket, comandas = 1, parte = [0, total, 0]) => ({ profissionalId: 'p-' + nome.length + faixa, nome, assinaturaAtribuidaCentavos: parte[0], avulsoCentavos: parte[1], produtosCentavos: parte[2], totalCentavos: total, comandas, ticketMedioCentavos: ticket, faixa, percentualDoAlvo: null });
  const XSS = '<img src=x onerror="window.__xss=1">Zé';
  const m1 = await entrar(b, 'admin@dev.local', { rota: rotaCom(d => {
    d.salao = { ...d.salao, assinaturaCentavos: 20000, avulsoCentavos: 60000, produtosCentavos: 20000, totalCentavos: 100000, naoAtribuidoCentavos: 0 };
    d.alvo = { centavos: 10000, baseMes: d.mesAnterior, n: 5, motivo: null };
    d.profissionais = [
      falso('Pequena', 'abaixo', 20000, 5000), falso('Grande', 'no_alvo', 80000, 12000, 3, [10000, 50000, 20000]),
      falso('Meio', 'perto', 40000, 9000), falso('Folga', 'sem_dado', 0, 0, 0), falso(XSS, 'abaixo', 10000, 4000), falso('Sem alvo', 'sem_dado', 5000, 5000, 1)
    ];
  }) });
  const d1 = await abrirPainel(m1);
  await abrirFolha(m1, 'equipe');
  const nomes1 = await m1.locator('#compEquipeLista .comp-pessoa-nome').allTextContents();
  confere('mock: ordenado por total (maior primeiro)', nomes1[0] === 'Grande' && nomes1[1] === 'Meio' && nomes1[2] === 'Pequena', JSON.stringify(nomes1));
  const selos1 = Object.fromEntries(await m1.locator('#compEquipeLista .comp-pessoa').evaluateAll(ns => ns.map(n => [n.querySelector('.comp-pessoa-nome').textContent, n.querySelector('.comp-selo').textContent.replace(/\s+/g, ' ').trim()])));
  confere('mock: as 4 faixas com texto (abaixo, perto, no alvo, sem atendimento)', /abaixo do alvo$/.test(selos1.Pequena) && /perto do alvo$/.test(selos1.Meio) && /no alvo$/.test(selos1.Grande) && /sem atendimento no mês$/.test(selos1.Folga), JSON.stringify(selos1));
  confere('mock: sem alvo para comparar não diz "sem atendimento"', /sem alvo para comparar$/.test(selos1['Sem alvo']), selos1['Sem alvo']);
  confere('mock: quem não vendeu fica sem barra e sem ticket', (await m1.locator('#compEquipeLista .comp-pessoa:has(.comp-pessoa-nome:text-is("Folga")) .comp-barra').count()) === 0 && /—/.test(await m1.locator('#compEquipeLista .comp-pessoa:has(.comp-pessoa-nome:text-is("Folga")) .comp-ticket').textContent()));
  confere('mock: o selo nunca depende só da cor (todos têm texto)', (await m1.locator('#compEquipeLista .comp-selo').evaluateAll(ns => ns.every(n => n.textContent.trim().length > 6))));
  confere('mock: nome com HTML aparece como texto e não executa', await m1.evaluate(() => window.__xss === undefined) && nomes1.includes(XSS) && (await m1.locator('#compEquipeLista img').count()) === 0, JSON.stringify(nomes1));
  confere('mock: face Equipe "1 no alvo de 4" (2 sem atendimento ou sem alvo ficam fora)', norm(await m1.textContent('#bentoEquipeAlvo')) === '1 no alvo de 4 · ticket médio', await m1.textContent('#bentoEquipeAlvo'));
  confere('mock: o maior total tem a barra inteira e as partes seguem os valores', await proporcaoSegue(m1, '#compEquipeLista .comp-pessoa:nth-child(1) .comp-barra', [10000, 50000, 20000]));
  await fecharFolhas(m1);
  await abrirFolha(m1, 'dinheiro');
  const lista1 = (await m1.locator('#compDinheiro .comp-lista li').evaluateAll(ns => ns.map(n => [...n.children].map(c => c.textContent).join(' ')))).join(' ');
  confere('mock: 20%, 60% e 20% na folha Dinheiro', /Assinatura R\$ 200,00 20%/.test(lista1) && /Avulso R\$ 600,00 60%/.test(lista1) && /Produtos R\$ 200,00 20%/.test(lista1), lista1);
  confere('mock: sem valor não atribuído, a linha de explicação some', !/não estão em nenhum profissional/.test(norm(await m1.textContent('#compDinheiro'))));
  confere('mock: proporção 1 : 3 : 1 na face', await proporcaoSegue(m1, face, [20000, 60000, 20000]));
  console.log('MOCK 1 erros:', JSON.stringify(m1.errs));
  const errosM1 = m1.errs.length;

  // Total zero e alvo sem base: texto, sem barra.
  const MOTIVO = 'Sem base suficiente: em teste só 1 profissional(is) teve(tiveram) comanda; o alvo pede pelo menos 2.';
  const m2 = await entrar(b, 'admin@dev.local', { rota: rotaCom(d => {
    d.salao = { ...d.salao, assinaturaCentavos: 0, avulsoCentavos: 0, produtosCentavos: 0, totalCentavos: 0, naoAtribuidoCentavos: 0 };
    d.alvo = { centavos: null, baseMes: d.mesAnterior, n: 1, motivo: MOTIVO };
    d.profissionais = [falso('Sozinho', 'sem_dado', 0, 0, 0)];
  }) });
  await abrirPainel(m2);
  confere('total zero: face diz "Sem receita no mês ainda." e não tem barra', norm(await m2.textContent('#bentoDinheiroComp')) === 'Sem receita no mês ainda.' && (await m2.locator('#bentoDinheiroComp .comp-barra').count()) === 0);
  await abrirFolha(m2, 'dinheiro');
  confere('total zero: folha diz "Sem receita no mês ainda." e não tem barra', /Sem receita no mês ainda\./.test(await m2.textContent('#compDinheiroCorpo')) && (await m2.locator('#compDinheiro .comp-barra').count()) === 0);
  await fecharFolhas(m2);
  await abrirFolha(m2, 'equipe');
  confere('alvo sem base: mostra o motivo da rota', norm(await m2.textContent('#compEquipeAlvo')) === MOTIVO, await m2.textContent('#compEquipeAlvo'));
  confere('alvo sem base: a face Equipe não mostra "no alvo"', !(await m2.isVisible('#bentoEquipeAlvo')));
  confere('alvo sem base: profissional sem comanda mostra "sem atendimento no mês"', /sem atendimento no mês/.test(await m2.textContent('#compEquipeLista')));
  console.log('MOCK 2 erros:', JSON.stringify(m2.errs));
  const errosM2 = m2.errs.length;

  // Falha da rota: aviso curto, sem número inventado.
  const m3 = await entrar(b, 'admin@dev.local', { rota: route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ok: false, error: { code: 'X', message: 'falhou' } }) }) });
  await m3.click('#navDashboard');
  await m3.waitForFunction(() => !/…/.test(document.getElementById('bentoDinheiroValor').textContent), null, { timeout: 10000 });
  await m3.waitForTimeout(800);
  confere('rota fora do ar: a face fica sem barra e a folha avisa', !(await m3.isVisible('#bentoDinheiroComp')));
  await abrirFolha(m3, 'dinheiro');
  confere('rota fora do ar: aviso na folha Dinheiro, sem números', /Não foi possível carregar a composição/.test(await m3.textContent('#compDinheiroCorpo')) && (await m3.locator('#compDinheiro .comp-barra').count()) === 0);
  await fecharFolhas(m3);

  // ---- Recepção: não chama /cockpit/composicao ----
  const r = await entrar(b, 'recepcao@dev.local');
  await r.click('#navDashboard');
  await r.waitForFunction(() => !/…/.test(document.getElementById('bentoAgendaValor').textContent), null, { timeout: 10000 });
  await r.waitForTimeout(1200);
  confere('recepção: nenhuma requisição a /cockpit/composicao', !r.pedidos.some(u => u.includes('/cockpit/composicao')), JSON.stringify(r.pedidos.filter(u => u.includes('/cockpit'))));
  confere('recepção: nem o Cockpit foi chamado', !r.pedidos.some(u => u.endsWith('/cockpit')));
  confere('recepção: sem barra, sem bloco e sem linha de equipe no ar', !(await r.isVisible('#bentoDinheiroComp')) && !(await r.isVisible('#compDinheiro')) && !(await r.isVisible('#compEquipe')) && !(await r.isVisible('#bentoEquipeAlvo')));
  confere('recepção: nada da composição no texto da página', !/De onde veio o dinheiro|no alvo de|Alvo do ticket/.test(await r.evaluate(() => document.body.innerText)));
  console.log('RECEPÇÃO erros:', JSON.stringify(r.errs));
  confere('controle do controle: o gestor chamou a rota (a checagem acima enxerga a rota)', a.pedidos.some(u => u.includes('/cockpit/composicao')));

  // Sem erro de página nem resposta ≥ 400 (a falha de 500 do mock 3 é esperada e fica fora da conta).
  if (errosGestor || errosM1 || errosM2 || r.errs.length) falhas++;
  await b.close();
  if (falhas) { console.log(`E2E FALHOU (${falhas})`); process.exit(1); }
  console.log('E2E painel-composicao OK');
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
