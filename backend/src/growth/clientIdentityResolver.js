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
    .filter(c => c.ativo !== false)
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  return { algum: doNumero.length > 0, ativos };
}

module.exports = { chaveNumero, clientesDoNumero };
