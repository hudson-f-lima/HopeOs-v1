const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { loadDataContract } = require('../services/DataContractService');
const { getSnapshot } = require('../services/SnapshotService');
const { buildDashboard, indicadoresOperacionais, pagamentosERepassesDoPainel } = require('../services/DashboardService');
const { buildFinanceReadModel } = require('../services/FinanceReadModel');
const { previewCheckout } = require('../engines/FinanceEngine');
const { resolveCheckoutInput, parseOverrides } = require('../engines/CheckoutInputResolver');
const { resolveComissaoPct } = require('../engines/CommissionResolver');
const { exigirServicoDoProfissional } = require('../services/ServicoDoProfissional');
const { validateCheckoutPayload, exigirChaveDoFechamento } = require('../validators/checkout.validator');
const { DEPOSIT_PAYMENT_CODE } = require('../flow/BookingDepositService');
const { ehFormaCarteira, partesDaCarteira } = require('../engines/formasInternas');
const { prepararEstornoCarteira, lancarEstornoCarteira, resumoDoEstorno } = require('../flow/EstornoCarteira');
const { normalizarCarteira, incluirCarteiraNoCheckout, resumoDaCarteira, conferirCarteira, lancarCarteiraNoFechamento } = require('../flow/CarteiraNoFechamento');
const { conferirAjusteComPlano, mudaPreco } = require('../engines/AjustePrecoEngine');
const { nomesDosAutores } = require('../auth/nomesDosAutores');
const { fecharComLedger, lancarFechamentoNoLedger, espelharComandaNaMemoria, espelharEstornoNaMemoria, escopoDoFechamento } = require('../flow/FechamentoLedger');
const { checkoutAnterior, revisaoFinanceira, comandoIdDoAgendamento, agendamentoDoCheckout, agendamentosDoCheckout, conflitoComandaDoAgendamento, AGENDAMENTO_COMANDA_JA_FECHADA } = require('../services/CheckoutReplay');
const { exigirDataExistente, validateCreateAgendamentoPayload, validateStatusChangePayload, validateReagendamentoPayload, validateSlotsQuery, assertTransicaoStatus, TRANSICOES } = require('../validators/agenda.validator');
const {
  validateUUID,
  dataExiste,
  validateCreateClientePayload,
  validateUpdateClientePayload,
  validateCreateServicoPayload,
  validateUpdateServicoPayload,
  validateCreateProfissionalPayload,
  validateUpdateProfissionalPayload,
  validateCreateProdutoPayload,
  validateUpdateProdutoPayload,
  validateEstoqueAjustePayload,
  validateCreateFormaPagamentoPayload,
  validateUpdateFormaPagamentoPayload,
  validateProfissionalServicosPayload,
  validateProfissionalServicoOverridePayload,
  validateCreateListaEsperaPayload,
  validateUpdateListaEsperaPayload
} = require('../validators/cadastros.validator');
const { buildSlotsDoDia, resolveDuracaoMin, agoraNoFuso, aplicarPolitica, ordenarPorRecomendacao } = require('../engines/SlotEngine');
const { carregarRecursoDaAgenda, agendaDoRecurso, assertRecursoLivre, camposDoRecurso } = require('../services/ResourceCapacityService');
const { assertUnidadeDoAgendamento, podeUnidadeDoAgendamento, filtroUnidadeAgenda, escopoUnidadeAgenda, unidadeDoNovoAgendamento } = require('../security/agendaUnidade');
const { disponibilidadeDoDia, cabe } = require('../engines/DisponibilidadeEngine');
const { timeToMinutes } = require('../engines/ScheduleEngine');
const { compativeis: esperaCompativel } = require('../engines/ListaEsperaEngine');

// Disponibilidade confirmada no servidor ao criar, remarcar ou esticar um atendimento (D-033).
// Fora dela, só quem tem agenda:encaixar e pede "forçar" (foraDaDisponibilidade), com registro.
// Empresa sem nenhuma regra da unidade ainda não configurou horários: comportamento anterior.
async function assertDentroDaDisponibilidade(req, repo, { profissional, data, horario, duracaoMin, forcar }) {
  const disp = await repo.carregarDisponibilidade();
  if (!disp) return { forcado: false };
  // Só uma empresa que nunca configurou nada (nenhuma regra nem exceção) fica com o comportamento
  // anterior. Zerar o horário da unidade não desliga a checagem (Red Team D-033).
  if (!disp.semanal.length && !disp.excecoes.length) return { forcado: false };
  const d = disponibilidadeDoDia({ data, semanal: disp.semanal, excecoes: disp.excecoes, profissional });
  if (cabe(d.periodos, timeToMinutes(String(horario).slice(0, 5)), Number(duracaoMin) || 30)) return { forcado: false };
  if (!forcar) {
    throw createAppError('FORA_DA_DISPONIBILIDADE', `Fora da disponibilidade: ${d.origem}.`, 409, { codigo: d.codigo, origem: d.origem });
  }
  exigirTambem(req, 'agenda:encaixar');
  return { forcado: true, origem: d.origem };
}
// Escala e reserva ao mesmo tempo (D-055): a disponibilidade é lida antes de gravar e o banco não
// tem trava comum entre escala e agendamento. Depois de gravar, confere de novo; se a escala mudou
// no meio (ex.: um bloqueio entrou), a reserva recém-criada é desfeita e quem agendava recebe 409.
async function escalaMudouDepois(repo, { profissional, data, horario, duracaoMin }) {
  const disp = await repo.carregarDisponibilidade();
  if (!disp || (!disp.semanal.length && !disp.excecoes.length)) return null;
  const d = disponibilidadeDoDia({ data, semanal: disp.semanal, excecoes: disp.excecoes, profissional });
  return cabe(d.periodos, timeToMinutes(String(horario).slice(0, 5)), Number(duracaoMin) || 30) ? null : d.origem;
}
const { montarLembretes, normalizarWhatsapp } = require('../engines/ReminderEngine');
const { env } = require('../config/env');
const { createAppError, mapErrorForResponse, resumoErroParaLog } = require('../errors');
const { InsightsService } = require('../services/InsightsService');
const { RetentionService } = require('../services/RetentionService');

const { authorize, assertOwn, authorizePor, exigirTambem, pode, assertNaoProprioDinheiro } = require('../auth/rbac');
const { assertRefsDaEmpresa } = require('./estrutura');
const { computeCotaParte } = require('../engines/insights/cotaParte');
const { autoriaDe } = require('../middleware/auth');
const { registrarEventoAgenda, montarHistorico } = require('../services/AgendaEventosService');
const { marcadoresDoDia, pagosDoDia } = require('../engines/MarcadoresAgendaEngine');
const { validateEstornoPayload } = require('../validators/estorno.validator');
const { saldoDaComanda, diasEntre, PRAZO_DIAS } = require('../engines/EstornoEngine');
const clock = require('../config/clock');
const { avisosRecepcao } = require('../engines/AgendaPoliticaEngine');
const { criarAcesso, moverAcessos } = require('../services/AcessoAgendamento');
const { sincronizarVinculoAposRemarcacao } = require('./publicBooking');
const { buildFichaCliente } = require('../engines/insights/fichaCliente');
const { salvarFoto, lerFoto, removerFoto } = require('../services/ProfissionalFotoStorage');

const businessSaas = require('./saas');

const router = express.Router();
router.use(require('./capacity').capacityRouter);

// Autoria nunca vem do cliente (ADR-005): recusa explícita em qualquer escrita.
const AUTHORSHIP_FIELDS = ['actor_id', 'actorId', 'actor_integration_id', 'integration_id', 'integrationId',
  'created_by', 'createdBy', 'updated_by', 'updatedBy', 'cancelled_by', 'cancelledBy'];
router.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH'].includes(req.method) && req.body && typeof req.body === 'object') {
    const field = AUTHORSHIP_FIELDS.find(f => Object.prototype.hasOwnProperty.call(req.body, f));
    if (field) return next(createAppError('FORBIDDEN_FIELD', `Campo proibido no payload: ${field}`, 422, { field }));
  }
  next();
});

// Cobertura do plano de assinatura nos itens marcados (D-043): ajusta o preço no servidor e devolve
// os usos a gravar. Data e hora = agora no fuso da empresa.
// Comanda vinda de um agendamento: vale o dia e a hora DO AGENDAMENTO (lidos do banco), como o selo
// da agenda. Antes valia o dia do fechamento: agendamento de terça fechado na segunda caía fora do
// plano de 3ª a 5ª (achado do dono, 2026-11-16). Comanda avulsa: agora.
async function coberturaDaComanda(req, repo, payload, resolved, vinculo, agora) {
  const { aplicarAssinaturas } = require('../services/AssinaturaCheckout');
  let dia = agora.data;
  let horario = `${String(Math.floor(agora.minuto / 60)).padStart(2, '0')}:${String(agora.minuto % 60).padStart(2, '0')}`;
  if (vinculo && vinculo.ag && vinculo.ag.data && vinculo.ag.horario) {
    dia = String(vinculo.ag.data).slice(0, 10);
    horario = String(vinculo.ag.horario).slice(0, 5);
  }
  return aplicarAssinaturas({ repo, auth: req.auth, actorId: autoriaDe(req.auth).actorId || null, payload, resolved, dia, horario });
}

// Com agendamento, o cliente já foi conferido contra a agenda da empresa.
async function buildServerResolvedCheckout(repo, payload, vinculo) {
  const informado = vinculo ? null : clienteDoCheckout(payload);
  const clienteId = informado ? validateUUID(informado, 'clienteId') : null;
  const [context, cliente] = await Promise.all([
    repo.loadCheckoutContext(), clienteId ? repo.getByIdScoped('clientes', clienteId) : null
  ]);
  if (clienteId && !cliente) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
  return resolveCheckoutInput({ payload, ...context });
}

async function requireActiveEntity(repo, table, id, label, notFoundCode) {
  const rows = await repo.list(table, { id, empresa_id: repo.empresaId });
  const row = rows[0];
  if (!row) throw createAppError(notFoundCode, `${label} não encontrado: ${id}`, 422, { id });
  if (row.ativo === false) throw createAppError(notFoundCode.replace('_NOT_FOUND', '_INACTIVE'), `${label} inativo: ${id}`, 422, { id });
  return row;
}

// Escopo "Próprio" no checkout: toda linha de serviço precisa ser do profissional
// do usuário, e produto só pode ser atribuído a ele (ou a ninguém).
function assertOwnCheckout(req, body) {
  if (!req.authz || !req.authz.own) return;
  const itens = Array.isArray(body && body.itens) ? body.itens : [];
  const servicos = itens.filter(i => (i.tipo || i.type) === 'servico');
  if (!servicos.length) throw createAppError('NOT_OWN_RESOURCE', 'Comanda sem atendimento do próprio profissional.', 403);
  for (const item of itens) {
    const prof = item.profissionalId || item.profissional_id || null;
    const tipo = item.tipo || item.type;
    if (tipo === 'servico' || prof) assertOwn(req, prof);
  }
}

async function requireScopedEntity(repo, table, id, label, notFoundCode) {
  const row = await repo.getByIdScoped(table, id);
  if (!row) throw createAppError(notFoundCode, `${label} não encontrado: ${id}`, 404, { id });
  return row;
}

function assertProdutoEconomics(produto) {
  if (produto.ativo !== false && Number(produto.preco_venda_centavos || 0) < Number(produto.custo_centavos || 0)) {
    throw createAppError('PRODUCT_BELOW_COST', 'Produto ativo nao pode vender abaixo do custo.', 422, {
      custoCentavos: produto.custo_centavos,
      precoVendaCentavos: produto.preco_venda_centavos
    });
  }
}

router.get('/saas/overview', authorize('painel:financeiro'), businessSaas.overview);
router.get('/saas/dunning', authorize('cadastros:ver'), businessSaas.dunning);
router.post('/saas/wallet/recharge-intent', authorize('admin'), businessSaas.recharge);
router.get('/noshow/policy', authorize('painel:financeiro'), businessSaas.policy);
router.put('/noshow/policy', authorize('painel:financeiro'), businessSaas.savePolicy);
router.post('/clientes/merge/:auditId/undo', authorize('clientes:editar'), businessSaas.undo);

router.get('/data-contract', authorize('cadastros:ver'), (req, res) => {
  res.json({ ok: true, data: loadDataContract() });
});

router.get('/snapshot', authorize('painel:financeiro'), async (req, res, next) => {
  try { res.json({ ok: true, data: await getSnapshot(req.auth.empresa_id) }); }
  catch (err) { next(err); }
});

router.get('/dashboard', authorize('painel:operacional'), async (req, res, next) => {
  try {
    if (!pode(req.auth, 'painel:financeiro')) {
      const repo = new SupabaseRepository(req.auth.empresa_id);
      const agenda = await repo.list('agendamentos', { empresa_id: repo.empresaId }, { campos: 'status', ordem: 'id' });
      return res.json({ ok: true, data: { kpis: indicadoresOperacionais(agenda) } });
    }
    if (req.query.visao === 'painel') {
      const repo = new SupabaseRepository(req.auth.empresa_id);
      return res.json({ ok: true, data: await pagamentosERepassesDoPainel(repo) });
    }
    res.json({ ok: true, data: buildDashboard(await getSnapshot(req.auth.empresa_id)) });
  } catch (err) { next(err); }
});

router.get('/financeiro/resumo', authorize('painel:financeiro'), async (req, res, next) => {
  try { res.json({ ok: true, data: buildFinanceReadModel(await getSnapshot(req.auth.empresa_id)) }); }
  catch (err) { next(err); }
});

// Contato e observações do cliente são dado pessoal (D-032 / Q5 / D-116): quem não
// tem clientes:contato (o profissional) recebe só nome, apelido e aniversário DD/MM (sem ano).
function diaMesAniversario(iso) {
  const s = iso ? String(iso).slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [, mm, dd] = s.split('-');
  return `${dd}/${mm}`;
}
const semContato = c => ({
  id: c.id,
  nome: c.nome,
  ativo: c.ativo,
  ...(c.apelido ? { apelido: c.apelido } : {}),
  ...(c.aniversario ? { aniversario_dia_mes: diaMesAniversario(c.aniversario) } : {})
});
const clientesVisiveis = (req, lista) => (pode(req.auth, 'clientes:contato') ? lista : lista.map(semContato));

