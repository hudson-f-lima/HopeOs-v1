// Consultas públicas do Brasil: CEP (BrasilAPI, reserva ViaCep), CNPJ e feriados nacionais (BrasilAPI).
// Só o backend chama o fornecedor (o CSP da PWA não libera outro host). Sai do servidor apenas o CEP, o CNPJ
// ou o ano: nenhum dado de cliente, tenant ou credencial. Fornecedor gratuito e sem SLA: timeout curto, cache
// em memória e erro 503 que a tela trata como "preencha à mão". Desligável por CONSULTAS_BRASIL_ENABLED=false.
const { createAppError } = require('../errors');
const { env } = require('../config/env');
const motor = require('../engines/consultasBrasil');

const BRASILAPI = 'https://brasilapi.com.br/api';
const VIACEP = 'https://viacep.com.br/ws';
const DIA_MS = 24 * 60 * 60 * 1000;
const TTL = { cep: 30 * DIA_MS, cnpj: 7 * DIA_MS, feriados: 30 * DIA_MS };
const MAX_CACHE = 500;

const indisponivel = () => createAppError('CONSULTA_INDISPONIVEL', 'Consulta indisponível agora. Preencha os dados à mão.', 503);

function hojeEm(timeZone, agora) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(agora).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

function createConsultasBrasil({
  fetchImpl = (...a) => fetch(...a), now = () => new Date(), timeoutMs = 4000,
  enabled = () => env.CONSULTAS_BRASIL_ENABLED, timeZone = () => env.APP_TIMEZONE || 'America/Sao_Paulo'
} = {}) {
  const cache = new Map(); // chave → { valor, expira }

  const lerCache = chave => {
    const c = cache.get(chave);
    if (!c) return undefined;
    if (c.expira <= now().getTime()) { cache.delete(chave); return undefined; }
    return c.valor;
  };
  const gravarCache = (chave, valor, ttl) => {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(chave, { valor, expira: now().getTime() + ttl });
  };

  // { status, json } ou lança indisponível (rede, timeout, JSON inválido). Nunca loga a URL (leva CEP/CNPJ).
  async function obter(url) {
    let res;
    try {
      res = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'HopeOS-API' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch (_) { throw indisponivel(); }
    if (res.status === 404) return { status: 404, json: null };
    if (!res.ok) return { status: res.status, json: null };
    try { return { status: res.status, json: await res.json() }; } catch (_) { throw indisponivel(); }
  }

  const ligado = () => { if (!enabled()) throw createAppError('CONSULTA_DESLIGADA', 'Consulta automática desligada. Preencha os dados à mão.', 503); };

  async function cep(entrada) {
    const valor = motor.normalizarCep(entrada);
    if (!valor) throw createAppError('CEP_INVALIDO', 'CEP inválido: informe os 8 dígitos.', 422, { field: 'cep' });
    ligado();
    const chave = `cep:${valor}`;
    const emCache = lerCache(chave);
    if (emCache) return emCache;
    let principal = null;
    try {
      const r = await obter(`${BRASILAPI}/cep/v2/${valor}`);
      if (r.json) principal = motor.cepDeBrasilApi(r.json, valor);
    } catch (_) { principal = null; }
    // Reserva: qualquer falha ou resposta vazia da BrasilAPI vai ao ViaCep. Os dois sem resultado → 404.
    let dados = principal ? { ...principal, fonte: 'brasilapi' } : null;
    if (!dados) {
      const r = await obter(`${VIACEP}/${valor}/json/`);
      if (r.status !== 404 && !r.json) throw indisponivel();
      const reserva = motor.cepDeViaCep(r.json, valor);
      if (!reserva) throw createAppError('CEP_NAO_ENCONTRADO', 'CEP não encontrado.', 404);
      dados = { ...reserva, fonte: 'viacep' };
    }
    gravarCache(chave, dados, TTL.cep);
    return dados;
  }

  async function cnpj(entrada) {
    const valor = motor.normalizarCnpj(entrada);
    if (!valor) throw createAppError('CNPJ_INVALIDO', 'CNPJ inválido: confira os 14 dígitos.', 422, { field: 'cnpj' });
    ligado();
    const chave = `cnpj:${valor}`;
    const emCache = lerCache(chave);
    if (emCache) return emCache;
    const r = await obter(`${BRASILAPI}/cnpj/v1/${valor}`);
    if (r.status === 404) throw createAppError('CNPJ_NAO_ENCONTRADO', 'CNPJ não encontrado na Receita Federal.', 404);
    const dados = r.json ? motor.cnpjDeBrasilApi(r.json, valor) : null;
    if (!dados) throw indisponivel();
    gravarCache(chave, dados, TTL.cnpj);
    return dados;
  }

  async function feriados(entrada) {
    const ano = motor.validarAno(entrada, hojeEm(timeZone(), now()));
    if (!ano) throw createAppError('ANO_INVALIDO', 'Ano inválido: use o ano anterior, o atual ou os dois seguintes.', 422, { field: 'ano' });
    ligado();
    const chave = `feriados:${ano}`;
    const emCache = lerCache(chave);
    if (emCache) return emCache;
    const r = await obter(`${BRASILAPI}/feriados/v1/${ano}`);
    const lista = r.json ? motor.feriadosDeBrasilApi(r.json, ano) : null;
    if (!lista) throw indisponivel();
    const dados = { ano, abrangencia: 'nacional', feriados: lista };
    gravarCache(chave, dados, TTL.feriados);
    return dados;
  }

  return { cep, cnpj, feriados, _cache: cache };
}

let atual = null;
const getConsultasBrasil = () => (atual || (atual = createConsultasBrasil()));
const setConsultasBrasil = s => { atual = s; };

module.exports = { createConsultasBrasil, getConsultasBrasil, setConsultasBrasil, hojeEm };
