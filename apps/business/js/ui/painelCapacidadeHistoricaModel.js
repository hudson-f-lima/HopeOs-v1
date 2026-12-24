// Modelo puro e renderizador acessível de Capacidade Histórica no Raio-X / folhaAgenda.
// Sem I/O, sem dependências externas, sem regras financeiras/preço/cashback.
// Respeita integralmente o contrato de GET /api/insights/capacity-history (#249 / #246).

const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DIAS_LONGOS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const DATA_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_MESES = 6;
const ANO_MINIMO = 1970;

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function parseDataCivil(valor) {
  if (typeof valor !== 'string') return null;
  const m = DATA_RE.exec(valor);
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (ano < ANO_MINIMO) return null;
  const dt = new Date(0);
  dt.setUTCFullYear(ano, mes - 1, dia);
  if (dt.getUTCFullYear() !== ano || dt.getUTCMonth() !== mes - 1 || dt.getUTCDate() !== dia) return null;
  return { ano, mes, dia };
}

function adicionarMesesCivis(dataIso, meses) {
  const p = parseDataCivil(dataIso);
  if (!p) return null;
  const alvoMes = (p.mes - 1) + meses;
  const alvoAno = p.ano + Math.floor(alvoMes / 12);
  const mesNorm = ((alvoMes % 12) + 12) % 12;
  const ultimo = new Date(0);
  ultimo.setUTCFullYear(alvoAno, mesNorm + 1, 0);
  const alvo = new Date(0);
  alvo.setUTCFullYear(alvoAno, mesNorm, Math.min(p.dia, ultimo.getUTCDate()));
  return `${String(alvo.getUTCFullYear()).padStart(4, '0')}-${String(alvo.getUTCMonth() + 1).padStart(2, '0')}-${String(alvo.getUTCDate()).padStart(2, '0')}`;
}

export function avaliarJanelaCompartilhada(inicio, fim, hoje) {
  const from = inicio || hoje;
  const to = fim || hoje;
  if (!parseDataCivil(from) || !parseDataCivil(to) || !parseDataCivil(hoje)) {
    return { compativel: false, from: null, to: null, motivo: 'Período inválido para diagnóstico histórico (use YYYY-MM-DD).' };
  }
  if (from > to) {
    return { compativel: false, from: null, to: null, motivo: 'Período invertido: a data inicial precisa ser anterior à final.' };
  }
  if (to > hoje) {
    return { compativel: false, from: null, to: null, motivo: 'Diagnóstico histórico aceita apenas datas até hoje (sem datas futuras).' };
  }
  const limiteExclusivo = adicionarMesesCivis(from, MAX_MESES);
  if (!limiteExclusivo || to >= limiteExclusivo) {
    return { compativel: false, from: null, to: null, motivo: `Período acima do limite explícito de ${MAX_MESES} meses para diagnóstico histórico.` };
  }
  return { compativel: true, from, to, motivo: null };
}

