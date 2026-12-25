// O fechamento pode ocorrer em outro dia. Busca só as identidades relacionadas
// e os campos necessários para o motor, inclusive em relatórios retrospectivos.
const { comandoIdDoAgendamento } = require('../services/CheckoutReplay');
const { addDays, daysBetween } = require('../engines/insights/retention');
const { idsAgendaDoRecibo, CAMPOS_AGENDA_PRODUCAO, CAMPOS_COMANDA_PRODUCAO } = require('../engines/insights/eventosProducao');

async function porLotes(repo, tabela, campos, opcao, valores, extra = {}) {
  const lotes = Array.from({ length: Math.ceil(valores.length / 40) }, (_, i) => valores.slice(i * 40, (i + 1) * 40));
  return (await require('../utils/mapLimit').mapLimit(lotes, 4, lote => repo.list(tabela, { empresa_id: repo.empresaId }, {
    campos, [opcao]: lote, ordem: 'id', ...extra
  }))).flat();
}

async function agendamentosLongosAnteriores(repo, vespera, bufferMin = 0, camposAgenda = CAMPOS_AGENDA_PRODUCAO, opcoesExtras = {}) {
  // A duração dos encaixes antigos não tem teto na coluna da agenda.
  const anteriores = await repo.list('agendamentos', { empresa_id: repo.empresaId }, {
    ...opcoesExtras, campos: camposAgenda, fim: addDays(vespera, -1), duracaoMaiorQue: 1440 - bufferMin, ordem: 'id'
  });
  return anteriores.filter(a => {
    const [h, m] = String(a.horario || '').split(':').map(Number);
    return h * 60 + m + Number(a.duracao_min) + bufferMin > (daysBetween(a.data, vespera) + 1) * 1440;
  });
}

// D-097: os recibos fora do período saem de UMA leitura (só `id` e o vínculo do snapshot), com teto,
// e o vínculo é resolvido em memória. A regra é a mesma da leitura em lotes (D-071), que fica como
// caminho de reserva acima do teto (porLotesDeVinculo):
// - cada lote de 40 vínculos pedia as comandas fora do período com o snapshot contendo o ID da agenda
//   (`ilike *id*`, sem diferença de caixa) OU com a PK estável do checkout (`id in (...)`), em ordem de id;
// - os lotes chegavam em sequência, e quem chama guarda a primeira cópia de cada comanda.
// Aqui a mesma leitura, também em ordem de id, é filtrada por lote, na mesma ordem.
const LOTE_VINCULOS = 40;
// Teto da leitura única: 20 páginas de 1.000 linhas de ~110 bytes (cerca de 2,2 MB). Mutável só nos testes.
const LIMITES = { teto: 20000 };
const CAMPOS_VINCULO = CAMPOS_COMANDA_PRODUCAO.split(',').filter(c => c.startsWith('agendamento_checkout:') || c.startsWith('agendamentos_checkout:'));
const CAMPOS_VARREDURA = 'id,' + CAMPOS_VINCULO.join(',');

async function porLotesDeVinculo(repo, vinculos, foraPeriodo) {
  return porLotes(repo, 'comandos', CAMPOS_COMANDA_PRODUCAO, 'vinculosAgenda', vinculos, { foraPeriodo });
}

// Texto que `snapshot->request->raw->>agendamentoId` devolveria, a partir da projeção `->...::text`.
// SQL NULL (campo ausente) e JSON null não casam com `ilike`.
function textoDoVinculo(c) {
  const projetado = c.agendamento_checkout;
  if (projetado == null || projetado === 'null') return null;
  return projetado.startsWith('"') ? JSON.parse(projetado) : projetado;
}

// Para cada comanda da leitura, os lotes que a teriam devolvido. A busca de substring vira consulta
// a um Map: cada trecho do texto, do tamanho de algum ID pedido, é procurado no índice.
function lotesPorComanda(vinculos) {
  const porAgenda = new Map(), porComanda = new Map(), tamanhos = new Set();
  const anotar = (mapa, chave, lote) => (mapa.get(chave) || mapa.set(chave, new Set()).get(chave)).add(lote);
  vinculos.forEach((v, i) => {
    const lote = Math.floor(i / LOTE_VINCULOS), chave = String(v.agendaId).toLowerCase();
    anotar(porAgenda, chave, lote);
    anotar(porComanda, v.comandaId, lote);
    tamanhos.add(chave.length);
  });
  return c => {
    const lotes = new Set(porComanda.get(c.id));
    const textos = [];
    const texto = textoDoVinculo(c);
    if (texto != null) textos.push(String(texto).toLowerCase());
    if (c.agendamentos_checkout && c.agendamentos_checkout !== 'null') {
      textos.push(String(c.agendamentos_checkout).toLowerCase());
    }
    for (const t of textos) {
      for (const n of tamanhos) {
        for (let i = 0; i + n <= t.length; i++) for (const l of porAgenda.get(t.slice(i, i + n)) || []) lotes.add(l);
      }
    }
    return lotes;
  };
}

