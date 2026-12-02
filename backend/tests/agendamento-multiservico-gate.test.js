// Gate Offline + Red Team — Múltiplos Serviços no App Cliente (migration 031, D-115).
// HTTP real contra o app; banco em memória (espelho das 3 RPCs da 031 em memoryBackend.js).
// "Agora" fixo: 2026-11-10 09:00 em America/Sao_Paulo (terça).
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-multi-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { executar: executarLembretes } = require('../src/notifications/ServicoLembretes');
const publico = require('../src/routes/publicBooking');
const { app } = require('../src/app');

const AGORA = new Date('2026-11-10T12:00:00Z'); // 09:00 em São Paulo
const AMANHA = '2026-11-11';
const DEPOIS = '2026-11-12';
const DIA3 = '2026-11-13';
const DIA4 = '2026-11-14';

const A = env.DEFAULT_EMPRESA_ID;
const B = 'e0000000-0000-4000-8000-0000000000bb';
const CORTE = 'b0000000-0000-4000-8000-0000000000a1';
const BARBA = 'b0000000-0000-4000-8000-0000000000a2';
const SOBR = 'b0000000-0000-4000-8000-0000000000a3';
const HIDR = 'b0000000-0000-4000-8000-0000000000a4';
const QUINTO = 'b0000000-0000-4000-8000-0000000000a5';
const SERV_B = 'b0000000-0000-4000-8000-0000000000b1';
const ANA = 'a0000000-0000-4000-8000-0000000000a1';
const BETO = 'a0000000-0000-4000-8000-0000000000a2';
const PROF_B = 'a0000000-0000-4000-8000-0000000000b1';

const dia = { ativo: true, inicio: '09:00', fim: '17:00' };
const semana = { dom: dia, seg: dia, ter: dia, qua: dia, qui: dia, sex: dia, sab: dia };

const db = installMemoryBackend({
  empresas: [
    {
      id: A, nome: 'Salão Alfa', whatsapp: '11911112222', endereco: 'Rua Alfa, 10', cidade: 'São Paulo',
      horario_por_dia: semana, slot_padrao: 30, buffer_min: 0, atendimento_espera_max_min: 60,
      regua_alerta_faltas: 2, regua_sinal_faltas: 3,
      online_slug: 'salao-alfa', online_ativo: true, online_antecedencia_min: 120, online_janela_dias: 30,
      online_cancelamento_prazo_min: 120, online_max_futuros: 2, online_mostrar_preco: true,
      lembretes_push_ativo: true
    },
    { id: B, nome: 'Salão Beta', horario_por_dia: semana, slot_padrao: 30, buffer_min: 0, online_slug: 'salao-beta', online_ativo: true }
  ],
  servicos: [
    { id: CORTE, empresa_id: A, nome: 'Corte', valor_centavos: 6000, duracao_min: 45, cancelamento_prazo_min: 120, ativo: true },
    { id: BARBA, empresa_id: A, nome: 'Barba', valor_centavos: 4000, duracao_min: 30, cancelamento_prazo_min: 240, ativo: true },
    { id: SOBR, empresa_id: A, nome: 'Sobrancelha', valor_centavos: 2500, duracao_min: 15, ativo: true },
    { id: HIDR, empresa_id: A, nome: 'Hidratação', valor_centavos: 5000, duracao_min: 30, ativo: true },
    { id: QUINTO, empresa_id: A, nome: 'Quinto Serviço', valor_centavos: 3000, duracao_min: 20, ativo: true },
    { id: SERV_B, empresa_id: B, nome: 'Escova Beta', valor_centavos: 7000, duracao_min: 60, ativo: true }
  ],
  profissionais: [
    { id: ANA, empresa_id: A, nome: 'Ana Paula Souza', whatsapp: '11900001111', ativo: true, horario: semana, overrides: {} },
    { id: BETO, empresa_id: A, nome: 'Beto Silva', whatsapp: '11900002222', ativo: true, horario: semana, overrides: {} },
    { id: PROF_B, empresa_id: B, nome: 'Bruna Beta', ativo: true, horario: semana, overrides: {} }
  ],
  profissional_servicos: [
    { empresa_id: A, profissional_id: ANA, servico_id: CORTE },
    { empresa_id: A, profissional_id: ANA, servico_id: BARBA },
    { empresa_id: A, profissional_id: ANA, servico_id: SOBR },
    { empresa_id: A, profissional_id: BETO, servico_id: HIDR },
    { empresa_id: A, profissional_id: BETO, servico_id: CORTE },
    { empresa_id: A, profissional_id: BETO, servico_id: QUINTO },
    { empresa_id: B, profissional_id: PROF_B, servico_id: SERV_B }
  ],
  clientes: [],
  agendamentos: [],
  agendamento_acessos: [],
  agendamento_eventos: [],
  agendamento_push: [],
  agendamento_lembretes: [],
  disponibilidade_eventos: [],
  comandos: [], comando_itens: [], produtos: [], formas_pagamento: []
});

