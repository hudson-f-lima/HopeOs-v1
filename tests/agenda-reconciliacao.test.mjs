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
