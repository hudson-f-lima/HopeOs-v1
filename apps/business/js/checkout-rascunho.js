// Comanda em andamento guardada neste aparelho, para sobreviver a fechar e reabrir o app.
// Uma por pessoa e empresa. Guarda só ids, quantidades e valores digitados: nunca nome, telefone ou token.
// Não é fonte de preço: ao recuperar, o catálogo e o servidor recalculam tudo no Simular.
// `rev` impede que uma aba sobrescreva ou feche a versão que outra aba já mudou.
// `chave` marca a comanda enviada para fechamento: ela só volta a ser editável com recusa comprovada.
import { chaveDoContexto } from './context-storage.js';
import { transacionar } from './checkout-pending.js';

export const VALIDADE_DO_RASCUNHO_MS = 24 * 60 * 60 * 1000;

function lerRegistro(bruto) {
  if (bruto === undefined) return null;
  try {
    const r = JSON.parse(bruto);
    const valido = r?.v === 1 && typeof r.id === 'string' && Number.isSafeInteger(r.rev) && Number.isFinite(r.em) && Array.isArray(r.dados?.itens);
    return valido ? r : null;
  } catch (_) { return null; } // ilegível: não há o que recuperar, e a próxima gravação substitui
}

// O módulo vale também para relógio atrasado depois de salvar: a validade não se prolonga.
const expirou = (r, agora) => Math.abs(agora - r.em) > VALIDADE_DO_RASCUNHO_MS;

export function novoRascunho() {
  return { id: crypto.getRandomValues(new Uint32Array(4)).join('-'), rev: 0 };
}

export function criarRegistroDeRascunhos(transacao = transacionar) {
  async function executar(sessao, gravar, decidir) {
    const chave = chaveDoContexto('checkout-rascunho', sessao);
    if (!chave) throw new Error('Entre na sua conta e escolha uma empresa.');
    return transacao(chave, gravar, bruto => decidir(lerRegistro(bruto)));
  }
  const escrever = (retorno, registro) => ({ retorno, registro: JSON.stringify(registro) });

  return {
    async ler(sessao, agora = Date.now()) {
      const r = await executar(sessao, false, registro => ({ retorno: registro }));
      return r && { ...r, expirado: !r.chave && expirou(r, agora) };
    },
    // Só responde ok depois que o aparelho confirmou a gravação (a transação terminou).
    salvar(sessao, { id, rev }, dados, agora = Date.now()) {
      return executar(sessao, true, r => {
        if (r?.chave) return { retorno: { ok: false, motivo: 'pendente' } };
        if (rev && r?.id !== id) return { retorno: { ok: false, motivo: 'fechada' } };
        if (r && r.id !== id && !expirou(r, agora)) return { retorno: { ok: false, motivo: 'outra' } };
        if (r?.id === id && r.rev !== rev) return { retorno: { ok: false, motivo: 'mudou' } };
        return escrever({ ok: true, rev: rev + 1 }, { v: 1, id, rev: rev + 1, em: agora, dados });
      });
    },
    apagar: (sessao, { id, rev }) => executar(sessao, true, r => (r?.id === id && r.rev === rev && !r.chave ? { registro: null } : {})),
    // Antes de enviar o fechamento. Comanda que nunca foi guardada (rev 0) não tem cópia em outra aba.
    marcar(sessao, { id, rev }, chave) {
      if (!rev) return Promise.resolve({ ok: true });
      return executar(sessao, true, r => {
        if (r?.id !== id) return { retorno: { ok: false, motivo: 'fechada' } };
        if (r.chave) return { retorno: { ok: false, motivo: 'pendente' } };
        if (r.rev !== rev) return { retorno: { ok: false, motivo: 'mudou' } };
        return escrever({ ok: true }, { ...r, chave });
      });
    },
    // Conferida depois de a pendência existir e antes do envio: outra janela pode ter soltado a marca no intervalo.
    marcada: (sessao, chave) => executar(sessao, false, r => ({ retorno: r?.chave === chave })),
    desmarcar: (sessao, chave) => executar(sessao, true, r => {
      if (!r || r.chave !== chave) return {};
      delete r.chave;
      return escrever(undefined, r);
    }),
    // Fechamento confirmado: a comanda enviada não volta como rascunho.
    concluir: (sessao, chave) => executar(sessao, true, r => (r?.chave === chave ? { registro: null } : {}))
  };
}