publico.setRelogioParaTestes(() => AGORA);
Object.assign(env, {
  PUBLIC_BOOKING_LINKS: '',
  PUBLIC_BOOKING_RATE_GET_MAX: 1000,
  PUBLIC_BOOKING_RATE_POST_IP_MAX: 1000,
  PUBLIC_BOOKING_RATE_POST_NUMERO_MAX: 1000,
  PUBLIC_BOOKING_RATE_LINK_MAX: 1000,
  PUBLIC_BOOKING_TETO_DIARIO: 100
});

let base;
function request(method, urlPath, { body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const payload = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
    if (payload !== null) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request(base + urlPath, { method, headers }, res => {
      let txt = '';
      res.on('data', c => { txt += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(txt); } catch (_) {}
        resolve({ status: res.statusCode, data, raw: txt });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

const tests = [];
const test = (n, f) => tests.push({ n, f });

test('M01 GET /agendar/:slug expõe regras.maxServicos = 4 e nunca vaza sobrenome', async () => {
  const r = await request('GET', '/api/public/agendar/salao-alfa');
  assert.strictEqual(r.status, 200, r.raw);
  assert.strictEqual(r.data.data.regras.maxServicos, 4);
  assert.ok(!r.raw.includes('Paula') && !r.raw.includes('Souza') && !r.raw.includes('Silva'), 'sobrenome vazou');
});

test('M02 POST /opcoes suporta 1 profissional e sequência sem espera (fracionado desligado mesmo com atendimento_espera_max_min=60)', async () => {
  // 1 profissional (Ana faz Corte + Barba)
  const r1 = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [{ servicoId: CORTE }, { servicoId: BARBA }], profissionalUnicoId: 'qualquer' }
  });
  assert.strictEqual(r1.status, 200, r1.raw);
  assert.ok(r1.data.data.opcoes.length > 0);
  const op1 = r1.data.data.opcoes[0];
  assert.strictEqual(op1.tipo, 'um_profissional');
  assert.strictEqual(op1.duracaoTotalMin, 75);
  assert.strictEqual(op1.esperaTotalMin, 0);
  assert.strictEqual(op1.precoTotalCentavos, 10000);
  assert.strictEqual(op1.cancelamentoPrazoMin, 240, 'prazo mais restritivo (Barba 240 > Corte 120)');
  assert.match(op1.versaoOferta, /^[0-9a-f]{64}$/);
  assert.ok(!r1.raw.includes('Paula') && !r1.raw.includes('Silva'), 'somente primeiro nome');

  // Sequência sem espera entre profissionais diferentes (Barba = só Ana; Hidratação = só Beto)
  const r2 = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [{ servicoId: BARBA }, { servicoId: HIDR }], profissionalUnicoId: 'qualquer' }
  });
  assert.strictEqual(r2.status, 200, r2.raw);
  assert.ok(r2.data.data.opcoes.length > 0);
  assert.ok(r2.data.data.opcoes.every(o => o.tipo === 'sequencia' && o.esperaTotalMin === 0), 'sempre sequência sem espera');
  // Verifica encadeamento sem gap entre etapas
  for (const op of r2.data.data.opcoes) {
    assert.strictEqual(op.etapas[0].fim, op.etapas[1].horario);
  }
});

