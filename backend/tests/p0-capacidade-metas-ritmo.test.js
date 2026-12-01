process.env.API_ACCESS_TOKEN ||= 'p0-metas-token';
process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY ||= 'p0-metas';
process.env.APP_TIMEZONE ||= 'America/Sao_Paulo';

// P0 do Blueprint 6.0 (E04 e E07): metas, ritmo, meta acumulada, projeção e normalização do ranking.
// NÃO é um gate de correção: fixa o comportamento ATUAL. [INCONSISTENTE] no nome = o comportamento fixado
// contradiz o Blueprint ou a própria documentação; o relatório p0/capacidade.md explica cada um.
//
// Calendário: novembro/2026 começa num domingo (01/11 dom; 02 seg; 26 qui; 29 dom; 30 seg).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { computeRitmoDia } = require('../src/engines/insights/ritmoDia');
const { computeCockpit } = require('../src/engines/insights/cockpit');
const { financeiroDoIntervalo } = require('../src/engines/insights/metricasPeriodo');
const { computeDesempenho, computeMetas, computeMetaSalao, computeRanking } = require('../src/engines/insights/gamificacao');
const { calcularAlvoTicket, faixaDoTicket } = require('../src/engines/insights/composicaoReceita');

const E = '00000000-0000-4000-8000-0000000000e0';
const HOJE = '2026-11-26';
const aberto = { ativo: true, inicio: '09:00', fim: '18:00' };
const fechado = { ativo: false };
const SEG_A_SAB = { dom: fechado, seg: aberto, ter: aberto, qua: aberto, qui: aberto, sex: aberto, sab: aberto };
const TODOS_OS_DIAS = { ...SEG_A_SAB, dom: aberto };
const meta = (profissional_id, tipo, valor_alvo, mes = '2026-11') => ({ empresa_id: E, profissional_id, mes, tipo, valor_alvo });
const cmd = (id, data, itens, extra = {}) => ({ id, empresa_id: E, data, status: 'fechado', cliente_id: 'k1', itens_liquidos_centavos: itens, receita_empresa_centavos: itens, total_recebido_centavos: itens, taxa_total_centavos: 0, ...extra });
const item = (id, comando_id, tipo, profissional_id, valor, extra = {}) => ({ id, empresa_id: E, comando_id, tipo, profissional_id, valor_liquido_centavos: valor, quantidade: 1, ...extra });
const ritmo = (extra = {}) => computeRitmoDia({ hoje: HOJE, agoraMinuto: 720, empresaId: E, empresa: { horario_por_dia: SEG_A_SAB }, profissionais: [], ...extra });

// ---------------------------------------------------------------------------------------------
// 1. Inventário das metas (migration 011) e o que falta para uma meta do salão
// ---------------------------------------------------------------------------------------------

const PA = 'a0000000-0000-4000-8000-0000000000a1'; // Ana: ativa, metas faturamento 100000 + produtos 20000
const PB = 'a0000000-0000-4000-8000-0000000000a2'; // Bia: ativa, SEM meta, vende 50000
const PC = 'a0000000-0000-4000-8000-0000000000a3'; // Caio: INATIVO, meta faturamento 40000
const PROFS = [
  { id: PA, empresa_id: E, nome: 'Ana', ativo: true, overrides: {}, horario: {} },
  { id: PB, empresa_id: E, nome: 'Bia', ativo: true, overrides: {}, horario: {} },
  { id: PC, empresa_id: E, nome: 'Caio', ativo: false, overrides: {}, horario: {} }
];
const METAS = [meta(PA, 'faturamento', 100000), meta(PA, 'produtos', 20000), meta(PC, 'faturamento', 40000)];
// c1 03/11: Ana serviço 30000 + produto 10000 = 40000.  c2 04/11: Bia serviço 50000.
const COMANDOS = [cmd('c1', '2026-11-03', 40000), cmd('c2', '2026-11-04', 50000)];
const ITENS = [item('i1', 'c1', 'servico', PA, 30000), item('i2', 'c1', 'produto', PA, 10000), item('i3', 'c2', 'servico', PB, 50000)];

