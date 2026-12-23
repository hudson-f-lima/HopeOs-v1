require('dotenv').config();
const path = require('path');

function splitCsv(value, fallback = []) {
  return String(value || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean)
    .concat(fallback)
    .filter((v, i, arr) => arr.indexOf(v) === i);
}

function enabled(value) {
  return String(value).trim().toLowerCase() === 'true';
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

const nodeEnv = process.env.NODE_ENV || 'development';
const env = {
  PORT: Number(process.env.PORT || 3333),
  DATABASE_URL: process.env.DATABASE_URL || '',
  // P2a: limites do Postgres em ms (inteiro positivo; inválido ou ausente usa o padrão em db/postgresPool.js).
  PG_STATEMENT_TIMEOUT_MS: process.env.PG_STATEMENT_TIMEOUT_MS || '',
  PG_LOCK_TIMEOUT_MS: process.env.PG_LOCK_TIMEOUT_MS || '',
  PG_CONNECTION_TIMEOUT_MS: process.env.PG_CONNECTION_TIMEOUT_MS || '',
  NODE_ENV: nodeEnv,
  DATA_DIR: path.resolve(__dirname, '../../', process.env.DATA_DIR || '../data'),
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '',
  SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY || '',
  AUTH_GOOGLE_ENABLED: enabled(process.env.AUTH_GOOGLE_ENABLED),
  AUTH_APPLE_ENABLED: enabled(process.env.AUTH_APPLE_ENABLED),
  AUTH_MAGIC_LINK_ENABLED: enabled(process.env.AUTH_MAGIC_LINK_ENABLED),
  AUTH_OTP_ENABLED: enabled(process.env.AUTH_OTP_ENABLED),
  AUTH_LINK_IDENTITY_ENABLED: enabled(process.env.AUTH_LINK_IDENTITY_ENABLED),
  DEFAULT_EMPRESA_ID: process.env.DEFAULT_EMPRESA_ID || '00000000-0000-0000-0000-000000000001',
  API_ACCESS_TOKEN: process.env.API_ACCESS_TOKEN || '',
  AUTH_TIMEOUT_MS: positiveInteger(process.env.AUTH_TIMEOUT_MS, 5000),
  // Janela em que a credencial antiga de integração continua válida após rotação.
  INTEGRATION_ROTATION_OVERLAP_MIN: Number(process.env.INTEGRATION_ROTATION_OVERLAP_MIN || 60),
  // URL pública da PWA: destino dos links de convite e de recuperação de senha.
  APP_PUBLIC_URL: process.env.APP_PUBLIC_URL || '',
  LOGIN_RATE_LIMIT_MAX: positiveInteger(process.env.LOGIN_RATE_LIMIT_MAX, 10),
  // Tentativas de login/recuperação por IP (qualquer e-mail) na mesma janela.
  LOGIN_RATE_LIMIT_IP_MAX: positiveInteger(process.env.LOGIN_RATE_LIMIT_IP_MAX, 50),
  LOGIN_RATE_LIMIT_WINDOW_MIN: positiveInteger(process.env.LOGIN_RATE_LIMIT_WINDOW_MIN, 15),
  // Refresh tem um orçamento por IP separado do login para acomodar redes compartilhadas.
  AUTH_REFRESH_RATE_LIMIT_IP_MAX: positiveInteger(process.env.AUTH_REFRESH_RATE_LIMIT_IP_MAX, 120),
  // Requisições autenticadas por ator em cada janela. 0 = desligado (padrão): medir o pico antes de ligar.
  API_RATE_LIMIT_MAX: positiveInteger(process.env.API_RATE_LIMIT_MAX, 0),
  API_RATE_LIMIT_WINDOW_SEC: positiveInteger(process.env.API_RATE_LIMIT_WINDOW_SEC, 60),
  APP_TIMEZONE: process.env.APP_TIMEZONE || 'America/Sao_Paulo',
  // Agendamento online (draft docs/planning/AGENDAMENTO_ONLINE_DRAFT.md, opção B):
  // mapa JSON {"slug": "<uuid da empresa>"} configurado no servidor. Vazio = feature
  // DESLIGADA (todas as rotas /api/public/agendar respondem 404). Lido a cada requisição.
  PUBLIC_BOOKING_LINKS: process.env.PUBLIC_BOOKING_LINKS || '',
  PUBLIC_BOOKING_ANTECEDENCIA_MIN: Number(process.env.PUBLIC_BOOKING_ANTECEDENCIA_MIN || 120),
  PUBLIC_BOOKING_JANELA_DIAS: Number(process.env.PUBLIC_BOOKING_JANELA_DIAS || 30),
  PUBLIC_BOOKING_MAX_FUTUROS_POR_NUMERO: Number(process.env.PUBLIC_BOOKING_MAX_FUTUROS_POR_NUMERO || 2),
  PUBLIC_BOOKING_TETO_DIARIO: Number(process.env.PUBLIC_BOOKING_TETO_DIARIO || 50),
  PUBLIC_BOOKING_RATE_GET_MAX: Number(process.env.PUBLIC_BOOKING_RATE_GET_MAX || 60), // por IP, por minuto
  PUBLIC_BOOKING_RATE_POST_IP_MAX: Number(process.env.PUBLIC_BOOKING_RATE_POST_IP_MAX || 10), // por IP, por hora
  PUBLIC_BOOKING_RATE_POST_NUMERO_MAX: Number(process.env.PUBLIC_BOOKING_RATE_POST_NUMERO_MAX || 5), // por WhatsApp+salão, por hora
  PUBLIC_BOOKING_RATE_LINK_MAX: Number(process.env.PUBLIC_BOOKING_RATE_LINK_MAX || 30), // link pessoal do agendamento: por IP (/32 no IPv4), por minuto
  // Versão do aviso de privacidade aceito pela equipe ao criar a conta e entrar (D-018).
  // Trocar a versão faz todo usuário aceitar de novo no próximo acesso.
  PRIVACY_NOTICE_VERSION: process.env.PRIVACY_NOTICE_VERSION || '2026-11-10',
  // C5 (D-041): lembretes por push. As chaves VAPID só ficam no ambiente do servidor (Render); sem
  // elas o push fica desligado. LEMBRETES_INTERVALO_MS=0 desliga o agendador.
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || '',
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || '',
  VAPID_SUBJECT: process.env.VAPID_SUBJECT || '',
  LEMBRETES_INTERVALO_MS: process.env.LEMBRETES_INTERVALO_MS ? Number(process.env.LEMBRETES_INTERVALO_MS) : 60000,
  // D-139: medição opcional de latência (cabeçalho Server-Timing: total e db, sem dado pessoal).
  // Desligada por padrão; ligar só durante a medição (observability/serverTiming.js).
  SERVER_TIMING_ENABLED: process.env.SERVER_TIMING_ENABLED === 'true',
  // Consultas públicas de CEP, CNPJ e feriados (BrasilAPI/ViaCep). Ligadas por padrão; 'false' desliga
  // e a tela segue com preenchimento manual (services/consultasBrasil.js).
  CONSULTAS_BRASIL_ENABLED: process.env.CONSULTAS_BRASIL_ENABLED !== 'false',
  WHATSAPP_ENABLED: process.env.WHATSAPP_ENABLED || '',
  SMS_ENABLED: process.env.SMS_ENABLED || '',
  PUBLIC_BOOKING_AVISO_VERSAO: process.env.PUBLIC_BOOKING_AVISO_VERSAO || '2026-12-01',
  CORS_ORIGIN: splitCsv(process.env.CORS_ORIGIN || 'null,http://localhost:5173,http://127.0.0.1:5500')
};

// PR 6 (auditoria #210): trava operacional dos pagamentos da equipe (pagar 1 pessoa, pagar a equipe e estornar
// lote). Desligada por padrão; o Owner liga no ambiente do servidor na virada. Lida a cada pedido, sem cache.
function pagamentosEquipeLiberados() {
  return enabled(process.env.EQUIPE_PAGAMENTOS_LIBERADOS);
}

module.exports = { env, pagamentosEquipeLiberados };