test('M03 POST /opcoes controles negativos: 5 serviços, duplicado, campo extra, corpo >4KB, tenant cruzado', async () => {
  const r5 = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [CORTE, BARBA, SOBR, HIDR, QUINTO].map(servicoId => ({ servicoId })) }
  });
  assert.strictEqual(r5.status, 422, '5 serviços devem ser recusados');

  const dup = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [{ servicoId: CORTE }, { servicoId: CORTE }] }
  });
  assert.strictEqual(dup.status, 422, 'serviço duplicado deve ser recusado');

  const extra = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [{ servicoId: CORTE }], empresaId: B }
  });
  assert.strictEqual(extra.status, 422, 'campo extra recusado');

  const grande = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    raw: JSON.stringify({ data: AMANHA, itens: [{ servicoId: CORTE }], lixo: 'x'.repeat(5000) })
  });
  assert.strictEqual(grande.status, 413, 'corpo >4KB recusado');

  const cross = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [{ servicoId: SERV_B }] }
  });
  assert.strictEqual(cross.status, 422, 'serviço de outro tenant recusado');
});

test('M04 POST /agendar/:slug com etapas[] grava grupo atômico, 1 evento e 1 link pessoal; recusa campos forjados', async () => {
  const ops = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [{ servicoId: CORTE }, { servicoId: BARBA }] }
  });
  const op = ops.data.data.opcoes[0];

  // Payload forjado com valorCentavos/empresaId
  const forjado = await request('POST', '/api/public/agendar/salao-alfa', {
    body: {
      data: AMANHA,
      etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario, valorCentavos: 1 })),
      nome: 'Teste Forjado', whatsapp: '(11) 98888-1000', consentimento: true
    }
  });
  assert.strictEqual(forjado.status, 422, 'valorCentavos em etapa deve ser recusado');

  const criado = await request('POST', '/api/public/agendar/salao-alfa', {
    body: {
      data: AMANHA,
      etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
      versaoOferta: op.versaoOferta,
      nome: 'Marina Multi', whatsapp: '(11) 98888-1001', consentimento: true, website: ''
    }
  });
  assert.strictEqual(criado.status, 201, criado.raw);
  const d = criado.data.data;
  assert.ok(d.grupoId && d.link && d.etapas.length === 2);
  assert.strictEqual(d.servico, 'Corte + Barba');
  assert.strictEqual(d.cancelamentoPrazoMin, 240);
  assert.strictEqual(d.calendario.titulo, 'Corte + Barba — Salão Alfa');

  const ags = db.agendamentos.filter(a => a.grupo_id === d.grupoId);
  assert.strictEqual(ags.length, 2);
  assert.deepStrictEqual(ags.map(a => a.grupo_seq), [1, 2]);
  const evs = db.agendamento_eventos.filter(e => e.tipo === 'origem_link_publico' && e.payload && e.payload.grupo_id === d.grupoId);
  assert.strictEqual(evs.length, 1, 'exatamente 1 evento por visita');
  assert.strictEqual(evs[0].payload.etapas_count, 2);
});

test('M05 OFERTA_ALTERADA (409) quando preço do 2º serviço muda antes do POST, sem gravar nada', async () => {
  const ops = await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: DEPOIS, itens: [{ servicoId: CORTE }, { servicoId: BARBA }] }
  });
  const op = ops.data.data.opcoes[0];
  const antes = db.agendamentos.length;
  // Altera preço do 2º serviço (Barba)
  const barba = db.servicos.find(s => s.id === BARBA);
  barba.valor_centavos = 4500;
  try {
    const r = await request('POST', '/api/public/agendar/salao-alfa', {
      body: {
        data: DEPOIS,
        etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
        versaoOferta: op.versaoOferta,
        nome: 'Oferta Mudou Multi', whatsapp: '(11) 98888-1002', consentimento: true, website: ''
      }
    });
    assert.strictEqual(r.status, 409, r.raw);
    assert.strictEqual(r.data.error.code, 'OFERTA_ALTERADA');
    assert.strictEqual(db.agendamentos.length, antes, 'nenhuma etapa gravada após OFERTA_ALTERADA');
  } finally {
    barba.valor_centavos = 4000;
  }
});

