// E2E (Playwright/Chromium) da busca de CEP e CNPJ no assistente de configuração, sob a CSP de produção.
// O contrato do servidor com a BrasilAPI/ViaCep está no gate (consultas-brasil-gate); aqui a resposta da
// NOSSA API é simulada no navegador para provar a tela: preenche sem gravar, não sobrescreve nome digitado,
// avisa situação irregular, falha vira "preencha à mão" e o navegador nunca fala com o fornecedor.
// Requer: DEV_EMPRESA_VAZIA=1 (run-all.js: caso consultas-brasil-onboarding).
const { chromium } = require('playwright');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };

const CEP_OK = { cep: '01001000', logradouro: 'Praça da Sé', bairro: 'Sé', cidade: 'São Paulo', uf: 'SP', fonte: 'brasilapi' };
const CNPJ_OK = { cnpj: '11222333000181', razaoSocial: 'SALAO EXEMPLO LTDA', nomeFantasia: 'SALAO EXEMPLO', situacao: 'BAIXADA',
  endereco: { cep: '13010100', logradouro: 'RUA DAS FLORES, 100', bairro: 'CENTRO', cidade: 'CAMPINAS', uf: 'SP' } };

(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const erros = [];
  const consultas = [];
  const externos = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('request', r => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/consultas/')) consultas.push(u.pathname + u.search);
    if (/brasilapi|viacep/.test(u.hostname)) externos.push(u.hostname);
  });
  await p.route('**/api/consultas/**', rota => {
    const u = new URL(rota.request().url());
    const json = (status, corpo) => rota.fulfill({ status, contentType: 'application/json', body: JSON.stringify(corpo) });
    if (u.pathname === '/api/consultas/cep' && u.searchParams.get('cep') === '01001000') return json(200, { ok: true, data: CEP_OK });
    if (u.pathname === '/api/consultas/cnpj' && u.searchParams.get('cnpj') === '11222333000181') return json(200, { ok: true, data: CNPJ_OK });
    return json(503, { ok: false, error: { code: 'CONSULTA_INDISPONIVEL', message: 'Consulta indisponível agora. Preencha os dados à mão.' } });
  });

  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#onboardingScreen:not(.hidden) #onbCep', { timeout: 15000 });

  // CEP: digitar os 8 números já busca (uma vez); preenche endereço e cidade.
  await p.fill('#onbNome', 'Barbearia Teste');
  await p.fill('#onbCep', '01001-000');
  await p.waitForFunction(() => document.getElementById('onbCidade').value === 'São Paulo/SP');
  confere('CEP preenche endereço', await p.inputValue('#onbEnd') === 'Praça da Sé - Sé', await p.inputValue('#onbEnd'));
  confere('CEP preenche cidade/UF', await p.inputValue('#onbCidade') === 'São Paulo/SP');
  confere('ajuda pede o número', /acrescente o número/.test(await p.textContent('#onbCepAjuda')));
  confere('a query leva só o CEP', consultas[0] === '/api/consultas/cep?cep=01001000', JSON.stringify(consultas));
  await p.press('#onbCep', 'Enter'); await p.waitForTimeout(300);
  confere('Enter busca de novo sem avançar a fase', consultas.length === 2 && await p.isVisible('#onbCep'), String(consultas.length));

  // Endereço digitado à mão continua sendo o que a pessoa quer: acrescenta o número.
  await p.fill('#onbEnd', 'Praça da Sé, 10 - Sé');

  // Falha do fornecedor: mensagem clara e nada apagado.
  await p.fill('#onbCep', ''); // apaga e digita outro CEP, como a pessoa faria
  await p.fill('#onbCep', '99999999');
  await p.waitForFunction(() => /preencher à mão/.test(document.getElementById('onbCepAjuda').textContent));
  confere('falha mantém o endereço digitado', await p.inputValue('#onbEnd') === 'Praça da Sé, 10 - Sé');
  confere('botão volta a ficar ativo depois da falha', !(await p.isDisabled('#btnOnbCep')));

  // CNPJ incompleto não consulta.
  const antes = consultas.length;
  await p.fill('#onbCnpj', '11.222.333'); await p.click('#btnOnbCnpj');
  confere('CNPJ incompleto não consulta', consultas.length === antes && /14 números/.test(await p.textContent('#onbCnpjAjuda')));

  // CNPJ: razão social sempre; nome, endereço e cidade só se vazios; situação irregular avisada.
  await p.fill('#onbCnpj', '11.222.333/0001-81'); await p.click('#btnOnbCnpj');
  await p.waitForFunction(() => document.getElementById('onbRazao').value === 'SALAO EXEMPLO LTDA');
  confere('nome digitado não é trocado pelo fantasia', await p.inputValue('#onbNome') === 'Barbearia Teste');
  confere('endereço preenchido não é trocado', await p.inputValue('#onbEnd') === 'Praça da Sé, 10 - Sé');
  confere('situação BAIXADA avisada', /BAIXADA/.test(await p.textContent('#onbCnpjAjuda')));
  confere('a query leva só o CNPJ', consultas.at(-1) === '/api/consultas/cnpj?cnpj=11222333000181', consultas.at(-1));

  // Nada foi gravado até "Salvar e continuar".
  const empresaAntes = (await db('empresas'))[0] || {};
  confere('consulta não grava a empresa', empresaAntes.razao_social !== 'SALAO EXEMPLO LTDA', String(empresaAntes.razao_social));
  await p.fill('#onbWhats', '11988887777');
  await p.click('#btnOnbProximo'); await p.waitForTimeout(900);
  const empresa = (await db('empresas'))[0] || {};
  confere('salvar grava o que está na tela', empresa.razao_social === 'SALAO EXEMPLO LTDA' && empresa.endereco === 'Praça da Sé, 10 - Sé'
    && empresa.cidade === 'São Paulo/SP' && empresa.cnpj === '11222333000181', JSON.stringify([empresa.razao_social, empresa.endereco, empresa.cidade, empresa.cnpj]));
  confere('o navegador não chamou BrasilAPI/ViaCep', externos.length === 0, JSON.stringify(externos));
  confere('sem erro de página', erros.length === 0, JSON.stringify(erros));

  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