// Q7 / S0.2: CPF/Pix integrais somente para financeiro autorizado ou titular.
// Colegas sem financeiro recebem máscara; demais dados internos continuam restritos.
const { projetarProfissional, assertEscritaFinanceiraProfissional } = require('../security/profissionalPii');
function profissionaisVisiveis(req, lista) {
  return (lista || [])
    .slice()
    .sort((a, b) => (Number(a.ordem_agenda ?? 100) - Number(b.ordem_agenda ?? 100)) || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR'))
    .map(p => projetarProfissional(req, p));
}

function origemOptOut(auth) {
  if (!auth || auth.principal_type !== 'user') return 'sistema';
  if (auth.role === 'recepcao') return 'recepcao';
  if (auth.role === 'admin' || auth.role === 'gestor') return 'gestao';
  return 'sistema';
}

router.get('/clientes', authorize('clientes:ver'), async (req, res, next) => {
  try { res.json({ ok: true, data: clientesVisiveis(req, await new SupabaseRepository(req.auth.empresa_id).list('clientes', { empresa_id: req.auth.empresa_id })) }); }
  catch (err) { next(err); }
});

router.get('/clientes/:id/ficha', authorize('clientes:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const cliente = await requireScopedEntity(repo, 'clientes', id, 'Cliente', 'CLIENT_NOT_FOUND');

    const verContato = pode(req.auth, 'clientes:contato');
    const verFinanceiro = pode(req.auth, 'painel:financeiro');
    // Os contratos legados de assinatura e espera não registram unidade.
    const escopoAgenda = escopoUnidadeAgenda(req.auth);
    const verRede = !escopoAgenda || escopoAgenda.incluirSemUnidade;
    const verAssinaturas = verRede && pode(req.auth, 'assinatura:ver');
    const verEspera = verRede && pode(req.auth, 'espera:ver');
    const agendaTotal = pode(req.auth, 'agenda:ver');
    const restringeAoProprio = !agendaTotal && req.auth.principal_type === 'user';
    const ownProfissionalId = restringeAoProprio ? (req.auth.profissional_id || '__sem_profissional__') : null;

    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    const [agendamentos, servicos, profissionais, candidatos, assinaturas, listaEspera] = await Promise.all([
      repo.list('agendamentos', { empresa_id: repo.empresaId, cliente_id: id }, filtroUnidadeAgenda(req.auth)),
      repo.list('servicos', { empresa_id: repo.empresaId }),
      repo.list('profissionais', { empresa_id: repo.empresaId }),
      verFinanceiro && !ownProfissionalId ? repo.list('comandos', { empresa_id: repo.empresaId, cliente_id: id }) : Promise.resolve([]),
      verAssinaturas ? repo.list('assinaturas', { empresa_id: repo.empresaId, cliente_id: id }) : Promise.resolve([]),
      verEspera ? repo.list('lista_espera', { empresa_id: repo.empresaId, cliente_id: id }) : Promise.resolve([])
    ]);

    const comandos = await comandasVisiveis(req, repo, candidatos);
    const comandoIds = comandos.map(c => c.id);
    const [comandoItens, estornos, assinaturaDados] = await Promise.all([
      comandoIds.length ? repo.listDasComandas('comando_itens', comandoIds) : Promise.resolve([]),
      comandoIds.length ? repo.listDasComandas('comanda_estornos', comandoIds) : Promise.resolve([]),
      assinaturas.length
        ? Promise.all([
          repo.list('assinatura_planos', { empresa_id: repo.empresaId }),
          repo.list('assinatura_plano_itens', { empresa_id: repo.empresaId }),
          repo.list('assinatura_cobrancas', { empresa_id: repo.empresaId }),
          repo.list('assinatura_usos', { empresa_id: repo.empresaId }),
          repo.list('assinatura_usos_estornos', { empresa_id: repo.empresaId })
        ])
        : Promise.resolve([[], [], [], [], []])
    ]);

    const [assinaturaPlanos, assinaturaPlanoItens, assinaturaCobrancas, assinaturaUsos, assinaturaUsosEstornos] = assinaturaDados;
    const data = buildFichaCliente({
      cliente,
      agendamentos,
      comandos,
      comandoItens,
      estornos,
      servicos,
      profissionais,
      assinaturas,
      assinaturaPlanos,
      assinaturaPlanoItens,
      assinaturaCobrancas,
      assinaturaUsos,
      assinaturaUsosEstornos,
      listaEspera,
      hoje,
      permissoes: { verContato, verFinanceiro, verAssinaturas, verEspera, ownProfissionalId }
    });
    data.identidade = await businessSaas.identitySummary(repo, req.auth, cliente);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Cadastro de cliente novo (inclusive o rápido, do novo agendamento). Editar um cliente que
// já existe continua com clientes:editar.
router.post('/clientes', authorize('clientes:criar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    let payload = validateCreateClientePayload(req.body);
    // Cadastro rápido (quem não edita clientes, ex.: profissional): só nome e WhatsApp, cliente
    // ativo e sem faltas; número já cadastrado é recusado, para não duplicar nem bloquear o
    // agendamento online daquele número (Red Team D-032, 2ª passada).
    if (!pode(req.auth, 'clientes:editar')) {
      const numero = payload.whatsapp ? normalizarWhatsapp(payload.whatsapp) : null;
      if (numero) {
        const existentes = await repo.list('clientes', { empresa_id: repo.empresaId });
        if (existentes.some(c => normalizarWhatsapp(c.whatsapp || c.telefone) === numero)) {
          throw createAppError('CLIENT_EXISTS', 'Já existe cliente com este WhatsApp. Procure pelo nome ao agendar.', 409);
        }
      }
      payload = { nome: payload.nome, ...(payload.whatsapp ? { whatsapp: payload.whatsapp } : {}), faltas: 0, ativo: true, aceita_mensagens: false, ...(payload.updated_at ? { updated_at: payload.updated_at } : {}) };
    }
    const { actorId } = autoriaDe(req.auth);
    const criado = await repo.insertScoped('clientes', { ...payload, created_by: actorId });
    res.status(201).json({ ok: true, data: pode(req.auth, 'clientes:contato') ? criado : { ...semContato(criado), whatsapp: criado.whatsapp || null } });
  } catch (err) { next(err); }
});

router.patch('/clientes/:id', authorize('clientes:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const atual = await requireScopedEntity(repo, 'clientes', id, 'Cliente', 'CLIENT_NOT_FOUND');
    const payload = validateUpdateClientePayload(req.body);
    if (payload.aceita_mensagens === true) {
      payload.opt_out_em = null;
      payload.opt_out_origem = null;
    } else if (payload.aceita_mensagens === false && (atual.aceita_mensagens === true || !atual.opt_out_em)) {
      payload.opt_out_em = new Date().toISOString();
      payload.opt_out_origem = origemOptOut(req.auth);
    }
    const { actorId } = autoriaDe(req.auth);
    res.json({ ok: true, data: await repo.updateScoped('clientes', id, { ...payload, updated_by: actorId }) });
  } catch (err) { next(err); }
});

router.get('/servicos', authorize('cadastros:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    res.json({ ok: true, data: await repo.list('servicos', { empresa_id: repo.empresaId }) });
  }
  catch (err) { next(err); }
});

router.post('/servicos', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const payload = validateCreateServicoPayload(req.body);
    await assertRefsDaEmpresa(repo, payload);
    res.status(201).json({ ok: true, data: await repo.insertScoped('servicos', payload) });
  } catch (err) { next(err); }
});

router.patch('/servicos/:id', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    await requireScopedEntity(repo, 'servicos', id, 'Serviço', 'SERVICE_NOT_FOUND');
    const payload = validateUpdateServicoPayload(req.body);
    await assertRefsDaEmpresa(repo, payload);
    res.json({ ok: true, data: await repo.updateScoped('servicos', id, payload) });
  } catch (err) { next(err); }
});

router.get('/profissionais', authorize('cadastros:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    res.json({ ok: true, data: profissionaisVisiveis(req, await repo.list('profissionais', { empresa_id: repo.empresaId })) });
  }
  catch (err) { next(err); }
});

router.post('/profissionais', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    assertEscritaFinanceiraProfissional(req);
    const payload = validateCreateProfissionalPayload(req.body);
    await assertRefsDaEmpresa(repo, payload);
    const criado = await repo.insertScoped('profissionais', payload);
    res.status(201).json({ ok: true, data: projetarProfissional(req, criado) });
  } catch (err) { next(err); }
});

router.patch('/profissionais/:id', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    await requireScopedEntity(repo, 'profissionais', id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    assertNaoProprioDinheiro(req, [id]);
    assertEscritaFinanceiraProfissional(req);
    const payload = validateUpdateProfissionalPayload(req.body);
    await assertRefsDaEmpresa(repo, payload);
    const atualizado = await repo.updateScoped('profissionais', id, payload);
    res.json({ ok: true, data: projetarProfissional(req, atualizado) });
  } catch (err) { next(err); }
});

const lerImagemBinaria = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '2mb' });

router.post('/profissionais/:id/foto', authorize('catalogo:editar'), lerImagemBinaria, async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const prof = await requireScopedEntity(repo, 'profissionais', id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    const saved = await salvarFoto(repo.empresaId, id, req.body, prof.foto_path || null);
    await repo.updateScoped('profissionais', id, { foto_path: saved.path, updated_at: new Date().toISOString() });
    res.json({ ok: true, data: { id, tem_foto: true } });
  } catch (err) { next(err); }
});

router.delete('/profissionais/:id/foto', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const prof = await requireScopedEntity(repo, 'profissionais', id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    if (prof.foto_path) await removerFoto(prof.foto_path);
    await repo.updateScoped('profissionais', id, { foto_path: null, updated_at: new Date().toISOString() });
    res.json({ ok: true, data: { id, tem_foto: false } });
  } catch (err) { next(err); }
});

router.get('/profissionais/:id/foto', authorize('cadastros:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const prof = await requireScopedEntity(repo, 'profissionais', id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    if (!prof.foto_path) throw createAppError('PHOTO_NOT_FOUND', 'Foto não encontrada.', 404);
    const foto = await lerFoto(prof.foto_path);
    if (!foto) throw createAppError('PHOTO_NOT_FOUND', 'Foto não encontrada.', 404);
    res.setHeader('Content-Type', foto.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(foto.buffer);
  } catch (err) { next(err); }
});

router.get('/produtos', authorize('cadastros:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    res.json({ ok: true, data: await repo.list('produtos', { empresa_id: repo.empresaId }) });
  }
  catch (err) { next(err); }
});

router.post('/produtos', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const { produto, estoqueInicial } = validateCreateProdutoPayload(req.body);
    const data = await repo.createProdutoComEstoque({
      produto,
      estoqueInicial,
      motivo: 'Estoque inicial do cadastro de produto'
    }, autoriaDe(req.auth));
    res.status(201).json({ ok: true, data });
  } catch (err) { next(err); }
});

router.patch('/produtos/:id', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const existing = await requireScopedEntity(repo, 'produtos', id, 'Produto', 'PRODUCT_NOT_FOUND');
    const payload = validateUpdateProdutoPayload(req.body);
    const merged = { ...existing, ...payload };
    assertProdutoEconomics(merged);
    let data;
    try {
      data = await repo.updateScoped('produtos', id, payload);
    } catch (dbErr) {
      if (dbErr && dbErr.code === '23514') {
        throw createAppError('PRODUCT_BELOW_COST', 'Produto ativo nao pode vender abaixo do custo.', 422, { produtoId: id });
      }
      throw dbErr;
    }
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

router.post('/produtos/:id/estoque/ajuste', authorize('estoque:ajustar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    await requireScopedEntity(repo, 'produtos', id, 'Produto', 'PRODUCT_NOT_FOUND');
    const payload = validateEstoqueAjustePayload(req.body);
    res.status(201).json({ ok: true, data: await repo.adjustProdutoEstoque(id, payload, autoriaDe(req.auth)) });
  } catch (err) { next(err); }
});

router.get('/formas-pagamento', authorize('cadastros:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    res.json({ ok: true, data: await repo.list('formas_pagamento', { empresa_id: repo.empresaId }) });
  }
  catch (err) { next(err); }
});

// Calculadora da taxa efetiva do parcelado (MDR + antecipação pro rata). Só ajuda a
// preencher a taxa da forma de pagamento; não grava nada.
router.get('/formas-pagamento/simular-taxa', authorize('pagamentos:editar'), (req, res, next) => {
  try {
    const num = (campo, padrao) => (req.query[campo] === undefined || req.query[campo] === '' ? padrao : Number(String(req.query[campo]).replace(',', '.')));
    const { calcularTaxaEfetiva } = require('../engines/taxaEfetiva');
    try {
      res.json({ ok: true, data: calcularTaxaEfetiva({ mdrPct: num('mdrPct', NaN), antecipacaoMesPct: num('antecipacaoMesPct', 0), parcelas: num('parcelas', 1) }) });
    } catch (err) {
      if (err instanceof RangeError) throw createAppError('INVALID_FIELD', err.message, 422);
      throw err;
    }
  } catch (err) { next(err); }
});

// Cria (ou atualiza a taxa de) "Crédito 2x" … "Crédito Nx" de uma vez. Sem `gravar: true`
// só devolve a prévia. Forma que já existe mantém nome e situação (ativa ou não); muda só
// a taxa e o prazo. Comandas já fechadas não mudam: a taxa fica gravada em cada pagamento.
router.post('/formas-pagamento/parcelados', authorize('pagamentos:editar'), async (req, res, next) => {
  try {
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const permitidos = ['mdrAte6Pct', 'mdr7a12Pct', 'antecipacaoMesPct', 'ateParcelas', 'gravar'];
    for (const k of Object.keys(b)) if (!permitidos.includes(k)) throw createAppError('INVALID_FIELD', `Campo desconhecido: ${k}.`, 422, { field: k });
    if (b.gravar !== undefined && typeof b.gravar !== 'boolean') throw createAppError('INVALID_FIELD', 'gravar deve ser true ou false.', 422, { field: 'gravar' });
    const { gerarParcelados } = require('../engines/taxaEfetiva');
    let formas;
    try {
      formas = gerarParcelados({ mdrAte6Pct: b.mdrAte6Pct, mdr7a12Pct: b.mdr7a12Pct, antecipacaoMesPct: b.antecipacaoMesPct === undefined ? 0 : b.antecipacaoMesPct, ateParcelas: b.ateParcelas === undefined ? 12 : b.ateParcelas });
    } catch (err) {
      if (err instanceof RangeError) throw createAppError('INVALID_FIELD', err.message, 422);
      throw err;
    }
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const atuais = new Map((await repo.list('formas_pagamento', { empresa_id: repo.empresaId })).map(f => [f.code, f]));
    const linhas = formas.map(f => ({ ...f, jaExiste: atuais.has(f.code), taxaAtualPct: atuais.has(f.code) ? Number(atuais.get(f.code).taxa_pct) : null }));
    if (b.gravar !== true) return res.json({ ok: true, data: { gravado: false, formas: linhas } });
    let criadas = 0; let atualizadas = 0;
    for (const f of linhas) {
      if (f.jaExiste) { await repo.updateFormaPagamento(f.code, { taxa_pct: f.taxaPct, dias_recebimento: f.diasRecebimento }); atualizadas++; }
      else { await repo.createFormaPagamento({ code: f.code, label: f.label, icon: null, taxa_pct: f.taxaPct, taxa_fixa_centavos: 0, dias_recebimento: f.diasRecebimento, ativo: true }); criadas++; }
    }
    res.status(criadas ? 201 : 200).json({ ok: true, data: { gravado: true, criadas, atualizadas, formas: linhas } });
  } catch (err) { next(err); }
});

router.post('/formas-pagamento', authorize('pagamentos:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const payload = validateCreateFormaPagamentoPayload(req.body);
    const existing = await repo.list('formas_pagamento', { empresa_id: repo.empresaId, code: payload.code });
    if (existing[0]) {
      throw createAppError('PAYMENT_METHOD_ALREADY_EXISTS', `Forma de pagamento ja existe: ${payload.code}. Use PATCH /formas-pagamento/${payload.code} para editar.`, 409, { code: payload.code });
    }
    res.status(201).json({ ok: true, data: await repo.createFormaPagamento(payload) });
  } catch (err) { next(err); }
});

router.patch('/formas-pagamento/:code', authorize('pagamentos:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const existing = await repo.list('formas_pagamento', { empresa_id: repo.empresaId, code: req.params.code });
    if (!existing[0]) throw createAppError('PAYMENT_METHOD_NOT_FOUND', `Forma de pagamento não encontrada: ${req.params.code}`, 404, { code: req.params.code });
    const payload = validateUpdateFormaPagamentoPayload(req.body);
    res.json({ ok: true, data: await repo.updateFormaPagamento(req.params.code, payload) });
  } catch (err) { next(err); }
});

router.get('/profissionais/:id/servicos', authorize('cadastros:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const profissional = await requireScopedEntity(repo, 'profissionais', id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    const f = { empresa_id: repo.empresaId };
    const links = await repo.list('profissional_servicos', { ...f, profissional_id: id });
    // O detalhe financeiro é sob demanda, com a mesma alçada da ficha (gestão ou titular).
    // Não acrescenta leituras ao catálogo geral nem modifica a resposta legada.
    if (req.query.comissoes !== '1' || !links.length || !(pode(req.auth, 'catalogo:editar') || req.auth.profissional_id === id)) {
      return res.json({ ok: true, data: links });
    }
    const lerIds = (table, ids) => emLotes([...new Set(ids.filter(Boolean))], lote => repo.list(table, f, { ids: lote, ordem: 'id' }));
    const [servicos, cargos] = await Promise.all([
      lerIds('servicos', links.map(l => l.servico_id)),
      lerIds('cargos', [profissional.cargo_id])
    ]);
    const categorias = await lerIds('servico_categorias', servicos.map(s => s.categoria_id));
    const porId = new Map(servicos.map(s => [s.id, s]));
    const overrides = parseOverrides(profissional);
    res.json({ ok: true, data: links.map(link => {
      const servico = porId.get(link.servico_id);
      if (!servico || servico.ativo === false || profissional.ativo === false) return { ...link, comissao_padrao: null, comissao_efetiva: null };
      const contexto = { servico, profissional, cargos, categorias };
      return { ...link,
        comissao_padrao: resolveComissaoPct(contexto),
        comissao_efetiva: resolveComissaoPct({ ...contexto, override: overrides[servico.id] || {} })
      };
    }) });
  } catch (err) { next(err); }
});

