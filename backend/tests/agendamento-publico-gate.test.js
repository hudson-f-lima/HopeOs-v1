// Agendamento Público Gate (draft AGENDAMENTO_ONLINE_DRAFT.md, fase sem migration).
// HTTP real contra o app; banco em memória (memoryBackend simula o agendamento_criar).
// "Agora" fixo: 2026-11-10 09:00 em America/Sao_Paulo (terça).
// Controles negativos no fim: carregam uma cópia do router com a proteção removida
// e mostram que o mesmo ataque passa (o teste falharia sem a proteção).
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-publico-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const Module = require('module');
const express = require('express');
const { env } = require('../src/config/env');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const publico = require('../src/routes/publicBooking');
const { app } = require('../src/app');

const AGORA = new Date('2026-11-10T12:00:00Z'); // 09:00 em São Paulo
const HOJE = '2026-11-10';
const AMANHA = '2026-11-11';
const ONTEM = '2026-11-09';
const DIA30 = '2026-12-10';
const DIA31 = '2026-12-11';

const A = env.DEFAULT_EMPRESA_ID;
const B = 'e0000000-0000-4000-8000-0000000000bb';
const CORTE = 'b0000000-0000-4000-8000-0000000000a1';
const SERV_INATIVO = 'b0000000-0000-4000-8000-0000000000a2';
const SERV_SEM_VINCULO = 'b0000000-0000-4000-8000-0000000000a3';
const ANA = 'a0000000-0000-4000-8000-0000000000a1';
const BETO = 'a0000000-0000-4000-8000-0000000000a2';
const PROF_INATIVA = 'a0000000-0000-4000-8000-0000000000a3';
const JOAO = 'd0000000-0000-4000-8000-0000000000a1';
const FALTOSO = 'd0000000-0000-4000-8000-0000000000a2';
const CLI_INATIVO = 'd0000000-0000-4000-8000-0000000000a3';
const SERV_B = 'b0000000-0000-4000-8000-0000000000b1';
const PROF_B = 'a0000000-0000-4000-8000-0000000000b1';
const CLI_B = 'd0000000-0000-4000-8000-0000000000b1';

const dia = { ativo: true, inicio: '09:00', fim: '18:00' };
const semana = { dom: dia, seg: dia, ter: dia, qua: dia, qui: dia, sex: dia, sab: dia };
const falta = (n, data) => ({ id: `90000000-0000-4000-8000-00000000f00${n}`, empresa_id: A, cliente_id: FALTOSO, servico_id: CORTE, profissional_id: ANA, data, horario: '10:00:00', duracao_min: 30, status: 'no_show' });

const db = installMemoryBackend({
  empresas: [
    { id: A, nome: 'Salão Alfa', whatsapp: '11911112222', horario_por_dia: semana, slot_padrao: 30, buffer_min: 0, regua_alerta_faltas: 2, regua_sinal_faltas: 3 },
    { id: B, nome: 'Salão Beta', whatsapp: '11933334444', horario_por_dia: semana, slot_padrao: 30, buffer_min: 0 }
  ],
  servicos: [
    { id: CORTE, empresa_id: A, nome: 'Corte', valor_centavos: 5000, duracao_min: 30, comissao_pct: 40, ativo: true },
    { id: SERV_INATIVO, empresa_id: A, nome: 'Servico Desativado', valor_centavos: 1000, duracao_min: 30, ativo: false },
    { id: SERV_SEM_VINCULO, empresa_id: A, nome: 'Servico Sem Ninguem', valor_centavos: 1000, duracao_min: 30, ativo: true },
    { id: SERV_B, empresa_id: B, nome: 'Escova Beta', valor_centavos: 7000, duracao_min: 60, ativo: true }
  ],
  profissionais: [
    { id: ANA, empresa_id: A, nome: 'Ana Paula Souza', whatsapp: '11900001111', comissao_pct: 40, ativo: true, horario: semana, overrides: {} },
    { id: BETO, empresa_id: A, nome: 'Beto', ativo: true, horario: semana, overrides: {} },
    { id: PROF_INATIVA, empresa_id: A, nome: 'Carla Inativa', ativo: false, horario: semana, overrides: {} },
    { id: PROF_B, empresa_id: B, nome: 'Bruna Beta', ativo: true, horario: semana, overrides: {} }
  ],
  profissional_servicos: [
    { empresa_id: A, profissional_id: ANA, servico_id: CORTE },
    { empresa_id: A, profissional_id: BETO, servico_id: CORTE },
    { empresa_id: A, profissional_id: PROF_INATIVA, servico_id: CORTE },
    { empresa_id: A, profissional_id: ANA, servico_id: SERV_INATIVO },
    { empresa_id: B, profissional_id: PROF_B, servico_id: SERV_B }
  ],
  clientes: [
    { id: JOAO, empresa_id: A, nome: 'João Segredo Silva', whatsapp: '(11) 98888-7777', ativo: true, created_at: '2026-01-01T00:00:00Z' },
    { id: FALTOSO, empresa_id: A, nome: 'Faltoso Oculto', whatsapp: '11977776666', ativo: true },
    { id: CLI_INATIVO, empresa_id: A, nome: 'Inativo Oculto', whatsapp: '11966665555', ativo: false },
    { id: CLI_B, empresa_id: B, nome: 'Cliente Beta Oculta', whatsapp: '11955554444', ativo: true }
  ],
  agendamentos: [
    // Ocupa Ana amanhã às 10:00.
    { id: '90000000-0000-4000-8000-0000000000e1', empresa_id: A, cliente_id: FALTOSO, servico_id: CORTE, profissional_id: ANA, data: AMANHA, horario: '10:00:00', duracao_min: 30, status: 'cancelado' },
    { id: '90000000-0000-4000-8000-0000000000e2', empresa_id: A, cliente_id: CLI_INATIVO, servico_id: CORTE, profissional_id: ANA, data: AMANHA, horario: '10:00:00', duracao_min: 30, status: 'agendado' },
    falta(1, '2026-10-01'), falta(2, '2026-10-08'), falta(3, '2026-10-15')
  ],
  agendamento_eventos: [], comandos: [], comando_itens: [], produtos: [], formas_pagamento: []
});

