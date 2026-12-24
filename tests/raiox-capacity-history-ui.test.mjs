// Gate focal TDD — HOPE-RAIOX-CAPACITY-NEXT (UI local somente leitura no Raio-X / folhaAgenda).
// Fixtures sintéticas exclusivas; sem dependências externas, sem rede, sem alterar backend.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  avaliarJanelaCompartilhada,
  montarModeloCapacidadeHistorica,
  renderCapacidadeHistoricaHtml,
  criarControladorCapacidadeHistorica
} from '../apps/business/js/ui/painelCapacidadeHistoricaModel.js';

const FIXTURE_EMPRESA_OK = {
  periodo: { de: '2026-11-01', ate: '2026-11-23' },
  porProfissionalDia: [],
  porDiaSemana: [
    { diaSemana: 1, J: 480, B: 60, D: 420, G: 300, F: 120, R: 120, A: 300, U: 300, S: 0, razoes: { ocupacaoGrade: 300 / 420, folga: 120 / 420, reservavel: 120 / 420, preenchimentoGradePct: 71.4, folgaPct: 28.6, reservavelPct: 28.6 }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } },
    { diaSemana: 2, J: 480, B: 60, D: 420, G: 120, F: 300, R: 270, A: 120, U: 120, S: 0, razoes: { ocupacaoGrade: 120 / 420, folga: 300 / 420, reservavel: 270 / 420, preenchimentoGradePct: 28.6, folgaPct: 71.4, reservavelPct: 64.3 }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } },
    { diaSemana: 0, J: 0, B: 0, D: 0, G: 0, F: 0, R: 0, A: 0, U: 0, S: 0, razoes: { ocupacaoGrade: null, folga: null, reservavel: null, preenchimentoGradePct: null, folgaPct: null, reservavelPct: null }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } }
  ],
  porFaixaHora: [
    { hora: 9, faixa: '09:00-10:00', J: 120, B: 0, D: 120, G: 108, F: 12, R: 0, razoes: { ocupacaoGrade: 0.9, folga: 0.1, reservavel: 0, preenchimentoGradePct: 90, folgaPct: 10, reservavelPct: 0 }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } },
    { hora: 12, faixa: '12:00-13:00', J: 120, B: 120, D: 0, G: 0, F: 0, R: 0, razoes: { ocupacaoGrade: null, folga: null, reservavel: null, preenchimentoGradePct: null, folgaPct: null, reservavelPct: null }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } },
    { hora: 14, faixa: '14:00-15:00', J: 120, B: 0, D: 120, G: 24, F: 96, R: 90, razoes: { ocupacaoGrade: 0.2, folga: 0.8, reservavel: 0.75, preenchimentoGradePct: 20, folgaPct: 80, reservavelPct: 75 }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } }
  ],
  porDiaSemanaFaixaHora: [
    { diaSemana: 1, hora: 9, faixa: '09:00-10:00', J: 60, B: 0, D: 60, G: 54, F: 6, R: 0, razoes: { ocupacaoGrade: 0.9, preenchimentoGradePct: 90 }, diagnostico: { coberturaIncompleta: false } },
    { diaSemana: 1, hora: 12, faixa: '12:00-13:00', J: 60, B: 60, D: 0, G: 0, F: 0, R: 0, razoes: { ocupacaoGrade: null, preenchimentoGradePct: null }, diagnostico: { coberturaIncompleta: false } },
    { diaSemana: 2, hora: 14, faixa: '14:00-15:00', J: 60, B: 0, D: 60, G: 12, F: 48, R: 45, razoes: { ocupacaoGrade: 0.2, preenchimentoGradePct: 20 }, diagnostico: { coberturaIncompleta: false } }
  ],
  totais: {
    J: 960, B: 120, D: 840, G: 420, F: 420, R: 390, A: 420, U: 420, S: 0,
    razoes: { ocupacaoGrade: 0.5, folga: 0.5, reservavel: 390 / 840, preenchimentoGradePct: 50, folgaPct: 50, reservavelPct: 46.4 },
    diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true }
  },
  diagnostico: {
    escopo: 'empresa', escopoUnidade: null, unidadeInferida: false, coberturaIncompleta: false,
    fonteEscala: 'reconstruida', escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false,
    reservavelDisponivel: true, contratoUnidadeConfiavel: null, lacunasContratoUnidade: []
  }
};

