// E2E (Playwright/Chromium, 390×844) do D-077 sob a CSP de produção: card novo da agenda.
// Clientes novos (sem histórico), plantados para amanhã:
//   k1 Ana   09:00 30 min — série + agendado pelo link            → ícones 1ª, recorrente, link; serviço visível
//   k2 Bruno 09:00 15 min — compacto                              → horário, cliente, ícone 1ª e situação na mesma linha
//   k3 Ana   10:00 60 min — concluído pelo caixa (evento checkout) → fundo sem cor + chanfro, "$" verde, sem alça de arraste
//   k4 Bruno 10:00 45 min — falta, com observação                 → contorno de falta, nome riscado, aviso visível
//   k5 Ana   11:00 30 min — concluído à mão (sem evento do caixa)  → não é "pago"
//   k6 Bruno 11:00 30 min — com observação                        → aviso NÃO aparece (abaixo de 45 min)
// A semana é pedida com marcadores=1; nenhuma violação de CSP, erro de página ou 5xx.
const { chromium } = require('playwright');
const { randomUUID } = require('crypto');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => {
  const r = await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) });
  if (!r.ok) throw new Error(`não plantou ${t}: ${r.status}`);
};
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const amanha = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

async function irPara(p, data) {
  await p.click('#navAgenda'); await p.waitForTimeout(500);
  for (let i = 0; i < 2; i++) {
    const d = p.locator(`[data-day="${data}"]`);
    if (await d.count()) { await d.first().click(); await p.waitForTimeout(900); return; }
    await p.click('#btnNextWeekMobile'); await p.waitForTimeout(800);
  }
}