const LINKS = JSON.stringify({ 'salao-alfa': A, 'salao-beta': B });
publico.setRelogioParaTestes(() => AGORA);
const limitesAltos = () => Object.assign(env, {
  PUBLIC_BOOKING_RATE_GET_MAX: 1000, PUBLIC_BOOKING_RATE_POST_IP_MAX: 1000, PUBLIC_BOOKING_RATE_POST_NUMERO_MAX: 1000,
  PUBLIC_BOOKING_TETO_DIARIO: 50, PUBLIC_BOOKING_MAX_FUTUROS_POR_NUMERO: 2, PUBLIC_BOOKING_ANTECEDENCIA_MIN: 120, PUBLIC_BOOKING_JANELA_DIAS: 30
});
limitesAltos();

let base;
function request(method, urlPath, { body, raw, baseUrl } = {}) {
  return new Promise((resolve, reject) => {
    const payload = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
    if (payload !== null) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(payload); }
    const req = http.request((baseUrl || base) + urlPath, { method, headers }, res => {
      let txt = ''; res.on('data', c => { txt += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(txt); } catch (_) {} resolve({ status: res.statusCode, data, raw: txt, headers: res.headers }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}
const code = r => r.data && r.data.error && r.data.error.code;
const contar = () => ({ ag: db.agendamentos.length, cli: db.clientes.length, ev: db.agendamento_eventos.length });
const pedido = extra => ({ servicoId: CORTE, profissionalId: ANA, data: AMANHA, horario: '11:00', nome: 'Maria Nova', whatsapp: '(21) 99999-0001', consentimento: true, website: '', ...extra });
const post = (body, slug = 'salao-alfa', baseUrl) => request('POST', `/api/public/agendar/${slug}`, { body, baseUrl });

const tests = [];
const test = (n, f) => tests.push({ n, f });

test('P01 desligado por padrão: sem PUBLIC_BOOKING_LINKS tudo é 404 (nem 401) e nada grava', async () => {
  env.PUBLIC_BOOKING_LINKS = '';
  const antes = contar();
  for (const [m, p] of [['GET', '/api/public/agendar/salao-alfa'], ['GET', `/api/public/agendar/salao-alfa/slots?servicoId=${CORTE}&profissionalId=${ANA}&data=${AMANHA}`], ['GET', '/api/public/qualquer-coisa']]) {
    const r = await request(m, p);
    assert.strictEqual(r.status, 404, p); assert.strictEqual(code(r), 'NOT_FOUND');
  }
  const r = await post(pedido());
  assert.strictEqual(r.status, 404);
  env.PUBLIC_BOOKING_LINKS = '{isto não é json';
  assert.strictEqual((await request('GET', '/api/public/agendar/salao-alfa')).status, 404, 'JSON inválido = desligado');
  assert.deepStrictEqual(contar(), antes);
});

test('P02 slug inexistente = 404 idêntico ao de desligado (não enumera salões)', async () => {
  env.PUBLIC_BOOKING_LINKS = '';
  const desligado = await request('GET', '/api/public/agendar/salao-alfa');
  env.PUBLIC_BOOKING_LINKS = LINKS;
  for (const slug of ['salao-gama', 'x', A, '..%2Fsalao-alfa', '__proto__']) {
    const r = await request('GET', `/api/public/agendar/${slug}`);
    assert.strictEqual(r.status, 404, slug); assert.strictEqual(r.raw, desligado.raw, `corpo igual ao de desligado (${slug})`);
  }
  assert.strictEqual((await request('GET', '/api/public/agendar/salao-alfa')).status, 200);
  assert.strictEqual((await request('GET', '/api/public/outra-rota')).status, 404, 'rota pública desconhecida não cai no requireAuth');
});

test('P03 GET do salão: só serviços ativos com profissional ativo, primeiro nome; nada sensível', async () => {
  const r = await request('GET', '/api/public/agendar/salao-alfa');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['cache-control'], 'no-store');
  const d = r.data.data;
  assert.deepStrictEqual(d.salao, { nome: 'Salão Alfa' });
  assert.deepStrictEqual(d.servicos, [{
    id: CORTE, nome: 'Corte', duracaoMin: 30, duracaoMaxMin: 30, precoCentavos: 5000, precoMaxCentavos: 5000, semPreferencia: true,
    profissionais: [{ id: ANA, nome: 'Ana', duracaoMin: 30, precoCentavos: 5000 }, { id: BETO, nome: 'Beto', duracaoMin: 30, precoCentavos: 5000 }]
  }]);
  assert.deepStrictEqual(d.regras, { hoje: HOJE, primeiroDia: HOJE, ultimoDia: DIA30, antecedenciaMin: 120, janelaDias: 30, cancelamentoPrazoMin: 120, maxServicos: 4 });
  const txt = r.raw.toLowerCase();
  for (const proibido of ['whatsapp', '9111', '8888', '0000111', 'comiss', 'cliente', 'joão', 'segredo', 'souza', 'carla', 'desativado', 'beta', 'empresa_id', A]) {
    assert.ok(!txt.includes(proibido.toLowerCase()), `vazou "${proibido}"`);
  }
  const rb = await request('GET', '/api/public/agendar/salao-beta');
  assert.deepStrictEqual(rb.data.data.servicos.map(s => s.nome), ['Escova Beta'], 'cada slug só vê o próprio salão');
});

test('P04 slots: só horários; antecedência de 2 h hoje; ocupado some; passado e além de 30 dias vazios', async () => {
  const slots = async (data, prof = ANA, serv = CORTE) => request('GET', `/api/public/agendar/salao-alfa/slots?servicoId=${serv}&profissionalId=${prof}&data=${data}`);
  const hoje = await slots(HOJE);
  assert.strictEqual(hoje.status, 200);
  assert.deepStrictEqual(Object.keys(hoje.data.data).sort(), ['data', 'duracaoMin', 'ofertas', 'slots']);
  assert.ok(hoje.data.data.slots.every(h => typeof h === 'string'));
  assert.strictEqual(hoje.data.data.slots[0], '11:00', 'agora 09:00 + 2 h');
  const amanha = (await slots(AMANHA)).data.data.slots;
  assert.strictEqual(amanha[0], '09:00');
  assert.ok(!amanha.includes('10:00'), 'ocupado pela Ana');
  assert.ok(amanha.includes('10:30') && amanha.includes('17:30') && !amanha.includes('18:00'));
  assert.deepStrictEqual((await slots(ONTEM)).data.data.slots, []);
  assert.deepStrictEqual((await slots(DIA31)).data.data.slots, []);
  assert.ok((await slots(DIA30)).data.data.slots.length > 0, 'último dia da janela ainda abre');
  for (const [prof, serv] of [[PROF_INATIVA, CORTE], [ANA, SERV_INATIVO], [ANA, SERV_SEM_VINCULO], [PROF_B, SERV_B]]) {
    const r = await slots(AMANHA, prof, serv);
    assert.strictEqual(r.status, 422, `${prof}/${serv}`); assert.strictEqual(code(r), 'INDISPONIVEL');
  }
  assert.strictEqual(code(await slots('2026-02-30')), 'DADOS_INVALIDOS');
});

test('P05 POST cria cliente novo + agendamento "agendado" sem autoria + evento de origem com IP truncado', async () => {
  const antes = contar();
  const r = await post(pedido());
  assert.strictEqual(r.status, 201, r.raw);
  const { link, calendario, ...resposta } = r.data.data;
  assert.deepStrictEqual(resposta, { cancelamentoPrazoMin: 120, data: AMANHA, horario: '11:00', servico: 'Corte', profissional: 'Ana' });
  assert.match(link, /^[A-Za-z0-9_-]{43}$/, 'link pessoal (017) devolvido');
  assert.strictEqual(calendario.inicioIso, '2026-11-11T14:00:00.000Z');
  assert.deepStrictEqual(contar(), { ag: antes.ag + 1, cli: antes.cli + 1, ev: antes.ev + 1 });
  const ag = db.agendamentos[db.agendamentos.length - 1];
  const cli = db.clientes[db.clientes.length - 1];
  assert.strictEqual(ag.empresa_id, A); assert.strictEqual(ag.status, 'agendado'); assert.strictEqual(ag.created_by, null);
  assert.strictEqual(ag.cliente_id, cli.id); assert.strictEqual(ag.valor_centavos, 5000); assert.strictEqual(ag.duracao_min, 30);
  assert.strictEqual(cli.empresa_id, A); assert.strictEqual(cli.nome, 'Maria Nova'); assert.strictEqual(cli.whatsapp, '5521999990001');
  const ev = db.agendamento_eventos[db.agendamento_eventos.length - 1];
  assert.strictEqual(ev.tipo, publico.TIPO_EVENTO); assert.strictEqual(ev.empresa_id, A); assert.strictEqual(ev.agendamento_id, ag.id);
  assert.strictEqual(ev.payload.origem, 'link_publico'); assert.strictEqual(ev.payload.slug, 'salao-alfa');
  assert.strictEqual(ev.payload.versao_aviso_privacidade, env.PUBLIC_BOOKING_AVISO_VERSAO);
  assert.strictEqual(ev.payload.consentimento_em, AGORA.toISOString());
  assert.strictEqual(ev.payload.ip_truncado, '127.0.0.0/24');
  assert.strictEqual(ev.payload.dedup, 'novo');
  assert.ok(!JSON.stringify(ev).includes('127.0.0.1'), 'sem IP em claro');
  assert.strictEqual(publico.ipTruncado('2804:14c:5b:1234:abcd::1'), '2804:14c:5b::/48');
  assert.strictEqual(publico.ipTruncado('::ffff:200.10.20.30'), '200.10.20.0/24');
});

test('P06 revalidação: fora do expediente, antes da antecedência, passado, além da janela e ocupado → 422 sem gravar', async () => {
  const antes = contar();
  for (const [data, horario, motivo] of [[AMANHA, '20:00', 'fora do expediente'], [AMANHA, '08:30', 'antes de abrir'], [HOJE, '10:00', 'antes de agora + 2 h'],
    [ONTEM, '11:00', 'passado'], [DIA31, '11:00', 'além de 30 dias'], [AMANHA, '10:00', 'ocupado'], [AMANHA, '11:00', 'ocupado pelo P05'], [AMANHA, '11:10', 'fora da grade']]) {
    const r = await post(pedido({ data, horario, whatsapp: '21 98888-0002' }));
    assert.strictEqual(r.status, 422, `${motivo}: ${r.raw}`); assert.strictEqual(code(r), 'HORARIO_INDISPONIVEL', motivo);
  }
  assert.deepStrictEqual(contar(), antes);
});

test('P07 honeypot preenchido: 201 falso, nada gravado', async () => {
  const antes = contar();
  const r = await post(pedido({ horario: '12:00', website: 'http://spam.example', whatsapp: '21 98888-0003' }));
  assert.strictEqual(r.status, 201);
  assert.deepStrictEqual(contar(), antes);
});

test('P08 consentimento obrigatório; campos extras (empresaId, autoria, status, clienteId) e formato inválido recusados', async () => {
  const antes = contar();
  for (const c of [undefined, false, 'true', 1]) {
    const body = pedido({ horario: '12:00', consentimento: c });
    if (c === undefined) delete body.consentimento;
    const r = await post(body);
    assert.strictEqual(r.status, 422); assert.strictEqual(code(r), 'CONSENTIMENTO_OBRIGATORIO', String(c));
  }
  for (const extra of [{ empresaId: B }, { empresa_id: B }, { created_by: 'x' }, { status: 'confirmado' }, { clienteId: JOAO }, { permitirConflito: true }, { duracaoMin: 5 }]) {
    const r = await post(pedido({ horario: '12:00', ...extra }));
    assert.strictEqual(r.status, 422); assert.strictEqual(code(r), 'DADOS_INVALIDOS', JSON.stringify(extra));
    assert.ok(!r.raw.includes(Object.keys(extra)[0]), 'não ecoa o campo');
  }
  assert.strictEqual(code(await post(pedido({ nome: '<script>alert(1)</script>' }))), 'NOME_INVALIDO');
  assert.strictEqual(code(await post(pedido({ nome: 'A' }))), 'NOME_INVALIDO');
  assert.strictEqual(code(await post(pedido({ whatsapp: '98888-7777' }))), 'WHATSAPP_INVALIDO', 'sem DDD');
  assert.strictEqual(code(await post(pedido({ servicoId: 'nao-uuid' }))), 'DADOS_INVALIDOS');
  assert.strictEqual(code(await post(pedido({ data: '2026-02-30' }))), 'DADOS_INVALIDOS');
  assert.deepStrictEqual(contar(), antes);
});

test('P09 nome similar e número normalizado reutilizam o cliente sem trocar nem revelar o nome', async () => {
  const antes = contar();
  const r = await post(pedido({ horario: '12:00', nome: 'João Segredo Silvas', whatsapp: '+55 11 98888 7777' }));
  assert.strictEqual(r.status, 201, r.raw);
  assert.ok(!/jo[aã]o|segredo|silva|fulano/i.test(r.raw), 'resposta não traz nome de cliente');
  assert.strictEqual(contar().cli, antes.cli, 'não criou cliente');
  const ag = db.agendamentos[db.agendamentos.length - 1];
  assert.strictEqual(ag.cliente_id, JOAO);
  assert.strictEqual(db.clientes.find(c => c.id === JOAO).nome, 'João Segredo Silva', 'nome cadastrado intacto');
  assert.strictEqual(db.agendamento_eventos[db.agendamento_eventos.length - 1].payload.dedup, 'existente');
});

test('P10 limite de 2 agendamentos futuros por número; 3º recusado com mensagem genérica', async () => {
  const r2 = await post(pedido({ horario: '12:30', whatsapp: '11988887777', profissionalId: BETO }));
  assert.strictEqual(r2.status, 201, r2.raw);
  const antes = contar();
  const r3 = await post(pedido({ horario: '13:00', whatsapp: '11988887777' }));
  assert.strictEqual(r3.status, 422); assert.strictEqual(code(r3), 'AGENDAMENTO_ONLINE_INDISPONIVEL');
  assert.deepStrictEqual(contar(), antes);
});

test('P10b mãe e filha usam o mesmo telefone, preservam suas reservas e o cadastro de outra empresa', async () => {
  const telefone = '5521987654321';
  const outraEmpresa = { id: 'b0000000-0000-4000-8000-000000000012', empresa_id: B, nome: 'Marta Oliveira', whatsapp: telefone, ativo: true };
  db.clientes.push(outraEmpresa);
  const pedidoFamilia = nome => pedido({ data: DIA30, whatsapp: telefone, nome });
  const mae = await post({ ...pedidoFamilia('Marta Oliveira'), horario: '10:00' });
  const filha = await post({ ...pedidoFamilia('Beatriz Costa'), horario: '11:00' });
  assert.strictEqual(mae.status, 201, mae.raw);
  assert.strictEqual(filha.status, 201, filha.raw);
  const clientes = db.clientes.filter(c => c.empresa_id === A && c.whatsapp === telefone);
  assert.deepStrictEqual(clientes.map(c => [c.nome, c.ativo, c.shared_phone_family]),
    [['Marta Oliveira', true, true], ['Beatriz Costa', true, true]]);
  assert.notStrictEqual(clientes[0].id, clientes[1].id);
  const reservas = clientes.map(c => db.agendamentos.filter(a => a.cliente_id === c.id).map(a => a.horario));
  assert.deepStrictEqual(reservas, [['10:00'], ['11:00']]);
  assert.strictEqual(outraEmpresa.shared_phone_family, undefined);
  assert.ok(!db.agendamentos.some(a => a.cliente_id === outraEmpresa.id));
});

test('P11 régua exigir_sinal e cadastro inativo: mesma resposta do limite (não revela o motivo)', async () => {
  const limite = await post(pedido({ horario: '13:00', whatsapp: '11988887777' }));
  const antes = contar();
  const regua = await post(pedido({ horario: '13:00', whatsapp: '11977776666', nome: 'Outro Nome' }));
  const inativo = await post(pedido({ horario: '13:00', whatsapp: '11966665555' }));
  assert.strictEqual(regua.status, 422); assert.strictEqual(regua.raw, limite.raw, 'régua = limite, byte a byte');
  assert.strictEqual(inativo.raw, limite.raw, 'inativo = limite');
  assert.ok(!/falta|sinal|oculto/i.test(regua.raw));
  assert.deepStrictEqual(contar(), antes);
});

test('P12 isolamento: slug A não aceita ids de B nem grava em B; cliente de B não é reaproveitado em A', async () => {
  const antesB = db.agendamentos.filter(a => a.empresa_id === B).length;
  const antes = contar();
  const cruzado = await post(pedido({ servicoId: SERV_B, profissionalId: PROF_B, horario: '14:00' }));
  assert.strictEqual(cruzado.status, 422); assert.strictEqual(code(cruzado), 'INDISPONIVEL');
  const misto = await post(pedido({ servicoId: CORTE, profissionalId: PROF_B, horario: '14:00' }));
  assert.strictEqual(code(misto), 'INDISPONIVEL');
  assert.deepStrictEqual(contar(), antes);

  const r = await post(pedido({ horario: '14:00', whatsapp: '11955554444', nome: 'Visitante' }));
  assert.strictEqual(r.status, 201, r.raw);
  const ag = db.agendamentos[db.agendamentos.length - 1];
  const cli = db.clientes.find(c => c.id === ag.cliente_id);
  assert.strictEqual(ag.empresa_id, A); assert.notStrictEqual(ag.cliente_id, CLI_B);
  assert.strictEqual(cli.empresa_id, A); assert.strictEqual(cli.nome, 'Visitante');
  assert.strictEqual(db.agendamentos.filter(a => a.empresa_id === B).length, antesB, 'nada gravado em B');

  const rb = await post({ ...pedido({ servicoId: SERV_B, profissionalId: PROF_B, horario: '14:00', whatsapp: '21 97777-0009' }) }, 'salao-beta');
  assert.strictEqual(rb.status, 201, rb.raw);
  assert.strictEqual(db.agendamentos[db.agendamentos.length - 1].empresa_id, B);
  assert.strictEqual(db.agendamento_eventos[db.agendamento_eventos.length - 1].empresa_id, B);
});

test('P13 concorrência: dois POSTs no mesmo horário → 1 grava; corrida após a checagem de slot → 409 sem detalhes', async () => {
  const [r1, r2] = await Promise.all([
    post(pedido({ horario: '15:00', whatsapp: '21 96666-0001', nome: 'Primeira' })),
    post(pedido({ horario: '15:00', whatsapp: '21 96666-0002', nome: 'Segunda' }))
  ]);
  const st = [r1.status, r2.status].sort();
  assert.strictEqual(st.filter(s => s === 201).length, 1, JSON.stringify(st));
  assert.ok([409, 422].includes(st.find(s => s !== 201)));
  assert.strictEqual(db.agendamentos.filter(a => a.empresa_id === A && a.profissional_id === ANA && a.data === AMANHA && a.horario === '15:00').length, 1);

  // Determinístico: outro agendamento entra entre a checagem de slot e o agendamento_criar.
  const original = SupabaseRepository.prototype.criarAgendamento;
  SupabaseRepository.prototype.criarAgendamento = async function (args) {
    db.agendamentos.push({ id: '90000000-0000-4000-8000-0000000000c9', empresa_id: A, profissional_id: ANA, servico_id: CORTE, data: AMANHA, horario: '16:00:00', duracao_min: 30, status: 'agendado' });
    return original.call(this, args);
  };
  try {
    const r = await post(pedido({ horario: '16:00', whatsapp: '21 96666-0003' }));
    assert.strictEqual(r.status, 409); assert.strictEqual(code(r), 'HORARIO_OCUPADO');
    assert.ok(!r.raw.includes('conflitos') && !r.raw.includes('90000000'), 'sem ids do conflito');
  } finally { SupabaseRepository.prototype.criarAgendamento = original; }
});

test('P13b horário tomado no meio (027, D-063): número novo não deixa cliente órfão nem evento', async () => {
  const original = SupabaseRepository.prototype.criarAgendamento;
  SupabaseRepository.prototype.criarAgendamento = async function (args) {
    db.agendamentos.push({ id: '90000000-0000-4000-8000-0000000000d1', empresa_id: A, profissional_id: ANA, servico_id: CORTE, data: AMANHA, horario: '16:30:00', duracao_min: 30, status: 'agendado' });
    return original.call(this, args);
  };
  const antes = contar();
  try {
    const r = await post(pedido({ horario: '16:30', whatsapp: '21 96666-0020', nome: 'Sem Orfao' }));
    assert.strictEqual(r.status, 409); assert.strictEqual(code(r), 'HORARIO_OCUPADO');
  } finally {
    SupabaseRepository.prototype.criarAgendamento = original;
    db.agendamentos.splice(db.agendamentos.findIndex(a => a.id === '90000000-0000-4000-8000-0000000000d1'), 1);
  }
  assert.ok(!db.clientes.some(c => c.nome === 'Sem Orfao'), 'cliente órfão gravado');
  assert.deepStrictEqual(contar(), antes);
});

test('P13c RPC atômica ausente: não grava novo cliente nem reserva parcial', async () => {
  const P = SupabaseRepository.prototype;
  const rpc = P.criarAgendamentoPublico;
  let chamadas = 0;
  P.criarAgendamentoPublico = async () => { chamadas++; return null; };
  try {
    const antes = contar();
    const r = await post(pedido({ horario: '14:30', data: AMANHA, whatsapp: '21 96666-0021', nome: 'Caminho Antigo' }));
    assert.strictEqual(r.status, 503, r.raw);
    assert.strictEqual(chamadas, 1);
    assert.deepStrictEqual(contar(), antes);
  } finally { P.criarAgendamentoPublico = rpc; }
});

test('P13f recusa concorrente HS422 da RPC tem resposta neutra e não grava dados', async () => {
  const proto = SupabaseRepository.prototype;
  const reservar = proto.criarAgendamentoPublico;
  proto.criarAgendamentoPublico = async () => { throw { code: 'HS422', message: 'Nome confidencial' }; };
  try {
    const antes = contar();
    const r = await post(pedido({ horario: '14:30', data: AMANHA, whatsapp: '21 96666-0021' }));
    assert.strictEqual(r.status, 422, r.raw);
    assert.strictEqual(code(r), 'AGENDAMENTO_ONLINE_INDISPONIVEL');
    assert.ok(!r.raw.includes('Nome confidencial'));
    assert.deepStrictEqual(contar(), antes);
  } finally { proto.criarAgendamentoPublico = reservar; }
});

test('P13d oferta revisada (D-068): resumo do servidor; condição mudou → OFERTA_ALTERADA sem gravar; nova versão grava', async () => {
  const P = SupabaseRepository.prototype;
  const rpc = P.criarAgendamentoPublico;
  const direto = P.criarAgendamento;
  const chamadas = { rpc: 0, direto: 0 };
  P.criarAgendamentoPublico = async function (...a) { chamadas.rpc++; return rpc.apply(this, a); };
  P.criarAgendamento = async function (...a) { chamadas.direto++; return direto.apply(this, a); };
  const servico = db.servicos.find(s => s.id === CORTE);
  const precoAntes = servico.valor_centavos;
  try {
    const lista = async () => (await request('GET', `/api/public/agendar/salao-alfa/slots?servicoId=${CORTE}&profissionalId=${ANA}&data=${AMANHA}`)).data.data;
    const r1 = await lista();
    assert.deepStrictEqual(r1.ofertas.map(o => o.horario), r1.slots, 'uma oferta por horário, na mesma ordem');
    const o = r1.ofertas.find(x => x.horario === '15:30');
    assert.ok(o, 'horário 15:30 livre amanhã');
    const { versaoOferta, ...resumo } = o;
    assert.deepStrictEqual(resumo, { horario: '15:30', fim: '16:00', profissional: 'Ana', duracaoMin: 30, precoCentavos: precoAntes, cancelamentoPrazoMin: 120 });
    assert.match(versaoOferta, /^[0-9a-f]{64}$/);
    assert.strictEqual((await lista()).ofertas.find(x => x.horario === '15:30').versaoOferta, versaoOferta, 'determinística');
    const body = pedido({ horario: '15:30', whatsapp: '21 96666-0031', nome: 'Oferta Revista', versaoOferta });

    // Versão malformada: recusa genérica, sem gravar.
    const antes = contar();
    for (const ruim of ['x'.repeat(64), 'A'.repeat(64), 123]) {
      const r = await post({ ...body, versaoOferta: ruim });
      assert.strictEqual(code(r), 'DADOS_INVALIDOS', String(ruim));
    }
    assert.deepStrictEqual(contar(), antes);

    // Preço mudou entre a lista e o envio.
    servico.valor_centavos = precoAntes + 500;
    const mudou = await post(body);
    assert.strictEqual(mudou.status, 409, mudou.raw);
    assert.strictEqual(code(mudou), 'OFERTA_ALTERADA');
    assert.deepStrictEqual(chamadas, { rpc: 0, direto: 0 }, 'OFERTA_ALTERADA não chega a gravar');
    assert.deepStrictEqual(contar(), antes, 'nenhuma reserva, cliente ou evento');

    // Revisada: a oferta nova traz o preço novo e outra versão; com ela grava uma vez.
    const nova = (await lista()).ofertas.find(x => x.horario === '15:30');
    assert.strictEqual(nova.precoCentavos, precoAntes + 500);
    assert.notStrictEqual(nova.versaoOferta, versaoOferta);
    const aceita = await post({ ...body, versaoOferta: nova.versaoOferta });
    assert.strictEqual(aceita.status, 201, aceita.raw);
    assert.strictEqual(aceita.data.data.cancelamentoPrazoMin, 120);
    assert.strictEqual(chamadas.rpc, 1, 'grava pela RPC atômica (027), uma vez');
    assert.deepStrictEqual(contar(), { ag: antes.ag + 1, cli: antes.cli + 1, ev: antes.ev + 1 });
  } finally {
    P.criarAgendamentoPublico = rpc;
    P.criarAgendamento = direto;
    servico.valor_centavos = precoAntes;
  }
});

test('P13e cliente antigo, sem versaoOferta: continua gravando (compatível)', async () => {
  const antes = contar();
  const r = await post(pedido({ data: '2026-11-12', horario: '10:00', whatsapp: '21 96666-0032', nome: 'Sem Versao' }));
  assert.strictEqual(r.status, 201, r.raw);
  assert.deepStrictEqual(contar(), { ag: antes.ag + 1, cli: antes.cli + 1, ev: antes.ev + 1 });
});

test('P14 teto diário do salão: atingido → mesma recusa genérica', async () => {
  const hoje = db.agendamento_eventos.filter(e => e.empresa_id === A && e.tipo === publico.TIPO_EVENTO).length;
  env.PUBLIC_BOOKING_TETO_DIARIO = hoje;
  try {
    const antes = contar();
    const r = await post(pedido({ horario: '16:30', whatsapp: '21 96666-0004' }));
    assert.strictEqual(r.status, 422); assert.strictEqual(code(r), 'AGENDAMENTO_ONLINE_INDISPONIVEL');
    assert.strictEqual(contar().ag, antes.ag);
    assert.strictEqual((await post(pedido({ servicoId: SERV_B, profissionalId: PROF_B, horario: '16:00', whatsapp: '21 96666-0004' }), 'salao-beta')).status, 201, 'teto é por salão');
  } finally { limitesAltos(); }
});

test('P14b teto diário conta só desde a meia-noite do salão, sem ler o histórico (D-062)', async () => {
  // AGORA = 10/11 09:00 em São Paulo (UTC-3): meia-noite local = 10/11 03:00Z.
  // 1.000 eventos de ontem + 1 às 02:59Z (23:59 de ontem, local) ficam FORA; 1 às 03:00Z entra.
  const antigos = [];
  for (let i = 0; i < 1000; i++) antigos.push({ id: 'old-' + i, empresa_id: A, tipo: publico.TIPO_EVENTO, created_at: '2026-11-09T15:00:00.000Z', payload: {} });
  antigos.push({ id: 'old-borda', empresa_id: A, tipo: publico.TIPO_EVENTO, created_at: '2026-11-10T02:59:00.000Z', payload: {} });
  antigos.push({ id: 'hoje-borda', empresa_id: A, tipo: publico.TIPO_EVENTO, created_at: '2026-11-10T03:00:00.000Z', payload: {} });
  db.agendamento_eventos.push(...antigos);
  const P = SupabaseRepository.prototype;
  const listOriginal = P.list;
  P.list = async function (t, f) {
    if (t === 'agendamento_eventos') throw new Error('o teto não pode listar o histórico de eventos');
    return listOriginal.call(this, t, f);
  };
  try {
    const deHoje = db.agendamento_eventos.filter(e => e.empresa_id === A && e.tipo === publico.TIPO_EVENTO && e.created_at >= '2026-11-10T03:00:00.000Z').length;
    env.PUBLIC_BOOKING_TETO_DIARIO = deHoje + 1; // cabe exatamente mais um hoje
    const r = await post(pedido({ horario: '17:00', whatsapp: '21 96666-0010' }));
    assert.strictEqual(r.status, 201, 'eventos antigos não contam no teto de hoje');
    const r2 = await post(pedido({ horario: '17:30', whatsapp: '21 96666-0011' }));
    assert.strictEqual(r2.status, 422); assert.strictEqual(code(r2), 'AGENDAMENTO_ONLINE_INDISPONIVEL', 'o da borda 03:00Z e o recém-criado contam');
  } finally {
    P.list = listOriginal;
    for (const e of antigos) db.agendamento_eventos.splice(db.agendamento_eventos.indexOf(e), 1);
    limitesAltos();
  }
});

test('P15 rate limit: por IP (GET e POST) e por número → 429 neutro', async () => {
  publico.resetRateLimitPublico();
  env.PUBLIC_BOOKING_RATE_GET_MAX = 2;
  try {
    assert.strictEqual((await request('GET', '/api/public/agendar/salao-alfa')).status, 200);
    assert.strictEqual((await request('GET', '/api/public/agendar/salao-gama')).status, 404);
    const r = await request('GET', '/api/public/agendar/salao-alfa');
    assert.strictEqual(r.status, 429); assert.strictEqual(code(r), 'MUITAS_TENTATIVAS');
    publico.resetRateLimitPublico(); limitesAltos();
    env.PUBLIC_BOOKING_RATE_POST_NUMERO_MAX = 1;
    assert.strictEqual(code(await post(pedido({ horario: '20:00', whatsapp: '21 95555-0001' }))), 'HORARIO_INDISPONIVEL', '1ª tentativa conta');
    assert.strictEqual(code(await post(pedido({ horario: '17:00', whatsapp: '(21) 95555-0001' }))), 'MUITAS_TENTATIVAS', 'mesmo número, outro formato');
    publico.resetRateLimitPublico(); limitesAltos();
    env.PUBLIC_BOOKING_RATE_POST_IP_MAX = 1;
    await post(pedido({ horario: '17:00', whatsapp: '21 95555-0002', consentimento: false }));
    assert.strictEqual((await post(pedido({ horario: '17:00', whatsapp: '21 95555-0003' }))).status, 429);
  } finally { publico.resetRateLimitPublico(); limitesAltos(); }
});

test('P16 corpo acima de 10 kB → 413 e JSON malformado → 400, ambos genéricos', async () => {
  const grande = await request('POST', '/api/public/agendar/salao-alfa', { body: pedido({ nome: 'a'.repeat(11 * 1024) }) });
  assert.strictEqual(grande.status, 413); assert.strictEqual(code(grande), 'DADOS_INVALIDOS');
  const ruim = await request('POST', '/api/public/agendar/salao-alfa', { raw: '{"nome":' });
  assert.strictEqual(ruim.status, 400); assert.ok(!/Unexpected|SyntaxError|at /.test(ruim.raw), 'sem stack/mensagem do parser');
});

test('P17 contexto público não vira autenticação: rotas de negócio continuam 401; router não usa req.auth nem RBAC', async () => {
  assert.strictEqual((await request('GET', '/api/agenda')).status, 401);
  const src = ['routes/publicBooking', 'services/PublicBookingService', 'growth/clientIdentityResolver']
    .map(modulo => fs.readFileSync(require.resolve('../src/' + modulo), 'utf8')).join('\n');
  assert.ok(!/req\.auth\s*=|req\.auth\./.test(src), 'não cria nem lê req.auth');
  assert.ok(!/require\([^)]*(auth\/rbac|middleware\/auth)/.test(src), 'não importa RBAC/requireAuth');
  const appSrc = fs.readFileSync(require.resolve('../src/app.js'), 'utf8');
  assert.ok(appSrc.indexOf("app.use('/api/public'") < appSrc.indexOf("app.use('/api', requireAuth)"), 'montado antes do perímetro');
  assert.ok(appSrc.indexOf("app.use('/api/public'") < appSrc.indexOf('app.use(express.json('), 'antes do parser global de 100 kB');
});

test('P18 perfil público do colaborador (032): apelido, bio, corAgenda, ordem_agenda, aceita_online=false e proxy de foto', async () => {
  const { salvarFoto } = require('../src/services/ProfissionalFotoStorage');
  const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  const ana = db.profissionais.find(p => p.id === ANA);
  const beto = db.profissionais.find(p => p.id === BETO);
  const backupAna = { ...ana };
  const backupBeto = { ...beto };
  try {
    const salvo = await salvarFoto(A, ANA, png1x1);
    Object.assign(ana, { apelido: 'Aninha', bio: 'Especialista em corte', cor_agenda: '#174536', ordem_agenda: 20, foto_path: salvo.path, cpf_cnpj: '52998224725', chave_pix: 'segredo@pix' });
    Object.assign(beto, { ordem_agenda: 10, aceita_online: true });

    const r = await request('GET', '/api/public/agendar/salao-alfa');
    assert.strictEqual(r.status, 200);
    const profs = r.data.data.servicos[0].profissionais;
    assert.deepStrictEqual(profs.map(p => p.id), [BETO, ANA], 'respeita ordem_agenda (Beto 10 antes de Ana 20)');
    const anaPub = profs.find(p => p.id === ANA);
    assert.strictEqual(anaPub.nome, 'Aninha');
    assert.strictEqual(anaPub.bio, 'Especialista em corte');
    assert.strictEqual(anaPub.corAgenda, '#174536');
    assert.strictEqual(anaPub.temFoto, true);
    assert.ok(!r.raw.includes('52998224725') && !r.raw.includes('segredo@pix'), 'campos de gestão nunca vazam no público');

    const fotoRes = await new Promise((resolve, reject) => {
      http.get(`${base}/api/public/agendar/salao-alfa/profissionais/${ANA}/foto`, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.strictEqual(fotoRes.status, 200);
    assert.strictEqual(fotoRes.headers['content-type'], 'image/png');
    assert.strictEqual(fotoRes.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.strictEqual(fotoRes.headers['x-content-type-options'], 'nosniff');
    assert.deepStrictEqual(fotoRes.body, png1x1);

    // aceita_online=false esconde Ana do catálogo e devolve 404 na foto pública.
    ana.aceita_online = false;
    const r2 = await request('GET', '/api/public/agendar/salao-alfa');
    assert.deepStrictEqual(r2.data.data.servicos[0].profissionais.map(p => p.id), [BETO]);
    assert.strictEqual((await request('GET', `/api/public/agendar/salao-alfa/profissionais/${ANA}/foto`)).status, 404);
  } finally {
    Object.keys(ana).forEach(k => delete ana[k]); Object.assign(ana, backupAna);
    Object.keys(beto).forEach(k => delete beto[k]); Object.assign(beto, backupBeto);
  }
});

// --- Controles negativos ------------------------------------------------------
// Compila uma cópia do router com a proteção removida (mesmo caminho de arquivo,
// para os require relativos resolverem) e monta num app mínimo.
function routerMutante(trocas) {
  const arquivo = require.resolve('../src/services/PublicBookingService.js');
  let src = fs.readFileSync(arquivo, 'utf8');
  for (const [de, para] of trocas) {
    assert.ok(src.includes(de), `trecho da mutação não encontrado: ${de}`);
    src = src.split(de).join(para);
  }
  const m = new Module(arquivo, module);
  m.filename = arquivo;
  m.paths = Module._nodeModulePaths(path.dirname(arquivo));
  m._compile(src, arquivo);
  m.exports.setRelogioParaTestes(() => AGORA);
  const mini = express();
  mini.set('trust proxy', 1);
  mini.use('/api/public', publico.criarRouter(m.exports));
  return mini;
}
async function comServidor(appMutante, fn) {
  const srv = appMutante.listen(0);
  try { return await fn(`http://127.0.0.1:${srv.address().port}`); } finally { srv.close(); }
}

test('P19 versão da escala (disp_versao, 026) ilegível: link público falha fechado com 503 em catálogo, grade, opções e reserva; nada grava; nunca 200 vazio', async () => {
  env.PUBLIC_BOOKING_LINKS = LINKS;
  const proto = SupabaseRepository.prototype; const original = proto.versaoDisponibilidade;
  const urlSlots = `/api/public/agendar/salao-alfa/slots?servicoId=${CORTE}&profissionalId=${ANA}&data=${AMANHA}`;
  assert.strictEqual((await request('GET', urlSlots)).status, 200, 'sanidade: grade normal com a versão legível');
  const antes = contar();
  proto.versaoDisponibilidade = async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); };
  try {
    for (const r of [
      await request('GET', '/api/public/agendar/salao-alfa'),
      await request('GET', urlSlots),
      await request('POST', '/api/public/agendar/salao-alfa/opcoes', { body: { data: AMANHA, itens: [{ servicoId: CORTE, profissionalId: ANA }] } }),
      await post(pedido({ whatsapp: '(21) 99999-0190', horario: '15:00' }))
    ]) {
      assert.deepStrictEqual([r.status, code(r)], [503, 'DISPONIBILIDADE_INDISPONIVEL'], r.raw.slice(0, 200));
      assert.strictEqual(r.data.error.message, 'Disponibilidade temporariamente indisponível. Tente novamente.');
    }
  } finally { proto.versaoDisponibilidade = original; }
  assert.deepStrictEqual(contar(), antes, 'nenhuma reserva, cliente ou evento');
});

test('NC1 controle negativo: sem o filtro de empresa nas leituras, o ataque do P12 (ids de B no slug de A) GRAVA', async () => {
  const mutante = routerMutante([['empresa_id: repo.empresaId', 'empresa_id: undefined']]);
  // Desde a D-033 a escala de A também não conhece o profissional de B (segunda barreira).
  // Para o controle provar o P12, a escala dele é posta em A só durante o mutante.
  const escalaB = db.disponibilidade_semanal.filter(r => r.profissional_id === PROF_B).map(r => ({ ...r, id: `${r.id}-x`, empresa_id: A }));
  db.disponibilidade_semanal.push(...escalaB);
  await comServidor(mutante, async url => {
    const r = await post(pedido({ servicoId: SERV_B, profissionalId: PROF_B, horario: '10:00', whatsapp: '21 94444-0001' }), 'salao-alfa', url);
    assert.strictEqual(r.status, 201, `o mutante deveria aceitar (prova que P12 detecta): ${r.raw}`);
    const ag = db.agendamentos[db.agendamentos.length - 1];
    assert.strictEqual(ag.empresa_id, A); assert.strictEqual(ag.servico_id, SERV_B, 'referência cruzada gravada em A');
  });
  db.disponibilidade_semanal = db.disponibilidade_semanal.filter(r => !escalaB.includes(r));
});

test('NC2 controle negativo: sem a revalidação de slot, horário fora do expediente (P06) GRAVA', async () => {
  const mutante = routerMutante([['if (!slots.includes(entrada.horario)) throw horarioIndisponivel();', '']]);
  await comServidor(mutante, async url => {
    const r = await post(pedido({ horario: '20:00', whatsapp: '21 94444-0002' }), 'salao-alfa', url);
    assert.strictEqual(r.status, 201, `o mutante deveria aceitar (prova que P06 detecta): ${r.raw}`);
    assert.ok(db.agendamentos.some(a => a.horario === '20:00' && a.data === AMANHA));
  });
});

(async () => {
  const origErr = console.error; const origWarn = console.warn;
  console.error = () => {}; console.warn = () => {};
  const server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; process.stdout.write(`✓ ${n}\n`); } catch (err) { process.stdout.write(`✗ ${n}\n   ${err.message}\n`); }
  }
  server.close();
  console.error = origErr; console.warn = origWarn;
  console.log(`\nAgendamento Público Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