const FIXTURE_UNIDADE_LACUNA = {
  periodo: { de: '2026-11-01', ate: '2026-11-23' },
  porProfissionalDia: [],
  porDiaSemana: [
    { diaSemana: 1, J: 0, B: 0, D: 0, G: 0, F: 0, R: 0, razoes: { ocupacaoGrade: null, folga: null, reservavel: null, preenchimentoGradePct: null }, diagnostico: { coberturaIncompleta: true, ausenciaUnidade: true } }
  ],
  porFaixaHora: [],
  porDiaSemanaFaixaHora: [],
  totais: {
    J: 0, B: 0, D: 0, G: 0, F: 0, R: null,
    razoes: { ocupacaoGrade: null, folga: null, reservavel: null, preenchimentoGradePct: null, folgaPct: null, reservavelPct: null },
    diagnostico: { coberturaIncompleta: true, ausenciaUnidade: true, reservavelDisponivel: false }
  },
  diagnostico: {
    escopo: 'unidade', escopoUnidade: 'aaaaaaaa-1111-4111-8111-111111111111', unidadeInferida: false,
    coberturaIncompleta: true, fonteEscala: 'sem_capacidade', escalaEstimada: false,
    ausenciaHora: false, ausenciaUnidade: true, reservavelDisponivel: false,
    contratoUnidadeConfiavel: false,
    lacunasContratoUnidade: ['disponibilidade_eventos_sem_unidade_id', 'comandos_sem_unidade_id', 'regras_escala_sem_unidade_id']
  }
};

function makeFakeDom() {
  const nodes = new Map();
  function makeNode(id) {
    const classes = new Set(id === 'capacidadeHistoricaBloco' ? ['hidden'] : []);
    const attrs = new Map();
    const listeners = new Map();
    return {
      id,
      innerHTML: '',
      textContent: '',
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); },
        toggle(c, force) { if (force === undefined) classes.has(c) ? classes.delete(c) : classes.add(c); else if (force) classes.add(c); else classes.delete(c); }
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      replaceChildren() { this.innerHTML = ''; this.textContent = ''; },
      addEventListener(ev, fn) { listeners.set(ev, fn); },
      dispatch(ev, payload) { listeners.get(ev)?.(payload); }
    };
  }
  return {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode(id));
      return nodes.get(id);
    }
  };
}

test('janela compartilhada respeita limite explícito de 6 meses e rejeita bordas (31/08, 29/02, invertido, futuro)', () => {
  assert.deepEqual(avaliarJanelaCompartilhada('2026-07-01', '2026-12-31', '2026-12-31'), {
    compativel: true, from: '2026-07-01', to: '2026-12-31', motivo: null
  });
  // Clamp de fim de mês (31/08 + 6 meses = 28/02 ano comum; 29/02 ano bissexto)
  assert.equal(avaliarJanelaCompartilhada('2026-08-31', '2027-02-27', '2027-03-01').compativel, true);
  assert.equal(avaliarJanelaCompartilhada('2026-08-31', '2027-02-28', '2027-03-01').compativel, false);
  assert.equal(avaliarJanelaCompartilhada('2023-08-31', '2024-02-28', '2024-03-01').compativel, true);
  assert.equal(avaliarJanelaCompartilhada('2023-08-31', '2024-02-29', '2024-03-01').compativel, false);
  assert.equal(avaliarJanelaCompartilhada('2024-02-29', '2024-08-28', '2024-09-01').compativel, true);
  assert.equal(avaliarJanelaCompartilhada('2024-02-29', '2024-08-29', '2024-09-01').compativel, false);

  const longo = avaliarJanelaCompartilhada('2026-01-01', '2026-07-01', '2026-12-31');
  assert.equal(longo.compativel, false);
  assert.match(longo.motivo, /6 meses/i);

  const futuro = avaliarJanelaCompartilhada('2026-11-01', '2026-11-26', '2026-11-25');
  assert.equal(futuro.compativel, false);
  assert.match(futuro.motivo, /futuro|hoje/i);

  const invertido = avaliarJanelaCompartilhada('2026-11-20', '2026-11-10', '2026-11-25');
  assert.equal(invertido.compativel, false);
  assert.match(invertido.motivo, /invertido/i);

  const invalido = avaliarJanelaCompartilhada('2026-02-29', '2026-03-01', '2026-03-10');
  assert.equal(invalido.compativel, false);
});

