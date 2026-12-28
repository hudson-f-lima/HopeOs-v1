// Montar e fechar a comanda nos E2E, pelo mesmo caminho de quem usa a tela: blocos e janelas (comandaTela.js).
// Quem mexe nessa tela ajusta este arquivo, e não cada teste.
const aberta = (p, id) => p.locator(`#${id}[open]`).count();

async function buscarEm(p, campo, digitado, mostrado = digitado) {
  await p.fill(campo, digitado);
  await p.locator(`${campo}-options [data-value]`).filter({ hasText: mostrado }).first().click();
}

async function escolherCliente(p, nome) {
  await p.click('#coTileCliente');
  await buscarEm(p, '#coBuscaCliente', nome);
  await p.waitForSelector('#dlgCliente', { state: 'hidden' });
}

// Na janela "Quem fez": até seis pessoas são botões; acima disso, é busca.
async function escolherPessoa(p, nome) {
  if (await p.isVisible('#coBuscaColaborador')) await buscarEm(p, '#coBuscaColaborador', nome);
  else await p.locator('#coColaboradorOpcoes [data-colaborador]').filter({ hasText: nome }).first().click();
  await p.waitForSelector('#dlgColaborador', { state: 'hidden' });
}

const itemN = (p, n) => p.locator(`#coItensLista [data-item="${n}"]`);

// Abre o item e troca quem fez (ou quem vendeu).
async function trocarQuemFez(p, n, nome) {
  await itemN(p, n).click();
  await p.locator('#coItemCorpo [data-colaborador]').filter({ hasText: nome }).first().click();
  await p.click('#coItemCorpo [data-co-fechar]');
}

async function removerItem(p, n) {
  await itemN(p, n).click();
  await p.click('#coItemCorpo [data-remover-item]');
  await p.waitForSelector('#dlgItem', { state: 'hidden' });
}

// Põe serviço ou produto pela busca única. Com `quem`, garante que o item fica com essa pessoa.
async function adicionarItem(p, nome, quem) {
  await p.click('#btnOutroItem');
  await buscarEm(p, '#coBuscaItem', nome);
  await p.waitForSelector('#dlgItemNovo', { state: 'hidden' });
  if (!quem) return;
  if (await aberta(p, 'dlgColaborador')) return escolherPessoa(p, quem);
  const n = await p.locator('#coItensLista [data-item]').count() - 1;
  if (!(await itemN(p, n).innerText()).includes(quem)) await trocarQuemFez(p, n, quem);
}

async function escolherForma(p, code) {
  await p.click('#coTilePagamento');
  await p.click(`#coFormaChips [data-forma-chip="${code}"]`);
  await p.waitForSelector('#dlgPagamento', { state: 'hidden' });
}

async function definirGorjeta(p, centavos) {
  await p.click('#coTileGorjeta');
  const atalho = p.locator(`[data-gorjeta="${centavos}"]`);
  if (await atalho.count()) await atalho.click();
  else { await p.click('#btnOutraGorjeta'); await p.fill('#coGorjetaValor', String(centavos)); await p.click('#coGorjetaForm [type=submit]'); }
  await p.waitForSelector('#dlgGorjeta', { state: 'hidden' });
}

async function informarRecebido(p, centavos) {
  await p.click('#btnValorRecebido');
  await p.fill('#coValorRecebido', String(centavos));
  await p.click('#btnUsarRecebido');
  await p.waitForSelector('#dlgRecebido', { state: 'hidden' });
}

// O total é conferido sozinho quando a comanda está completa.
const esperarConferido = p => p.waitForFunction(() => {
  const b = document.getElementById('btnFechar');
  return !b.disabled && !b.classList.contains('hidden');
});

async function fecharComanda(p) {
  await esperarConferido(p);
  await p.click('#btnFechar');
  await p.waitForSelector('#cardResultado:not(.hidden)');
}

// Sai do resultado (volta para a tela de origem) e começa outra comanda.
async function outraComanda(p) {
  await p.click('#btnSairDaComanda');
  await p.waitForSelector('#cardResultado', { state: 'hidden' });
  if (!await p.isVisible('#btnNovaComanda')) await p.click('#navCheckout');
  await p.click('#btnNovaComanda');
}

module.exports = { outraComanda, buscarEm, escolherCliente, escolherPessoa, adicionarItem, trocarQuemFez, removerItem, escolherForma, definirGorjeta, informarRecebido, esperarConferido, fecharComanda, itemN };