test('G01 meta do salão única (D-101): meta-salao, Cockpit e ritmo dão o mesmo percentual no mesmo mês (56,3%)', () => {
  // Meta = faturamento + produtos de TODOS com meta, inclusive o Caio inativo = 100000 + 20000 + 40000 = 160000.
  // Realizado = receita do mês (serviços + produtos, financeiroDoIntervalo) = 90000 → 56,25 → 56,3%.
  const salao = computeMetaSalao({ metas: METAS, comandos: COMANDOS, estornos: [], mes: '2026-11' });
  assert.deepEqual([salao.metaCentavos, salao.realizadoCentavos, salao.percentual, salao.profissionaisComMeta, salao.reconhecida], [160000, 90000, 56.3, 2, false]);
  const cockpit = computeCockpit({ hoje: HOJE, minutoAtual: 720, comandos: COMANDOS, comandoItens: ITENS, metas: METAS, profissionais: PROFS, empresa: { horario_por_dia: SEG_A_SAB } });
  assert.deepEqual([cockpit.faturamento.metaCentavos, cockpit.faturamento.realizadoCentavos, cockpit.faturamento.metaPct], [160000, 90000, 56.3]);
  const r = ritmo({ comandos: COMANDOS, comandoItens: ITENS, metas: METAS, profissionais: PROFS });
  assert.deepEqual([r.salao.meta.metaMesCentavos, r.salao.meta.realizadoAteOntemCentavos + r.salao.meta.feitoHojeCentavos, r.salao.percentualMes], [160000, 90000, 56.3]);
  assert.equal(new Set([salao.percentual, cockpit.faturamento.metaPct, r.salao.percentualMes]).size, 1, 'um percentual só');
  // A lista do ritmo continua individual (só ativos com meta); a meta do salão não é a soma dela.
  assert.deepEqual(r.profissionais.map(p => [p.nome, p.meta.metaMesCentavos]), [['Ana', 120000]]);
  // Controle negativo 1: a definição antiga do meta-salao (só `faturamento`, só ativos, só serviços deles) dava 30%.
  const antiga = computeDesempenho({ comandos: COMANDOS, comandoItens: ITENS, estornos: [], estornoItens: [], profissionais: PROFS, mes: '2026-11' })
    .filter(d => d.profissionalId === PA).reduce((t, d) => t + d.faturamentoCentavos, 0) * 100 / 100000;
  assert.equal(antiga, 30);
  assert.notEqual(antiga, salao.percentual);
  // Controle negativo 2: mudar as metas move as três rotas juntas (sem o Caio: 90000 ÷ 120000 = 75%).
  const semCaio = METAS.filter(m => m.profissional_id !== PC);
  const tres = [computeMetaSalao({ metas: semCaio, comandos: COMANDOS, mes: '2026-11' }).percentual,
    computeCockpit({ hoje: HOJE, minutoAtual: 720, comandos: COMANDOS, comandoItens: ITENS, metas: semCaio, profissionais: PROFS, empresa: { horario_por_dia: SEG_A_SAB } }).faturamento.metaPct,
    ritmo({ comandos: COMANDOS, comandoItens: ITENS, metas: semCaio, profissionais: PROFS }).salao.percentualMes];
  assert.deepEqual(tres, [75, 75, 75]);
});

test('G02 metas individuais (D-101, N-02): `faturamento` mede serviços e `produtos` mede produtos; o produto conta uma vez', () => {
  const desempenho = computeDesempenho({ comandos: COMANDOS, comandoItens: ITENS, estornos: [], estornoItens: [], profissionais: PROFS, mes: '2026-11' });
  const metas = computeMetas({ metas: METAS, desempenho, mes: '2026-11' });
  // Ana: faturamento 30000 ÷ 100000 = 30% (o produto de 10000 NÃO entra); produtos 10000 ÷ 20000 = 50%.
  assert.deepEqual(metas.map(m => [m.nome, m.tipo, m.realizado, m.percentual]), [['Ana', 'faturamento', 30000, 30], ['Ana', 'produtos', 10000, 50]]);
  // No ritmo, a Ana soma as duas metas (120000) contra serviço + produto (40000): cada real conta uma vez.
  const r = ritmo({ comandos: COMANDOS, comandoItens: ITENS, metas: METAS, profissionais: PROFS });
  const ana = r.profissionais[0].meta;
  assert.deepEqual([ana.realizadoAteOntemCentavos, ana.metaMesCentavos], [40000, 120000]);
  assert.equal(metas.reduce((t, m) => t + m.realizado, 0), ana.realizadoAteOntemCentavos, 'serviços + produtos da Ana = realizado do ritmo, sem contar o produto duas vezes');
  // Controle negativo: se `faturamento` incluísse o produto, a Ana somaria 50000 (o produto duas vezes).
  assert.notEqual(metas.find(m => m.tipo === 'faturamento').realizado + 10000 + metas.find(m => m.tipo === 'produtos').realizado, ana.realizadoAteOntemCentavos);
  // A equipe do Cockpit segue a meta individual de faturamento: serviços (30%).
  const cockpit = computeCockpit({ hoje: HOJE, minutoAtual: 720, comandos: COMANDOS, comandoItens: ITENS, metas: METAS, profissionais: PROFS, empresa: { horario_por_dia: SEG_A_SAB } });
  assert.equal(cockpit.equipe.find(e => e.profissionalId === PA).metaPct, 30);
});