test('modelo diferencia ocupado/bloqueado/parcial+bloq/livre/desconhecido e destaca melhores e piores por capacidade observada', () => {
  const m = montarModeloCapacidadeHistorica(FIXTURE_EMPRESA_OK);
  assert.equal(m.desconhecido, false);
  assert.equal(m.destaques.melhorDia.diaSemana, 1);
  assert.equal(m.destaques.piorDia.diaSemana, 2);
  assert.equal(m.destaques.melhorHora.hora, 9);
  assert.equal(m.destaques.piorHora.hora, 14);

  const celBloqueada = m.heatmap.linhas.find(l => l.hora === 12).celulas.find(c => c.diaSemana === 1);
  assert.equal(celBloqueada.estado, 'bloqueado');
  const celDesconhecida = m.heatmap.linhas.find(l => l.hora === 9).celulas.find(c => c.diaSemana === 0);
  assert.equal(celDesconhecida.estado, 'desconhecido');
  assert.equal(celDesconhecida.rotulo, '—');

  const html = renderCapacidadeHistoricaHtml(m);
  assert.match(html, /role="table"/);
  assert.match(html, /Ocupado/);
  assert.match(html, /Bloqueado/);
  assert.match(html, /Livre/);
  assert.match(html, /Desconhecido/);
  assert.match(html, /Seg/);
  assert.match(html, /09:00-10:00/);
  assert.match(html, /14:00-15:00/);
});

test('bloqueio parcial (B > 0 e D > 0 com G = 0) não aparece como puramente livre e traz indicador textual +Bloq.', () => {
  const fixtureBloqParcial = {
    ...FIXTURE_EMPRESA_OK,
    porDiaSemanaFaixaHora: [
      { diaSemana: 3, hora: 11, faixa: '11:00-12:00', J: 60, B: 30, D: 30, G: 0, F: 30, R: 30, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } }
    ]
  };
  const m = montarModeloCapacidadeHistorica(fixtureBloqParcial);
  const cel = m.heatmap.linhas[0].celulas.find(c => c.diaSemana === 3);
  assert.equal(cel.estado, 'parcial');
  assert.equal(cel.comBloqueio, true);
  assert.match(cel.rotulo, /\+Bloq\./);
  const html = renderCapacidadeHistoricaHtml(m);
  assert.match(html, /cap-cell--com-bloqueio/);
  assert.doesNotMatch(html, /cap-cell--livre"[^>]*data-cap-celula="3\|11"/);
});

test('controle negativo: coberturaIncompleta / R===null nunca rotula célula como livre nem elege destaque, e gera alerta visível', () => {
  const fixtureLacuna = {
    periodo: { de: '2026-11-01', ate: '2026-11-23' },
    porProfissionalDia: [],
    porDiaSemana: [
      { diaSemana: 1, J: 480, B: 0, D: 480, G: 240, F: 240, R: 240, razoes: { ocupacaoGrade: 0.5, preenchimentoGradePct: 50 }, diagnostico: { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true } },
      { diaSemana: 2, J: 480, B: 0, D: 480, G: 0, F: 480, R: null, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false } }
    ],
    porFaixaHora: [
      { hora: 10, faixa: '10:00-11:00', J: 60, B: 0, D: 60, G: 0, F: 60, R: null, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false } }
    ],
    porDiaSemanaFaixaHora: [
      { diaSemana: 2, hora: 10, faixa: '10:00-11:00', J: 60, B: 0, D: 60, G: 0, F: 60, R: null, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false } }
    ],
    totais: {
      J: 960, B: 0, D: 960, G: 240, F: 720, R: null,
      razoes: { ocupacaoGrade: 0.25, folga: 0.75, reservavel: null, preenchimentoGradePct: 25, folgaPct: 75, reservavelPct: null },
      diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false }
    },
    diagnostico: {
      escopo: 'empresa', escopoUnidade: null, unidadeInferida: false, coberturaIncompleta: true,
      fonteEscala: 'reconstruida', escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false,
      reservavelDisponivel: false, contratoUnidadeConfiavel: null, lacunasContratoUnidade: [],
      contadores: { agendamentosSemDuracao: 2, servicosSemDuracao: 0, pendenciasVinculo: 0 }
    }
  };
  const m = montarModeloCapacidadeHistorica(fixtureLacuna);
  const cel = m.heatmap.linhas[0].celulas.find(c => c.diaSemana === 2);
  assert.equal(cel.estado, 'desconhecido');
  assert.equal(cel.rotulo, '—');
  assert.match(cel.ariaLabel, /cobertura incompleta/i);
  assert.equal(m.destaques.melhorDia.diaSemana, 1);
  assert.equal(m.destaques.piorDia, null);
  assert.equal(m.destaques.melhorHora, null);
  assert.ok(m.alertas.some(a => a.tipo === 'dados_incompletos'));
  assert.equal(m.totais.livrePct, null);

  const html = renderCapacidadeHistoricaHtml(m);
  assert.match(html, /data-alerta="dados_incompletos"/);
  assert.match(html, /Não presumido livre/);
  assert.doesNotMatch(html, /class="cap-cell cap-cell--livre/);

  // Fallback genérico de alerta quando coberturaIncompleta=true sem contadores específicos
  const semContadores = montarModeloCapacidadeHistorica({
    ...fixtureLacuna,
    diagnostico: { ...fixtureLacuna.diagnostico, contadores: {} }
  });
  assert.ok(semContadores.alertas.some(a => a.tipo === 'cobertura_incompleta'));
});

