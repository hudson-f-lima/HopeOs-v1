const { randomUUID } = require('node:crypto');
const { normalizarWhatsapp } = require('../engines/ReminderEngine');

// Chave do número para limite, trava e dedup (Red Team 2026-11, RT-02): celular
// escrito sem o 9º dígito (DDD + 8 dígitos começando em 6–9) é a mesma linha que
// DDD + 9 + 8 dígitos. Fixo (2–5) continua como está.
function chaveNumero(numero) {
  const s = String(numero || '');
  return /^55\d{2}[6-9]\d{7}$/.test(s) ? `${s.slice(0, 4)}9${s.slice(4)}` : s;
}

// Cliente pelo número normalizado dos dois lados (clientes.whatsapp é texto livre).
// O nome cadastrado nunca é alterado nem devolvido.
function clientesDoNumero(clientes, numero) {
  const doNumero = clientes.filter(c => chaveNumero(normalizarWhatsapp(c.whatsapp || c.telefone)) === numero);
  const ativos = doNumero
    .filter(c => c.ativo !== false && !c.merged_into_client_id)
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  return { algum: doNumero.length > 0, ativos };
}

// Como pg_trgm: cada palavra tem dois espaços iniciais, um final e trigramas distintos.
function trigramas(nome) {
  const conjunto = new Set();
  for (const palavra of nome.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) {
    const chars = [...('  ' + palavra + ' ')];
    for (let i = 2; i < chars.length; i++) conjunto.add(chars.slice(i - 2, i + 1).join(''));
  }
  return conjunto;
}

function resolvePublicBookingClient(clientes, empresaId, numero, nome, perfilVinculadoId = null) {
  const { algum, ativos } = clientesDoNumero(clientes.filter(c => c.empresa_id === empresaId), numero);
  if (perfilVinculadoId) {
    const perfil = ativos.find(c => c.id === perfilVinculadoId && c.shared_phone_family);
    return { ativos, clienteId: perfilVinculadoId, existente: Boolean(perfil), recusado: !perfil, dedup: 'existente' };
  }
  const entrada = trigramas(nome);
  let escolhido = null;
  let melhor = 0;
  let empate = false;
  for (const c of ativos) {
    const cadastrado = trigramas(c.nome);
    let comuns = 0;
    for (const t of cadastrado) if (entrada.has(t)) comuns++;
    const similaridade = Math.fround(comuns / (entrada.size + cadastrado.size - comuns || 1));
    if (similaridade >= Math.fround(0.72) && similaridade >= melhor) {
      empate = similaridade === melhor;
      melhor = similaridade;
      escolhido = c;
    }
  }
  return {
    ativos, recusado: (algum && !ativos.length) || empate,
    clienteId: escolhido?.id ?? randomUUID(), existente: Boolean(escolhido),
    dedup: escolhido ? 'existente' : ativos.length ? 'familiar' : 'novo'
  };
}

module.exports = { chaveNumero, resolvePublicBookingClient };
