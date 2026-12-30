import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lerNovosAgendamentos } from '../apps/business/js/ui/retornoCliente.js';

const etapa = {servicoId:'corte',profissionalId:'ana',inicio:'09:00',duracaoMin:45};
const linha = {id:'novo',cliente_id:null,servico_id:'corte',profissional_id:'ana',horario:'09:00:00',duracao_min:45,status:'agendado'};
test('reconciliação nunca confirma ID preexistente ou duração divergente', () => {
  assert.equal(lerNovosAgendamentos([linha],null,[etapa],['novo']),false);
  assert.equal(lerNovosAgendamentos([{...linha,duracao_min:30}],null,[etapa],[]),null);
  assert.equal(lerNovosAgendamentos([linha],null,[etapa],null),false);
  assert.equal(lerNovosAgendamentos([linha],null,[etapa],[]),true);
});
test('grupo exige etapas novas de um mesmo grupo, sem reaproveitar registros distintos', () => {
  const outra = {...etapa,servicoId:'barba',inicio:'09:45',duracaoMin:30};
  const b = {...linha,id:'b',servico_id:'barba',horario:'09:45:00',duracao_min:30,grupo_id:'g'};
  assert.equal(lerNovosAgendamentos([{...linha,grupo_id:'outro'},b],null,[etapa,outra],[]),null);
  assert.equal(lerNovosAgendamentos([{...linha,grupo_id:'g'},b],null,[etapa,outra],[]),true);
  assert.equal(lerNovosAgendamentos([{...linha,grupo_id:'g'},b],null,[etapa,outra],['b']),null);
});

test('POST e reconciliação conservam a duração escolhida antes de consultar IDs', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const fonte = readFileSync(new URL('../apps/business/js/ui/agenda.js', import.meta.url), 'utf8');
  const funcao = fonte.slice(fonte.indexOf('export function exigirMesmaAbertura('), fonte.indexOf('function openActionSheet('));
  const state = { agAbertura: { mesmoAcesso: () => true }, agDuracaoEscolhida:45 };
  let pedido, duvida;
  const chamar = runInNewContext(funcao.replace('export ', '') + '\ncriarAgendamento', {
    document: { getElementById: () => ({ classList: { contains: () => false } }) },
    state, clearBanner: () => {}, decidirEspera: async () => ({ ok:true }),
    duracaoNovoAgendamento: () => state.agDuracaoEscolhida,
    idsAntesDoAgendamento: async () => { state.agDuracaoEscolhida = 60; return []; },
    api: async (_, opcoes) => { pedido = opcoes.body; throw new Error('resposta perdida'); },
    StaleContextError: class extends Error {},
    CustomEvent: class { constructor(tipo, opcoes) { this.detail = opcoes.detail; } },
    stateBus: { dispatchEvent: ev => { duvida = ev.detail; } },
  });
  await chamar(null, 'corte', 'ana', '2026-12-30', '09:00', false);
  assert.equal(pedido.duracaoMin,45);
  assert.equal(duvida.etapas[0].duracaoMin,45);
});

test('profissional escolhido na combinação mantém duração do servidor mesmo antes dos slots', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const fonte = readFileSync(new URL('../apps/business/js/ui/agenda.js', import.meta.url), 'utf8');
  const funcao = fonte.slice(fonte.indexOf('export function exigirMesmaAbertura('), fonte.indexOf('function openActionSheet('));
  const state = { agAbertura: { mesmoAcesso: () => true }, agDuracaoEscolhida:null };
  let pedido, duvida;
  const chamar = runInNewContext(funcao.replace('export ', '') + '\ncriarAgendamento', {
    document: { getElementById: () => ({ classList: { contains: () => false } }) },
    state, clearBanner: () => {}, decidirEspera: async () => ({ ok:true }),
    duracaoNovoAgendamento: () => 60, // catálogo, slots do profissional ainda não chegaram
    idsAntesDoAgendamento: async () => [],
    api: async (_, opcoes) => { pedido = opcoes.body; throw new Error('resposta perdida'); },
    StaleContextError: class extends Error {},
    CustomEvent: class { constructor(tipo, opcoes) { this.detail = opcoes.detail; } },
    stateBus: { dispatchEvent: ev => { duvida = ev.detail; } },
  });
  await chamar(null, 'corte', 'ana', '2026-12-30', '09:00', false, false, false, 45);
  assert.equal(pedido.duracaoMin,undefined); // servidor continua autoridade
  assert.equal(duvida.etapas[0].duracaoMin,45);
  assert.equal(lerNovosAgendamentos([linha],null,duvida.etapas,duvida.idsAntes),true);
  // Se durante a seleção o usuário escolheu faixa, não trocar a duração explícita pela sugestão.
  state.agDuracaoEscolhida = 50;
  await chamar(null, 'corte', 'ana', '2026-12-30', '09:00', false, false, false, 45);
  assert.equal(pedido.duracaoMin,50);
  assert.equal(duvida.etapas[0].duracaoMin,50);
});