test('M06 maxFuturos conta visitas distintas (grupo_id): visita de 3 serviços conta como 1; 3ª visita é recusada', async () => {
  // maxFuturos = 2 na empresa A. Visita 1 (3 serviços: Corte + Sobrancelha + Hidratação — sem Barba para não acionar intervalo)
  const op1 = (await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: DEPOIS, itens: [{ servicoId: CORTE }, { servicoId: SOBR }, { servicoId: HIDR }] }
  })).data.data.opcoes[0];
  const r1 = await request('POST', '/api/public/agendar/salao-alfa', {
    body: {
      data: DEPOIS,
      etapas: op1.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
      versaoOferta: op1.versaoOferta,
      nome: 'Cliente Limite', whatsapp: '(11) 98888-2001', consentimento: true, website: ''
    }
  });
  assert.strictEqual(r1.status, 201, `1a visita (3 serviços) deveria passar: ${r1.raw}`);

  // Visita 2 (1 serviço) deve passar porque a visita de 3 serviços contou como 1
  const slots2 = (await request('GET', `/api/public/agendar/salao-alfa/slots?servicoId=${CORTE}&profissionalId=${ANA}&data=${DIA3}`)).data.data.slots;
  const r2 = await request('POST', '/api/public/agendar/salao-alfa', {
    body: { servicoId: CORTE, profissionalId: ANA, data: DIA3, horario: slots2[0], nome: 'Cliente Limite', whatsapp: '(11) 98888-2001', consentimento: true, website: '' }
  });
  assert.strictEqual(r2.status, 201, `2a visita deveria passar: ${r2.raw}`);

  // Visita 3 deve ser recusada neutramente
  const op3 = (await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: DIA4, itens: [{ servicoId: CORTE }, { servicoId: SOBR }] }
  })).data.data.opcoes[0];
  const r3 = await request('POST', '/api/public/agendar/salao-alfa', {
    body: {
      data: DIA4,
      etapas: op3.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
      versaoOferta: op3.versaoOferta,
      nome: 'Cliente Limite', whatsapp: '(11) 98888-2001', consentimento: true, website: ''
    }
  });
  assert.strictEqual(r3.status, 422);
  assert.strictEqual(r3.data.error.code, 'AGENDAMENTO_ONLINE_INDISPONIVEL');
});

test('M07 violaIntervaloOnline conferido em cada serviço da visita (2º serviço viola intervalo → recusa neutra)', async () => {
  // Marina Multi (11 98888-1001) agendou Corte + Barba em AMANHA (M04).
  // Com agenda_intervalo_min_dias = 5, tentar agendar Sobrancelha (novo) + Barba (2º serviço) em DEPOIS falha neutramente sem vazar data.
  db.empresas[0].agenda_intervalo_min_dias = 5;
  try {
    const op = (await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
      body: { data: DEPOIS, itens: [{ servicoId: SOBR }, { servicoId: BARBA }] }
    })).data.data.opcoes[0];
    const r = await request('POST', '/api/public/agendar/salao-alfa', {
      body: {
        data: DEPOIS,
        etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
        versaoOferta: op.versaoOferta,
        nome: 'Marina Multi', whatsapp: '(11) 98888-1001', consentimento: true, website: ''
      }
    });
    assert.strictEqual(r.status, 422, r.raw);
    assert.strictEqual(r.data.error.code, 'AGENDAMENTO_ONLINE_INDISPONIVEL');
    assert.ok(!r.raw.includes(AMANHA), 'não vaza data de agendamento existente');
  } finally {
    delete db.empresas[0].agenda_intervalo_min_dias;
  }
});

