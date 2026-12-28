// E2E (Playwright/Chromium): tela depois de fechar a comanda e retorno do cliente em dia aberto.
// Cobre: formulário some e volta; valor, forma e recibo; horários só em dia aberto e livre, de quem
// atendeu, somando os serviços; marcar e desfazer (um e dois serviços); horário ocupado na hora; quem
// atendeu sem vaga; consulta que falha; comanda sem cliente; Simular parado e abertura do app sem internet.
const { autorizacaoAdmin } = require('./sessao-fixture');
const { chromium } = require('playwright');
const { escolherCliente, adicionarItem, escolherForma, fecharComanda, outraComanda } = require('./montar-comanda');

const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (path, body) => {
  const r = await fetch(`${API}/api${path}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`preparo ${path}: ${r.status} ${await r.text()}`);
  return (await r.json()).data;
};
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };

const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const dia = n => new Date(Date.parse(hoje + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const ddmm = data => data.slice(8) + '/' + data.slice(5, 7);
const vagas = async p => {
  await p.waitForFunction(() => !/Procurando|Marcando/.test(document.getElementById('coRetornoMsg')?.textContent || ''));
  return p.$$eval('.co-retorno-vaga', ns => ns.map(n => ({ dia: n.querySelector('strong').textContent, quem: n.querySelector('small').textContent, hora: n.querySelector('b').textContent })));
};
const dias = lista => lista.map(v => v.dia.slice(-5));
async function montarEFechar(p, itens, cliente) {
  if (await p.isVisible('#btnSairDaComanda')) await outraComanda(p);
  else if (await p.isVisible('#btnNovaComanda')) await p.click('#btnNovaComanda');
  if (cliente) await escolherCliente(p, cliente);
  for (const [servico, prof] of itens) await adicionarItem(p, servico, prof);
  await escolherForma(p, 'pix');
  await fecharComanda(p);
}

// Marcado, a tela volta sozinha para a lista de onde a comanda saiu, com o aviso na chegada.
async function chegada(p, titulo = 'Retorno marcado') {
  const aviso = p.locator('.toast').filter({ hasText: titulo }).last();
  await aviso.waitFor();
  return { texto: await aviso.innerText(), naLista: await p.isVisible('#comandasHome') && !(await p.isVisible('#comandasCheckout')), aviso };
}
const marcou = p => p.locator('.toast').filter({ hasText: 'Retorno marcado' }).count();
const limparAvisos = p => p.waitForFunction(() => { document.querySelectorAll('.toast-close').forEach(b => b.click()); return !document.querySelector('.toast'); });
async function desfazer(p, c) { await c.aviso.locator('.toast-action-btn').click(); await chegada(p, 'Retorno desfeito'); await limparAvisos(p); }

(async () => {
  const profs = await db('profissionais');
  const [ana, bruno] = ['Ana', 'Bruno'].map(n => profs.find(x => x.nome === n));
  const corte = (await db('servicos')).find(s => s.nome === 'Corte');
  // O salão fecha em volta de +15; Bruno está com o dia +30 cheio e de folga de +16 a +26.
  await preparar('/disponibilidade/excecoes', { tipo: 'fechamento', dataInicio: dia(14), dataFim: dia(16), motivo: 'Recesso' });
  for (const horario of ['09:00', '10:00', '11:00', '12:00']) await preparar('/agenda', { profissionalId: bruno.id, servicoId: corte.id, data: dia(30), horario });
  await preparar('/disponibilidade/excecoes', { profissionalId: bruno.id, tipo: 'ausencia', dataInicio: dia(16), dataFim: dia(26), motivo: 'Folga' });

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 360, height: 740 } });
  const p = await ctx.newPage();
  const erros = [];
  let esperado = null;
  p.on('pageerror', e => erros.push(e.message));
  p.on('response', r => { if (r.status() >= 400 && r.status() !== esperado) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await p.goto(BASE);
  await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)');
  await p.click('#navCheckout'); await p.click('#btnNovaComanda');

  // ---- Dois serviços: resultado, dias abertos, marcar e desfazer ----
  await montarEFechar(p, [['Corte', 'Ana'], ['Barba', 'Ana']], 'Cliente Teste');
  confere('depois de fechar, o formulário sai da tela', !(await p.isVisible('#coTileCliente')) && !(await p.isVisible('#btnSimular')));
  confere('mostra valor, forma e cliente', /100,00/.test(await p.textContent('#resValor')) && (await p.textContent('#resForma')) === 'Pix · Cliente Teste', await p.textContent('#resForma'));
  let v = await vagas(p);
  confere('15 dias: 3 horários nos dias abertos mais perto, sem o recesso', JSON.stringify(dias(v)) === JSON.stringify([13, 17, 18].map(n => ddmm(dia(n)))), JSON.stringify(v));
  confere('cada horário soma os dois serviços, com quem atendeu', v.every(x => /^Ana · /.test(x.quem) && /Corte/.test(x.quem) && /Barba/.test(x.quem)));
  const controles = await p.$$eval('#cardResultado button, #cardResultado summary, .checkout-grid input', ns => ns.filter(n => n.offsetParent).length);
  confere('no máximo 9 controles depois de fechar', controles <= 9, String(controles));
  await p.screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-comanda-fechada.png') });
  for (const [width, height] of [[320, 568], [390, 844]]) {
    await p.setViewportSize({ width, height });
    confere(`sem rolagem lateral em ${width}px`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const baixos = await p.$$eval('#cardResultado button, #cardResultado summary', ns => ns.filter(n => n.offsetParent && n.getBoundingClientRect().height < 44).map(n => n.textContent.trim()));
    confere(`alvos de toque de 44px em ${width}px`, baixos.length === 0, JSON.stringify(baixos));
  }
  await p.setViewportSize({ width: 360, height: 740 });
  await p.click('.co-res-recibo summary');
  const recibo = await p.innerText('.co-res-recibo');
  confere('recibo: itens com preço e código', /Corte · Ana/.test(recibo) && /60,00/.test(recibo) && /40,00/.test(recibo) && recibo.includes((await db('comandos'))[0].id), recibo.replace(/\s+/g, ' '));

  await p.click('[data-retorno="dias"][data-valor="21"]');
  v = await vagas(p);
  confere('21 dias: o próprio dia e os vizinhos', JSON.stringify(dias(v)) === JSON.stringify([20, 21, 22].map(n => ddmm(dia(n)))), JSON.stringify(v));
  let antes = (await db('agendamentos')).length;
  confere('pular o retorno é um botão só, sem destaque', (await p.textContent('#btnSairDaComanda')) === 'Fechar sem reagendar' && await p.locator('#btnSairDaComanda.btn-secondary').count() === 1);
  await p.click('.co-retorno-vaga >> nth=1');
  let c = await chegada(p);
  let novos = (await db('agendamentos')).slice(antes);
  confere('um toque marca os dois serviços em sequência, no dia escolhido', novos.length === 2 && new Set(novos.map(a => a.grupo_id)).size === 1 && novos.every(a => a.data === dia(21) && a.profissional_id === ana.id && a.status === 'agendado'), JSON.stringify(novos.map(a => [a.data, a.horario, a.status])));
  confere('volta sozinha para a lista e confirma dia, hora e pessoa', c.naLista && c.texto.includes(`${ddmm(dia(21))} às ${v[1].hora}, com Ana`), c.texto);
  await desfazer(p, c);
  novos = (await db('agendamentos')).slice(antes);
  confere('desfazer na chegada cancela as duas etapas', novos.length === 2 && novos.every(a => a.status === 'cancelado'));

  // ---- Um serviço: dia cheio não aparece, horário ocupado na hora, marcar e desfazer ----
  await montarEFechar(p, [['Corte', 'Bruno']], 'Cliente Teste');
  confere('comanda nova volta para 15 dias', await p.getAttribute('[data-retorno="dias"][data-valor="15"]', 'aria-pressed') === 'true');
  await p.click('[data-retorno="dias"][data-valor="30"]');
  v = await vagas(p);
  confere('30 dias: o dia cheio de quem atendeu não aparece', JSON.stringify(dias(v)) === JSON.stringify([29, 31, 32].map(n => ddmm(dia(n)))) && v.every(x => x.quem === 'Bruno · Corte'), JSON.stringify(v));
  await preparar('/agenda', { profissionalId: bruno.id, servicoId: corte.id, data: dia(31), horario: v[1].hora });
  antes = (await db('agendamentos')).length;
  esperado = 409;
  await p.click('.co-retorno-vaga >> nth=1');
  await p.waitForFunction(h => { const n = document.querySelectorAll('.co-retorno-vaga')[1]; return n && !n.disabled && n.querySelector('b').textContent !== h; }, v[1].hora);
  esperado = null;
  confere('horário ocupado na hora: nada é marcado e a lista se renova', (await db('agendamentos')).length === antes && await p.isVisible('#cardResultado') && !(await marcou(p)));
  await p.click('.co-retorno-vaga >> nth=0');
  c = await chegada(p);
  novos = (await db('agendamentos')).slice(antes);
  confere('um serviço vira um agendamento simples', novos.length === 1 && !novos[0].grupo_id && novos[0].data === dia(29) && novos[0].profissional_id === bruno.id, JSON.stringify(novos));
  await desfazer(p, c);
  confere('desfazer cancela o agendamento simples', (await db('agendamentos')).slice(antes)[0].status === 'cancelado');
  await montarEFechar(p, [['Corte', 'Bruno']], 'Cliente Teste');

  // ---- Quem atendeu sem vaga: diz isso e só mostra outra pessoa se pedirem ----
  await p.click('[data-retorno="dias"][data-valor="21"]');
  v = await vagas(p);
  confere('sem vaga com quem atendeu: avisa e não troca a pessoa', v.length === 0 && /Bruno sem horário livre perto de/.test(await p.textContent('#coRetornoMsg')), await p.textContent('#coRetornoMsg'));
  await p.click('[data-retorno="outros"]');
  v = await vagas(p);
  confere('outra pessoa só depois do toque', v.length === 3 && v.every(x => x.quem === 'Ana · Corte'), JSON.stringify(v));

  // ---- Consulta que falha não atrapalha a comanda fechada ----
  esperado = 500;
  await p.route('**/api/agenda/combinacoes', r => r.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false,"error":{"code":"X","message":"falha"}}' }));
  await p.click('[data-retorno="dias"][data-valor="30"]');
  await p.waitForFunction(() => /Não consegui consultar a agenda/.test(document.getElementById('coRetornoMsg').textContent));
  await p.unroute('**/api/agenda/combinacoes');
  esperado = null;
  await p.click('#coRetorno >> text=Tentar de novo');
  confere('falha na consulta: avisa e tentar de novo funciona', (await vagas(p)).length === 3 && await p.isVisible('#resValor'));

  // ---- Resposta perdida: o que o servidor gravou vale, e nunca vira uma segunda reserva ----
  const conta = async inicio => (await db('agendamentos')).slice(inicio).filter(a => a.status === 'agendado');
  const perderResposta = (rota, chega = true) => {
    let falta = true;
    return p.route(rota, async r => {
      if (r.request().method() !== 'POST' || !falta) return r.continue();
      falta = false;
      if (chega) await r.fetch();
      return r.abort();
    });
  };
  // Insiste como uma pessoa faria: enquanto a tela não confirmar, toca no primeiro horário que ela oferecer.
  const insistir = async () => {
    for (let i = 0; i < 3 && !(await marcou(p)); i++) {
      if (await p.isVisible('.co-retorno-vaga:not([disabled])')) await p.click('.co-retorno-vaga:not([disabled]) >> nth=0');
      await p.waitForFunction(() => /Retorno marcado/.test(document.getElementById('toast-container').textContent) || !/Marcando|Procurando|Conferindo/.test(document.getElementById('coRetornoMsg')?.textContent || ''));
    }
  };
  esperado = 409;
  for (const [nome, rota, itens, linhas] of [
    ['um serviço', '**/api/agenda', [['Corte', 'Ana']], 1],
    ['dois serviços', '**/api/agenda/atendimentos', [['Corte', 'Ana'], ['Barba', 'Ana']], 2]
  ]) {
    await montarEFechar(p, itens, 'Cliente Teste');
    v = await vagas(p);
    antes = (await db('agendamentos')).length;
    await perderResposta(rota);
    await insistir();
    await p.unroute(rota);
    novos = await conta(antes);
    confere(`resposta perdida, ${nome}: uma reserva só`, novos.length === linhas, JSON.stringify(novos.map(a => [a.data, a.horario])));
    c = await chegada(p);
    confere(`resposta perdida, ${nome}: a tela mostra a reserva gravada`, c.texto.includes(`${v[0].dia} às ${v[0].hora}, com Ana`), c.texto);
    confere(`resposta perdida, ${nome}: sem certeza de quem marcou, não oferece desfazer`, await c.aviso.locator('.toast-action-btn').count() === 0 && /Já está na agenda/.test(c.texto));
    await limparAvisos(p);
  }

  const soODia = /\/api\/agenda\?data=[\d-]+$/;
  await montarEFechar(p, [['Corte', 'Ana']], 'Cliente Teste');
  v = await vagas(p);
  antes = (await db('agendamentos')).length;
  await perderResposta('**/api/agenda');
  await p.route(soODia, r => r.abort());
  await p.click('.co-retorno-vaga >> nth=0');
  await p.waitForSelector('[data-retorno="conferir"]:not([disabled])');
  confere('sem resposta e sem agenda: diz que não sabe e não oferece outro horário', /Não sei se o retorno/.test(await p.textContent('#coRetornoMsg')) && (await p.$$('.co-retorno-vaga')).length === 0 && await p.isDisabled('[data-retorno="dias"][data-valor="21"]'), await p.textContent('#coRetornoMsg'));
  confere('na dúvida, não volta sozinha, e sair avisa que falta conferir', await p.isVisible('#cardResultado') && (await p.textContent('#btnSairDaComanda')) === 'Fechar sem conferir');
  await p.unroute(soODia); await p.unroute('**/api/agenda');
  await p.click('[data-retorno="conferir"]');
  c = await chegada(p); await limparAvisos(p);
  confere('"Conferir agora" acha a reserva gravada, sem criar outra', (await conta(antes)).length === 1 && c.texto.includes(`${v[0].dia} às ${v[0].hora}`), c.texto);

  // Outra pessoa marca o mesmo horário para o mesmo cliente enquanto a lista está na tela.
  const dataDe = vaga => dia([...Array(40).keys()].find(n => ddmm(dia(n)) === vaga.dia.slice(-5)));
  const marcarPorFora = vaga => preparar('/agenda', { clienteId: 'cccccccc-0000-4000-8000-000000000001', profissionalId: ana.id, servicoId: corte.id, data: dataDe(vaga), horario: vaga.hora });
  await montarEFechar(p, [['Corte', 'Ana']], 'Cliente Teste');
  v = await vagas(p);
  antes = (await db('agendamentos')).length;
  await marcarPorFora(v[0]);
  await p.click('.co-retorno-vaga >> nth=0');
  c = await chegada(p);
  confere('reserva que já existia: mostra, não cria outra e não oferece desfazer', (await conta(antes)).length === 1 && await c.aviso.locator('.toast-action-btn').count() === 0, c.texto);
  await limparAvisos(p);

  // Pedido sem resposta que ainda não aparece na agenda: a tela não afirma que falhou, e o aviso não some.
  await montarEFechar(p, [['Corte', 'Ana']], 'Cliente Teste');
  v = await vagas(p);
  antes = (await db('agendamentos')).length;
  const semResposta = async () => { const t = await p.textContent('#coRetorno'); return t.includes(`${v[0].hora} de ${v[0].dia.slice(-5)} ficou sem resposta`) && !/não foi marcado/.test(t); };
  await perderResposta('**/api/agenda', false);
  await p.click('.co-retorno-vaga >> nth=0');
  await p.waitForFunction(() => document.querySelector('.co-retorno-vaga:not([disabled])') && !/Marcando/.test(document.getElementById('coRetornoMsg').textContent));
  confere('pedido sem resposta: avisa a dúvida, sem dizer que não marcou', (await conta(antes)).length === 0 && await semResposta(), await p.textContent('#coRetornoMsg'));
  await p.click('[data-retorno="dias"][data-valor="30"]'); await p.waitForSelector('.co-retorno-vaga');
  confere('trocar o intervalo não apaga a dúvida', await semResposta());
  await p.click('.co-retorno-vaga >> nth=0'); await p.waitForSelector('.co-retorno-feito');
  confere('marcar outro horário mantém o aviso do pedido sem resposta', (await conta(antes)).length === 1 && await semResposta() && await p.isVisible('[data-retorno="desfazer"]') && !(await marcou(p)), await p.textContent('#coRetorno'));
  await p.click('[data-retorno="desfazer"]'); await p.waitForSelector('.co-retorno-vaga');
  await marcarPorFora(v[0]); // o envio perdido chega atrasado
  await p.click('.co-retorno-vaga >> nth=1');
  c = await chegada(p);
  confere('envio que chega atrasado: outro toque não cria a segunda reserva', (await conta(antes)).length === 1 && c.naLista && c.texto.includes(`${v[0].dia} às ${v[0].hora}`), c.texto);
  await limparAvisos(p);
  await p.unroute('**/api/agenda');
  esperado = null;

  // ---- Sem cliente não há retorno ----
  await montarEFechar(p, [['Corte', 'Ana']]);
  confere('sem cliente: resultado sem retorno, e o botão diz só Fechar', !(await p.isVisible('#coRetorno')) && (await p.textContent('#btnSairDaComanda')) === 'Fechar' && (await p.textContent('#resForma')) === 'Pix');

  // ---- Sem internet ----
  await outraComanda(p);
  await ctx.setOffline(true);
  await p.waitForSelector('#coOfflineAviso:not(.hidden)');
  confere('sem internet: conferir espera em vez de falhar', await p.isDisabled('#btnSimular') && /quando a internet voltar/.test(await p.textContent('#btnSimular')));
  await ctx.setOffline(false);
  await p.waitForFunction(() => !document.getElementById('btnSimular').disabled);
  confere('com internet: conferir volta', (await p.textContent('#btnSimular')) === 'Conferir o total');
  await p.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await p.waitForFunction(async () => (await caches.keys()).some(k => k.startsWith('hope-os-shell-')));
  await p.reload(); await p.waitForSelector('#appRoot:not(.hidden)');
  await ctx.setOffline(true);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#fatalError:not(.hidden)');
  confere('abrir sem internet diz que falta internet, e não acesso', (await p.textContent('#fatalTitulo')) === 'Você está sem internet', await p.textContent('#fatalTitulo'));
  await ctx.setOffline(false);
  await p.click('#btnTentarNovamente');
  await p.waitForSelector('#appRoot:not(.hidden)');
  confere('tentar novamente abre o app quando a internet volta', true);

  console.log('ERROS:', JSON.stringify(erros));
  await b.close();
  if (falhas.length || erros.length) { console.log('FALHAS:', JSON.stringify(falhas)); process.exitCode = 1; }
})().catch(e => { console.error('E2E FALHOU', e); process.exit(1); });
