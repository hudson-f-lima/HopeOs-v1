import { chaveDoContexto } from './context-storage.js';
import { conferirRascunho, lerRascunho, rascunhoExpirou, soltarRascunho } from './checkout-rascunho.js';

const BANCO = 'hopeos.checkout';
const PENDENCIAS = 'pendentes';

// Preço combinado ou cortesia (D-150). Só aparece no item que tem: pendência sem ajuste continua idêntica.
const ajusteDoPedido = ({ tipo, valorCentavos }) => (tipo === 'cortesia' ? { tipo } : { tipo, valorCentavos });

export function dadosDoFechamento(body) {
  const { clienteId, idempotencyKey, itens, payments, carteira, gorjetaCentavos, descontoCentavos, agendamentoId, agendamentoIds } = body;
  const ids = Array.isArray(agendamentoIds) ? agendamentoIds.filter(Boolean) : [];
  return {
    clienteId: clienteId || null,
    idempotencyKey,
    ...(body.revisaoFinanceira ? { revisaoFinanceira: body.revisaoFinanceira } : {}),
    itens: itens.map(({ tipo, servicoId, produtoId, quantidade, profissionalId, assinaturaId, ajustePreco }) => (
      tipo === 'servico' ? { tipo, servicoId, profissionalId, assinaturaId, ...(ajustePreco ? { ajustePreco: ajusteDoPedido(ajustePreco) } : {}) } : { tipo, produtoId, quantidade, profissionalId }
    )),
    payments: payments.map(({ formaCode, valorCentavos }) => ({ formaCode, valorCentavos })),
    // Pendência gravada antes da D-146 não tem o campo e continua sem: o servidor precisa saber a diferença.
    ...(carteira === undefined ? {} : { carteira: carteira && { resgateCentavos: carteira.resgateCentavos, fiadoCentavos: carteira.fiadoCentavos,
      trocoCentavos: carteira.trocoCentavos, trocoFormaCode: carteira.trocoFormaCode } }),
    gorjetaCentavos,
    descontoCentavos,
    agendamentoId,
    ...(ids.length > 1 ? { agendamentoIds: ids } : {})
  };
}

function abrirBanco() {
  return new Promise((resolve, reject) => {
    const abertura = indexedDB.open(BANCO, 1);
    abertura.onupgradeneeded = () => abertura.result.createObjectStore(PENDENCIAS);
    abertura.onerror = () => reject(abertura.error);
    abertura.onsuccess = () => resolve(abertura.result);
  });
}

// Mesmo armazenamento para o caixa (caixa-pending.js), com chaves próprias por operação.
// Mesmo armazenamento para o rascunho da comanda (checkout-rascunho.js), com chave própria.
// Com uma lista de chaves, `decidir` recebe os valores na ordem e devolve `registros` na mesma ordem: a
// leitura e as gravações são uma transação só, que o navegador enfileira entre todas as janelas.
export async function transacionar(chave, gravar, decidir) {
  const banco = await abrirBanco();
  try {
    return await new Promise((resolve, reject) => {
      const tx = banco.transaction(PENDENCIAS, gravar ? 'readwrite' : 'readonly', { durability: 'strict' });
      const registros = tx.objectStore(PENDENCIAS);
      const chaves = [].concat(chave);
      const leituras = chaves.map(c => registros.get(c));
      let resultado;
      tx.oncomplete = () => resolve(resultado);
      tx.onabort = () => reject(tx.error);
      leituras.at(-1).onsuccess = () => { // os pedidos terminam na ordem em que foram feitos
        try {
          const valores = leituras.map(l => l.result);
          const decisao = decidir(Array.isArray(chave) ? valores : valores[0]);
          resultado = decisao.retorno;
          (Array.isArray(chave) ? decisao.registros || [] : [decisao.registro]).forEach((registro, i) => {
            if (registro === null) registros.delete(chaves[i]);
            else if (registro !== undefined) registros.put(registro, chaves[i]);
          });
        } catch (err) {
          tx.abort();
          reject(err);
        }
      };
    });
  } finally {
    banco.close();
  }
}

function lerRegistro(registro) {
  if (registro === undefined) return null;
  const lido = JSON.parse(registro);
  const envelope = lido && Object.hasOwn(lido, 'payload');
  const payload = envelope ? lido.payload : lido;
  if (!payload?.idempotencyKey || !Array.isArray(payload.itens) || !Array.isArray(payload.payments)) throw new Error('Registro de fechamento inválido.');
  // O formato sem contador pode conter um envio anterior de resultado incerto.
  const id = envelope ? lido.id : 'anterior';
  const semRecusa = envelope ? lido.semRecusa : 1;
  if (typeof id !== 'string' || !Number.isSafeInteger(semRecusa) || semRecusa < 1) throw new Error('Registro de fechamento inválido.');
  return { id, payload: dadosDoFechamento(payload), semRecusa };
}