test('M08 Link pessoal: ver, confirmar, remarcar grupo inteiro, bloquear cancelamento parcial e cancelar grupo', async () => {
  const op = (await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: DIA3, itens: [{ servicoId: BARBA }, { servicoId: HIDR }] }
  })).data.data.opcoes[0];
  const criado = await request('POST', '/api/public/agendar/salao-alfa', {
    body: {
      data: DIA3,
      etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
      versaoOferta: op.versaoOferta,
      nome: 'Lucas Grupo', whatsapp: '(11) 98888-3001', consentimento: true, website: ''
    }
  });
  assert.strictEqual(criado.status, 201, criado.raw);
  const { token, grupoId } = { token: criado.data.data.link, grupoId: criado.data.data.grupoId };

  // Ver
  const v1 = await request('POST', '/api/public/meu-agendamento', { body: { token } });
  assert.strictEqual(v1.status, 200, v1.raw);
  assert.strictEqual(v1.data.data.etapas.length, 2);
  assert.strictEqual(v1.data.data.prazo.cancelamentoPrazoMin, 240);

  // Confirmar grupo inteiro
  const conf = await request('POST', '/api/public/meu-agendamento/confirmar', { body: { token } });
  assert.strictEqual(conf.status, 200, conf.raw);
  assert.strictEqual(conf.data.data.agendamento.status, 'confirmado');
  assert.ok(db.agendamentos.filter(a => a.grupo_id === grupoId).every(a => a.status === 'confirmado'));

  // Horários de remarcação e remarcar grupo inteiro
  const hrs = await request('POST', '/api/public/meu-agendamento/horarios', { body: { token, data: DIA4 } });
  assert.strictEqual(hrs.status, 200, hrs.raw);
  assert.ok(hrs.data.data.slots.length > 0 && hrs.data.data.opcoes.length > 0);
  const opRem = hrs.data.data.opcoes[0];
  const rem = await request('POST', '/api/public/meu-agendamento/remarcar', {
    body: { token, data: DIA4, horario: opRem.inicio, versaoOferta: opRem.versaoOferta }
  });
  assert.strictEqual(rem.status, 200, rem.raw);
  assert.strictEqual(rem.data.data.agendamento.data, DIA4);
  assert.strictEqual(rem.data.data.remarcacoesRestantes, 2);
  assert.ok(db.agendamentos.filter(a => a.grupo_id === grupoId).every(a => a.status === 'reagendado'), 'grupo antigo reagendado');

  const novoGrupo = db.agendamentos.filter(a => a.data === DIA4 && a.status === 'agendado' && a.grupo_id && a.grupo_id !== grupoId);
  assert.strictEqual(novoGrupo.length, 2, 'novo grupo criado com 2 etapas');

  // Etapa 1 em_atendimento bloqueia cancelamento parcial atomicamente (409) sem tocar etapa 2
  novoGrupo[0].status = 'em_atendimento';
  const cancParcial = await request('POST', '/api/public/meu-agendamento/cancelar', { body: { token } });
  assert.strictEqual(cancParcial.status, 409, cancParcial.raw);
  assert.strictEqual(novoGrupo[1].status, 'agendado', 'etapa 2 intocada');

  // Restaura etapa 1 e cancela grupo inteiro
  novoGrupo[0].status = 'agendado';
  const canc = await request('POST', '/api/public/meu-agendamento/cancelar', { body: { token } });
  assert.strictEqual(canc.status, 200, canc.raw);
  assert.strictEqual(canc.data.data.agendamento.status, 'cancelado');
  assert.ok(novoGrupo.every(a => a.status === 'cancelado'));
});

