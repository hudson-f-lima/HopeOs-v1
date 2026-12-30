// Projeção somente leitura do ledger profissional (HOPE-N2-PREVIA-SEMANAL-01).
// Sem motor novo, sem regra fiscal nova e sem escrita: apenas agrupa em lote os lançamentos
// já registrados em professional_wallet_ledger no fuso civil configurado (APP_TIMEZONE),
// separando movimento operacional registrado no período, lançamentos não operacionais e saldo atual.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function diaLocalNoFuso(value, timeZone) {
  if (typeof value === 'string' && ISO_DATE.test(value)) return isCalendarDate(value) ? value : '';
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleDateString('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
}

function parseCentsSeguro(value) {
  if (typeof value === 'bigint') return { ok: true, value };
  if (Number.isSafeInteger(value)) return { ok: true, value: BigInt(value) };
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value.trim())) return { ok: true, value: BigInt(value.trim()) };
  return { ok: false, value: 0n };
}

function criarAcumulador() {
  return {
    quantidade_lancamentos: 0,
    comissao: 0n,
    assinatura_registrada: 0n,
    bonus: 0n,
    gorjetas: 0n,
    indenizacao: 0n,
    vales: 0n,
    abertura_no_periodo: 0n,
    garantia_lote: 0n,
    repasses_no_periodo: 0n,
    entradas_sem_data: 0,
    entradas_valor_invalido: 0,
    classificacoes_desconhecidas: 0
  };
}

