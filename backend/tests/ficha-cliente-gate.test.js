// Ficha Inteligente do Cliente Gate (Etapa 1B):
// - Pure engine buildFichaCliente: resumo, ciclo médio, favoritos, confiabilidade,
//   financeiro líquido (estornos totais excluídos, parciais abatidos), assinatura, espera;
// - RBAC estrito (Q5):
//   * admin/gestor (clientes:contato + painel:financeiro): contato completo + financeiro;
//   * recepção (clientes:contato, sem painel:financeiro): contato + operacional, financeiro null;
//   * profissional (sem clientes:contato, escopo próprio): sem WhatsApp/obs/email/CPF/ano,
//     mas mantém nome/apelido + aniversário DD/MM e histórico filtrado só aos próprios horários.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildFichaCliente } = require('../src/engines/insights/fichaCliente');

const EMPRESA = '11111111-1111-4111-8111-111111111111';
const CLI = '22222222-2222-4222-8222-222222222222';
const PROF_ANA = '33333333-3333-4333-8333-333333333331';
const PROF_BRUNO = '33333333-3333-4333-8333-333333333332';
const SERV_CORTE = '44444444-4444-4444-8444-444444444441';
const SERV_BARBA = '44444444-4444-4444-8444-444444444442';
const PLANO = '55555555-5555-4555-8555-555555555551';
const ASS = '66666666-6666-4666-8666-666666666661';

function fixtureBase() {
  return {
    hoje: '2026-12-02',
    cliente: {
      id: CLI,
      empresa_id: EMPRESA,
      nome: 'João Silva',
      apelido: 'Jão',
      whatsapp: '11999998888',
      email: 'joao@example.com',
      cpf: '12345678901',
      aniversario: '1990-08-15',
      observacoes: 'Prefere tesoura na lateral',
      faltas: 1,
      ativo: true
    },
    servicos: [
      { id: SERV_CORTE, nome: 'Corte', valor_centavos: 6000 },
      { id: SERV_BARBA, nome: 'Barba', valor_centavos: 4000 }
    ],
    profissionais: [
      { id: PROF_ANA, nome: 'Ana' },
      { id: PROF_BRUNO, nome: 'Bruno' }
    ],
    agendamentos: [
      { id: 'ag-1', cliente_id: CLI, profissional_id: PROF_ANA, servico_id: SERV_CORTE, data: '2026-10-01', horario: '10:00:00', status: 'concluido' },
      { id: 'ag-2', cliente_id: CLI, profissional_id: PROF_ANA, servico_id: SERV_CORTE, data: '2026-10-31', horario: '10:00:00', status: 'concluido' },
      { id: 'ag-3', cliente_id: CLI, profissional_id: PROF_BRUNO, servico_id: SERV_BARBA, data: '2026-11-20', horario: '14:00:00', status: 'concluido' },
      { id: 'ag-4', cliente_id: CLI, profissional_id: PROF_BRUNO, servico_id: SERV_BARBA, data: '2026-11-25', horario: '15:00:00', status: 'no_show' },
      { id: 'ag-5', cliente_id: CLI, profissional_id: PROF_ANA, servico_id: SERV_CORTE, data: '2026-12-05', horario: '11:00:00', status: 'confirmado' },
      { id: 'ag-6', cliente_id: CLI, profissional_id: PROF_BRUNO, servico_id: SERV_BARBA, data: '2026-12-03', horario: '09:00:00', status: 'agendado' }
    ],
    comandos: [
      { id: 'cmd-1', cliente_id: CLI, data: '2026-10-01', status: 'fechado', itens_liquidos_centavos: 6000, total_recebido_centavos: 6000 },
      { id: 'cmd-2', cliente_id: CLI, data: '2026-10-31', status: 'fechado', itens_liquidos_centavos: 10000, total_recebido_centavos: 10000 },
      { id: 'cmd-3', cliente_id: CLI, data: '2026-11-20', status: 'fechado', itens_liquidos_centavos: 4000, total_recebido_centavos: 4000 }
    ],
    estornos: [
      // cmd-2 teve estorno parcial de R$ 20,00 -> sobra R$ 80,00
      { id: 'est-1', comando_id: 'cmd-2', tipo: 'parcial', itens_centavos: 2000 },
      // cmd-3 foi totalmente estornada -> sai da contagem de comandas válidas
      { id: 'est-2', comando_id: 'cmd-3', tipo: 'total', itens_centavos: 4000 }
    ],
    assinaturas: [
      { id: ASS, cliente_id: CLI, plano_id: PLANO, status: 'ativa', inicio: '2026-11-15' }
    ],
    assinaturaPlanos: [
      { id: PLANO, nome: 'Clube Corte', preco_centavos: 11500, periodicidade: 'mensal', tipo_vencimento: 'base_contratacao' }
    ],
    assinaturaPlanoItens: [
      { plano_id: PLANO, servico_id: SERV_CORTE, limite_por_ciclo: 4 }
    ],
    assinaturaCobrancas: [
      { assinatura_id: ASS, ciclo_inicio: '2026-11-15', ciclo_fim: '2026-12-14', vencimento: '2026-11-15', estado: 'paga', valor_centavos: 11500, pago_em: '2026-11-15T10:00:00Z' }
    ],
    assinaturaUsos: [
      { id: 'u1', assinatura_id: ASS, servico_id: SERV_CORTE, ciclo_inicio: '2026-11-15', data: '2026-11-20', consome_uso: true }
    ],
    assinaturaUsosEstornos: [],
    listaEspera: [
      { id: 'le-1', cliente_id: CLI, servico_id: SERV_CORTE, profissional_id: PROF_ANA, data_preferencia: '2026-12-06', faixa_inicio: '09:00:00', faixa_fim: '12:00:00', status: 'aguardando' },
      { id: 'le-2', cliente_id: CLI, servico_id: SERV_BARBA, status: 'cancelado' }
    ]
  };
}

