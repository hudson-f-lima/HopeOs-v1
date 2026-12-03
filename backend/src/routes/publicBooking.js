// Agendamento online pelo cliente — fase SEM migration (docs/planning/AGENDAMENTO_ONLINE_DRAFT.md).
//
// Superfície pública, sem autenticação. Regras deste arquivo:
// - O tenant vem SÓ do servidor: do slug que o salão gravou em empresas.online_slug com o
//   link ligado (migration 016, D-037) ou, na falta dele, do mapa slug → empresa da env
//   PUBLIC_BOOKING_LINKS (opção B do draft). Nada do cliente escolhe empresa. Slug que não
//   está em nenhum dos dois, ou está no banco com o link desligado, responde 404: a feature
//   nasce desligada.
// - Antecedência, janela, máximo de horários futuros por número e exibição de preço vêm da
//   linha do salão (016); a env só vale antes da 016 ou para coluna ausente.
// - O contexto público (req.publicBooking) nunca vira req.auth e nunca passa por
//   authorize(); este router só expõe os 3 endpoints abaixo.
// - Respostas mínimas: nada de WhatsApp, comissão, clientes ou ids de agendamento.
// - Recusas por régua de faltas, limite por número e teto diário usam a MESMA
//   resposta (não revelam histórico de quem é dono do número).
// - Montado em app.js ANTES do express.json global e do requireAuth, com corpo de 10 kB.
const express = require('express');
const { env } = require('../config/env');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { buildSlotsDoDia, resolveDuracaoMin, agoraNoFuso, aplicarPolitica } = require('../engines/SlotEngine');
const { combinar, validarEtapas, livresDoProfissional, habilitadoPor, duracaoDe } = require('../engines/AtendimentoEngine');
const { normalizarWhatsapp } = require('../engines/ReminderEngine');
const { prazoCancelamentoMin, antecedenciaOnlineMin, violaIntervaloOnline } = require('../engines/AgendaPoliticaEngine');
const { computeReguaFaltas } = require('../engines/NoShowLadder');
const { timeToMinutes, minutesToTime } = require('../engines/ScheduleEngine');
const { lerFoto } = require('../services/ProfissionalFotoStorage');
const { lerLogo } = require('../services/EmpresaLogoStorage');
const { identidadePublica, gerarCssTema } = require('../services/BrandThemeService');
const { criarLimitador, chaveIpPublico } = require('../security/rateLimit');
const crypto = require('crypto');
const { TOKEN_RE, gerarToken, hashToken, instanteLocal, criarAcesso, moverAcessos } = require('../services/AcessoAgendamento');
const { registrarEventoAgenda } = require('../services/AgendaEventosService');
const { validarAssinatura } = require('../notifications/lembretes');
const { criarCanalPush } = require('../notifications/canais');
const { getAuthProvider } = require('../auth/provider');

const router = express.Router();

function extrairBearerOpcional(req) {
  const h = String((req && req.headers && req.headers.authorization) || '').trim();
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1] : null;
}

function pareceJwt(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
}

function igualSeguro(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

// Identidade opcional do cliente autenticado durante o POST /api/public/agendar/:slug (D-118).
// Visitante sem token (ou token inválido) continua agendando normalmente como guest-first.
async function resolverClienteAutenticadoOpcional(req) {
  const token = extrairBearerOpcional(req);
  if (!token || !pareceJwt(token) || (env.API_ACCESS_TOKEN && igualSeguro(token, env.API_ACCESS_TOKEN))) return null;
  try {
    const user = await getAuthProvider().getUser(token);
    if (!user || !user.id) return null;
    const conta = await new SupabaseRepository(null).getClienteConta(user.id).catch(() => null);
    if (conta && conta.ativo === false) return null;
    return user;
  } catch (_) {
    return null;
  }
}

async function vincularAgendamentosDaSessao(repo, user, { nome, whatsapp, clienteId, agendamentos }) {
  if (!user || !user.id || !clienteId || !Array.isArray(agendamentos) || !agendamentos.length) return;
  try {
    const rootRepo = new SupabaseRepository(null);
    const existente = await rootRepo.getClienteConta(user.id);
    if (!existente) {
      await rootRepo.upsertClienteConta({
        userId: user.id,
        email: user.email || null,
        nome: nome || (user.email ? user.email.split('@')[0] : 'Cliente'),
        whatsapp: whatsapp || undefined
      });
    }
    for (const ag of agendamentos) {
      if (!ag || !ag.id) continue;
      await repo.vincularReservaCliente({
        userId: user.id,
        clienteId,
        agendamentoId: ag.id,
        grupoId: ag.grupo_id || null,
        origem: 'sessao_autenticada'
      });
    }
  } catch (err) {
    console.error('[agendar] vínculo automático de reserva na conta cliente falhou:', erroParaLog(err));
  }
}

const TIPO_EVENTO = 'origem_link_publico';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HORA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const NOME_RE = /^[\p{L}\p{M}][\p{L}\p{M}' .-]*$/u;
const MAX_SERVICOS_PUBLICO = 4;
const LIMITE_AVALIACOES_PUBLICO = 5000;
const MAX_OPCOES_PUBLICO = 40;
const CAMPOS_POST = ['servicoId', 'profissionalId', 'data', 'horario', 'nome', 'whatsapp', 'consentimento', 'website', 'versaoOferta'];
const CAMPOS_POST_MULTI = ['data', 'etapas', 'nome', 'whatsapp', 'consentimento', 'website', 'versaoOferta'];
const CAMPOS_ETAPA_POST = ['servicoId', 'profissionalId', 'horario'];
const CAMPOS_OPCOES = ['data', 'itens', 'profissionalUnicoId'];
const CAMPOS_ITEM_OPCAO = ['servicoId', 'profissionalId'];
// Valor de profissionalId para "sem preferência": o servidor escolhe quem atende.
const SEM_PREFERENCIA = 'qualquer';
// Status que ainda vão acontecer (contam no limite de agendamentos futuros por número).
const STATUS_FUTUROS = ['agendado', 'confirmado', 'aguardando', 'em_atendimento'];

// ---------------------------------------------------------------------------
// Erros públicos: mensagem neutra, sem details (nada de ids de conflito etc.).
function erroPublico(code, statusCode, message) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  err.publico = true;
  return err;
}
const naoEncontrado = () => erroPublico('NOT_FOUND', 404, 'Não encontrado.');
const dadosInvalidos = () => erroPublico('DADOS_INVALIDOS', 422, 'Dados inválidos.');
const indisponivel = () => erroPublico('INDISPONIVEL', 422, 'Serviço ou profissional indisponível para agendamento online.');
const horarioIndisponivel = () => erroPublico('HORARIO_INDISPONIVEL', 422, 'Esse horário não está disponível. Escolha outro.');
const horarioOcupado = () => erroPublico('HORARIO_OCUPADO', 409, 'Esse horário acabou de ser ocupado. Escolha outro.');
const muitasTentativas = () => erroPublico('MUITAS_TENTATIVAS', 429, 'Muitas tentativas. Aguarde alguns minutos.');
// Única resposta para régua de faltas, limite por número, cliente inativo e teto diário.
const agendamentoOnlineRecusado = () => erroPublico('AGENDAMENTO_ONLINE_INDISPONIVEL', 422,
  'Não foi possível concluir o agendamento online. Fale com o salão pelo WhatsApp.');

// ---------------------------------------------------------------------------
// Configuração (lida a cada requisição; o parse é memorizado pelo texto da env).
const num = (v, padrao) => (Number.isFinite(Number(v)) ? Number(v) : padrao);
let cacheLinks = { raw: null, mapa: new Map() };
function linksPublicos() {
  const raw = String(env.PUBLIC_BOOKING_LINKS || '');
  if (raw === cacheLinks.raw) return cacheLinks.mapa;
  const mapa = new Map();
  if (raw.trim()) {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [slug, id] of Object.entries(obj)) {
          if (SLUG_RE.test(slug) && typeof id === 'string' && UUID_RE.test(id)) mapa.set(slug, id.toLowerCase());
          else console.warn(`[agendar] PUBLIC_BOOKING_LINKS: entrada ignorada (slug ou empresa inválidos): ${String(slug).slice(0, 60)}`);
        }
      }
    } catch (_) {
      console.warn('[agendar] PUBLIC_BOOKING_LINKS não é JSON válido: agendamento online desligado.');
    }
  }
  cacheLinks = { raw, mapa };
  return mapa;
}

// Relógio injetável só para testes (datas fixas, sem depender de new Date()).
let relogio = () => new Date();
function setRelogioParaTestes(fn) { relogio = typeof fn === 'function' ? fn : () => new Date(); }