function idDoRegistro() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-');
}

// A pendência e o rascunho da mesma comanda mudam sempre juntos: enviar marca o rascunho com a chave,
// recusar solta e confirmar apaga. Nenhuma janela vê um sem o outro.
export function criarRegistroDeFechamentos(transacao = transacionar) {
  async function executar(sessao, gravar, decidir) {
    const chave = chaveDoContexto('checkout', sessao);
    if (!chave) throw new Error('Entre na sua conta e escolha uma empresa para fechar a comanda.');
    try {
      return await transacao([chave, chaveDoContexto('checkout-rascunho', sessao)], gravar, ([pendencia, rascunho]) => {
        const { retorno, registro, rascunho: novo } = decidir(pendencia, lerRascunho(rascunho));
        return { retorno, registros: [registro, novo ? JSON.stringify(novo) : novo] };
      });
    } catch (err) {
      throw new Error('O navegador não conseguiu acessar o fechamento pendente. Verifique o armazenamento neste aparelho.', { cause: err });
    }
  }

  return {
    ler(sessao) {
      return executar(sessao, false, registro => ({ retorno: lerRegistro(registro)?.payload ?? null }));
    },
    // Ao abrir o app: o que há para continuar. Lê e limpa numa transação, para não confundir uma marca nova,
    // posta por outra janela no meio da leitura, com uma sobra.
    recuperar(sessao, agora = Date.now()) {
      return executar(sessao, true, (registro, rascunho) => {
        const pendente = lerRegistro(registro)?.payload ?? null;
        if (!rascunho) return { retorno: {} };
        if (rascunho.chave) {
          if (pendente?.idempotencyKey === rascunho.chave) return { retorno: { pendente } };
          // Marca e pendência andam juntas. Só a marca é uma janela da versão anterior, que confirmou sem conhecer
          // o rascunho: a comanda pode estar no caixa e não volta como nova.
          return { retorno: { orfa: true }, rascunho: null };
        }
        if (rascunhoExpirou(rascunho, agora)) return { retorno: { expirada: true }, rascunho: null };
        return { retorno: { rascunho } };
      });
    },
    // `comanda` é a identidade { id, rev } do rascunho que está na tela. Sem rev, ele nunca foi guardado e
    // nenhuma outra janela pode tê-lo.
    async iniciar(sessao, dados, retomando = false, comanda = null) {
      const payload = dadosDoFechamento(dados);
      const reserva = await executar(sessao, true, (registro, rascunho) => {
        const pendente = lerRegistro(registro);
        if (retomando ? pendente?.payload.idempotencyKey !== payload.idempotencyKey : pendente) {
          return { retorno: { payload: pendente?.payload ?? null, iniciou: false } };
        }
        if (!payload.idempotencyKey) throw new Error('O fechamento precisa de uma chave.');
        const motivo = !retomando && comanda?.rev ? conferirRascunho(rascunho, comanda) : null;
        if (motivo) return { retorno: { payload: null, iniciou: false, motivo } };
        const tentativa = pendente || { id: idDoRegistro(), payload, semRecusa: 0 };
        if (tentativa.semRecusa === Number.MAX_SAFE_INTEGER) throw new Error('Limite de tentativas atingido.');
        tentativa.semRecusa += 1;
        return {
          retorno: { ...tentativa, iniciou: true }, registro: JSON.stringify(tentativa),
          ...(!retomando && comanda?.rev ? { rascunho: { ...rascunho, chave: payload.idempotencyKey } } : {})
        };
      });
      if (!reserva.iniciou) return reserva;

      // Contamos envios em trânsito e incertos juntos. Um reload ou erro de rede
      // conserva o contador. Uma recusa comprovada finaliza só o envio desta aba.
      let recusa;
      return {
        payload: reserva.payload,
        iniciou: true,
        recusar() {
          recusa ??= executar(sessao, true, (registro, rascunho) => {
            const pendente = lerRegistro(registro);
            if (!pendente || pendente.id !== reserva.id) return { retorno: false };
            pendente.semRecusa -= 1;
            if (pendente.semRecusa) return { retorno: false, registro: JSON.stringify(pendente) };
            return { retorno: true, registro: null, rascunho: soltarRascunho(rascunho, pendente.payload.idempotencyKey) };
          });
          return recusa;
        }
      };
    },
    confirmar(sessao, dados) {
      const payload = dadosDoFechamento(dados);
      const confirmado = JSON.stringify(payload);
      return executar(sessao, true, (registro, rascunho) => {
        const pendente = lerRegistro(registro);
        return {
          registro: pendente && JSON.stringify(pendente.payload) === confirmado ? null : undefined,
          rascunho: rascunho?.chave === payload.idempotencyKey ? null : undefined
        };
      });
    }
  };
}
