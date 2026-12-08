// Folha única do dia (auditoria de Escalas, D-130): funções puras de js/ui/escalasDia.js.
//   E01 estado do dia: padrão da semana, horário especial, fechamento inteiro e parcial, folga (com autoria e
//       intervalo), bloqueio listado à parte (nunca vira horário);
//   E02 a folha só envia o que mudou: nada mexido → nenhum alvo;
//   E03 tipos enviados: desligar → fechamento/ausência; ligar sem mexer nas horas → padrão; horas diferentes →
//       horário; "voltar ao padrão" → padrão; folga preservada (D-046) nunca entra;
//   E04 assinatura iguala datas com o mesmo estado e separa as diferentes; validação de períodos.
// Datas: 2035-05-07 é segunda (1); 2035-05-12 é sábado (6). Valores esperados contados à mão.
const assert = require('assert');
const { resolve } = require('path');
const { pathToFileURL } = require('url');

const tests = [];
const test = (n, f) => tests.push({ n, f });

(async () => {
  const D = await import(pathToFileURL(resolve(__dirname, '../../js/ui/escalasDia.js')));
  const SEG = '2035-05-07'; const TER = '2035-05-08'; const QUA = '2035-05-09'; const SAB = '2035-05-12';
  const sem = (dias, inicio, fim) => dias.map(diaSemana => ({ diaSemana, inicio, fim, aCadaSemanas: 1 }));
  const dados = {
    unidade: { semanal: [...sem([1, 2, 3, 4, 5], '09:00', '19:00'), ...sem([6], '08:00', '12:00'), { diaSemana: 1, inicio: '20:00', fim: '22:00', aCadaSemanas: 2 }] },
    profissionais: [
      { id: 'bia', nome: 'Bia', semanal: sem([1, 2, 3, 4, 5], '10:00', '18:00') },
      { id: 'ana', nome: 'Ana', semanal: [...sem([1, 2, 3, 4, 5], '09:00', '12:00'), ...sem([1, 2, 3, 4, 5], '13:00', '19:00')] },
      { id: 'edu', nome: 'Edu', semanal: sem([2, 3], '09:00', '18:00') }
    ],
    excecoes: [
      { id: 'x1', profissionalId: null, tipo: 'horario', dataInicio: TER, dataFim: TER, inicio: '08:00', fim: '20:00', motivo: 'Mutirão' },
      { id: 'x2', profissionalId: null, tipo: 'fechamento', dataInicio: QUA, dataFim: QUA, inicio: null, fim: null, motivo: 'Feriado' },
      { id: 'x3', profissionalId: null, tipo: 'fechamento', dataInicio: SAB, dataFim: SAB, inicio: '10:00', fim: '11:00', motivo: 'Inventário' },
      { id: 'x4', profissionalId: 'bia', tipo: 'ausencia', dataInicio: '2035-05-06', dataFim: '2035-05-10', motivo: 'Férias', marcadoPeloProfissional: false },
      { id: 'x5', profissionalId: 'edu', tipo: 'ausencia', dataInicio: TER, dataFim: TER, motivo: 'Médico', marcadoPeloProfissional: true },
      { id: 'x6', profissionalId: 'ana', tipo: 'horario', dataInicio: TER, dataFim: TER, inicio: '14:00', fim: '20:00', motivo: null },
      { id: 'x7', profissionalId: 'ana', tipo: 'bloqueio', dataInicio: SEG, dataFim: SEG, inicio: '10:00', fim: '11:00', motivo: 'Dentista' }
    ]
  };

  test('E01 estado do dia: padrão, especial, fechado, fechado em parte, folga, bloqueio à parte', () => {
    const seg = D.estadoDoDia(dados, SEG);
    assert.deepStrictEqual(seg.unidade, { aberta: true, periodos: [{ inicio: '09:00', fim: '19:00' }], origem: 'padrao', motivo: null, padrao: [{ inicio: '09:00', fim: '19:00' }] }, 'semana alternada (a cada 2) não entra no padrão');
    assert.deepStrictEqual(seg.profissionais.map(p => p.nome), ['Ana', 'Bia', 'Edu'], 'em ordem de nome');
    const ana = seg.profissionais[0];
    assert.deepStrictEqual([ana.atende, ana.origem, ana.periodos.length, ana.bloqueios], [true, 'padrao', 2, [{ inicio: '10:00', fim: '11:00' }]], 'bloqueio não tira hora do horário da folha');
    const bia = seg.profissionais[1];
    assert.deepStrictEqual([bia.atende, bia.origem, bia.motivo, bia.preservado, bia.intervalo], [false, 'ausencia', 'Férias', false, true]);
    const edu = seg.profissionais[2];
    assert.deepStrictEqual([edu.atende, edu.origem, edu.periodos], [false, 'padrao', []], 'segunda não é dia do Edu');
    const ter = D.estadoDoDia(dados, TER);
    assert.deepStrictEqual([ter.unidade.aberta, ter.unidade.origem, ter.unidade.periodos, ter.unidade.motivo], [true, 'especial', [{ inicio: '08:00', fim: '20:00' }], 'Mutirão']);
    const tEdu = ter.profissionais.find(p => p.id === 'edu');
    assert.deepStrictEqual([tEdu.atende, tEdu.preservado], [false, true], 'folga marcada pelo Edu fica preservada');
    assert.deepStrictEqual(ter.profissionais.find(p => p.id === 'ana').periodos, [{ inicio: '14:00', fim: '20:00' }]);
    assert.deepStrictEqual([D.estadoDoDia(dados, QUA).unidade.aberta, D.estadoDoDia(dados, QUA).unidade.origem], [false, 'fechada']);
    // Sábado 08–12 menos o trecho fechado 10–11 = 08–10 e 11–12.
    assert.deepStrictEqual(D.estadoDoDia(dados, SAB).unidade.periodos, [{ inicio: '08:00', fim: '10:00' }, { inicio: '11:00', fim: '12:00' }]);
    assert.strictEqual(D.estadoDoDia(dados, '2035-05-13').unidade.aberta, false, 'domingo sem padrão: fechado sem exceção');
  });

  test('E02 nada mexido: nenhum alvo (não cria exceção para quem ficou como estava)', () => {
    const antes = D.estadoDoDia(dados, SEG);
    const rasc = { unidade: { aberta: true, periodos: antes.unidade.periodos, mudou: false }, profissionais: Object.fromEntries(antes.profissionais.map(p => [p.id, { atende: p.atende, periodos: p.periodos, mudou: false }])) };
    assert.deepStrictEqual(D.alvosDaFolha(antes, rasc), []);
  });

  test('E03 tipos: desligar, ligar sem mexer, horas novas, voltar ao padrão; preservado nunca entra', () => {
    const ter = D.estadoDoDia(dados, TER);
    const alvos = D.alvosDaFolha(ter, {
      unidade: { aberta: true, periodos: [{ inicio: '08:00', fim: '20:00' }], mudou: true, voltarPadrao: true },
      profissionais: {
        ana: { atende: true, periodos: [{ inicio: '15:00', fim: '18:00' }, { inicio: '09:00', fim: '12:00' }], mudou: true, editouHoras: true },
        bia: { atende: false, periodos: [], mudou: true },
        edu: { atende: true, periodos: [{ inicio: '09:00', fim: '18:00' }], mudou: true }
      }
    });
    assert.deepStrictEqual(alvos, [
      { profissionalId: null, tipo: 'padrao' },
      { profissionalId: 'ana', tipo: 'horario', periodos: [{ inicio: '09:00', fim: '12:00' }, { inicio: '15:00', fim: '18:00' }] },
      { profissionalId: 'bia', tipo: 'ausencia' }
    ], 'Edu (preservado) não entra; horas em ordem');
    const seg = D.estadoDoDia(dados, SEG);
    assert.deepStrictEqual(D.alvosDaFolha(seg, { unidade: { aberta: false, periodos: [], mudou: true }, profissionais: { bia: { atende: true, periodos: [{ inicio: '10:00', fim: '18:00' }], mudou: true, editouHoras: true } } }),
      [{ profissionalId: null, tipo: 'fechamento' }, { profissionalId: 'bia', tipo: 'padrao' }], 'horas iguais ao padrão = padrão (tira a folga só neste dia)');
    assert.deepStrictEqual(D.alvosDaFolha(seg, { unidade: { aberta: true, periodos: [{ inicio: '09:00', fim: '19:00' }], mudou: true, editouHoras: true } }),
      [{ profissionalId: null, tipo: 'padrao' }]);
  });

  test('E04 assinatura e validação de períodos', () => {
    assert.strictEqual(D.assinatura(D.estadoDoDia(dados, '2035-05-14')), D.assinatura(D.estadoDoDia(dados, '2035-05-21')), 'duas segundas sem exceção: iguais');
    assert.notStrictEqual(D.assinatura(D.estadoDoDia(dados, SEG)), D.assinatura(D.estadoDoDia(dados, '2035-05-14')), 'segunda com férias da Bia ≠ segunda comum');
    assert.strictEqual(D.periodosValidos([{ inicio: '09:00', fim: '12:00' }, { inicio: '13:00', fim: '18:00' }]), null);
    assert.match(D.periodosValidos([]), /ao menos um/);
    assert.match(D.periodosValidos([{ inicio: '12:00', fim: '09:00' }]), /fim depois/);
    assert.match(D.periodosValidos([{ inicio: '09:00', fim: '12:00' }, { inicio: '11:00', fim: '13:00' }]), /sobrepostos/);
  });

  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; console.log(`✓ ${n}`); } catch (err) { console.log(`✗ ${n}\n   ${err.message}`); }
  }
  console.log(`\nEscalas Dia Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
