// E2E (Playwright/Chromium) da sugestão de feriados nacionais no "Fechar o salão", sob a CSP de produção.
// A resposta da NOSSA API de feriados é simulada no navegador com datas relativas a hoje (America/Sao_Paulo),
// para não depender do calendário real; o contrato com a BrasilAPI está no gate (consultas-brasil-gate).
// Prova: só feriados da janela de 92 dias; tocar preenche data e motivo sem gravar; "Salvar" grava o
// fechamento; motivo digitado não é trocado; outras intenções não mostram feriados; falha some calada.
const { chromium } = require('playwright');
const { irParaGestao } = require('./navegacao');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const add = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const F1 = add(hoje, 10);
const F2 = add(hoje, 40);
const ONTEM = add(hoje, -1);
const FORA = add(hoje, 120);
const FERIADOS = [[ONTEM, 'Feriado passado'], [F1, 'Feriado Um'], [F2, 'Feriado Dois'], [FORA, 'Feriado Longe']];
const ddmm = d => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

async function entrar(b, falhaFeriados = false) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  p.erros = []; p.consultas = []; p.externos = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('request', r => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/consultas/')) p.consultas.push(u.pathname + u.search);
    if (/brasilapi|viacep/.test(u.hostname)) p.externos.push(u.hostname);
  });
  p.on('response', r => { const u = new URL(r.url()); if (r.status() >= 400 && !(falhaFeriados && u.pathname === '/api/consultas/feriados')) p.erros.push(`${r.status()} ${u.pathname}`); });
  await p.route('**/api/consultas/feriados*', rota => {
    const ano = Number(new URL(rota.request().url()).searchParams.get('ano'));
    if (falhaFeriados) return rota.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'CONSULTA_INDISPONIVEL', message: 'x' } }) });
    const feriados = FERIADOS.filter(([d]) => Number(d.slice(0, 4)) === ano).map(([data, nome]) => ({ data, nome, tipo: 'nacional' }));
    return rota.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: { ano, abrangencia: 'nacional', feriados } }) });
  });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await irParaGestao(p);
  await p.click('#subtabBtnEscalas'); await p.waitForSelector('#escConteudo .esc-linha');
  return p;
}
async function abrirIntencoes(p) {
  await p.waitForSelector('#escCalDia [data-esc-dia-alterar]'); await p.click('#escCalDia [data-esc-dia-alterar]');
  await p.waitForSelector('#modalEscDia:not(.hidden) [data-folha-mais]'); await p.click('#modalEscDia [data-folha-mais]');
  await p.waitForSelector('#modalEscExcecao:not(.hidden) #escExcForm:not(.hidden)'); await p.click('#btnEscExcVoltar');
  await p.waitForSelector('#modalEscExcecao:not(.hidden) #escExcIntencoes:not(.hidden)');
}

(async () => {
  const b = await chromium.launch();
  const a = await entrar(b);

  // Outra intenção (bloqueio) não mostra feriados; "Fechar o salão" mostra só os da janela.
  await abrirIntencoes(a);
  await a.click('[data-esc-intencao="bloqueio"]'); await a.waitForTimeout(400);
  confere('bloqueio rápido sem feriados', await a.isHidden('#escExcFeriados'));
  await a.click('#btnEscExcVoltar');
  await a.click('[data-esc-intencao="fechar"]');
  await a.waitForSelector('#escExcFeriados:not(.hidden) .esc-feriado');
  const chips = await a.$$eval('#escExcFeriados .esc-feriado', ns => ns.map(n => n.dataset.feriadoData));
  confere('só feriados de hoje a +92 dias', JSON.stringify(chips) === JSON.stringify([F1, F2]), JSON.stringify(chips));
  confere('chip mostra dia/mês e nome', (await a.textContent(`[data-feriado-data="${F1}"]`)).includes(`${ddmm(F1)}Feriado Um`));
  confere('aviso de municipais/estaduais', /cidade e do estado/.test(await a.textContent('#escExcFeriados')));
  confere('navegador não chamou BrasilAPI', a.externos.length === 0, JSON.stringify(a.externos));
  confere('consulta só leva o ano', a.consultas.every(c => /^\/api\/consultas\/feriados\?ano=\d{4}$/.test(c)), JSON.stringify(a.consultas));

  // Tocar preenche data e motivo, sem gravar.
  const antes = (await db('disponibilidade_excecoes')).length;
  await a.click(`[data-feriado-data="${F1}"]`);
  confere('tocar marca o feriado', await a.getAttribute(`[data-feriado-data="${F1}"]`, 'aria-pressed') === 'true');
  confere('tocar preenche a data', await a.inputValue('#escExcDe') === F1 && await a.inputValue('#escExcAte') === F1);
  confere('tocar preenche o motivo', await a.inputValue('#escExcMotivo') === 'Feriado Um');
  confere('tocar não grava', (await db('disponibilidade_excecoes')).length === antes);
  // Trocar de feriado troca o motivo que veio do chip; motivo digitado à mão fica.
  await a.click(`[data-feriado-data="${F2}"]`);
  confere('trocar de feriado troca o motivo', await a.inputValue('#escExcMotivo') === 'Feriado Dois' && await a.inputValue('#escExcDe') === F2);
  await a.fill('#escExcMotivo', 'Recesso da casa');
  await a.click(`[data-feriado-data="${F1}"]`);
  confere('motivo digitado não é trocado', await a.inputValue('#escExcMotivo') === 'Recesso da casa' && await a.inputValue('#escExcDe') === F1);

  // Salvar grava o fechamento do dia escolhido.
  await a.click('#btnEscExcSalvar'); await a.waitForSelector('#modalEscExcecao', { state: 'hidden' });
  const novas = (await db('disponibilidade_excecoes')).filter(x => (x.data_inicio || x.data) === F1);
  confere('salvar grava o fechamento no feriado', novas.length >= 1 && novas.some(x => /fechamento/.test(JSON.stringify(x))), JSON.stringify(novas).slice(0, 300));
  confere('admin sem erros', a.erros.length === 0, JSON.stringify(a.erros));
  await a.close();

  // Fornecedor fora: o formulário abre normal, sem lista e sem erro na tela.
  const f = await entrar(b, true);
  await abrirIntencoes(f);
  await f.click('[data-esc-intencao="fechar"]'); await f.waitForTimeout(800);
  confere('falha de feriados some calada', await f.isHidden('#escExcFeriados') && await f.isHidden('#escExcErro'));
  confere('fechar continua utilizável', await f.isVisible('#btnEscExcSalvar'));
  confere('falha sem erro de página', f.erros.length === 0, JSON.stringify(f.erros));
  await f.close();

  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