router.put('/profissionais/:id/servicos', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const profissional = await requireActiveEntity(repo, 'profissionais', id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    assertNaoProprioDinheiro(req, [id]);
    const { servicoIds } = validateProfissionalServicosPayload(req.body);
    for (const servicoId of servicoIds) {
      await requireActiveEntity(repo, 'servicos', servicoId, 'Serviço', 'SERVICE_NOT_FOUND');
    }
    const data = await repo.replaceProfissionalServicos(profissional.id, servicoIds);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

router.patch('/profissionais/:id/servicos/:servicoId/override', authorize('catalogo:editar'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const servicoId = validateUUID(req.params.servicoId, 'servicoId');
    await requireActiveEntity(repo, 'profissionais', id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    assertNaoProprioDinheiro(req, [id]);
    await requireActiveEntity(repo, 'servicos', servicoId, 'Serviço', 'SERVICE_NOT_FOUND');
    const links = await repo.list('profissional_servicos', {
      empresa_id: repo.empresaId,
      profissional_id: id,
      servico_id: servicoId
    });
    if (!links[0]) {
      throw createAppError('SERVICE_NOT_ALLOWED_FOR_PROFESSIONAL', 'Serviço não vinculado ao profissional.', 422, {
        profissionalId: id,
        servicoId: servicoId
      });
    }
    const payload = validateProfissionalServicoOverridePayload(req.body);
    res.json({ ok: true, data: await repo.setProfissionalServicoOverride(id, servicoId, payload) });
  } catch (err) { next(err); }
});

// Lê, por lista de ids e em lotes de 100, só o que os ícones do card precisam (D-077).
async function emLotes(ids, ler) {
  const lotes = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, (i + 1) * 100));
  return (await require('../utils/mapLimit').mapLimit(lotes, 4, ler)).flat();
}
// Vínculo 046 é fonte de recibo inclusive sem cliente. Se a leitura falhar, o horário permanece
// visível, mas o card não pode se declarar pago. Nenhum valor financeiro é exposto.
async function estadosDasComandasDaAgenda(repo, agendamentos, f) {
  const finalizados = agendamentos.filter(a => ['concluido', 'fechado'].includes(a.status)).map(a => a.id);
  if (!finalizados.length) return new Map();
  try {
    const vinculos = await emLotes(finalizados, l => repo.list('checkout_agendamentos_046', f, { agendamentoIds: l, campos: 'agendamento_id,comando_id' }));
    const recibos = [...new Set(vinculos.map(v => v.comando_id))];
    const estornos = await emLotes(recibos, l => repo.list('comanda_estornos', f, { comandoIds: l, campos: 'comando_id,tipo' }));
    const porRecibo = Map.groupBy(estornos, e => e.comando_id);
    return new Map(vinculos.map(v => [v.agendamento_id, saldoDaComanda({ estornos: porRecibo.get(v.comando_id) || [] }).status]));
  } catch (err) {
    console.error('[agenda] situação da comanda indisponível:', err?.code || 'erro');
    return new Map(finalizados.map(id => [id, 'indisponivel']));
  }
}
async function marcadoresDaAgenda(repo, agendamentos, verAssinatura) {
  const clienteIds = [...new Set(agendamentos.map(a => a.cliente_id).filter(Boolean))];
  const agendamentoIds = agendamentos.map(a => a.id);
  const f = { empresa_id: repo.empresaId };
  const [empresas, historico, comandas, eventos, assinaturas, estadosComanda] = await Promise.all([
    repo.list('empresas', { id: repo.empresaId }, { campos: 'id,regua_alerta_faltas,regua_sinal_faltas' }),
    emLotes(clienteIds, l => repo.list('agendamentos', f, { clienteIds: l, campos: 'id,cliente_id,data,horario,status' })),
    emLotes(clienteIds, l => repo.list('comandos', f, { clienteIds: l, campos: 'id,cliente_id,data,status' })),
    emLotes(agendamentoIds, l => repo.list('agendamento_eventos', f, { agendamentoIds: l, campos: 'agendamento_id,tipo,payload' })),
    verAssinatura ? emLotes(clienteIds, l => repo.list('assinaturas', f, { clienteIds: l })) : [],
    estadosDasComandasDaAgenda(repo, agendamentos, f)
  ]);
  const assinaturaIds = new Set(assinaturas.map(a => a.id));
  const [planos, cobrancas] = assinaturas.length ? await Promise.all([
    repo.list('assinatura_planos', f),
    repo.list('assinatura_cobrancas', f).then(r => r.filter(c => assinaturaIds.has(c.assinatura_id)))
  ]) : [[], []];
  return {
    marcadores: marcadoresDoDia({
      agendamentos, historico, comandas, eventos, assinaturas, planos, cobrancas,
      empresa: empresas[0] || {}, hoje: agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data, verAssinatura
    }),
    pagos: pagosDoDia({ agendamentos, eventos, estadosComanda }), estadosComanda
  };
}

// Agendamentos que a sessão vê (empresa do login; profissional só os próprios) e, para quem não vê
// contato de clientes, sem as observações dos horários de colegas (Red Team D-032).
async function agendaVisivel(req, repo, filtros = {}, opcoes = {}) {
  const filters = { empresa_id: req.auth.empresa_id, ...filtros };
  if (req.authz.own) filters.profissional_id = req.authz.profissionalId;
  // Isolamento por unidade (Red Team 2026-12-10): só as unidades autorizadas da sessão.
  const lista = await repo.list('agendamentos', filters, { ...opcoes, ...filtroUnidadeAgenda(req.auth) });
  const proprio = req.auth.profissional_id || null;
  return pode(req.auth, 'clientes:contato') ? lista : lista.map(a => (a.profissional_id === proprio ? a : { ...a, observacoes: undefined }));
}
async function comMarcadores(req, repo, data) {
  if (!data.length) return data;
  const { marcadores, pagos, estadosComanda } = await marcadoresDaAgenda(repo, data, pode(req.auth, 'assinatura:ver'));
  return data.map(a => ({ ...a, marcadores: marcadores[a.id] || [], pago: pagos.has(a.id), ...(estadosComanda.has(a.id) ? { comanda_status: estadosComanda.get(a.id) } : {}) }));
}