test('G03 meta é por profissional e mensal: não há linha de salão, de dia, de ocupação nem escopo; "atendimentos" não entra no ritmo', () => {
  // O ritmo ignora meta de atendimentos; o Cockpit só lê faturamento/produtos para o salão.
  const r = ritmo({ metas: [meta(PA, 'atendimentos', 40)], profissionais: PROFS });
  assert.deepEqual([r.salao.meta, r.salao.motivo, r.profissionais], [null, 'Cadastre a meta do mês', []]);
  // computeMetas descarta meta de profissional que não é ativo ou de tipo desconhecido (o tipo 'salao' não existe).
  const desempenho = computeDesempenho({ comandos: [], comandoItens: [], estornos: [], estornoItens: [], profissionais: PROFS, mes: '2026-11' });
  const lista = computeMetas({ metas: [meta(PA, 'salao', 1), meta(PA, 'ocupacao', 80), meta(PC, 'faturamento', 5), meta(PA, 'faturamento', 10, '2026-10')], desempenho, mes: '2026-11' });
  assert.deepEqual(lista, []);
});

test('G04 [INCONSISTENTE-leve] o ranking e as metas contam itens de comanda não fechada; o ritmo e o Cockpit não', () => {
  // As comandas só nascem fechadas pelo checkout (migration 002), então hoje isso é latente; mas as duas
  // famílias de motores têm filtros diferentes (computeDesempenho não filtra status; isClosedCommand sim).
  const comandos = [cmd('c1', '2026-11-03', 10000), cmd('c2', '2026-11-04', 5000, { status: 'aberta' })];
  const itens = [item('i1', 'c1', 'servico', PA, 10000), item('i2', 'c2', 'servico', PA, 5000)];
  const d = computeDesempenho({ comandos, comandoItens: itens, estornos: [], estornoItens: [], profissionais: PROFS, mes: '2026-11' });
  assert.equal(d.find(x => x.profissionalId === PA).faturamentoCentavos, 15000);
  const r = ritmo({ comandos, comandoItens: itens, metas: [meta(PA, 'faturamento', 100000)], profissionais: PROFS });
  assert.equal(r.profissionais[0].meta.realizadoAteOntemCentavos, 10000);
  assert.equal(financeiroDoIntervalo({ comandos, estornos: [] }, '2026-11-01', HOJE).receita, 10000);
});

// ---------------------------------------------------------------------------------------------
// 2. Ritmo do dia (D-094): meta sem escala, dias restantes, último dia do mês
// ---------------------------------------------------------------------------------------------

test('G05 meta sem escala própria: vale o expediente da unidade e a nota diz; o salão sem profissional ativo também', () => {
  // Sem profissionais ativos: salão pelo expediente (seg–sáb). Dias de 26 a 30/11: 26, 27, 28 e 30 (domingo 29 fechado) = 4.
  // Meta 100000, realizado 0 → ceil(100000 ÷ 4) = 25000.
  const r = ritmo({ metas: [meta(PA, 'faturamento', 100000)] });
  assert.deepEqual([r.salao.fonteDias, r.salao.meta.diasRestantes, r.salao.meta.metaDiaCentavos], ['expediente', 4, 25000]);
  assert.match(r.salao.nota, /Sem escala cadastrada no mês: contados os dias da semana com expediente da unidade\./);
  // Profissional ativo sem horário próprio: mesmo expediente, 4 dias, e a nota do profissional também diz.
  const com = ritmo({ metas: [meta(PA, 'faturamento', 100000)], profissionais: [PROFS[0]] });
  assert.deepEqual([com.profissionais[0].fonteDias, com.profissionais[0].meta.diasRestantes, com.profissionais[0].meta.metaDiaCentavos], ['expediente', 4, 25000]);
  // Controle negativo: com escala própria só na quinta, o profissional tem 1 dia (26/11) e o salão continua com 4 (união).
  const sexta = { ...PROFS[0], horario: { dom: fechado, seg: fechado, ter: fechado, qua: fechado, qui: aberto, sex: fechado, sab: fechado } };
  const propria = ritmo({ metas: [meta(PA, 'faturamento', 100000)], profissionais: [sexta] });
  assert.deepEqual([propria.profissionais[0].fonteDias, propria.profissionais[0].meta.diasRestantes, propria.profissionais[0].meta.metaDiaCentavos], ['escala', 1, 100000]);
});

test('G06 [INCONSISTENTE] unidade sem expediente nenhum: diasRestantes 0 e metaDia 0 com a meta do mês longe de batida', () => {
  // Nenhum dia de trabalho (nem escala, nem expediente) e nada vendido hoje. realizado 0 de 100000.
  const sem = computeRitmoDia({ hoje: HOJE, agoraMinuto: 720, empresaId: E, empresa: {}, profissionais: [PROFS[0]], metas: [meta(PA, 'faturamento', 100000)] });
  const m = sem.salao.meta;
  assert.deepEqual([m.diasRestantes, m.metaDiaCentavos, m.faltaCentavos, m.realizadoAteOntemCentavos, m.metaMesCentavos], [0, 0, 0, 0, 100000]);
  assert.match(sem.salao.nota, /Sem dia de trabalho restante no mês; a meta do dia fica em zero\./);
  assert.ok(m.realizadoAteOntemCentavos < m.metaMesCentavos, 'a meta do dia zerada NÃO significa meta batida');
  // Com uma venda hoje o dia vira dia de trabalho (hoje conta se há movimento) e a meta do dia carrega o mês inteiro.
  const venda = computeRitmoDia({
    hoje: HOJE, agoraMinuto: 720, empresaId: E, empresa: {}, profissionais: [PROFS[0]], metas: [meta(PA, 'faturamento', 100000)],
    comandos: [cmd('c1', HOJE, 5000)], comandoItens: [item('i1', 'c1', 'servico', PA, 5000)]
  });
  assert.deepEqual([venda.salao.meta.diasRestantes, venda.salao.meta.metaDiaCentavos, venda.salao.meta.faltaCentavos], [1, 100000, 95000]);
});