test('M09 Web Push dispara 1 único lembrete por visita multisserviço com "Corte + Barba"', async () => {
  const op = (await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: AMANHA, itens: [{ servicoId: CORTE }, { servicoId: BARBA }] }
  })).data.data.opcoes[0];
  const criado = await request('POST', '/api/public/agendar/salao-alfa', {
    body: {
      data: AMANHA,
      etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
      versaoOferta: op.versaoOferta,
      nome: 'Paula Push Multi', whatsapp: '(11) 98888-4001', consentimento: true, website: ''
    }
  });
  assert.strictEqual(criado.status, 201, criado.raw);
  const prim = db.agendamentos.find(a => a.grupo_id === criado.data.data.grupoId && a.grupo_seq === 1);
  const acesso = db.agendamento_acessos.find(ac => ac.agendamento_id === prim.id);
  await new SupabaseRepository(A).insert('agendamento_push', {
    acesso_id: acesso.id,
    endpoint_hash: 'e'.repeat(64),
    assinatura: { endpoint: 'https://fcm.googleapis.com/fcm/send/multi', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } },
    falhas: 0,
    created_at: AGORA.toISOString(),
    updated_at: AGORA.toISOString()
  });

  const enviadas = [];
  const canais = {
    push: {
      ativo: () => true,
      async enviar({ mensagem }) { enviadas.push(mensagem); return { ok: true }; }
    }
  };
  // 1h antes do início da etapa 1 (meio da janela H-2: entre 2h e 30min)
  const [hh, mm] = String(prim.horario).slice(0, 5).split(':').map(Number);
  const agora1h = new Date(Date.UTC(2026, 10, 11, hh + 3 - 1, mm, 0));
  const res = await executarLembretes({ canais, env, agora: agora1h });
  assert.strictEqual(res.enviados, 1, 'exatamente 1 notificação para toda a visita');
  assert.ok(enviadas[0].corpo.includes('Corte + Barba'), `corpo deveria mencionar Corte + Barba: ${enviadas[0].corpo}`);
});

test('M10 Honeypot no fluxo multisserviço finge 201 sem gravar nada', async () => {
  const antes = db.agendamentos.length;
  const op = (await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
    body: { data: DIA4, itens: [{ servicoId: CORTE }, { servicoId: SOBR }] }
  })).data.data.opcoes[0];
  const r = await request('POST', '/api/public/agendar/salao-alfa', {
    body: {
      data: DIA4,
      etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
      versaoOferta: op.versaoOferta,
      nome: 'Bot Multi', whatsapp: '(11) 98888-5001', consentimento: true, website: 'https://spam.example'
    }
  });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(db.agendamentos.length, antes);
});

test('M11 Fail-closed: sem migration 031 (RPC retorna null), retorna 503 sem gravação parcial', async () => {
  const orig = SupabaseRepository.prototype.criarAtendimentoPublico;
  SupabaseRepository.prototype.criarAtendimentoPublico = async () => null;
  const antes = db.agendamentos.length;
  try {
    const op = (await request('POST', '/api/public/agendar/salao-alfa/opcoes', {
      body: { data: DIA4, itens: [{ servicoId: CORTE }, { servicoId: SOBR }] }
    })).data.data.opcoes[0];
    const r = await request('POST', '/api/public/agendar/salao-alfa', {
      body: {
        data: DIA4,
        etapas: op.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
        versaoOferta: op.versaoOferta,
        nome: 'Sem Migracao', whatsapp: '(11) 98888-6001', consentimento: true, website: ''
      }
    });
    assert.strictEqual(r.status, 503);
    assert.strictEqual(db.agendamentos.length, antes);
  } finally {
    SupabaseRepository.prototype.criarAtendimentoPublico = orig;
  }
});

(async () => {
  const origErr = console.error; const origWarn = console.warn;
  console.error = () => {}; console.warn = () => {};
  const server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; process.stdout.write(`✓ ${n}\n`); }
    catch (err) { process.stdout.write(`✗ ${n}\n   ${err.message}\n`); }
  }
  server.close();
  console.error = origErr; console.warn = origWarn;
  console.log(`\nAgendamento Multisserviço Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