test('controle negativo: dados desconhecidos / lacuna de unidade mostram Desconhecido e NUNCA sugerem vazio ou 0% livre', () => {
  const m = montarModeloCapacidadeHistorica(FIXTURE_UNIDADE_LACUNA);
  assert.equal(m.desconhecido, true);
  assert.equal(m.destaques.melhorDia, null);
  assert.equal(m.destaques.piorDia, null);
  assert.equal(m.destaques.melhorHora, null);
  assert.equal(m.destaques.piorHora, null);
  assert.ok(m.alertas.length >= 1);

  const html = renderCapacidadeHistoricaHtml(m);
  assert.match(html, /Desconhecido/);
  assert.match(html, /unidade/i);
  assert.doesNotMatch(html, /0% livre|100% livre|horário vazio disponível/i);
});

test('recepção sem painel:financeiro nunca consulta /insights/capacity-history e mantém bloco oculto e vazio', async () => {
  const dom = makeFakeDom();
  let chamadasApi = 0;
  const ctrl = criarControladorCapacidadeHistorica({
    doc: dom,
    podeFinanceiro: () => false,
    obterPeriodo: () => ({ inicio: '2026-11-01', fim: '2026-11-23' }),
    obterHoje: () => '2026-11-25',
    obterEscopo: () => 'u1|recepcao',
    chamarApi: async () => { chamadasApi++; return FIXTURE_EMPRESA_OK; }
  });
  await ctrl.carregar();
  assert.equal(chamadasApi, 0);
  assert.equal(dom.getElementById('capacidadeHistoricaBloco').classList.contains('hidden'), true);
  assert.equal(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, '');
});