test('G07 [INCONSISTENTE] cada dia de trabalho pesa igual, seja de 60 ou de 540 minutos de escala: a meta do dia ignora a capacidade', () => {
  // Quarta 25/11 e quinta 26/11 são os únicos dias da Ana até o fim do mês. Meta 100000, realizado 0.
  // Cenário 1: quarta 09:00–10:00 (60 min) e quinta 09:00–18:00 (540 min): 600 min. Cenário 2: as duas 09:00–10:00: 120 min.
  const horario = (qua, qui) => ({ dom: fechado, seg: fechado, ter: fechado, qua, qui, sex: fechado, sab: fechado });
  const curto = { ativo: true, inicio: '09:00', fim: '10:00' };
  const dias = h => ritmo({ hoje: '2026-11-25', metas: [meta(PA, 'faturamento', 100000)], profissionais: [{ ...PROFS[0], horario: h }] }).profissionais[0].meta;
  const a = dias(horario(curto, aberto));
  const b = dias(horario(curto, curto));
  assert.deepEqual([a.diasRestantes, a.metaDiaCentavos], [2, 50000]);
  assert.deepEqual([b.diasRestantes, b.metaDiaCentavos], [2, 50000], 'capacidade caiu de 600 para 120 min e a meta do dia é a mesma');
});

test('G08 último dia do mês, mês batido, primeiro dia e virada de ano/ano bissexto', () => {
  const m1 = metas => ({ metas: [meta(PA, 'faturamento', 100000, metas)] });
  // 30/11 (segunda, aberta): 1 dia restante. Realizado até 29/11 = 60000 → falta 40000, meta do dia 40000.
  const ultimo = computeRitmoDia({ hoje: '2026-11-30', agoraMinuto: 720, empresaId: E, empresa: { horario_por_dia: SEG_A_SAB }, profissionais: [], ...m1('2026-11'), comandos: [cmd('c1', '2026-11-10', 60000)] });
  assert.deepEqual([ultimo.salao.meta.diasRestantes, ultimo.salao.meta.realizadoAteOntemCentavos, ultimo.salao.meta.metaDiaCentavos], [1, 60000, 40000]);
  // Mês batido: 0, sem divisão por zero e sem número negativo.
  const batido = computeRitmoDia({ hoje: '2026-11-30', agoraMinuto: 720, empresaId: E, empresa: { horario_por_dia: SEG_A_SAB }, profissionais: [], ...m1('2026-11'), comandos: [cmd('c1', '2026-11-10', 130000)] });
  assert.deepEqual([batido.salao.meta.metaDiaCentavos, batido.salao.meta.faltaCentavos], [0, 0]);
  assert.match(batido.salao.nota, /A meta do mês já foi batida\./);
  // [INCONSISTENTE] 31/05/2026 é domingo (fechado) e é o último dia do mês: sem dia restante, meta do dia 0 com 100000 por fazer.
  const domingo = computeRitmoDia({ hoje: '2026-05-31', agoraMinuto: 720, empresaId: E, empresa: { horario_por_dia: SEG_A_SAB }, profissionais: [], ...m1('2026-05') });
  assert.deepEqual([domingo.salao.meta.diasRestantes, domingo.salao.meta.metaDiaCentavos, domingo.salao.meta.realizadoAteOntemCentavos], [0, 0, 0]);
  // Primeiro dia: "até ontem" é o mês anterior e NÃO conta (vendas de 30/11 não entram na meta de dezembro).
  const primeiro = computeRitmoDia({ hoje: '2026-12-01', agoraMinuto: 720, empresaId: E, empresa: { horario_por_dia: SEG_A_SAB }, profissionais: [], ...m1('2026-12'), comandos: [cmd('c1', '2026-11-30', 99999)] });
  assert.deepEqual([primeiro.salao.meta.realizadoAteOntemCentavos, primeiro.salao.meta.diasRestantes], [0, 27], 'dezembro/2026: 27 dias de trabalho (31 − 4 domingos: 6, 13, 20 e 27)');
  // 31/12 não vaza para janeiro; 28/02/2028 (segunda) conta 28 e 29 (ano bissexto): 2 dias, ceil(100000 ÷ 2) = 50000.
  const fimDoAno = computeRitmoDia({ hoje: '2026-12-31', agoraMinuto: 720, empresaId: E, empresa: { horario_por_dia: SEG_A_SAB }, profissionais: [], ...m1('2026-12') });
  assert.equal(fimDoAno.salao.meta.diasRestantes, 1);
  const bissexto = computeRitmoDia({ hoje: '2028-02-28', agoraMinuto: 720, empresaId: E, empresa: { horario_por_dia: SEG_A_SAB }, profissionais: [], ...m1('2028-02') });
  assert.deepEqual([bissexto.salao.meta.diasRestantes, bissexto.salao.meta.metaDiaCentavos], [2, 50000]);
});