(async () => {
  const empresa = (await db('empresas'))[0];
  const profs = await db('profissionais');
  const ana = profs.find(x => x.nome === 'Ana'); const bruno = profs.find(x => x.nome === 'Bruno');
  const corte = (await db('servicos')).find(s => s.nome === 'Corte');
  const nomes = ['Karina Um', 'Kleber Dois', 'Kátia Três', 'Kauã Quatro', 'Kelly Cinco', 'Kiko Seis'];
  const cli = nomes.map(nome => ({ id: randomUUID(), empresa_id: empresa.id, nome, ativo: true }));
  await plantar('clientes', cli);
  const k = cli.map(() => randomUUID());
  const ag = (i, prof, horario, duracao, status, extra = {}) => ({ id: k[i], empresa_id: empresa.id, profissional_id: prof.id, servico_id: corte.id, cliente_id: cli[i].id, data: amanha, horario, duracao_min: duracao, status, valor_centavos: 6000, ...extra });
  await plantar('agendamentos', [
    ag(0, ana, '09:00:00', 30, 'agendado', { serie_id: randomUUID(), serie_seq: 2 }),
    ag(1, bruno, '09:00:00', 15, 'confirmado'),
    ag(2, ana, '10:00:00', 60, 'concluido'),
    ag(3, bruno, '10:00:00', 45, 'no_show', { observacoes: 'Alergia a amônia' }),
    ag(4, ana, '11:00:00', 30, 'concluido'),
    ag(5, bruno, '11:00:00', 30, 'agendado', { observacoes: 'Prefere tesoura' })
  ]);
  const agora = new Date().toISOString();
  await plantar('agendamento_eventos', [
    { id: randomUUID(), empresa_id: empresa.id, agendamento_id: k[0], tipo: 'origem_link_publico', payload: {}, created_at: agora },
    { id: randomUUID(), empresa_id: empresa.id, agendamento_id: k[2], tipo: 'status', payload: { de: 'em_atendimento', para: 'concluido', origem: 'checkout' }, created_at: agora },
    { id: randomUUID(), empresa_id: empresa.id, agendamento_id: k[4], tipo: 'status', payload: { de: 'em_atendimento', para: 'concluido', origem: 'agenda' }, created_at: agora }
  ]);

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  const erros = []; const pedidos = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('response', r => { if (r.status() >= 500) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  p.on('request', r => { const u = new URL(r.url()); if ((u.pathname === '/api/agenda' || u.pathname === '/api/agenda/semana') && r.method() === 'GET') pedidos.push(u.search); }); // semana num pedido só (Onda 2)
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await irPara(p, amanha);
  await p.waitForSelector(`.ag-card[data-ag-id="${k[0]}"]`, { timeout: 10000 });

  confere('a semana é pedida com marcadores=1', pedidos.length > 0 && pedidos.every(q => /marcadores=1/.test(q)), JSON.stringify(pedidos.slice(0, 2)));
  const card = id => p.locator(`.ag-card[data-ag-id="${id}"]`);
  const info = id => card(id).evaluate(el => ({
    cls: [...el.classList],
    icones: [...el.querySelectorAll('.ag-ic')].map(i => i.dataset.icone),
    situacao: el.querySelector('.ag-st')?.getAttribute('aria-label') || null,
    servico: !!el.querySelector('.ag-line2'),
    aviso: el.querySelector('.ag-aviso')?.textContent.trim() || null,
    alca: !!el.querySelector('.resize-handle'),
    texto: el.innerText.replace(/\s+/g, ' ').trim(),
    nomeLarg: Math.round(el.querySelector('.ag-n').getBoundingClientRect().width),
    horaVisivel: (() => { const r = el.querySelector('.ag-t').getBoundingClientRect(); const c = el.getBoundingClientRect(); return r.width > 0 && r.top >= c.top - 1 && r.bottom <= c.bottom + 1; })(),
    fundo: getComputedStyle(el).backgroundColor
  }));

  const i1 = await info(k[0]);
  console.log('k1', JSON.stringify(i1));
  confere('k1 mostra 1ª visita, recorrente e link, nessa ordem', JSON.stringify(i1.icones) === JSON.stringify(['primeira_visita', 'recorrente', 'link']), JSON.stringify(i1.icones));
  confere('k1 (30 min) mostra o serviço e não mostra aviso', i1.servico && i1.aviso === null);
  confere('k1 situação no canto: Agendado', i1.situacao === 'Agendado');
  confere('k1 fundo suave (claro)', /rgb\((2[2-5]\d), (2[2-5]\d), (2[2-5]\d)\)/.test(i1.fundo), i1.fundo);

  const i2 = await info(k[1]);
  console.log('k2', JSON.stringify(i2));
  confere('k2 (15 min) é compacto, com horário, cliente, ícone e situação', i2.cls.includes('compact') && i2.horaVisivel && i2.nomeLarg >= 30 && i2.icones.includes('primeira_visita') && i2.situacao === 'Confirmado', JSON.stringify({ nomeLarg: i2.nomeLarg, hora: i2.horaVisivel }));
  confere('k2 não mostra serviço (abaixo de 30 min)', !i2.servico);

  const i3 = await info(k[2]);
  console.log('k3', JSON.stringify(i3));
  confere('k3 concluído pelo caixa: "$" verde em primeiro, sem alça de arraste (D-080)', i3.cls.includes('ag-pago') && i3.icones[0] === 'pago_local' && !i3.alca && i3.situacao === 'Concluído e pago', JSON.stringify(i3.icones));
  const filtro = await card(k[2]).evaluate(el => ({ f: getComputedStyle(el).filter, c: getComputedStyle(el).clipPath, dolar: getComputedStyle(el.querySelector('[data-icone="pago_local"]')).backgroundColor }));
  confere('k3 sem filter no card (o "$" continua verde) e com o recorte do canto', filtro.f === 'none' && /polygon/.test(filtro.c) && filtro.dolar === 'rgb(21, 128, 61)', JSON.stringify(filtro));
  // Legenda no modal (D-080): fechada por padrão, como o Histórico; lista os ícones do card.
  await card(k[2]).click(); await p.waitForSelector('#legendaDetails', { timeout: 5000 });
  const leg = await p.evaluate(() => { const d = document.getElementById('legendaDetails'); const fechado = !d.open; d.open = true; return { fechado, titulo: d.querySelector('summary').textContent.trim(), itens: [...d.querySelectorAll('#legendaDoCard .sheet-legenda-item > span:not(.ag-ic) > b')].map(b => b.textContent) }; });
  confere('legenda no modal: fechada por padrão, com os ícones do card', leg.fechado && leg.titulo === 'Ícones deste card (2)' && JSON.stringify(leg.itens) === JSON.stringify(['Pago no local', 'Primeira visita']), JSON.stringify(leg));
  confere('a legenda completa começa escondida', !(await p.locator('#legendaTodos').isVisible()));
  await p.click('#btnTodosIcones');
  const todos = await p.evaluate(() => document.querySelectorAll('#legendaTodos .sheet-legenda-item').length);
  confere('"Ver todos os ícones" mostra a legenda completa (8) e esconde a do card', todos === 8 && await p.locator('#legendaTodos').isVisible() && !(await p.locator('#legendaDoCard').isVisible()), String(todos));
  await p.evaluate(() => document.getElementById('actionSheet').classList.add('hidden'));

  // D-152: horário de amanhã não oferece fechar a comanda e diz por quê; o já concluído não ganha a explicação.
  confere('k3 concluído não explica o dia', await p.locator('#sheetDiaFuturo').count() === 0);
  await card(k[0]).click(); await p.waitForSelector('#sheetDiaFuturo', { timeout: 5000 });
  confere('k1 de amanhã: sem checkout, com o motivo e com as outras ações', /só fecha no dia do atendimento ou depois/.test(await p.textContent('#sheetDiaFuturo'))
    && await p.locator('[data-sheet-action="checkout"]').count() === 0 && await p.locator('[data-sheet-action="confirmar"]').count() === 1);
  await p.evaluate(() => document.getElementById('actionSheet').classList.add('hidden'));

  const i4 = await info(k[3]);
  console.log('k4', JSON.stringify(i4));
  confere('k4 falta: contorno de falta e situação Faltou', i4.cls.includes('st-falta') && i4.situacao === 'Faltou');
  confere('k4 (45 min) mostra o aviso da observação', i4.aviso === '⚠ Alergia a amônia', String(i4.aviso));

  const i5 = await info(k[4]);
  confere('k5 concluído à mão não vira "pago"', !i5.cls.includes('ag-pago') && i5.situacao === 'Concluído' && !i5.icones.includes('pago_local'));
  const i6 = await info(k[5]);
  confere('k6 (30 min) não mostra a observação', i6.aviso === null);

  await p.screenshot({ path: '/tmp/hopeos-agenda-cards-claro.png', fullPage: false });
  await p.emulateMedia({ colorScheme: 'dark' }); await p.waitForTimeout(300);
  const fundoEscuro = await card(k[0]).evaluate(el => getComputedStyle(el).backgroundColor);
  const lum = c => { const v = c.match(/\d+/g).slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  confere('tema escuro: fundo do card escuro (luminância < 0,1)', lum(fundoEscuro) < 0.1, fundoEscuro);
  await p.screenshot({ path: '/tmp/hopeos-agenda-cards-escuro.png', fullPage: false });

  // D-152: o cliente de amanhã veio hoje. Um toque traz o horário para agora, pelas regras da agenda; Desfazer devolve.
  await p.emulateMedia({ colorScheme: 'light' });
  const hojeEAgora = () => { const d = new Date(); return { dia: d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }), min: d.toLocaleTimeString('en-GB', { timeZone: 'America/Sao_Paulo' }).slice(0, 5).split(':').reduce((h, m) => h * 60 + Number(m), 0) }; };
  const ativo = async () => (await db('agendamentos')).filter(a => a.cliente_id === cli[0].id && ['agendado', 'confirmado'].includes(a.status));
  // A hora do CI pode cair fora da escala: a tela pergunta e a recepção confirma.
  const esperarAtivo = async certo => {
    for (let i = 0; i < 40; i++) {
      const a = await ativo();
      if (a.length === 1 && certo(a[0])) return a[0];
      const ok = p.locator('#confirm-action-ok');
      if (await ok.isVisible()) await ok.click();
      await p.waitForTimeout(250);
    }
    return null;
  };
  await card(k[0]).click(); await p.waitForSelector('#sheetDiaFuturo', { timeout: 5000 });
  const trazer = p.locator('[data-sheet-action="trazer-hoje"]');
  confere('k1 de amanhã oferece "Trazer para hoje"', await trazer.count() === 1 && (await trazer.textContent()).trim() === 'Trazer para hoje');
  if (await trazer.count()) {
    const antes = hojeEAgora();
    await trazer.click();
    const novo = await esperarAtivo(a => a.data === antes.dia);
    const min = novo && novo.horario.slice(0, 5).split(':').reduce((h, m) => h * 60 + Number(m), 0);
    confere('trouxe para hoje, na hora de agora, com o mesmo profissional e duração', Boolean(novo) && min >= antes.min && min <= antes.min + 1 && novo.profissional_id === ana.id && novo.duracao_min === 30, JSON.stringify(novo && [novo.data, novo.horario]));
    confere('o horário de amanhã virou "reagendado"', (await db('agendamentos')).find(a => a.id === k[0]).status === 'reagendado');
    if (novo) {
      await card(novo.id).waitFor({ timeout: 8000 }).catch(() => {});
      confere('a tela vai para o dia de hoje', await card(novo.id).count() === 1 && await p.locator(`[data-day="${antes.dia}"][aria-pressed="true"]`).count() === 1);
      await p.locator('.toast .toast-action-btn', { hasText: 'Desfazer' }).last().click({ timeout: 5000 });
      const voltou = await esperarAtivo(a => a.data === amanha);
      confere('Desfazer devolve para amanhã às 09:00', Boolean(voltou) && voltou.horario.slice(0, 5) === '09:00', JSON.stringify(voltou && [voltou.data, voltou.horario]));
      if (voltou) {
        await card(voltou.id).waitFor({ timeout: 8000 }).catch(() => {});
        confere('a tela volta para amanhã', await card(voltou.id).count() === 1 && await p.locator(`[data-day="${amanha}"][aria-pressed="true"]`).count() === 1);
      }
    }
  }

  // Estorno canônico: operações reais na API de memória, sempre com fixture de hoje.
  const { autorizacaoAdmin } = require('./sessao-fixture');
  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const agPago = randomUUID();
  const barba = (await db('servicos')).find(s => s.nome === 'Barba');
  const preparar = async (rota, body) => {
    const r = await fetch(`${API}/api${rota}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await r.json();
    if (!r.ok) throw new Error(`${rota}: ${r.status} ${JSON.stringify(json)}`);
    return json.data;
  };
  await plantar('agendamentos', [{ ...ag(2, ana, '10:00:00', 60, 'confirmado'), id: agPago, data: hoje }]);
  const venda = await preparar('/checkout/close', { clienteId: cli[2].id, agendamentoId: agPago, idempotencyKey: randomUUID(), itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: ana.id }, { tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 10000 }] });
  const idVenda = venda.saved.comandoId;
  const itemBarba = (await db('comando_itens')).find(it => it.comando_id === idVenda && it.servico_id === barba.id);
  const estorno = (tipo, itens) => preparar(`/comandas/${idVenda}/estorno`, { tipo, motivoCodigo: 'erro_lancamento', motivo: 'Teste do marcador depois de estornar', idempotencyKey: randomUUID(), ...(itens ? { itens } : {}) });
  await estorno('parcial', [{ comandoItemId: itemBarba.id, quantidade: 1 }]);
  await p.reload(); await p.waitForSelector('#appRoot:not(.hidden)'); await irPara(p, hoje);
  await card(agPago).waitFor();
  const parcial = await info(agPago);
  confere('estorno parcial: sem pago, status explícito, sem arraste', parcial.situacao.includes('estorno parcial') && !parcial.cls.includes('ag-pago') && !parcial.icones.includes('pago_local') && !parcial.alca);
  await estorno('total');
  await p.reload(); await p.waitForSelector('#appRoot:not(.hidden)'); await irPara(p, hoje);
  await card(agPago).waitFor();
  const totalEstornado = await info(agPago);
  confere('estorno total: mantém atendimento concluído, não mostra pago nem alça', totalEstornado.situacao.includes('estorno total') && !totalEstornado.cls.includes('ag-pago') && !totalEstornado.icones.includes('pago_local') && !totalEstornado.alca);

  const csp = await p.evaluate(() => window.__csp);
  confere('sem violação de CSP', csp.length === 0, JSON.stringify(csp));
  confere('sem erro de página ou 5xx', erros.length === 0, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
