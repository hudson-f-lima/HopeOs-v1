// Resumo do Painel (D-096). Na abertura, a face Clientes e "Precisa de você" vêm de UMA chamada,
// GET /painel/resumo, em que o servidor lê e calcula a retenção uma vez só (antes eram duas rotas, e
// /insights/oportunidades recalculava a retenção inteira). Cada parte traz o mesmo JSON da rota de detalhe
// (/insights/retention e /insights/oportunidades); a tela usa as mesmas funções de antes, só muda a fonte.
// Uma parte com erro vira a mesma exceção que a rota de detalhe daria (a mensagem do servidor); a outra segue.
import { api } from '../api.js';

const SEM_MOTIVO = 'Não foi possível carregar agora.';

// Devolve uma promessa por parte. Quem não usa uma parte não deixa rejeição solta no console.
export function pedirResumoDoPainel() {
  const pedido = api('/painel/resumo');
  const parte = nome => {
    const p = pedido.then(dados => {
      const r = dados && dados[nome];
      if (r && r.ok) return r.data;
      throw new Error((r && r.error && r.error.message) || SEM_MOTIVO);
    });
    p.catch(() => {});
    return p;
  };
  return { retencao: parte('retencao'), oportunidades: parte('oportunidades') };
}