// ---------------------------------------------------------------------------------------------
// 3. Ritmo acumulado, meta acumulada e projeção
// ---------------------------------------------------------------------------------------------

test('G09 realizado acumulado dia a dia SÓ existe como cálculo pontual: a série cai quando há estorno e nenhuma rota a devolve', () => {
  // Dias 2, 3 e 4/11: vendas de 10000 e 5000 e estorno de 4000 (no dia 4). Acumulado: 10000, 15000, 11000 (cai).
  const comandos = [cmd('c1', '2026-11-02', 10000), cmd('c2', '2026-11-03', 5000)];
  const estornos = [{ id: 'e1', comando_id: 'c1', data: '2026-11-04', itens_centavos: 4000, receita_empresa_centavos: 4000, reembolso_centavos: 4000 }];
  const serie = ['2026-11-02', '2026-11-03', '2026-11-04'].map(d => financeiroDoIntervalo({ comandos, estornos }, '2026-11-01', d).receita);
  assert.deepEqual(serie, [10000, 15000, 11000]);
  assert.ok(serie[2] < serie[1], 'o realizado acumulado pode cair por estorno (contrato do Blueprint E04)');
});

test('G10 [INCONSISTENTE] a "meta do dia" de uma data passada depende do cadastro de HOJE: mudar a escala muda a série reconstruída', () => {
  // Meta do mês 250000. Segunda 02/11: vendeu 20000. Reconstrução dia a dia da meta dinâmica (D-094) com a unidade
  // aberta seg–sáb (25 dias de trabalho no mês): 02/11 = 10000; 03/11 = ceil(230000 ÷ 24) = 9584; 04/11 = ceil(230000 ÷ 23) = 10000.
  const base = { agoraMinuto: 1440, empresaId: E, profissionais: [], metas: [meta(PA, 'faturamento', 250000)], comandos: [cmd('c1', '2026-11-02', 20000)] };
  const metaDia = (hoje, horario) => computeRitmoDia({ ...base, hoje, empresa: { horario_por_dia: horario } }).salao.meta.metaDiaCentavos;
  assert.deepEqual(['2026-11-02', '2026-11-03', '2026-11-04'].map(d => metaDia(d, SEG_A_SAB)), [10000, 9584, 10000]);
  // Se hoje a unidade deixou de abrir aos sábados, a MESMA data passada (03/11) passa a ter outra meta: 230000 ÷ 20 = 11500.
  const semSabado = { ...SEG_A_SAB, sab: fechado };
  assert.equal(metaDia('2026-11-03', semSabado), 11500);
});

test('G11 projeção do Cockpit: linear em dias corridos, só a partir do 7º dia, com o dia corrente contado inteiro e sem olhar a escala', () => {
  const dia = n => `2026-11-${String(n).padStart(2, '0')}`;
  const vendas = Array.from({ length: 9 }, (_, i) => cmd('c' + (i + 1), dia(i + 1), 10000));
  const proj = (hoje, comandos, horario) => computeCockpit({ hoje, minutoAtual: 480, comandos, empresa: { horario_por_dia: horario } }).faturamento;
  // Antes do 7º dia: sem projeção, com a nota.
  assert.deepEqual([proj(dia(6), vendas.slice(0, 5), SEG_A_SAB).projecaoCentavos, proj(dia(6), vendas.slice(0, 5), SEG_A_SAB).projecaoNota], [null, 'Projeção a partir do dia 7 (amostra pequena).']);
  // 10/11, 08:00, sem venda hoje: 90000 ÷ 10 dias × 30 = 270000. Até ontem (9 dias) daria 300000: o dia corrente pesa inteiro.
  const f = proj(dia(10), vendas, SEG_A_SAB);
  assert.deepEqual([f.realizadoCentavos, f.projecaoCentavos], [90000, 270000]);
  assert.equal(Math.round(90000 / 9 * 30), 300000);
  assert.equal(f.projecaoNota, 'Ritmo de 10 dia(s) levado aos 30 dias do mês.');
  // A escala não entra: unidade que fecha aos domingos e unidade que abre todos os dias projetam o MESMO valor...
  assert.equal(proj(dia(10), vendas, TODOS_OS_DIAS).projecaoCentavos, 270000);
  // ...mas os dias de trabalho restantes do ritmo mudam (de 10 a 30/11: 21 dias, menos os domingos 15, 22 e 29 = 18).
  const dias = horario => ritmo({ hoje: dia(10), metas: [meta(PA, 'faturamento', 300000)], empresa: { horario_por_dia: horario } }).salao.meta.diasRestantes;
  assert.deepEqual([dias(SEG_A_SAB), dias(TODOS_OS_DIAS)], [18, 21]);
  // Mês passado (?mes=): `hoje` é o último dia e a projeção é o próprio realizado.
  assert.equal(proj('2026-10-31', Array.from({ length: 31 }, (_, i) => cmd('o' + i, `2026-10-${String(i + 1).padStart(2, '0')}`, 1000)), SEG_A_SAB).projecaoCentavos, 31000);
});

