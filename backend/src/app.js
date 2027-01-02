const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const { conferirBanco } = require('./services/SaudeBanco');
const { env } = require('./config/env');
const routes = require('./routes');
const { authRouter } = require('./routes/auth');
const { adminRouter } = require('./routes/admin');
const { onboardingRouter } = require('./routes/onboarding');
const { estruturaRouter } = require('./routes/estrutura');
const { caixaRouter } = require('./routes/caixa');
const { pilotoRouter } = require('./routes/piloto');
const { relatoriosRouter } = require('./routes/relatorios');
const { financeiroOpsRouter } = require('./routes/financeiroOps');
const { gamificacaoRouter } = require('./routes/gamificacao');
const { desempenhoRouter } = require('./routes/desempenho');
const { cockpitRouter } = require('./routes/cockpit');
const { permissoesRouter } = require('./routes/permissoes');
const { disponibilidadeRouter } = require('./routes/disponibilidade');
const { seriesRouter } = require('./routes/series');
const { atendimentoRouter } = require('./routes/atendimento');
const { assinaturasRouter } = require('./routes/assinaturas');
const { assinantesRouter } = require('./routes/assinantes');
const { randomUUID } = require('crypto');
const { publicBookingRouter } = require('./routes/publicBooking');
const { clientePortalRouter } = require('./routes/clientePortal');
const { requireAuth } = require('./middleware/auth');
const { limiteUso } = require('./middleware/limiteUso');
const { securityHeaders } = require('./middleware/securityHeaders');
const { serverTiming } = require('./observability/serverTiming');
const { mapErrorForResponse, resumoErroParaLog } = require('./errors');

const app = express();
app.disable('x-powered-by'); // não anunciar Express/versão
app.use(securityHeaders); // primeiro: vale para 404, erros e preflight
app.use(serverTiming({ enabled: env.SERVER_TIMING_ENABLED })); // D-139: desligado por padrão
// Identificador por requisição: volta no cabeçalho e no corpo do erro 5xx, e sai no log.
// É o que o usuário informa ao suporte ("deu erro, código abc") — sem fornecedor de rastreio.
app.use((req, res, next) => { req.id = randomUUID().slice(0, 8); res.setHeader('X-Request-Id', req.id); next(); });