router.get('/agenda', authorize('agenda:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    if (req.query.data) exigirDataExistente(req.query.data, 'data');
    let data = await agendaVisivel(req, repo, req.query.data ? { data: req.query.data } : {});
    // Ícones do card (D-077): só a pedido da tela e só com o dia informado, para não pesar
    // em quem lê a agenda inteira. Assinatura só para quem pode ver assinaturas.
    if (req.query.marcadores === '1' && req.query.data) data = await comMarcadores(req, repo, data);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Semana da agenda num pedido só (Onda 2 de desempenho): de `de` até `ate` (padrão: de + 6), no
// máximo 7 dias. Uma leitura do período e os ícones calculados de uma vez; por dia, exatamente o
// que GET /agenda?data=D&marcadores=1 devolveria. Mesma ação e mesmos filtros da rota do dia.
const DIA_MS = 86400000;
function diaIso(v, campo) {
  const s = String(v ?? '');
  if (!dataExiste(s)) {
    throw createAppError('INVALID_DATE', `${campo} deve estar no formato AAAA-MM-DD.`, 400, { field: campo });
  }
  return s;
}
function diasDoPeriodo(query) {
  const de = diaIso(query.de, 'de');
  const ini = Date.parse(`${de}T00:00:00Z`);
  const ate = query.ate === undefined ? new Date(ini + 6 * DIA_MS).toISOString().slice(0, 10) : diaIso(query.ate, 'ate');
  const n = (Date.parse(`${ate}T00:00:00Z`) - ini) / DIA_MS + 1;
  if (n < 1 || n > 7) throw createAppError('INVALID_RANGE', 'Período inválido: ate vai de de até 6 dias depois (no máximo 7 dias).', 400, { field: 'ate' });
  return Array.from({ length: n }, (_, i) => new Date(ini + i * DIA_MS).toISOString().slice(0, 10));
}
router.get('/agenda/semana', authorize('agenda:ver'), async (req, res, next) => {
  try {
    const dias = diasDoPeriodo(req.query);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    let lista = await agendaVisivel(req, repo, {}, { inicio: dias[0], fim: dias[dias.length - 1] });
    if (req.query.marcadores === '1') lista = await comMarcadores(req, repo, lista);
    const porDia = Object.fromEntries(dias.map(d => [d, []]));
    for (const a of lista) porDia[String(a.data).slice(0, 10)]?.push(a);
    res.json({ ok: true, data: porDia });
  } catch (err) { next(err); }
});

// Lembretes de confirmação (D-011): agendamentos ainda não confirmados do dia
// (padrão: amanhã no fuso da empresa) com texto e link wa.me. Só leitura.
router.get('/agenda/lembretes', authorize('agenda:ver'), async (req, res, next) => {
  try {
    let data = req.query.data;
    if (data === undefined) {
      const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
      const [y, m, d] = hoje.split('-').map(Number);
      data = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    }
    if (!dataExiste(String(data))) {
      throw createAppError('INVALID_DATE', 'data deve estar no formato AAAA-MM-DD.', 422);
    }
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const filtroAgenda = { empresa_id: repo.empresaId, data };
    // WhatsApp do cliente só para recepção e gestão (decisão de 2026-11-15). Sem
    // agenda:lembretes, a pessoa vê só os próprios horários a confirmar, sem contato.
    const porWhatsapp = pode(req.auth, 'agenda:lembretes');
    if (!porWhatsapp && !req.auth.profissional_id) throw createAppError('INSUFFICIENT_ROLE', 'Sem permissão para esta ação.', 403, { action: 'agenda:lembretes' });
    if (req.authz.own || !porWhatsapp) filtroAgenda.profissional_id = req.authz.profissionalId || req.auth.profissional_id;
    const [empresas, agendamentos, clientes, servicos, profissionais] = await Promise.all([
      repo.list('empresas', { id: repo.empresaId }),
      repo.list('agendamentos', filtroAgenda, filtroUnidadeAgenda(req.auth)),
      repo.list('clientes', { empresa_id: repo.empresaId }),
      repo.list('servicos', { empresa_id: repo.empresaId }),
      repo.list('profissionais', { empresa_id: repo.empresaId })
    ]);
    const r = montarLembretes({ data, agendamentos, clientes, servicos, profissionais, empresa: empresas[0] });
    if (!porWhatsapp) {
      r.itens = r.itens.map(({ texto, link, motivo, ...i }) => ({ ...i, link: null, motivo: null }));
      r.comLink = 0;
    }
    res.json({ ok: true, data: { ...r, whatsapp: porWhatsapp } });
  } catch (err) { next(err); }
});

// Sugestão de horários livres (slots-âncora). Somente leitura: o POST /agenda
// continua revalidando conflito na gravação.
router.get('/agenda/slots', authorize('agenda:ver'), async (req, res, next) => {
  try {
    const query = validateSlotsQuery(req.query);
    assertOwn(req, query.profissionalId);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [profissional, servico] = await Promise.all([
      requireActiveEntity(repo, 'profissionais', query.profissionalId, 'Profissional', 'PROFESSIONAL_NOT_FOUND'),
      requireActiveEntity(repo, 'servicos', query.servicoId, 'Serviço', 'SERVICE_NOT_FOUND')
    ]);
    const recurso = await carregarRecursoDaAgenda(repo, { ...query, profissional, auth: req.auth });
    const [empresa, servicos, agendamentos] = await Promise.all([
      repo.empresaComDisponibilidade(),
      repo.list('servicos', { empresa_id: repo.empresaId }),
      repo.list('agendamentos', { empresa_id: repo.empresaId, profissional_id: profissional.id, data: query.data })
    ]);
    const result = buildSlotsDoDia({
      data: query.data,
      profissional,
      empresa: empresa || {},
      servico,
      servicosAtivos: servicos.filter(s => s.ativo !== false),
      agendamentos: await agendaDoRecurso(repo, recurso, agendamentos),
      recurso,
      duracaoMin: query.duracaoMin,
      agora: agoraNoFuso(env.APP_TIMEZONE, clock.agora()),
      // D-079: a recepção e o profissional usam a mesma grade do link (D-069): de cada janela livre,
      // em passos da duração efetiva. A grade do salão + bordas deixou de aparecer na lista. Horário
      // digitado à mão continua aceito no POST, que revalida conflito e escala.
      gradePorDuracao: true
    });
    // Política de sugestão (D-054): marca `sugerido` dentro da grade; "Ver todos" mostra a grade inteira.
    const slots = aplicarPolitica(result.slots, result.politica, 'recepcao');
    const ordenados = query.ordenar === 'tetris' ? ordenarPorRecomendacao(slots) : slots;
    res.json({ ok: true, data: { ...result, slots: ordenados, profissionalId: profissional.id, servicoId: servico.id } });
  } catch (err) { next(err); }
});

router.post('/agenda', authorize('agenda:criar'), async (req, res, next) => {
  try {
    const payload = validateCreateAgendamentoPayload(req.body);
    // Encaixe (horário já ocupado) é permissão própria (D-032).
    if (payload.permitirConflito) exigirTambem(req, 'agenda:encaixar');
    assertOwn(req, payload.profissionalId);
    const { actorId } = autoriaDe(req.auth);
    const repo = new SupabaseRepository(req.auth.empresa_id);

    if (payload.clienteId) await requireActiveEntity(repo, 'clientes', payload.clienteId, 'Cliente', 'CLIENT_NOT_FOUND');
    const servico = await requireActiveEntity(repo, 'servicos', payload.servicoId, 'Serviço', 'SERVICE_NOT_FOUND');
    const profissional = await requireActiveEntity(repo, 'profissionais', payload.profissionalId, 'Profissional', 'PROFESSIONAL_NOT_FOUND');

    // Mesma regra do GET /agenda/slots: override do profissional > serviço > 30.
    const duracaoMin = resolveDuracaoMin({ servico, profissional, duracaoMin: payload.duracaoMin });
    // Versão da escala ANTES de conferir (D-058): se mudar até a gravação, o banco recusa (026).
    const [dispVersao] = await Promise.all([
      repo.versaoDisponibilidade().catch(() => null), exigirServicoDoProfissional(repo, profissional.id, servico.id)
    ]);
    const fora = await assertDentroDaDisponibilidade(req, repo, { profissional, data: payload.data, horario: payload.horario, duracaoMin, forcar: payload.foraDaDisponibilidade });
    const recurso = await carregarRecursoDaAgenda(repo, { ...payload, profissional, auth: req.auth });
    // Unidade sempre resolvida no servidor (nunca do body): recurso, profissional, seleção ou a única.
    const unidadeId = unidadeDoNovoAgendamento(req.auth, { profissional, recursoUnidadeId: recurso && recurso.unidade_id });
    await assertRecursoLivre(repo, { recurso, data: payload.data, horario: payload.horario, duracaoMin });
    const avisos = await avisosDaAgenda(repo, { clienteId: payload.clienteId, servico, data: payload.data, horario: payload.horario, aceitar: payload.aceitarAvisos });
    // Vaga dada a alguém da lista de espera (D-054/D-055): o item é da empresa, do mesmo cliente,
    // do mesmo serviço e ainda ativo. Trocou o serviço no formulário? O pedido da espera não é
    // baixado (era para outro serviço): o servidor recusa o vínculo e a tela grava sem ele.
    let itemEspera = null;
    if (payload.listaEsperaId) {
      exigirTambem(req, 'espera:gerir');
      itemEspera = await requireScopedEntity(repo, 'lista_espera', validateUUID(payload.listaEsperaId, 'listaEsperaId'), 'Item da lista de espera', 'WAITLIST_ITEM_NOT_FOUND');
      // Outro cliente: nunca baixa (quem esperava não foi agendado), com ou sem a decisão (D-060).
      if (itemEspera.cliente_id !== payload.clienteId) {
        throw createAppError('WAITLIST_MISMATCH', 'Este pedido da lista de espera é de outro cliente.', 422);
      }
      // Mesmo cliente, outro serviço: só baixa se a recepção decidiu (e isso fica no histórico).
      if (itemEspera.servico_id !== payload.servicoId && !payload.baixarEsperaOutroServico) {
        throw createAppError('WAITLIST_SERVICO_DIFERENTE', 'Este pedido da lista de espera é de outro serviço. Decida se ele sai da espera.', 422, { servicoPedidoId: itemEspera.servico_id, servicoAgendadoId: payload.servicoId });
      }
      if (!['aguardando', 'contatado'].includes(itemEspera.status)) {
        throw createAppError('WAITLIST_ALREADY_USED', 'Este pedido da lista de espera já foi resolvido.', 409);
      }
    }

    // Baixa da espera ANTES de gravar e atômica (D-055): dois pedidos ao mesmo tempo com o mesmo
    // item — só um leva; o outro recebe 409 e nada é gravado. Se a gravação falhar, o item volta.
    const statusEsperaAntes = itemEspera ? itemEspera.status : null; // guardado antes da baixa (para devolver)
    if (itemEspera) {
      const tomado = await repo.atualizarStatusSe('lista_espera', itemEspera.id, ['aguardando', 'contatado'], { status: 'agendado' });
      if (!tomado) throw createAppError('WAITLIST_ALREADY_USED', 'Este pedido da lista de espera acabou de ser usado em outro agendamento.', 409);
    }
    // Conflito checado e gravado atomicamente no banco (agendamento_criar, migration 007).
    let created;
    try {
      created = await repo.criarAgendamento({
      agendamento: {
        cliente_id: payload.clienteId,
        servico_id: payload.servicoId,
        profissional_id: payload.profissionalId,
        data: payload.data,
        horario: payload.horario,
        duracao_min: duracaoMin,
        valor_centavos: servico.valor_centavos || 0,
        status: 'agendado',
        ...(unidadeId ? { unidade_id: unidadeId } : {}),
        ...camposDoRecurso(recurso),
        ...(!fora.forcado && dispVersao !== null ? { disp_versao: dispVersao } : {})
      },
      permitirConflito: payload.permitirConflito,
      createdBy: actorId
    });
      if (!fora.forcado && created) {
        const mudou = await escalaMudouDepois(repo, { profissional, data: payload.data, horario: payload.horario, duracaoMin });
        if (mudou) {
          const agoraIso = clock.agora().toISOString();
          await repo.atualizarStatusAgendamentoSe(created.id, ['agendado', 'confirmado'], { status: 'cancelado', cancelled_by: actorId || null, updated_at: agoraIso, updated_by: actorId || null });
          await registrarEventoAgenda(repo, req.auth, { agendamentoId: created.id, tipo: 'status', de: 'agendado', para: 'cancelado', extra: { motivo: 'escala_mudou_durante_reserva', origem: mudou } });
          throw createAppError('ESCALA_MUDOU', `A escala mudou enquanto o horário era gravado (${mudou}). Nada ficou reservado: escolha outro horário.`, 409, { origem: mudou });
        }
      }
    } catch (err) {
      if (itemEspera) {
        // A reserva não aconteceu: devolve o pedido à espera. Se nem isso der, avisa no erro.
        try {
          const volta = await repo.atualizarStatusSe('lista_espera', itemEspera.id, ['agendado'], { status: statusEsperaAntes });
          if (!volta) throw new Error('item mudou');
        } catch (_) {
          err.details = { ...(err.details || {}), listaEspera: 'nao_devolvida' };
          console.error('[agenda] pedido da lista de espera não voltou para a espera após falha ao gravar');
        }
      }
      throw err;
    }
    // Encaixe forçado fora da disponibilidade fica registrado no próprio evento de criação.
    await registrarEventoAgenda(repo, req.auth, { agendamentoId: created && created.id, tipo: 'criado', de: null, para: (created && created.status) || 'agendado', extra: {
      ...(fora.forcado ? { fora_da_disponibilidade: fora.origem } : {}),
      ...(avisos.length ? { excecao_regras: avisos.map(a => a.codigo) } : {}),
      // D-060: pedido da espera baixado por este agendamento (e, se o serviço era outro, por decisão da recepção).
      ...(itemEspera ? { espera_baixada: { id: itemEspera.id, servico_pedido: itemEspera.servico_id, servico_agendado: payload.servicoId, outro_servico_por_decisao: itemEspera.servico_id !== payload.servicoId } } : {})
    } });

    res.status(201).json({ ok: true, data: created });
  } catch (err) { next(err); }
});

// Regras da agenda (D-049, 024): na recepção, AVISA. Sem `aceitarAvisos`, devolve 409 com a
// lista e não grava; com ele, grava e a exceção vai para o histórico do horário.
async function avisosDaAgenda(repo, { clienteId, servico, data, horario, ignorarId, aceitar }) {
  if (!clienteId) return [];
  const [[empresa], doCliente] = await Promise.all([
    repo.list('empresas', { id: repo.empresaId }),
    repo.list('agendamentos', { empresa_id: repo.empresaId, cliente_id: clienteId })
  ]);
  const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
  const avisos = avisosRecepcao({ empresa: empresa || {}, servico, novo: { servicoId: servico && servico.id, data, horario, ignorarId }, agendamentosDoCliente: doCliente, hoje });
  if (avisos.length && !aceitar) {
    throw createAppError('REGRAS_DA_AGENDA', avisos.map(a => a.mensagem).join(' '), 409, { avisos });
  }
  return avisos;
}

// D-032: o status pedido decide a permissão — cancelar, remarcar ou atender (confirmar,
// chegada, início, conclusão, falta). Encaixe na remarcação exige agenda:encaixar também.
function conferirAlteracaoComSinal(req, ag, operacao) {
  if (!ag.deposit_status || ag.deposit_status === 'none') return;
  if (!req.auth.unit_ids?.includes(ag.unidade_id) || (req.auth.unit_id && req.auth.unit_id !== ag.unidade_id)) {
    throw createAppError('UNIT_NOT_AUTHORIZED', 'Unidade fora do acesso do usuário.', 403);
  }
  // Um cancelamento pendente pode vencer a corrida com a liquidação. Nesse caso
  // o webhook tardio credita a carteira; a escrita compara o estado observado.
  if (ag.deposit_status === 'pending' && operacao === 'cancelado') return;
  if (ag.deposit_status === 'paid' && ['aguardando','em_atendimento'].includes(operacao)) return;
  throw createAppError('AGENDA_SINAL_PROTEGIDO', 'Esta alteração exige o fluxo de liquidação ou conciliação do sinal.', 409);
}
const permissaoDoStatus = req => {
  const status = req.body && req.body.novoStatus;
  if (status === 'cancelado') return 'agenda:cancelar';
  if (status === 'reagendado') return 'agenda:editar';
  return 'agenda:atender';
};
router.patch('/agenda/:id/status', authorizePor(permissaoDoStatus, 'agenda:atender|agenda:cancelar|agenda:editar'), async (req, res, next) => {
  try {
    const { novoStatus } = validateStatusChangePayload(req.body);
    const id = validateUUID(req.params.id, 'id');
    const { actorId } = autoriaDe(req.auth);
    const repo = new SupabaseRepository(req.auth.empresa_id);

    const original = await repo.getByIdScoped('agendamentos', id);
    if (!original) throw createAppError('AGENDAMENTO_NOT_FOUND', `Agendamento não encontrado: ${id}`, 404, { id });
    // Inclui o legado sem unidade: só quem cobre todas as unidades (ou empresa de uma unidade).
    assertUnidadeDoAgendamento(req.auth, original);
    assertOwn(req, original.profissional_id);
    conferirAlteracaoComSinal(req, original, novoStatus);
    assertTransicaoStatus(original.status, novoStatus);
    // Capturado antes do update: o objeto lido pode ser o mesmo que o update altera.
    const statusAnterior = original.status;

    const now = new Date().toISOString();
    if (novoStatus !== 'reagendado') {
      const patch = { status: novoStatus, updated_at: now, updated_by: actorId };
      if (novoStatus === 'cancelado') patch.cancelled_by = actorId;
      const updated = await repo.atualizarStatusAgendamentoSe(original.id, [statusAnterior], patch);
      if (!updated) throw createAppError('AGENDAMENTO_ALTERADO', 'A reserva foi alterada. Atualize a agenda.', 409);
      await registrarEventoAgenda(repo, req.auth, { agendamentoId: original.id, tipo: 'status', de: statusAnterior, para: novoStatus });
      // D-129: cancelar só libera o horário; a oferta automática da espera fica desligada.
      return res.json({ ok: true, data: { original: updated } });
    }

    const reagendamento = validateReagendamentoPayload(req.body);
    if (reagendamento.permitirConflito) exigirTambem(req, 'agenda:encaixar');
    const novoServicoId = reagendamento.novoServicoId || original.servico_id;
    const novoProfissionalId = reagendamento.novoProfissionalId || original.profissional_id;
    assertOwn(req, novoProfissionalId);

    let servico = null;
    if (reagendamento.novoServicoId) servico = await requireActiveEntity(repo, 'servicos', novoServicoId, 'Serviço', 'SERVICE_NOT_FOUND');
    const profNovo = await requireActiveEntity(repo, 'profissionais', novoProfissionalId, 'Profissional', 'PROFESSIONAL_NOT_FOUND');

    // Só quando o par muda: remarcar dia ou hora de um horário antigo continua possível.
    if (novoServicoId !== original.servico_id || novoProfissionalId !== original.profissional_id) {
      await exigirServicoDoProfissional(repo, novoProfissionalId, novoServicoId);
    }

    const recurso = await carregarRecursoDaAgenda(repo, { resourceId: original.resource_id, unidadeId: original.unidade_id, profissional: profNovo, auth: req.auth });
    const duracaoMinNovo = reagendamento.novaDuracaoMin || (servico ? (servico.duracao_min || original.duracao_min) : original.duracao_min);
    await assertRecursoLivre(repo, { recurso, data: reagendamento.novaData, horario: reagendamento.novoHorario, duracaoMin: duracaoMinNovo, ignorarId: original.id });
    const dispVersaoRe = await repo.versaoDisponibilidade().catch(() => null); // D-058: antes de conferir
    const foraRe = await assertDentroDaDisponibilidade(req, repo, { profissional: profNovo, data: reagendamento.novaData, horario: reagendamento.novoHorario, duracaoMin: duracaoMinNovo, forcar: reagendamento.foraDaDisponibilidade });
    // Regras da agenda só quando o dia muda (trocar serviço ou hora no mesmo dia não cria horário novo para o cliente).
    const avisosRe = reagendamento.novaData !== String(original.data).slice(0, 10)
      ? await avisosDaAgenda(repo, { clienteId: original.cliente_id, servico: servico || await repo.getByIdScoped('servicos', novoServicoId), data: reagendamento.novaData, horario: reagendamento.novoHorario, ignorarId: original.id, aceitar: reagendamento.aceitarAvisos })
      : [];

    // O original ainda está ativo neste momento: é ignorado na checagem de conflito.
    const dadosNovo = {
        ...camposDoRecurso(recurso),
        cliente_id: original.cliente_id,
        servico_id: novoServicoId,
        profissional_id: novoProfissionalId,
        data: reagendamento.novaData,
        horario: reagendamento.novoHorario,
        duracao_min: duracaoMinNovo,
        valor_centavos: servico ? (servico.valor_centavos ?? original.valor_centavos) : original.valor_centavos,
        // Editar pelo card (trocar só serviço ou profissional, mesmo dia e hora) não desfaz a
        // confirmação do cliente; mudar dia ou hora volta para "agendado" (o cliente reconfirma).
        status: statusAnterior === 'confirmado' && reagendamento.novaData === String(original.data).slice(0, 10)
          && String(reagendamento.novoHorario).slice(0, 5) === String(original.horario).slice(0, 5) ? 'confirmado' : 'agendado',
        ...(!foraRe.forcado && dispVersaoRe !== null ? { disp_versao: dispVersaoRe } : {})
      };
    // 027 (D-063): novo + original "reagendado" numa transação, se o original ainda estiver como
    // foi lido (senão 409 AGENDAMENTO_MUDOU e nada é gravado). Banco sem a 027: dois passos, como antes.
    let novo; let updatedOriginal;
    const feito = await repo.remarcarAgendamento({ originalId: original.id, deStatus: [statusAnterior], agendamento: dadosNovo, permitirConflito: reagendamento.permitirConflito, createdBy: actorId });
    if (feito) { novo = feito.novo; updatedOriginal = feito.original; }
    else {
      novo = await repo.criarAgendamento({ agendamento: dadosNovo, permitirConflito: reagendamento.permitirConflito, ignorarId: original.id, createdBy: actorId });
      updatedOriginal = await repo.updateScoped('agendamentos', original.id, { status: 'reagendado', updated_at: now, updated_by: actorId });
    }
    await registrarEventoAgenda(repo, req.auth, {
      agendamentoId: original.id, tipo: 'reagendado', de: statusAnterior, para: 'reagendado',
      extra: { reagendado_para: (novo && novo.id) || null }
    });
    await registrarEventoAgenda(repo, req.auth, {
      agendamentoId: novo && novo.id, tipo: 'reagendado', de: null, para: (novo && novo.status) || 'agendado',
      origem: 'reagendamento', extra: { reagendado_de: original.id, ...(foraRe.forcado ? { fora_da_disponibilidade: foraRe.origem } : {}), ...(avisosRe.length ? { excecao_regras: avisosRe.map(a => a.codigo) } : {}) }
    });
    // O link pessoal do cliente (017) passa a mostrar o novo horário. Best-effort: sem a 017 ou
    // em falha, o cliente só perde o link (a recepção pode gerar outro).
    // Ocorrência de série (018) remarcada sozinha continua na série, no mesmo lugar da sequência.
    if (novo && original.serie_id) {
      try { await repo.updateScoped('agendamentos', novo.id, { serie_id: original.serie_id, serie_seq: original.serie_seq }); }
      catch (err) { console.error('[agenda] marcação de série não acompanhou a remarcação:', (err && err.code) || 'erro'); }
    }
    if (novo) {
      try { await moverAcessos(repo, original.id, novo, { timeZone: env.APP_TIMEZONE }); }
      catch (err) { console.error('[agenda] link pessoal não acompanhou a remarcação:', (err && err.code) || 'erro'); }
      try { await sincronizarVinculoAposRemarcacao(repo, original.id, [novo]); }
      catch (err) { console.error('[agenda] vínculo do cliente não acompanhou a remarcação:', (err && err.code) || 'erro'); }
    }

    res.json({ ok: true, data: { original: updatedOriginal, novo } });
  } catch (err) { next(err); }
});

// Troca de cliente no card (D-051). Duas intenções, registros diferentes:
//   correcao       — o cliente estava errado (engano de cadastro): o original vira "reagendado"
//                    (neutro) e nada conta contra quem estava;
//   vaga_repassada — o cliente desistiu e outra pessoa assume o horário: o original vira
//                    "cancelado" com o evento "vaga_repassada", que a confiabilidade ignora
//                    (o salão não perdeu o horário: não é falta nem cancelamento tardio).
// Mesmo horário, profissional, serviço, duração e valor; gravado pelo agendamento_criar (atômico).
// O novo nasce "agendado" (quem vem é que confirma). O link pessoal do anterior NÃO acompanha
// (ele não pode ver nem remarcar um horário que não é mais dele); a série não acompanha.
// Só horário futuro, agendado ou confirmado; só quem edita a agenda de todos (não o profissional).
const MOTIVOS_TROCA = ['correcao', 'vaga_repassada'];
router.post('/agenda/:id/trocar-cliente', authorize('agenda:editar'), async (req, res, next) => {
  try {
    if (req.authz && req.authz.own) throw createAppError('INSUFFICIENT_ROLE', 'Só a recepção ou a gestão troca o cliente de um horário.', 403);
    const id = validateUUID(req.params.id, 'id');
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const clienteId = validateUUID(b.clienteId, 'clienteId');
    if (!MOTIVOS_TROCA.includes(b.motivo)) throw createAppError('INVALID_FIELD', 'motivo deve ser correcao ou vaga_repassada.', 422, { field: 'motivo' });
    const { actorId } = autoriaDe(req.auth);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const original = await repo.getByIdScoped('agendamentos', id);
    if (!original) throw createAppError('AGENDAMENTO_NOT_FOUND', `Agendamento não encontrado: ${id}`, 404, { id });
    assertUnidadeDoAgendamento(req.auth, original);
    conferirAlteracaoComSinal(req, original, 'trocar_cliente');
    if (!['agendado', 'confirmado'].includes(original.status)) throw createAppError('INVALID_STATUS', 'Só dá para trocar o cliente de um horário agendado ou confirmado.', 422);
    const agora = agoraNoFuso(env.APP_TIMEZONE, clock.agora());
    const dia = String(original.data).slice(0, 10); const hora = String(original.horario).slice(0, 5);
    const [h, m] = hora.split(':').map(Number);
    if (dia < agora.data || (dia === agora.data && h * 60 + m <= agora.minuto)) throw createAppError('INVALID_STATUS', 'O horário já começou ou passou: a troca não muda o que já aconteceu.', 422);
    if (original.cliente_id === clienteId) throw createAppError('INVALID_FIELD', 'É o mesmo cliente.', 422, { field: 'clienteId' });
    await requireActiveEntity(repo, 'clientes', clienteId, 'Cliente', 'CLIENT_NOT_FOUND');
    const servico = await repo.getByIdScoped('servicos', original.servico_id);
    const avisos = await avisosDaAgenda(repo, { clienteId, servico, data: dia, horario: hora, aceitar: b.aceitarAvisos === true });

    const novo = await repo.criarAgendamento({
      agendamento: {
        cliente_id: clienteId, servico_id: original.servico_id, profissional_id: original.profissional_id,
        data: dia, horario: hora, duracao_min: original.duracao_min, valor_centavos: original.valor_centavos, status: 'agendado'
      },
      ignorarId: original.id,
      createdBy: actorId
    });
    const statusOriginal = b.motivo === 'vaga_repassada' ? 'cancelado' : 'reagendado';
    const patch = { status: statusOriginal, updated_at: new Date().toISOString(), updated_by: actorId };
    if (statusOriginal === 'cancelado') patch.cancelled_by = actorId;
    await repo.updateScoped('agendamentos', original.id, patch);
    const extra = { motivo: b.motivo, cliente_de: original.cliente_id, cliente_para: clienteId, para: novo && novo.id };
    await registrarEventoAgenda(repo, req.auth, { agendamentoId: original.id, tipo: b.motivo === 'vaga_repassada' ? 'vaga_repassada' : 'cliente_corrigido', de: original.status, para: statusOriginal, extra });
    await registrarEventoAgenda(repo, req.auth, { agendamentoId: novo && novo.id, tipo: 'criado', de: null, para: 'agendado', origem: 'troca_cliente', extra: { de: original.id, motivo: b.motivo, ...(avisos.length ? { excecao_regras: avisos.map(a => a.codigo) } : {}) } });
    // Lista de espera: quem estava aguardando este serviço e ganhou o horário passa a "agendado".
    try {
      const espera = (await repo.list('lista_espera', { empresa_id: repo.empresaId, cliente_id: clienteId, servico_id: original.servico_id }))
        .filter(x => x.status === 'aguardando' || x.status === 'contatado');
      for (const x of espera) await repo.updateScoped('lista_espera', x.id, { status: 'agendado' });
    } catch (err) { console.error('[agenda] lista de espera não acompanhou a troca:', (err && err.code) || 'erro'); }
    res.json({ ok: true, data: { original: { id: original.id, status: statusOriginal }, novo } });
  } catch (err) { next(err); }
});

// #327: salvar explicitamente a escolha do cliente no mesmo horário, antes da cobrança.
// Sem trocar titular preexistente nem movimentar caixa, lista de espera ou link público.
// Mesmo limite por ator/empresa das mutações pontuais protegidas, sem nova infraestrutura.
const rateLimitIdentificarCliente = rateLimit({
  windowMs: 60000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: req => `${req.auth?.empresa_id || '-'}|${req.auth?.actor_id || '-'}`,
  handler: (req, res, next) => next(createAppError('API_RATE_LIMITED', 'Muitas identificações em sequência. Espere um minuto e tente de novo.', 429))
});
router.post('/agenda/:id/identificar-cliente', rateLimitIdentificarCliente, authorize('agenda:editar'), async (req, res, next) => {
  try {
    exigirTambem(req, 'comanda:fechar');
    if (req.auth.principal_type !== 'user' || !req.auth.actor_id) throw createAppError('ACTOR_REQUIRED', 'Identificar o horário exige usuário autenticado.', 403);
    const id = validateUUID(req.params.id, 'id');
    const b = req.body || {};
    const opcional = (v, campo) => v === null ? null : validateUUID(v, campo);
    const clienteId = opcional(b.clienteId, 'clienteId');
    const anteriorId = opcional(b.anteriorId, 'anteriorId');
    const eventoId = opcional(b.eventoId, 'eventoId');
    const chave = typeof b.chave === 'string' && /^[a-zA-Z0-9_-]{12,100}$/.test(b.chave) ? b.chave : null;
    if (!chave || (anteriorId === null) !== (eventoId === null) || clienteId === anteriorId) throw createAppError('INVALID_FIELD', 'Confira a identificação anterior.', 422);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const ag = await repo.getByIdScoped('agendamentos', id);
    if (!ag) throw createAppError('AGENDAMENTO_NOT_FOUND', 'Horário não encontrado.', 404);
    assertUnidadeDoAgendamento(req.auth, ag);
    assertOwn(req, ag.profissional_id);
    assertTransicaoStatus(ag.status, 'concluido');
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    if (String(ag.data).slice(0, 10) > hoje || ag.grupo_id || (ag.deposit_status && ag.deposit_status !== 'none')) throw createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'Identifique este atendimento pela agenda.', 409);
    if (clienteId) await requireActiveEntity(repo, 'clientes', clienteId, 'Cliente', 'CLIENT_NOT_FOUND');
    const store = req.app.locals.onda05?.store;
    if (!store) throw createAppError('CHECKOUT_TRANSACAO_NECESSARIA', 'Este horário exige identificação no fechamento.', 409);
    const data = await store.transaction(tx => repo.identificarClienteNoCheckout({ clienteId, ag: { ...ag }, rascunho: { anteriorId, eventoId, chave } }, autoriaDe(req.auth), tx.client));
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Aviso de agendamento online novo para a recepção (C3, D-038). Sem migration: "visto" fica no
// aparelho (a tela manda `desde`, o instante em que alguém viu pela última vez ali). Devolve os
// agendamentos criados pelo link público desde então (até 7 dias, no máximo 50). Profissional
// só vê os próprios, como na agenda.
const TIPO_ORIGEM_ONLINE = 'origem_link_publico';
router.get('/agenda/online-novos', authorize('agenda:ver'), async (req, res, next) => {
  try {
    const agora = clock.agora();
    const minimo = new Date(agora.getTime() - 7 * 864e5);
    let desde = req.query.desde === undefined ? new Date(agora.getTime() - 864e5) : new Date(String(req.query.desde));
    if (Number.isNaN(desde.getTime())) throw createAppError('INVALID_DATE', 'desde deve ser uma data e hora ISO.', 422);
    if (desde < minimo) desde = minimo;
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const eventos = await repo.eventosAgendaDesde(TIPO_ORIGEM_ONLINE, desde.toISOString(), 100);
    const ids = [...new Set(eventos.map(e => e.agendamento_id).filter(Boolean))].slice(0, 50);
    // A tela consulta esta rota o tempo todo e quase sempre não há nada novo: sem evento, só a leitura
    // de eventos. Com evento, lê apenas os agendamentos e nomes citados (no máximo 50).
    const porIds = (tabela, lista, campos) => lista.length
      ? repo.list(tabela, { empresa_id: repo.empresaId }, { ids: [...new Set(lista)], campos }) : [];
    const lidos = new Map((await porIds('agendamentos', ids)).map(a => [a.id, a]));
    const proprio = req.authz && req.authz.own ? (req.authz.profissionalId || req.auth.profissional_id) : null;
    const nome = (lista, id) => ((lista.find(x => x.id === id) || {}).nome) || null;
    const criadoEm = new Map(eventos.map(e => [e.agendamento_id, e.created_at]));
    const visiveis = ids.map(id => lidos.get(id)).filter(Boolean)
      .filter(a => podeUnidadeDoAgendamento(req.auth, a)).filter(a => !proprio || a.profissional_id === proprio);
    const [clientes, servicos, profissionais] = await Promise.all(
      [['clientes', 'cliente_id'], ['servicos', 'servico_id'], ['profissionais', 'profissional_id']]
        .map(([tabela, coluna]) => porIds(tabela, visiveis.map(a => a[coluna]).filter(Boolean), 'id,nome')));
    const itens = visiveis.map(a => ({
      agendamentoId: a.id, data: String(a.data), horario: String(a.horario).slice(0, 5), status: a.status,
      clienteNome: nome(clientes, a.cliente_id), servicoNome: nome(servicos, a.servico_id), profissionalNome: nome(profissionais, a.profissional_id),
      criadoEm: criadoEm.get(a.id) || null
    }));
    res.json({ ok: true, data: { desde: desde.toISOString(), agora: agora.toISOString(), total: itens.length, itens } });
  } catch (err) { next(err); }
});

// Link pessoal do agendamento para o cliente (017, D-038): a recepção gera ao mandar o lembrete
// por WhatsApp. Devolve o código uma única vez; o banco guarda só o hash. Só para horários ainda
// por acontecer (agendado ou confirmado).
router.post('/agenda/:id/link-cliente', authorize('agenda:lembretes'), async (req, res, next) => {
  try {
    const id = validateUUID(req.params.id, 'id');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const ag = await requireScopedEntity(repo, 'agendamentos', id, 'Agendamento', 'AGENDAMENTO_NOT_FOUND');
    assertUnidadeDoAgendamento(req.auth, ag);
    if (!['agendado', 'confirmado'].includes(ag.status)) {
      throw createAppError('AGENDAMENTO_ENCERRADO', 'Só dá para gerar o link de um horário agendado ou confirmado.', 409, { status: ag.status });
    }
    const { actorId } = autoriaDe(req.auth);
    const clienteEsperado = ag.cliente_id ?? null;
    const gerar = transactionClient => criarAcesso(repo, ag, { origem: 'recepcao', createdBy: actorId || null, timeZone: env.APP_TIMEZONE, agora: clock.agora(), transactionClient });
    const store = req.app.locals.onda05?.store;
    // #327: enquanto nasce o link, a identificação não muda o destinatário. A escrita usa a mesma conexão da trava.
    const token = store ? await store.transaction(async tx => {
      await repo.conferirClienteVinculadoNoCheckout({ agendamentoId: id }, tx.client, clienteEsperado, true);
      return gerar(tx.client);
    }) : await gerar();
    res.status(201).json({ ok: true, data: { token } });
  } catch (err) { next(err); }
});

// Trilha de status do agendamento (agendamento_eventos), do mais antigo ao mais
// novo. Profissional só lê os próprios. Eventos são best-effort: pode haver lacuna.
router.get('/agenda/:id/historico', authorize('agenda:ver'), async (req, res, next) => {
  try {
    const id = validateUUID(req.params.id, 'id');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const agendamento = await requireScopedEntity(repo, 'agendamentos', id, 'Agendamento', 'AGENDAMENTO_NOT_FOUND');
    assertUnidadeDoAgendamento(req.auth, agendamento);
    assertOwn(req, agendamento.profissional_id);
    res.json({ ok: true, data: { agendamentoId: id, statusAtual: agendamento.status, eventos: await montarHistorico(repo, id) } });
  } catch (err) { next(err); }
});

router.patch('/agenda/:id/duracao', authorize('agenda:editar'), async (req, res, next) => {
  try {
    const duracaoMin = Number(req.body && req.body.duracaoMin);
    if (!Number.isInteger(duracaoMin) || duracaoMin < 10 || duracaoMin > 480) {
      throw createAppError('INVALID_DURATION', 'Duração deve ser um inteiro entre 10 e 480 minutos.', 422);
    }
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    const agendamento = await requireScopedEntity(repo, 'agendamentos', id, 'Agendamento', 'AGENDAMENTO_NOT_FOUND');
    assertUnidadeDoAgendamento(req.auth, agendamento);
    assertOwn(req, agendamento.profissional_id);
    conferirAlteracaoComSinal(req, agendamento, 'duracao');
    const { actorId } = autoriaDe(req.auth);
    const duracaoAnterior = agendamento.duracao_min ?? null;
    let foraDur = { forcado: false };
    if (duracaoMin > Number(duracaoAnterior || 0)) {
      const prof = await requireScopedEntity(repo, 'profissionais', agendamento.profissional_id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
      foraDur = await assertDentroDaDisponibilidade(req, repo, { profissional: prof, data: agendamento.data, horario: agendamento.horario, duracaoMin, forcar: req.body && req.body.foraDaDisponibilidade === true });
    }
    const updated = await repo.updateScoped('agendamentos', id, {
      duracao_min: duracaoMin,
      updated_at: new Date().toISOString(),
      updated_by: actorId
    }).catch(err => {
      if (err.code === 'SCHEDULE_CONFLICT') err.message = 'Horário ocupado: com essa duração, bate com outro atendimento. Nada foi alterado.';
      throw err;
    });
    await registrarEventoAgenda(repo, req.auth, { agendamentoId: id, tipo: 'duracao', de: duracaoAnterior, para: duracaoMin, extra: foraDur.forcado ? { fora_da_disponibilidade: foraDur.origem } : {} });
    res.json({ ok: true, data: { id: updated.id, duracaoMin: updated.duracao_min } });
  } catch (err) { next(err); }
});

router.get('/catalog', authorize('clientes:ver'), authorize('cadastros:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [clientes, servicos, produtos, profissionais, formas_pagamento, profissional_servicos] = await Promise.all([
      repo.list('clientes', { empresa_id: repo.empresaId }),
      repo.list('servicos', { empresa_id: repo.empresaId }),
      repo.list('produtos', { empresa_id: repo.empresaId }),
      repo.list('profissionais', { empresa_id: repo.empresaId }),
      repo.list('formas_pagamento', { empresa_id: repo.empresaId }),
      repo.list('profissional_servicos', { empresa_id: repo.empresaId })
    ]);
    res.json({ ok: true, data: { clientes: clientesVisiveis(req, clientes), servicos, produtos, profissionais: profissionaisVisiveis(req, profissionais), formas_pagamento, profissional_servicos } });
  } catch (err) { next(err); }
});

// Vínculo opcional checkout → agenda, validado ANTES de gravar a comanda: o
// checkout é a fonte de verdade financeira e não pode fechar dizendo que concluiu
// um agendamento que a máquina de estados (TRANSICOES) não deixa concluir
// (cancelado, no_show, reagendado). A retomada autenticada do mesmo fechamento
// acontece antes desta validação, sem abrir outro lançamento financeiro.
const STATUS_JA_PAGOS = ['concluido', 'fechado'];
function clienteDoCheckout(pedido) {
  return pedido.clienteId || pedido.cliente_id || null; // mesma leitura do repositório: o conferido é o gravado
}
const MAX_AGENDAMENTOS_POR_COMANDA = 20;
function extrairIdsVinculoBody(body) {
  if (!body || typeof body !== 'object') return [];
  if (body.agendamentoIds !== undefined && body.agendamentoIds !== null && !Array.isArray(body.agendamentoIds)) {
    throw createAppError('INVALID_FIELD', 'agendamentoIds deve ser uma lista de UUIDs.', 422, { field: 'agendamentoIds' });
  }
  const brutos = [];
  if (body.agendamentoId !== undefined && body.agendamentoId !== null && body.agendamentoId !== '') {
    brutos.push({ val: body.agendamentoId, field: 'agendamentoId' });
  }
  if (Array.isArray(body.agendamentoIds)) {
    for (const v of body.agendamentoIds) {
      if (v !== undefined && v !== null && v !== '') brutos.push({ val: v, field: 'agendamentoIds' });
    }
  }
  if (!brutos.length) return [];
  const vistos = new Set();
  const ids = [];
  for (const { val, field } of brutos) {
    const id = validateUUID(val, field);
    if (!vistos.has(id)) { vistos.add(id); ids.push(id); }
  }
  if (ids.length > MAX_AGENDAMENTOS_POR_COMANDA) {
    throw createAppError('INVALID_FIELD', `Uma comanda aceita até ${MAX_AGENDAMENTOS_POR_COMANDA} agendamentos vinculados.`, 422, { field: 'agendamentoIds' });
  }
  return ids;
}
async function validarVinculoAgendamento(req, repo) {
  const ids = extrairIdsVinculoBody(req.body);
  if (!ids.length) return null;
  const informouCliente = Object.hasOwn(req.body, 'clienteId') || Object.hasOwn(req.body, 'cliente_id');
  const clienteBody = clienteDoCheckout(req.body);
  const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
  const ags = [];
  let identificacao = null;
  for (const agendamentoId of ids) {
    const ag = await repo.getByIdScoped('agendamentos', agendamentoId);
    if (!ag) throw createAppError('AGENDAMENTO_NOT_FOUND', `Agendamento não encontrado: ${agendamentoId}`, 404, { id: agendamentoId });
    assertUnidadeDoAgendamento(req.auth, ag);
    assertOwn(req, ag.profissional_id);
    if (ag.deposit_status === 'pending') {
      throw createAppError('CHECKOUT_SINAL_PENDENTE', 'O sinal da reserva aguarda liquidação.', 409);
    }
    if (ag.deposit_status === 'paid' && (
      !req.auth.unit_ids?.includes(ag.unidade_id) || (req.auth.unit_id && req.auth.unit_id !== ag.unidade_id)
    )) {
      throw createAppError('UNIT_NOT_AUTHORIZED', 'Unidade fora do acesso do usuário.', 403);
    }
    if (STATUS_JA_PAGOS.includes(ag.status) || await repo.temComandaDoAgendamento(agendamentoId)) throw conflitoComandaDoAgendamento();
    // D-152: comanda só de hoje ou de dia passado. A retomada de comanda já gravada responde antes daqui.
    const dia = String(ag.data).slice(0, 10);
    if (dia > hoje) {
      throw createAppError('AGENDAMENTO_FUTURO', `Este horário é de ${dia.slice(8)}/${dia.slice(5, 7)}. A comanda só fecha no dia do atendimento ou depois. Se o cliente veio antes, mude o horário para hoje na agenda.`, 409);
    }
    try {
      assertTransicaoStatus(ag.status, 'concluido');
    } catch (err) {
      err.message = `Agendamento ${ag.status} não pode ser concluído pelo checkout. Feche a comanda sem vínculo com a agenda.`;
      throw err;
    }
    if (informouCliente && clienteBody !== (ag.cliente_id ?? null)) {
      if (ids.length !== 1 || ag.cliente_id != null || !clienteBody ||
          (ag.deposit_status && ag.deposit_status !== 'none')) {
        throw createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'O cliente do atendimento mudou. Abra o atendimento atualizado para conferir a comanda.', 409);
      }
      if (req.auth.principal_type !== 'user' || !req.auth.actor_id) {
        throw createAppError('ACTOR_REQUIRED', 'Identificar o atendimento exige usuário autenticado.', 403);
      }
      if (!req.app.locals.onda05) throw createAppError('CHECKOUT_TRANSACAO_NECESSARIA', 'Identificar este horário requer fechamento transacional. Nada foi gravado.', 409);
      const clienteId = validateUUID(clienteBody, 'clienteId');
      await requireActiveEntity(repo, 'clientes', clienteId, 'Cliente', 'CLIENT_NOT_FOUND');
      // Só o servidor pode criar este contexto; o preview não altera a agenda.
      identificacao = { clienteId, ag: { ...ag } };
    }
    ags.push({ ...ag });
  }
  if (ags.length > 1) {
    const unidades = new Set(ags.map(a => a.unidade_id).filter(Boolean));
    if (unidades.size > 1) throw createAppError('AGENDAMENTO_ESCOPO_INVALIDO', 'Origem alterada: os agendamentos pertencem a unidades diferentes.', 409);
    const clienteBase = ags[0].cliente_id ?? null;
    const diaBase = String(ags[0].data || '').slice(0, 10);
    if (!clienteBase || ags.some(a => (a.cliente_id ?? null) !== clienteBase)) {
      throw createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'Agrupe apenas agendamentos do mesmo cliente.', 409);
    }
    if (ags.some(a => String(a.data || '').slice(0, 10) !== diaBase)) {
      throw createAppError('AGENDAMENTOS_DIAS_DIFERENTES', 'Agrupe apenas agendamentos do mesmo dia na mesma comanda.', 422);
    }
  }
  return { ag: ags[0], ags, identificacao };
}

