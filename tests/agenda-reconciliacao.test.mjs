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
  const funcao = fonte.slice(fonte.indexOf('async function criarAgendamento('), fonte.indexOf('function openActionSheet('));
  const state = { agAbertura: { mesmoAcesso: () => true }, agDuracaoEscolhida:45 };
  let pedido, duvida;
  const chamar = runInNewContext(funcao + '\ncriarAgendamento', {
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
