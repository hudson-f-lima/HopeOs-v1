// Comanda em andamento guardada neste aparelho, para sobreviver a fechar e reabrir o app.
// Uma por pessoa e empresa. Guarda só ids, quantidades e valores digitados: nunca nome, telefone ou token.
// Não é fonte de preço: ao recuperar, o catálogo e o servidor recalculam tudo no Simular.
// `rev` impede que uma janela sobrescreva ou feche a versão que outra já mudou.
// `chave` liga o rascunho ao envio de fechamento. Só checkout-pending.js põe, solta e apaga por ela, sempre na
// mesma transação da pendência.
import { chaveDoContexto } from './context-storage.js';

const VALIDADE_DO_RASCUNHO_MS = 24 * 60 * 60 * 1000;

export function lerRascunho(bruto) {
  if (bruto === undefined) return null;
  try {
    const r = JSON.parse(bruto);
    const valido = r?.v === 1 && typeof r.id === 'string' && Number.isSafeInteger(r.rev) && Number.isFinite(r.em) && Array.isArray(r.dados?.itens);
    return valido ? r : null;
  } catch (_) { return null; } // ilegível: não há o que recuperar, e a próxima gravação substitui
}

// Por que a comanda { id, rev } da tela não pode mais ser gravada nem enviada. null = pode.
export function conferirRascunho(guardado, { id, rev }) {
  if (guardado?.id !== id) return 'fechada';
  if (guardado.chave) return 'pendente';
  return guardado.rev === rev ? null : 'mudou';
}

export function soltarRascunho(guardado, chave) {
  if (guardado?.chave !== chave) return undefined;
  const { chave: _, ...solto } = guardado;
  return solto;
}

// O módulo vale também para relógio atrasado depois de salvar: a validade não se prolonga.
export const rascunhoExpirou = (r, agora) => Math.abs(agora - r.em) > VALIDADE_DO_RASCUNHO_MS;

export function novoRascunho() {
  return { id: crypto.getRandomValues(new Uint32Array(4)).join('-'), rev: 0 };
}

export function criarRegistroDeRascunhos(transacao) {
  async function executar(sessao, gravar, decidir) {
    const chave = chaveDoContexto('checkout-rascunho', sessao);
    if (!chave) throw new Error('Entre na sua conta e escolha uma empresa.');
    return transacao(chave, gravar, bruto => decidir(lerRascunho(bruto)));
  }

  return {
    // Só responde ok depois que o aparelho confirmou a gravação (a transação terminou).
    salvar(sessao, { id, rev }, dados, agora = Date.now()) {
      return executar(sessao, true, r => {
        let motivo = null;
        if (r?.chave) motivo = 'pendente';
        else if (rev || r?.id === id) motivo = conferirRascunho(r, { id, rev });
        else if (r && !rascunhoExpirou(r, agora)) motivo = 'outra';
        if (motivo) return { retorno: { ok: false, motivo } };
        return { retorno: { ok: true, rev: rev + 1 }, registro: JSON.stringify({ v: 1, id, rev: rev + 1, em: agora, dados }) };
      });
    },
    apagar: (sessao, { id, rev }) => executar(sessao, true, r => (
      r?.id === id && r.rev === rev && !r.chave ? { registro: null } : {}))
  };
}
