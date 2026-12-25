// Rate limit em memória (login e agendamento público). PARCIAL por natureza: zera no
// restart e não é compartilhado entre instâncias — a garantia real exige um store
// compartilhado (Red Team 2026-11, RT-21/RT-01).
//
// Cada chave guarda até max tentativas admitidas. Quando falta espaço, prioriza
// remover chaves expiradas ou abaixo do limite. Chaves saturadas ficam protegidas
// contra a rotação de e-mails e IPs.

const MAX_CHAVES_PADRAO = 10000;

function criarLimitador({ maxChaves = MAX_CHAVES_PADRAO } = {}) {
  const mapa = new Map(); // chave → { hits: number[], janelaMs, max }
  function compactar(agora) {
    for (const [chave, { hits, janelaMs, max }] of mapa) {
      if (hits.length < max || agora - hits[hits.length - max] >= janelaMs) {
        mapa.delete(chave);
        return;
      }
    }
  }
  function avaliar(chave, max, janelaMs, agora = Date.now()) {
    const atual = mapa.get(chave);
    if (max <= 0) return { excedeu: true, totalHits: 1, restanteMs: Math.max(1, janelaMs) };
    if (atual && atual.hits.length >= max) {
      const decorrido = agora - atual.hits[atual.hits.length - max];
      if (decorrido < janelaMs) {
        return { excedeu: true, totalHits: max + 1, restanteMs: Math.max(1, janelaMs - decorrido) };
      }
    }
    if (!atual && mapa.size >= maxChaves) {
      compactar(agora);
      if (mapa.size >= maxChaves) {
        return { excedeu: true, totalHits: max + 1, restanteMs: Math.max(1, janelaMs) };
      }
    }
    const hits = (atual?.hits || []).filter(t => agora - t < janelaMs);
    hits.push(agora);
    mapa.delete(chave); // reinsere no fim: ordem do Map = menos recente primeiro
    mapa.set(chave, { hits, janelaMs, max });
    const restanteMs = Math.max(1, janelaMs - (agora - hits[0]));
    return { excedeu: false, totalHits: hits.length, restanteMs };
  }
  return {
    avaliar,
    // Tentativas recusadas não ocupam memória nem prolongam a janela.
    excedeu(chave, max, janelaMs, agora = Date.now()) {
      return avaliar(chave, max, janelaMs, agora).excedeu;
    },
    apagar(chave) { mapa.delete(chave); },
    limpar() { mapa.clear(); },
    get tamanho() { return mapa.size; }
  };
}

// Adaptador mínimo da interface Store do express-rate-limit v8 sobre o mesmo limitador
// deslizante em memória (sem dependência nova, sem Redis; preserva teto de chaves e clock injetável).
function criarStoreLimiteJanela({ max, janelaMs, clock = Date.now, maxChaves = MAX_CHAVES_PADRAO }) {
  if (!(max > 0 && janelaMs > 0)) throw new Error('O teto da rota precisa ser positivo.');
  const limitador = criarLimitador({ maxChaves });
  return {
    localKeys: true,
    init() {},
    increment(key) {
      const { totalHits, restanteMs } = limitador.avaliar(key, max, janelaMs, clock());
      return { totalHits, resetTime: new Date(Date.now() + restanteMs) };
    },
    decrement() {},
    resetKey(key) { limitador.apagar(key); },
    resetAll() { limitador.limpar(); },
    get tamanho() { return limitador.tamanho; }
  };
}

// IPv6 por extenso (8 grupos) ou null.
function expandirIpv6(s) {
  if (!/^[0-9a-f:]+$/.test(s) || (s.match(/::/g) || []).length > 1) return null;
  const [cabeca, cauda] = s.split('::');
  const a = cabeca ? cabeca.split(':') : [];
  const b = cauda !== undefined && cauda !== '' ? cauda.split(':') : [];
  const grupos = cauda === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  if (grupos.length !== 8 || grupos.some(g => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return grupos.map(g => g.replace(/^0+(?=.)/, ''));
}

function chaveIp(ip) {
  const s = String(ip || '').trim().toLowerCase();
  const v4 = s.match(/^(?:::ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4) return v4[1];
  const grupos = expandirIpv6(s);
  if (!grupos) return s || 'desconhecido';
  return `${grupos.slice(0, 4).join(':')}::/64`;
}

module.exports = { criarLimitador, criarStoreLimiteJanela, chaveIp, chaveIpPublico: chaveIp, expandirIpv6, MAX_CHAVES_PADRAO };
