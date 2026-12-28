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
  assert.equal('aceitaMensagens' in f.cliente, false);
  assert.equal('optOutEm' in f.cliente, false);
});

test('032 LGPD na ficha do cliente: aceitaMensagens e optOutEm só aparecem quando verContato=true', () => {
  const base = fixtureBase();
  base.cliente.aceita_mensagens = false;
  base.cliente.opt_out_em = '2026-11-28T15:00:00Z';
  base.cliente.opt_out_origem = 'recepcao';
  const f = buildFichaCliente({
    ...base,
    permissoes: { verContato: true, verFinanceiro: false, verAssinaturas: false, verEspera: false, ownProfissionalId: null }
  });
  assert.equal(f.cliente.aceitaMensagens, false);
  assert.equal(f.cliente.optOutEm, '2026-11-28T15:00:00Z');
  assert.equal(f.cliente.optOutOrigem, 'recepcao');
});

test('032 validators: CPF/CNPJ com dígito verificador, datas, cor_agenda e rejeição de campos protegidos forjados', () => {
  const { validateCreateClientePayload, validateCreateProfissionalPayload } = require('../src/validators/cadastros.validator');
  const cliOk = validateCreateClientePayload({
    nome: 'Maria Clara',
    apelido: 'Mari',
    email: 'Mari@Exemplo.COM ',
    cpf: '529.982.247-25',
    aniversario: '1992-05-10',
    aceitaMensagens: true
  });
  assert.equal(cliOk.email, 'mari@exemplo.com');
  assert.equal(cliOk.cpf, '52998224725');
  assert.equal(cliOk.aceita_mensagens, true);

  assert.throws(() => validateCreateClientePayload({ nome: 'Maria', cpf: '111.111.111-11' }), { statusCode: 422 });
  assert.throws(() => validateCreateClientePayload({ nome: 'Maria', cpf: '52998224726' }), { statusCode: 422 });
  assert.throws(() => validateCreateClientePayload({ nome: 'Maria', aniversario: '2099-01-01' }), { statusCode: 422 });
  assert.throws(() => validateCreateClientePayload({ nome: 'Maria', opt_out_em: '2026-01-01T00:00:00Z' }), { statusCode: 422 });
  assert.throws(() => validateCreateClientePayload({ nome: 'Maria', optOutOrigem: 'forjado' }), { statusCode: 422 });

  const profOk = validateCreateProfissionalPayload({
    nome: 'Carlos Silva',
    apelido: 'Carlinhos',
    corAgenda: '#2a9d8f',
    bio: 'Especialista em degradê e barba.',
    ordemAgenda: 10,
    aceitaOnline: false,
    email: 'CARLOS@salao.com',
    cpfCnpj: '11.222.333/0001-81',
    chavePix: 'carlos@salao.com',
    tipoVinculo: 'parceiro',
    dataNascimento: '1988-03-20',
    dataAdmissao: '2024-01-15',
    observacoes: 'Contrato Salão-Parceiro nº 12'
  });
  assert.equal(profOk.cor_agenda, '#2a9d8f');
  assert.equal(profOk.cpf_cnpj, '11222333000181');
  assert.equal(profOk.tipo_vinculo, 'parceiro');
  assert.equal(profOk.aceita_online, false);

  assert.throws(() => validateCreateProfissionalPayload({ nome: 'Carlos', corAgenda: 'red' }), { statusCode: 422 });
  assert.throws(() => validateCreateProfissionalPayload({ nome: 'Carlos', cpfCnpj: '11222333000180' }), { statusCode: 422 });
  assert.throws(() => validateCreateProfissionalPayload({ nome: 'Carlos', tipoVinculo: 'estagiario' }), { statusCode: 422 });
  assert.throws(() => validateCreateProfissionalPayload({ nome: 'Carlos', fotoPath: 'hack/evil.png' }), { statusCode: 422 });
});

test('032 ProfissionalFotoStorage: valida magic bytes (PNG/JPEG/WebP) e bloqueia SVG, HTML e > 2 MB', () => {
  const { detectarFormatoFoto, MAX_FOTO_BYTES } = require('../src/services/ProfissionalFotoStorage');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38]);

  assert.deepEqual(detectarFormatoFoto(png), { mime: 'image/png', ext: 'png' });
  assert.deepEqual(detectarFormatoFoto(jpg), { mime: 'image/jpeg', ext: 'jpg' });
  assert.deepEqual(detectarFormatoFoto(webp), { mime: 'image/webp', ext: 'webp' });

  assert.throws(() => detectarFormatoFoto(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), { statusCode: 422 });
  assert.throws(() => detectarFormatoFoto(Buffer.from('<html><body>x</body></html>')), { statusCode: 422 });
  assert.throws(() => detectarFormatoFoto(Buffer.alloc(0)), { statusCode: 422 });
  assert.throws(() => detectarFormatoFoto(Buffer.alloc(MAX_FOTO_BYTES + 1)), { statusCode: 413 });
});