function incluirSinalNoCheckout(req, vinculo, resolved, cobertura) {
  const paid = vinculo?.ags.filter(ag => ag.deposit_status === 'paid') ?? [];
  if (!paid.length) return null;
  const deposits = req.app.locals.bookingDepositReservation?.deposits;
  if (!deposits || vinculo.ags.length !== 1 || resolved.descontoCentavos !== 0 || cobertura.usos.length || resolved.itens.some(item => item.ajustePreco)) {
    throw createAppError('CHECKOUT_SINAL_REQUER_CONCILIACAO', 'O sinal exige fechamento individual pelo preço de tabela.', 409);
  }
  const row = paid[0];
  const amount = Number(row.deposit_amount_required_cents);
  if (resolved.clienteId !== row.cliente_id || !Number.isSafeInteger(amount) || amount <= 0 || !resolved.itens.some(item =>
    item.tipo === 'servico' && item.servicoId === row.servico_id && item.profissionalId === row.profissional_id &&
    item.precoUnitarioCentavos === row.valor_centavos
  ) || (resolved.payments ?? []).some(payment =>
    (payment.formaCode || payment.formaId || payment.code || payment.id) === DEPOSIT_PAYMENT_CODE
  )) {
    throw createAppError('CHECKOUT_SINAL_DIVERGENTE', 'Confira o serviço, o profissional e o preço da reserva antes de fechar.', 409);
  }
  resolved.formasPagamento = [
    ...resolved.formasPagamento.filter(forma => forma.code !== DEPOSIT_PAYMENT_CODE),
    { code: DEPOSIT_PAYMENT_CODE, label: 'Sinal PIX já recebido' }
  ];
  resolved.payments = [...(resolved.payments ?? []), { formaCode: DEPOSIT_PAYMENT_CODE, valorCentavos: amount }];
  return { deposits, scope: { empresa_id: req.auth.empresa_id, unidade_id: row.unidade_id }, row, amount };
}