// Celular na mesma Wi-Fi acessa o frontend por um IP de rede local (192.168.x.x, 10.x.x.x,
// 172.16-31.x.x) cuja porta muda a cada sessao de teste; nao da pra fixar no CORS_ORIGIN.
const LAN_ORIGIN = /^https?:\/\/(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/;

const GITHUB_PAGES_ORIGIN = 'https://hudson-f-lima.github.io';
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const corsOptions = {
  origin(origin, callback) {
    // Requisições sem header Origin (server-to-server, curl, healthcheck).
    if (!origin) return callback(null, true);

    const emProducao = env.NODE_ENV === 'production';

    // Em produção, Origin: null (ex.: <iframe sandbox>, data:, file:) é bloqueado (D-120).
    if (origin === 'null') return callback(null, !emProducao);

    // Origens explicitamente configuradas nas variáveis de ambiente.
    if (env.CORS_ORIGIN.includes('*') || env.CORS_ORIGIN.includes(origin)) return callback(null, true);

    // GitHub Pages oficial do projeto (comparação exata).
    if (origin === GITHUB_PAGES_ORIGIN) return callback(null, true);

    // Localhost e rede local LAN permitidos somente fora de produção.
    if (!emProducao && (LOCAL_ORIGIN.test(origin) || LAN_ORIGIN.test(origin))) return callback(null, true);

    return callback(null, false);
  },
  // A PWA fica em outra origem: sem isto o navegador esconde o código de suporte e a espera do 429.
  exposedHeaders: ['X-Request-Id', 'Retry-After'],
  // Cacheia o preflight por 2h (teto do Chromium) para cortar OPTIONS repetidos no boot da PWA.
  maxAge: 7200
};

app.use(cors(corsOptions));
app.set('trust proxy', 1); // Render: req.ip do cliente real (rate limit de login)
// Maior corpo legítimo medido nos E2E: 777 B (POST /api/onboarding/servicos). Pior
// caso previsto: lista do onboarding (teto de 50 itens) ≈ 30 KB; comanda grande
// (100 itens) ≈ 15 KB. Não há upload/importação por HTTP (import-xlsx é CLI).
// 100kb dá folga de 3x sobre o pior caso e corta corpos de 5 MB (DoS barato).
const JSON_BODY_LIMIT = '100kb';
// A query pode conter dados pessoais ou credenciais. Mantém o caminho para diagnóstico.
morgan.token('url', req => (req.originalUrl || req.url).split('?')[0]);
// O mesmo código do cabeçalho X-Request-Id: sem ele, só as linhas de erro eram localizáveis.
morgan.token('rid', req => req.id);
app.use(morgan(':method :url :status :response-time ms - :res[content-length] req=:rid'));
// Agendamento online (público, sem login): antes do parser global (tem o seu, de
// 10 kB) e do requireAuth. Tenant só pelo mapa slug → empresa do servidor; sem o
// mapa (PUBLIC_BOOKING_LINKS) responde 404 em tudo. Nunca cria req.auth.
app.use('/api/public', publicBookingRouter);
// Portal autenticado do Cliente (D-118): isolado de B2B (usa cliente_contas, nunca req.auth).
app.use('/api/cliente', clientePortalRouter);
app.use(express.json({ limit: JSON_BODY_LIMIT }));

app.get('/', (req, res) => {
  res.redirect('/api/health');
});

app.get('/api/health', (req, res) => {
  // Render injeta a revisão; Cloud Run recebe o SHA na imagem. Divergência é indisponível.
  const shas = [process.env.RENDER_GIT_COMMIT, process.env.HOPEOS_BUILD_SHA].filter(Boolean);
  const commit_sha = shas.length && shas.every(sha => sha.length === 40 && /^[a-f0-9]{40}$/i.test(sha))
    && shas.every(sha => sha.toLowerCase() === shas[0].toLowerCase()) ? shas[0].toLowerCase() : null;
  res.json({ ok: true, app: 'HOPE OS V1 API', time: new Date().toISOString(), commit_sha });
});

// Saúde do banco (D-059): para o monitor externo perceber queda do Supabase. Público e sem dados.
app.get('/api/health/banco', async (req, res) => {
  const r = await conferirBanco();
  res.status(r.ok ? 200 : 503).json({ ok: r.ok, banco: r.ok ? 'ok' : 'indisponivel', time: new Date().toISOString() });
});

// Sessão (login/refresh/logout/me) antes do perímetro; o resto exige principal.
app.use('/api', authRouter);
app.use('/api', requireAuth);
app.use('/api', limiteUso); // depois do auth: a chave vem só de req.auth
app.use('/api', require('./middleware/painelCache').cachePainel.mutacoes);
app.use('/api', adminRouter);
app.use('/api', onboardingRouter);
app.use('/api', estruturaRouter);
app.use('/api', caixaRouter);
app.use('/api', require('./routes/caixaPeriodo').caixaPeriodoRouter);
app.use('/api', pilotoRouter);
app.use('/api', relatoriosRouter);
app.use('/api', financeiroOpsRouter);
app.use('/api', require('./routes/metasGanhos').metasGanhosRouter);
app.use('/api', gamificacaoRouter);
app.use('/api', desempenhoRouter);
app.use('/api', cockpitRouter);
app.use('/api', permissoesRouter);
app.use('/api', disponibilidadeRouter);
app.use('/api', seriesRouter);
app.use('/api', atendimentoRouter);
app.use('/api', assinaturasRouter);
app.use('/api', assinantesRouter);
app.use('/api', require('./routes/consultas').consultasRouter);
app.use('/api', routes);

app.use((err, req, res, next) => {
  // P2a: resposta já começou (streaming, timeout de cliente): o Express encerra a conexão; reescrever
  // status/corpo daria ERR_HTTP_HEADERS_SENT.
  if (res.headersSent) return next(err);
  const { statusCode, body } = mapErrorForResponse(err);
  // 4xx e esperado (sem token, validacao): uma linha, sem pilha, para nao afogar os erros reais.
  if (statusCode >= 500) {
    // Sem o objeto de erro inteiro (D-100): a mensagem e o detail do Postgres podem repetir o valor da linha.
    console.error(`[${statusCode}] req=${req.id} ${req.method} ${req.path} ${resumoErroParaLog(err)}`);
    body.error.requestId = req.id;
  } else console.warn(`[${statusCode}] req=${req.id} ${body.error.code}: ${body.error.message}${err && /^23\d{3}$/.test(String(err.code)) ? ` (pg ${err.code})` : ''}`);
  res.status(statusCode).json(body);
});

module.exports = { app, JSON_BODY_LIMIT };