test('Conta da ficha distingue créditos da unidade de fiado e limite compartilhados na empresa', async () => {
  const { htmlContaClienteLeitura } = await import('../../apps/business/js/ui/contasOnda05.js');
  const carteira = unidade_id => ({
    unidade_id, total_available_cents: '5000', expiring_cashback_cents: '2000', free_credit_cents: '3000',
    debt_balance_cents: '1500', remaining_credit_limit_cents: '8500',
    expiring_lots: [{ available_cents: '2000', expires_at: '2030-06-30T12:00:00Z' }],
    entries: [{ amount_cents: '3000', tx_type: '<script>ataque</script>',
      bucket_type: 'free_credit_non_expiring', created_at: '2030-06-01T12:00:00Z' }]
  });
  const primeira = htmlContaClienteLeitura(carteira('unidade-a'));
  const segunda = htmlContaClienteLeitura({ ...carteira('unidade-b'),
    total_available_cents: '1000', expiring_cashback_cents: '0', expiring_lots: [], entries: [] });
  for (const html of [primeira, segunda]) {
    assert.match(html, /Créditos desta unidade/);
    assert.match(html, /Lotes a expirar nesta unidade/);
    assert.match(html, /Extrato desta unidade/);
    assert.match(html, /Fiado da empresa/);
    assert.match(html, /Limite restante da empresa R\$ 85,00/);
    assert.match(html, /Fiado e limite são compartilhados entre as unidades da empresa/);
    assert.match(html, /R\$ 15,00/);
    assert.doesNotMatch(html, /Créditos e fiado de outras unidades não aparecem aqui/);
    assert.doesNotMatch(html, /<(?:input|button|form)\b/);
  }
  assert.match(primeira, /R\$ 50,00/);
  assert.match(segunda, /R\$ 10,00/);
  assert.doesNotMatch(primeira, /<script>/);
  assert.match(primeira, /&lt;script&gt;ataque&lt;\/script&gt;/);
});

test('extrato diz que o crédito foi usado na comanda; lançamento com motivo próprio mantém o dele', async () => {
  const { htmlContaClienteLeitura } = await import('../../apps/business/js/ui/contasOnda05.js');
  const linha = extra => ({ amount_cents: '-2000', bucket_type: 'free_credit_non_expiring', created_at: '2030-06-01T12:00:00Z', ...extra });
  const html = entries => htmlContaClienteLeitura({ entries });
  assert.match(html([linha({ tx_type: 'debit', order_id: 'c1' })]), /Uso do saldo[\s\S]*Usado na comanda/);
  assert.match(html([linha({ tx_type: 'checkout_fiado', order_id: 'c1' })]), /Ficou fiado na comanda/);
  assert.doesNotMatch(html([linha({ tx_type: 'debit' })]), /na comanda</);
  assert.match(html([linha({ tx_type: 'manual_credit_deposit', order_id: 'c1', reason: 'Troco guardado na comanda' })]), /Troco guardado na comanda/);
});

test('retorno médio usa dias distintos concluídos; compra e fechamento posterior não criam retorno', () => {
  const base = fixtureBase();
  const medir = dados => buildFichaCliente({ ...dados, verFinanceiro: true, verContato: true }).resumo.cicloMedioDias;
  const esperado = medir(base);
  const alterada = structuredClone(base);
  alterada.agendamentos.push({ ...base.agendamentos[0], id: 'mesmo-dia' },
    { ...base.agendamentos[0], id: 'cancelado', data: '2026-10-10', status: 'cancelado' },
    { ...base.agendamentos[0], id: 'futuro', data: '2027-01-01' });
  alterada.comandos.push({ id: 'produto', cliente_id: CLI, data: '2026-11-28', status: 'fechado' });
  assert.equal(medir(alterada), esperado);
  // Controle negativo: um dia realmente concluído precisa mudar o intervalo.
  alterada.agendamentos.push({ ...base.agendamentos[0], id: 'visita-real', data: '2026-11-28' });
  assert.notEqual(medir(alterada), esperado);
});
