// E2E (Playwright/Chromium, 390×844) do D-149 sob a CSP de produção: Comandas em linha do tempo.
// Plantado (dias relativos a hoje, no fuso do salão):
//   comandas hoje−2: 4000 e 6000 · hoje−1: 3000 · hoje−10: 9000 (fora do personalizado)
//   agenda   hoje−2: agendado (sem cobrança) · hoje+3: confirmado
// Roteiro (admin): 1) abre em hoje, com o atrasado no topo; 2) dia futuro na faixa, sem Cobrar;
//   3) período com dois toques: 3 comandas, R$ 130,00, 2 dias; o primeiro toque sozinho não consulta;
//   4) detalhe e voltar sem nova consulta; 5) filtro; 6) Voltar a hoje;
//   7) a busca responde última e próxima vez; 8) Cliente faltou grava no_show e tira do topo;
//   9) comanda aberta pela lista sobrevive a sair e voltar; 10) comanda nova, voltar e estornar pelo recibo.
const { chromium } = require('playwright');
const { randomUUID } = require('crypto');
const { escolherCliente, adicionarItem, escolherForma, esperarConferido, fecharComanda } = require('./montar-comanda');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => {
  const r = await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) });
  if (!r.ok) throw new Error(`não plantou ${t}: ${r.status}`);
};
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const dia = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const hoje = dia(0);

