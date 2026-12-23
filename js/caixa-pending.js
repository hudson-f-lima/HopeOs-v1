// Intenções de caixa (sangria, suprimento e fechamento) guardadas no aparelho antes do envio, para
// sobreviver a queda de rede, recarga e sessão vencida. Uma por operação, pessoa e empresa.
// Guarda só o pedido; nunca token, nome ou e-mail da sessão.
// Não existe descarte: um envio sem resposta pode ser gravado a qualquer momento, e nem "não localizado" nem
// tempo decorrido provam o contrário. A intenção sai daqui só gravada ou com todos os envios recusados.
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

function lerRegistro(operacao, bruto) {
  if (bruto === undefined) return null;
  const r = JSON.parse(bruto);
  if (typeof r?.id !== 'string' || !Number.isSafeInteger(r.semRecusa) || r.semRecusa < 1) throw new Error('Tentativa de caixa inválida.');
  return { id: r.id, payload: dadosDaTentativa(operacao, r.payload || {}), semRecusa: r.semRecusa };
}

export function criarRegistroDoCaixa({ transacao = transacionar } = {}) {
  async function executar(sessao, operacao, gravar, decidir) {
    const chave = chaveDoContexto(`caixa-${operacao}`, sessao);
    if (!chave || !CAMPOS[operacao]) throw new Error('Entre na sua conta e escolha uma empresa para usar o caixa.');
    try {
      return await transacao(chave, gravar, bruto => decidir(lerRegistro(operacao, bruto)));
    } catch (err) {
      throw new Error('O navegador não conseguiu guardar ou ler o lançamento neste aparelho, e nada foi enviado agora. Verifique o armazenamento e tente de novo.', { cause: err });
    }
  }

  return {
    ler: (sessao, operacao) => executar(sessao, operacao, false, r => ({ retorno: r })),

    // Sem `retomarId` abre uma intenção nova, só se não houver outra sem resolver. Com ele, conta mais um
    // envio da MESMA intenção: o pedido guardado é o que vale, não o que a tela tem agora.
    async iniciar(sessao, operacao, dados, retomarId = null) {
      const nova = dadosDaTentativa(operacao, dados);
      const reserva = await executar(sessao, operacao, true, pendente => {
        if (retomarId ? pendente?.id !== retomarId : pendente) return { retorno: { iniciou: false } };
        const r = pendente || { id: nova.idempotencyKey, payload: nova, semRecusa: 0 };
        r.semRecusa += 1;
        return { retorno: { ...r, iniciou: true }, registro: JSON.stringify(r) };
      });
      if (!reserva.iniciou) return reserva;
      let recusa;
      return {
        id: reserva.id, payload: reserva.payload, iniciou: true,
        // O servidor provou que este envio não gravou. A intenção só é solta quando nenhum outro ficou incerto.
        recusar() {
          recusa ??= executar(sessao, operacao, true, r => {
            if (!r || r.id !== reserva.id) return { retorno: false };
            r.semRecusa -= 1;
            return { retorno: r.semRecusa === 0, registro: r.semRecusa === 0 ? null : JSON.stringify(r) };
          });
          return recusa;
        }
      };
    },

    confirmar: (sessao, operacao, id) => executar(sessao, operacao, true, r => (r?.id === id ? { registro: null } : {}))
  };
}