test('abort, race de período/escopo e StaleContextError descartam atrasadas, não prendem carregando e erro limpa UI antiga', async () => {
  const dom = makeFakeDom();
  const sinais = [];
  const p1 = Promise.withResolvers();
  const p2 = Promise.withResolvers();
  let periodoAtual = { inicio: '2026-11-01', fim: '2026-11-23' };
  let chamada = 0;
  class FakeStale extends Error {}
  const ctrl = criarControladorCapacidadeHistorica({
    doc: dom,
    podeFinanceiro: () => true,
    obterPeriodo: () => periodoAtual,
    obterHoje: () => '2026-11-25',
    obterEscopo: () => 'emp1|all',
    ehErroContextoAntigo: e => e instanceof FakeStale,
    chamarApi: (url, opts) => {
      chamada++;
      sinais.push(opts.signal);
      if (chamada === 1) return p1.promise;
      if (chamada === 2) return p2.promise;
      if (chamada === 3) return Promise.reject(new Error('Falha de rede'));
      return Promise.reject(new FakeStale('stale'));
    }
  });

  const req1 = ctrl.carregar();
  periodoAtual = { inicio: '2026-10-01', fim: '2026-10-31' };
  const req2 = ctrl.carregar();
  // O primeiro pedido foi abortado assim que o segundo começou.
  assert.equal(sinais[0].aborted, true);
  assert.equal(sinais[1].aborted, false);

  p2.resolve({ ...FIXTURE_EMPRESA_OK, periodo: { de: '2026-10-01', ate: '2026-10-31' } });
  assert.equal(await req2, true);
  assert.match(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, /2026-10-01/);

  // Resposta atrasada do pedido 1 não sobrescreve o pedido 2 e retorna false (não cacheia).
  p1.resolve(FIXTURE_EMPRESA_OK);
  assert.equal(await req1, false);
  assert.match(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, /2026-10-01/);
  assert.doesNotMatch(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, /2026-11-23/);

  // Novo erro descarta UI antiga (zero número antigo da consulta anterior) e exibe estado de erro com .btn.
  assert.equal(await ctrl.carregar(), false);
  const htmlErro = dom.getElementById('capacidadeHistoricaCorpo').innerHTML;
  assert.match(htmlErro, /role="alert"/);
  assert.match(htmlErro, /class="btn btn-secondary cap-retry"/);
  assert.doesNotMatch(htmlErro, /2026-10-01|71,4%|90%/);

  // StaleContextError sem limparPorTrocaContexto limpa aria-busy e DOM e retorna false (não prende carregando nem cacheia ok).
  assert.equal(await ctrl.carregar(), false);
  assert.equal(dom.getElementById('capacidadeHistoricaBloco').getAttribute('aria-busy'), null);
  assert.equal(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, '');

  // Troca de sessão/escopo limpa e oculta tudo imediatamente.
  ctrl.limparPorTrocaContexto();
  assert.equal(dom.getElementById('capacidadeHistoricaBloco').classList.contains('hidden'), true);
  assert.equal(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, '');
});

test('integração estrutural: sem tela/menu novo, dentro de folhaAgenda, painel:periodo, escopo completo e cleanup de abort', () => {
  const html = readFileSync(new URL('../apps/business/index.html', import.meta.url), 'utf8');
  const assets = JSON.parse(readFileSync(new URL('../scripts/public-assets.json', import.meta.url), 'utf8'));
  const sw = readFileSync(new URL('../apps/business/service-worker.js', import.meta.url), 'utf8');
  const appJs = readFileSync(new URL('../apps/business/js/app.js', import.meta.url), 'utf8');
  const wireJs = readFileSync(new URL('../apps/business/js/ui/painelCapacidadeHistorica.js', import.meta.url), 'utf8');
  const apiJs = readFileSync(new URL('../apps/business/js/api.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../apps/business/css/painel-lentes.css', import.meta.url), 'utf8');

  assert.match(html, /id="folhaAgenda"[\s\S]*id="capacidadeHistoricaBloco"/);
  assert.ok(assets.business.includes('js/ui/painelCapacidadeHistoricaModel.js'));
  assert.ok(assets.business.includes('js/ui/painelCapacidadeHistorica.js'));
  assert.match(sw, /js\/ui\/painelCapacidadeHistoricaModel\.js/);
  assert.match(sw, /js\/ui\/painelCapacidadeHistorica\.js/);
  assert.match(appJs, /initPainelCapacidadeHistorica/);
  assert.match(wireJs, /painel:periodo/);
  assert.match(wireJs, /user_id/);
  assert.match(wireJs, /permissoes/);
  assert.match(apiJs, /removeEventListener\('abort', abortMerged\)/);
  assert.doesNotMatch(css, /--surface-2/);
});