// ---------------------------------------------------------------------------------------------
// 4. Normalização do ranking (D-091): escala, complexidade e elegibilidade
// ---------------------------------------------------------------------------------------------

test('G12 [INCONSISTENTE] ranking cego à escala: quem vende mais por hora disponível fica em 2º se vendeu menos no total', () => {
  // A: 400000 em 160 h de escala (2500/h). B: 300000 em 80 h (3750/h). O motor não recebe horas e nem devolve R$/h.
  const linhas = [
    { profissionalId: 'A', nome: 'Ana', atendimentos: 40, faturamentoCentavos: 400000, produtosCentavos: 0, totalCentavos: 400000, ticketMedioCentavos: 10000, minutosDisponiveis: 9600 },
    { profissionalId: 'B', nome: 'Bia', atendimentos: 30, faturamentoCentavos: 300000, produtosCentavos: 0, totalCentavos: 300000, ticketMedioCentavos: 10000, minutosDisponiveis: 4800 }
  ];
  const r = computeRanking({ desempenho: linhas, criterio: 'total' });
  assert.deepEqual(r.map(x => [x.nome, x.posicao, x.percentualDoLider]), [['Ana', 1, 100], ['Bia', 2, 75]]);
  assert.ok(!JSON.stringify(r).includes('minutos'), 'nenhum campo de capacidade na saída');
  assert.ok(300000 / 4800 > 400000 / 9600, 'por minuto de escala a Bia lidera');
});

test('G13 [INCONSISTENTE] complexidade não entra: a mesma receita com 10 atendimentos curtos vence 2 longos pelo desempate', () => {
  const base = { faturamentoCentavos: 100000, produtosCentavos: 0, totalCentavos: 100000, ticketMedioCentavos: 0 };
  const r = computeRanking({ desempenho: [{ profissionalId: 'L', nome: 'Luz', atendimentos: 2, ...base }, { profissionalId: 'C', nome: 'Cris', atendimentos: 10, ...base }] });
  assert.deepEqual(r.map(x => [x.nome, x.posicao]), [['Cris', 1], ['Luz', 2]]);
});

test('G14 elegibilidade só por `ativo`: inativo com venda some do ranking mas segue no faturamento do salão; ativo sem venda aparece com 0', () => {
  const comandos = [cmd('c1', '2026-11-03', 30000), cmd('c2', '2026-11-04', 20000)];
  const itens = [item('i1', 'c1', 'servico', PA, 30000), item('i2', 'c2', 'servico', PC, 20000)];
  const d = computeDesempenho({ comandos, comandoItens: itens, estornos: [], estornoItens: [], profissionais: PROFS, mes: '2026-11' });
  assert.deepEqual(d.map(x => [x.nome, x.totalCentavos]), [['Ana', 30000], ['Bia', 0]], 'Caio (inativo) fora; Bia ativa sem venda entra com 0');
  assert.equal(financeiroDoIntervalo({ comandos, estornos: [] }, '2026-11-01', HOJE).receita, 50000);
  const ranking = computeRanking({ desempenho: d, criterio: 'total' });
  assert.deepEqual(ranking.map(x => [x.nome, x.posicao, x.percentualDoLider]), [['Ana', 1, 100], ['Bia', 2, 0]]);
});

test('G15 [INCONSISTENTE] alvo do ticket (D-091): 1 comanda basta para ser elegível e pode puxar o alvo para cima', () => {
  // Ana: 50 comandas, ticket 8000, total 400000. Bia: 1 comanda de 100000. Só 2 elegíveis: alvo = (8000 + 100000) ÷ 2 = 54000.
  const linhas = [
    { nome: 'Ana', comandas: 50, totalCentavos: 400000, ticketMedioCentavos: 8000 },
    { nome: 'Bia', comandas: 1, totalCentavos: 100000, ticketMedioCentavos: 100000 }
  ];
  const alvo = calcularAlvoTicket(linhas, '2026-10');
  assert.deepEqual([alvo.centavos, alvo.n, alvo.motivo], [54000, 2, null]);
  assert.equal(faixaDoTicket(linhas[0], alvo.centavos).faixa, 'abaixo', 'a profissional com 50 comandas fica "abaixo" por causa de uma venda');
  // Controle negativo: sem a venda isolada (Bia com 0 comanda) falta base e o alvo é nulo, com o motivo.
  const sem = calcularAlvoTicket([linhas[0], { ...linhas[1], comandas: 0 }], '2026-10');
  assert.deepEqual([sem.centavos, sem.n], [null, 1]);
  assert.match(sem.motivo, /Sem base suficiente/);
});