test('admin/gestor: ficha completa com contato, financeiro líquido (estorno total excluído e parcial abatido), assinatura e espera', () => {
  const f = buildFichaCliente({
    ...fixtureBase(),
    permissoes: { verContato: true, verFinanceiro: true, verAssinaturas: true, verEspera: true, ownProfissionalId: null }
  });

  assert.equal(f.escopo, 'salao');
  assert.equal(f.cliente.whatsapp, '11999998888');
  assert.equal(f.cliente.aniversario, '1990-08-15');
  assert.equal(f.cliente.aniversarioDiaMes, '15/08');
  assert.equal(f.cliente.observacoes, 'Prefere tesoura na lateral');
  assert.equal(f.cliente.email, 'joao@example.com');
  assert.equal(f.cliente.cpf, '12345678901');

  // Próximo agendamento mais cedo (>= 2026-12-02) é ag-6 (2026-12-03)
  assert.equal(f.proximoAgendamento.id, 'ag-6');
  assert.equal(f.proximoAgendamento.servicoNome, 'Barba');

  // 3 visitas concluídas (10-01, 10-31, 11-20) -> gaps 30 e 20 -> ciclo médio 25 dias
  assert.equal(f.resumo.totalVisitas, 3);
  assert.equal(f.resumo.ultimaVisita, '2026-11-20');
  assert.equal(f.resumo.diasDesdeUltimaVisita, 12);
  assert.equal(f.resumo.cicloMedioDias, 25);
  assert.equal(f.resumo.servicosFavoritos[0].nome, 'Corte');
  assert.equal(f.resumo.servicosFavoritos[0].vezes, 2);
  assert.equal(f.resumo.profissionaisFavoritos[0].nome, 'Ana');

  // Financeiro: cmd-1 (6000) + cmd-2 (10000 - 2000) = 14000 em 2 comandas válidas -> ticket 7000
  assert.deepEqual(f.financeiro, {
    totalGastoCentavos: 14000,
    ticketMedioCentavos: 7000,
    totalComandas: 2,
    ultimaComandaData: '2026-10-31'
  });

  assert.equal(f.confiabilidade.noShows365d, 1);
  assert.equal(f.assinaturas.length, 1);
  assert.equal(f.assinaturas[0].planoNome, 'Clube Corte');
  assert.equal(f.assinaturas[0].usosDoCiclo[0].usados, 1);
  assert.equal(f.assinaturas[0].usosDoCiclo[0].limite, 4);

  // Só lista de espera aberta (cancelado fica fora)
  assert.equal(f.listaEspera.length, 1);
  assert.equal(f.listaEspera[0].id, 'le-1');
});

test('recepção (Q5): vê contato, assinatura e espera, mas financeiro é estritamente null', () => {
  const f = buildFichaCliente({
    ...fixtureBase(),
    permissoes: { verContato: true, verFinanceiro: false, verAssinaturas: true, verEspera: true, ownProfissionalId: null }
  });

  assert.equal(f.cliente.whatsapp, '11999998888');
  assert.equal(f.cliente.aniversario, '1990-08-15');
  assert.equal(f.financeiro, null);
  assert.equal(f.assinaturas.length, 1);
  assert.equal(f.listaEspera.length, 1);
});

test('profissional (Q5 controle negativo): sem contato/email/CPF/ano/financeiro, mantém DD/MM e vê apenas próprios atendimentos', () => {
  const f = buildFichaCliente({
    ...fixtureBase(),
    permissoes: { verContato: false, verFinanceiro: false, verAssinaturas: false, verEspera: false, ownProfissionalId: PROF_ANA }
  });

  assert.equal(f.escopo, 'proprio');
  assert.equal(f.cliente.nome, 'João Silva');
  assert.equal(f.cliente.apelido, 'Jão');
  assert.equal(f.cliente.aniversarioDiaMes, '15/08');
  assert.equal('whatsapp' in f.cliente, false);
  assert.equal('observacoes' in f.cliente, false);
  assert.equal('aniversario' in f.cliente, false);
  assert.equal('email' in f.cliente, false);
  assert.equal('cpf' in f.cliente, false);

  // Financeiro, assinatura e lista de espera não vazam
  assert.equal(f.financeiro, null);
  assert.deepEqual(f.assinaturas, []);
  assert.deepEqual(f.listaEspera, []);

  // Histórico e próximo horário restritos à Ana (ag-6 do Bruno fica fora, no_show do Bruno fica fora!)
  assert.equal(f.proximoAgendamento.id, 'ag-5');
  assert.equal(f.resumo.totalVisitas, 2);
  assert.equal(f.resumo.cicloMedioDias, 30);
  assert.equal(f.confiabilidade.noShows365d, 0);
  assert.ok(f.ultimasVisitas.every(v => v.profissionalNome === 'Ana'));
});
