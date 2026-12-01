// Contrato único de insight (P5, D-108). Adaptador comum sobre os motores que já existem (alertas do Cockpit,
// recompra e "sem horário" das Oportunidades de hoje): nenhum motor novo, nenhuma conta nova. Cada insight sai
// com os 11 campos da P0 (acesso-ux-insights §2), em chaves estruturadas:
//   id             a OCORRÊNCIA (tipo + o que ela identifica + o dia), estável na mesma leitura do dia
//   evidencia      lista de { rotulo, numero, unidade } (números, não texto; `numero`, não `valor`: a matriz M07/M08 trata "valor" como dinheiro)
//   recorte        { de, ate, escopo }: o período e o que foi olhado
//   impacto        { centavos, base, estimativa } ou { centavos: null, motivo }; valor em R$ só com painel:financeiro
//   urgencia       { nivel: 'alta' | 'media' | 'info', ordem }
//   confianca      { nivel: 'alta' | 'media' | 'baixa', motivo }: declarada pela regra do motor, nunca calculada
//   acao           { rotulo, tipo: 'navegar' | 'contato', destino }: só leva a pessoa; nada executa sozinho
//   autorizacao    { permissao, executaSozinho: false, exigeConfirmacao: true }
//   validade       { ate }: recalculado a cada leitura; vale até o fim do dia indicado
//   deduplicacao   { tema, chave }: dois insights com o mesmo tema viram um (o de maior urgência; herda o impacto)
//   metricaSucesso { descricao, indicador }: o que deve mudar se a ação der certo (não há medição gravada: exige tabela)
// Regra de dinheiro (D-089, M08): sem painel:financeiro o insight não leva chave de valor nenhuma.
const NIVEIS = ['alta', 'media', 'info'];

// Tema de deduplicação dos alertas do Cockpit (antes só no cliente, painelPrecisa.js).
const TEMA_DO_ALERTA = {
  gargalo_ocupacao: 'agenda_lotada', avulsos_frequentes: 'planos_conversao', assinantes_atrasados: 'assinantes_atrasados',
  taxas_subiram: 'taxas', faltas: 'faltas'
};
function temaDoAlerta(id) {
  const chave = String(id || '');
  if (TEMA_DO_ALERTA[chave]) return TEMA_DO_ALERTA[chave];
  if (chave.startsWith('diferenca_caixa') || chave.startsWith('caixa')) return 'caixa';
  if (chave.startsWith('confirm')) return 'confirmar';
  return chave;
}

// O que cada tipo de alerta promete, com que confiança e como saber se deu certo.
const REGRA = {
  gargalo_ocupacao: { confianca: ['media', 'Média de 4 semanas da grade; a semana seguinte pode ser diferente.'], sucesso: ['A faixa passa de 50% de ocupação nas próximas 4 semanas.', 'ocupacao_faixa_pct'], escopo: 'grade da equipe, últimas 4 semanas' },
  avulsos_frequentes: { confianca: ['alta', 'Contagem de comandas gravadas.'], sucesso: ['Algum desses clientes assina um plano.', 'assinaturas_novas'], escopo: 'comandas dos últimos 30 dias' },
  assinantes_atrasados: { confianca: ['alta', 'Cobranças em aberto gravadas.'], sucesso: ['As cobranças em aberto são pagas.', 'valor_em_aberto'], escopo: 'assinaturas ativas' },
  profissional_saturado: { confianca: ['media', 'Média de 4 semanas da grade e lista de espera de hoje.'], sucesso: ['A lista de espera do profissional diminui.', 'lista_espera'], escopo: 'grade do profissional, últimas 4 semanas' },
  taxas_subiram: { confianca: ['media', 'Comparação com o mesmo período do mês anterior.'], sucesso: ['As taxas voltam a ficar abaixo de 1 ponto acima do mês anterior.', 'taxas_pct_recebido'], escopo: 'pagamentos do mês até hoje' },
  faltas: { confianca: ['alta', 'Faltas marcadas na agenda.'], sucesso: ['Menos faltas nos próximos 30 dias.', 'faltas_30d'], escopo: 'agenda dos últimos 30 dias' },
  diferenca_caixa: { confianca: ['alta', 'Fechamento de caixa gravado.'], sucesso: ['A diferença é explicada e o próximo fechamento bate.', 'diferenca_caixa'], escopo: 'fechamento de caixa do dia' }
};
const tipoDe = id => String(id || '').split(':')[0];