test('reconciliação usa a escolha explícita, sem recalcular a duração enquanto os slots carregam', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const fonte = readFileSync(new URL('../apps/business/js/ui/agendaNovo.js', import.meta.url), 'utf8');
  const trecho = fonte.slice(fonte.indexOf('const mesmoPedido ='), fonte.indexOf('// O envio que ficou sem resposta'));
  const state = { agDuracaoEscolhida: null };
  const conferir = runInNewContext(trecho + '\nmesmoPedido', {
    data: () => '2026-12-30', cliente: () => null, hora: () => '09:00',
    itens: () => [{ servicoId:'corte', profissionalId:'ana' }],
    state, duracaoNovoAgendamento: () => 60, servico: () => 'corte', quem: () => 'ana',
  });
  const d = { data:'2026-12-30', clienteId:null, duracaoEscolhida:null, etapas:[etapa] };
  assert.equal(conferir(d),true);
  state.agDuracaoEscolhida = 60;
  assert.equal(conferir(d),false);
  assert.equal(conferir({...d,duracaoEscolhida:60}),true);
});


test('agendamento não mistura intenção antiga com campos editados durante leitura pendente', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const fonte = readFileSync(new URL('../apps/business/js/ui/agendaNovo.js', import.meta.url), 'utf8');
  const trecho = fonte.slice(fonte.indexOf('async function gravar('), fonte.indexOf('let previaAtual'));
  for (const fase of ['rechecagem', 'ids']) {
    for (const edicao of ['dia-servico', 'cliente', 'duracao', 'nenhuma']) {
      const inicial = { data: '2027-01-05', cliente: 'cliente-A', duracao: 30, servicos: ['A', 'comum'] };
      const campos = { ...inicial };
      const itens = () => campos.servicos.map(servicoId => ({ servicoId, profissionalId: 'P' }));
      let soltar;
      const espera = new Promise(resolve => { soltar = resolve; });
      const envios = [], avisos = [];
      const estado = { agAbertura: { mesmoAcesso: () => true } };
      const chamar = runInNewContext(trecho + '\n gravar', {
        gravando: false, semSinal: fase === 'rechecagem' ? [{}] : [], duvida: null, combo: null, escolhida: null,
        state: estado, falta: () => false, situacao: () => ({ tipo: 'livre', opcao: { etapas: itens() } }),
        desenhar: () => {}, achouNaAgenda: () => espera, jaGravado: () => assert.fail('nenhum agendamento anterior'),
        itens, data: () => campos.data, cliente: () => campos.cliente,
        chaveCombo: () => JSON.stringify([campos.data, '09:00', itens(), campos.duracao]),
        repeticaoEscolhida: () => null,
        idsAntesDoAgendamento: async () => fase === 'ids' ? espera : [],
        exigirMesmaAbertura: () => {},
        gravarCombinacao: async (p, opcao) => envios.push([p.data, p.clienteId, opcao.etapas.map(e => e.servicoId).join(',')].join('|')),
        el: () => ({ classList: { add: () => {} } }), showBanner: m => avisos.push(m), semResposta: () => false,
      });
      const pendente = chamar();
      if (edicao === 'dia-servico') { campos.data = '2027-01-06'; campos.servicos = ['B', 'comum']; }
      if (edicao === 'cliente') campos.cliente = 'cliente-B';
      if (edicao === 'duracao') campos.duracao = 45;
      soltar(fase === 'rechecagem' ? false : []);
      await pendente;
      const caso = fase + '/' + edicao;
      if (edicao === 'nenhuma') {
        assert.equal(envios.length, 1, caso);
        assert.equal(envios[0], '2027-01-05|cliente-A|A,comum', caso);
      } else {
        assert.equal(envios.length, 0, caso + ': nada pode ser enviado');
        assert.match(avisos.join(' '), /agendamento mudou/i, caso);
      }
    }
  }
});