// Quem muda o preço da comanda (D-150): preço combinado, cortesia e desconto. A prévia e o fechamento usam a mesma regra.
function conferirQuemMudaPreco(req, pedido) {
  if (!mudaPreco(pedido) && !(Number(pedido.descontoCentavos ?? pedido.desconto_centavos ?? 0) > 0)) return;
  if (!pode(req.auth, 'comanda:preco')) {
    throw createAppError('INSUFFICIENT_ROLE', 'Você não tem permissão para mudar o preço, dar cortesia ou desconto. Peça ao proprietário em Conta › Equipe.', 403, { action: 'comanda:preco' });
  }
  if (!req.auth.actor_id) throw createAppError('ACTOR_REQUIRED', 'Mudar o preço ou dar desconto exige usuário autenticado.', 403);
}

// Carteira do cliente nesta comanda (D-146): quem pode lançar, em qual unidade e se há saldo e limite.
// Só leitura; a prévia e o fechamento usam a mesma conferência.
async function carteiraDoCheckout(req, pedido) {
  const carteira = normalizarCarteira(pedido.carteira);
  if (!carteira) return null;
  if (!pode(req.auth, 'comanda:carteira')) {
    throw createAppError('INSUFFICIENT_ROLE', 'Você não tem permissão para lançar fiado, crédito ou troco. Peça ao proprietário em Conta › Equipe.', 403, { action: 'comanda:carteira' });
  }
  if (!req.auth.actor_id) throw createAppError('ACTOR_REQUIRED', 'Fiado, crédito e troco exigem usuário autenticado.', 403);
  const onda05 = req.app.locals.onda05;
  if (!onda05) throw createAppError('ONDA05_UNAVAILABLE', 'Serviço de contas financeiras indisponível.', 503);
  await conferirCarteira(onda05.clientAccount, escopoDoFechamento(req.auth), { clienteId: validateUUID(clienteDoCheckout(pedido), 'clienteId'), carteira });
  return carteira;
}

// O app anterior à D-146 mandava crédito, fiado e troco numa segunda chamada, que não existe mais. Com cliente
// na comanda, ele é avisado antes de gravar. O app atual sempre manda `carteira`, mesmo que seja null.
function recusarAppAntigo(pedido) {
  if (!clienteDoCheckout(pedido) || pedido.revisaoFinanceira === undefined || Object.hasOwn(pedido, 'carteira')) return;
  throw createAppError('APP_DESATUALIZADO', 'O app mudou. Feche e abra o Hope OS de novo e refaça esta comanda. Nada foi cobrado nem gravado.', 409);
}

router.post('/checkout/preview', authorize('comanda:fechar'), async (req, res, next) => {
  try {
    assertOwnCheckout(req, req.body);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const vinculo = await validarVinculoAgendamento(req, repo);
    const payload = validateCheckoutPayload(req.body);
    conferirQuemMudaPreco(req, payload);
    const carteira = await carteiraDoCheckout(req, payload);
    const agora = agoraNoFuso(env.APP_TIMEZONE, clock.agora());
    const resolved = await buildServerResolvedCheckout(repo, payload, vinculo);
    const cobertura = await coberturaDaComanda(req, repo, payload, resolved, vinculo, agora);
    conferirAjusteComPlano(resolved.itens, cobertura.usos);
    const sinal = incluirSinalNoCheckout(req, vinculo, resolved, cobertura);
    const formasDoComparativo = resolved.formasPagamento;
    incluirCarteiraNoCheckout(resolved, carteira);
    const preview = previewCheckout(resolved);
    if (carteira) preview.carteira = resumoDaCarteira(carteira, preview.totals);
    // Comparativo para o balcão: a taxa de cada forma sobre o total desta comanda.
    // Fica só na resposta do preview; o fechamento recalcula tudo e não lê este campo.
    const { custoPorForma } = require('../engines/PaymentEngine');
    const comparativoFormas = custoPorForma({ totalCentavos: preview.carteira?.recebidoCentavos ?? preview.totals.totalRecebidoCentavos, formasPagamento: formasDoComparativo });
    const sinalAplicado = sinal ? {
      valorCentavos: sinal.amount, saldoCentavos: (preview.carteira?.recebidoCentavos ?? preview.totals.totalRecebidoCentavos) - sinal.amount
    } : undefined;
    res.json({ ok: true, data: { ...preview, revisaoFinanceira: revisaoFinanceira(preview, cobertura),
      comparativoFormas, assinaturas: cobertura.itens, ...(sinalAplicado ? { sinal: sinalAplicado } : {}) } });
  } catch (err) { next(err); }
});

// Atalhos da comanda: os 4 serviços e 2 produtos mais vendidos nos últimos 90 dias.
// Leitura separada do preview e do painel; a tela chama uma vez ao abrir.
router.get('/checkout/mais-vendidos', authorize('comanda:fechar'), async (req, res, next) => {
  try {
    const { computeMaisVendidos } = require('../engines/insights/maisVendidos');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const filtro = { empresa_id: repo.empresaId };
    const [comandos, comandoItens, servicos, produtos] = await Promise.all([
      repo.list('comandos', filtro), repo.list('comando_itens', filtro), repo.list('servicos', filtro), repo.list('produtos', filtro)
    ]);
    const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    res.json({ ok: true, data: computeMaisVendidos({ comandos, comandoItens, servicos, produtos, hoje }) });
  } catch (err) { next(err); }
});

// O financeiro confirmado não é refeito para reconciliar a agenda. O mesmo CAS
// atende a resposta original e a retomada depois de uma interrupção.
async function reconciliarUmAgendamento(req, repo, autoria, agendamentoId, clienteEsperado, reparoExplicito = false) {
  try {
    const atual = await repo.getByIdScoped('agendamentos', agendamentoId);
    if (!atual) return { agendamentoConcluido: null, vinculoAgenda: { aplicado: false, motivo: 'AGENDAMENTO_NOT_FOUND' } };
    assertUnidadeDoAgendamento(req.auth, atual);
    assertOwn(req, atual.profissional_id);
    if (clienteEsperado !== (atual.cliente_id ?? null)) return { agendamentoConcluido: null, vinculoAgenda: { aplicado: false, motivo: 'AGENDAMENTO_CLIENTE_ALTERADO' } };
    const anterior = atual.status;
    if (STATUS_JA_PAGOS.includes(anterior)) return { agendamentoConcluido: atual, vinculoAgenda: { aplicado: true, jaConcluido: true } };
    if (!TRANSICOES.concluido.includes(anterior)) return { agendamentoConcluido: null, vinculoAgenda: { aplicado: false, motivo: 'INVALID_STATUS_TRANSITION', statusAtual: anterior } };
    const concluido = await repo.atualizarStatusAgendamentoSe(agendamentoId, [anterior], {
      status: 'concluido', updated_at: new Date().toISOString(), updated_by: autoria.actorId
    }, { cliente_id: atual.cliente_id ?? null, profissional_id: atual.profissional_id });
    if (!concluido) return { agendamentoConcluido: null, vinculoAgenda: { aplicado: false, motivo: 'STATUS_ALTERADO_DURANTE_FECHAMENTO' } };
    await registrarEventoAgenda(repo, req.auth, { agendamentoId, tipo: 'status', de: anterior, para: 'concluido', origem: 'checkout' });
    return { agendamentoConcluido: concluido, vinculoAgenda: { aplicado: true, jaConcluido: false } };
  } catch (error) {
    if (reparoExplicito && error.statusCode === 403) throw error;
    console.error('[checkout] falha ao reconciliar agenda', error.code || 'INTERNAL_ERROR');
    return { agendamentoConcluido: null, vinculoAgenda: { aplicado: false, motivo: 'FALHA_ATUALIZACAO' } };
  }
}

async function reconciliarAgendaCheckout(req, repo, autoria, agendamentoIdsInput, clienteEsperado, reparoExplicito = false) {
  const ids = Array.isArray(agendamentoIdsInput)
    ? agendamentoIdsInput.filter(Boolean)
    : (agendamentoIdsInput ? [agendamentoIdsInput] : []);
  if (!ids.length) return { agendamentoConcluido: null, vinculoAgenda: null };
  if (ids.length === 1) return reconciliarUmAgendamento(req, repo, autoria, ids[0], clienteEsperado, reparoExplicito);
  const concluidos = [];
  let aplicados = 0;
  let primeiroMotivo = null;
  for (const id of ids) {
    const r = await reconciliarUmAgendamento(req, repo, autoria, id, clienteEsperado, reparoExplicito);
    if (r.agendamentoConcluido) concluidos.push(r.agendamentoConcluido);
    if (r.vinculoAgenda && r.vinculoAgenda.aplicado) aplicados += 1;
    else if (!primeiroMotivo && r.vinculoAgenda && r.vinculoAgenda.motivo) primeiroMotivo = r.vinculoAgenda.motivo;
  }
  const todosAplicados = aplicados === ids.length;
  return {
    agendamentoConcluido: concluidos[0] || null,
    agendamentosConcluidos: concluidos,
    vinculoAgenda: {
      aplicado: todosAplicados,
      total: ids.length,
      aplicados,
      ...(primeiroMotivo ? { motivo: primeiroMotivo } : {})
    }
  };
}

// O reparo opera somente sobre o comprovante gravado. Nenhum caminho chama a RPC financeira.
router.post('/checkout/comandas/:id/reconciliar-agenda', authorize('comanda:fechar'), async (req, res, next) => {
  try {
    const id = validateUUID(req.params.id, 'comandoId');
    const pedido = validateCheckoutPayload(req.body);
    assertOwnCheckout(req, pedido);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const anterior = await checkoutAnterior(repo, req.auth, pedido);
    const agendamentoIds = agendamentosDoCheckout(pedido);
    if (!agendamentoIds.length || anterior?.saved.comandoId !== id) {
      throw createAppError('CHECKOUT_RECEIPT_NOT_FOUND', 'Confira o comprovante da comanda vinculada a este atendimento.', 409);
    }
    const agenda = await reconciliarAgendaCheckout(req, repo, autoriaDe(req.auth), agendamentoIds, clienteDoCheckout(pedido), true);
    res.json({ ok: true, data: { saved: anterior.saved, vinculoAgenda: agenda.vinculoAgenda } });
  } catch (err) { next(err); }
});

router.post('/checkout/close', authorize('comanda:fechar'), async (req, res, next) => {
  let autoria;
  let repo;
  let pedido;
  let vinculo;
  let verificouAusencia = false;
  let enviouRpc = false;

  async function confirmarFechamentoAnterior() {
    const anterior = await checkoutAnterior(repo, req.auth, pedido);
    if (!anterior) return false;
    const agenda = await reconciliarAgendaCheckout(req, repo, autoria, agendamentosDoCheckout(pedido), clienteDoCheckout(pedido));
    res.status(201).json({ ok: true, data: { ...anterior, ...agenda } });
    return true;
  }

  try {
    assertOwnCheckout(req, req.body);
    autoria = autoriaDe(req.auth);
    repo = new SupabaseRepository(req.auth.empresa_id);
    pedido = validateCheckoutPayload(req.body);
    exigirChaveDoFechamento(pedido);
    if (await confirmarFechamentoAnterior()) return;
    verificouAusencia = true;
    recusarAppAntigo(pedido);
    conferirQuemMudaPreco(req, pedido);
    const carteira = await carteiraDoCheckout(req, pedido);
    vinculo = await validarVinculoAgendamento(req, repo);
    const payload = { ...pedido };
    if (carteira) payload.carteira = carteira; else delete payload.carteira;
    if (vinculo) {
      payload.agendamentoId = vinculo.ag.id;
      if (vinculo.ags.length > 1) {
        payload.agendamentoIds = vinculo.ags.map(a => a.id);
        const chavePk = [...payload.agendamentoIds].sort()[0];
        payload.id = comandoIdDoAgendamento(repo.empresaId, chavePk);
      } else {
        delete payload.agendamentoIds;
        payload.id = comandoIdDoAgendamento(repo.empresaId, vinculo.ag.id);
      }
    } else if (payload.id) {
      payload.id = validateUUID(payload.id, 'id');
      if (payload.id[14] === '8') throw createAppError('FORBIDDEN_FIELD', 'ID reservado ao fechamento de agendamento.', 422, { field: 'id' });
    }
    // Data/hora da comanda = agora no fuso da empresa, sempre definidas pelo
    // servidor (D-012). Antes: sem data, o RPC usava current_date do Postgres
    // (UTC) e a venda das 21h–24h de Brasília caía no dia seguinte; com data,
    // o cliente podia lançar venda em dia já fechado.
    const agora = agoraNoFuso(env.APP_TIMEZONE, clock.agora());
    const hora = `${String(Math.floor(agora.minuto / 60)).padStart(2, '0')}:${String(agora.minuto % 60).padStart(2, '0')}`;
    payload.data = agora.data; payload.hora = hora;
    const resolved = await buildServerResolvedCheckout(repo, payload, vinculo);
    const cobertura = await coberturaDaComanda(req, repo, payload, resolved, vinculo, agora);
    conferirAjusteComPlano(resolved.itens, cobertura.usos);
    const sinal = incluirSinalNoCheckout(req, vinculo, resolved, cobertura);
    incluirCarteiraNoCheckout(resolved, carteira);
    const preview = previewCheckout(resolved);
    if (carteira) preview.carteira = resumoDaCarteira(carteira, preview.totals);
    if (pedido.revisaoFinanceira !== undefined && pedido.revisaoFinanceira !== revisaoFinanceira(preview, cobertura)) {
      throw createAppError('CHECKOUT_REVISAO_ALTERADA', 'O cálculo da comanda mudou. Simule novamente para conferir antes de fechar.', 409);
    }
    // Hotfix H: com o fluxo financeiro ativo, comissão e gorjeta entram no ledger M16 na MESMA
    // transação do fechamento. Falhou o ledger, a RPC volta junto (nada de comanda fechada pela metade).
    const onda05 = req.app.locals.onda05 || null;
    const escopoLedger = onda05 ? escopoDoFechamento(req.auth) : null;
    // Origem validada no momento da venda, persistida no snapshot até para
    // comandas avulsas sem comissão. O corpo do cliente não define essa origem.
    const unidades = req.auth.unit_ids || [];
    const unidadeSessao = req.auth.unit_id || (unidades.length === 1 ? unidades[0] : null);
    const unidadeOrigemId = unidades.includes(unidadeSessao) &&
      (!vinculo || vinculo.ags.every(ag => !ag.unidade_id || ag.unidade_id === unidadeSessao))
      ? unidadeSessao : null;
    const lancarNoLedger = async (tx, fechado) => {
      if (!escopoLedger || !fechado?.comandoId) return;
      if (tx.state) {
        const [comando] = await repo.list('comandos', { empresa_id: repo.empresaId, id: fechado.comandoId });
        espelharComandaNaMemoria(tx, {
          comando,
          itens: await repo.list('comando_itens', { empresa_id: repo.empresaId, comando_id: fechado.comandoId }),
          gorjetas: await repo.list('comando_gorjetas', { empresa_id: repo.empresaId, comando_id: fechado.comandoId })
        });
      }
      await lancarFechamentoNoLedger(onda05, escopoLedger, fechado.comandoId, { tx });
      // D-146: crédito usado, fiado e troco na mesma transação. Outra comanda pode ter usado o saldo depois da
      // conferência: quem decide é a trava daqui, e se recusar a comanda não existe.
      if (carteira && !fechado.idempotent) {
        await lancarCarteiraNoFechamento(onda05.clientAccount, escopoLedger, {
          comandoId: fechado.comandoId, clienteId: clienteDoCheckout(pedido), totalCentavos: preview.totals.totalRecebidoCentavos,
          carteira, actorId: autoria.actorId, data: payload.data
        }, { tx });
      }
    };
    // Com uso de plano: fechamento e usos na mesma transação (D-043). Sem: o fechamento de sempre.
    // #327: a trava compara a identidade lida da agenda, não a escolha de cliente omitida pelo checkout legado.
    const clienteEsperadoNoVinculo = vinculo ? (vinculo.identificacao?.clienteId ?? vinculo.ag.cliente_id ?? null) : undefined;
    let saved;
    if (sinal) {
      enviouRpc = true;
      const applied = await sinal.deposits.applyDepositAtCheckout(sinal.scope, {
        appointmentId: sinal.row.id, orderId: payload.id, totalCents: preview.totals.totalRecebidoCentavos,
        async fecharCheckout(tx) {
          saved = await repo.saveCheckoutClose({ payload, resolved, preview, autoria, transactionClient: tx.client, unidadeOrigemId, clienteEsperadoNoVinculo });
          await lancarNoLedger(tx, saved);
        }
      });
      if (applied.status === 'already_applied') saved = { idempotent: true, comandoId: applied.orderId };
    } else {
      const persistir = transactionClient => {
        enviouRpc = true;
        return cobertura.usos.length
          ? repo.saveCheckoutCloseAssinatura({ payload, resolved, preview, autoria, usos: cobertura.usos, transactionClient, unidadeOrigemId, identificacao: vinculo?.identificacao, clienteEsperadoNoVinculo })
          : repo.saveCheckoutClose({ payload, resolved, preview, autoria, transactionClient, unidadeOrigemId, identificacao: vinculo?.identificacao, clienteEsperadoNoVinculo });
      };
      saved = escopoLedger
        ? await fecharComLedger(onda05.store, {
          persistir: tx => persistir(tx.client),
          lancar: lancarNoLedger
        })
        : await persistir(undefined);
    }

    // A leitura inicial não é lock: a RPC pode ter encontrado outro vencedor.
    // Reler autoria/intenção antes de responder ou concluir qualquer agendamento.
    if (saved.idempotent) {
      if (await confirmarFechamentoAnterior()) return;
      if (vinculo && saved.comandoId === payload.id) {
        for (const a of vinculo.ags) {
          if (await repo.temComandaDoAgendamento(a.id)) throw conflitoComandaDoAgendamento();
        }
      }
      throw createAppError('CHECKOUT_CONFIRMATION_PENDING', 'O fechamento precisa de conferência. Retome com a mesma chave.', 503);
    }
    const idsParaReconciliar = vinculo ? vinculo.ags.map(a => a.id) : [];
    const agenda = await reconciliarAgendaCheckout(req, repo, autoria, idsParaReconciliar, vinculo?.identificacao?.clienteId ?? vinculo?.ag.cliente_id ?? null);
    res.status(201).json({ ok: true, data: { preview, saved, ...agenda } });
  } catch (err) {
    // #324: a mesma chave pode ter vencido a trava da identificação enquanto esta esperava.
    // A transação desta tentativa já voltou; quem responde é a venda gravada, não um erro falso.
    if (verificouAusencia && err.details?.identificacaoRecusada) {
      try { if (await confirmarFechamentoAnterior()) return; }
      catch (erroConfirmacao) { return next(erroConfirmacao); }
    }
    // Apenas uma recusa comprovada anterior à RPC pode liberar uma tentativa nova
    // no journal. Retomadas com resposta anterior desconhecida seguem ambíguas.
    // Caixa fechado (D-155) vem do gatilho dentro da RPC: a exceção desfaz a transação inteira, então também é prova.
    if (verificouAusencia && (!enviouRpc || err.code === 'CAIXA_FECHADO') && err.statusCode >= 400 && err.statusCode < 500) {
      try {
        // A tentativa anterior pode ter confirmado enquanto esta lia agenda ou estoque.
        if (await confirmarFechamentoAnterior()) return;
        if (vinculo && await repo.temComandaDoAgendamento(vinculo.ag.id)) err = conflitoComandaDoAgendamento();
      } catch (erroConfirmacao) {
        return next(erroConfirmacao);
      }
      if (err.code !== AGENDAMENTO_COMANDA_JA_FECHADA) err.details = { ...(err.details || {}), checkoutNotCommitted: true };
    }
    next(err);
  }
});

