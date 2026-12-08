// Folha única do dia (auditoria de Escalas, 07/12; D-130). Funções puras, sem DOM e sem I/O:
//   estadoDoDia  — como a unidade e cada profissional estão numa data, a partir de GET /disponibilidade
//                  (semana padrão + exceções). Não usa a prévia do servidor, que devolve o horário já sem os
//                  bloqueios: gravar aquilo como horário apagaria o bloqueio na prática.
//   alvosDaFolha — o que enviar a PUT /disponibilidade/dias: só os alvos que a pessoa mudou na folha
//                  (nada de exceção nova para quem ficou como estava), com o tipo certo para cada um.
// Datas 'AAAA-MM-DD'; horas 'HH:MM'. Semana de domingo (0) a sábado (6).

const min = h => { const [a, b] = String(h).slice(0, 5).split(':').map(Number); return a * 60 + b; };
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const diaDaSemana = iso => new Date(`${iso}T12:00:00Z`).getUTCDay();
const cobre = (e, iso) => e.dataInicio <= iso && iso <= e.dataFim;
const ordenar = ps => [...ps].sort((a, b) => a.inicio.localeCompare(b.inicio));

export function periodosDaSemana(semanal, dow) {
  return ordenar((semanal || []).filter(r => Number(r.diaSemana) === dow && Number(r.aCadaSemanas || 1) === 1)
    .map(r => ({ inicio: String(r.inicio).slice(0, 5), fim: String(r.fim).slice(0, 5) })));
}

// Tira trechos (fechamento parcial) de uma lista de períodos.
function subtrair(periodos, trechos) {
  let out = periodos.map(p => [min(p.inicio), min(p.fim)]);
  for (const t of trechos) {
    const [a, b] = [min(t.inicio), min(t.fim)];
    out = out.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, Math.min(y, a)], [Math.max(x, b), y]].filter(([i, f]) => f > i)));
  }
  return out.map(([x, y]) => ({ inicio: hhmm(x), fim: hhmm(y) }));
}

export const mesmosPeriodos = (a, b) => JSON.stringify(ordenar(a || [])) === JSON.stringify(ordenar(b || []));

export function estadoDoDia(dados, iso) {
  const dow = diaDaSemana(iso);
  const excecoes = (dados.excecoes || []).filter(e => cobre(e, iso));
  const daUnidade = excecoes.filter(e => !e.profissionalId);
  const padraoUnidade = periodosDaSemana(dados.unidade && dados.unidade.semanal, dow);
  const horariosU = daUnidade.filter(e => e.tipo === 'horario');
  const fechInteiro = daUnidade.find(e => e.tipo === 'fechamento' && !e.inicio);
  const fechTrechos = daUnidade.filter(e => e.tipo === 'fechamento' && e.inicio);
  let unidade;
  if (fechInteiro) unidade = { aberta: false, periodos: [], origem: 'fechada', motivo: fechInteiro.motivo || null, padrao: padraoUnidade };
  else if (horariosU.length) unidade = { aberta: true, periodos: subtrair(ordenar(horariosU.map(e => ({ inicio: e.inicio, fim: e.fim }))), fechTrechos), origem: 'especial', motivo: horariosU[0].motivo || null, padrao: padraoUnidade };
  else if (fechTrechos.length) unidade = { aberta: true, periodos: subtrair(padraoUnidade, fechTrechos), origem: 'especial', motivo: fechTrechos[0].motivo || null, padrao: padraoUnidade };
  else unidade = { aberta: padraoUnidade.length > 0, periodos: padraoUnidade, origem: 'padrao', motivo: null, padrao: padraoUnidade };

  const profissionais = (dados.profissionais || []).map(p => {
    const deles = excecoes.filter(e => e.profissionalId === p.id);
    const padrao = periodosDaSemana(p.semanal, dow);
    const ausencia = deles.find(e => e.tipo === 'ausencia');
    const horarios = deles.filter(e => e.tipo === 'horario');
    const bloqueios = ordenar(deles.filter(e => e.tipo === 'bloqueio').map(e => ({ inicio: e.inicio, fim: e.fim })));
    const base = { id: p.id, nome: p.nome, padrao, bloqueios };
    if (ausencia) return { ...base, atende: false, periodos: [], origem: 'ausencia', motivo: ausencia.motivo || null, preservado: Boolean(ausencia.marcadoPeloProfissional), intervalo: ausencia.dataInicio !== ausencia.dataFim };
    if (horarios.length) return { ...base, atende: true, periodos: ordenar(horarios.map(e => ({ inicio: e.inicio, fim: e.fim }))), origem: 'especial', motivo: horarios[0].motivo || null, preservado: false };
    return { ...base, atende: padrao.length > 0, periodos: padrao, origem: 'padrao', motivo: null, preservado: false };
  }).sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
  return { data: iso, dow, unidade, profissionais };
}

// Duas datas "iguais" para a folha: mesmo estado da unidade e de cada pessoa (origem e horários).
export function assinatura(estado) {
  const u = estado.unidade;
  return JSON.stringify([u.aberta, u.origem, u.periodos, estado.profissionais.map(p => [p.id, p.atende, p.origem, p.periodos])]);
}

// Rascunho: { unidade: { aberta, periodos, mudou, editouHoras, voltarPadrao }, profissionais: { [id]: { atende,
// periodos, mudou, editouHoras, voltarPadrao } } }. "mudou" = a pessoa mexeu nesse bloco. Lista de alvos:
//   desligado            → fechamento (unidade) / ausencia (profissional)
//   ligado, horas iguais ao padrão do dia de referência, ou "voltar ao padrão" → padrao (cada data volta ao próprio padrão)
//   ligado, horas editadas e diferentes do padrão → horario com as horas da folha
export function alvosDaFolha(antes, rascunho) {
  const alvos = [];
  const tipoLigado = (r, padrao) => (r.voltarPadrao || !r.editouHoras || mesmosPeriodos(r.periodos, padrao)
    ? { tipo: 'padrao' } : { tipo: 'horario', periodos: ordenar(r.periodos) });
  const u = rascunho.unidade;
  if (u && u.mudou) alvos.push({ profissionalId: null, ...(u.aberta ? tipoLigado(u, antes.unidade.padrao) : { tipo: 'fechamento' }) });
  for (const p of antes.profissionais) {
    const r = rascunho.profissionais && rascunho.profissionais[p.id];
    if (!r || !r.mudou || p.preservado) continue;
    alvos.push({ profissionalId: p.id, ...(r.atende ? tipoLigado(r, p.padrao) : { tipo: 'ausencia' }) });
  }
  return alvos;
}

// Períodos válidos e sem sobreposição (a mesma regra do servidor, para avisar antes de enviar).
export function periodosValidos(ps) {
  if (!ps.length) return 'Informe ao menos um período.';
  for (const p of ps) if (!/^\d{2}:\d{2}$/.test(p.inicio) || !/^\d{2}:\d{2}$/.test(p.fim) || p.fim <= p.inicio) return 'Cada período precisa de início e fim (fim depois do início).';
  const o = ordenar(ps);
  for (let i = 1; i < o.length; i++) if (o[i].inicio < o[i - 1].fim) return 'Há períodos sobrepostos.';
  return null;
}
