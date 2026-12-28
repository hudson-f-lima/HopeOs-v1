// P0 Blueprint 6.0 (auditoria de acesso, UX existente e inteligência): TESTE DE CARACTERIZAÇÃO.
// Parte A (E03): inventário da UX do Painel feito só pelo código (sem navegador, sem E2E): os 8 cartões e as folhas,
//   fechamento por Esc e toque fora, retorno ao cartão, período compartilhado, carregamento sob demanda, resumo,
//   acessibilidade e redução de movimento, preferência persistida e "última sincronização".
// Parte B (E08): contrato de insight do Blueprint (ID, evidência, recorte, impacto, urgência, confiança, ação,
//   autorização, validade, deduplicação, métrica de sucesso) contra as saídas REAIS dos motores (Cockpit, Oportunidades,
//   quem chamar) e contra os itens de "Precisa de você"; e a prova de que nenhuma ação é executada sozinha.
// Parte C (seções 21/30): varredura de escape e de PII nos templates e logs.
// Nada aqui muda produto. [INCONSISTENTE] = comportamento atual que contradiz o Blueprint ou é ambíguo.
//
// Rodar: node --test backend/tests/p0-acesso-ux-insights.test.js
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-p0-acesso-ux';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { computeCockpit } = require('../src/engines/insights/cockpit');
const { computeOportunidadesHoje } = require('../src/engines/insights/oportunidades');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { RetentionService } = require('../src/services/RetentionService');

const RAIZ = path.resolve(__dirname, '..', '..');
const ler = rel => fs.readFileSync(path.join(RAIZ, rel), 'utf8');
const existe = rel => fs.existsSync(path.join(RAIZ, rel));
const clonar = x => JSON.parse(JSON.stringify(x));

const INDEX = ler('index.html');
const BENTO = ler('js/ui/painelBento.js');
const UTILS = ler('js/utils.js');
const PERIODO_PAINEL = ler('js/ui/painelPeriodo.js');
const SOB_DEMANDA = ler('js/ui/painelSobDemanda.js');
const RESUMO = ler('js/ui/painelResumo.js');
const PRECISA = ler('js/ui/painelPrecisa.js');
const DASHBOARD = ler('js/ui/dashboard.js');
const COCKPIT_UI = ler('js/ui/cockpit.js');
const CSS = ler('css/app.css');

const ARQUIVOS_PAINEL = ['js/ui/painelBento.js', 'js/ui/painelComposicao.js', 'js/ui/painelPeriodo.js', 'js/ui/painelPrecisa.js', 'js/ui/painelResumo.js',
  'js/ui/painelRitmo.js', 'js/ui/painelSobDemanda.js', 'js/ui/dashboard.js', 'js/ui/cockpit.js', 'js/ui/ganhos.js', 'js/ui/ganhosLinhas.js'];

// ================================================================ A. UX existente (E03)

// Os 8 cartões, na ordem da grade (Blueprint E03: Precisa de você, Dinheiro, Caixa de hoje, Agenda, Clientes, Equipe,
// Comandas e estornos, Simulador).
const CARTOES = [
  ['bentoPrecisa', 'folhaPrecisa', 'Precisa de você'],
  ['bentoDinheiro', 'folhaDinheiro', 'Dinheiro'],
  ['bentoCaixa', 'folhaCaixa', 'Caixa de hoje'],
  ['bentoAgenda', 'folhaAgenda', 'Agenda'],
  ['bentoClientes', 'folhaClientes', 'Clientes'],
  ['bentoEquipe', 'folhaEquipe', 'Equipe'],
  ['bentoComandas', 'folhaComandas', 'Comandas e estornos'],
  ['bentoSimulador', 'folhaSimulador', 'Simulador']
];

