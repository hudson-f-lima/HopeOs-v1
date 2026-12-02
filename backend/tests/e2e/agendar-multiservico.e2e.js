// E2E (Playwright/Chromium): múltiplos serviços no App Cliente (migration 031, D-115).
// 1) Seleciona 2 serviços (Corte + Barba), confere carrinho, opções sem espera e resumo das etapas.
// 2) Preço do 2º serviço muda antes do envio → 409 OFERTA_ALTERADA, 0 reservas gravadas, recarrega opções e conclui com preço novo.
// 3) Confirmação exibe as 2 etapas + link pessoal; banco grava 2 agendamentos no mesmo grupo_id + 1 evento origem_link_publico.
// 4) Link pessoal (meu-horario.html): lista as 2 etapas, confirma grupo, remarca grupo inteiro (mesmo link) e cancela grupo inteiro.
// 5) Zero violações CSP, zero requisições a terceiros, zero erros de página.
const { chromium } = require('playwright');
const SLUG = process.env.DEV_PUBLIC_SLUG || 'salao-dev';
const API = 'http://127.0.0.1:3399';
const PUBLICO = `http://127.0.0.1:5599/agendar.html?apiBase=${API}/api&s=${SLUG}`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => {
  console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`);
  if (!ok) falhas.push(rotulo);
};
async function login(email) {
  const s = await (await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'dev12345' })
  })).json();
  return { 'content-type': 'application/json', authorization: `Bearer ${s.data.access_token || s.data.session.access_token}` };
}

(async () => {
  const fuso = d => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const amanha = fuso(new Date(Date.now() + 864e5));
  const depois = fuso(new Date(Date.now() + 2 * 864e5));
  const servicoBarba = (await db('servicos')).find(s => s.nome === 'Barba');
  const admin = await login('admin@dev.local');

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  const p = await ctx.newPage();
  const erros = []; const csp = []; const terceiros = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('request', r => {
    const u = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !u.protocol.startsWith('blob')) terceiros.push(u.hostname);
  });
  p.on('console', m => {
    if (/Content Security Policy/i.test(m.text())) csp.push(m.text());
    else if (m.type() === 'error' && !/40[0-9]|Failed to load/.test(m.text())) erros.push(m.text());
  });

  // 1) Seleciona Corte + Barba no carrinho
  await p.goto(PUBLICO);
  await p.waitForSelector('#fluxo:not([hidden])', { timeout: 10000 });
  await p.locator('#listaServicos .opcao', { hasText: 'Corte' }).click();
  await p.locator('#listaServicos .opcao', { hasText: 'Barba' }).click();
  await p.waitForSelector('#resumoCarrinho:not([hidden])', { timeout: 5000 });
  const carrinho = (await p.textContent('#carrinhoTexto')).trim();
  confere('carrinho mostra 2 serviços selecionados', /2 serviços selecionados/.test(carrinho), carrinho);

  // Profissional: Sem preferência (melhor encaixe)
  await p.locator('#listaProfissionais .opcao', { hasText: 'Sem preferência' }).click();
  await p.click(`#listaDias [data-dia="${amanha}"]`);
  await p.waitForSelector('#listaHorarios .horario', { timeout: 10000 });
  const horarios = await p.locator('#listaHorarios .horario').allInnerTexts();
  confere('botões de horário mantêm HH:MM puro', horarios.length > 0 && horarios.every(h => /^\d{2}:\d{2}$/.test(h)), horarios.join(' '));
  const escolhido = horarios[0];
  await p.click(`#listaHorarios [data-horario="${escolhido}"]`);
  await p.waitForSelector('#resumoEtapas:not([hidden])', { timeout: 5000 });
  const etapasResumo = await p.locator('#resumoEtapas li').count();
  confere('resumo mostra as 2 etapas da visita', etapasResumo === 2, String(etapasResumo));

  // 2) Altera preço da Barba (2º serviço) antes de confirmar → 409 OFERTA_ALTERADA
  await p.fill('#nome', 'Carla Multi');
  await p.fill('#whatsapp', '(11) 97777-3131');
  await p.check('#consentimento');
  await fetch(`${API}/api/servicos/${servicoBarba.id}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ valorCentavos: 4500 }) });
  await p.click('#btnAgendar');
  await p.waitForFunction(() => !document.getElementById('aviso').hidden && /condições mudaram/i.test(document.getElementById('aviso').textContent), null, { timeout: 10000 });
  await p.waitForSelector('#listaHorarios .horario', { timeout: 10000 });
  const cliAntes = (await db('clientes')).filter(c => c.nome === 'Carla Multi');
  confere('OFERTA_ALTERADA no 2º serviço não grava nada', cliAntes.length === 0);

  // Reescolhe com preço revisado e conclui
  await p.click(`#listaHorarios [data-horario="${escolhido}"]`);
  const resumoNovo = (await p.textContent('#resumoEscolha')).trim();
  confere('resumo revisado traz soma atualizada (R$ 105,00)', /105,00/.test(resumoNovo), resumoNovo);
  await p.click('#btnAgendar');
  await p.waitForSelector('#secConfirmacao:not([hidden])', { timeout: 10000 });
  const etapasConf = await p.locator('#confirmacaoEtapas li').count();
  confere('confirmação exibe as 2 etapas', etapasConf === 2, String(etapasConf));

  const cli = (await db('clientes')).find(c => c.nome === 'Carla Multi');
  const ags = (await db('agendamentos')).filter(a => cli && a.cliente_id === cli.id);
  const grupo1 = ags[0] && ags[0].grupo_id;
  const evs = (await db('agendamento_eventos')).filter(e => e.tipo === 'origem_link_publico' && e.payload && e.payload.grupo_id === grupo1);
  confere('banco grava 2 etapas no mesmo grupo_id + 1 evento', ags.length === 2 && Boolean(grupo1) && ags.every(a => a.grupo_id === grupo1) && evs.length === 1);

  // 3) Link pessoal: ver etapas, confirmar, remarcar grupo inteiro e cancelar grupo inteiro
  const href = await p.getAttribute('#linkPessoal', 'href');
  await p.goto(href);
  await p.waitForSelector('#secHorario:not([hidden])', { timeout: 10000 });
  const etapasLink = await p.locator('#etapasLista li').count();
  confere('meu-horario lista as 2 etapas', etapasLink === 2, String(etapasLink));

  await p.click('#btnConfirmar');
  await p.waitForFunction(() => document.getElementById('status').textContent === 'Confirmado', null, { timeout: 8000 });
  const agsConf = (await db('agendamentos')).filter(a => a.grupo_id === grupo1);
  confere('confirmar atualiza todas as etapas do grupo', agsConf.length === 2 && agsConf.every(a => a.status === 'confirmado'));

  await p.click('#btnRemarcar');
  await p.waitForSelector('#secRemarcar:not([hidden])', { timeout: 5000 });
  await p.click(`#listaDias [data-dia="${depois}"]`);
  await p.waitForSelector('#listaHorarios .horario', { timeout: 10000 });
  const novoH = (await p.locator('#listaHorarios .horario').allInnerTexts())[0];
  await p.click(`#listaHorarios [data-horario="${novoH}"]`);
  await p.waitForSelector('#remarcarResumo:not([hidden])', { timeout: 5000 });
  await p.click('#btnConfirmarRemarcacao');
  await p.waitForFunction(h => !document.getElementById('secHorario').hidden && document.getElementById('quando').textContent.includes(h), novoH, { timeout: 8000 });

  const agsPosRem = (await db('agendamentos')).filter(a => a.cliente_id === cli.id);
  const antigos = agsPosRem.filter(a => a.grupo_id === grupo1);
  const novos = agsPosRem.filter(a => a.grupo_id && a.grupo_id !== grupo1);
  confere('remarcar move o grupo inteiro (antigo reagendado, novo agendado)',
    antigos.length === 2 && antigos.every(a => a.status === 'reagendado') && novos.length === 2 && novos.every(a => a.status === 'agendado' && a.data === depois));

  p.once('dialog', d => d.accept());
  await p.click('#btnCancelar');
  await p.waitForFunction(() => document.getElementById('status').textContent === 'Cancelado', null, { timeout: 8000 });
  const novosPosCanc = (await db('agendamentos')).filter(a => a.grupo_id === novos[0].grupo_id);
  const botoesVisiveis = await p.locator('#secHorario .acoes button:not([hidden])').count();
  confere('cancelar cancela todas as etapas e oculta ações', novosPosCanc.every(a => a.status === 'cancelado') && botoesVisiveis === 0);

  // Restaura preço do seed
  await fetch(`${API}/api/servicos/${servicoBarba.id}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ valorCentavos: 4000 }) });

  const violacoes = [...await p.evaluate(() => window.__csp), ...csp];
  confere('zero requisições a terceiros', terceiros.length === 0, JSON.stringify([...new Set(terceiros)]));
  confere('zero violações de CSP', violacoes.length === 0, JSON.stringify(violacoes));
  confere('zero erros de página', erros.length === 0, JSON.stringify(erros));
  await b.close();
  console.log('VIOLAÇÕES CSP:', JSON.stringify(violacoes));
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length || violacoes.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