function somarDias(data, n) {
  const [y, m, d] = data.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function dataValida(data) {
  if (typeof data !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return false;
  const t = Date.parse(`${data}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === data;
}

// "Agora" no fuso da operação, o primeiro instante agendável (agora + antecedência)
// e o último dia da janela. Calculado uma vez por requisição.
function limitesDoMomento(cfg) {
  const agora = agoraNoFuso(env.APP_TIMEZONE, relogio());
  const total = agora.minuto + cfg.antecedenciaMin;
  const minimo = { data: somarDias(agora.data, Math.floor(total / 1440)), minuto: total % 1440 };
  return { agora, minimo, ultimoDia: somarDias(agora.data, cfg.janelaDias), janelaDias: cfg.janelaDias };
}

// Regras do salão (016) com a env como reserva: coluna ausente (antes da 016) ou fora da faixa
// do banco cai no valor da env, que cai no padrão.
function inteiroNaFaixa(v, min, max) {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}
function configOnline(empresa) {
  const e = empresa || {};
  return {
    antecedenciaMin: inteiroNaFaixa(e.online_antecedencia_min, 0, 10080) ?? Math.max(0, num(env.PUBLIC_BOOKING_ANTECEDENCIA_MIN, 120)),
    janelaDias: inteiroNaFaixa(e.online_janela_dias, 1, 180) ?? Math.max(0, num(env.PUBLIC_BOOKING_JANELA_DIAS, 30)),
    maxFuturos: inteiroNaFaixa(e.online_max_futuros, 1, 10) ?? num(env.PUBLIC_BOOKING_MAX_FUTUROS_POR_NUMERO, 2),
    cancelamentoPrazoMin: inteiroNaFaixa(e.online_cancelamento_prazo_min, 0, 10080) ?? 120,
    mostrarPreco: e.online_mostrar_preco !== false
  };
}

// Preço e duração de quem atende: override do profissional por serviço > serviço (a mesma
// regra do checkout, CheckoutInputResolver, e da agenda, SlotEngine).
function overrideDe(servico, profissional) {
  let ov = profissional && profissional.overrides;
  if (typeof ov === 'string') { try { ov = JSON.parse(ov); } catch (_) { ov = {}; } }
  return (ov && servico && ov[servico.id]) || {};
}
function precoDe(servico, profissional) {
  const ov = overrideDe(servico, profissional);
  const valido = x => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x)) && Number(x) >= 0;
  const v = [ov.valor_centavos, ov.valorCentavos, servico.valor_centavos].find(valido);
  return v === undefined ? 0 : Math.round(Number(v));
}

// Aviso de privacidade com o controlador do salão (razão social, CNPJ, contato). O hash curto
// vai no evento de origem: prova qual texto o cliente viu sem copiar os dados em cada evento.
function avisoDoSalao(empresa) {
  const cnpj = /^\d{14}$/.test(String(empresa.cnpj || ''))
    ? String(empresa.cnpj).replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : null;
  const controlador = {
    nome: String(empresa.razao_social || '').trim() || String(empresa.nome || '').trim() || null,
    cnpj,
    contato: String(empresa.privacidade_contato || '').trim() || null
  };
  const versao = env.PUBLIC_BOOKING_AVISO_VERSAO;
  const hash = crypto.createHash('sha256').update(JSON.stringify([versao, controlador])).digest('hex').slice(0, 16);
  return { versao, controlador, hash };
}

function primeiroNome(nome) {
  return String(nome || '').trim().split(/\s+/)[0] || '';
}

// IP minimizado para o registro de origem (LGPD): IPv4 /24, IPv6 /48.
function ipTruncado(ip) {
  const s = String(ip || '');
  const v4 = s.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (!s.includes(':')) return null;
  const [cabeca, cauda] = s.split('::');
  const a = cabeca ? cabeca.split(':') : [];
  const b = cauda !== undefined && cauda !== '' ? cauda.split(':') : [];
  const grupos = cauda === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return `${grupos.slice(0, 3).map(g => g || '0').join(':')}::/48`;
}

// ---------------------------------------------------------------------------
// Rate limit em memória (mesmo módulo do login, security/rateLimit.js). PARCIAL: zera
// no restart e não é compartilhado entre instâncias. IPv4 por /24 e IPv6 por /64, e teto
// de memória sem "zerar tudo" (Red Team 2026-11, RT-01; produção 2026-11-16, RTP-01).
const tentativas = criarLimitador();
const excedeu = (chave, max, janelaMs) => tentativas.excedeu(chave, max, janelaMs);
function resetRateLimitPublico() { tentativas.limpar(); }

// Chave do número para limite, trava e dedup (Red Team 2026-11, RT-02): celular
// escrito sem o 9º dígito (DDD + 8 dígitos começando em 6–9) é a mesma linha que
// DDD + 9 + 8 dígitos. Fixo (2–5) continua como está.
function chaveNumero(numero) {
  const s = String(numero || '');
  return /^55\d{2}[6-9]\d{7}$/.test(s) ? `${s.slice(0, 4)}9${s.slice(4)}` : s;
}

// Log sem PII (RT-10): erros do banco repetem a linha (WhatsApp, nome) na mensagem e
// no detail. Registra só o código e a mensagem com sequências numéricas e o trecho
// "Key (...)=(...)" mascarados; nunca o objeto inteiro.
function erroParaLog(err) {
  const msg = String((err && err.message) || err || '')
    .replace(/Key \(.*$/s, 'Key (…)')
    .replace(/\d[\d\s().-]{6,}\d/g, '[num]')
    .slice(0, 200);
  return `${(err && err.code) || 'sem_codigo'} ${msg}`;
}

function limitarPorIp(tipo) {
  return (req, res, next) => {
    const [max, janelaMs] = tipo === 'post'
      ? [num(env.PUBLIC_BOOKING_RATE_POST_IP_MAX, 10), 3600e3]
      : tipo === 'link'
        ? [num(env.PUBLIC_BOOKING_RATE_LINK_MAX, 30), 60e3]
        : [num(env.PUBLIC_BOOKING_RATE_GET_MAX, 60), 60e3];
    if (excedeu(`${tipo}|${chaveIpPublico(req.ip)}`, max, janelaMs)) return next(muitasTentativas());
    next();
  };
}

// Serializa os POSTs do mesmo número no mesmo salão (nesta instância): evita dois
// cadastros do mesmo cliente e furar o limite de futuros por corrida. PARCIAL: a
// garantia real é índice único / RPC com advisory lock (migration, fase D).
const travas = new Map();
async function comTrava(chave, fn) {
  const anterior = travas.get(chave) || Promise.resolve();
  let liberar;
  const atual = new Promise(r => { liberar = r; });
  const cadeia = anterior.then(() => atual);
  travas.set(chave, cadeia);
  await anterior;
  try { return await fn(); } finally {
    liberar();
    if (travas.get(chave) === cadeia) travas.delete(chave);
  }
}

// ---------------------------------------------------------------------------
// Tenant: só do servidor (banco 016 > mapa da env). Slug desconhecido ou desligado = 404
// igual. O resultado do banco fica 30 s em memória (inclusive "não existe", com teto de
// entradas) para um robô com slugs aleatórios não virar uma consulta por requisição; salvar a
// configuração em Conta limpa o cache desta instância.
const CACHE_SLUG_MS = 30e3;
const CACHE_SLUG_MAX = 500;
const cacheSlug = new Map();
function limparCacheSlug() { cacheSlug.clear(); }
async function slugNoBanco(slug) {
  const agora = Date.now();
  const hit = cacheSlug.get(slug);
  if (hit && hit.ate > agora) return hit.valor;
  let valor;
  try {
    const linha = await new SupabaseRepository(null).empresaOnlinePorSlug(slug);
    valor = linha ? { empresaId: String(linha.id).toLowerCase(), ativo: linha.online_ativo === true } : null;
  } catch (err) {
    // Antes da 016 a coluna não existe: segue só com o mapa da env, sem guardar no cache.
    console.warn('[agendar] slug no banco indisponível:', erroParaLog(err));
    return undefined;
  }
  if (cacheSlug.size >= CACHE_SLUG_MAX) cacheSlug.delete(cacheSlug.keys().next().value);
  cacheSlug.set(slug, { valor, ate: agora + CACHE_SLUG_MS });
  return valor;
}

async function resolverSalao(req) {
  const slug = String(req.params.slug || '').toLowerCase();
  if (!SLUG_RE.test(slug)) throw naoEncontrado();
  const doBanco = await slugNoBanco(slug);
  let empresaId;
  let fonte;
  if (doBanco) {
    // O slug é do salão no banco: vale o liga/desliga dele, mesmo que a env também o tenha.
    if (!doBanco.ativo) throw naoEncontrado();
    empresaId = doBanco.empresaId;
    fonte = 'banco';
  } else {
    empresaId = linksPublicos().get(slug);
    fonte = 'env';
  }
  if (!empresaId || !UUID_RE.test(empresaId)) throw naoEncontrado();
  req.publicBooking = { empresa_id: empresaId, slug, fonte };
  return new SupabaseRepository(empresaId);
}

async function resolverEmpresaPorSlug(slugBruto) {
  const slug = String(slugBruto || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return null;
  const doBanco = await slugNoBanco(slug);
  let empresaId;
  if (doBanco) {
    if (!doBanco.ativo) return null;
    empresaId = doBanco.empresaId;
  } else {
    empresaId = linksPublicos().get(slug);
  }
  return empresaId && UUID_RE.test(empresaId) ? empresaId : null;
}

// Catálogo público: serviços ativos com pelo menos um profissional ativo vinculado
// (profissional_servicos). Toda leitura é filtrada pela empresa do slug.
async function carregarCatalogo(repo) {
  // D-058: versão da escala lida ANTES da disponibilidade; se mudar até gravar, o banco recusa.
  const dispVersao = repo.versaoDisponibilidade ? await repo.versaoDisponibilidade().catch(() => null) : null;
  // A empresa vem com a disponibilidade (D-033): o mesmo cálculo da recepção.
  const [empresa, servicos, profissionais, vinculos] = await Promise.all([
    repo.empresaComDisponibilidade(),
    repo.list('servicos', { empresa_id: repo.empresaId }),
    repo.list('profissionais', { empresa_id: repo.empresaId }),
    repo.list('profissional_servicos', { empresa_id: repo.empresaId })
  ]);
  if (!empresa) throw naoEncontrado();
  const servicosAtivos = servicos.filter(s => s.ativo !== false);
  const profAtivos = new Map(profissionais.filter(p => p.ativo !== false && p.aceita_online !== false).map(p => [p.id, p]));
  const porNome = (a, b) => String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR');
  const porOrdemProf = (a, b) => (Number(a.ordem_agenda ?? 100) - Number(b.ordem_agenda ?? 100)) || porNome(a, b);
  const ofertas = servicosAtivos.map(servico => {
    const ids = [...new Set(vinculos.filter(v => v.servico_id === servico.id).map(v => v.profissional_id))];
    return { servico, profissionais: ids.filter(id => profAtivos.has(id)).map(id => profAtivos.get(id)).sort(porOrdemProf) };
  }).filter(o => o.profissionais.length).sort((a, b) => porNome(a.servico, b.servico));
  const profissionaisAtivos = [...profAtivos.values()].sort(porOrdemProf);
  return { empresa, servicosAtivos, profissionaisAtivos, vinculos, ofertas, cfg: configOnline(empresa), aviso: avisoDoSalao(empresa), dispVersao };
}

// Horários livres para o público: mesmo motor do GET /agenda/slots, com "agora"
// deslocado pela antecedência mínima e a janela máxima de dias. Só horários.
// Na remarcação pelo link pessoal, `ignorarId` é o próprio horário (não ocupa a si mesmo) e
// `duracaoFixa` é a duração já marcada.
async function slotsDoProfissional(repo, cat, servico, profissional, data, lim, { ignorarId = null, duracaoFixa } = {}) {
  const duracaoMin = duracaoFixa || resolveDuracaoMin({ servico, profissional });
  if (data < lim.minimo.data || data > lim.ultimoDia) return { profissional, duracaoMin, slots: [], ocupacao: 0 };
  const agendamentos = (await repo.list('agendamentos', { empresa_id: repo.empresaId, profissional_id: profissional.id, data }))
    .filter(a => a.id !== ignorarId);
  const r = buildSlotsDoDia({
    data, profissional, empresa: cat.empresa, servico, servicosAtivos: cat.servicosAtivos, agendamentos, agora: lim.minimo,
    // D-069: no link (reserva e remarcação), a grade parte do início de cada janela livre e anda
    // pela duração efetiva do serviço para o profissional. A recepção (GET /agenda/slots) não passa isto.
    gradePorDuracao: true, duracaoMin: duracaoFixa
  });
  const piso = data === lim.minimo.data ? lim.minimo.minuto : -1;
  // Política de sugestão (D-054): no link, só o que a política oferece (e a gravação usa a mesma lista).
  const slots = [...new Set(aplicarPolitica(r.slots, r.politica, 'online').map(s => s.horario))].filter(h => timeToMinutes(h) >= piso);
  const ocupacao = agendamentos.filter(a => STATUS_FUTUROS.includes(a.status)).length;
  return { profissional, duracaoMin: r.duracaoMin, slots, ocupacao };
}

// Antecedência própria do serviço (D-049, 024): ex. química só com 24 h. Sem ela, a do salão.
function limiteDoServico(cat, servico, lim) {
  const ant = antecedenciaOnlineMin(cat.empresa, servico, cat.cfg.antecedenciaMin);
  return ant === cat.cfg.antecedenciaMin ? lim : limitesDoMomento({ ...cat.cfg, antecedenciaMin: ant });
}

function limiteDaVisita(cat, servicos, limSalao) {
  const ant = Math.max(cat.cfg.antecedenciaMin, ...servicos.map(s => antecedenciaOnlineMin(cat.empresa, s, cat.cfg.antecedenciaMin)));
  return ant === cat.cfg.antecedenciaMin ? limSalao : limitesDoMomento({ ...cat.cfg, antecedenciaMin: ant });
}

// profissionalId = SEM_PREFERENCIA: horários de qualquer profissional do serviço. Para gravar,
// `escolhido(horario)` devolve quem atende: o de agenda mais leve no dia, depois o nome.
async function slotsPublicos(repo, cat, { servicoId, profissionalId, data }, limSalao) {
  const oferta = cat.ofertas.find(o => o.servico.id === servicoId);
  if (!oferta) throw indisponivel();
  const servico = oferta.servico;
  const lim = limiteDoServico(cat, servico, limSalao);
  if (profissionalId !== SEM_PREFERENCIA) {
    const profissional = oferta.profissionais.find(p => p.id === profissionalId);
    if (!profissional) throw indisponivel();
    const r = await slotsDoProfissional(repo, cat, servico, profissional, data, lim);
    return { servico, ...r, candidatos: oferta.profissionais, escolhido: h => (r.slots.includes(h) ? r : null) };
  }
  const porProf = await Promise.all(oferta.profissionais.map(p => slotsDoProfissional(repo, cat, servico, p, data, lim)));
  const slots = [...new Set(porProf.flatMap(r => r.slots))].sort((a, b) => timeToMinutes(a) - timeToMinutes(b));
  const escolhido = h => porProf.filter(r => r.slots.includes(h))
    .sort((a, b) => a.ocupacao - b.ocupacao || String(a.profissional.nome || '').localeCompare(String(b.profissional.nome || ''), 'pt-BR'))[0] || null;
  const duracoes = porProf.map(r => r.duracaoMin);
  return { servico, profissional: null, candidatos: oferta.profissionais, duracaoMin: Math.min(...duracoes), slots, escolhido };
}

// Oferta revisada (D-068): o que o cliente vê antes de confirmar (fim, duração, preço e prazo de
// cancelamento) e uma impressão digital dessas condições. Se algo mudar entre a lista e o envio,
// o POST recusa com OFERTA_ALTERADA antes de gravar, e o cliente revisa de novo.
function ofertaPublica(cat, servico, escolha, data, horario) {
  const { profissional, duracaoMin } = escolha;
  const valor = precoDe(servico, profissional);
  const prazo = prazoCancelamentoMin(cat.empresa, servico);
  const condicoes = [cat.empresa.id, servico.id, profissional.id, data, horario, duracaoMin, cat.cfg.mostrarPreco ? valor : null, prazo];
  return {
    horario, fim: minutesToTime(timeToMinutes(horario) + duracaoMin),
    profissional: primeiroNome(profissional.nome), duracaoMin,
    precoCentavos: cat.cfg.mostrarPreco ? valor : null, cancelamentoPrazoMin: prazo,
    versaoOferta: crypto.createHash('sha256').update(JSON.stringify(condicoes)).digest('hex')
  };
}

// Oferta revisada para visita multisserviço (D-115): hash cobre todas as etapas, prazo mais
// restritivo (Math.max), mostrarPreco e dispVersao (026).
function ofertaVisitaPublica(cat, data, etapasCalculadas) {
  const prazo = Math.max(...etapasCalculadas.map(e => prazoCancelamentoMin(cat.empresa, e.servico)));
  const mostrar = cat.cfg.mostrarPreco;
  const etapas = etapasCalculadas.map(e => ({
    servicoId: e.servico.id,
    servicoNome: e.servico.nome,
    profissionalId: e.profissional.id,
    profissionalNome: primeiroNome(e.profissional.nome),
    horario: e.horario,
    fim: minutesToTime(timeToMinutes(e.horario) + e.duracaoMin),
    duracaoMin: e.duracaoMin,
    precoCentavos: mostrar ? e.precoCentavos : null
  }));
  const inicio = etapas[0].horario;
  const fim = etapas[etapas.length - 1].fim;
  const duracaoTotalMin = etapas.reduce((s, e) => s + e.duracaoMin, 0);
  const precoTotalCentavos = mostrar ? etapasCalculadas.reduce((s, e) => s + e.precoCentavos, 0) : null;
  const profsUnicos = new Set(etapas.map(e => e.profissionalId));
  const tipo = profsUnicos.size === 1 ? 'um_profissional' : 'sequencia';
  const condicoes = [
    cat.empresa.id, data, prazo, mostrar, cat.dispVersao ?? null,
    etapasCalculadas.map(e => [e.servico.id, e.profissional.id, e.horario, e.duracaoMin, mostrar ? e.precoCentavos : null])
  ];
  return {
    inicio, fim, duracaoTotalMin, esperaTotalMin: 0, precoTotalCentavos,
    cancelamentoPrazoMin: prazo, tipo, etapas,
    versaoOferta: crypto.createHash('sha256').update(JSON.stringify(condicoes)).digest('hex')
  };
}

function validarEntradaOpcoes(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw dadosInvalidos();
  if (Object.keys(body).some(k => !CAMPOS_OPCOES.includes(k))) throw dadosInvalidos();
  const { data, itens, profissionalUnicoId } = body;
  if (!dataValida(data)) throw dadosInvalidos();
  if (!Array.isArray(itens) || itens.length < 1 || itens.length > MAX_SERVICOS_PUBLICO) throw dadosInvalidos();
  const vistos = new Set();
  const normItens = itens.map(it => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) throw dadosInvalidos();
    if (Object.keys(it).some(k => !CAMPOS_ITEM_OPCAO.includes(k))) throw dadosInvalidos();
    if (typeof it.servicoId !== 'string' || !UUID_RE.test(it.servicoId)) throw dadosInvalidos();
    const sid = it.servicoId.toLowerCase();
    if (vistos.has(sid)) throw dadosInvalidos();
    vistos.add(sid);
    let pid = SEM_PREFERENCIA;
    if (it.profissionalId !== undefined && it.profissionalId !== null) {
      if (typeof it.profissionalId !== 'string' || !(UUID_RE.test(it.profissionalId) || it.profissionalId === SEM_PREFERENCIA)) throw dadosInvalidos();
      pid = it.profissionalId.toLowerCase();
    }
    return { servicoId: sid, profissionalId: pid };
  });
  let unico = SEM_PREFERENCIA;
  if (profissionalUnicoId !== undefined && profissionalUnicoId !== null) {
    if (typeof profissionalUnicoId !== 'string' || !(UUID_RE.test(profissionalUnicoId) || profissionalUnicoId === SEM_PREFERENCIA)) throw dadosInvalidos();
    unico = profissionalUnicoId.toLowerCase();
  }
  return { data, itens: normItens, profissionalUnicoId: unico };
}

// Combinações públicas sem espera (D-115): reusa AtendimentoEngine (1 profissional + sequência
// sem espera entre profissionais; fracionado desligado com esperaMaxMin = 0).
async function combinacoesPublicas(repo, cat, { data, itens, profissionalUnicoId = SEM_PREFERENCIA, ignorarIds = [], duracoesFixas = null, precosFixos = null }, limSalao) {
  const ofertasPorId = new Map(cat.ofertas.map(o => [o.servico.id, o]));
  const itensResolvidos = itens.map(it => {
    const oferta = ofertasPorId.get(it.servicoId);
    if (!oferta) throw indisponivel();
    if (it.profissionalId && it.profissionalId !== SEM_PREFERENCIA) {
      if (!oferta.profissionais.some(p => p.id === it.profissionalId)) throw indisponivel();
    }
    return { servico: oferta.servico, oferta, profissionalId: it.profissionalId && it.profissionalId !== SEM_PREFERENCIA ? it.profissionalId : null };
  });

  let profsCandidatos = cat.profissionaisAtivos;
  if (profissionalUnicoId && profissionalUnicoId !== SEM_PREFERENCIA) {
    const escolhido = cat.profissionaisAtivos.find(p => p.id === profissionalUnicoId);
    if (!escolhido) throw indisponivel();
    if (!itensResolvidos.every(it => it.oferta.profissionais.some(p => p.id === escolhido.id))) {
      const lim = limiteDaVisita(cat, itensResolvidos.map(it => it.servico), limSalao);
      return { opcoes: [], lim, motivo: 'Este profissional não realiza todos os serviços escolhidos. Selecione "Sem preferência" ou ajuste os serviços.' };
    }
    profsCandidatos = [escolhido];
  }

  const lim = limiteDaVisita(cat, itensResolvidos.map(it => it.servico), limSalao);
  if (data < lim.minimo.data || data > lim.ultimoDia) {
    return { opcoes: [], lim, motivo: 'Nenhum horário comporta todos os serviços neste dia. Tente outro dia ou remova um serviço.' };
  }

  const agendamentos = await repo.list('agendamentos', { empresa_id: repo.empresaId, data });
  const ignorarSet = new Set(ignorarIds);
  const ocupacaoPorProf = new Map();
  const livresPor = new Map();
  for (const p of profsCandidatos) {
    livresPor.set(p.id, livresDoProfissional({ profissional: p, empresa: cat.empresa, data, agendamentos, ignorarIds }));
    ocupacaoPorProf.set(p.id, agendamentos.filter(a => a.profissional_id === p.id && !ignorarSet.has(a.id) && STATUS_FUTUROS.includes(a.status)).length);
  }

  const itensMotor = itensResolvidos.map(it => {
    const servicoEfetivo = duracoesFixas && duracoesFixas.has(it.servico.id)
      ? { ...it.servico, duracao_min: duracoesFixas.get(it.servico.id) }
      : it.servico;
    return {
      servico: servicoEfetivo,
      profissionalId: profissionalUnicoId !== SEM_PREFERENCIA ? profissionalUnicoId : it.profissionalId
    };
  });
  // Quando duracoesFixas é fornecido (remarcação mantendo duração original), remove overrides de duração só nessa simulação.
  const profsMotor = duracoesFixas
    ? profsCandidatos.map(p => ({ ...p, overrides: {} }))
    : profsCandidatos;

  const r = combinar({
    itens: itensMotor,
    profissionais: profsMotor,
    vinculos: cat.vinculos,
    livresPor,
    esperaMaxMin: 0,
    inicioMinimoMin: data === lim.minimo.data ? lim.minimo.minuto : null,
    maxOpcoes: MAX_OPCOES_PUBLICO * 3,
    limiteAvaliacoes: LIMITE_AVALIACOES_PUBLICO,
    minUtilMin: Math.min(...cat.servicosAtivos.map(sv => Number(sv.duracao_min) || 30).filter(n => n > 0), 30)
  });

  // Deduplica por horário de início (1 melhor combinação por botão HH:MM): 1 profissional > sequência > agenda mais leve > nome.
  const profRealPorId = new Map(profsCandidatos.map(p => [p.id, p]));
  const servRealPorId = new Map(itensResolvidos.map(it => [it.servico.id, it.servico]));
  const porInicio = new Map();
  for (const op of (r.opcoes || []).filter(o => o.esperaMin === 0)) {
    const ini = minutesToTime(op.inicioMin);
    const rankTipo = op.tipo === 'mesmo_profissional' ? 0 : 1;
    const ocup = op.etapas.reduce((s, e) => s + (ocupacaoPorProf.get(e.profissional.id) || 0), 0);
    const chaveNome = op.etapas.map(e => String(e.profissional.nome || '')).join('|');
    const atual = porInicio.get(ini);
    if (!atual || rankTipo < atual.rankTipo || (rankTipo === atual.rankTipo && (ocup < atual.ocup || (ocup === atual.ocup && chaveNome.localeCompare(atual.chaveNome, 'pt-BR') < 0)))) {
      porInicio.set(ini, { op, rankTipo, ocup, chaveNome });
    }
  }

  const opcoes = [...porInicio.values()]
    .sort((a, b) => a.op.inicioMin - b.op.inicioMin)
    .slice(0, MAX_OPCOES_PUBLICO)
    .map(({ op }) => {
      const etapasCalc = op.etapas.map(e => {
        const servReal = servRealPorId.get(e.servico.id) || e.servico;
        const profReal = profRealPorId.get(e.profissional.id) || e.profissional;
        const precoCentavos = precosFixos && precosFixos.has(servReal.id) ? precosFixos.get(servReal.id) : precoDe(servReal, profReal);
        return {
          servico: servReal,
          profissional: profReal,
          horario: minutesToTime(e.inicioMin),
          duracaoMin: e.duracaoMin,
          precoCentavos
        };
      });
      return ofertaVisitaPublica(cat, data, etapasCalc);
    });

  const motivo = opcoes.length ? null : 'Nenhum horário comporta todos os serviços neste dia. Tente outro dia ou remova um serviço.';
  return { opcoes, lim, motivo };
}

function validarEntrada(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw dadosInvalidos();
  // Só os campos do formulário: empresaId, clienteId, status, permitirConflito,
  // autoria etc. são recusados sem dizer qual.
  if (Object.keys(body).some(k => !CAMPOS_POST.includes(k))) throw dadosInvalidos();
  const { servicoId, profissionalId, data, horario, nome, whatsapp, consentimento, website } = body;
  if (typeof servicoId !== 'string' || !UUID_RE.test(servicoId)) throw dadosInvalidos();
  if (typeof profissionalId !== 'string' || !(UUID_RE.test(profissionalId) || profissionalId === SEM_PREFERENCIA)) throw dadosInvalidos();
  if (!dataValida(data) || typeof horario !== 'string' || !HORA_RE.test(horario)) throw dadosInvalidos();
  if (website !== undefined && typeof website !== 'string') throw dadosInvalidos();
  const nomeLimpo = typeof nome === 'string' ? nome.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (nomeLimpo.length < 2 || nomeLimpo.length > 80 || !NOME_RE.test(nomeLimpo)) {
    throw erroPublico('NOME_INVALIDO', 422, 'Informe seu nome (2 a 80 letras).');
  }
  const numero = typeof whatsapp === 'string' && whatsapp.length <= 30 ? chaveNumero(normalizarWhatsapp(whatsapp)) : null;
  if (!numero) throw erroPublico('WHATSAPP_INVALIDO', 422, 'Informe o WhatsApp com DDD (10 ou 11 dígitos).');
  if (consentimento !== true) throw erroPublico('CONSENTIMENTO_OBRIGATORIO', 422, 'Confirme que leu o aviso de privacidade.');
  if (body.versaoOferta !== undefined && (typeof body.versaoOferta !== 'string' || !/^[0-9a-f]{64}$/.test(body.versaoOferta))) throw dadosInvalidos();
  return { versaoOferta: body.versaoOferta, servicoId: servicoId.toLowerCase(), profissionalId: profissionalId.toLowerCase(), data, horario, nome: nomeLimpo, whatsapp: numero, website: (website || '').trim() };
}

function validarEntradaMulti(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw dadosInvalidos();
  if (Object.keys(body).some(k => !CAMPOS_POST_MULTI.includes(k))) throw dadosInvalidos();
  const { data, etapas, nome, whatsapp, consentimento, website } = body;
  if (!dataValida(data)) throw dadosInvalidos();
  if (!Array.isArray(etapas) || etapas.length < 1 || etapas.length > MAX_SERVICOS_PUBLICO) throw dadosInvalidos();
  const vistos = new Set();
  const normEtapas = etapas.map(e => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw dadosInvalidos();
    if (Object.keys(e).some(k => !CAMPOS_ETAPA_POST.includes(k))) throw dadosInvalidos();
    if (typeof e.servicoId !== 'string' || !UUID_RE.test(e.servicoId)) throw dadosInvalidos();
    if (typeof e.profissionalId !== 'string' || !UUID_RE.test(e.profissionalId)) throw dadosInvalidos();
    if (typeof e.horario !== 'string' || !HORA_RE.test(e.horario)) throw dadosInvalidos();
    const sid = e.servicoId.toLowerCase();
    if (vistos.has(sid)) throw dadosInvalidos();
    vistos.add(sid);
    return { servicoId: sid, profissionalId: e.profissionalId.toLowerCase(), horario: e.horario };
  });
  if (website !== undefined && typeof website !== 'string') throw dadosInvalidos();
  const nomeLimpo = typeof nome === 'string' ? nome.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (nomeLimpo.length < 2 || nomeLimpo.length > 80 || !NOME_RE.test(nomeLimpo)) {
    throw erroPublico('NOME_INVALIDO', 422, 'Informe seu nome (2 a 80 letras).');
  }
  const numero = typeof whatsapp === 'string' && whatsapp.length <= 30 ? chaveNumero(normalizarWhatsapp(whatsapp)) : null;
  if (!numero) throw erroPublico('WHATSAPP_INVALIDO', 422, 'Informe o WhatsApp com DDD (10 ou 11 dígitos).');
  if (consentimento !== true) throw erroPublico('CONSENTIMENTO_OBRIGATORIO', 422, 'Confirme que leu o aviso de privacidade.');
  if (body.versaoOferta !== undefined && (typeof body.versaoOferta !== 'string' || !/^[0-9a-f]{64}$/.test(body.versaoOferta))) throw dadosInvalidos();
  return { versaoOferta: body.versaoOferta, data, etapas: normEtapas, nome: nomeLimpo, whatsapp: numero, website: (website || '').trim() };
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

function visitasFuturasIds(historico, lim) {
  const ativos = historico.filter(a => STATUS_FUTUROS.includes(a.status) &&
    (String(a.data) > lim.agora.data || (String(a.data) === lim.agora.data && timeToMinutes(a.horario) >= lim.agora.minuto)));
  return [...new Set(ativos.map(a => a.grupo_id || a.id))];
}

async function gravar(repo, cat, ctx) {
  const { entrada, servico, profissional, duracaoMin, lim, req } = ctx;
  const agoraIso = relogio().toISOString();

  // Teto diário de agendamentos online do salão (disjuntor contra spam).
  // Conta só desde a meia-noite do salão (D-062), sem ler o histórico inteiro.
  const inicioDoDia = instanteLocal(lim.agora.data, '00:00', env.APP_TIMEZONE).toISOString();
  const hoje = await repo.contarDesde('agendamento_eventos', { empresa_id: repo.empresaId, tipo: TIPO_EVENTO }, 'created_at', inicioDoDia);
  if (hoje >= num(env.PUBLIC_BOOKING_TETO_DIARIO, 50)) throw agendamentoOnlineRecusado();

  const { algum, ativos } = clientesDoNumero(await repo.list('clientes', { empresa_id: repo.empresaId }), entrada.whatsapp);
  if (algum && !ativos.length) throw agendamentoOnlineRecusado(); // só cadastro inativo: o salão decide
  let cliente = ativos[0] || null;
  const dedup = !cliente ? 'novo' : ativos.length > 1 ? 'ambiguo' : 'existente';
  let regua = 'ok';
  if (cliente) {
    // Todos os cadastros ativos do número contam (RT-03): com dois cadastros, olhar só
    // o mais antigo deixava o outro furar o limite de futuros e a régua.
    const historico = (await Promise.all(ativos.map(c => repo.list('agendamentos', { empresa_id: repo.empresaId, cliente_id: c.id })))).flat();
    const futuros = visitasFuturasIds(historico, lim);
    if (futuros.length >= cat.cfg.maxFuturos) throw agendamentoOnlineRecusado();
    // Intervalo mínimo no mesmo serviço (D-049): recusa sem dizer a data do outro horário (quem
    // digita um número não pode descobrir a agenda de quem é dono dele).
    if (violaIntervaloOnline({ empresa: cat.empresa, servicoId: ctx.servico.id, data: entrada.data, historico })) throw agendamentoOnlineRecusado();
    regua = computeReguaFaltas(historico, {
      alerta: cat.empresa.regua_alerta_faltas ?? 2, sinal: cat.empresa.regua_sinal_faltas ?? 3
    }, lim.agora.data).nivel;
    if (regua === 'exigir_sinal') throw agendamentoOnlineRecusado();
  }

  const dadosAgendamento = {
    servico_id: servico.id,
    profissional_id: profissional.id,
    data: entrada.data,
    horario: entrada.horario,
    duracao_min: duracaoMin,
    valor_centavos: precoDe(servico, profissional),
    status: 'agendado',
    ...(cat.dispVersao !== null && cat.dispVersao !== undefined ? { disp_versao: cat.dispVersao } : {})
  };
  const clienteNovo = { nome: entrada.nome, observacoes: 'Cadastro pelo link de agendamento online' };
  const payloadEvento = {
    origem: 'link_publico',
    slug: req.publicBooking.slug,
    versao_aviso_privacidade: cat.aviso.versao,
    aviso_hash: cat.aviso.hash,
    fonte_link: req.publicBooking.fonte,
    profissional_escolhido_por: ctx.semPreferencia ? 'sistema' : 'cliente',
    consentimento_em: agoraIso,
    ip_truncado: ipTruncado(req.ip),
    dedup,
    regua
  };
  // Conflito ou escala mudada: a mesma resposta neutra de antes (o cliente escolhe outro horário).
  const ocupado = err => { if (err && (err.code === 'SCHEDULE_CONFLICT' || err.statusCode === 409)) throw horarioOcupado(); throw err; };

  // 027 (D-063): cliente, horário e evento numa transação, sob trava por salão + número que vale
  // entre instâncias. Se outro pedido do mesmo número criou o cliente depois da leitura acima, o
  // banco usa esse cliente (o evento registra "existente_concorrente").
  let viaBanco;
  try {
    viaBanco = await repo.criarAgendamentoPublico({
      numero: entrada.whatsapp, clienteId: cliente ? cliente.id : null, clienteNovo,
      agendamento: dadosAgendamento, evento: { tipo: TIPO_EVENTO, created_at: agoraIso, payload: payloadEvento }
    });
  } catch (err) { ocupado(err); }
  if (viaBanco) return viaBanco.agendamento;

  // Banco sem a 027 (janela do deploy ou rollback): caminho anterior, em passos separados.
  if (!cliente) cliente = await repo.insert('clientes', { nome: clienteNovo.nome, whatsapp: entrada.whatsapp, ativo: true, observacoes: clienteNovo.observacoes, created_by: null });
  let agendamento;
  try {
    agendamento = await repo.criarAgendamento({ agendamento: { ...dadosAgendamento, cliente_id: cliente.id }, permitirConflito: false, createdBy: null });
  } catch (err) { ocupado(err); }
  try {
    await repo.insert('agendamento_eventos', { agendamento_id: agendamento.id, tipo: TIPO_EVENTO, created_at: agoraIso, payload: payloadEvento });
  } catch (err) {
    // O agendamento já existe (e é o que importa ao cliente); o evento é auditoria.
    console.error('[agendar] evento de origem não gravado:', erroParaLog(err));
  }
  return agendamento;
}

// Gravação atômica de visita multisserviço (031, D-115): falha fechada se a 031 não estiver no banco.
async function gravarGrupo(repo, cat, ctx) {
  const { entrada, etapasCalculadas, lim, req } = ctx;
  const agoraIso = relogio().toISOString();

  const inicioDoDia = instanteLocal(lim.agora.data, '00:00', env.APP_TIMEZONE).toISOString();
  const hoje = await repo.contarDesde('agendamento_eventos', { empresa_id: repo.empresaId, tipo: TIPO_EVENTO }, 'created_at', inicioDoDia);
  if (hoje >= num(env.PUBLIC_BOOKING_TETO_DIARIO, 50)) throw agendamentoOnlineRecusado();

  const { algum, ativos } = clientesDoNumero(await repo.list('clientes', { empresa_id: repo.empresaId }), entrada.whatsapp);
  if (algum && !ativos.length) throw agendamentoOnlineRecusado();
  const cliente = ativos[0] || null;
  const dedup = !cliente ? 'novo' : ativos.length > 1 ? 'ambiguo' : 'existente';
  let regua = 'ok';
  if (cliente) {
    const historico = (await Promise.all(ativos.map(c => repo.list('agendamentos', { empresa_id: repo.empresaId, cliente_id: c.id })))).flat();
    if (visitasFuturasIds(historico, lim).length >= cat.cfg.maxFuturos) throw agendamentoOnlineRecusado();
    for (const e of etapasCalculadas) {
      if (violaIntervaloOnline({ empresa: cat.empresa, servicoId: e.servico.id, data: entrada.data, historico })) {
        throw agendamentoOnlineRecusado();
      }
    }
    regua = computeReguaFaltas(historico, {
      alerta: cat.empresa.regua_alerta_faltas ?? 2, sinal: cat.empresa.regua_sinal_faltas ?? 3
    }, lim.agora.data).nivel;
    if (regua === 'exigir_sinal') throw agendamentoOnlineRecusado();
  }

  const etapasBanco = etapasCalculadas.map(e => ({
    servico_id: e.servico.id,
    profissional_id: e.profissional.id,
    horario: e.horario,
    duracao_min: e.duracaoMin,
    valor_centavos: e.precoCentavos
  }));
  const clienteNovo = { nome: entrada.nome, observacoes: 'Cadastro pelo link de agendamento online' };
  const payloadEvento = {
    origem: 'link_publico',
    slug: req.publicBooking.slug,
    versao_aviso_privacidade: cat.aviso.versao,
    aviso_hash: cat.aviso.hash,
    fonte_link: req.publicBooking.fonte,
    consentimento_em: agoraIso,
    ip_truncado: ipTruncado(req.ip),
    dedup,
    regua
  };
  let viaBanco;
  try {
    viaBanco = await repo.criarAtendimentoPublico({
      numero: entrada.whatsapp,
      clienteId: cliente ? cliente.id : null,
      clienteNovo,
      data: entrada.data,
      etapas: etapasBanco,
      dispVersao: cat.dispVersao !== null && cat.dispVersao !== undefined ? cat.dispVersao : null,
      evento: { tipo: TIPO_EVENTO, created_at: agoraIso, payload: payloadEvento }
    });
  } catch (err) {
    if (err && (err.code === 'SCHEDULE_CONFLICT' || err.code === 'ESCALA_MUDOU' || err.statusCode === 409)) throw horarioOcupado();
    throw err;
  }
  if (!viaBanco) {
    throw erroPublico('INDISPONIVEL_AGORA', 503, 'Agendamento de múltiplos serviços indisponível no momento. Tente novamente em instantes.');
  }
  return viaBanco;
}

// ---------------------------------------------------------------------------
// Nada daqui vai para cache. Desligado (slug fora do banco e da env) é 404 na resolução do
// salão, depois do limite por IP e antes de ler qualquer dado do salão.
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// O corpo só é lido depois que o slug resolve um salão ligado: slug desconhecido nem chega
// ao parser (a sonda do smoke usa isso para saber se um salão está ligado).
const lerCorpo = express.json({ limit: '10kb' });
const lerCorpoOpcoes = express.json({ limit: '4kb' });
const resolverAntes = (req, res, next) => resolverSalao(req).then(repo => { req.repoPublico = repo; next(); }, next);

router.get('/agendar/:slug', limitarPorIp('get'), async (req, res, next) => {
  try {
    const repo = await resolverSalao(req);
    const cat = await carregarCatalogo(repo);
    const lim = limitesDoMomento(cat.cfg);
    const preco = v => (cat.cfg.mostrarPreco ? v : null);
    res.json({
      ok: true,
      data: {
        salao: { nome: cat.empresa.nome || '' },
        identidade: identidadePublica(cat.empresa),
        servicos: cat.ofertas.map(({ servico, profissionais }) => {
          // Preço e duração de cada profissional (override); no serviço, a faixa entre eles.
          const profs = profissionais.map(p => ({
            id: p.id,
            nome: p.apelido || primeiroNome(p.nome),
            ...(p.bio ? { bio: p.bio } : {}),
            ...(p.cor_agenda ? { corAgenda: p.cor_agenda } : {}),
            ...(p.foto_path ? { temFoto: true } : {}),
            duracaoMin: resolveDuracaoMin({ servico, profissional: p }),
            precoCentavos: precoDe(servico, p)
          }));
          const precos = profs.map(p => p.precoCentavos);
          const duracoes = profs.map(p => p.duracaoMin);
          return {
            id: servico.id,
            nome: servico.nome,
            duracaoMin: Math.min(...duracoes),
            duracaoMaxMin: Math.max(...duracoes),
            precoCentavos: preco(Math.min(...precos)),
            precoMaxCentavos: preco(Math.max(...precos)),
            semPreferencia: profs.length > 1,
            profissionais: profs.map(p => ({ ...p, precoCentavos: preco(p.precoCentavos) }))
          };
        }),
        regras: {
          hoje: lim.agora.data,
          primeiroDia: lim.minimo.data,
          ultimoDia: lim.ultimoDia,
          antecedenciaMin: cat.cfg.antecedenciaMin,
          janelaDias: lim.janelaDias,
          cancelamentoPrazoMin: cat.cfg.cancelamentoPrazoMin,
          maxServicos: MAX_SERVICOS_PUBLICO
        },
        aviso: { versao: cat.aviso.versao, controlador: cat.aviso.controlador }
      }
    });
  } catch (err) { next(err); }
});

router.get('/agendar/:slug/logo', limitarPorIp('get'), async (req, res, next) => {
  try {
    const repo = await resolverSalao(req);
    const empresa = (await repo.list('empresas', { id: repo.empresaId }))[0];
    if (!empresa || !empresa.logo_path) throw naoEncontrado();
    const logo = await lerLogo(empresa.logo_path);
    if (!logo) throw naoEncontrado();
    res.setHeader('Content-Type', logo.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.send(logo.buffer);
  } catch (err) { next(err); }
});

router.get('/agendar/:slug/tema.css', limitarPorIp('get'), async (req, res, next) => {
  try {
    const repo = await resolverSalao(req);
    const empresa = (await repo.list('empresas', { id: repo.empresaId }))[0];
    if (!empresa) throw naoEncontrado();
    const css = gerarCssTema(empresa, { app: 'client' });
    res.setHeader('Content-Type', 'text/css; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(css);
  } catch (err) { next(err); }
});

router.get('/agendar/:slug/profissionais/:id/foto', limitarPorIp('get'), async (req, res, next) => {
  try {
    const repo = await resolverSalao(req);
    const id = String(req.params.id || '').trim().toLowerCase();
    if (!UUID_RE.test(id)) throw naoEncontrado();
    const prof = await repo.getByIdScoped('profissionais', id);
    if (!prof || prof.ativo === false || prof.aceita_online === false || !prof.foto_path) throw naoEncontrado();
    const foto = await lerFoto(prof.foto_path);
    if (!foto) throw naoEncontrado();
    res.setHeader('Content-Type', foto.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.send(foto.buffer);
  } catch (err) { next(err); }
});

router.get('/agendar/:slug/slots', limitarPorIp('get'), async (req, res, next) => {
  try {
    const repo = await resolverSalao(req);
    const { servicoId, profissionalId, data } = req.query;
    if (typeof servicoId !== 'string' || !UUID_RE.test(servicoId) || typeof profissionalId !== 'string' ||
      !(UUID_RE.test(profissionalId) || profissionalId === SEM_PREFERENCIA) || !dataValida(data)) throw dadosInvalidos();
    const cat = await carregarCatalogo(repo);
    const lim = limitesDoMomento(cat.cfg);
    const r = await slotsPublicos(repo, cat, { servicoId: servicoId.toLowerCase(), profissionalId: profissionalId.toLowerCase(), data }, lim);
    const ofertas = r.slots.map(h => ofertaPublica(cat, r.servico, r.escolhido(h), data, h));
    res.json({ ok: true, data: { data, duracaoMin: r.duracaoMin, slots: r.slots, ofertas } });
  } catch (err) { next(err); }
});

// Consulta somente leitura de combinações para 1..4 serviços sem espera (D-115).
router.post('/agendar/:slug/opcoes', limitarPorIp('get'), resolverAntes, lerCorpoOpcoes, async (req, res, next) => {
  try {
    const repo = req.repoPublico;
    const entrada = validarEntradaOpcoes(req.body);
    const cat = await carregarCatalogo(repo);
    const lim = limitesDoMomento(cat.cfg);
    const { opcoes, motivo } = await combinacoesPublicas(repo, cat, entrada, lim);
    res.json({ ok: true, data: { data: entrada.data, opcoes, motivo } });
  } catch (err) { next(err); }
});

router.post('/agendar/:slug', limitarPorIp('post'), resolverAntes, lerCorpo, async (req, res, next) => {
  try {
    const repo = req.repoPublico;
    // Fluxo multisserviço (D-115, migration 031): quando vem `etapas[]` em vez de `servicoId`.
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.prototype.hasOwnProperty.call(req.body, 'etapas')) {
      const entrada = validarEntradaMulti(req.body);
      if (excedeu(`numero|${repo.empresaId}|${entrada.whatsapp}`, num(env.PUBLIC_BOOKING_RATE_POST_NUMERO_MAX, 5), 3600e3)) {
        throw muitasTentativas();
      }
      const cat = await carregarCatalogo(repo);
      const limSalao = limitesDoMomento(cat.cfg);
      const ofertasPorId = new Map(cat.ofertas.map(o => [o.servico.id, o]));
      const habilitado = habilitadoPor(cat.vinculos);
      const etapasCalculadas = entrada.etapas.map(e => {
        const oferta = ofertasPorId.get(e.servicoId);
        if (!oferta) throw indisponivel();
        const profissional = oferta.profissionais.find(p => p.id === e.profissionalId);
        if (!profissional || !habilitado(profissional.id, oferta.servico.id)) throw indisponivel();
        const duracaoMin = duracaoDe(oferta.servico, profissional);
        return {
          servico: oferta.servico,
          profissional,
          horario: e.horario,
          duracaoMin,
          precoCentavos: precoDe(oferta.servico, profissional)
        };
      });
      const lim = limiteDaVisita(cat, etapasCalculadas.map(e => e.servico), limSalao);
      const oferta = ofertaVisitaPublica(cat, entrada.data, etapasCalculadas);
      const nomeServicos = etapasCalculadas.map(e => e.servico.nome).join(' + ');
      const nomeProfs = [...new Set(etapasCalculadas.map(e => primeiroNome(e.profissional.nome)))].join(', ');
      const resumoResp = {
        cancelamentoPrazoMin: oferta.cancelamentoPrazoMin,
        data: entrada.data,
        horario: oferta.inicio,
        fim: oferta.fim,
        duracaoTotalMin: oferta.duracaoTotalMin,
        servico: nomeServicos,
        profissional: nomeProfs,
        etapas: oferta.etapas
      };
      // Honeypot preenchido (robô): finge sucesso e não grava nada.
      if (entrada.website) {
        return res.status(201).json({ ok: true, data: { ...resumoResp, link: gerarToken(), calendario: calendarioDe(cat.empresa, resumoResp, oferta.duracaoTotalMin) } });
      }
      if (entrada.data < lim.minimo.data || entrada.data > lim.ultimoDia) throw horarioIndisponivel();
      const agendamentosDia = await repo.list('agendamentos', { empresa_id: repo.empresaId, data: entrada.data });
      const livresPor = new Map();
      for (const e of etapasCalculadas) {
        if (!livresPor.has(e.profissional.id)) {
          livresPor.set(e.profissional.id, livresDoProfissional({ profissional: e.profissional, empresa: cat.empresa, data: entrada.data, agendamentos: agendamentosDia }));
        }
      }
      const problemas = validarEtapas({
        etapas: etapasCalculadas.map(e => ({ profissionalId: e.profissional.id, inicioMin: timeToMinutes(e.horario), duracaoMin: e.duracaoMin })),
        livresPor,
        esperaMaxMin: 0,
        inicioMinimoMin: entrada.data === lim.minimo.data ? lim.minimo.minuto : null
      });
      if (problemas.length) throw horarioIndisponivel();
      if (entrada.versaoOferta && oferta.versaoOferta !== entrada.versaoOferta) {
        throw erroPublico('OFERTA_ALTERADA', 409, 'As condições mudaram. Revise o horário antes de confirmar.');
      }
      const gravado = await comTrava(`${repo.empresaId}|${entrada.whatsapp}`, () => gravarGrupo(repo, cat, { entrada, etapasCalculadas, lim, req }));
      const primeiroAg = gravado.agendamentos[0] || { id: gravado.primeiroAgendamentoId, data: entrada.data, horario: oferta.inicio };
      const clienteAuth = await resolverClienteAutenticadoOpcional(req);
      if (clienteAuth) {
        await vincularAgendamentosDaSessao(repo, clienteAuth, {
          nome: entrada.nome, whatsapp: entrada.whatsapp, clienteId: gravado.clienteId, agendamentos: gravado.agendamentos
        });
      }
      let link = null;
      try {
        link = await criarAcesso(repo, primeiroAg, { timeZone: env.APP_TIMEZONE, agora: relogio() });
      } catch (err) {
        console.error('[agendar] link pessoal não criado:', erroParaLog(err));
      }
      return res.status(201).json({
        ok: true,
        data: { ...resumoResp, grupoId: gravado.grupoId, link, calendario: calendarioDe(cat.empresa, resumoResp, oferta.duracaoTotalMin) }
      });
    }

    const entrada = validarEntrada(req.body);
    if (excedeu(`numero|${repo.empresaId}|${entrada.whatsapp}`, num(env.PUBLIC_BOOKING_RATE_POST_NUMERO_MAX, 5), 3600e3)) {
      throw muitasTentativas();
    }
    const cat = await carregarCatalogo(repo);
    const lim = limitesDoMomento(cat.cfg);
    const { servico, slots, escolhido, profissional: pedido, candidatos } = await slotsPublicos(repo, cat, entrada, lim);
    // Honeypot preenchido (robô): finge sucesso e não grava nada.
    if (entrada.website) {
      const quem = pedido || (escolhido(entrada.horario) || {}).profissional || candidatos[0];
      const falso = { cancelamentoPrazoMin: prazoCancelamentoMin(cat.empresa, servico), data: entrada.data, horario: entrada.horario, servico: servico.nome, profissional: primeiroNome(quem.nome) };
      return res.status(201).json({ ok: true, data: { ...falso, link: gerarToken(), calendario: calendarioDe(cat.empresa, falso, resolveDuracaoMin({ servico, profissional: quem })) } });
    }
    // Revalidação no servidor: expediente, antecedência, janela, ocupação e vínculo.
    if (!slots.includes(entrada.horario)) throw horarioIndisponivel(); // [protecao:slot]
    // Com profissional pedido, é ele; sem preferência, quem tem o horário livre.
    const { profissional, duracaoMin } = escolhido(entrada.horario) || { profissional: pedido, duracaoMin: resolveDuracaoMin({ servico, profissional: pedido }) };
    if (!profissional) throw horarioIndisponivel();
    const oferta = ofertaPublica(cat, servico, { profissional, duracaoMin }, entrada.data, entrada.horario);
    if (entrada.versaoOferta && oferta.versaoOferta !== entrada.versaoOferta) {
      throw erroPublico('OFERTA_ALTERADA', 409, 'As condições mudaram. Revise o horário antes de confirmar.');
    }
    const semPreferencia = entrada.profissionalId === SEM_PREFERENCIA;
    const resposta = { cancelamentoPrazoMin: oferta.cancelamentoPrazoMin, data: entrada.data, horario: entrada.horario, servico: servico.nome, profissional: primeiroNome(profissional.nome) };
    const agendamento = await comTrava(`${repo.empresaId}|${entrada.whatsapp}`, () => gravar(repo, cat, { entrada, servico, profissional, duracaoMin, lim, req, semPreferencia }));
    const clienteAuth = await resolverClienteAutenticadoOpcional(req);
    if (clienteAuth) {
      await vincularAgendamentosDaSessao(repo, clienteAuth, {
        nome: entrada.nome, whatsapp: entrada.whatsapp, clienteId: agendamento.cliente_id, agendamentos: [agendamento]
      });
    }
    // Link pessoal (017): se falhar, o agendamento já existe; o cliente fica sem o link.
    let link = null;
    try {
      link = await criarAcesso(repo, agendamento, { timeZone: env.APP_TIMEZONE, agora: relogio() });
    } catch (err) {
      console.error('[agendar] link pessoal não criado:', erroParaLog(err));
    }
    res.status(201).json({ ok: true, data: { ...resposta, link, calendario: calendarioDe(cat.empresa, resposta, duracaoMin) } });
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// Link pessoal do agendamento (migration 017, D-038, C2). Sem login: o código de 32 bytes do link
// é a credencial. Vai no CORPO de um POST (nunca na URL, que o morgan registra). Código ausente,
// malformado, desconhecido, revogado ou vencido: o mesmo 404. As ações conferem status e prazo no
// servidor a cada pedido; cancelar e confirmar são atualizações condicionais (corrida perde com
// 409). A página não recebe ids nem dados do cliente além do próprio horário.
const MAX_REMARCACOES = 3;
const STATUS_ATIVOS = ['agendado', 'confirmado'];
const ROTULO_STATUS = {
  agendado: 'agendado', confirmado: 'confirmado', cancelado: 'cancelado', reagendado: 'remarcado',
  aguardando: 'em_atendimento', em_atendimento: 'em_atendimento', concluido: 'concluido', fechado: 'concluido', no_show: 'falta'
};
const AUTOR_CLIENTE = { principal_type: 'cliente_link' };
const linkInvalido = () => erroPublico('LINK_INVALIDO', 404, 'Link inválido ou expirado. Fale com o salão.');
const foraDoPrazo = () => erroPublico('FORA_DO_PRAZO', 422, 'Pelo link, este horário não pode mais ser mudado. Fale com o salão.');
const agendamentoMudou = () => erroPublico('AGENDAMENTO_MUDOU', 409, 'Este agendamento acabou de mudar. Atualize a página.');
const hhmm = h => String(h || '').slice(0, 5);

// Evento para a agenda do celular do cliente (.ics e Google Agenda, montados na página).
function calendarioDe(empresa, { data, horario, servico }, duracaoMin) {
  const inicio = instanteLocal(data, horario, env.APP_TIMEZONE);
  const nome = String((empresa && empresa.nome) || 'Salão');
  return {
    inicioIso: inicio.toISOString(),
    fimIso: new Date(inicio.getTime() + (Number(duracaoMin) || 30) * 60e3).toISOString(),
    titulo: `${servico} — ${nome}`,
    local: [empresa && empresa.endereco, empresa && empresa.cidade].filter(Boolean).join(', ') || nome
  };
}

function corpoDoLink(body, extras = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw linkInvalido();
  if (Object.keys(body).some(k => k !== 'token' && !extras.includes(k))) throw dadosInvalidos();
  return body;
}

async function contextoDoAgendamento(repo, agendamentoId, { acesso = null, remarcacoes = 0, buscarAcesso = false } = {}) {
  const ag = await repo.getByIdScoped('agendamentos', agendamentoId);
  if (!ag) return null;
  const agora = relogio();
  const [empresas, servicos, profissionais, doGrupoRaw] = await Promise.all([
    repo.list('empresas', { id: repo.empresaId }),
    repo.list('servicos', { empresa_id: repo.empresaId }),
    repo.list('profissionais', { empresa_id: repo.empresaId }),
    ag.grupo_id ? repo.list('agendamentos', { empresa_id: repo.empresaId, grupo_id: ag.grupo_id }) : Promise.resolve([])
  ]);
  const empresa = empresas[0] || {};
  const doGrupo = (doGrupoRaw || []).sort((a, b) => (Number(a.grupo_seq) || 0) - (Number(b.grupo_seq) || 0) || String(a.horario).localeCompare(String(b.horario)));
  const etapasAg = doGrupo.length > 1 ? doGrupo : [ag];
  const ehGrupo = Boolean(ag.grupo_id && etapasAg.length > 1);
  const primeira = etapasAg[0];
  let acessoResolvido = acesso;
  if (!acessoResolvido && buscarAcesso) {
    const ativos = (await repo.list('agendamento_acessos', { empresa_id: repo.empresaId, agendamento_id: primeira.id }))
      .filter(a => !a.revogado_em)
      .sort((a, b) => (Number(b.remarcacoes) || 0) - (Number(a.remarcacoes) || 0));
    acessoResolvido = ativos[0] || null;
  }
  const servico = servicos.find(x => x.id === primeira.servico_id) || null;
  const profissional = profissionais.find(x => x.id === primeira.profissional_id) || null;
  const etapasDetalhes = etapasAg.map(e => ({
    ag: e,
    servico: servicos.find(x => x.id === e.servico_id) || null,
    profissional: profissionais.find(x => x.id === e.profissional_id) || null
  }));
  const cfg = configOnline(empresa);
  const inicio = instanteLocal(primeira.data, hhmm(primeira.horario), env.APP_TIMEZONE);
  const prazoMin = ehGrupo
    ? Math.max(...etapasDetalhes.map(d => prazoCancelamentoMin(empresa, d.servico)))
    : prazoCancelamentoMin(empresa, servico); // D-049: o do serviço ou o do salão
  const limite = new Date(inicio.getTime() - prazoMin * 60e3);
  const ativo = ehGrupo ? etapasAg.every(e => STATUS_ATIVOS.includes(e.status)) : STATUS_ATIVOS.includes(ag.status);
  const todosAgendado = ehGrupo ? etapasAg.every(e => e.status === 'agendado') : ag.status === 'agendado';
  const antesDoPrazo = agora.getTime() < limite.getTime();
  const remarcavel = ehGrupo
    ? etapasDetalhes.every(d => !!(d.servico && d.servico.ativo !== false && d.profissional && d.profissional.ativo !== false))
    : !!(servico && servico.ativo !== false && profissional && profissional.ativo !== false);
  const remarcacoesUsadas = acessoResolvido ? (Number(acessoResolvido.remarcacoes) || 0) : (Number(remarcacoes) || 0);
  const pode = {
    confirmar: todosAgendado && agora.getTime() < inicio.getTime(),
    cancelar: ativo && antesDoPrazo,
    remarcar: ativo && antesDoPrazo && empresa.online_ativo === true && remarcavel && remarcacoesUsadas < MAX_REMARCACOES
  };
  return { repo, acesso: acessoResolvido || { id: null, remarcacoes: remarcacoesUsadas }, ag: primeira, etapasAg, etapasDetalhes, ehGrupo, agora, empresa, servico, profissional, cfg, prazoMin, inicio, limite, pode };
}

async function contextoDoToken(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw linkInvalido();
  const acesso = await new SupabaseRepository(null).acessoPorTokenHash(hashToken(token));
  const agora = relogio();
  if (!acesso || acesso.revogado_em || !(Date.parse(acesso.expira_em) > agora.getTime())) throw linkInvalido();
  const repo = new SupabaseRepository(String(acesso.empresa_id));
  const ctx = await contextoDoAgendamento(repo, acesso.agendamento_id, { acesso });
  if (!ctx) throw linkInvalido();
  return ctx;
}

async function contextoDoAcesso(req, extras) {
  const { token } = corpoDoLink(req.body, extras);
  return contextoDoToken(token);
}

// Push (C5): disponível quando as chaves VAPID estão no servidor e o salão não desligou.
const canalPush = () => criarCanalPush({ env, webpush: null });
const MAX_PUSH_POR_LINK = 5;
const hashEndpoint = endpoint => crypto.createHash('sha256').update(String(endpoint)).digest('hex');

function slugPublicoDaEmpresa(empresa) {
  if (!empresa || empresa.online_ativo === false) return null;
  const slugBanco = String(empresa.online_slug || '').trim().toLowerCase();
  if (empresa.online_ativo === true && SLUG_RE.test(slugBanco)) return slugBanco;
  const id = String(empresa.id || '').toLowerCase();
  if (id) {
    for (const [slug, empId] of linksPublicos().entries()) {
      if (empId === id) return slug;
    }
  }
  return null;
}

function visao(c, { incluirId = false, incluirRebooking = false, serieInfo = null } = {}) {
  const servicoNome = c.ehGrupo
    ? c.etapasDetalhes.map(d => (d.servico && d.servico.nome) || 'Serviço').join(' + ')
    : (c.servico && c.servico.nome) || 'Serviço';
  const duracaoMin = c.ehGrupo
    ? c.etapasAg.reduce((s, e) => s + (Number(e.duracao_min) || 30), 0)
    : Number(c.ag.duracao_min) || 30;
  const profNome = c.ehGrupo
    ? [...new Set(c.etapasDetalhes.map(d => primeiroNome(d.profissional && d.profissional.nome)).filter(Boolean))].join(', ')
    : primeiroNome(c.profissional && c.profissional.nome);
  const precoCentavos = c.cfg.mostrarPreco
    ? (c.ehGrupo ? c.etapasAg.reduce((s, e) => s + (Number(e.valor_centavos) || 0), 0) : Number(c.ag.valor_centavos) || 0)
    : null;
  const statusAg = c.ehGrupo && c.etapasAg.some(e => ['aguardando', 'em_atendimento'].includes(e.status))
    ? 'em_atendimento'
    : (ROTULO_STATUS[c.ag.status] || 'outro');
  const slug = slugPublicoDaEmpresa(c.empresa);
  const out = {
    ...(incluirId ? { id: c.ag.id, grupoId: c.ag.grupo_id || null } : {}),
    salao: { nome: c.empresa.nome || '', whatsapp: normalizarWhatsapp(c.empresa.whatsapp) || null, slug },
    identidade: identidadePublica(c.empresa),
    agendamento: {
      data: String(c.ag.data), horario: hhmm(c.ag.horario), duracaoMin, servico: servicoNome,
      profissional: profNome, status: statusAg, precoCentavos
    },
    prazo: { cancelamentoPrazoMin: c.prazoMin, limiteIso: c.limite.toISOString() },
    remarcacoesRestantes: Math.max(0, MAX_REMARCACOES - (Number(c.acesso.remarcacoes) || 0)),
    pode: c.pode,
    push: { disponivel: canalPush().ativo() && c.empresa.lembretes_push_ativo !== false && ['agendado', 'confirmado'].includes(c.ag.status), chavePublica: canalPush().chavePublica() },
    calendario: calendarioDe(c.empresa, { data: String(c.ag.data), horario: hhmm(c.ag.horario), servico: servicoNome }, duracaoMin)
  };
  if (incluirId || incluirRebooking) {
    const servicoIds = [...new Set(c.etapasAg.map(e => e.servico_id).filter(Boolean))];
    out.rebooking = {
      disponivel: Boolean(slug && servicoIds.length),
      slug,
      servicoIds,
      profissionalId: !c.ehGrupo ? (c.ag.profissional_id || null) : null
    };
  }
  if (serieInfo) out.serie = serieInfo;
  if (c.ehGrupo) {
    out.etapas = c.etapasDetalhes.map(d => {
      const h = hhmm(d.ag.horario);
      const dur = Number(d.ag.duracao_min) || 30;
      return {
        servico: (d.servico && d.servico.nome) || 'Serviço',
        profissional: primeiroNome(d.profissional && d.profissional.nome),
        horario: h,
        fim: minutesToTime(timeToMinutes(h) + dur),
        duracaoMin: dur,
        precoCentavos: c.cfg.mostrarPreco ? Number(d.ag.valor_centavos) || 0 : null,
        status: ROTULO_STATUS[d.ag.status] || 'outro'
      };
    });
  }
  return out;
}

async function sincronizarVinculoAposRemarcacao(repo, agendamentoAntigoId, novosAgendamentos, userIdExplicito = null) {
  if (!Array.isArray(novosAgendamentos) || !novosAgendamentos.length) return;
  try {
    let userId = userIdExplicito;
    if (!userId) {
      const exist = await repo.list('cliente_reservas_vinculos', { empresa_id: repo.empresaId, agendamento_id: agendamentoAntigoId });
      userId = exist[0] ? exist[0].user_id : null;
    }
    if (!userId) return;
    for (const novo of novosAgendamentos) {
      if (!novo || !novo.id || !novo.cliente_id) continue;
      await repo.vincularReservaCliente({
        userId,
        clienteId: novo.cliente_id,
        agendamentoId: novo.id,
        grupoId: novo.grupo_id || null,
        origem: 'sessao_autenticada'
      });
    }
  } catch (err) {
    console.error('[agendar] erro ao propagar vínculo do cliente após remarcação:', erroParaLog(err));
  }
}

async function executarConfirmacao(c, origem = 'link_cliente') {
  if (!c.pode.confirmar) {
    const todosConfirmados = c.etapasAg.every(e => e.status === 'confirmado');
    throw todosConfirmados || !c.etapasAg.every(e => e.status === 'agendado') ? agendamentoMudou() : foraDoPrazo();
  }
  if (c.ehGrupo) {
    try {
      const r = await c.repo.atualizarStatusGrupo({ grupoId: c.ag.grupo_id, deStatus: ['agendado'], paraStatus: 'confirmado', updatedBy: null });
      if (!r) throw erroPublico('INDISPONIVEL_AGORA', 503, 'Não foi possível confirmar agora.');
    } catch (err) {
      if (err && err.code === 'AGENDAMENTO_MUDOU') throw agendamentoMudou();
      throw err;
    }
    await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: c.ag.id, tipo: 'status', de: 'agendado', para: 'confirmado', origem, extra: { grupo_id: c.ag.grupo_id, etapas_count: c.etapasAg.length } });
    return;
  }
  const agoraIso = c.agora.toISOString();
  const r = await c.repo.atualizarStatusAgendamentoSe(c.ag.id, ['agendado'], { status: 'confirmado', updated_at: agoraIso, updated_by: null });
  if (!r) throw agendamentoMudou();
  await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: c.ag.id, tipo: 'status', de: 'agendado', para: 'confirmado', origem });
}

async function executarCancelamento(c, origem = 'link_cliente') {
  if (!c.pode.cancelar) {
    const todosAtivos = c.etapasAg.every(e => STATUS_ATIVOS.includes(e.status));
    throw todosAtivos ? foraDoPrazo() : agendamentoMudou();
  }
  const de = c.ag.status;
  if (c.ehGrupo) {
    try {
      const r = await c.repo.atualizarStatusGrupo({ grupoId: c.ag.grupo_id, deStatus: STATUS_ATIVOS, paraStatus: 'cancelado', updatedBy: null });
      if (!r) throw erroPublico('INDISPONIVEL_AGORA', 503, 'Não foi possível cancelar agora.');
    } catch (err) {
      if (err && err.code === 'AGENDAMENTO_MUDOU') throw agendamentoMudou();
      throw err;
    }
    await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: c.ag.id, tipo: 'status', de, para: 'cancelado', origem, extra: { grupo_id: c.ag.grupo_id, etapas_count: c.etapasAg.length } });
    return;
  }
  const agoraIso = c.agora.toISOString();
  const r = await c.repo.atualizarStatusAgendamentoSe(c.ag.id, STATUS_ATIVOS, { status: 'cancelado', cancelled_by: null, updated_at: agoraIso, updated_by: null });
  if (!r) throw agendamentoMudou();
  await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: c.ag.id, tipo: 'status', de, para: 'cancelado', origem });
}

async function garantirContadorRemarcacao(repo, ag, remarcacoesAntes, agora) {
  const proximas = (Number(remarcacoesAntes) || 0) + 1;
  const ativos = (await repo.list('agendamento_acessos', { empresa_id: repo.empresaId, agendamento_id: ag.id }))
    .filter(a => !a.revogado_em);
  if (ativos.length) {
    for (const a of ativos) {
      if ((Number(a.remarcacoes) || 0) < proximas) {
        await repo.updateScoped('agendamento_acessos', a.id, { remarcacoes: proximas, updated_at: agora.toISOString() });
      }
    }
    return;
  }
  await criarAcesso(repo, ag, { origem: 'link_publico', timeZone: env.APP_TIMEZONE, agora });
  const criados = (await repo.list('agendamento_acessos', { empresa_id: repo.empresaId, agendamento_id: ag.id }))
    .filter(a => !a.revogado_em);
  for (const a of criados) {
    await repo.updateScoped('agendamento_acessos', a.id, { remarcacoes: proximas, updated_at: agora.toISOString() });
  }
}

async function executarRemarcacao(c, { data, horario, versaoOferta }, { origem = 'link_cliente', userId = null } = {}) {
  if (typeof horario !== 'string' || !HORA_RE.test(horario)) throw dadosInvalidos();
  if (versaoOferta !== undefined && (typeof versaoOferta !== 'string' || !/^[0-9a-f]{64}$/.test(versaoOferta))) throw dadosInvalidos();
  const { slots, opcoes, dispVersao } = await slotsDaRemarcacao(c, data);
  if (c.ehGrupo) {
    const escolhida = (opcoes || []).find(o => o.inicio === horario);
    if (!escolhida) throw horarioIndisponivel();
    if (versaoOferta && escolhida.versaoOferta !== versaoOferta) {
      throw erroPublico('OFERTA_ALTERADA', 409, 'As condições mudaram. Revise o horário antes de confirmar.');
    }
    const precoPorServ = new Map(c.etapasAg.map(e => [e.servico_id, Number(e.valor_centavos) || 0]));
    const etapasBanco = escolhida.etapas.map(e => ({
      servico_id: e.servicoId,
      profissional_id: e.profissionalId,
      horario: e.horario,
      duracao_min: e.duracaoMin,
      valor_centavos: precoPorServ.get(e.servicoId) ?? 0
    }));
    const novoExpiraEm = new Date(instanteLocal(data, escolhida.inicio, env.APP_TIMEZONE).getTime() + 24 * 3600e3).toISOString();
    let feito;
    try {
      feito = await c.repo.remarcarGrupo({
        grupoId: c.ag.grupo_id,
        deStatus: STATUS_ATIVOS,
        data,
        etapas: etapasBanco,
        dispVersao: dispVersao !== null && dispVersao !== undefined ? dispVersao : null,
        novoExpiraEm,
        createdBy: null
      });
    } catch (err) {
      if (err && err.code === 'AGENDAMENTO_MUDOU') throw agendamentoMudou();
      if (err && (err.code === 'SCHEDULE_CONFLICT' || err.code === 'ESCALA_MUDOU' || err.statusCode === 409)) throw horarioOcupado();
      throw err;
    }
    if (!feito) throw erroPublico('INDISPONIVEL_AGORA', 503, 'Não foi possível remarcar agora.');
    if (!c.acesso || !c.acesso.id) {
      await garantirContadorRemarcacao(c.repo, { id: feito.primeiroAgendamentoId, data, horario: escolhida.inicio }, Number(c.acesso && c.acesso.remarcacoes) || 0, c.agora);
    }
    await sincronizarVinculoAposRemarcacao(c.repo, c.ag.id, feito.novos || [], userId);
    await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: c.ag.id, tipo: 'reagendado', de: c.ag.status, para: 'reagendado', origem, extra: { grupo_id: c.ag.grupo_id, reagendado_para: feito.primeiroAgendamentoId, novo_grupo_id: feito.grupoId } });
    await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: feito.primeiroAgendamentoId, tipo: 'reagendado', de: null, para: 'agendado', origem, extra: { grupo_id: feito.grupoId, reagendado_de: c.ag.id } });
    return { primeiroId: feito.primeiroAgendamentoId, grupoId: feito.grupoId, novos: feito.novos || [] };
  }
  if (!slots.includes(horario)) throw horarioIndisponivel();
  const dados = {
    cliente_id: c.ag.cliente_id, servico_id: c.ag.servico_id, profissional_id: c.ag.profissional_id,
    data, horario, duracao_min: Number(c.ag.duracao_min) || 30, valor_centavos: Number(c.ag.valor_centavos) || 0, status: 'agendado',
    ...(dispVersao !== null && dispVersao !== undefined ? { disp_versao: dispVersao } : {})
  };
  const agoraIso = c.agora.toISOString();
  let novo;
  try {
    const feito = await c.repo.remarcarAgendamento({ originalId: c.ag.id, deStatus: STATUS_ATIVOS, agendamento: dados, permitirConflito: false, createdBy: null });
    if (feito) novo = feito.novo;
    else {
      novo = await c.repo.criarAgendamento({ agendamento: dados, permitirConflito: false, ignorarId: c.ag.id, createdBy: null });
      const antigo = await c.repo.atualizarStatusAgendamentoSe(c.ag.id, STATUS_ATIVOS, { status: 'reagendado', updated_at: agoraIso, updated_by: null });
      if (!antigo) {
        await c.repo.atualizarStatusAgendamentoSe(novo.id, ['agendado'], { status: 'cancelado', cancelled_by: null, updated_at: agoraIso, updated_by: null });
        throw agendamentoMudou();
      }
    }
  } catch (err) {
    if (err && err.code === 'AGENDAMENTO_MUDOU') throw agendamentoMudou();
    if (err && (err.code === 'SCHEDULE_CONFLICT' || err.statusCode === 409)) throw horarioOcupado();
    throw err;
  }
  const movidos = await moverAcessos(c.repo, c.ag.id, novo, { timeZone: env.APP_TIMEZONE, contarRemarcacao: true, agora: c.agora });
  if (!movidos) {
    await garantirContadorRemarcacao(c.repo, novo, Number(c.acesso && c.acesso.remarcacoes) || 0, c.agora);
  }
  await sincronizarVinculoAposRemarcacao(c.repo, c.ag.id, [novo], userId);
  await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: c.ag.id, tipo: 'reagendado', de: c.ag.status, para: 'reagendado', origem, extra: { reagendado_para: novo.id } });
  await registrarEventoAgenda(c.repo, AUTOR_CLIENTE, { agendamentoId: novo.id, tipo: 'reagendado', de: null, para: 'agendado', origem, extra: { reagendado_de: c.ag.id } });
  return { primeiroId: novo.id, grupoId: null, novos: [novo] };
}

const rotaLink = (caminho, fn) => router.post(`/meu-agendamento${caminho}`, limitarPorIp('link'), lerCorpo, async (req, res, next) => {
  try { await fn(req, res); } catch (err) { next(err); }
});

rotaLink('', async (req, res) => {
  res.json({ ok: true, data: visao(await contextoDoAcesso(req)) });
});

// Recuperação em lote para visitante com múltiplas reservas no mesmo aparelho (D-118).
// Só aceita tokens criptográficos já detidos pelo navegador; tokens inválidos/expirados vêm em `invalidos`.
rotaLink('/lote', async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || !Array.isArray(req.body.tokens)) throw dadosInvalidos();
  const unicos = [...new Set(req.body.tokens.filter(t => typeof t === 'string'))].slice(0, 20);
  const itens = [];
  const invalidos = [];
  const vistos = new Set();
  for (const token of unicos) {
    if (!TOKEN_RE.test(token)) { invalidos.push(token); continue; }
    try {
      const c = await contextoDoToken(token);
      const chave = c.ag.grupo_id ? `g:${c.ag.grupo_id}` : `a:${c.ag.id}`;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      itens.push({ token, ...visao(c, { incluirRebooking: true }) });
    } catch (_) {
      invalidos.push(token);
    }
  }
  itens.sort((a, b) => `${a.agendamento.data} ${a.agendamento.horario}`.localeCompare(`${b.agendamento.data} ${b.agendamento.horario}`));
  res.json({ ok: true, data: { itens, invalidos } });
});

rotaLink('/confirmar', async (req, res) => {
  const c = await contextoDoAcesso(req);
  await executarConfirmacao(c, 'link_cliente');
  res.json({ ok: true, data: visao(await contextoDoAcesso(req)) });
});

rotaLink('/cancelar', async (req, res) => {
  const c = await contextoDoAcesso(req);
  await executarCancelamento(c, 'link_cliente');
  res.json({ ok: true, data: visao(await contextoDoAcesso(req)) });
});

// Lembretes por push (C5): o cliente liga ou desliga no próprio aparelho. A assinatura fica presa
// ao link pessoal (acesso). Só endereços de servidores de push conhecidos são aceitos (SSRF).
async function executarPushAcesso(c, { acao, assinatura, endpoint }) {
  if (acao === 'assinar') {
    if (!canalPush().ativo() || c.empresa.lembretes_push_ativo === false) throw erroPublico('PUSH_INDISPONIVEL', 422, 'Os lembretes por notificação não estão disponíveis.');
    if (!['agendado', 'confirmado'].includes(c.ag.status)) throw agendamentoMudou();
    const a = validarAssinatura(assinatura);
    if (!a) throw dadosInvalidos();
    const hash = hashEndpoint(a.endpoint);
    const agoraIso = c.agora.toISOString();
    const existentes = (await c.repo.list('agendamento_push', { empresa_id: c.repo.empresaId, acesso_id: c.acesso.id })).filter(p => !p.revogado_em);
    const dele = existentes.find(p => p.endpoint_hash === hash);
    if (!dele) {
      if (existentes.length >= MAX_PUSH_POR_LINK) throw erroPublico('LIMITE_APARELHOS', 422, 'Limite de aparelhos com lembrete neste link.');
      try {
        await c.repo.insert('agendamento_push', { acesso_id: c.acesso.id, endpoint_hash: hash, assinatura: a, falhas: 0, created_at: agoraIso, updated_at: agoraIso });
      } catch (err) {
        if (err && err.code === '23505') {
          const outra = (await new SupabaseRepository(null).list('agendamento_push', { endpoint_hash: hash }))[0];
          if (!outra || String(outra.empresa_id) !== String(c.repo.empresaId)) throw dadosInvalidos();
          await c.repo.updateScoped('agendamento_push', outra.id, { acesso_id: c.acesso.id, assinatura: a, revogado_em: null, falhas: 0, created_at: agoraIso, updated_at: agoraIso });
        } else throw err;
      }
    }
    return { ativo: true };
  }
  if (acao === 'cancelar') {
    if (typeof endpoint !== 'string' || endpoint.length > 600) throw dadosInvalidos();
    const hash = hashEndpoint(endpoint);
    const doLink = (await c.repo.list('agendamento_push', { empresa_id: c.repo.empresaId, acesso_id: c.acesso.id })).filter(p => !p.revogado_em && p.endpoint_hash === hash);
    for (const p of doLink) await c.repo.updateScoped('agendamento_push', p.id, { revogado_em: c.agora.toISOString(), updated_at: c.agora.toISOString() });
    return { ativo: false };
  }
  throw dadosInvalidos();
}

rotaLink('/push', async (req, res) => {
  const c = await contextoDoAcesso(req, ['acao', 'assinatura', 'endpoint']);
  res.json({ ok: true, data: await executarPushAcesso(c, req.body) });
});

// Remarcação: mesmo serviço e mesmo profissional, regras do link público do salão (antecedência,
// janela, disponibilidade), mesma duração e preço já marcados. No máximo MAX_REMARCACOES por link.
async function slotsDaRemarcacao(c, data) {
  // (a versão da escala vai junto no retorno: cat.dispVersao, lida antes da disponibilidade)
  if (!dataValida(data)) throw dadosInvalidos();
  if (!c.pode.remarcar) throw foraDoPrazo();
  const cat = await carregarCatalogo(c.repo);
  if (c.ehGrupo) {
    const itens = c.etapasAg.map(e => ({ servicoId: e.servico_id, profissionalId: e.profissional_id }));
    const duracoesFixas = new Map(c.etapasAg.map(e => [e.servico_id, Number(e.duracao_min) || 30]));
    const precosFixos = new Map(c.etapasAg.map(e => [e.servico_id, Number(e.valor_centavos) || 0]));
    let r;
    try {
      r = await combinacoesPublicas(c.repo, cat, {
        data, itens, profissionalUnicoId: SEM_PREFERENCIA,
        ignorarIds: c.etapasAg.map(e => e.id), duracoesFixas, precosFixos
      }, limitesDoMomento(cat.cfg));
    } catch (err) {
      if (err && err.code === 'INDISPONIVEL') throw foraDoPrazo();
      throw err;
    }
    const opcoes = r.opcoes.filter(o => !(data === String(c.ag.data) && o.inicio === hhmm(c.ag.horario)));
    return { slots: opcoes.map(o => o.inicio), opcoes, lim: r.lim, dispVersao: cat.dispVersao };
  }
  const oferta = cat.ofertas.find(o => o.servico.id === c.ag.servico_id);
  const profissional = oferta && oferta.profissionais.find(p => p.id === c.ag.profissional_id);
  if (!profissional) throw foraDoPrazo();
  const lim = limiteDoServico(cat, oferta.servico, limitesDoMomento(cat.cfg));
  const r = await slotsDoProfissional(c.repo, cat, oferta.servico, profissional, data, lim, { ignorarId: c.ag.id, duracaoFixa: Number(c.ag.duracao_min) || undefined });
  // O próprio horário não é opção de "remarcar".
  const slots = r.slots.filter(h => !(data === String(c.ag.data) && h === hhmm(c.ag.horario)));
  return { slots, lim, dispVersao: cat.dispVersao };
}

rotaLink('/horarios', async (req, res) => {
  const c = await contextoDoAcesso(req, ['data']);
  const { slots, opcoes, lim } = await slotsDaRemarcacao(c, req.body.data);
  res.json({ ok: true, data: { data: req.body.data, slots, ...(opcoes ? { opcoes } : {}), primeiroDia: lim.minimo.data, ultimoDia: lim.ultimoDia } });
});

rotaLink('/remarcar', async (req, res) => {
  const c = await contextoDoAcesso(req, ['data', 'horario', 'etapas', 'versaoOferta']);
  await executarRemarcacao(c, req.body, { origem: 'link_cliente' });
  res.json({ ok: true, data: visao(await contextoDoAcesso(req, ['data', 'horario', 'etapas', 'versaoOferta'])) });
});

// Qualquer outro caminho sob /api/public: mesmo 404 (não cai no requireAuth).
router.use((req, res, next) => next(naoEncontrado()));

// Erros deste router nunca expõem detalhes internos (ids de conflito, mensagens do banco).
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  if (err && err.publico) return res.status(err.statusCode).json({ ok: false, error: { code: err.code, message: err.message } });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: { code: 'DADOS_INVALIDOS', message: 'Dados inválidos.' } });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: { code: 'DADOS_INVALIDOS', message: 'Dados inválidos.' } });
  console.error('[agendar] erro interno:', erroParaLog(err));
  res.status(500).json({ ok: false, error: { code: 'INDISPONIVEL_AGORA', message: 'Não foi possível concluir agora. Tente de novo em instantes.' } });
});

module.exports = {
  MAX_REMARCACOES, MAX_PUSH_POR_LINK, MAX_SERVICOS_PUBLICO, LIMITE_AVALIACOES_PUBLICO,
  ofertaVisitaPublica, publicBookingRouter: router, resetRateLimitPublico, limparCacheSlug,
  linksDaEnv: linksPublicos, configOnline, SLUG_RE, setRelogioParaTestes, ipTruncado,
  chaveNumero, erroParaLog, TIPO_EVENTO,
  // Reutilização pelo Portal do Cliente autenticado (D-118) — fonte única de regras:
  contextoDoAgendamento, visao, executarConfirmacao, executarCancelamento,
  slotsDaRemarcacao, executarRemarcacao, executarPushAcesso, resolverEmpresaPorSlug,
  sincronizarVinculoAposRemarcacao, canalPush, relogioPublico: () => relogio()
};
