// Intenções de caixa (sangria, suprimento e fechamento) guardadas no aparelho antes do envio, para
// sobreviver a queda de rede, recarga e sessão vencida. Uma por dia do caixa, operação, pessoa e empresa: a
// de ontem continua guardada, com o pedido e a data originais, e não prende o caixa de hoje.
// Guarda só o pedido; nunca token, nome ou e-mail da sessão.
// Não existe descarte: um envio sem resposta pode ser gravado a qualquer momento, e nem "não localizado" nem
// tempo decorrido provam o contrário. A intenção sai daqui só gravada, com todos os envios recusados ou com o
// cancelamento confirmado pelo servidor (fechamento).
import { chaveDoContexto } from './context-storage.js';
import { transacionar } from './checkout-pending.js';

const CAMPOS = {
  ajuste: ['tipo', 'valorCentavos', 'motivo', 'data', 'idempotencyKey'],
  fechamento: ['contadoDinheiroCentavos', 'fundoTrocoCentavos', 'observacao', 'data', 'idempotencyKey']
};

function dadosDaTentativa(operacao, dados) {
  const payload = {};
  for (const campo of CAMPOS[operacao]) if (dados[campo] !== undefined) payload[campo] = dados[campo];
  if (typeof payload.idempotencyKey !== 'string' || !payload.idempotencyKey || typeof payload.data !== 'string') throw new Error('Tentativa de caixa inválida.');
  return payload;
}

function lerRegistro(operacao, r) {
  if (typeof r?.id !== 'string' || !Number.isSafeInteger(r.semRecusa) || r.semRecusa < 1) throw new Error('Tentativa de caixa inválida.');
  return { id: r.id, payload: dadosDaTentativa(operacao, r.payload || {}), semRecusa: r.semRecusa, ...(r.cancelavel === true ? { cancelavel: true } : {}) };
}

// Todas ficam num só registro, para a decisão ser atômica entre abas. O formato anterior guardava uma só.
function lerPendentes(operacao, bruto) {
  if (bruto === undefined) return [];
  const guardado = JSON.parse(bruto);
  return (Array.isArray(guardado) ? guardado : [guardado]).map(r => lerRegistro(operacao, r));
}
const guardar = pendentes => (pendentes.length ? JSON.stringify(pendentes) : null);

export function criarRegistroDoCaixa({ transacao = transacionar } = {}) {
  async function executar(sessao, operacao, gravar, decidir) {
    const chave = chaveDoContexto(`caixa-${operacao}`, sessao);
    if (!chave || !CAMPOS[operacao]) throw new Error('Entre na sua conta e escolha uma empresa para usar o caixa.');
    try {
      return await transacao(chave, gravar, bruto => decidir(lerPendentes(operacao, bruto)));
    } catch (err) {
      throw new Error('O navegador não conseguiu guardar ou ler o lançamento neste aparelho, e nada foi enviado agora. Verifique o armazenamento e tente de novo.', { cause: err });
    }
  }

  return {
    listar: (sessao, operacao) => executar(sessao, operacao, false, pendentes => ({ retorno: pendentes })),

    // Sem `retomarId` abre uma intenção nova, só se não houver outra sem resolver no mesmo dia. Com ele, conta mais um
    // envio da MESMA intenção: o pedido guardado é o que vale, não o que a tela tem agora.
    async iniciar(sessao, operacao, dados, retomarId = null) {
      const nova = dadosDaTentativa(operacao, dados);
      const reserva = await executar(sessao, operacao, true, pendentes => {
        const pendente = pendentes.find(r => (retomarId ? r.id === retomarId : r.payload.data === nova.data));
        if (retomarId ? !pendente : pendente) return { retorno: { iniciou: false } };
        const r = pendente || { id: nova.idempotencyKey, payload: nova, semRecusa: 0 };
        r.semRecusa += 1;
        return { retorno: { ...r, iniciou: true }, registro: guardar(pendente ? pendentes : [...pendentes, r]) };
      });
      if (!reserva.iniciou) return reserva;
      let recusa;
      return {
        id: reserva.id, payload: reserva.payload, iniciou: true,
        // O servidor provou que este envio não gravou. A intenção só é solta quando nenhum outro ficou incerto.
        recusar() {
          recusa ??= executar(sessao, operacao, true, pendentes => {
            const r = pendentes.find(x => x.id === reserva.id);
            if (!r) return { retorno: false };
            r.semRecusa -= 1;
            return { retorno: r.semRecusa === 0, registro: guardar(pendentes.filter(x => x.semRecusa > 0)) };
          });
          return recusa;
        }
      };
    },

    // Guarda que esta tentativa só avança cancelando, para a opção sobreviver à recarga.
    oferecerCancelamento: (sessao, operacao, id) => executar(sessao, operacao, true, pendentes => {
      const r = pendentes.find(x => x.id === id);
      if (!r) return {};
      r.cancelavel = true;
      return { registro: guardar(pendentes) };
    }),

    // Solta só esta tentativa: já gravada ou com o cancelamento confirmado.
    confirmar: (sessao, operacao, id) => executar(sessao, operacao, true, pendentes => (
      pendentes.some(r => r.id === id) ? { registro: guardar(pendentes.filter(r => r.id !== id)) } : {}))
  };
}