// ---------- Estorno de comanda (D-013, migration 009) ----------
// Comandas de um dia com o saldo ainda estornável (tela de gestão).
function validarDataQuery(valor, padrao) {
  if (valor === undefined || valor === '') return padrao;
  const s = String(valor);
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw createAppError('INVALID_DATE', 'data deve estar no formato YYYY-MM-DD.', 422, { field: 'data' });
  }
  return s;
}

// Preço de tabela do item que teve o preço mudado (D-150). O recibo guarda o item da prévia; serviço, profissional e
// valor bastam para achá-lo: iguais nesses três têm a mesma tabela, e preço igual ao de tabela não é ajuste.
function ajusteDoItem(comanda, item) {
  const original = (comanda.snapshot?.preview?.itens || []).find(i => i.ajustePreco && i.servicoId === item.servico_id &&
    i.profissionalId === item.profissional_id && i.precoUnitarioCentavos === Number(item.preco_unitario_centavos));
  return original ? { ajustePreco: original.ajustePreco.tipo, precoTabelaCentavos: original.precoTabelaCentavos } : {};
}

function comandaComSaldo(c, ledger, hoje, nomes) {
  const doC = rows => rows.filter(r => r.comando_id === c.id);
  const estornos = doC(ledger.estornos);
  const itens = doC(ledger.itens);
  const pagamentos = doC(ledger.pagamentos);
  const saldo = saldoDaComanda({ itens, pagamentos, estornos, estornoItens: doC(ledger.estornoItens), estornoPagamentos: doC(ledger.estornoPagamentos) });
  const dias = diasEntre(String(c.data), hoje);
  const carteira = partesDaCarteira(pagamentos);
  const estornoPagamentos = doC(ledger.estornoPagamentos);
  return {
    id: c.id, data: c.data, hora: c.hora || null, clienteId: c.cliente_id || null, clienteNome: nomes.get(c.cliente_id) || null,
    // totalRecebidoCentavos é o total da comanda (nome histórico); recebidoCentavos é só dinheiro (D-146).
    totalRecebidoCentavos: Number(c.total_recebido_centavos || 0),
    recebidoCentavos: Number(c.total_recebido_centavos || 0) - carteira.totalCentavos,
    creditoUsadoCentavos: carteira.creditoUsadoCentavos,
    fiadoCentavos: carteira.fiadoCentavos,
    // O troco guardado não é da venda (D-146): virou crédito do cliente e o estorno não o desfaz.
    trocoGuardadoCentavos: Number(c.snapshot?.preview?.carteira?.trocoCentavos || 0),
    status: saldo.status,
    estornavel: saldo.status !== 'estornado' && dias >= 0 && dias <= PRAZO_DIAS,
    prazoAte: addDiasIso(String(c.data), PRAZO_DIAS),
    itens: saldo.porItem.map(s => ({ id: s.item.id, tipo: s.item.tipo, descricao: s.item.descricao || null, quantidade: s.item.quantidade, restante: s.restante, valorLiquidoCentavos: s.item.valor_liquido_centavos, profissionalId: s.item.profissional_id || null, ...ajusteDoItem(c, s.item) })),
    // Hotfix H: o que foi pago na venda (forma e valor), para o detalhe do Histórico.
    pagamentos: pagamentos.map(p => ({ formaCode: p.forma_code, valorCentavos: Number(p.valor_centavos || 0) })),
    // O estorno devolve a parte da carteira sozinho; aqui só as formas em que dinheiro pode voltar.
    formas: saldo.porForma.filter(f => !ehFormaCarteira(f.formaCode)),
    estornos: estornos.map(e => ({ id: e.id, tipo: e.tipo, data: e.data, motivoCodigo: e.motivo_codigo, reembolsoCentavos: e.reembolso_centavos,
      reembolsoCarteiraCentavos: partesDaCarteira(estornoPagamentos.filter(p => p.estorno_id === e.id)).totalCentavos, createdAt: e.created_at || null }))
  };
}
const addDiasIso = (data, dias) => { const d = new Date(`${data}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + dias); return d.toISOString().slice(0, 10); };

async function carregarLedgerDasComandas(repo, ids) {
  const [itens, pagamentos, estornos, estornoItens, estornoPagamentos] = await Promise.all(
    ['comando_itens', 'comando_pagamentos', 'comanda_estornos', 'comanda_estorno_itens', 'comanda_estorno_pagamentos'].map(t => repo.listDasComandas(t, ids))
  );
  return { itens, pagamentos, estornos, estornoItens, estornoPagamentos };
}

// Período das Comandas (D-082): um dia (`data`, como antes) ou de `inicio` a `fim`, até 92 dias.
const MAX_DIAS_PERIODO = 92;
function periodoDaQuery(query, hoje) {
  if (query.inicio === undefined && query.fim === undefined) {
    const data = validarDataQuery(query.data, hoje);
    return { inicio: data, fim: data };
  }
  if (query.inicio === undefined || query.inicio === '') throw createAppError('INVALID_DATE', 'inicio é obrigatório com fim.', 422, { field: 'inicio' });
  const inicio = validarDataQuery(query.inicio, hoje);
  const fim = validarDataQuery(query.fim, inicio);
  if (fim < inicio) throw createAppError('INVALID_RANGE', 'fim deve ser igual ou posterior a inicio.', 422, { inicio, fim });
  if (diasEntre(inicio, fim) + 1 > MAX_DIAS_PERIODO) throw createAppError('RANGE_TOO_LONG', `Escolha um período de até ${MAX_DIAS_PERIODO} dias.`, 422, { maxDias: MAX_DIAS_PERIODO });
  return { inicio, fim };
}

// Comandas antigas podem não ter uma unidade no recibo. Nesses casos a
// visibilidade continua seguindo os vínculos e a política de legado da agenda.
async function contextoComandas(repo, comandos) {
  const vinculos = new Map(comandos.map(c => [c.id, agendamentosDoCheckout(c.snapshot?.request?.raw)]));
  const ids = [...new Set([...vinculos.values()].flat())].filter(id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
  const agendas = await emLotes(ids, lote => repo.list('agendamentos', { empresa_id: repo.empresaId }, { ids: lote, campos: 'id,unidade_id', ordem: 'id' }));
  return { vinculos, porId: new Map(agendas.map(a => [a.id, a])) };
}

async function comandasVisiveis(req, repo, comandos, contexto) {
  const { vinculos, porId } = contexto || await contextoComandas(repo, comandos);
  return comandos.filter(c => {
    const vinculados = vinculos.get(c.id);
    const unidadeOrigem = c.snapshot?.request?.raw?.unidadeOrigemId || null;
    if (unidadeOrigem && !podeUnidadeDoAgendamento(req.auth, { unidade_id: unidadeOrigem })) return false;
    if (!vinculados.length) return podeUnidadeDoAgendamento(req.auth, { unidade_id: unidadeOrigem });
    return vinculados.every(id => podeUnidadeDoAgendamento(req.auth, porId.get(id) || { unidade_id: null }));
  });
}

router.get('/comandas', authorize('comanda:historico'), async (req, res, next) => {
  try {
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    const { inicio, fim } = periodoDaQuery(req.query, hoje);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const encontrados = await repo.list('comandos', { empresa_id: repo.empresaId }, {
      inicio, fim, ordem: [{ coluna: 'created_at', ascending: false }, { coluna: 'id', ascending: false }]
    });
    const comandos = await comandasVisiveis(req, repo, encontrados);
    const clienteIds = [...new Set(comandos.map(c => c.cliente_id).filter(Boolean))];
    const [ledger, clientes] = await Promise.all([
      carregarLedgerDasComandas(repo, comandos.map(c => c.id)),
      emLotes(clienteIds, lote => repo.list('clientes', { empresa_id: repo.empresaId }, { ids: lote, campos: 'id,nome', ordem: 'id' }))
    ]);
    const nomes = new Map(clientes.map(c => [c.id, c.nome]));
    const lista = comandos.map(c => comandaComSaldo(c, ledger, hoje, nomes));
    // Quem mudou o preço (D-150): só nas comandas que têm item ajustado.
    const comAjuste = comandos.filter((c, i) => lista[i].itens.some(item => item.ajustePreco));
    const autores = await nomesDosAutores(comAjuste.map(c => c.actor_id));
    for (const c of comAjuste) lista.find(x => x.id === c.id).precoPor = autores[c.actor_id] || 'alguém da equipe';
    // Resumo do período, do servidor: o recebido nas vendas e, à parte, o devolvido em estornos delas.
    const resumo = {
      comandas: lista.length,
      vendidoCentavos: lista.reduce((s, c) => s + c.totalRecebidoCentavos, 0),
      recebidoCentavos: lista.reduce((s, c) => s + c.recebidoCentavos, 0),
      estornadoCentavos: lista.reduce((s, c) => s + c.estornos.reduce((t, e) => t + Number(e.reembolsoCentavos || 0) - e.reembolsoCarteiraCentavos, 0), 0)
    };
    res.json({ ok: true, data: { data: inicio, inicio, fim, hoje, prazoDias: PRAZO_DIAS, comandas: lista, resumo } });
  } catch (err) { next(err); }
});

// #344: uma consulta por vínculo canônico da agenda, ainda que a venda tenha outra data.
// Mesmo limite focal por ator/empresa das identificações; instância própria por rota.
const rateLimitComandaAgenda = rateLimit({
  windowMs: 60000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: req => JSON.stringify([req.auth?.principal_type, req.auth?.empresa_id, req.auth?.actor_id || req.auth?.integration_id]),
  handler: (req, res, next) => next(createAppError('API_RATE_LIMITED', 'Muitas consultas de comanda em sequência. Espere um minuto e tente de novo.', 429))
});
router.get('/agenda/:id/comanda', rateLimitComandaAgenda, authorize('comanda:historico'), async (req, res, next) => {
  try {
    const id = validateUUID(req.params.id, 'id');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const naoEncontrada = () => createAppError('COMANDA_NOT_FOUND', 'Comanda não disponível para este horário.', 404);
    const links = await repo.list('checkout_agendamentos_046', { empresa_id: repo.empresaId }, { agendamentoIds: [id] });
    if (links.length !== 1 || !podeUnidadeDoAgendamento(req.auth, links[0])) throw naoEncontrada();
    const c = await repo.getByIdScoped('comandos', links[0].comando_id);
    if (!c) throw naoEncontrada();
    const grupo = await repo.list('checkout_agendamentos_046', { empresa_id: repo.empresaId }, { comandoIds: [c.id] });
    if (!grupo.length || !grupo.some(v => v.agendamento_id === id) ||
        !grupo.every(v => podeUnidadeDoAgendamento(req.auth, v))) throw naoEncontrada();
    const agendas = await emLotes(grupo.map(v => v.agendamento_id), l => repo.list('agendamentos', { empresa_id: repo.empresaId }, { ids: l, campos: 'id,unidade_id' }));
    const porId = new Map(agendas.map(a => [a.id, a]));
    if (!grupo.every(v => porId.has(v.agendamento_id) && podeUnidadeDoAgendamento(req.auth, porId.get(v.agendamento_id)))) throw naoEncontrada();
    if (!(await comandasVisiveis(req, repo, [c], { vinculos: new Map([[c.id, grupo.map(v => v.agendamento_id)]]), porId })).length) throw naoEncontrada();
    const [ledger, cliente] = await Promise.all([
      carregarLedgerDasComandas(repo, [c.id]), c.cliente_id ? repo.getByIdScoped('clientes', c.cliente_id) : null
    ]);
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    const comanda = comandaComSaldo(c, ledger, hoje, new Map(cliente ? [[cliente.id, cliente.nome]] : []));
    if (comanda.itens.some(item => item.ajustePreco)) {
      const autores = await nomesDosAutores([c.actor_id]);
      comanda.precoPor = autores[c.actor_id] || 'alguém da equipe';
    }
    // A primeira fatia não abre fluxo de alteração, mesmo a quem tem permissão de estorno.
    res.json({ ok: true, data: { comanda: { ...comanda, estornavel: false }, quantidadeHorarios: grupo.length } });
  } catch (err) { next(err); }
});

router.get('/comandas/:id/estornos', authorize('comanda:historico'), async (req, res, next) => {
  try {
    const id = validateUUID(req.params.id, 'id');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const comanda = await repo.getByIdScoped('comandos', id);
    if (!comanda || !(await comandasVisiveis(req, repo, [comanda])).length) throw createAppError('COMANDA_NOT_FOUND', 'Comanda não encontrada.', 404, { id });
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    const ledger = await carregarLedgerDasComandas(repo, [id]);
    const gorjetas = await repo.listDasComandas('comanda_estorno_gorjetas', [id]);
    const estornos = ledger.estornos.map(e => ({
      id: e.id, tipo: e.tipo, data: e.data, motivoCodigo: e.motivo_codigo, motivo: e.motivo, actorId: e.actor_id, createdAt: e.created_at || null,
      itensCentavos: e.itens_centavos, comissaoCentavos: e.comissao_centavos, receitaEmpresaCentavos: e.receita_empresa_centavos,
      gorjetaBrutaCentavos: e.gorjeta_bruta_centavos, gorjetaLiquidaCentavos: e.gorjeta_liquida_centavos, reembolsoCentavos: e.reembolso_centavos,
      itens: ledger.estornoItens.filter(i => i.estorno_id === e.id).map(i => ({ comandoItemId: i.comando_item_id, quantidade: i.quantidade, valorLiquidoCentavos: i.valor_liquido_centavos, comissaoCentavos: i.comissao_centavos, devolveEstoque: i.devolve_estoque })),
      reembolsos: ledger.estornoPagamentos.filter(p => p.estorno_id === e.id).map(p => ({ formaCode: p.forma_code, valorCentavos: p.valor_centavos })),
      gorjetas: gorjetas.filter(g => g.estorno_id === e.id).map(g => ({ profissionalId: g.profissional_id, valorBrutoCentavos: g.valor_bruto_centavos, valorLiquidoCentavos: g.valor_liquido_centavos }))
    })).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    res.json({ ok: true, data: { comanda: comandaComSaldo(comanda, ledger, hoje, new Map()), estornos } });
  } catch (err) { next(err); }
});

// Só admin/gestor humanos (checkout:estornar é userOnly). Data = hoje no fuso da
// empresa, definida aqui; o banco recusa outra data, prazo > 30 dias e saldo excedido.
router.post('/comandas/:id/estorno', authorize('comanda:estornar'), async (req, res, next) => {
  try {
    const id = validateUUID(req.params.id, 'id');
    const pedido = validateEstornoPayload(req.body);
    const autoria = autoriaDe(req.auth);
    if (!autoria.actorId) throw createAppError('USER_PRINCIPAL_REQUIRED', 'Estorno exige login de usuário.', 403);
    const data = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    const repo = new SupabaseRepository(req.auth.empresa_id);
    // Comanda com atendimento ou venda do próprio gerente: regra do próprio dinheiro.
    const comanda = await repo.getByIdScoped('comandos', id);
    if (!comanda) throw createAppError('COMANDA_NOT_FOUND', 'Comanda não encontrada.', 404);
    const contexto = await contextoComandas(repo, [comanda]);
    if (!(await comandasVisiveis(req, repo, [comanda], contexto)).length) {
      throw createAppError('COMANDA_NOT_FOUND', 'Comanda não encontrada.', 404);
    }
    const itens = await repo.list('comando_itens', { empresa_id: repo.empresaId, comando_id: id });
    assertNaoProprioDinheiro(req, [comanda, ...itens].map(x => x.profissional_id).filter(Boolean));
    const repoOnda05 = require('../repositories/Onda05Repository');
    const onda05 = req.app.locals.onda05 || null;
    let escopoLedger;
    let ledgerDaComanda;
    let preparado;
    const estornar = async tx => {
      const vinculadas = contexto.vinculos.get(id).map(ag => contexto.porId.get(ag)?.unidade_id);
      const recibo = comanda.snapshot?.request?.raw?.unidadeOrigemId;
      const ledger = tx ? await repoOnda05.listUnidadesOrigemComanda(tx, repo.empresaId, id, itens.map(it => it.id)) : [];
      const unidadesOrigem = [...new Set([recibo, ...vinculadas, ...ledger].filter(Boolean))];
      if (unidadesOrigem.some(unidade_id => !podeUnidadeDoAgendamento(req.auth, { unidade_id }))) {
        throw createAppError('COMANDA_NOT_FOUND', 'Comanda não encontrada.', 404);
      }
      const origemComprovada = recibo || ledger.length || (vinculadas.length && vinculadas.every(Boolean));
      let unidadeOrigem = origemComprovada && unidadesOrigem.length === 1 ? unidadesOrigem[0] : null;
      if (!unidadeOrigem && unidadesOrigem.length < 2) {
        const unidadesAtivas = (await repo.list('unidades', { empresa_id: repo.empresaId })).filter(u => u.ativo !== false);
        if (unidadesAtivas.length === 1 && unidadesOrigem.every(id => id === unidadesAtivas[0].id)) {
          unidadeOrigem = unidadesAtivas[0].id;
        }
      }
      if (!unidadeOrigem) {
        throw createAppError('COMANDA_UNIDADE_INDETERMINADA', 'Confira a unidade de origem antes de estornar a comanda.', 409);
      }
      if (!podeUnidadeDoAgendamento(req.auth, { unidade_id: unidadeOrigem })) {
        throw createAppError('COMANDA_NOT_FOUND', 'Comanda não encontrada.', 404);
      }
      escopoLedger = { empresa_id: repo.empresaId, unidade_id: unidadeOrigem };
      // D-146: reparte dinheiro, crédito e fiado antes de estornar, sob a mesma trava da RPC.
      if (tx) await repoOnda05.lockEstorno(tx, repo.empresaId, id);
      ledgerDaComanda = await carregarLedgerDasComandas(repo, [id]);
      preparado = await prepararEstornoCarteira({ tx, onda05, empresaId: repo.empresaId, comandoId: id, pedido, ledger: ledgerDaComanda, agora: clock.agora() });
      return repo.estornarComanda(id, { ...preparado.pedido, data }, autoria.actorId, { transactionClient: tx?.client });
    };
    const resultado = !onda05 ? await estornar(null) : await fecharComLedger(onda05.store, {
      persistir: estornar,
      lancar: async (tx, r) => {
        if (!r || !r.estornoId) return;
        if (tx.state) {
          const f = { empresa_id: repo.empresaId };
          espelharEstornoNaMemoria(tx, {
            estornos: await repo.list('comanda_estornos', { ...f, id: r.estornoId }),
            itensComanda: await repo.list('comando_itens', { ...f, comando_id: id }),
            estornoItens: await repo.list('comanda_estorno_itens', { ...f, estorno_id: r.estornoId }),
            estornoGorjetas: await repo.list('comanda_estorno_gorjetas', { ...f, estorno_id: r.estornoId })
          });
        }
        const linhas = await repoOnda05.listEstornoLinhas(tx, repo.empresaId, r.estornoId);
        await onda05.professionalAccount.reverseOrderEstorno(escopoLedger, { comando_id: id, estorno_id: r.estornoId, ...linhas }, { tx });
        const lancado = await lancarEstornoCarteira({ tx, onda05, scope: escopoLedger, comandoId: id, pedido, plano: preparado.plano,
          ledger: ledgerDaComanda, estorno: r, actorId: autoria.actorId, agora: clock.agora() });
        r.carteira = await resumoDoEstorno({ tx, empresaId: repo.empresaId, comandoId: id, estorno: r, lancado });
      }
    });
    res.status(resultado.idempotent ? 200 : 201).json({ ok: true, data: resultado });
  } catch (err) { next(err); }
});

// F1 Insights — read-only, serão cacheáveis depois
// Período dos insights: padrão = hoje NO FUSO DA EMPRESA (antes: data UTC, que
// das 21h às 24h de Brasília já era "amanhã"). Datas reais, de <= ate, até 92 dias (D-100: a mesma regra e o mesmo erro
// RANGE_TOO_LONG/422 das Comandas e do caixa; o seletor da tela já limita a 92).
const INSIGHTS_PERIODO_MAX_DIAS = 92;
function periodoInsights(query) {
  const { data: hoje, minuto: minutoAtual } = agoraNoFuso(env.APP_TIMEZONE, clock.agora());
  const from = query.from === undefined || query.from === '' ? hoje : String(query.from);
  const to = query.to === undefined || query.to === '' ? hoje : String(query.to);
  const valida = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
  if (!valida(from) || !valida(to)) throw createAppError('INVALID_DATES', 'Datas devem estar em formato YYYY-MM-DD', 400);
  if (from > to) throw createAppError('INVALID_DATES', 'from não pode ser depois de to.', 400);
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5 + 1 > INSIGHTS_PERIODO_MAX_DIAS) {
    throw createAppError('RANGE_TOO_LONG', `Escolha um período de até ${INSIGHTS_PERIODO_MAX_DIAS} dias.`, 422, { maxDias: INSIGHTS_PERIODO_MAX_DIAS });
  }
  return { from, to, hoje, minutoAtual };
}

const {
  criarHandlerCapacidadeHistorica, exigirAtorCapacidadeHistorica, chaveLimiteCapacidadeHistorica,
  recusarExcessoCapacidadeHistorica, RATE_LIMIT_MAX_PADRAO, RATE_LIMIT_JANELA_MS_PADRAO
} = require('../services/CapacityHistoryEndpoint');
// Janela fixa no MemoryStore: a contagem é por processo (não distribuída) e zera no restart.
const rateLimitCapacityHistory = rateLimit({
  windowMs: RATE_LIMIT_JANELA_MS_PADRAO,
  limit: RATE_LIMIT_MAX_PADRAO,
  keyGenerator: chaveLimiteCapacidadeHistorica,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: recusarExcessoCapacidadeHistorica
});
const handleCapacityHistory = criarHandlerCapacidadeHistorica({
  criarServico: empresaId => new InsightsService(empresaId),
  agora: () => agoraNoFuso(env.APP_TIMEZONE, clock.agora())
});

router.get('/insights/occupancy', authorize('painel:operacional'), async (req, res, next) => {
  try {
    const { from, to, hoje, minutoAtual } = periodoInsights(req.query);
    const service = new InsightsService(req.auth.empresa_id);
    const data = await service.loadOccupancyInsights(from, to, hoje, minutoAtual);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

router.get('/insights/capacity-history', exigirAtorCapacidadeHistorica, rateLimitCapacityHistory, authorize('painel:financeiro'), handleCapacityHistory);

router.get('/insights/margin', authorize('painel:financeiro'), async (req, res, next) => {
  try {
    const { from, to } = periodoInsights(req.query);
    const service = new InsightsService(req.auth.empresa_id);
    const data = await service.loadMarginInsights(from, to);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

router.get('/insights/cashflow', authorize('painel:financeiro'), async (req, res, next) => {
  try {
    const bruto = req.query.days === undefined || req.query.days === '' ? '30' : String(req.query.days);
    if (!/^\d{1,3}$/.test(bruto) || Number(bruto) < 1) throw createAppError('INVALID_DAYS', 'days deve ser inteiro entre 1 e 90.', 400);
    const days = Math.min(Number(bruto), 90);
    const service = new InsightsService(req.auth.empresa_id);
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    // Recebimentos de carteira que ainda podem cair dentro da curva: prazo da forma de até um ano.
    const { recebimentosCarteiraDoPeriodo } = require('./financeiroOps');
    const recebimentos = await recebimentosCarteiraDoPeriodo(req, addDiasIso(hoje, -366), hoje, { daEmpresa: true });
    const data = await service.loadCashflowInsights(days, hoje, { recebimentos });
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// F2 Retencao - read-only, backend-only analytics
router.get('/insights/retention', authorize('painel:operacional'), async (req, res, next) => {
  try {
    const service = new RetentionService(req.auth.empresa_id, filtroUnidadeAgenda(req.auth));
    const data = await service.loadRetentionInsights({
      financeiro: pode(req.auth, 'painel:financeiro'),
      contato: pode(req.auth, 'clientes:contato')
    });
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Oportunidades de hoje (D-090): recompra vencida de quem vem hoje e atrasados sem horário. Só leitura.
// Preço e soma só com painel:financeiro; WhatsApp só com clientes:contato; tenant só de req.auth.
router.get('/insights/oportunidades', authorize('painel:operacional'), async (req, res, next) => {
  try {
    const service = new RetentionService(req.auth.empresa_id, filtroUnidadeAgenda(req.auth));
    const data = await service.loadOportunidadesHoje({
      financeiro: pode(req.auth, 'painel:financeiro'),
      contato: pode(req.auth, 'clientes:contato')
    });
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Resumo do Painel (D-096): a face Clientes e "Precisa de você" num JSON só, com a retenção lida e calculada
// UMA vez (antes, /insights/oportunidades recalculava a retenção inteira). Cada parte é o MESMO JSON da rota
// de detalhe (GET /insights/retention e GET /insights/oportunidades), pelos mesmos motores e com as mesmas
// permissões: preço, soma, valor e segmentos só com painel:financeiro; WhatsApp só com clientes:contato.
// Tenant só de req.auth. Uma parte que falha não derruba a outra: vem { ok: false, error } no lugar dela.
// Ocupação, Cockpit, composição, ritmo e caixa seguem nas rotas próprias (dependem do período ou de outra
// permissão e não repetem conta com a retenção).
function parteComErro(req, err) {
  const { statusCode, body } = mapErrorForResponse(err);
  if (statusCode >= 500) {
    console.error(`[${statusCode}] req=${req.id} ${req.method} ${req.path} (parte do resumo) ${resumoErroParaLog(err)}`);
    body.error.requestId = req.id;
  }
  return body;
}

router.get('/painel/resumo', authorize('painel:operacional'), require('../middleware/painelCache').cachePainel.leitura, async (req, res, next) => {
  try {
    const service = new RetentionService(req.auth.empresa_id, filtroUnidadeAgenda(req.auth));
    const flags = { financeiro: pode(req.auth, 'painel:financeiro'), contato: pode(req.auth, 'clientes:contato') };
    let retencao; let oportunidades;
    try {
      const partes = await service.loadClientesDoPainel(flags);
      retencao = { ok: true, data: partes.retencao };
      oportunidades = partes.erroOportunidades ? parteComErro(req, partes.erroOportunidades) : { ok: true, data: partes.oportunidades };
    } catch (err) {
      // A leitura da retenção é a base das duas partes: sem ela, as duas dizem o mesmo motivo.
      retencao = parteComErro(req, err);
      oportunidades = retencao;
    }
    res.json({ ok: true, data: { retencao, oportunidades } });
  } catch (err) { next(err); }
});

router.get('/insights/clients/:id/reliability', authorize('painel:operacional'), async (req, res, next) => {
  try {
    const id = validateUUID(req.params.id, 'id');
    const service = new RetentionService(req.auth.empresa_id);
    const data = await service.loadClientReliability(id);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

router.get('/insights/attach', authorize('painel:operacional'), async (req, res, next) => {
  try {
    const service = new RetentionService(req.auth.empresa_id);
    const data = await service.loadAttachInsights();
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

router.get('/insights/rebooking/:clienteId', authorize('painel:operacional'), async (req, res, next) => {
  try {
    const clienteId = validateUUID(req.params.clienteId, 'clienteId');
    const servicoId = req.query.servicoId ? validateUUID(req.query.servicoId, 'servicoId') : null;
    const service = new RetentionService(req.auth.empresa_id);
    const data = await service.loadRebookingSuggestion(clienteId, servicoId);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Cota-parte do mês (Lei do Salão-Parceiro, D-009): salão × profissionais parceiros.
router.get('/relatorios/cota-parte', authorize('painel:financeiro'), async (req, res, next) => {
  try {
    const mes = String(req.query.mes || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw createAppError('INVALID_MONTH', 'mes deve ser YYYY-MM.', 422);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const filtro = { empresa_id: repo.empresaId };
    const [comandos, comandoItens, profissionais, empresas, estornos, estornoItens] = await Promise.all([
      repo.list('comandos', filtro), repo.list('comando_itens', filtro), repo.list('profissionais', filtro), repo.list('empresas', { id: repo.empresaId }),
      repo.list('comanda_estornos', filtro), repo.list('comanda_estorno_itens', filtro)
    ]);
    const empresa = empresas[0] || {};
    // Estorno entra no mês DO ESTORNO (D-013): o mês já fechado não muda.
    res.json({ ok: true, data: { ...computeCotaParte({ comandos, comandoItens, profissionais, mes, estornos, estornoItens }), salaoParceiro: Boolean(empresa.salao_parceiro), cnpj: empresa.cnpj || null, razaoSocial: empresa.razao_social || null } });
  } catch (err) { next(err); }
});

// F4.4 — lista de espera (tabela ja existe desde 001_init.sql; zero migration nova)
router.get('/lista-espera', authorize('espera:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const filters = { empresa_id: repo.empresaId };
    if (req.query.servicoId) filters.servico_id = validateUUID(req.query.servicoId, 'servicoId');
    if (req.query.status) filters.status = req.query.status;
    res.json({ ok: true, data: await repo.list('lista_espera', filters) });
  } catch (err) { next(err); }
});

// Quem da lista de espera combina com uma vaga (D-054). Só sugere: não reserva nem muda nada.
router.get('/lista-espera/compativeis', authorize('espera:ver'), async (req, res, next) => {
  try {
    const { data, horario } = req.query;
    if (!dataExiste(String(data || ''))) throw createAppError('INVALID_DATE', 'data deve estar no formato AAAA-MM-DD.', 422);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(horario || ''))) throw createAppError('INVALID_TIME', 'horario deve estar no formato HH:MM.', 422);
    const profissionalId = validateUUID(req.query.profissionalId, 'profissionalId');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const profissional = await requireActiveEntity(repo, 'profissionais', profissionalId, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    const [empresa, itens, agendamentos, servicos, links, clientes] = await Promise.all([
      repo.empresaComDisponibilidade(),
      repo.list('lista_espera', { empresa_id: repo.empresaId }),
      repo.list('agendamentos', { empresa_id: repo.empresaId, profissional_id: profissional.id, data }),
      repo.list('servicos', { empresa_id: repo.empresaId }),
      repo.list('profissional_servicos', { empresa_id: repo.empresaId }),
      repo.list('clientes', { empresa_id: repo.empresaId })
    ]);
    const r = esperaCompativel({ itens, data, horario, profissional, empresa: empresa || {}, agendamentos, servicos, links, clientes, agora: agoraNoFuso(env.APP_TIMEZONE, clock.agora()) });
    res.json({ ok: true, data: { data, horario, profissionalId, ...r } });
  } catch (err) { next(err); }
});

router.post('/lista-espera', authorize('espera:gerir'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const payload = validateCreateListaEsperaPayload(req.body);
    await requireActiveEntity(repo, 'clientes', payload.cliente_id, 'Cliente', 'CLIENT_NOT_FOUND');
    await requireActiveEntity(repo, 'servicos', payload.servico_id, 'Serviço', 'SERVICE_NOT_FOUND');
    if (payload.profissional_id) await requireActiveEntity(repo, 'profissionais', payload.profissional_id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    res.status(201).json({ ok: true, data: await repo.insertScoped('lista_espera', payload) });
  } catch (err) { next(err); }
});

router.patch('/lista-espera/:id', authorize('espera:gerir'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const id = validateUUID(req.params.id, 'id');
    await requireScopedEntity(repo, 'lista_espera', id, 'Item da lista de espera', 'WAITLIST_ITEM_NOT_FOUND');
    const payload = validateUpdateListaEsperaPayload(req.body);
    if (payload.profissional_id) await requireActiveEntity(repo, 'profissionais', payload.profissional_id, 'Profissional', 'PROFESSIONAL_NOT_FOUND');
    res.json({ ok: true, data: await repo.updateScoped('lista_espera', id, payload) });
  } catch (err) { next(err); }
});

module.exports = router;