// ---------------------------------------------------------------------------------------------
// 5. Rotas com o banco em memória
// ---------------------------------------------------------------------------------------------

const clock = require('../src/config/clock');
const { env } = require('../src/config/env');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const EH = env.DEFAULT_EMPRESA_ID;
const UNIT = 'f0000000-0000-4000-8000-0000000000d1';
const USER = { admin: 'c0000000-0000-4000-8000-0000000000d1', recep: 'c0000000-0000-4000-8000-0000000000d2', prof: 'c0000000-0000-4000-8000-0000000000d3' };
setIdentityStore(createMemoryIdentityStore({
  app_users: Object.values(USER).map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: EH, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'm1', empresa_id: EH, user_id: USER.admin, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: EH, user_id: USER.recep, role: 'recepcao', status: 'ativo' },
    { id: 'm3', empresa_id: EH, user_id: USER.prof, role: 'profissional', status: 'ativo', profissional_id: PA }
  ],
  membership_units: ['m2', 'm3'].map(membership_id => ({ membership_id, unit_id: UNIT }))
}));
const tokens = { 'p0.admin.s': USER.admin, 'p0.recep.s': USER.recep, 'p0.prof.s': USER.prof };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });
const daEmpresa = x => ({ ...x, empresa_id: EH });
installMemoryBackend(structuredClone({
  empresas: [{ id: EH, nome: 'Salão P0', slot_padrao: 30, horario_por_dia: SEG_A_SAB }],
  profissionais: PROFS.map(daEmpresa), servicos: [], clientes: [], agendamentos: [],
  metas: METAS.map(daEmpresa), comandos: COMANDOS.map(daEmpresa), comando_itens: ITENS.map(daEmpresa),
  comanda_estornos: [], comanda_estorno_itens: [], assinaturas: [], assinatura_planos: [], assinatura_cobrancas: [], lista_espera: []
}));
clock.definirRelogio(() => new Date('2026-11-26T15:00:00Z')); // 12:00 em São Paulo