(async () => {
  const empresa = (await db('empresas'))[0];
  const cli = { id: randomUUID(), empresa_id: empresa.id, nome: 'Período Teste', ativo: true };
  await plantar('clientes', [cli]);
  const com = (d, hora, v) => ({ id: randomUUID(), empresa_id: empresa.id, cliente_id: cli.id, data: d, hora, status: 'fechado', total_recebido_centavos: v, itens_liquidos_centavos: v });
  const prof = (await db('profissionais'))[0]; const serv = (await db('servicos')).find(x => x.nome === 'Corte');
  const ag = (d, horario, status) => ({ id: randomUUID(), empresa_id: empresa.id, cliente_id: cli.id, profissional_id: prof.id, servico_id: serv.id, data: d, horario, duracao_min: 30, status, valor_centavos: 5000 });
  const atrasado = ag(dia(-2), '16:00:00', 'agendado'); const futuro = ag(dia(3), '09:30:00', 'confirmado');
  await plantar('agendamentos', [atrasado, futuro]);
  await plantar('comandos', [com(dia(-2), '10:00:00', 4000), com(dia(-2), '15:00:00', 6000), com(dia(-1), '11:00:00', 3000), com(dia(-10), '09:00:00', 9000)]);

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  const erros = []; const consultas = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('response', r => { if (r.status() >= 500) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  p.on('request', r => { const u = new URL(r.url()); if (u.pathname === '/api/comandas' && r.method() === 'GET') consultas.push(u.search); });
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await p.click('#navCheckout'); await p.waitForTimeout(600);
  const texto = async sel => (await p.locator(sel).innerText()).replace(/\s+/g, ' ');
  const espera = async (sel, re) => { try { await p.waitForFunction(([x, r]) => new RegExp(r).test(document.querySelector(x).innerText.replace(/\s+/g, ' ')), [sel, re.source], { timeout: 8000 }); return true; } catch { return false; } };

  // 1) Hoje: o atrasado de dois dias atrás está no topo, com Cobrar.
  confere('abre em hoje com o que ficou sem cobrança no topo', await espera('#comandasRegistros', /Passou da hora, sem cobrança/) && await p.isVisible(`.comandas-bloco.alerta [data-comandas-checkout="${atrasado.id}"]`), (await texto('#comandasRegistros')).slice(0, 200));
  confere('"Hoje" consulta só o dia (?data=)', consultas[consultas.length - 1] === `?data=${hoje}`, JSON.stringify(consultas));
  confere('a faixa marca hoje e aponta o dia com pendência', await p.getAttribute(`[data-comandas-dia="${hoje}"]`, 'aria-pressed') === 'true' && /sem cobrança/.test(await p.getAttribute(`[data-comandas-dia="${dia(-2)}"]`, 'aria-label')));

  // 2) Futuro: não consulta comandas nem oferece Cobrar na lista.
  const antesDoFuturo = consultas.length;
  await p.click(`[data-comandas-dia="${dia(3)}"]`);
  confere('dia futuro mostra o previsto, sem Cobrar e sem consultar comandas', await espera('#comandasRegistros', /previsto/) && (await p.locator('#comandasRegistros [data-comandas-checkout]').count()) === 0 && consultas.length === antesDoFuturo);

  // 3) Período com dois toques.
  await p.click('#btnComandasPeriodo');
  confere('atalhos para trás e para a frente', (await p.locator('#comandasPeriodo [data-atalho]').allInnerTexts()).join('|') === 'Últimos 7 dias|Próximos 7 dias|Este mês|Mês anterior|Personalizado');
  const mes = () => p.locator('#comandasPeriodo [data-dia]:not(.fora)').first().getAttribute('data-dia');
  const irAoMes = async d => { while ((await mes()).slice(0, 7) !== d.slice(0, 7)) await p.click(`#comandasPeriodo [data-cal-nav="${(await mes()) > d ? -1 : 1}"]`); };
  await irAoMes(dia(-2));
  const antes = consultas.length;
  await p.click(`#comandasPeriodo [data-dia="${dia(-2)}"]`); await p.waitForTimeout(400);
  confere('o primeiro toque sozinho não consulta e oferece ver só o dia', consultas.length === antes && await p.isVisible('#btnComandasSoUmDia'));
  await irAoMes(dia(-1));
  await p.click(`#comandasPeriodo [data-dia="${dia(-1)}"]`);
  const somou = await espera('#comandasResumo', /Recebido R\$ 130,00 3 comandas/);
  confere('dois toques consultam o intervalo (?inicio=&fim=)', consultas[consultas.length - 1] === `?inicio=${dia(-2)}&fim=${dia(-1)}`, JSON.stringify(consultas.slice(-1)));
  confere('resumo do período: 3 comandas, recebido R$ 130,00', somou, await texto('#comandasResumo'));
  const res = await p.evaluate(() => ({ blocos: document.querySelectorAll('#comandasRegistros .comandas-bloco').length, linhas: document.querySelectorAll('#comandasRegistros [data-comandas-historico]').length }));
  confere('1 bloco sem cobrança e 2 dias recebidos, 3 linhas', res.blocos === 3 && res.linhas === 3, JSON.stringify(res));

  // 4) Detalhe e voltar.
  const n = consultas.length;
  await p.click('#comandasRegistros [data-comandas-historico]'); await p.locator('#comandasDetalhe').waitFor();
  await p.click('#btnVoltarComandas'); await p.waitForTimeout(500);
  confere('voltar do detalhe mantém o período sem consultar de novo', consultas.length === n && /130,00/.test(await texto('#comandasResumo')) && await p.evaluate(() => document.activeElement.hasAttribute('data-comandas-historico')));

  // 5) Resumo filtra.
  await p.click('[data-comandas-filtro="recebido"]');
  confere('tocar em Recebido esconde o que falta cobrar', (await p.locator('#comandasRegistros [data-comandas-agenda]').count()) === 0);
  await p.click('[data-comandas-filtro="recebido"]');

  // 6) Voltar a hoje.
  await p.click('#btnComandasHoje'); await espera('#comandasRegistros', /Passou da hora/);
  confere('"Voltar a hoje" volta para o dia de hoje', consultas[consultas.length - 1] === `?data=${hoje}`, JSON.stringify(consultas.slice(-1)));

  // 7) Busca. A comanda avulsa de ontem conta como visita para a gestão.
  await p.fill('#comandasBusca', 'Período Teste');
  const respondeu = await espera('#comandasRegistros', /Próxima vez/);
  const resposta = await texto('#comandasRegistros');
  confere('a busca responde última e próxima vez e oferece cobrar o atrasado', respondeu && /Última vez Ontem/.test(resposta) && /às 09:30/.test(resposta) && /Cobrar o de/.test(resposta), resposta.slice(0, 300));
  await p.click('#btnComandasLimpar');

  // 8) Falta.
  await p.click(`[data-comandas-agenda="${atrasado.id}"]`);
  await p.click('[data-comandas-faltou]'); await p.click('#confirm-action-ok');
  await p.locator(`[data-comandas-agenda="${atrasado.id}"]`).waitFor({ state: 'detached' });
  confere('Cliente faltou grava a falta e não cria comanda', (await db('agendamentos')).find(a => a.id === atrasado.id).status === 'no_show' && (await db('comandos')).length === 4);

  // 9) Comanda aberta pela linha do tempo, num dia que passou; sai, vê outro dia e continua de onde parou.
  const outro = { ...ag(dia(-1), '16:00:00', 'agendado'), id: randomUUID() };
  await plantar('agendamentos', [outro]);
  await p.click('#navCheckout');
  await p.click(`[data-comandas-dia="${dia(-1)}"]`);
  await p.click(`[data-comandas-checkout="${outro.id}"]`);
  await p.locator('#comandasCheckout').waitFor();
  const itens = () => p.locator('#coItensLista [data-item]').count();
  const veioDaAgenda = await itens() === 1 && /16:00/.test(await texto('#coVinculo'));
  await adicionarItem(p, 'Barba');
  await escolherForma(p, 'pix');
  await esperarConferido(p);
  const total = await texto('#coTotalVivo');
  await p.click('#btnVoltarCheckoutComandas');
  const voltou = await p.isVisible(`[data-comandas-checkout="${outro.id}"]`) && await texto('#btnNovaComanda') === 'Continuar comanda';
  await p.click(`[data-comandas-dia="${hoje}"]`);
  await p.click('#btnNovaComanda');
  await p.locator('#comandasCheckout').waitFor();
  await esperarConferido(p);
  confere('comanda aberta pela linha do tempo continua inteira depois de sair e voltar', veioDaAgenda && voltou && await itens() === 2 && await texto('#coTotalVivo') === total && (await db('comandos')).length === 4, `${veioDaAgenda} ${voltou} ${total}`);
  await fecharComanda(p);
  await p.click('#btnVoltarCheckoutComandas');
  confere('fechar tira o atendimento do que falta cobrar e entra no recebido de hoje', await espera('#comandasRegistros', /Já recebidas/) && (await p.locator(`[data-comandas-agenda="${outro.id}"]`).count()) === 0 && await texto('#btnNovaComanda') === '+ Nova comanda', await texto('#comandasResumo'));

  // 10) Lista, comanda nova, fechar, voltar e estornar pelo recibo.
  await p.click('#btnNovaComanda');
  await p.locator('#comandasCheckout').waitFor();
  const vazia = await itens() === 0;
  await escolherCliente(p, 'Período Teste');
  await adicionarItem(p, 'Corte', prof.nome);
  await escolherForma(p, 'pix');
  await fecharComanda(p);
  await p.click('#btnVoltarCheckoutComandas');
  await p.waitForFunction(() => document.querySelectorAll('#comandasRegistros [data-comandas-historico]').length === 2);
  const antesDoEstorno = await texto('#comandasResumo');
  const nova = (await db('comandos')).find(c => c.data === hoje && c.cliente_id === cli.id && c.itens_liquidos_centavos === 6000);
  confere('comanda nova entra em branco e aparece na lista ao voltar', vazia && Boolean(nova), antesDoEstorno);
  await p.click(`[data-comandas-historico="${nova.id}"]`);
  await p.click('[data-comandas-estornar]');
  await p.fill('#estMotivo', 'teste da linha do tempo');
  await p.check('#estConfirmo');
  await p.click('#btnConfirmarEstorno');
  confere('estorno pelo recibo sai do recebido na hora', await espera('#comandasResumo', /estornado R\$ 60,00/) && await espera('#comandasRegistros', /Estornad/) && await texto('#comandasResumo') !== antesDoEstorno, await texto('#comandasResumo'));

  await p.screenshot({ path: '/tmp/hopeos-comandas-periodo.png' });
  const csp = await p.evaluate(() => window.__csp);
  confere('sem violação de CSP', csp.length === 0, JSON.stringify(csp));
  confere('sem erro de página ou 5xx', erros.length === 0, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
