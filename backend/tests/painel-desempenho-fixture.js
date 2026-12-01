// Fixture grande e determinística para o gate de equivalência da D-096 (desempenho do Painel).
// Semente fixa: as mesmas linhas em qualquer máquina. Sem I/O e sem nada de src/, para que o mesmo gerador
// rode contra o código anterior à D-096 (de onde saíram as impressões gravadas no gate).
// Cobre de propósito os casos de borda das contas otimizadas:
//   - comanda sem created_at (o instante sai de data + hora no fuso), com hora HH:MM, HH:MM:SS ou sem hora,
//     e com created_at inválido;
//   - agendamento criado exatamente no instante da comanda, 1 ms antes, 24 h depois em ponto e 24 h + 1 ms;
//   - cliente nulo, status fora da lista de fechadas, empates de valor (ranking RFM) e datas futuras.
const EMPRESA = 'd0960000-0000-4000-8000-000000000001';
const OUTRA_EMPRESA = 'd0960000-0000-4000-8000-000000000002';
const HOJE = '2026-11-29';
const DIA_MS = 864e5;

function mulberry32(semente) {
  let a = semente >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gerarFixture({ semente = 96, clientes: nClientes = 1200, comandas: nComandas = 6000, agendamentos: nAgendamentos = 8000 } = {}) {
  const r = mulberry32(semente);
  const int = (min, max) => min + Math.floor(r() * (max - min + 1));
  const escolher = lista => lista[Math.floor(r() * lista.length)];
  const hex = n => Array.from({ length: n }, () => '0123456789abcdef'[int(0, 15)]).join('');
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
  const dia = deslocamento => new Date(Date.parse(HOJE + 'T00:00:00Z') + deslocamento * DIA_MS).toISOString().slice(0, 10);
  const pad = n => String(n).padStart(2, '0');

  const clientes = Array.from({ length: nClientes }, (_, i) => ({
    id: uuid(), empresa_id: EMPRESA, nome: 'Cliente ' + String(i).padStart(4, '0'),
    ...(r() < 0.8 ? { whatsapp: '1198' + String(1000000 + i) } : {})
  }));
  const servicos = ['corte', 'barba', 'escova', 'coloracao', 'manicure', 'hidratacao'].map(nome => ({ id: uuid(), nome }));
  const produtos = [
    { id: uuid(), empresa_id: EMPRESA, nome: 'Shampoo', ativo: true, preco_venda_centavos: 8000 },
    { id: uuid(), empresa_id: EMPRESA, nome: 'Máscara', ativo: true, preco_venda_centavos: 12000 },
    { id: uuid(), empresa_id: EMPRESA, nome: 'Pomada', ativo: true, preco_venda_centavos: 4500 },
    { id: uuid(), empresa_id: EMPRESA, nome: 'Linha antiga', ativo: false, preco_venda_centavos: 5000 }
  ];
  const profissionais = ['Ana', 'Bruno', 'Carla'].map(nome => ({ id: uuid(), empresa_id: EMPRESA, nome }));

  // Clientes frequentes compram mais (dá RFM com faixas diferentes e empates).
  const clienteDaComanda = () => (r() < 0.03 ? null : clientes[Math.min(nClientes - 1, Math.floor(Math.pow(r(), 1.6) * nClientes))].id);
  const comandos = []; const comandoItens = []; const estornoItens = [];
  const instantes = [];
  for (let i = 0; i < nComandas; i++) {
    const data = dia(-int(-3, 500));
    const h = int(8, 20); const m = escolher([0, 15, 30, 45]);
    const formaHora = r();
    const hora = formaHora < 0.6 ? `${pad(h)}:${pad(m)}:00` : formaHora < 0.7 ? `${pad(h)}:${pad(m)}` : undefined;
    const formaCriacao = r();
    // created_at em UTC: hora local de São Paulo + 3 h, com alguns minutos de diferença.
    const criadoMs = Date.parse(`${data}T${pad(h)}:${pad(m)}:00Z`) + 3 * 3600e3 + int(0, 90) * 60e3;
    const created_at = formaCriacao < 0.7 ? new Date(criadoMs).toISOString() : formaCriacao < 0.78 ? 'nao-e-data' : undefined;
    const comando = {
      id: uuid(), empresa_id: EMPRESA, cliente_id: clienteDaComanda(), data,
      status: escolher(['fechado', 'fechado', 'fechado', 'fechado', 'pago', 'aberta', 'cancelado', undefined]),
      total_recebido_centavos: escolher([0, 4000, 6000, 6000, 8000, 12000, int(1000, 30000)])
    };
    if (hora !== undefined) comando.hora = hora;
    if (created_at !== undefined) comando.created_at = created_at;
    comandos.push(comando);
    if (comando.cliente_id && created_at && created_at !== 'nao-e-data') instantes.push({ clienteId: comando.cliente_id, ms: criadoMs });
    const servico = escolher(servicos);
    comandoItens.push({ id: uuid(), empresa_id: EMPRESA, comando_id: comando.id, tipo: 'servico', servico_id: servico.id, quantidade: 1 });
    if (r() < 0.35) {
      const item = { id: uuid(), empresa_id: EMPRESA, comando_id: comando.id, tipo: 'produto', produto_id: escolher(produtos).id, quantidade: int(1, 2) };
      comandoItens.push(item);
      if (r() < 0.08) estornoItens.push({ id: uuid(), empresa_id: EMPRESA, comando_item_id: item.id, quantidade: int(1, item.quantidade) });
    }
  }

  // Bordas da janela de 24 h do rebooking, a partir de comandas com created_at válido.
  const BORDAS = [-1, 0, 1, 3600e3, DIA_MS - 1, DIA_MS, DIA_MS + 1, 3 * DIA_MS];
  const agendamentos = [];
  for (let i = 0; i < nAgendamentos; i++) {
    const forma = r();
    let clienteId; let created_at;
    if (forma < 0.5 && instantes.length) {
      const base = escolher(instantes);
      clienteId = base.clienteId;
      created_at = new Date(base.ms + escolher(BORDAS)).toISOString();
    } else {
      clienteId = r() < 0.02 ? null : escolher(clientes).id;
      const f = r();
      created_at = f < 0.7 ? new Date(Date.parse(dia(-int(0, 500)) + 'T12:00:00Z') + int(0, 86399) * 1000).toISOString() : f < 0.85 ? undefined : 'invalida';
    }
    const data = r() < 0.08 ? HOJE : dia(-int(-30, 500));
    const ag = {
      id: uuid(), empresa_id: EMPRESA, cliente_id: clienteId, profissional_id: escolher(profissionais).id,
      data, horario: `${pad(int(8, 19))}:${escolher(['00', '30'])}:00`,
      status: escolher(['agendado', 'confirmado', 'concluido', 'concluido', 'cancelado', 'no_show', 'reagendado'])
    };
    if (created_at !== undefined) ag.created_at = created_at;
    agendamentos.push(ag);
  }

  // Outra empresa com linhas parecidas: nada dela pode aparecer.
  const intrusos = {
    clientes: [{ id: uuid(), empresa_id: OUTRA_EMPRESA, nome: 'Intruso', whatsapp: '11900000000' }],
    comandos: [{ id: uuid(), empresa_id: OUTRA_EMPRESA, cliente_id: clientes[0].id, data: HOJE, status: 'fechado', total_recebido_centavos: 999999, created_at: HOJE + 'T12:00:00.000Z' }],
    agendamentos: [{ id: uuid(), empresa_id: OUTRA_EMPRESA, cliente_id: clientes[0].id, profissional_id: profissionais[0].id, data: HOJE, horario: '09:00:00', status: 'agendado' }]
  };

  return {
    EMPRESA, OUTRA_EMPRESA, HOJE,
    tabelas: {
      empresas: [{ id: EMPRESA }, { id: OUTRA_EMPRESA }],
      clientes: clientes.concat(intrusos.clientes),
      comandos: comandos.concat(intrusos.comandos),
      comando_itens: comandoItens,
      agendamentos: agendamentos.concat(intrusos.agendamentos),
      produtos, profissionais, comanda_estorno_itens: estornoItens
    }
  };
}

module.exports = { gerarFixture };