function formatarMinutos(min) {
  if (!Number.isFinite(min)) return 'Desconhecido';
  const total = Math.max(0, Math.round(min));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h}h` : `${h}h ${m}min`;
}

function formatarPct(valor) {
  if (!Number.isFinite(valor)) return 'Desconhecido';
  return `${String(valor).replace('.', ',')}%`;
}

function temLacunaExecucao(item) {
  if (!item) return true;
  const d = item.diagnostico;
  if (item.R === null) return true;
  if (!d) return false;
  if (d.ausenciaHora || d.reservavelDisponivel === false) return true;
  if (d.coberturaIncompleta && !d.escalaEstimada && !d.ausenciaUnidade) return true;
  return false;
}

function classificarCelula(cell, unidadeNaoConfiavel) {
  if (!cell || unidadeNaoConfiavel) {
    return { estado: 'desconhecido', rotulo: '—', pct: null, comBloqueio: false, estimada: false, lacunaExecucao: true };
  }
  const D = Number(cell.D) || 0;
  const B = Number(cell.B) || 0;
  const G = Number(cell.G) || 0;
  const F = Number(cell.F) || 0;
  const pct = cell.razoes?.preenchimentoGradePct;
  const estimada = Boolean(cell.diagnostico?.escalaEstimada);
  if (D <= 0) {
    if (B > 0) return { estado: 'bloqueado', rotulo: 'Bloq.', pct: null, comBloqueio: true, estimada, lacunaExecucao: false };
    return { estado: 'desconhecido', rotulo: '—', pct: null, comBloqueio: false, estimada, lacunaExecucao: false };
  }
  if (temLacunaExecucao(cell) || !Number.isFinite(pct)) {
    return { estado: 'desconhecido', rotulo: '—', pct: null, comBloqueio: B > 0, estimada, lacunaExecucao: true };
  }
  const comBloqueio = B > 0;
  const sufixoBloq = comBloqueio ? ' +Bloq.' : '';
  const sufixoEst = estimada ? ' ~' : '';
  const rotulo = `${formatarPct(pct)}${sufixoBloq}${sufixoEst}`;
  if (pct >= 70) return { estado: 'ocupado', rotulo, pct, comBloqueio, estimada, lacunaExecucao: false };
  if (G > 0 && F > 0) return { estado: 'parcial', rotulo, pct, comBloqueio, estimada, lacunaExecucao: false };
  if (F > 0 && G === 0) {
    return { estado: comBloqueio ? 'parcial' : 'livre', rotulo, pct, comBloqueio, estimada, lacunaExecucao: false };
  }
  return { estado: 'ocupado', rotulo, pct, comBloqueio, estimada, lacunaExecucao: false };
}

function escolherExtremos(lista, chaveOrdem) {
  const validos = (lista || []).filter(
    item => item && Number(item.D) > 0 && Number.isFinite(item.razoes?.ocupacaoGrade) && !temLacunaExecucao(item)
  );
  if (!validos.length) return { melhor: null, pior: null };
  const ordenado = [...validos].sort((a, b) =>
    b.razoes.ocupacaoGrade - a.razoes.ocupacaoGrade
    || b.D - a.D
    || a[chaveOrdem] - b[chaveOrdem]
  );
  const melhor = ordenado[0];
  const pior = ordenado.length > 1 ? ordenado[ordenado.length - 1] : null;
  return { melhor, pior };
}

function montarAlertas(diag) {
  const alertas = [];
  if (!diag) return alertas;
  if (diag.escopo === 'unidade' && diag.contratoUnidadeConfiavel === false) {
    alertas.push({
      tipo: 'unidade',
      texto: 'Escopo de unidade com dados incompletos: histórico de escala/comandas/equipe sem vínculo integral de unidade. Ausências aparecem como Desconhecido, não como livre.'
    });
  }
  if (diag.escalaEstimada || diag.fonteEscala === 'estimada' || diag.fonteEscala === 'parcial') {
    alertas.push({
      tipo: 'escala',
      texto: diag.fonteEscala === 'parcial'
        ? 'Escala histórica parcial: parte do período usa a escala atual como estimativa.'
        : 'Escala histórica estimada: sem trilha completa de mudanças no período.'
    });
  }
  if (diag.ausenciaHora) {
    alertas.push({
      tipo: 'hora',
      texto: 'Há atendimentos sem horário registrado: faixas afetadas e minutos reserváveis (R) ficam como Desconhecido.'
    });
  }
  if (diag.ausenciaUnidade && diag.escopo !== 'unidade') {
    alertas.push({
      tipo: 'unidade_parcial',
      texto: 'Existem registros históricos sem unidade informada; nenhuma unidade foi inferida.'
    });
  }
  const c = diag.contadores || {};
  if ((c.agendamentosSemDuracao || 0) > 0 || (c.servicosSemDuracao || 0) > 0 || (c.pendenciasVinculo || 0) > 0) {
    alertas.push({
      tipo: 'dados_incompletos',
      texto: 'Há registros com duração ausente ou pendência de vínculo: faixas afetadas aparecem como Desconhecido.'
    });
  }
  if ((diag.coberturaIncompleta || diag.reservavelDisponivel === false) && !alertas.length) {
    alertas.push({
      tipo: 'cobertura_incompleta',
      texto: 'Cobertura incompleta no período: faixas ou minutos reserváveis sem base integral aparecem como Desconhecido.'
    });
  }
  return alertas;
}

export function montarModeloCapacidadeHistorica(payload) {
  const dados = payload || {};
  const diag = dados.diagnostico || {};
  const totais = dados.totais || { J: 0, B: 0, D: 0, G: 0, F: 0, R: null, razoes: {} };
  const unidadeNaoConfiavel = diag.escopo === 'unidade' && diag.contratoUnidadeConfiavel === false;
  const semCapacidade = !(Number(totais.D) > 0) || !Number.isFinite(totais.razoes?.ocupacaoGrade);
  const desconhecido = unidadeNaoConfiavel || semCapacidade;
  const lacunaExecucaoTotais = temLacunaExecucao(totais) || Boolean(diag.ausenciaHora) || diag.reservavelDisponivel === false;

  const { melhor: melhorDia, pior: piorDia } = desconhecido
    ? { melhor: null, pior: null }
    : escolherExtremos(dados.porDiaSemana, 'diaSemana');
  const { melhor: melhorHora, pior: piorHora } = desconhecido
    ? { melhor: null, pior: null }
    : escolherExtremos(dados.porFaixaHora, 'hora');

  const mapaCelulas = new Map();
  const horasSet = new Set();
  for (const c of dados.porDiaSemanaFaixaHora || []) {
    if (c && Number.isInteger(c.diaSemana) && Number.isInteger(c.hora)) {
      mapaCelulas.set(`${c.diaSemana}|${c.hora}`, c);
      horasSet.add(c.hora);
    }
  }
  const horas = [...horasSet].sort((a, b) => a - b);
  const linhasHeatmap = horas.map(hora => {
    const faixa = `${String(hora).padStart(2, '0')}:00-${String(hora + 1).padStart(2, '0')}:00`;
    const celulas = [0, 1, 2, 3, 4, 5, 6].map(dow => {
      const raw = mapaCelulas.get(`${dow}|${hora}`) || null;
      const cls = classificarCelula(raw, unidadeNaoConfiavel);
      const ocupadoMin = raw && !unidadeNaoConfiavel && !cls.lacunaExecucao ? Number(raw.G) || 0 : null;
      const bloqueadoMin = raw && !unidadeNaoConfiavel ? Number(raw.B) || 0 : null;
      const livreMin = raw && !unidadeNaoConfiavel && !cls.lacunaExecucao && Number(raw.D) > 0 ? Number(raw.F) || 0 : null;
      const reservavelMin = raw && !unidadeNaoConfiavel && !cls.lacunaExecucao && raw.R !== null && raw.R !== undefined ? Number(raw.R) : null;
      const dispMin = raw && !unidadeNaoConfiavel ? Number(raw.D) || 0 : null;
      const notaEstimada = cls.estimada ? ', escala estimada' : '';
      const aria = cls.estado === 'desconhecido'
        ? (cls.lacunaExecucao && raw && !unidadeNaoConfiavel && Number(raw.D) > 0
          ? `${DIAS_LONGOS[dow]} ${faixa}: Desconhecido (cobertura incompleta de horário, duração ou vínculo; não presumido livre)`
          : `${DIAS_LONGOS[dow]} ${faixa}: Desconhecido (sem disponibilidade comprovada)`)
        : cls.estado === 'bloqueado'
          ? `${DIAS_LONGOS[dow]} ${faixa}: Bloqueado (${formatarMinutos(bloqueadoMin)}), sem horário livre${notaEstimada}`
          : `${DIAS_LONGOS[dow]} ${faixa}: ${formatarPct(cls.pct)} ocupado (${formatarMinutos(ocupadoMin)}), bloqueado ${formatarMinutos(bloqueadoMin)}, livre ${formatarMinutos(livreMin)}, reservável ${reservavelMin === null ? 'Desconhecido' : formatarMinutos(reservavelMin)}${notaEstimada}`;
      return {
        diaSemana: dow,
        diaCurto: DIAS_CURTOS[dow],
        diaLongo: DIAS_LONGOS[dow],
        hora,
        faixa,
        estado: cls.estado,
        rotulo: cls.rotulo,
        pct: cls.pct,
        comBloqueio: cls.comBloqueio,
        estimada: cls.estimada,
        D: dispMin,
        G: ocupadoMin,
        B: bloqueadoMin,
        F: livreMin,
        R: reservavelMin,
        ariaLabel: aria
      };
    });
    return { hora, faixa, celulas };
  });

  return {
    periodo: dados.periodo || { de: '', ate: '' },
    escopo: diag.escopo || 'empresa',
    desconhecido,
    lacunaExecucaoTotais,
    coberturaIncompleta: Boolean(diag.coberturaIncompleta),
    alertas: montarAlertas(diag),
    totais: {
      D: unidadeNaoConfiavel ? null : totais.D,
      G: unidadeNaoConfiavel ? null : totais.G,
      B: unidadeNaoConfiavel ? null : totais.B,
      F: unidadeNaoConfiavel || lacunaExecucaoTotais ? null : totais.F,
      R: unidadeNaoConfiavel || lacunaExecucaoTotais ? null : (totais.R ?? null),
      ocupadoPct: unidadeNaoConfiavel ? null : totais.razoes?.preenchimentoGradePct ?? null,
      livrePct: unidadeNaoConfiavel || lacunaExecucaoTotais ? null : totais.razoes?.folgaPct ?? null
    },
    destaques: {
      melhorDia: melhorDia ? { diaSemana: melhorDia.diaSemana, nome: DIAS_LONGOS[melhorDia.diaSemana], curto: DIAS_CURTOS[melhorDia.diaSemana], pct: melhorDia.razoes.preenchimentoGradePct, D: melhorDia.D, G: melhorDia.G, F: melhorDia.F } : null,
      piorDia: piorDia ? { diaSemana: piorDia.diaSemana, nome: DIAS_LONGOS[piorDia.diaSemana], curto: DIAS_CURTOS[piorDia.diaSemana], pct: piorDia.razoes.preenchimentoGradePct, D: piorDia.D, G: piorDia.G, F: piorDia.F } : null,
      melhorHora: melhorHora ? { hora: melhorHora.hora, faixa: melhorHora.faixa, pct: melhorHora.razoes.preenchimentoGradePct, D: melhorHora.D, G: melhorHora.G, F: melhorHora.F } : null,
      piorHora: piorHora ? { hora: piorHora.hora, faixa: piorHora.faixa, pct: piorHora.razoes.preenchimentoGradePct, D: piorHora.D, G: piorHora.G, F: piorHora.F } : null
    },
    heatmap: {
      dias: DIAS_CURTOS,
      linhas: linhasHeatmap
    }
  };
}

export function renderCapacidadeHistoricaHtml(modelo) {
  const m = modelo;
  const periodoTxt = m.periodo?.de && m.periodo?.ate
    ? `${escapeHtml(m.periodo.de)} a ${escapeHtml(m.periodo.ate)}`
    : 'Período indisponível';
  const escopoTxt = m.escopo === 'unidade' ? 'Unidade' : 'Empresa';

  const alertasHtml = m.alertas.length
    ? `<ul class="cap-alertas" role="status">${m.alertas.map(a => `<li data-alerta="${escapeHtml(a.tipo)}">${escapeHtml(a.texto)}</li>`).join('')}</ul>`
    : '';

  const livreIndisp = m.desconhecido || m.lacunaExecucaoTotais || m.totais.livrePct === null;
  const resumoHtml = `<div class="cap-resumo" role="group" aria-label="Totais observados de capacidade">`
    + `<div class="cap-kpi"><span class="cap-kpi-rotulo">Ocupado</span><strong>${escapeHtml(m.desconhecido ? 'Desconhecido' : formatarPct(m.totais.ocupadoPct))}</strong><small>${escapeHtml(m.desconhecido ? 'Sem base' : formatarMinutos(m.totais.G))}</small></div>`
    + `<div class="cap-kpi"><span class="cap-kpi-rotulo">Bloqueado</span><strong>${escapeHtml(m.desconhecido ? 'Desconhecido' : formatarMinutos(m.totais.B))}</strong><small>Pausas e bloqueios</small></div>`
    + `<div class="cap-kpi"><span class="cap-kpi-rotulo">Livre</span><strong>${escapeHtml(livreIndisp ? 'Desconhecido' : formatarPct(m.totais.livrePct))}</strong><small>${escapeHtml(livreIndisp ? 'Não presumido livre' : formatarMinutos(m.totais.F))}</small></div>`
    + `<div class="cap-kpi"><span class="cap-kpi-rotulo">Reservável</span><strong>${escapeHtml(m.desconhecido || m.totais.R === null ? 'Desconhecido' : formatarMinutos(m.totais.R))}</strong><small>${escapeHtml(m.desconhecido || m.totais.R === null ? 'Indisponível' : 'Janelas válidas')}</small></div>`
    + `</div>`;

  const cardDestaque = (titulo, item, labelKey) => item
    ? `<div class="cap-destaque"><span>${escapeHtml(titulo)}</span><strong>${escapeHtml(item[labelKey])} · ${escapeHtml(formatarPct(item.pct))}</strong><small>Ocupado ${escapeHtml(formatarMinutos(item.G))} de ${escapeHtml(formatarMinutos(item.D))}</small></div>`
    : `<div class="cap-destaque cap-destaque--vazio"><span>${escapeHtml(titulo)}</span><strong>Desconhecido</strong><small>Sem base suficiente</small></div>`;

  const destaquesHtml = m.desconhecido
    ? `<p class="cap-nota" data-cap-destaques="indisponivel">Sem base confiável para apontar melhores ou piores dias e horários.</p>`
    : `<div class="cap-destaques" role="group" aria-label="Melhores e piores dias e horários">`
      + cardDestaque('Maior ocupação (dia)', m.destaques.melhorDia, 'nome')
      + cardDestaque('Menor ocupação (dia)', m.destaques.piorDia, 'nome')
      + cardDestaque('Maior ocupação (horário)', m.destaques.melhorHora, 'faixa')
      + cardDestaque('Menor ocupação (horário)', m.destaques.piorHora, 'faixa')
      + `</div>`;

  const legendaHtml = `<div class="cap-legenda" aria-label="Legenda do mapa de capacidade">`
    + `<span class="cap-leg-item"><i class="cap-swatch cap-cell--ocupado" aria-hidden="true"></i>Ocupado</span>`
    + `<span class="cap-leg-item"><i class="cap-swatch cap-cell--parcial" aria-hidden="true"></i>Parcial</span>`
    + `<span class="cap-leg-item"><i class="cap-swatch cap-cell--livre" aria-hidden="true"></i>Livre</span>`
    + `<span class="cap-leg-item"><i class="cap-swatch cap-cell--bloqueado" aria-hidden="true"></i>Bloqueado (+Bloq. parcial)</span>`
    + `<span class="cap-leg-item"><i class="cap-swatch cap-cell--desconhecido" aria-hidden="true"></i>Desconhecido</span>`
    + `</div>`;

  let heatmapHtml;
  if (m.desconhecido || !m.heatmap.linhas.length) {
    heatmapHtml = `<p class="empty-state" data-cap-heatmap="vazio">Mapa de capacidade indisponível: dados desconhecidos ou sem escala observada no período.</p>`;
  } else {
    const cabecalho = `<tr><th scope="col">Faixa</th>${m.heatmap.dias.map(d => `<th scope="col">${escapeHtml(d)}</th>`).join('')}</tr>`;
    const corpo = m.heatmap.linhas.map(l => {
      const celulas = l.celulas.map(c => {
        const classes = ['cap-cell', `cap-cell--${c.estado}`];
        if (c.comBloqueio && c.estado !== 'bloqueado') classes.push('cap-cell--com-bloqueio');
        if (c.estimada) classes.push('cap-cell--estimada');
        return `<td><button type="button" class="${escapeHtml(classes.join(' '))}" data-cap-celula="${escapeHtml(c.diaSemana + '|' + c.hora)}" data-cap-detalhe="${escapeHtml(c.ariaLabel)}" aria-label="${escapeHtml(c.ariaLabel)}">${escapeHtml(c.rotulo)}</button></td>`;
      }).join('');
      return `<tr><th scope="row">${escapeHtml(l.faixa)}</th>${celulas}</tr>`;
    }).join('');
    heatmapHtml = `${legendaHtml}<div class="cap-heatmap-wrap"><table class="cap-heatmap" role="table" aria-label="Mapa de capacidade histórica por dia da semana e faixa horária"><thead>${cabecalho}</thead><tbody>${corpo}</tbody></table></div><p class="cap-detalhe-vivo" id="capacidadeHistoricaDetalhe" aria-live="polite">Toque ou selecione uma célula para ver minutos ocupados, bloqueados e livres.</p>`;
  }

  return `<p class="cap-meta">${periodoTxt} · ${escapeHtml(escopoTxt)} · janela máxima de ${MAX_MESES} meses</p>`
    + alertasHtml
    + resumoHtml
    + destaquesHtml
    + heatmapHtml;
}

export function renderEstadoErroHtml(mensagem) {
  return `<div class="cap-erro" role="alert"><p>${escapeHtml(mensagem || 'Não foi possível carregar o diagnóstico histórico agora.')}</p><button type="button" class="btn btn-secondary cap-retry" data-cap-retry>Tentar novamente</button></div>`;
}

export function renderEstadoIncompativelHtml(motivo) {
  return `<p class="cap-nota" role="status" data-cap-incompativel="true">${escapeHtml(motivo)}</p>`;
}

export function criarControladorCapacidadeHistorica({
  doc = null,
  podeFinanceiro = () => false,
  obterPeriodo = () => ({ inicio: '', fim: '' }),
  obterHoje = () => '',
  obterEscopo = () => '',
  chamarApi = async () => null,
  ehErroContextoAntigo = () => false
} = {}) {
  let pedido = 0;
  let controladorAtivo = null;
  let chaveRenderizada = null;
  let chaveEmVoo = null;

  const el = id => (doc ? doc.getElementById(id) : null);

  function chaveAtual(escopo = obterEscopo()) {
    const { inicio, fim } = obterPeriodo() || {};
    return `${inicio || ''}|${fim || ''}|${escopo}`;
  }

  function abortarAtivo() {
    if (controladorAtivo) {
      controladorAtivo.abort();
      controladorAtivo = null;
    }
    chaveEmVoo = null;
  }

  function limparCorpo() {
    chaveRenderizada = null;
    const bloco = el('capacidadeHistoricaBloco');
    const corpo = el('capacidadeHistoricaCorpo');
    if (bloco) bloco.removeAttribute('aria-busy');
    if (corpo) corpo.replaceChildren();
  }

  function ocultarELimpar() {
    abortarAtivo();
    const bloco = el('capacidadeHistoricaBloco');
    if (bloco) bloco.classList.add('hidden');
    limparCorpo();
  }

  function limparPorTrocaContexto() {
    pedido++;
    ocultarELimpar();
  }

  function aoMudarPeriodo({ folhaAberta = false, recarregar = null } = {}) {
    if (!podeFinanceiro()) {
      limparPorTrocaContexto();
      return;
    }
    const atual = chaveAtual();
    const mesmaEmVoo = Boolean(controladorAtivo) && atual === chaveEmVoo;
    const mesmaRenderizada = !controladorAtivo && chaveRenderizada !== null && atual === chaveRenderizada;
    if (mesmaEmVoo || mesmaRenderizada) return;
    if (folhaAberta && typeof recarregar === 'function') {
      recarregar();
      return;
    }
    pedido++;
    abortarAtivo();
    limparCorpo();
  }

  async function carregar() {
    const bloco = el('capacidadeHistoricaBloco');
    const corpo = el('capacidadeHistoricaCorpo');
    if (!bloco || !corpo) return true;

    // Recepção / perfis sem painel:financeiro nunca consultam nem visualizam.
    if (!podeFinanceiro()) {
      limparPorTrocaContexto();
      return true;
    }

    abortarAtivo();
    const meuPedido = ++pedido;
    const meuEscopo = obterEscopo();
    const { inicio, fim } = obterPeriodo() || {};
    const minhaChave = `${inicio || ''}|${fim || ''}|${meuEscopo}`;
    bloco.classList.remove('hidden');

    const janela = avaliarJanelaCompartilhada(inicio, fim, obterHoje());
    if (!janela.compativel) {
      bloco.removeAttribute('aria-busy');
      corpo.replaceChildren();
      corpo.innerHTML = renderEstadoIncompativelHtml(janela.motivo);
      chaveRenderizada = minhaChave;
      return true;
    }

    // Limpa números antigos antes da nova consulta (erro nunca exibe UI antiga).
    limparCorpo();
    corpo.innerHTML = '<p class="empty-state">Carregando diagnóstico histórico…</p>';
    bloco.setAttribute('aria-busy', 'true');

    const controller = new AbortController();
    controladorAtivo = controller;
    chaveEmVoo = minhaChave;
    const params = new URLSearchParams({ from: janela.from, to: janela.to });

    try {
      const dados = await chamarApi('/insights/capacity-history?' + params.toString(), { signal: controller.signal });
      if (meuPedido !== pedido || controller.signal.aborted) return false;
      if (meuEscopo !== obterEscopo()) { limparCorpo(); return false; }
      if (!podeFinanceiro()) { ocultarELimpar(); return true; }
      if (!dados || dados.periodo?.de !== janela.from || dados.periodo?.ate !== janela.to) {
        const erroPeriodo = new Error('Período retornado divergente da janela solicitada.');
        erroPeriodo.code = 'PERIODO_DIVERGENTE';
        throw erroPeriodo;
      }
      const modelo = montarModeloCapacidadeHistorica(dados);
      corpo.innerHTML = renderCapacidadeHistoricaHtml(modelo);
      bloco.removeAttribute('aria-busy');
      chaveRenderizada = minhaChave;
      return true;
    } catch (erro) {
      if (meuPedido !== pedido || controller.signal.aborted) return false;
      if (meuEscopo !== obterEscopo() || ehErroContextoAntigo(erro)) {
        limparCorpo();
        return false;
      }
      if (erro && erro.status === 403) {
        ocultarELimpar();
        return true;
      }
      limparCorpo();
      corpo.innerHTML = renderEstadoErroHtml(
        erro && erro.status === 429
          ? 'Muitas consultas seguidas. Aguarde um instante e tente novamente.'
          : erro && erro.code === 'PERIODO_DIVERGENTE'
            ? 'O período retornado diverge do período selecionado. Tente novamente.'
            : 'Não foi possível carregar o diagnóstico histórico agora.'
      );
      return false;
    } finally {
      if (controladorAtivo === controller) {
        controladorAtivo = null;
        chaveEmVoo = null;
      }
    }
  }

  return { carregar, limparPorTrocaContexto, aoMudarPeriodo };
}