test('troca de período com MESMA chave/escopo preserva corpo e dedup sem fetch; chave ou escopo diferente limpa sem fetch com folha fechada', async () => {
  const dom = makeFakeDom();
  let periodoAtual = { inicio: '2026-11-01', fim: '2026-11-23' };
  let escopoAtual = 'u1|emp1|all|admin';
  let pode = true;
  let chamadas = 0;
  let recargas = 0;
  const ctrl = criarControladorCapacidadeHistorica({
    doc: dom,
    podeFinanceiro: () => pode,
    obterPeriodo: () => periodoAtual,
    obterHoje: () => '2026-11-25',
    obterEscopo: () => escopoAtual,
    chamarApi: async url => {
      chamadas++;
      const p = new URLSearchParams(url.split('?')[1]);
      return { ...FIXTURE_EMPRESA_OK, periodo: { de: p.get('from'), ate: p.get('to') } };
    }
  });

  assert.equal(await ctrl.carregar(), true);
  assert.equal(chamadas, 1);
  const htmlInicial = dom.getElementById('capacidadeHistoricaCorpo').innerHTML;
  assert.match(htmlInicial, /2026-11-01 a 2026-11-23/);

  // Folha fechada + toque no MESMO chip de período: preserva DOM renderizado (para reabertura em <30s via cache) e não busca.
  ctrl.aoMudarPeriodo({ folhaAberta: false, recarregar: () => { recargas++; } });
  assert.equal(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, htmlInicial);
  assert.equal(chamadas, 1);
  assert.equal(recargas, 0);

  // Folha aberta + toque no MESMO chip de período: dedup, sem recarga nem fetch duplicado.
  ctrl.aoMudarPeriodo({ folhaAberta: true, recarregar: () => { recargas++; } });
  assert.equal(recargas, 0);
  assert.equal(chamadas, 1);

  // Folha fechada + período DIFERENTE: limpa corpo antigo e NÃO busca enquanto fechado.
  periodoAtual = { inicio: '2026-10-01', fim: '2026-10-31' };
  ctrl.aoMudarPeriodo({ folhaAberta: false, recarregar: () => { recargas++; } });
  assert.equal(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, '');
  assert.equal(chamadas, 1);
  assert.equal(recargas, 0);

  // Carrega novo período e depois muda SOMENTE o escopo/permissão com folha fechada -> limpa.
  assert.equal(await ctrl.carregar(), true);
  assert.match(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, /2026-10-01 a 2026-10-31/);
  escopoAtual = 'u1|emp1|u2|gerente';
  ctrl.aoMudarPeriodo({ folhaAberta: false, recarregar: () => { recargas++; } });
  assert.equal(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, '');

  // Folha aberta + período diferente: dispara recarga.
  periodoAtual = { inicio: '2026-09-01', fim: '2026-09-30' };
  ctrl.aoMudarPeriodo({ folhaAberta: true, recarregar: () => { recargas++; } });
  assert.equal(recargas, 1);

  // Perda de permissão oculta e limpa imediatamente.
  pode = false;
  ctrl.aoMudarPeriodo({ folhaAberta: true, recarregar: () => { recargas++; } });
  assert.equal(dom.getElementById('capacidadeHistoricaBloco').classList.contains('hidden'), true);
  assert.equal(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, '');
});

test('controle negativo: resposta com periodo.de/ate divergente da janela solicitada não renderiza período errado, limpa UI e permite retry', async () => {
  const dom = makeFakeDom();
  let tentativa = 0;
  const ctrl = criarControladorCapacidadeHistorica({
    doc: dom,
    podeFinanceiro: () => true,
    obterPeriodo: () => ({ inicio: '2026-10-01', fim: '2026-10-31' }),
    obterHoje: () => '2026-11-25',
    obterEscopo: () => 'u1|emp1|all|admin',
    chamarApi: async () => {
      tentativa++;
      if (tentativa === 1) {
        // Resposta com período MTD quando pediu outubro (divergente!)
        return { ...FIXTURE_EMPRESA_OK, periodo: { de: '2026-11-01', ate: '2026-11-25' } };
      }
      return { ...FIXTURE_EMPRESA_OK, periodo: { de: '2026-10-01', ate: '2026-10-31' } };
    }
  });

  // Tentativa 1: divergência -> retorna false (não cacheia), mostra role="alert" + retry, NÃO renderiza 2026-11-01.
  assert.equal(await ctrl.carregar(), false);
  const htmlErro = dom.getElementById('capacidadeHistoricaCorpo').innerHTML;
  assert.match(htmlErro, /role="alert"/);
  assert.match(htmlErro, /data-cap-retry/);
  assert.doesNotMatch(htmlErro, /2026-11-01|71,4%/);
  assert.equal(dom.getElementById('capacidadeHistoricaBloco').getAttribute('aria-busy'), null);

  // Tentativa 2 (retry): período bate -> renderiza outubro corretamente.
  assert.equal(await ctrl.carregar(), true);
  assert.match(dom.getElementById('capacidadeHistoricaCorpo').innerHTML, /2026-10-01 a 2026-10-31/);
});
