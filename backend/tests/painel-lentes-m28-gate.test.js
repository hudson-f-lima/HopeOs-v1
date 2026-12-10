// Gate P1 (M28) — lentes do Painel sobre o Bento existente. Offline e estático: confere o contrato do
// código-fonte (o comportamento no navegador fica no E2E painel-lentes). Controles negativos no fim:
// cada regra é testada contra uma cópia adulterada do código, que precisa reprovar.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const ler = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const HTML = ler('apps/business/index.html');
const BENTO = ler('apps/business/js/ui/painelBento.js');
const CSS = ler('apps/business/css/painel-lentes.css');
const SW = ler('apps/business/service-worker.js');
const ASSETS = JSON.parse(ler('scripts/public-assets.json'));
const RENDIMENTO = ler('apps/business/js/ui/decisaoRendimento.js');

function lentesDo(fonte) {
  const m = fonte.match(/export const LENTES = Object\.freeze\(\{([\s\S]*?)\n\}\);/);
  assert.ok(m, 'mapa LENTES não encontrado');
  const lentes = {};
  for (const [, nome, ids] of m[1].matchAll(/'?([a-z-]+)'?: Object\.freeze\(\[([^\]]*)\]\)/g)) {
    lentes[nome] = [...ids.matchAll(/'([A-Za-z]+)'/g)].map(x => x[1]);
  }
  return lentes;
}
const regraPrecisaEmTodas = lentes => Object.values(lentes).every(ids => ids.includes('bentoPrecisa'));
const regraFinanceiroComRbac = fonte => /nome !== 'financeiro' \|\| sessionPode\('painel:financeiro'\)/.test(fonte)
  && /aba\.hidden = !pode/.test(fonte);
const regraSemCalculo = fonte => !/require\(|from '\.\.\/\.\.\/\.\.\/backend|metricasPeriodo|decisionCardM24|shapley/i.test(fonte.split('export const LENTES')[1].split('function teclaDaLente')[0]);

test('L01 três lentes com os ids existentes do Bento; "Precisa de você" em todas (trava de minimalismo cego)', () => {
  const lentes = lentesDo(BENTO);
  assert.deepEqual(Object.keys(lentes), ['hoje', 'financeiro', 'equipe-clientes']);
  for (const ids of Object.values(lentes)) for (const id of ids) assert.ok(HTML.includes(`id="${id}"`), `id ${id} existe no HTML`);
  assert.ok(regraPrecisaEmTodas(lentes));
  assert.match(BENTO, /id !== SEMPRE_VISIVEL && !dentro\.has\(id\)/, 'a lente nunca aplica o filtro em bentoPrecisa');
  assert.ok(lentes.financeiro.includes('painelDecisaoRendimento'), 'rendimento por hora (M24) na lente Financeiro');
});

test('L02 RBAC: lente Financeiro só existe com painel:financeiro; sem ela, volta para Hoje', () => {
  assert.ok(regraFinanceiroComRbac(BENTO));
  assert.match(BENTO, /if \(!lentePermitida\(nome\)\) nome = 'hoje'/);
  assert.match(HTML, /id="lenteFinanceiro" data-lente="financeiro" aria-selected="false" aria-controls="painelBento" tabindex="-1" hidden>/, 'nasce escondida no HTML');
});

test('L03 ARIA e teclado: tablist, tab, aria-selected, aria-controls, tabpanel e roving tabindex', () => {
  assert.match(HTML, /class="bento-lentes" role="tablist" aria-label="Visões do painel"/);
  assert.equal((HTML.match(/role="tab" class="bento-lente"/g) || []).length, 3);
  assert.match(HTML, /id="painelBento" role="tabpanel" aria-labelledby="lenteHoje"/);
  for (const tecla of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) assert.ok(BENTO.includes(tecla), tecla);
  assert.match(BENTO, /aba\.tabIndex = ativa \? 0 : -1/);
  assert.match(BENTO, /abas\(\)\.filter\(a => !a\.hidden\)/, 'teclado só percorre lentes disponíveis');
});

test('L04 M13/M24 intactos: a lente não calcula métrica; o cartão M24 mantém o estado dados_insuficientes', () => {
  assert.ok(regraSemCalculo(BENTO));
  assert.match(RENDIMENTO, /decisao\.estado === 'dados_insuficientes' \? 'Dados insuficientes'/);
  assert.match(RENDIMENTO, /rendimento_hora_cents/);
});

test('L05 CSS modular registrado, cache novo, sem inline e alvo ≥ 48 px', () => {
  assert.ok(HTML.includes('<link rel="stylesheet" href="css/painel-lentes.css"/>'));
  assert.ok(ASSETS.business.includes('css/painel-lentes.css'));
  assert.ok(SW.includes("'./css/painel-lentes.css',"));
  assert.ok(Number((SW.match(/CACHE_NAME = 'hope-os-shell-v1-(\d+)-/) || [])[1]) >= 141, 'cache mantém versão v141 ou posterior');
  assert.match(CSS, /\.bento-lente\{[^}]*min-height:48px;min-width:48px/);
  assert.doesNotMatch(CSS, /backdrop-filter|opacity\s*:\s*0?\.\d/);
  const barra = HTML.slice(HTML.indexOf('id="painelLentes"') - 200, HTML.indexOf('id="painelLenteVazia"') + 300);
  assert.doesNotMatch(barra, /<script|<style|\son[a-z]+=/i, 'sem script, estilo ou handler inline');
});

test('L06 controles negativos: cada regra reprova o código adulterado', () => {
  const semPrecisa = BENTO.replace("hoje: Object.freeze(['bentoPrecisa', ", 'hoje: Object.freeze([');
  assert.equal(regraPrecisaEmTodas(lentesDo(semPrecisa)), false, 'Precisa fora da lente Hoje precisa reprovar');
  const semRbac = BENTO.replace("(nome !== 'financeiro' || sessionPode('painel:financeiro'))", 'true');
  assert.equal(regraFinanceiroComRbac(semRbac), false, 'lente Financeiro sem RBAC precisa reprovar');
  const comCalculo = BENTO.replace('const FORA = ', "import { metricasPeriodo } from 'x';\nconst FORA = ");
  assert.equal(regraSemCalculo(comCalculo), false, 'cálculo de métrica na lente precisa reprovar');
});
