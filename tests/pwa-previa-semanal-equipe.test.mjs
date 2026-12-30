import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const { agruparPreviaPeriodoLedger } = require(join(ROOT, 'backend/src/flow/previaPeriodoLedger.js'));

const mkEntry = (pid, cls, net, createdAt, extra = {}) => ({
  id: extra.id || `e-${Math.random().toString(16).slice(2)}`,
  professional_id: pid,
  source_type: extra.source_type || 'comando_item',
  tax_classification: cls,
  net_cents: String(net),
  created_at: createdAt
});

test('N2-01 fixture sintética: comissão 5000 + gorjeta 500 + vale -1000 na semana e abertura anterior 2000 -> 4500 movimento vs 6500 saldo', () => {
  const ana = 'prof-ana';
  const rows = [
    mkEntry(ana, 'opening_balance', 2000, '2026-07-01T12:00:00Z', { source_type: 'opening_balance' }),
    mkEntry(ana, 'partner_quota', 5000, '2026-07-07T15:00:00Z', { source_type: 'comando_item' }),
    mkEntry(ana, 'tip_exempt', 500, '2026-07-08T18:00:00Z', { source_type: 'order_tip' }),
    mkEntry(ana, 'advance_offset', -1000, '2026-07-09T14:00:00Z', { source_type: 'professional_advance' })
  ];
  const r = agruparPreviaPeriodoLedger(rows, { ids: [ana], start: '2026-07-05', end: '2026-07-11', timeZone: 'America/Sao_Paulo' });
  const p = r.porProfissional.get(ana);
  assert.equal(r.saldos.get(ana), 6500n);
  assert.equal(p.disponivel, true);
  assert.equal(p.base_data, 'created_at');
  assert.equal(p.comissao_centavos, '5000');
  assert.equal(p.assinatura_registrada_centavos, '0');
  assert.equal(p.gorjetas_centavos, '500');
  assert.equal(p.vales_centavos, '-1000');
  assert.equal(p.movimento_periodo_centavos, '4500');
  assert.equal(p.quantidade_lancamentos, 3);
  assert.equal(r.resumo.disponivel, true);
  assert.equal(r.resumo.base_data, 'created_at');
  assert.equal(r.resumo.somente_leitura, true);
  assert.equal(r.resumo.assinatura_estimada, false);
  assert.equal(r.resumo.total_movimento_periodo_centavos, '4500');
  assert.equal(r.resumo.total_saldo_atual_centavos, '6500');
  assert.equal(r.resumo.profissionais_com_movimento, 1);
});

test('N2-02 assinatura já registrada aparece uma vez sem duplicar; profissional fora de plano não estima', () => {
  const ana = 'prof-ana';
  const bruno = 'prof-bruno';
  const rows = [
    mkEntry(ana, 'partner_quota', 3800, '2026-07-07T15:00:00Z', { source_type: 'comando_item' }),
    mkEntry(ana, 'partner_quota', 1200, '2026-07-08T15:00:00Z', { source_type: 'subscription_cycle' }),
    mkEntry(bruno, 'partner_quota', 2500, '2026-07-09T15:00:00Z', { source_type: 'comando_item' })
  ];
  const r = agruparPreviaPeriodoLedger(rows, { ids: [ana, bruno], start: '2026-07-05', end: '2026-07-11', timeZone: 'America/Sao_Paulo' });
  const pAna = r.porProfissional.get(ana);
  const pBruno = r.porProfissional.get(bruno);
  assert.equal(pAna.comissao_centavos, '5000', 'assinatura registrada entra uma única vez em comissao_centavos');
  assert.equal(pAna.assinatura_registrada_centavos, '1200');
  assert.equal(pAna.movimento_periodo_centavos, '5000', 'não duplica assinatura no movimento');
  assert.equal(pBruno.assinatura_registrada_centavos, '0', 'profissional fora de plano não tem estimativa');
  assert.equal(pBruno.movimento_periodo_centavos, '2500');
  assert.equal(r.resumo.assinatura_estimada, false);
  assert.equal(r.resumo.total_movimento_periodo_centavos, '7500');
});

