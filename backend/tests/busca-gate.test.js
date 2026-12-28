// Busca única (campo com sugestões e listas): roda a fonte canônica do módulo, sem rede e sem banco.
// Nomes e telefones inventados. Regras: apps/business/js/components/fuzzy-field.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const JS = path.resolve(__dirname, '../../apps/business/js');
const ler = arquivo => fs.readFileSync(path.join(JS, arquivo), 'utf8');
const utils = ler('utils.js');
const trecho = nome => utils.slice(utils.indexOf(`export function ${nome}(`)).split('\n}\n')[0].replace('export ', '') + '\n}\n';
const modulo = trecho('escapeHtml') + trecho('normalizeSearchText') + ler('components/fuzzy-field.js').replace(/^import .*;\n/gm, '');
const carregar = (fonte = modulo) => import('data:text/javascript;base64,' + Buffer.from(fonte).toString('base64'));

const pessoas = (...nomes) => nomes.map((nome, i) => ({ id: 'c' + i, nome, whatsapp: '1190000' + String(1000 + i) }));
const nomes = lista => lista.map(c => c.nome);

// Campo de verdade com um DOM mínimo: devolve o HTML da lista aberta.
async function campo(itens, opcoes = {}, fonte) {
  const { FuzzyField } = await carregar(fonte);
  let html = '';
  const lista = { style: {}, setAttribute() {}, addEventListener() {}, querySelectorAll: () => [], get innerHTML() { return html; }, set innerHTML(v) { html = v; } };
  const input = { value: '', getAttribute() {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, parentElement: { style: {}, appendChild() {} } };
  const anterior = globalThis.document;
  globalThis.document = { getElementById: () => input, createElement: () => lista };
  let f;
  try { f = new FuzzyField('campo', itens, { labelFn: x => x.nome, valueFn: x => x.id, onSelect() {}, ...opcoes }); }
  finally { globalThis.document = anterior; }
  return texto => {
    input.value = texto;
    globalThis.document = { createElement: () => lista };
    try { f.onInput({ target: input }); } finally { globalThis.document = anterior; }
    const corte = html.indexOf('data-parecidos');
    const ids = t => [...t.matchAll(/data-value="([^"]*)"/g)].map(m => m[1]);
    return { html, certos: ids(corte < 0 ? html : html.slice(0, corte)), parecidos: corte < 0 ? [] : ids(html.slice(corte)) };
  };
}

test('BU-01 acha em qualquer ordem, sem acento, com pedaço do nome e pelo telefone', async () => {
  const { buscar, BUSCA_CLIENTE } = await carregar();
  const base = [
    { nome: 'João Pedro da Silva', apelido: 'Zeca', whatsapp: '(11) 98888-7777' },
    { nome: 'Maria Conceição Souza', whatsapp: '5511966665555' },
    { nome: 'Ana Lima', whatsapp: null }
  ];
  const achar = q => nomes(buscar(q, base, BUSCA_CLIENTE).certos);
  for (const q of ['silva joao', 'joao silva', 'JOÃO DA SILVA', 'edro da sil', 'jo si', 'zeca', '7777', '(11) 98888-7777', '+55 11 98888-7777', 'joao 8888', '988887777']) {
    assert.deepEqual(achar(q), ['João Pedro da Silva'], q);
  }
  assert.deepEqual(achar('11 96666-5555'), ['Maria Conceição Souza']);
  assert.deepEqual(achar('conceicao'), ['Maria Conceição Souza']);
  assert.deepEqual(achar('ana 7777'), [], 'telefone de outra pessoa não vale para a Ana');
  assert.deepEqual(achar('11'), [], 'DDD sozinho não traz a lista inteira');
  assert.deepEqual(achar(''), []);
  assert.deepEqual(achar('da'), ['João Pedro da Silva'], '"da" sozinho é texto, não sobra');
});

test('BU-02 sem permissão de contato o telefone não chega ao app: a busca só usa o que está na lista', async () => {
  const { buscar, BUSCA_CLIENTE } = await carregar();
  const semContato = [{ id: 'c1', nome: 'João Silva' }];
  const r = buscar('7777', semContato, BUSCA_CLIENTE);
  assert.deepEqual([r.certos, r.parecidos], [[], []]);
});

test('BU-03 som e erro de digitação ficam no grupo dos parecidos, nunca entre os certos', async () => {
  const { buscar, BUSCA_CLIENTE } = await carregar();
  const base = pessoas('Thiago Souza', 'Jéssica Gonçalves', 'Wagner Queiroz', 'Maria Lima', 'Pedro Alves');
  for (const [q, esperado] of [
    ['tiago sousa', 'Thiago Souza'], ['jesica gonsalves', 'Jéssica Gonçalves'], ['vagner keiros', 'Wagner Queiroz'],
    ['jesscia', 'Jéssica Gonçalves'], ['maria lma', 'Maria Lima'], ['mraia', 'Maria Lima'], ['perdo alvs', 'Pedro Alves'], ['thiaggo', 'Thiago Souza']
  ]) {
    const r = buscar(q, base, BUSCA_CLIENTE);
    assert.deepEqual(nomes(r.certos), [], q + ': nada está escrito assim');
    assert.equal(r.parecidos[0]?.nome, esperado, q);
  }
  const dois = buscar('tiago', pessoas('Thiago Melo', 'Tiago Rocha'), BUSCA_CLIENTE);
  assert.deepEqual([nomes(dois.certos), nomes(dois.parecidos)], [['Tiago Rocha'], ['Thiago Melo']]);
});

test('BU-12 pior caso: uma palavra do cadastro não vale por duas digitadas, e nada disso fica sem aviso', async () => {
  const { buscar, BUSCA_CLIENTE } = await carregar();
  for (const [q, nome] of [['silvana silva', 'Silvana Souza'], ['rosana rosa', 'Rosana Lima'], ['ana e maria', 'Mariana Lima'], ['joao da silva', 'João Silva'], ['ana 李娜', 'Ana Lima']]) {
    assert.deepEqual(nomes(buscar(q, pessoas(nome), BUSCA_CLIENTE).certos), [], q);
  }
  assert.deepEqual(nomes(buscar('李娜', pessoas('Ana Lima', '李娜 Chen'), BUSCA_CLIENTE).certos), ['李娜 Chen']);
  const porNumero = buscar('zap 11900001000', pessoas('Maria Reis', 'Ana Lima'), BUSCA_CLIENTE);
  assert.deepEqual([nomes(porNumero.certos), nomes(porNumero.parecidos)], [[], ['Maria Reis']], 'número inteiro com nome que não bate: só com aviso');
});

test('BU-13 texto enorme colado não trava', async () => {
  const { buscar, BUSCA_CLIENTE } = await carregar();
  const { lista } = listaGrande();
  const inicio = performance.now();
  buscar('mraia '.repeat(20000), lista, BUSCA_CLIENTE);
  assert.ok(performance.now() - inicio < 2000);
});

test('BU-04 não inventa: nome sem relação, número errado e palavra curta trocada não aparecem', async () => {
  const { buscar, BUSCA_CLIENTE } = await carregar();
  const base = pessoas('Bruna Costa', 'Rui Dias', 'Ana Lima');
  for (const q of ['joana', 'xyzw', 'rua', '99998888', 'bruna 99998888']) {
    const r = buscar(q, base, BUSCA_CLIENTE);
    assert.deepEqual([nomes(r.certos), nomes(r.parecidos)], [[], []], q);
  }
});

test('BU-05 quem está escrito igual vem antes de quem só contém; empate segue a ordem do cadastro', async () => {
  const { buscar } = await carregar();
  const r = buscar('ana', pessoas('Juliana Reis', 'Anabela Dias', 'Maria Ana', 'Ana Souza', 'Ana Lima'), { texto: c => c.nome });
  assert.deepEqual(nomes(r.certos), ['Ana Souza', 'Ana Lima', 'Maria Ana', 'Anabela Dias', 'Juliana Reis']);
});

test('BU-06 cadastro alterado no mesmo objeto é lido de novo', async () => {
  const { buscar, BUSCA_CLIENTE } = await carregar();
  const c = { id: 'c1', nome: 'Carla Dias', whatsapp: '11911112222' };
  assert.equal(buscar('carla', [c], BUSCA_CLIENTE).total, 1);
  c.nome = 'Bianca Dias'; c.whatsapp = '11933334444';
  assert.deepEqual(['carla', 'bianca', '2222', '4444'].map(q => buscar(q, [c], BUSCA_CLIENTE).total), [0, 1, 0, 1]);
});

// Lista grande e repetível: a comparação com a busca anterior não depende de sorteio novo a cada rodada.
function listaGrande() {
  let semente = 7;
  const sorteio = () => (semente = (semente * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pega = a => a[Math.floor(sorteio() * a.length)];
  const N = 'Ana,Maria,João,José,Antônio,Carlos,Paulo,Marcelo,Raphael,Thiago,Thaís,Jéssica,Letícia,Juliana,Mariana,Kátia,Wagner,Yasmin,Sônia,Conceição,Vinícius'.split(',');
  const S = 'Silva,Santos,Oliveira,Souza,Lima,Pereira,Gonçalves,Araújo,Assunção,Moraes,Queiroz,Xavier,Magalhães,Vasconcelos'.split(',');
  const lista = Array.from({ length: 600 }, (_, i) => ({ id: 'c' + i, nome: `${pega(N)} ${pega(N)} ${sorteio() < 0.3 ? 'da ' : ''}${pega(S)} ${pega(S)}` }));
  const vezes = new Map();
  for (const c of lista) vezes.set(c.nome, (vezes.get(c.nome) || 0) + 1);
  return { lista, sorteio, pega, unicos: lista.filter(c => vezes.get(c.nome) === 1) };
}
const simples = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

test('BU-07 nada piora: todo pedaço de texto que a busca anterior achava continua entre os certos', async () => {
  const { buscar } = await carregar();
  const { lista, sorteio, pega } = listaGrande();
  for (let k = 0; k < 400; k++) {
    const alvo = simples(pega(lista).nome);
    const de = Math.floor(sorteio() * (alvo.length - 1));
    const q = alvo.slice(de, de + 1 + Math.floor(sorteio() * (alvo.length - de))).trim();
    if (!q) continue;
    const antes = lista.filter(c => simples(c.nome).includes(q));
    const agora = new Set(buscar(q, lista, { texto: c => c.nome, max: lista.length }).certos);
    assert.ok(antes.every(c => agora.has(c)), `"${q}" perdeu alguém`);
  }
});

test('BU-08 o campo acha com letra faltando, sobrando, trocada, invertida, abreviado e tudo junto', async () => {
  const { lista, sorteio, pega, unicos } = listaGrande();
  const abrir = await campo(lista);
  const lugar = p => 1 + Math.floor(sorteio() * (p.length - 2));
  const erros = {
    faltando: p => { const i = lugar(p); return p.slice(0, i) + p.slice(i + 1); },
    sobrando: p => { const i = lugar(p); return p.slice(0, i) + 'r' + p.slice(i); },
    trocada: p => { const i = lugar(p); return p.slice(0, i) + 'n' + p.slice(i + 1); },
    invertida: p => { const i = lugar(p); return p.slice(0, i) + p[i + 1] + p[i] + p.slice(i + 2); }
  };
  for (const [caso, errar] of Object.entries(erros)) {
    let achou = 0;
    for (let k = 0; k < 100; k++) {
      const c = pega(unicos);
      const palavras = simples(c.nome).split(' ');
      palavras.push(errar(palavras.pop()));
      const r = abrir(palavras.join(' '));
      if (r.certos.includes(c.id) || r.parecidos.includes(c.id)) achou++;
    }
    assert.ok(achou >= 99, `letra ${caso}: achou ${achou} de 100`);
  }
  const curta = await campo(pessoas('José Pereira', 'Marcos Silva', 'Ana Paula'));
  const barbearia = await campo(pessoas('JP Barber', 'José Pereira'));
  assert.deepEqual([barbearia('jp').certos, barbearia('jp').parecidos], [['c0'], ['c1']], 'iniciais seguem achando mesmo com um nome igual');
  assert.deepEqual(['jp', 'mrcs slv', 'anapaula'].map(q => curta(q).parecidos), [['c0'], ['c1'], ['c2']]);
});

test('BU-09 o campo avisa antes dos parecidos, para ninguém lançar na pessoa errada', async () => {
  const abrir = await campo(pessoas('Tiago Rocha', 'Thiago Melo'));
  const r = abrir('tiago');
  assert.deepEqual([r.certos, r.parecidos], [['c0'], ['c1']]);
  assert.match(r.html, /role="group" aria-label="Parecidos, confira"/);
  assert.deepEqual([...r.html.matchAll(/id="campo-options-(\d+)"/g)].map(m => m[1]), ['0', '1'], 'as setas percorrem os dois grupos');
  assert.doesNotMatch(abrir('rocha').html, /data-parecidos/, 'sem parecido, sem aviso');
  assert.match(abrir('xyzw').html, /Sem resultados/);
  // Controle negativo: sem o aviso, o teste acima não separaria os grupos.
  const semAviso = modulo.replace('data-parecidos', '');
  assert.notEqual(semAviso, modulo);
  assert.deepEqual((await campo(pessoas('Tiago Rocha', 'Thiago Melo'), {}, semAviso))('tiago').parecidos, []);
});

test('BU-10 apelido aparece ao lado do nome, escapado, e não entra no texto escolhido', async () => {
  const abrir = await campo([{ id: 'c1', nome: 'José Carlos', apelido: '<b>Zé</b>' }], { busca: { texto: c => c.nome + ' ' + c.apelido }, detalheFn: c => c.apelido });
  const { html } = abrir('ze');
  assert.match(html, /José Carlos · &lt;b&gt;Zé&lt;\/b&gt;/);
  assert.match(html, /data-label="José Carlos"/);
  assert.doesNotMatch(html, /<b>/);
});

test('BU-11 as cinco listas usam o módulo e nenhuma tem comparação própria de texto', () => {
  for (const [arquivo, funcao] of [['ui/cadastros.js', 'renderClientesList'], ['ui/assinantes.js', 'renderLista'], ['ui/agendaCard.js', 'sugerirClientes'], ['ui/agendaMes.js', 'desenharBusca'], ['app.js', 'filtrarGestao']]) {
    const fonte = ler(arquivo);
    const corpo = fonte.slice(fonte.indexOf(`function ${funcao}(`)).split('\n}\n')[0];
    assert.match(corpo, /\bbuscar\(/, `${arquivo} não usa a busca do módulo`);
    assert.match(corpo, /AVISO_PARECIDOS/, `${arquivo} não avisa os parecidos`);
    assert.doesNotMatch(corpo, /\.includes\((?:query|termo|filtro)\b/, `${arquivo} voltou a comparar texto por conta própria`);
  }
});
