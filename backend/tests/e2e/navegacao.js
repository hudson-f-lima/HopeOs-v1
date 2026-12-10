// Navegação comum dos E2E (D-061). O menu do app (Agenda, Comandas, Painel, Gestão e a conta no
// avatar) mudou várias vezes e cada mudança quebrava um teste por arquivo. Todo teste que precisa
// chegar a Gestão ou à Conta passa por aqui: quem mexe no menu ajusta este arquivo, não 20.
const GESTAO_ABERTA = '#tab-gestao:not(.hidden)';
const CONTA_ABERTA = '#sheetConta[open]';

// Vai para a aba Gestão e espera ela aparecer.
async function irParaGestao(p) {
  await p.click('#navGestao');
  await p.waitForSelector(GESTAO_ABERTA);
}

// Abre a Conta (avatar) e espera o painel.
async function irParaConta(p) {
  await p.click('#navAvatar');
  await p.waitForSelector(CONTA_ABERTA);
}

// Sai da sessão: abre a Conta se o "Sair" ainda não estiver à vista.
async function sairDaConta(p) {
  if (!(await p.isVisible('#btnLogout'))) await irParaConta(p);
  await p.click('#btnLogout');
}

// Painel (D-089): cada cartão da grade abre uma folha com os blocos de antes (ids preservados).
// Nomes: precisa, dinheiro, caixa, agenda, clientes, equipe, comandas, simulador.
const FOLHAS = { precisa: 'Precisa', dinheiro: 'Dinheiro', caixa: 'Caixa', agenda: 'Agenda', clientes: 'Clientes', equipe: 'Equipe', comandas: 'Comandas', simulador: 'Simulador' };
const FOLHA_ABERTA = nome => `#folha${FOLHAS[nome]}:not(.hidden)`;

// Fecha as folhas do Painel com Esc (o mesmo caminho de quem usa o teclado).
async function fecharFolhas(p) {
  for (let i = 0; i < 3 && await p.locator('.painel-folha:not(.hidden)').count(); i++) await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.painel-folha:not(.hidden)'));
}

// Vai para o Painel (se preciso) e abre a folha do cartão `nome`.
async function abrirFolha(p, nome) {
  if (!FOLHAS[nome]) throw new Error('folha desconhecida: ' + nome);
  if (await p.locator(FOLHA_ABERTA(nome)).count()) return;
  await fecharFolhas(p);
  if (!(await p.isVisible('#painelBento'))) await p.click('#navDashboard');
  await mostrarCartao(p, `#bento${FOLHAS[nome]}`);
  await p.click(`#bento${FOLHAS[nome]}`);
  await p.waitForSelector(FOLHA_ABERTA(nome));
}

// P1 (M28): o Painel tem lentes (Hoje, Financeiro, Equipe & Clientes). Cartão de outra lente fica fora da
// tela até a lente dele ser escolhida; aqui se escolhe a primeira lente disponível que o mostra.
async function escolherLente(p, lente) {
  await p.click(`#painelLentes [data-lente="${lente}"]`);
  await p.waitForSelector(`#painelLentes [data-lente="${lente}"][aria-selected="true"]`);
}
async function mostrarCartao(p, seletor) {
  if (await p.isVisible(seletor)) return;
  for (const lente of ['hoje', 'financeiro', 'equipe-clientes']) {
    if (!(await p.isVisible(`#painelLentes [data-lente="${lente}"]`))) continue;
    await escolherLente(p, lente);
    if (await p.isVisible(seletor)) return;
  }
}

// Estes roteiros funcionais dispensam a tipografia remota.
async function isolarFontesExternas(pagina) {
  for (const origem of ['https://fonts.googleapis.com/**', 'https://fonts.gstatic.com/**']) {
    await pagina.route(origem, rota => rota.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  }
}

module.exports = { escolherLente, mostrarCartao, isolarFontesExternas, irParaGestao, irParaConta, sairDaConta, abrirFolha, fecharFolhas, FOLHA_ABERTA, GESTAO_ABERTA, CONTA_ABERTA };