const somaDias = (data, n) => { const d = new Date(`${data}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function montar({ id, tipo, origem, titulo, porque, nivel, evidencia, recorte, impacto, confianca, acao, permissao, validoAte, tema, sucesso }) {
  return {
    id, tipo, origem, titulo, porque,
    evidencia: evidencia || [],
    recorte,
    impacto,
    urgencia: { nivel: NIVEIS.includes(nivel) ? nivel : 'info', ordem: NIVEIS.indexOf(NIVEIS.includes(nivel) ? nivel : 'info') },
    confianca: { nivel: confianca[0], motivo: confianca[1] },
    acao,
    autorizacao: { permissao, executaSozinho: false, exigeConfirmacao: true },
    validade: { ate: validoAte },
    deduplicacao: { tema, chave: tema },
    metricaSucesso: { descricao: sucesso[0], indicador: sucesso[1] }
  };
}

// Alerta do Cockpit → insight. O Cockpit é de painel:financeiro: o valor pode ir.
function doAlerta(a, { hoje, de }) {
  const tipo = tipoDe(a.id);
  const regra = REGRA[tipo] || { confianca: ['media', 'Regra do Cockpit.'], sucesso: ['O alerta deixa de aparecer.', 'alerta_ativo'], escopo: 'dados do salão' };
  const deCaixa = tipo === 'diferenca_caixa' && a.caixa ? a.caixa.data : de;
  return montar({
    id: `${a.id}@${hoje}`, tipo, origem: 'cockpit', titulo: a.titulo, porque: a.porque, nivel: a.nivel,
    evidencia: a.evidencia,
    recorte: { de: deCaixa, ate: tipo === 'diferenca_caixa' && a.caixa ? a.caixa.data : hoje, escopo: regra.escopo },
    impacto: Number.isFinite(a.impactoCentavos) && a.impactoCentavos > 0
      ? { centavos: a.impactoCentavos, base: a.impactoBase || null, estimativa: tipo !== 'assinantes_atrasados' && tipo !== 'diferenca_caixa' }
      : { centavos: null, motivo: 'Sem base para estimar em R$.' },
    confianca: regra.confianca,
    acao: a.acao ? { rotulo: a.acao.rotulo, tipo: 'navegar', destino: a.acao.destino } : null,
    permissao: 'painel:financeiro',
    validoAte: tipo === 'diferenca_caixa' && a.caixa ? somaDias(a.caixa.data, 6) : hoje,
    tema: temaDoAlerta(a.id), sucesso: regra.sucesso
  });
}

// Recompra de produto vencida (Oportunidades) → insight.
function daRecompra(r, { hoje, financeiro }) {
  return montar({
    id: `recompra:${r.clienteId}:${r.produtoId}@${hoje}`, tipo: 'recompra', origem: 'oportunidades',
    titulo: `${r.clienteNome}: recompra de ${r.produtoNome}`,
    porque: `Vem hoje às ${r.horario}. Comprou há ${r.diasDesdeUltimaCompra} dias e costuma voltar em ${r.intervaloDias}.`,
    nivel: 'info',
    evidencia: [
      { rotulo: 'Dias desde a última compra', numero: r.diasDesdeUltimaCompra, unidade: 'dias' },
      { rotulo: 'Intervalo de recompra', numero: r.intervaloDias, unidade: 'dias' }
    ],
    recorte: { de: null, ate: hoje, escopo: r.origemIntervalo === 'cliente' ? 'compras do cliente' : 'compras do produto no salão' },
    impacto: !financeiro ? { motivo: 'Valor só para a gestão.' }
      : Number.isFinite(r.precoAtualCentavos) ? { centavos: r.precoAtualCentavos, base: 'preço atual do produto', estimativa: true } : { centavos: null, motivo: 'Sem preço.' },
    confianca: r.origemIntervalo === 'cliente' ? ['alta', 'Intervalo do próprio cliente.'] : ['baixa', 'Intervalo médio do salão; o cliente tem poucas compras.'],
    acao: { rotulo: 'Oferecer na comanda', tipo: 'navegar', destino: 'agenda' },
    permissao: 'painel:operacional', validoAte: hoje,
    tema: `recompra:${r.clienteId}:${r.produtoId}`, sucesso: ['O cliente compra o produto hoje.', 'venda_produto']
  });
}

// Atrasado sem horário (Oportunidades) → insight. Contato só se o servidor mandou o WhatsApp.
function doSemHorario(c, { hoje, financeiro, contato }) {
  const impacto = !financeiro ? { motivo: 'Valor só para a gestão.' }
    : Number.isFinite(c.valor180dCentavos) ? { centavos: c.valor180dCentavos, base: 'gasto do cliente nos últimos 180 dias', estimativa: true } : { centavos: null, motivo: 'Sem histórico de valor.' };
  return montar({
    id: `chamar:${c.clienteId}@${hoje}`, tipo: 'chamar', origem: 'oportunidades',
    titulo: `${c.nome}: chamar de volta`,
    porque: `${c.diasDesdeUltima} dias desde a última visita; costuma voltar em ${c.intervaloMedianoDias}.`,
    nivel: ['critico', 'alto'].includes(c.risco) ? 'media' : 'info',
    evidencia: [
      { rotulo: 'Dias desde a última visita', numero: c.diasDesdeUltima, unidade: 'dias' },
      { rotulo: 'Intervalo de retorno', numero: c.intervaloMedianoDias, unidade: 'dias' }
    ],
    recorte: { de: null, ate: hoje, escopo: 'visitas do cliente' },
    impacto,
    confianca: ['media', 'Intervalo mediano das visitas do cliente.'],
    acao: contato && c.whatsapp ? { rotulo: 'WhatsApp', tipo: 'contato', destino: 'whatsapp' } : { rotulo: 'Ver cliente', tipo: 'navegar', destino: 'clientes' },
    permissao: 'painel:operacional', validoAte: hoje,
    tema: `chamar:${c.clienteId}`, sucesso: ['O cliente marca um horário em até 14 dias.', 'agendamento_novo']
  });
}

// Deduplicação no servidor: um insight por tema; fica o de maior urgência (empate: o primeiro); se o que fica
// não tem impacto e o outro tem, herda. Ordena por urgência, impacto e ordem de chegada.
function deduplicar(insights) {
  const porTema = new Map();
  insights.forEach((i, ordem) => {
    const item = { ...i, _ordem: ordem };
    const atual = porTema.get(i.deduplicacao.tema);
    if (!atual) { porTema.set(i.deduplicacao.tema, item); return; }
    const fica = item.urgencia.ordem < atual.urgencia.ordem ? item : atual;
    const outro = fica === atual ? item : atual;
    if (fica.impacto.centavos == null && outro.impacto.centavos != null) fica.impacto = outro.impacto;
    fica.deduplicacao = { ...fica.deduplicacao, unidos: (fica.deduplicacao.unidos || 1) + 1 };
    porTema.set(i.deduplicacao.tema, fica);
  });
  return [...porTema.values()]
    .sort((a, b) => a.urgencia.ordem - b.urgencia.ordem || (b.impacto.centavos || 0) - (a.impacto.centavos || 0) || a._ordem - b._ordem)
    .map(({ _ordem, ...i }) => i);
}

const CAMPOS_DO_CONTRATO = ['id', 'evidencia', 'recorte', 'impacto', 'urgencia', 'confianca', 'acao', 'autorizacao', 'validade', 'deduplicacao', 'metricaSucesso'];

module.exports = { doAlerta, daRecompra, doSemHorario, deduplicar, temaDoAlerta, CAMPOS_DO_CONTRATO };