test('N2-03 período cruzando mês (2026-08-30..2026-09-05) usa fuso America/Sao_Paulo e separa não-operacionais', () => {
  const ana = 'prof-ana';
  const rows = [
    // Domingo 30/08 22:30 BRT = 31/08 01:30 UTC -> entra na semana
    mkEntry(ana, 'partner_quota', 3000, '2026-08-31T01:30:00Z'),
    // Sábado 05/09 23:30 BRT = 06/09 02:30 UTC -> entra na semana
    mkEntry(ana, 'tip_exempt', 400, '2026-09-06T02:30:00Z', { source_type: 'order_tip' }),
    // Domingo 06/09 00:05 BRT = 06/09 03:05 UTC -> semana seguinte, fora da prévia mas no saldo
    mkEntry(ana, 'partner_quota', 900, '2026-09-06T03:05:00Z'),
    // Não operacionais dentro da semana: abertura + garantia de lote + repasse -> fora do movimento operacional
    mkEntry(ana, 'opening_balance', 1000, '2026-09-01T12:00:00Z', { source_type: 'opening_balance' }),
    mkEntry(ana, 'bonus', 700, '2026-09-02T12:00:00Z', { source_type: 'min_guarantee_topup' }),
    mkEntry(ana, 'payout', -500, '2026-09-03T12:00:00Z', { source_type: 'settlement_batch' })
  ];
  const r = agruparPreviaPeriodoLedger(rows, { ids: [ana], start: '2026-08-30', end: '2026-09-05', timeZone: 'America/Sao_Paulo' });
  const p = r.porProfissional.get(ana);
  assert.equal(p.movimento_periodo_centavos, '3400');
  assert.equal(r.saldos.get(ana), 5500n);
  assert.deepEqual(p.fora_operacional_no_periodo, {
    abertura_centavos: '1000',
    garantia_lote_centavos: '700',
    repasses_centavos: '-500'
  });
  assert.ok(p.ambiguidades.some(a => a.codigo === 'NAO_OPERACIONAL_NO_PERIODO' && a.bloqueante === false));
});

test('N2-04 controles negativos: data inválida, classificação desconhecida ou profissional não atribuído marcam indisponível sem inventar zero', () => {
  const ana = 'prof-ana';
  const semData = agruparPreviaPeriodoLedger([
    mkEntry(ana, 'partner_quota', 5000, 'data-invalida')
  ], { ids: [ana], start: '2026-07-05', end: '2026-07-11' });
  assert.equal(semData.porProfissional.get(ana).disponivel, false);
  assert.equal(semData.porProfissional.get(ana).movimento_periodo_centavos, null);
  assert.equal(semData.resumo.disponivel, false);
  assert.equal(semData.resumo.total_movimento_periodo_centavos, null);
  assert.ok(semData.resumo.ambiguidades.some(a => a.codigo === 'ENTRADA_SEM_DATA_VALIDA' && a.bloqueante));

  const classifEstranha = agruparPreviaPeriodoLedger([
    mkEntry(ana, 'desconhecida_x', 1000, '2026-07-07T15:00:00Z')
  ], { ids: [ana], start: '2026-07-05', end: '2026-07-11' });
  assert.equal(classifEstranha.porProfissional.get(ana).disponivel, false);
  assert.equal(classifEstranha.porProfissional.get(ana).movimento_periodo_centavos, null);
  assert.ok(classifEstranha.resumo.ambiguidades.some(a => a.codigo === 'CLASSIFICACAO_DESCONHECIDA' && a.bloqueante));

  const semProf = agruparPreviaPeriodoLedger([
    mkEntry('', 'partner_quota', 1000, '2026-07-07T15:00:00Z')
  ], { ids: [ana], start: '2026-07-05', end: '2026-07-11' });
  assert.equal(semProf.resumo.disponivel, false);
  assert.equal(semProf.resumo.total_movimento_periodo_centavos, null);
  assert.ok(semProf.resumo.ambiguidades.some(a => a.codigo === 'PROFISSIONAL_NAO_ATRIBUIDO' && a.bloqueante));

  const foraAtiva = agruparPreviaPeriodoLedger([
    mkEntry('prof-inativo', 'partner_quota', 1000, '2026-07-07T15:00:00Z')
  ], { ids: [ana], start: '2026-07-05', end: '2026-07-11' });
  assert.equal(foraAtiva.resumo.disponivel, false);
  assert.equal(foraAtiva.resumo.total_movimento_periodo_centavos, null);
  assert.ok(foraAtiva.resumo.ambiguidades.some(a => a.codigo === 'PROFISSIONAL_FORA_DA_EQUIPE_ATIVA' && a.bloqueante));

  const negativo = agruparPreviaPeriodoLedger([
    mkEntry(ana, 'partner_quota', -1500, '2026-07-07T15:00:00Z', { source_type: 'comanda_estorno_item' })
  ], { ids: [ana], start: '2026-07-05', end: '2026-07-11' });
  assert.equal(negativo.porProfissional.get(ana).disponivel, true);
  assert.equal(negativo.porProfissional.get(ana).movimento_periodo_centavos, '-1500');
  assert.ok(negativo.porProfissional.get(ana).ambiguidades.some(a => a.codigo === 'SUBTOTAL_NEGATIVO_NO_PERIODO'));
});

