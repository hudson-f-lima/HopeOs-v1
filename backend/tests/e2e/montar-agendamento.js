// Preencher o novo agendamento nos E2E, pelo mesmo caminho de quem usa a tela: cartões e janelas (agendaNovo.js).
// Quem mexe nessa tela ajusta este arquivo, e não cada teste.
async function buscarEm(p, campo, digitado) {
  await p.fill(campo, digitado);
  await p.locator(`${campo} ~ div [data-value]`).filter({ hasText: digitado }).first().click();
}
// Sem cliente ainda, a janela de busca abre sozinha.
async function abrirPeloMais(p) {
  await p.click('#fab');
  await p.waitForSelector('#dlgAgCliente[open]');
}
// A janela abre sozinha logo depois do formulário: espera por ela antes de tocar no cartão.
async function abrirJanelaDoCliente(p) {
  await p.waitForSelector('#dlgAgCliente[open]', { timeout: 1500 }).catch(() => p.click('#anCliente'));
}
async function escolherCliente(p, nome) {
  await abrirJanelaDoCliente(p);
  await buscarEm(p, '#agCliente', nome);
  await p.waitForSelector('#dlgAgCliente', { state: 'hidden' });
}
async function semCliente(p) {
  await abrirJanelaDoCliente(p);
  await p.click('#btnAnSemCliente');
  await p.waitForSelector('#dlgAgCliente', { state: 'hidden' });
}
// O primeiro serviço, ou mais um quando já há algum.
async function escolherServico(p, nome) {
  await p.click('#btnAnOutroServico');
  await buscarEm(p, await p.isVisible('#agServico') ? '#agServico' : '#agServicoMais', nome);
  await p.waitForSelector('dialog[id^="dlgAgServico"][open]', { state: 'detached' });
}
async function escolherProfissional(p, nome) {
  await p.click('#anQuem');
  await buscarEm(p, '#agProfissional', nome);
  await p.waitForSelector('#dlgAgProfissional', { state: 'hidden' });
}
async function definirQuando(p, data, hora) {
  await p.click('#anQuando');
  if (data) { await p.fill('#agData', data); await p.dispatchEvent('#agData', 'change'); }
  if (hora) await p.fill('#agHorario', hora);
  await fechar(p, '#dlgAgQuando');
}
async function fechar(p, janela) {
  await p.locator(`${janela} [data-an-fechar]`).last().click();
  await p.waitForSelector(janela, { state: 'hidden' });
}
async function repetir(p, frequencia, vezes) {
  await p.click('#agRepetirBox');
  await p.selectOption('#agRepetir', frequencia);
  if (vezes) await p.fill('#agOcorrencias', String(vezes));
  await fechar(p, '#dlgAgRepetir');
}
async function agendar(p) {
  await p.waitForFunction(() => { const b = document.getElementById('btnConfirmarNovoAgendamento'); return !b.disabled && !b.classList.contains('hidden'); });
  await p.click('#btnConfirmarNovoAgendamento');
}
async function sair(p) {
  // A janela do cliente abre sozinha logo depois: sem esperar por ela, cobriria o ✕ no meio do toque.
  const abriu = await p.waitForSelector('#dlgAgCliente[open]', { timeout: 1500 }).then(() => true, () => false);
  if (abriu) await fechar(p, '#dlgAgCliente');
  await p.click('#modalNovoAgendamento .modal-fechar');
  await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' });
}
module.exports = { abrirPeloMais, escolherCliente, semCliente, escolherServico, escolherProfissional, definirQuando, repetir, agendar, sair, fechar };