// Confere um HTML de Painel contra o contrato dos cartões e das folhas; devolve a lista de problemas.
function problemasDosCartoes(html) {
  const erros = [];
  const botoes = [...html.matchAll(/<button type="button" class="bento-card[^"]*" id="(bento\w+)" data-folha="(folha\w+)" aria-haspopup="dialog" aria-controls="(folha\w+)">\s*<span class="bento-titulo">([^<]+)/g)]
    .map(m => [m[1], m[2], m[4].trim(), m[3]]);
  if (JSON.stringify(botoes.map(b => b.slice(0, 3))) !== JSON.stringify(CARTOES)) erros.push(`cartões: ${JSON.stringify(botoes.map(b => b.slice(0, 3)))}`);
  for (const b of botoes) if (b[1] !== b[3]) erros.push(`${b[0]}: aria-controls ${b[3]} ≠ data-folha ${b[1]}`);
  for (const [, folha] of CARTOES) {
    const m = new RegExp(`<div class="sheet-backdrop hidden painel-folha" id="${folha}">\\s*<div class="sheet-box painel-folha-box" role="dialog" aria-modal="true" aria-labelledby="(\\w+)">`).exec(html);
    if (!m) { erros.push(`${folha}: sem folha role=dialog aria-modal`); continue; }
    const depois = html.slice(m.index, m.index + 900);
    if (!new RegExp(`<h2[^>]*id="${m[1]}"[^>]*tabindex="-1"`).test(depois)) erros.push(`${folha}: título sem id/tabindex=-1 (foco ao abrir)`);
    if (!/data-fechar-folha aria-label="Fechar [^"]+"/.test(depois)) erros.push(`${folha}: sem botão × com aria-label`);
  }
  return erros;
}

test('U01 os 8 cartões e as 8 folhas: ordem, ligação botão→folha, role=dialog, aria-modal, título focável e × com rótulo (existente; E2E painel-bento.e2e.js)', () => {
  assert.deepStrictEqual(problemasDosCartoes(INDEX), []);
  // O mapa do JS é o mesmo do HTML (folha → cartão).
  const mapa = [...BENTO.matchAll(/(folha\w+): '(bento\w+)'/g)].map(m => [m[2], m[1]]);
  assert.deepStrictEqual(mapa, CARTOES.map(c => [c[0], c[1]]));
  assert.ok(existe('backend/tests/e2e/painel-bento.e2e.js'), 'o comportamento de abrir/fechar é provado no E2E, não neste teste offline');
});

test('U01b controle negativo: o mesmo conferidor acusa um HTML com a folha sem aria-modal, sem rótulo do × e com um cartão a menos', () => {
  const quebrado = INDEX.replace('id="folhaClientes">\n  <div class="sheet-box painel-folha-box" role="dialog" aria-modal="true"', 'id="folhaClientes">\n  <div class="sheet-box painel-folha-box" role="dialog"')
    .replace('data-fechar-folha aria-label="Fechar Equipe"', 'data-fechar-folha')
    .replace(/<button type="button" class="bento-card bento-estimativa hidden" id="bentoSimulador"/, '<button type="button" class="bento-card bento-estimativa hidden" id="bentoSimuladorX"');
  const erros = problemasDosCartoes(quebrado);
  assert.ok(erros.length >= 2, erros.join(' | '));
  assert.ok(erros.some(e => e.startsWith('cartões:')));
  assert.ok(erros.some(e => e.startsWith('folhaClientes')));
});

// Prova estática de que o código de cada comportamento existe; o comportamento em si é do E2E.
const COMPORTAMENTOS = {
  'Esc fecha só a camada de cima': [UTILS, /ev\.key !== 'Escape'[\s\S]{0,200}overlayDoTopo\(\)[\s\S]{0,120}classList\.add\('hidden'\)/],
  'toque fora da caixa fecha a folha': [BENTO, /ev\.target === folha \|\| ev\.target\.closest\('\[data-fechar-folha\]'\)\) fecharFolhas\(\)/],
  '× fecha a folha': [BENTO, /closest\('\[data-fechar-folha\]'\)/],
  'o foco volta ao cartão que abriu a folha': [BENTO, /retorno = ativo && ativo\.classList && ativo\.classList\.contains\('bento-card'\)[\s\S]{0,200}: cartao;[\s\S]*alvo\.focus\(\{ preventScroll: true \}\)/],
  'o resto do app fica inerte enquanto a folha está aberta': [BENTO, /el\('appRoot'\)\.inert = true/],
  'Tab fica preso dentro da folha de cima': [BENTO, /function prenderFoco[\s\S]{0,260}FOLHAS\.includes\(topo\.id\)/],
  'trocar de folha mantém o retorno ao primeiro cartão': [BENTO, /if \(!algumaAberta\(\)\) \{[\s\S]{0,260}retorno = /],
  'fechar ao trocar de aba não devolve o foco': [BENTO, /semFoco = !devolverFoco/],
  'o cartão some quando o papel não pode ver o conteúdo': [BENTO, /return false; \/\/ papel sem acesso/]
};
test('U02 fechamento por Esc e toque fora, retorno ao cartão, foco preso e papel sem acesso: o código existe (provado só no E2E); controle negativo: o mesmo teste falha em código sem o trecho', () => {
  for (const [nome, [texto, re]] of Object.entries(COMPORTAMENTOS)) {
    assert.ok(re.test(texto), `trecho ausente: ${nome}`);
    assert.ok(!re.test(texto.replace(re, '')), `controle negativo falhou: ${nome}`);
  }
  const e2e = ler('backend/tests/e2e/painel-bento.e2e.js');
  assert.ok(/press\('Escape'\)/.test(e2e) && /Esc fecha e o foco volta ao cartão/.test(e2e), 'o E2E prova Esc + retorno do foco');
});

test('U03 cada cartão de gestão só aparece com painel:financeiro e as rotas que o alimentam exigem a mesma permissão no servidor (UI e servidor coerentes)', () => {
  assert.ok(/bentoDinheiro: financeiro,\s*bentoEquipe: financeiro,\s*bentoSimulador: financeiro,\s*bentoCaixa: visivel\('cardCaixa'\),\s*bentoComandas: visivel\('cardComandasEstorno'\)/.test(BENTO));
  assert.ok(/const financeiro = sessionPode\('painel:financeiro'\)/.test(BENTO));
  const rotas = ler('docs/ROTAS.md');
  const perm = rota => { const m = new RegExp('\\| GET \\| `/api' + rota.replace(/[/]/g, '\\/') + '` \\| `([^`]+)`').exec(rotas); return m && m[1]; };
  for (const [arq, rota, esperado] of [
    ['js/ui/cockpit.js', '/cockpit', 'painel:financeiro'], ['js/ui/painelComposicao.js', '/cockpit/composicao', 'painel:financeiro'],
    ['js/ui/painelRitmo.js', '/cockpit/ritmo', 'painel:financeiro'], ['js/ui/painelResumo.js', '/painel/resumo', 'painel:operacional'],
    ['js/ui/painelPrecisa.js', '/insights/oportunidades', 'painel:operacional']
  ]) {
    assert.ok(ler(arq).includes(`'${rota}`), `${arq} chama ${rota}`);
    assert.strictEqual(perm(rota), esperado, `docs/ROTAS.md: ${rota}`);
  }
  // As telas de gestão não chamam a rota sem conferir a permissão (a rota nem é pedida pelo papel sem acesso).
  for (const arq of ['js/ui/cockpit.js', 'js/ui/painelComposicao.js', 'js/ui/painelRitmo.js']) assert.ok(/sessionPode\('painel:financeiro'\)/.test(ler(arq)), arq);
  // Controle negativo: uma rota que NÃO é do Painel não está nessa tabela de permissões do Painel.
  assert.strictEqual(perm('/clientes'), 'clientes:ver');
});

test('U04 período compartilhado: o seletor único (passado, até 92 dias) escopa só 5 dos 8 cartões; Caixa e Agenda têm período próprio; o Simulador não tem selo de escopo', () => {
  const escopo = Object.fromEntries([...PERIODO_PAINEL.matchAll(/^\s+(bento\w+): '(hoje|mensal)'/gm)].map(m => [m[1], m[2]]));
  assert.deepStrictEqual(escopo, { bentoPrecisa: 'hoje', bentoDinheiro: 'mensal', bentoClientes: 'hoje', bentoEquipe: 'mensal', bentoComandas: 'hoje' });
  assert.ok(!('bentoCaixa' in escopo) && !('bentoAgenda' in escopo) && !('bentoSimulador' in escopo));
  assert.ok(/presets: PAINEL_PRESETS, initialPreset: 'month_to_date'/.test(PERIODO_PAINEL) && /maxRangeDays: MAX_RANGE_DAYS/.test(PERIODO_PAINEL));
  assert.ok(/export const PAINEL_PRESETS = \['today', 'yesterday', 'week_to_date', 'month_to_date', 'last_month', 'last_90_days', 'custom'\]/.test(ler('js/ui/components/dateCalendar.js')));
  assert.ok(/export const MAX_RANGE_DAYS = 92/.test(ler('js/calendar-grid.js')));
  // Evento único que os dependentes ouvem.
  assert.ok(/new CustomEvent\('painel:periodo'/.test(PERIODO_PAINEL));
  // Quem ouve a troca de período: Cockpit (mês), Painel (ocupação) e o detalhe sob demanda; a composição segue o Cockpit (cockpit:dados).
  for (const arq of ['js/ui/cockpit.js', 'js/ui/dashboard.js', 'js/ui/painelSobDemanda.js']) assert.ok(ler(arq).includes("'painel:periodo'"), `${arq} ouve painel:periodo`);
  assert.ok(/stateBus\.addEventListener\('cockpit:dados'/.test(ler('js/ui/painelComposicao.js')) && /mesDoPainel\(\)/.test(ler('js/ui/painelComposicao.js')));
  // Outra pessoa no mesmo aparelho volta ao período padrão.
  assert.ok(/state\.session === sessaoDoPeriodo/.test(PERIODO_PAINEL));
});

test('U05 carregamento sob demanda: a abertura busca só Agenda (ocupação) e Clientes (resumo); margem, recebíveis, cota-parte, repasses e piloto só quando a folha abre; erro não fica guardado', () => {
  assert.ok(/await Promise\.allSettled\(\[\s*loadOccupancy\(from, to\),\s*loadRetention\(resumo && resumo\.retencao\)\s*\]\)/.test(DASHBOARD));
  const detalhes = [...DASHBOARD.matchAll(/registrarDetalhe\('(\w+)', \{ folhas: \['(folha\w+)'\]/g)].map(m => [m[1], m[2]]);
  assert.deepStrictEqual(detalhes, [['margem', 'folhaDinheiro'], ['recebiveis', 'folhaDinheiro'], ['cotaParte', 'folhaDinheiro'], ['repasses', 'folhaDinheiro'], ['piloto', 'folhaClientes']]);
  assert.ok(/estado = ok === false \? 'erro' : 'ok'/.test(SOB_DEMANDA) && /atual\.estado !== 'erro'/.test(SOB_DEMANDA), 'erro não é guardado');
  assert.ok(/guardados\.clear\(\)/.test(SOB_DEMANDA), 'recarregar o Painel descarta o guardado');
  assert.ok(/stateBus\.addEventListener\('painel:folha'/.test(SOB_DEMANDA));
  // A chave do guardado carrega a sessão (outra pessoa não herda o detalhe) e o período/mês quando dependem deles.
  assert.ok(/atual\.sessao === state\.session/.test(SOB_DEMANDA));
});

test('U06 resumo do Painel: uma chamada GET /painel/resumo alimenta Clientes e Precisa de você; cada parte falha sem derrubar a outra', () => {
  assert.deepStrictEqual([...RESUMO.matchAll(/api\('([^']+)'/g)].map(m => m[1]), ['/painel/resumo']);
  assert.ok(/retencao: parte\('retencao'\), oportunidades: parte\('oportunidades'\)/.test(RESUMO));
  assert.ok(/pedirResumoDoPainel\(\)/.test(DASHBOARD) && /atualizarOportunidades\(atual, resumo && resumo\.oportunidades\)/.test(DASHBOARD));
  // Sem o resumo (fonte nula) o fallback é a rota própria, de mesma permissão.
  assert.ok(/await \(fonte \|\| api\('\/insights\/oportunidades'\)\)/.test(PRECISA));
});

test('U07 acessibilidade e redução de movimento: animações das folhas e cartões desligam com prefers-reduced-motion; o nível do alerta tem texto (cor não é o único sinal); a estimativa é rotulada', () => {
  assert.ok(/@media \(prefers-reduced-motion:reduce\)\{\.painel-folha:not\(\.hidden\) \.painel-folha-box\{animation:none;\}\.bento-card\{transition:none;\}\.bento-card:active\{transform:none;\}\}/.test(CSS));
  assert.ok(/ROTULO_NIVEL = \{ alta: 'Urgente', media: 'Importante', info: 'Para saber' \}/.test(PRECISA));
  assert.ok(/<span class="precisa-nivel">\$\{rotuloNivel\}<\/span>/.test(PRECISA));
  assert.ok(/id="bentoSimulador"[\s\S]{0,260}<span class="bento-selo">estimativa<\/span>/.test(INDEX));
  assert.ok(/id="folhaSimuladorTitulo"[^>]*>Simulador <span class="bento-selo">estimativa<\/span>/.test(INDEX));
  // Os cartões são <button> (foco e Enter/Espaço nativos); as barras decorativas do cartão Agenda saem da árvore de acessibilidade.
  assert.ok(/id="bentoAgendaDias" aria-hidden="true"/.test(INDEX));
  // M24 anuncia as atualizações do rendimento. As faces legadas ainda mudam sem anúncio.
  const painel = INDEX.slice(INDEX.indexOf('id="tab-dashboard"'), INDEX.indexOf('id="tab-', INDEX.indexOf('id="tab-dashboard"') + 10));
  let facesLegadas = painel;
  for (const id of ['painelDecisaoRendimento', 'desempenhoDecisaoRendimento']) {
    const cardRendimento = new RegExp('<section id="' + id + '"[^>]*aria-live="polite"[^>]*></section>');
    assert.ok(cardRendimento.test(painel), id + ' deve anunciar atualizações de rendimento');
    facesLegadas = facesLegadas.replace(cardRendimento, '');
  }
  assert.ok(!/aria-live/.test(facesLegadas), 'ATUAL: as faces legadas dos cartões não têm aria-live');
  // O JS do Painel não anima nada por conta própria (sem behavior:smooth), então o CSS cobre a redução de movimento.
  for (const arq of ARQUIVOS_PAINEL) assert.ok(!/behavior:\s*'smooth'/.test(ler(arq)), arq);
});

test('U08 preferência do Painel (D-109, opção A): fixar, esconder e voltar ao padrão, guardadas no aparelho por pessoa e salão; "Precisa de você" nunca some', () => {
  const chaves = new Set();
  const varrer = dir => {
    for (const f of fs.readdirSync(path.join(RAIZ, dir), { withFileTypes: true })) {
      const rel = `${dir}/${f.name}`;
      if (f.isDirectory()) { if (f.name !== 'vendor') varrer(rel); continue; }
      if (!f.name.endsWith('.js')) continue;
      const t = ler(rel);
      for (const m of t.matchAll(/localStorage\.(?:get|set)Item\(\s*(['"`][^'"`]+['"`]|\w+)/g)) chaves.add(`${rel} ${m[1]}`);
    }
  };
  varrer('js');
  const arquivos = [...chaves].map(c => c.split(' ')[0]).filter((v, i, a) => a.indexOf(v) === i).sort();
  // D-109: entrou js/ui/painelPreferencias.js; nada vai ao servidor (opção A do dono).
  // D-118: entraram js/cliente-auth.js e js/cliente-carteira.js (App Cliente, chaves isoladas hopeos.cliente.*).
  // P1 (M28): entrou js/ui/painelBento.js, que guarda só o nome da lente (hope.painel.lente), sem dado do salão; a
  // permissão é conferida de novo a cada uso (lente Financeiro sem painel:financeiro volta para Hoje).
  assert.deepStrictEqual(arquivos, ['js/cliente-auth.js', 'js/cliente-carteira.js', 'js/push-cliente.js', 'js/tema-inicial.js', 'js/ui/agenda.js', 'js/ui/dashboard.js', 'js/ui/desempenho.js', 'js/ui/onlineNovos.js', 'js/ui/painelBento.js', 'js/ui/painelPreferencias.js', 'js/ui/tema.js']);
  const pref = ler('js/ui/painelPreferencias.js');
  assert.ok(/hopeos\.painel\.preferencias\.v1:\$\{s\.empresa_id \|\| ''\}:\$\{s\.user_id\}/.test(pref), 'chave por salão e pessoa');
  assert.ok(/const SEMPRE = 'bentoPrecisa'/.test(pref) && /ocultos\.filter\(id => id !== SEMPRE\)/.test(pref), '"Precisa de você" nunca entra nos escondidos');
  assert.ok(!/\bapi\(/.test(pref), 'nenhuma chamada ao servidor');
  // Controle negativo: a ordem com preferências põe o Precisa primeiro mesmo se alguém tentar fixar outro antes.
  assert.ok(/return \[SEMPRE\]\.filter/.test(pref));
});

test('U09 [INCONSISTENTE] "última sincronização": o selo legado não cobre todos os dados; prévia M28.2 trata offline separadamente; o service worker nunca guarda /api', () => {
  assert.ok(/<span class="badge" id="dashUpdatedAt"><\/span>/.test(INDEX), 'o selo não tem texto de rótulo (só a hora)');
  assert.ok(/state\.insights\.updatedAt = new Date\(\)\.toLocaleTimeString\('pt-BR'\);\s*setText\('dashUpdatedAt', state\.insights\.updatedAt\)/.test(DASHBOARD));
  // O carimbo é posto depois de ocupação + retenção, e só aí; nada a ver com Cockpit, composição, ritmo, caixa.
  const carimbos = ARQUIVOS_PAINEL.filter(a => /updatedAt|dashUpdatedAt/.test(ler(a)));
  assert.deepStrictEqual(carimbos, ['js/ui/dashboard.js']);
  // A prévia opt-in agora invalida valores em offline, sem atribuir a última leitura a toda a empresa.
  const offline = ARQUIVOS_PAINEL.filter(arq => /navigator\.onLine|addEventListener\('(offline|online)'/.test(ler(arq)));
  assert.deepStrictEqual(offline, ['js/ui/painelBento.js']);
  assert.ok(/raioAntesOffline/.test(ler('js/ui/painelBento.js')), 'prévia não restaura leitura anterior à reconexão');
  assert.ok(/navigator\.onLine/.test(ler('js/ui/desempenhoSalao.js')), 'controle: o detector acha o único uso existente');
  // O service worker guarda só o app shell: offline não há dado nenhum a mostrar, então "última sincronização" teria de ser do servidor.
  const sw = ler('service-worker.js');
  assert.ok(/Nunca cacheia \/api\/\*/.test(sw) && sw.includes('if (/\\/api(?:\\/|$)/.test(url.pathname) ||'), 'o perímetro exclui /api e /api/ antes de qualquer cache');
  // Nenhuma resposta dos motores carrega instante de cálculo (o servidor só devolve "hoje" ou o mês).
  const c = computeCockpit(ENTRADA_COCKPIT());
  assert.ok(!Object.keys(c).some(k => /gerado|calculado|atualizado|updated|sync/i.test(k)));
});

// ================================================================ B. Inteligência (E08)

function ENTRADA_COCKPIT() {
  const aberto = { ativo: true, inicio: '09:00', fim: '18:00' };
  const fechado = { ativo: false };
  const E = 'e1';
  const cmd = (id, cliente_id, data) => ({ id, empresa_id: E, cliente_id, data, status: 'fechado', itens_liquidos_centavos: 6000, receita_empresa_centavos: 6000, total_recebido_centavos: 6000, taxa_total_centavos: 0 });
  const falta = (id, data) => ({ id, empresa_id: E, cliente_id: 'c1', profissional_id: 'p1', data, horario: '10:00:00', duracao_min: 30, status: 'no_show' });
  return clonar({
    hoje: '2026-11-26', minutoAtual: 720,
    empresa: { id: E, slot_padrao: 30, horario_por_dia: { dom: fechado, seg: aberto, ter: aberto, qua: aberto, qui: aberto, sex: aberto, sab: aberto } },
    profissionais: [{ id: 'p1', empresa_id: E, nome: 'Ana', ativo: true, horario: {} }],
    clientes: [{ id: 'c1', nome: 'Rita' }, { id: 'c2', nome: 'Sol' }],
    // Rita e Sol: 2 comandas cada nos últimos 30 dias, sem assinatura → 2 avulsos frequentes; plano mais barato 9000/mês → 2 × 9000 = 18000.
    comandos: [cmd('k1', 'c1', '2026-11-10'), cmd('k2', 'c1', '2026-11-20'), cmd('k3', 'c2', '2026-11-12'), cmd('k4', 'c2', '2026-11-22')],
    // Duas faltas nos últimos 30 dias → alerta "faltas" (nível info, abaixo de 5).
    agendamentos: [falta('a1', '2026-11-10'), falta('a2', '2026-11-12')],
    planos: [{ id: 'pl1', nome: 'Mensal', preco_centavos: 9000, periodicidade: 'mensal', arquivado_em: null, disponivel_venda: true }],
    assinaturas: [], cobrancas: [], metas: [], listaEspera: [], comandoItens: [], estornos: [], estornoItens: []
  });
}

// Contrato de insight do Blueprint E08 e as chaves ESTRUTURADAS que o implementariam hoje (texto livre não conta).
const CONTRATO = {
  id: ['id'],
  evidencia: ['evidencia'],
  recorte: ['recorte', 'janela', 'periodo'],
  impacto: ['impacto', 'impactoCentavos', 'precoAtualCentavos', 'valor180dCentavos', 'somaEstimadaCentavos'],
  urgencia: ['urgencia', 'nivel', 'risco', 'prioridade'],
  confianca: ['confianca', 'confidence', 'origemIntervalo', 'base'],
  acao: ['acao', 'botao'],
  autorizacao: ['autorizacao', 'permissao'],
  validade: ['validade', 'validoAte', 'expiraEm'],
  deduplicacao: ['deduplicacao', 'tema', 'dedupKey', 'chaveDedup'],
  metricaSucesso: ['metricaSucesso', 'sucesso']
};
const cobertura = chaves => Object.fromEntries(Object.entries(CONTRATO).map(([campo, cands]) => [campo, cands.filter(c => chaves.includes(c))]));
const presentes = chaves => Object.entries(cobertura(chaves)).filter(([, v]) => v.length).map(([k]) => k);

const cockpit = computeCockpit(ENTRADA_COCKPIT());
const alerta = id => cockpit.alertas.find(a => a.id === id);

test('U10 Cockpit: alertas pela regra (fixture à mão) e, desde a D-108, o contrato único com os 11 campos em chaves estruturadas', () => {
  // 2 faltas em 30 dias → "faltas" (info, impacto null por falta de receita/min); 2 avulsos → 18000; gargalo da tarde de segunda sem agenda.
  assert.deepStrictEqual(cockpit.alertas.map(a => [a.id, a.nivel]), [['gargalo_ocupacao', 'alta'], ['avulsos_frequentes', 'media'], ['faltas', 'info']]);
  assert.strictEqual(alerta('avulsos_frequentes').impactoCentavos, 18000);
  assert.strictEqual(alerta('faltas').impactoCentavos, null, 'sem base de receita por minuto o impacto é nulo, nunca inventado');
  // Os alertas antigos continuam (a tela e os E2E os leem) e ganharam tema e evidência estruturada.
  assert.ok(cockpit.alertas.every(a => a.tema && Array.isArray(a.evidencia) && a.evidencia.every(e => typeof e.numero === 'number')));
  // Contrato (D-108): um insight por alerta, todos os 11 campos presentes.
  assert.strictEqual(cockpit.insights.length, cockpit.alertas.length);
  for (const i of cockpit.insights) {
    assert.deepStrictEqual(presentes(Object.keys(i)), Object.keys(CONTRATO), i.id);
    assert.ok(/@\d{4}-\d{2}-\d{2}$/.test(i.id), 'id da ocorrência carrega o dia');
    assert.deepStrictEqual([i.autorizacao.executaSozinho, i.autorizacao.exigeConfirmacao], [false, true]);
    assert.ok(i.recorte.de && i.recorte.ate && i.validade.ate && i.metricaSucesso.descricao && ['alta', 'media', 'baixa'].includes(i.confianca.nivel));
  }
  const faltas = cockpit.insights.find(i => i.tipo === 'faltas');
  assert.deepStrictEqual([faltas.impacto.centavos, Boolean(faltas.impacto.motivo)], [null, true], 'sem base: impacto nulo com motivo');
});

test('U11 Cockpit: a ação do alerta é só navegação (destino + parâmetros de tela); nenhuma ação sensível nasce de um alerta', () => {
  assert.deepStrictEqual(alerta('gargalo_ocupacao').acao, { rotulo: 'Ver horários livres', destino: 'agenda', dow: 1, data: '2026-11-30' });
  assert.deepStrictEqual(alerta('avulsos_frequentes').acao, { rotulo: 'Ver planos e assinantes', destino: 'assinaturas' });
  assert.deepStrictEqual(alerta('faltas').acao, { rotulo: 'Regras da agenda', destino: 'regras' });
  const destinos = new Set(['agenda', 'assinaturas', 'escalas', 'regras', 'financeiro', 'caixa']);
  assert.ok(cockpit.alertas.every(a => destinos.has(a.acao.destino)));
  // O executor da tela (cockpit.js) só navega e abre folha: nenhum api(... method) dentro dele.
  const executar = /async function executar\(acao\) \{[\s\S]*?\n\}/.exec(COCKPIT_UI)[0];
  assert.ok(!/method:/.test(executar) && !/fetch\(/.test(executar));
  assert.deepStrictEqual([...executar.matchAll(/acao\.destino === '(\w+)'/g)].map(m => m[1]), ['agenda', 'assinaturas', 'escalas', 'regras', 'financeiro', 'caixa']);
});

// Fixture de Oportunidades e quem chamar pelo serviço (banco em memória), hoje = 2026-11-26.
const EP = 'f8000000-0000-4000-8000-0000000000e1';
const HOJE = '2026-11-26';
const cm = (id, cli, data) => ({ id, empresa_id: EP, cliente_id: cli, data, hora: '10:00:00', status: 'fechado', total_recebido_centavos: 10000 });
async function retencaoEOportunidades() {
  installMemoryBackend(clonar({
    empresas: [{ id: EP }],
    clientes: [{ id: 'k-ana', empresa_id: EP, nome: 'Ana', whatsapp: '11900000001' }, { id: 'k-carla', empresa_id: EP, nome: 'Carla', whatsapp: '11900000002' }],
    profissionais: [{ id: 'k-paula', empresa_id: EP, nome: 'Paula' }],
    produtos: [{ id: 'k-sh', empresa_id: EP, nome: 'Shampoo', ativo: true, preco_venda_centavos: 8000 }],
    // Ana: 3 compras de shampoo a cada 30 dias (01/08, 31/08, 30/09), última há 57 dias, horário hoje → recompra vencida.
    // Carla: 4 visitas semanais em setembro, última há 65 dias, sem horário → quem chamar / sem horário.
    comandos: [cm('r1', 'k-ana', '2026-08-01'), cm('r2', 'k-ana', '2026-08-31'), cm('r3', 'k-ana', '2026-09-30'),
      cm('r4', 'k-carla', '2026-09-01'), cm('r5', 'k-carla', '2026-09-08'), cm('r6', 'k-carla', '2026-09-15'), cm('r7', 'k-carla', '2026-09-22')],
    comando_itens: ['r1', 'r2', 'r3'].map((c, i) => ({ id: `i${i}`, empresa_id: EP, comando_id: c, tipo: 'produto', produto_id: 'k-sh', quantidade: 1 })),
    comanda_estorno_itens: [],
    agendamentos: [{ id: 'ag1', empresa_id: EP, cliente_id: 'k-ana', profissional_id: 'k-paula', data: HOJE, horario: '09:00:00', status: 'agendado' }]
  }));
  const svc = new RetentionService(EP);
  return {
    retencao: await svc.loadRetentionInsights({ financeiro: true, contato: true, hoje: HOJE }),
    oport: await svc.loadOportunidadesHoje({ financeiro: true, contato: true, hoje: HOJE }),
    oportOperacional: await svc.loadOportunidadesHoje({ financeiro: false, contato: false, hoje: HOJE })
  };
}

test('U12 Oportunidades: os itens antigos ficam iguais e, desde a D-108, vêm também no contrato único (11 campos); o valor só com financeiro', async () => {
  const { retencao, oport, oportOperacional } = await retencaoEOportunidades();
  const recompra = oport.recompra[0];
  const sem = oport.semHorario[0];
  const quem = retencao.quemChamar[0];
  // Números à mão: Ana 57 dias desde 30/09 (≥ intervalo 30); Carla 65 dias desde 22/09, intervalo 7, atraso 58.
  assert.deepStrictEqual([recompra.clienteNome, recompra.diasDesdeUltimaCompra, recompra.intervaloDias, recompra.origemIntervalo, recompra.precoAtualCentavos], ['Ana', 57, 30, 'cliente', 8000]);
  assert.deepStrictEqual([sem.nome, sem.diasDesdeUltima, sem.intervaloMedianoDias, sem.risco], ['Carla', 65, 7, 'critico']);
  assert.deepStrictEqual(Object.keys(recompra).sort(), ['clienteId', 'clienteNome', 'diasDesdeUltimaCompra', 'horario', 'intervaloDias', 'origemIntervalo', 'precoAtualCentavos', 'produtoId', 'produtoNome', 'profissionalId', 'profissionalNome']);
  assert.deepStrictEqual(Object.keys(sem).sort(), ['clienteId', 'diasDesdeUltima', 'intervaloMedianoDias', 'nome', 'prioridade', 'risco', 'valor180dCentavos', 'whatsapp']);
  assert.deepStrictEqual(Object.keys(quem).sort(), Object.keys(sem).sort(), 'o "sem horário" é o mesmo registro do "quem chamar"');
  // Contrato: o que existe hoje é só impacto (financeiro) e urgência (risco/prioridade) no "quem chamar"; a recompra só tem
  // impacto e uma sobra de confiança (origemIntervalo: intervalo do cliente ou do salão).
  assert.deepStrictEqual(presentes(Object.keys(recompra)), ['impacto', 'confianca']);
  assert.deepStrictEqual(presentes(Object.keys(sem)), ['impacto', 'urgencia']);
  // Sem financeiro o impacto some: o item fica sem NENHUM dos campos de prioridade de valor (só risco).
  assert.deepStrictEqual(presentes(Object.keys(oportOperacional.recompra[0])), ['confianca']);
  assert.deepStrictEqual(presentes(Object.keys(oportOperacional.semHorario[0])), ['urgencia']);
  for (const item of [recompra, sem, quem]) for (const campo of ['id', 'evidencia', 'recorte', 'acao', 'autorizacao', 'validade', 'deduplicacao', 'metricaSucesso']) assert.ok(!(campo in item), campo);
  // O recorte é o dia de hoje do envelope; a janela de 365 dias das compras não vai ao cliente. A "validade" é implícita (só hoje).
  assert.ok(oport.hoje === HOJE && !('janelaDias' in oport));
  // Avisos honestos do que já existe: soma estimada rotulada como estimativa, só com financeiro.
  assert.deepStrictEqual([oport.somaEstimadaCentavos, oport.estimativa], [8000, true]);
  assert.ok(!('somaEstimadaCentavos' in oportOperacional) && !('estimativa' in oportOperacional));
  // Contrato (D-108): um insight por oportunidade, com os 11 campos; sem financeiro, nenhuma chave de valor.
  for (const i of oport.insights) assert.deepStrictEqual(presentes(Object.keys(i)), Object.keys(CONTRATO), i.id);
  assert.deepStrictEqual(oport.insights.find(i => i.tipo === 'recompra').impacto.centavos, 8000);
  assert.ok(!/centavos/i.test(JSON.stringify(oportOperacional.insights)), 'sem financeiro, sem valor no contrato');
  assert.deepStrictEqual(oport.insights.find(i => i.tipo === 'recompra').confianca.nivel, 'alta', 'intervalo do próprio cliente');
  // Controle negativo: o motor puro, sem dados, não inventa item nem número.
  assert.deepStrictEqual(computeOportunidadesHoje({ hoje: HOJE, financeiro: true }), { hoje: HOJE, recompra: [], semHorario: [], insights: [], somaEstimadaCentavos: 0, estimativa: true });
});

test('U13 "Precisa de você": itens do Painel têm id, título, meta e botão; o tema dos alertas vem do servidor (D-108) e a lista com os itens do Painel ainda é unida no cliente', () => {
  const itens = [...DASHBOARD.matchAll(/itens\.push\(\{([\s\S]*?)\}\);/g)].map(m => [...m[1].matchAll(/(\w+):/g)].map(k => k[1]));
  assert.deepStrictEqual(itens.map(k => k.filter(x => ['id', 'titulo', 'meta', 'botao', 'tab', 'folha', 'foco'].includes(x))), [
    ['id', 'titulo', 'meta', 'botao', 'folha'], ['id', 'titulo', 'meta', 'botao', 'tab'], ['id', 'titulo', 'meta', 'botao', 'folha', 'foco']
  ]);
  // Contrato: id e ação; nível vem de um mapa FIXO no cliente (NIVEL_DO_PAINEL), sem impacto (null) nem evidência estruturada.
  assert.ok(/NIVEL_DO_PAINEL = \{ caixa: 'media', confirmar: 'media', chamar: 'info' \}/.test(PRECISA));
  assert.ok(/nivel: NIVEL_DO_PAINEL\[p\.id\] \|\| 'info', impactoCentavos: null/.test(PRECISA));
  // Deduplicação por tema, no cliente: o mapa de temas e o desempate (maior nível; herda o impacto).
  assert.deepStrictEqual([...PRECISA.matchAll(/^\s+(\w+): '(\w+)',?$/gm)].map(m => [m[1], m[2]]).filter(([k]) => ['gargalo_ocupacao', 'avulsos_frequentes', 'assinantes_atrasados', 'taxas_subiram', 'faltas'].includes(k)),
    [['gargalo_ocupacao', 'agenda_lotada'], ['avulsos_frequentes', 'planos_conversao'], ['assinantes_atrasados', 'assinantes_atrasados'], ['taxas_subiram', 'taxas'], ['faltas', 'faltas']]);
  assert.ok(/if \(!fica\.impactoCentavos && outro\.impactoCentavos\) fica\.impactoCentavos = outro\.impactoCentavos/.test(PRECISA));
  assert.ok(/rank\(a\.nivel\) - rank\(b\.nivel\) \|\| \(b\.impactoCentavos \|\| 0\) - \(a\.impactoCentavos \|\| 0\) \|\| a\.ordem - b\.ordem/.test(PRECISA));
  // Hoje a dedupe de "chamar" some quando as Oportunidades trazem os mesmos clientes; o servidor mostra o mesmo cliente nos dois lugares.
  assert.ok(/itens = itens\.filter\(i => i\.tema !== 'chamar'\)/.test(PRECISA));
  // Alertas críticos (nível alta) não dependem de intenção: não há intenção no código (ver U08); a ordem é nível > impacto > chegada.
  assert.ok(/const NIVEIS = \['alta', 'media', 'info'\]/.test(PRECISA));
  // D-108: o tema do alerta vem do servidor (a.tema); o mapa do cliente fica só de reserva para servidor antigo.
  assert.ok(/tema: a\.tema \|\| temaDoAlerta\(a\.id\)/.test(PRECISA));
  // O nível de um alerta desconhecido cai em "info" (nunca vira classe CSS arbitrária).
  assert.ok(/nivel: NIVEIS\.includes\(a\.nivel\) \? a\.nivel : 'info'/.test(PRECISA));
});

test('U14 simulador: só multiplica as bases do servidor por 3 controles de 0–100%, rotulado como estimativa; sem base o controle desliga; não grava nada, não tem confiança nem sensibilidade', () => {
  assert.deepStrictEqual(Object.keys(cockpit.simulador).sort(), ['avulsosFrequentes', 'minutosFalta30d', 'minutosOciosos28d', 'planoMaisBaratoMensalCentavos', 'receitaPorMinutoCentavos']);
  assert.deepStrictEqual([cockpit.simulador.avulsosFrequentes, cockpit.simulador.planoMaisBaratoMensalCentavos, cockpit.simulador.minutosFalta30d, cockpit.simulador.receitaPorMinutoCentavos], [2, 9000, 60, null]);
  const simular = /function simular\(\) \{[\s\S]*?\n\}/.exec(COCKPIT_UI)[0];
  assert.ok(!/api\(|fetch\(|localStorage|method:/.test(simular), 'o simulador é só conta na tela, sem persistência nem chamada');
  assert.ok(/const disponivel = Number\.isSafeInteger\(centavos\) && centavos >= 0/.test(simular) && /el\(id\)\.disabled = !disponivel/.test(simular), 'sem base ou centavos inválidos o controle desliga');
  assert.ok(/'Receita recorrente bruta estimada de '/.test(simular), 'o texto diz "bruta estimada"');
  // 3 cenários fixos, sem faixa de confiança nem intervalo.
  assert.deepStrictEqual([...simular.matchAll(/\['(ckSim\w+)'/g)].map(m => m[1]), ['ckSimConverter', 'ckSimPreencher', 'ckSimFaltas']);
  assert.ok(!/confian|intervalo de|cenário otimista|pessimista/i.test(simular));
  // Conta à mão do cenário "converter": 2 avulsos × 50% × 9000 = 9000.
  assert.strictEqual(cockpit.simulador.avulsosFrequentes * 0.5 * cockpit.simulador.planoMaisBaratoMensalCentavos, 9000);
});

// Nenhum arquivo do Painel chama uma rota que grava; o detector é provado em arquivo que grava.
const GRAVA = /method:\s*['"](POST|PUT|PATCH|DELETE)['"]|fetch\(/;
test('U15 nenhuma ação sai sozinha: o Painel e os insights só leem (rotas GET; sem POST/PUT/PATCH/DELETE nos arquivos de tela); o WhatsApp abre por clique do usuário; os lembretes automáticos não vêm de insight', () => {
  for (const arq of ['js/ui/painelBento.js', 'js/ui/painelComposicao.js', 'js/ui/painelPeriodo.js', 'js/ui/painelPrecisa.js', 'js/ui/painelResumo.js', 'js/ui/painelRitmo.js', 'js/ui/painelSobDemanda.js', 'js/ui/cockpit.js', 'js/ui/dashboard.js']) {
    assert.ok(!GRAVA.test(ler(arq)), `${arq} grava`);
  }
  assert.ok(GRAVA.test(ler('js/ui/caixa.js')), 'controle negativo: o detector acha o POST do caixa');
  // Servidor: nenhuma rota de escrita sob /insights, /painel, /cockpit ou /dashboard.
  const fontes = ['index.js', 'cockpit.js'].map(f => ler(`backend/src/routes/${f}`)).join('\n');
  assert.deepStrictEqual([...fontes.matchAll(/router\.(post|put|patch|delete)\('\/(insights|painel|cockpit|dashboard)/g)], []);
  assert.ok(/router\.post\('\/comandas\/:id\/estorno'/.test(fontes), 'controle negativo: o detector acha uma rota de escrita fora desses prefixos');
  // O WhatsApp é um link para o usuário clicar (nova aba, sem opener); nada envia mensagem.
  assert.ok(/<a class="oport-wa" href="\$\{href\}" target="_blank" rel="noopener noreferrer"/.test(PRECISA));
  // Os lembretes automáticos (agendador de push) não importam nenhum motor de insight.
  for (const f of ['agendador.js', 'ServicoLembretes.js', 'lembretes.js', 'canais.js']) assert.ok(!/insights|RetentionService|oportunidades|cockpit/i.test(ler(`backend/src/notifications/${f}`)), f);
  assert.ok(/executar\(\{ canais, env/.test(ler('backend/src/notifications/agendador.js')), 'controle: o agendador existe e dispara por tempo, não por insight');
});

// ================================================================ C. Governança (seções 21 e 30)

// A varredura RT-13 (backend/tests/redteam-gate.test.js) reconhece, desde a D-100, titulo, porque, botao, quem, rotulo,
// detalhe e erro além dos campos de cadastro. Esta varredura própria continua valendo como segunda barreira (ela também
// pega message e whatsapp e olha só os arquivos do Painel).
const RT13_FONTE = fs.readFileSync(path.join(__dirname, 'redteam-gate.test.js'), 'utf8');
// Texto do servidor que os templates do Painel interpolam e que o RT-13 não reconhece pelo nome.
const TEXTO_DO_SERVIDOR = /\b(titulo|porque|botao|rotulo|quem|detalhe|erro|message|whatsapp)\b/;
function varrerSemEscape(texto) {
  const achados = [];
  const escapados = new Set([...texto.matchAll(/const (\w+) = [^\n]*escapeHtml\(/g)].map(m => m[1]));
  texto.split('\n').forEach((linha, i) => {
    if (!/<|innerHTML/.test(linha)) return;
    for (const m of linha.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
      const expr = m[1].trim();
      if (!TEXTO_DO_SERVIDOR.test(expr) || /escapeHtml\(|waLink\(|encodeURIComponent/.test(expr)) continue;
      const identificadores = expr.match(/[A-Za-z_]\w*/g) || [];
      if (identificadores.every(id => escapados.has(id) || !TEXTO_DO_SERVIDOR.test(id))) continue;
      achados.push(`${i + 1}: ${linha.trim().slice(0, 100)}`);
    }
  });
  return achados;
}

test('U16 escape nos templates do Painel: a varredura estendida (titulo, porque, botao, rotulo, quem, detalhe, erro, WhatsApp) não acha texto do servidor sem escapeHtml, e o RT-13 passou a reconhecer esses campos (D-100)', () => {
  for (const arq of ARQUIVOS_PAINEL) assert.deepStrictEqual(varrerSemEscape(ler(arq)), [], arq);
  // O RT-13 (D-100) lista os campos que antes eram ponto cego.
  const lista = RT13_FONTE.match(/^const CAMPO_LIVRE = (.*);$/m);
  assert.ok(lista, 'o RT-13 declara CAMPO_LIVRE');
  for (const campo of ['titulo', 'porque', 'botao', 'quem', 'rotulo', 'detalhe', 'erro']) assert.ok(lista[1].includes(campo), `RT-13 deve reconhecer ${campo}`);
  // Controle negativo 1: uma linha nova e insegura, com campo de texto do servidor, é pega por esta varredura (uma ocorrência por interpolação).
  const insegura = 'el.innerHTML = `<h4>${a.titulo}</h4><p>${a.porque}</p>`;';
  assert.strictEqual(varrerSemEscape(insegura).length, 2, "uma ocorrência por interpolação (titulo e porque)");
  // Controle negativo 2: a mesma linha escapada, ou com o valor pré-escapado, passa.
  assert.deepStrictEqual(varrerSemEscape('el.innerHTML = `<h4>${escapeHtml(a.titulo)}</h4>`;'), []);
  assert.deepStrictEqual(varrerSemEscape('const titulo = escapeHtml(a.titulo);\nel.innerHTML = `<h4>${titulo}</h4>`;'), []);
  // Os dados do servidor com classe CSS ou atributo são validados contra lista fechada (nível) ou são numéricos.
  assert.ok(/class="precisa-item precisa-nivel-\$\{i\.nivel\}"/.test(PRECISA) && /nivel: NIVEIS\.includes\(a\.nivel\)/.test(PRECISA));
  assert.ok(/data-impacto="\$\{i\.impactoCentavos \|\| 0\}"/.test(PRECISA) && /impactoCentavos: ehNumero\(a\.impactoCentavos\)/.test(PRECISA));
  // O link do WhatsApp sai só de dígitos + texto codificado, e o href final ainda é escapado.
  assert.ok(/const href = digitos\.length >= 8 \? escapeHtml\(waLink\(c\.whatsapp, MENSAGEM_WHATSAPP\(c\.nome\)\)\) : ''/.test(PRECISA));
});

test('U17 PII em logs do servidor: nenhum console.* das rotas e serviços do Painel interpola nome, WhatsApp, e-mail ou corpo da requisição; o objeto de erro não vai inteiro ao log (D-100; ver M13 no teste da matriz)', () => {
  const dirs = ['backend/src/routes', 'backend/src/services', 'backend/src/middleware', 'backend/src/engines', 'backend/src/repositories'];
  const suspeitos = [];
  const varrer = dir => {
    for (const f of fs.readdirSync(path.join(RAIZ, dir), { withFileTypes: true })) {
      const rel = `${dir}/${f.name}`;
      if (f.isDirectory()) { varrer(rel); continue; }
      if (!f.name.endsWith('.js')) continue;
      ler(rel).split('\n').forEach((linha, i) => {
        if (/console\.(log|warn|error|info)\(/.test(linha) && /(whatsapp|telefone|\.nome|cliente_nome|\bemail\b|req\.body|req\.query|\.cpf|\.cnpj)/i.test(linha)) suspeitos.push(`${rel}:${i + 1}: ${linha.trim().slice(0, 120)}`);
      });
    }
  };
  dirs.forEach(varrer);
  assert.deepStrictEqual(suspeitos, []);
  // Controle negativo: o mesmo detector acha uma linha de log com PII.
  const falsa = "console.error('falha', req.body.whatsapp);";
  assert.ok(/console\.(log|warn|error|info)\(/.test(falsa) && /(whatsapp|req\.body)/i.test(falsa));
  // O log HTTP não grava query nem corpo (RT-10 prova); o console de erro 5xx grava o erro inteiro (ver M13).
  assert.ok(/morgan\.token\('url', req => \(req\.originalUrl \|\| req\.url\)\.split\('\?'\)\[0\]\)/.test(ler('backend/src/app.js')));
  const appJs = ler('backend/src/app.js');
  assert.ok(/resumoErroParaLog\(err\)/.test(appJs), 'D-100: o erro 5xx entra no log só pelo resumo (código, nome e pilha)');
  assert.ok(!/console\.error\([^\n]*,\s*err\)/.test(appJs + ler('backend/src/routes/index.js')), 'D-100: nenhum console.error recebe o objeto de erro inteiro (app.js e routes/index.js)');
  // Controle negativo: o detector acha a forma antiga.
  assert.ok(/console\.error\([^\n]*,\s*err\)/.test('console.error(`[500] req=1 GET /x`, err);'));
});