test('N2-05 UI pagarEquipe.js: renderização somente leitura separa movimento/saldo, exibe Indisponível, sem botão de escrita e sem regressão PR6', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.localStorage;
  globalThis.window = {
    location: { hostname: 'localhost', search: '', origin: 'http://localhost', pathname: '/' },
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.document = { getElementById: () => null, addEventListener() {} };

  try {
    const mod = await import(new URL('../js/ui/pagarEquipe.js', import.meta.url));
    const dados = {
      unidade_id: 'u1',
      unidade_nome: 'Matriz',
      periodo_inicio: '2026-08-30',
      periodo_fim: '2026-09-05',
      liberado: false,
      previa_periodo: {
        disponivel: true,
        base_data: 'created_at',
        fuso: 'America/Sao_Paulo',
        somente_leitura: true,
        assinatura_estimada: false,
        profissionais_com_movimento: 1,
        total_movimento_periodo_centavos: '4500',
        total_saldo_atual_centavos: '6500',
        ambiguidades: []
      },
      linhas: [{
        profissional_id: 'p1',
        nome: 'Ana <img src=x onerror=alert(1)>',
        saldo_centavos: '6500',
        situacao: 'SEM_LOTE',
        proprio_bloqueado: false,
        lote: null,
        previa_periodo: {
          disponivel: true,
          base_data: 'created_at',
          quantidade_lancamentos: 3,
          comissao_centavos: '5000',
          assinatura_registrada_centavos: '1200',
          bonus_centavos: '0',
          gorjetas_centavos: '500',
          indenizacao_centavos: '0',
          vales_centavos: '-1000',
          movimento_periodo_centavos: '4500',
          fora_operacional_no_periodo: { abertura_centavos: '0', garantia_lote_centavos: '0', repasses_centavos: '0' },
          ambiguidades: []
        }
      }],
      lote: { total_centavos: '0', quantidade: 0, bloqueios: [] },
      historico: []
    };

    const html = mod.htmlPreviaPeriodo(dados);
    assert.match(html, /Prévia da semana · 30\/08 a 05\/09/);
    assert.match(html, /data de registro, não competência fiscal/);
    assert.match(html, /Assinatura não liberada não é estimada/);
    assert.match(html, /data-pe-previa-total-periodo>R\$\s*45,00/);
    assert.match(html, /data-pe-previa-total-saldo>R\$\s*65,00/);
    assert.match(html, /incl\. assinatura registrada R\$\s*12,00/);
    assert.match(html, /Saldo atual \(ledger\): R\$\s*65,00/);
    assert.doesNotMatch(html, /<button\b/i, 'prévia não pode introduzir botão novo de escrita');
    assert.doesNotMatch(html, /\bstyle=/i, 'prévia não pode usar style inline (CSP)');
    assert.doesNotMatch(html, /<img\b/i, 'nome do profissional precisa ser escapado');

    // Lotes históricos não devem aparecer na prévia como saldo atual zero.
    const htmlComHistorico = mod.htmlPreviaPeriodo({
      ...dados,
      linhas: [...dados.linhas, { profissional_id: 'historico', nome: 'Inativo', saldo_centavos: '0',
        situacao: 'ACIMA_DO_SALDO', previa_periodo: null }]
    });
    assert.doesNotMatch(htmlComHistorico, /data-pe-previa-prof="historico"/);
    assert.match(htmlComHistorico, /data-pe-previa-prof="p1"/);

    // Controle negativo de indisponibilidade na UI: nunca inventa R$ 0,00.
    const htmlIndisp = mod.htmlPreviaPeriodo({
      ...dados,
      previa_periodo: {
        ...dados.previa_periodo,
        disponivel: false,
        total_movimento_periodo_centavos: null,
        ambiguidades: [{ codigo: 'ENTRADA_SEM_DATA_VALIDA', quantidade: 1, bloqueante: true, mensagem: 'Sem data válida' }]
      },
      linhas: [{
        ...dados.linhas[0],
        previa_periodo: {
          ...dados.linhas[0].previa_periodo,
          disponivel: false,
          movimento_periodo_centavos: null,
          ambiguidades: [{ codigo: 'ENTRADA_SEM_DATA_VALIDA', quantidade: 1, bloqueante: true, mensagem: 'Sem data válida' }]
        }
      }]
    });
    assert.match(htmlIndisp, /data-pe-previa-total-periodo>Indisponível/);
    assert.match(htmlIndisp, /data-pe-previa-disp="0"/);
    assert.match(htmlIndisp, /Prévia indisponível/);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLoc;
  }

  // Contratos estáticos PR6 + SW monotônico preservando #260
  const js = readFileSync(join(ROOT, 'apps/business/js/ui/pagarEquipe.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'apps/business/css/pagar-equipe.css'), 'utf8');
  const appCss = readFileSync(join(ROOT, 'apps/business/css/app.css'), 'utf8');
  const htmlFile = readFileSync(join(ROOT, 'apps/business/index.html'), 'utf8');
  const sw = readFileSync(join(ROOT, 'apps/business/service-worker.js'), 'utf8');
  assert.doesNotMatch(js, /BigInt\([^)]*\)\s*\+|reduce\(/, 'sem soma de valores no navegador (D-137)');
  assert.doesNotMatch(js, /style=|\.style\./, 'sem estilo inline (CSP)');
  assert.doesNotMatch(appCss, /pagar-equipe|\.pe-/, 'estilo da tela fora do app.css');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(-webkit-)?backdrop-filter:none/g, ''), /backdrop-filter/);
  assert.match(htmlFile, /id="pePrevia"/);
  assert.match(js, /'pePrevia',\s*'peExcecoes'/);
  assert.match(sw, /'\.\/fonts\/InterVariable\.woff2'/);
  assert.ok(Number((sw.match(/CACHE_NAME = 'hope-os-shell-v1-(\d+)-/) || [])[1]) >= 166);
});

test('N2-06 leitura idempotente sem mutação e descarte de resposta obsoleta na tela Pagar a equipe', async () => {
  const vm = require('node:vm');
  const ana = 'prof-ana';
  const rows = Object.freeze([
    Object.freeze(mkEntry(ana, 'opening_balance', 2000, '2026-08-20T12:00:00Z', { source_type: 'opening_balance' })),
    Object.freeze(mkEntry(ana, 'partner_quota', 5000, '2026-08-31T01:30:00Z', { source_type: 'comando_item' }))
  ]);
  const r1 = agruparPreviaPeriodoLedger(rows, { ids: [ana], start: '2026-08-30', end: '2026-09-05' });
  const r2 = agruparPreviaPeriodoLedger(rows, { ids: [ana], start: '2026-08-30', end: '2026-09-05' });
  assert.deepEqual(r2.resumo, r1.resumo);
  assert.deepEqual(r2.porProfissional.get(ana), r1.porProfissional.get(ana));

  // Resposta obsoleta em carregarPlano(): primeira resposta lenta (semana cruzando mês 30/08..05/09 na unidade A1)
  // chega após troca de período/unidade para A2 e é descartada sem sobrescrever #pePrevia.
  const dom = new Map();
  const getEl = id => {
    if (!dom.has(id)) {
      const classes = new Set();
      dom.set(id, {
        id, innerHTML: '', textContent: '', className: '', open: false, attrs: {},
        classList: {
          add: c => classes.add(c), remove: c => classes.delete(c),
          toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)), contains: c => classes.has(c)
        },
        setAttribute: (k, v) => { dom.get(id).attrs[k] = String(v); },
        replaceChildren() { dom.get(id).innerHTML = ''; },
        focus() {}, addEventListener() {}
      });
    }
    return dom.get(id);
  };
  const primeira = Promise.withResolvers();
  const segunda = Promise.withResolvers();
  const chamadas = [];
  const state = { session: { user_id: 'u1', empresa_id: 'eA', unidade_id: 'uA1' } };
  const moedaM16 = v => {
    const n = BigInt(v ?? 0);
    const neg = n < 0n ? '-' : '';
    const abs = n < 0n ? -n : n;
    const reais = (abs / 100n).toString();
    const cents = (abs % 100n).toString().padStart(2, '0');
    return `${neg}R$ ${reais},${cents}`;
  };
  const fonte = readFileSync(join(ROOT, 'apps/business/js/ui/pagarEquipe.js'), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
  const ctx = vm.createContext({
    document: { getElementById: getEl },
    window: { addEventListener() {} },
    state,
    stateBus: new EventTarget(),
    sessionPode: () => true,
    onAuthContextChanged: () => {},
    StaleContextError: class extends Error {},
    escapeHtml: s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])),
    todayStr: () => '2026-09-07',
    addDays: (iso, d) => iso,
    startOfWeek: iso => iso,
    createHopeDateCalendar: () => ({ setSelection() {} }),
    moedaM16,
    isOfflineCheckoutBlocked: () => false,
    encodeURIComponent,
    BigInt,
    JSON,
    api: url => {
      chamadas.push(url);
      return chamadas.length === 1 ? primeira.promise : segunda.promise;
    }
  });
  vm.runInContext(fonte, ctx);

  const mkResp = (unidade, inicio, fim, mov, saldo) => ({
    unidade_id: unidade, unidade_nome: unidade, periodo_inicio: inicio, periodo_fim: fim, liberado: false,
    previa_periodo: {
      disponivel: true, base_data: 'created_at', fuso: 'America/Sao_Paulo', somente_leitura: true,
      assinatura_estimada: false, profissionais_com_movimento: 1,
      total_movimento_periodo_centavos: String(mov), total_saldo_atual_centavos: String(saldo), ambiguidades: []
    },
    linhas: [], lote: { total_centavos: '0', quantidade: 0, bloqueios: [] }, historico: []
  });

  vm.runInContext("periodo = { inicio: '2026-08-30', fim: '2026-09-05' };", ctx);
  const p1 = vm.runInContext('carregarPlano()', ctx);
  assert.equal(chamadas.length, 1);
  assert.match(chamadas[0], /inicio=2026-08-30&fim=2026-09-05/);

  // Troca de unidade e período antes da 1ª resposta voltar -> limpa #pePrevia e dispara 2ª consulta.
  state.session = { user_id: 'u1', empresa_id: 'eA', unidade_id: 'uA2' };
  vm.runInContext("periodo = { inicio: '2026-09-06', fim: '2026-09-12' }; invalidarPlano();", ctx);
  const p2 = vm.runInContext('carregarPlano()', ctx);
  assert.equal(chamadas.length, 2);

  segunda.resolve(mkResp('Unidade A2', '2026-09-06', '2026-09-12', 9900, 9900));
  await p2;
  assert.match(getEl('pePrevia').innerHTML, /R\$\s*99,00/);

  // 1ª resposta obsoleta (A1, 4500) chega tarde e precisa ser descartada.
  primeira.resolve(mkResp('Unidade A1', '2026-08-30', '2026-09-05', 4500, 6500));
  await p1;
  assert.match(getEl('pePrevia').innerHTML, /R\$\s*99,00/, 'resposta obsoleta da unidade A1 não sobrescreve A2');
  assert.doesNotMatch(getEl('pePrevia').innerHTML, /R\$\s*45,00/);

  // invalidarPlano() limpa #pePrevia explicitamente.
  vm.runInContext('invalidarPlano()', ctx);
  assert.equal(getEl('pePrevia').innerHTML, '');
});