function agruparPreviaPeriodoLedger(lancamentos, { ids = [], start, end, timeZone = 'America/Sao_Paulo' }) {
  const idSet = new Set(ids);
  const saldos = new Map();
  const acum = new Map();
  for (const pid of idSet) {
    saldos.set(pid, 0n);
    acum.set(pid, criarAcumulador());
  }

  let semProfissional = 0;
  const foraEquipeNoPeriodo = new Set();

  for (const e of lancamentos || []) {
    const pid = e && typeof e.professional_id === 'string' && e.professional_id.trim() ? e.professional_id : null;
    if (!pid) {
      semProfissional += 1;
      continue;
    }

    const parsed = parseCentsSeguro(e.net_cents);
    if (parsed.ok) saldos.set(pid, (saldos.get(pid) ?? 0n) + parsed.value);

    const day = diaLocalNoFuso(e.created_at, timeZone);
    if (!idSet.has(pid)) {
      if (!day || (day >= start && day <= end)) foraEquipeNoPeriodo.add(pid);
      continue;
    }

    const cur = acum.get(pid);
    if (!parsed.ok) {
      cur.entradas_valor_invalido += 1;
      continue;
    }
    if (!day) {
      cur.entradas_sem_data += 1;
      continue;
    }
    if (day < start || day > end) continue;

    const net = parsed.value;
    const cls = e.tax_classification;
    if (cls === 'partner_quota') {
      cur.comissao += net;
      if (e.source_type === 'subscription_cycle') cur.assinatura_registrada += net;
      cur.quantidade_lancamentos += 1;
    } else if (cls === 'bonus') {
      if (e.source_type === 'min_guarantee_topup') {
        cur.garantia_lote += net;
      } else {
        cur.bonus += net;
        cur.quantidade_lancamentos += 1;
      }
    } else if (cls === 'tip_exempt' || cls === 'tip_reversal') {
      cur.gorjetas += net;
      cur.quantidade_lancamentos += 1;
    } else if (cls === 'indemnity_no_show') {
      cur.indenizacao += net;
      cur.quantidade_lancamentos += 1;
    } else if (cls === 'advance_offset') {
      cur.vales += net;
      cur.quantidade_lancamentos += 1;
    } else if (cls === 'opening_balance') {
      cur.abertura_no_periodo += net;
    } else if (cls === 'payout' || cls === 'payout_reversal') {
      cur.repasses_no_periodo += net;
    } else {
      cur.classificacoes_desconhecidas += 1;
    }
  }

  const porProfissional = new Map();
  let somaMovimento = 0n;
  let somaSaldo = 0n;
  let comMovimento = 0;
  let bloqueioLinha = false;
  let totalSemData = 0;
  let totalValorInvalido = 0;
  let totalClassifDesconhecida = 0;
  let totalSubtotalNegativo = 0;
  let totalNaoOperacional = 0;

  for (const pid of idSet) {
    const cur = acum.get(pid);
    const saldo = saldos.get(pid) ?? 0n;
    somaSaldo += saldo;

    const ambiguidades = [];
    if (cur.entradas_sem_data > 0) {
      totalSemData += cur.entradas_sem_data;
      ambiguidades.push({
        codigo: 'ENTRADA_SEM_DATA_VALIDA',
        quantidade: cur.entradas_sem_data,
        bloqueante: true,
        mensagem: 'Há lançamentos no ledger sem data válida de registro; prévia indisponível.'
      });
    }
    if (cur.entradas_valor_invalido > 0) {
      totalValorInvalido += cur.entradas_valor_invalido;
      ambiguidades.push({
        codigo: 'VALOR_INVALIDO_NO_LEDGER',
        quantidade: cur.entradas_valor_invalido,
        bloqueante: true,
        mensagem: 'Há lançamentos com valor inválido no ledger; prévia indisponível.'
      });
    }
    if (cur.classificacoes_desconhecidas > 0) {
      totalClassifDesconhecida += cur.classificacoes_desconhecidas;
      ambiguidades.push({
        codigo: 'CLASSIFICACAO_DESCONHECIDA',
        quantidade: cur.classificacoes_desconhecidas,
        bloqueante: true,
        mensagem: 'Há lançamentos com classificação não reconhecida no período; prévia indisponível.'
      });
    }

    const disponivel = ambiguidades.length === 0;
    const movimento = disponivel ? (cur.comissao + cur.bonus + cur.gorjetas + cur.indenizacao + cur.vales) : null;
    if (!disponivel) bloqueioLinha = true;
    else {
      somaMovimento += movimento;
      if (cur.quantidade_lancamentos > 0) comMovimento += 1;
      if (cur.comissao < 0n || cur.gorjetas < 0n) {
        totalSubtotalNegativo += 1;
        ambiguidades.push({
          codigo: 'SUBTOTAL_NEGATIVO_NO_PERIODO',
          quantidade: 1,
          bloqueante: false,
          mensagem: 'Comissão ou gorjeta negativa no período (estornos superam ganhos); conferir antes de fechar.'
        });
      }
    }

    if (cur.abertura_no_periodo !== 0n || cur.garantia_lote !== 0n || cur.repasses_no_periodo !== 0n) {
      totalNaoOperacional += 1;
      ambiguidades.push({
        codigo: 'NAO_OPERACIONAL_NO_PERIODO',
        quantidade: 1,
        bloqueante: false,
        mensagem: 'Há abertura, garantia de lote ou repasse registrado nesta semana (excluído do movimento operacional e refletido no saldo atual).'
      });
    }

    porProfissional.set(pid, {
      disponivel,
      base_data: 'created_at',
      quantidade_lancamentos: cur.quantidade_lancamentos,
      comissao_centavos: cur.comissao.toString(),
      assinatura_registrada_centavos: cur.assinatura_registrada.toString(),
      bonus_centavos: cur.bonus.toString(),
      gorjetas_centavos: cur.gorjetas.toString(),
      indenizacao_centavos: cur.indenizacao.toString(),
      vales_centavos: cur.vales.toString(),
      movimento_periodo_centavos: movimento === null ? null : movimento.toString(),
      fora_operacional_no_periodo: {
        abertura_centavos: cur.abertura_no_periodo.toString(),
        garantia_lote_centavos: cur.garantia_lote.toString(),
        repasses_centavos: cur.repasses_no_periodo.toString()
      },
      ambiguidades
    });
  }

  const ambiguidadesPlano = [];
  if (semProfissional > 0) {
    ambiguidadesPlano.push({
      codigo: 'PROFISSIONAL_NAO_ATRIBUIDO',
      quantidade: semProfissional,
      bloqueante: true,
      mensagem: 'Há lançamentos no ledger da unidade sem profissional atribuído; total da prévia indisponível.'
    });
  }
  if (foraEquipeNoPeriodo.size > 0) {
    ambiguidadesPlano.push({
      codigo: 'PROFISSIONAL_FORA_DA_EQUIPE_ATIVA',
      quantidade: foraEquipeNoPeriodo.size,
      bloqueante: true,
      mensagem: 'Há movimentos no período para profissional fora da equipe ativa listada; total da prévia indisponível.'
    });
  }
  if (totalSemData > 0) {
    ambiguidadesPlano.push({
      codigo: 'ENTRADA_SEM_DATA_VALIDA',
      quantidade: totalSemData,
      bloqueante: true,
      mensagem: 'Há lançamentos sem data válida de registro no ledger; total da prévia indisponível.'
    });
  }
  if (totalValorInvalido > 0) {
    ambiguidadesPlano.push({
      codigo: 'VALOR_INVALIDO_NO_LEDGER',
      quantidade: totalValorInvalido,
      bloqueante: true,
      mensagem: 'Há lançamentos com valor inválido no ledger; total da prévia indisponível.'
    });
  }
  if (totalClassifDesconhecida > 0) {
    ambiguidadesPlano.push({
      codigo: 'CLASSIFICACAO_DESCONHECIDA',
      quantidade: totalClassifDesconhecida,
      bloqueante: true,
      mensagem: 'Há lançamentos com classificação não reconhecida no período; total da prévia indisponível.'
    });
  }
  if (totalSubtotalNegativo > 0) {
    ambiguidadesPlano.push({
      codigo: 'SUBTOTAL_NEGATIVO_NO_PERIODO',
      quantidade: totalSubtotalNegativo,
      bloqueante: false,
      mensagem: 'Há profissional com comissão ou gorjeta negativa no período.'
    });
  }
  if (totalNaoOperacional > 0) {
    ambiguidadesPlano.push({
      codigo: 'NAO_OPERACIONAL_NO_PERIODO',
      quantidade: totalNaoOperacional,
      bloqueante: false,
      mensagem: 'Abertura, garantia de lote ou repasses registrados na semana ficam separados do movimento operacional.'
    });
  }

  const planoDisponivel = !bloqueioLinha && semProfissional === 0 && foraEquipeNoPeriodo.size === 0;

  return {
    saldos,
    porProfissional,
    resumo: {
      disponivel: planoDisponivel,
      base_data: 'created_at',
      fuso: timeZone,
      somente_leitura: true,
      assinatura_estimada: false,
      profissionais_com_movimento: comMovimento,
      total_movimento_periodo_centavos: planoDisponivel ? somaMovimento.toString() : null,
      total_saldo_atual_centavos: somaSaldo.toString(),
      ambiguidades: ambiguidadesPlano
    }
  };
}

module.exports = { agruparPreviaPeriodoLedger, diaLocalNoFuso };