async function recibosForaDoPeriodo(repo, vinculos, foraPeriodo) {
  if (!vinculos.length) return [];
  const lidas = await repo.list('comandos', { empresa_id: repo.empresaId }, {
    campos: CAMPOS_VARREDURA, foraPeriodo, limite: LIMITES.teto + 1, ordem: 'id'
  });
  // Histórico maior que o teto: usa a RPC indexada da 033 (D-096/D-117) sem ilike;
  // se a 033 ainda não estiver no banco (retorna null), cai na leitura em lotes de antes.
  if (lidas.length > LIMITES.teto) {
    if (typeof repo.comandasPorAgendamentos === 'function') {
      const viaRpc = await repo.comandasPorAgendamentos({
        agendamentoIds: vinculos.map(v => v.agendaId),
        comandaIds: vinculos.map(v => v.comandaId),
        inicio: foraPeriodo?.inicio || null,
        fim: foraPeriodo?.fim || null
      });
      if (Array.isArray(viaRpc)) return viaRpc;
    }
    return porLotesDeVinculo(repo, vinculos, foraPeriodo);
  }

  let escolhidas;
  if (vinculos.length > LOTE_VINCULOS && lidas.length < 50) {
    // Mesmo atalho de antes para loja com poucas comandas fora da janela: identidade exata.
    const agendas = new Set(vinculos.map(v => v.agendaId));
    const comandas = new Set(vinculos.map(v => v.comandaId));
    escolhidas = lidas.filter(c => idsAgendaDoRecibo(c).some(id => agendas.has(id)) || comandas.has(c.id));
  } else {
    const lotesDe = lotesPorComanda(vinculos);
    const porLote = Array.from({ length: Math.ceil(vinculos.length / LOTE_VINCULOS) }, () => []);
    for (const c of lidas) for (const l of lotesDe(c)) porLote[l].push(c);
    escolhidas = porLote.flat();
  }
  if (!escolhidas.length) return [];
  // As colunas completas só das comandas escolhidas, pela PK.
  const ids = [...new Set(escolhidas.map(c => c.id))];
  const completas = new Map((await porLotes(repo, 'comandos', CAMPOS_COMANDA_PRODUCAO, 'ids', ids, { foraPeriodo })).map(c => [c.id, c]));
  return escolhidas.map(c => completas.get(c.id)).filter(Boolean);
}

async function carregarVinculosDeProducao(repo, agendamentos, comandos, inicio, fim, periodoCarregado = { inicio, fim }, bufferMin = 0, camposAgenda = CAMPOS_AGENDA_PRODUCAO) {
  // 'inicio' é a véspera do primeiro dia exibido.
  const longos = await agendamentosLongosAnteriores(repo, inicio, bufferMin, camposAgenda);
  const idsLongos = new Set(longos.map(a => a.id));
  const porId = new Map(agendamentos.concat(longos).map(a => [a.id, a]));
  const naJanela = r => r.data >= inicio && r.data <= fim;
  const agendasDosRecibos = new Set(comandos.filter(naJanela).flatMap(idsAgendaDoRecibo).filter(Boolean));
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const faltantes = [...agendasDosRecibos].filter(id => uuid.test(id) && !porId.has(id));
  for (const a of await porLotes(repo, 'agendamentos', camposAgenda, 'ids', faltantes)) porId.set(a.id, a);

  const relevantes = [...porId.values()].filter(a =>
    (a.status === 'concluido' || a.status === 'fechado') && (naJanela(a) || idsLongos.has(a.id) || agendasDosRecibos.has(a.id)));
  const vinculos = relevantes.map(a => ({ agendaId: a.id, comandaId: comandoIdDoAgendamento(repo.empresaId, a.id) }));
  const porComanda = new Map(comandos.map(c => [c.id, c]));
  for (const c of await recibosForaDoPeriodo(repo, vinculos, periodoCarregado)) {
    if (!porComanda.has(c.id)) porComanda.set(c.id, c);
  }
  return { agendamentos: [...porId.values()], comandos: [...porComanda.values()] };
}

module.exports = { carregarVinculosDeProducao, agendamentosLongosAnteriores, LIMITES, CAMPOS_VARREDURA };