let base;
function chamar(metodo, rota, token = 'p0.admin.s', corpo) {
  return new Promise((resolve, reject) => {
    const dados = corpo === undefined ? null : JSON.stringify(corpo);
    const req = http.request(base + rota, { method: metodo, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(dados ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(dados) } : {}) } }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    });
    req.on('error', reject);
    if (dados) req.write(dados);
    req.end();
  });
}
const get = (rota, token) => chamar('GET', rota, token);
let server;
test.before(async () => {
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { clock.definirRelogio(); server.close(); });

test('H01 HTTP: /gamificacao/meta-salao, /cockpit e /cockpit/ritmo dão o mesmo percentual da meta do salão (D-101); /metas omite o inativo', async () => {
  const salao = (await get('/api/gamificacao/meta-salao?mes=2026-11')).data.data;
  assert.deepEqual([salao.metaCentavos, salao.realizadoCentavos, salao.percentual], [160000, 90000, 56.3]);
  const cockpit = (await get('/api/cockpit')).data.data;
  assert.deepEqual([cockpit.faturamento.metaCentavos, cockpit.faturamento.realizadoCentavos, cockpit.faturamento.metaPct], [160000, 90000, 56.3]);
  const ritmoSalao = (await get('/api/cockpit/ritmo')).data.data.salao;
  assert.deepEqual([ritmoSalao.meta.metaMesCentavos, ritmoSalao.meta.realizadoAteOntemCentavos, ritmoSalao.percentualMes], [160000, 90000, 56.3]);
  assert.equal(new Set([salao.percentual, cockpit.faturamento.metaPct, ritmoSalao.percentualMes]).size, 1);
  // Metas individuais não mudam (N-02): faturamento = serviços, produtos = produtos; o inativo não aparece.
  const metas = (await get('/api/metas?mes=2026-11')).data.data.metas;
  assert.deepEqual(metas.map(m => [m.nome, m.tipo, m.percentual]), [['Ana', 'faturamento', 30], ['Ana', 'produtos', 50]]);
  // Controle negativo: em outubro não há meta; as rotas não inventam percentual.
  const out = (await get('/api/gamificacao/meta-salao?mes=2026-10')).data.data;
  assert.deepEqual([out.temMetas, out.percentual], [false, null]);
});

test('H02 HTTP: PUT /metas não aceita meta do salão, de ocupação ou sem profissional; mês fechado é recusado (D-103)', async () => {
  const put = corpo => chamar('PUT', '/api/metas', 'p0.admin.s', corpo);
  assert.equal((await put({ mes: '2026-11', tipo: 'faturamento', valorAlvo: 100000 })).status, 404, 'sem profissionalId não há meta do salão');
  assert.equal((await put({ profissionalId: null, mes: '2026-11', tipo: 'faturamento', valorAlvo: 100000 })).status, 404);
  for (const tipo of ['salao', 'ocupacao', 'ocupacao_realizada', 'capacity_yield']) {
    const r = await put({ profissionalId: PA, mes: '2026-11', tipo, valorAlvo: 10 });
    assert.deepEqual([r.status, r.data.error?.code ?? r.data.code], [422, 'INVALID_FIELD'], tipo);
  }
  const campos = await put({ profissionalId: PA, mes: '2026-11', tipo: 'faturamento', valorAlvo: 1, escopo: 'salao' });
  assert.equal(campos.status, 422, 'campo desconhecido');
  // D-103: mês fechado (setembro, com hoje = 26/11) não aceita criar, alterar nem remover; nada é gravado.
  for (const valorAlvo of [70000, null]) {
    const r = await put({ profissionalId: PA, mes: '2026-09', tipo: 'faturamento', valorAlvo });
    assert.deepEqual([r.status, r.data.error?.code ?? r.data.code], [422, 'MES_FECHADO'], String(valorAlvo));
  }
  assert.deepEqual((await get('/api/metas?mes=2026-09')).data.data.metas, [], 'nada gravado em setembro');
  assert.equal((await get('/api/metas?mes=2026-09')).data.data.mesFechado, true);
  // Controle negativo: o mês atual continua editável (a linha muda no lugar).
  // Hoje = 26/11, depois do dia de corte (10): a mudança pede motivo (D-104) e entra no histórico.
  const motivo = 'Teste da caracterização H02';
  const atual = await put({ profissionalId: PA, mes: '2026-11', tipo: 'atendimentos', valorAlvo: 7, motivo });
  const atual2 = await put({ profissionalId: PA, mes: '2026-11', tipo: 'atendimentos', valorAlvo: 9, motivo });
  assert.deepEqual([atual.status, atual2.status, atual2.data.data.alvo, atual.data.data.id === atual2.data.data.id], [201, 200, 9, true]);
  assert.equal((await put({ profissionalId: PA, mes: '2026-11', tipo: 'atendimentos', valorAlvo: null, motivo })).status, 200);
});

test('H03 HTTP ritmo no último dia do mês: 30/11 (futuro) = 1 dia restante, meta do dia = o que falta; sem série; contrato por chaves', async () => {
  const r = await get('/api/cockpit/ritmo?data=2026-11-30');
  assert.equal(r.status, 200);
  const m = r.data.data.salao.meta;
  // Meta 160000, realizado até 29/11 = 90000 → ceil(70000 ÷ 1) = 70000. Dia futuro: nada "feito" nem "na agenda".
  assert.deepEqual([m.diasRestantes, m.metaDiaCentavos, m.feitoHojeCentavos, m.jaNaAgendaCentavos, m.faltaCentavos], [1, 70000, 0, 0, 70000]);
  assert.deepEqual(Object.keys(m).sort(), ['clientesRestantesHoje', 'diasRestantes', 'estimativa', 'faltaCentavos', 'faltaPorClienteCentavos', 'feitoHojeCentavos', 'jaNaAgendaCentavos', 'metaDiaCentavos', 'metaMesCentavos', 'realizadoAteOntemCentavos']);
  // O contrato não traz série diária nem meta acumulada: nenhuma chave com esse sentido, em nenhum nível.
  assert.ok(!/serie|acumul|trajet|diari|projec/i.test(Object.keys(r.data.data).concat(Object.keys(r.data.data.salao), Object.keys(m)).join(' ')));
  assert.equal((await get('/api/cockpit/ritmo?data=2026-11-31')).status, 422);
});

test('H04 HTTP: o Cockpit devolve realizado, meta, projeção e comparação, mas nenhuma série acumulada nem meta acumulada', async () => {
  const f = (await get('/api/cockpit')).data.data.faturamento;
  assert.deepEqual(Object.keys(f).sort(), ['comandas', 'mesmoPeriodoAnteriorCentavos', 'metaCentavos', 'metaPct', 'projecaoCentavos', 'projecaoNota', 'realizadoCentavos', 'variacaoPct']);
  assert.ok(Object.values(f).every(v => !Array.isArray(v)), 'nenhum vetor: não há ponto por dia');
  // 26/11: 90000 ÷ 26 dias × 30 = 103846 (round).
  assert.equal(f.projecaoCentavos, Math.round(90000 / 26 * 30));
});

test('H05 HTTP RBAC e controle negativo: ritmo e meta do salão — recepção 403 no ritmo, profissional lê a meta do salão; sem token 401', async () => {
  assert.equal((await get('/api/cockpit/ritmo', null)).status, 401);
  assert.equal((await get('/api/cockpit/ritmo', 'p0.recep.s')).status, 403);
  assert.equal((await get('/api/cockpit/ritmo', 'p0.prof.s')).status, 403);
  assert.equal((await get('/api/gamificacao/meta-salao?mes=2026-11', 'p0.prof.s')).status, 200);
  assert.equal((await get('/api/gamificacao/meta-salao?mes=2026-11', 'p0.recep.s')).status, 403);
  assert.equal((await chamar('PUT', '/api/metas', 'p0.prof.s', { profissionalId: PA, mes: '2026-11', tipo: 'faturamento', valorAlvo: 1 })).status, 403);
});
