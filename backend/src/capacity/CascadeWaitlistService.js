const { randomBytes } = require('crypto');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { createAppError } = require('../errors');
const clock = require('../config/clock');
const { scheduledDateTime } = require('../engines/insights/retention');
const { resolveDuracaoMin } = require('../engines/SlotEngine');
const { timeToMinutes } = require('../engines/ScheduleEngine');
const { habilitadoPor, livresDoProfissional } = require('../engines/AtendimentoEngine');
const { disponibilidadeRecursoDoDia, cabe } = require('../engines/DisponibilidadeEngine');

const OFFER_TTL_MINUTES = 15;
const CLIENT_COOLDOWN_HOURS = 24;
const CAPACITY_TIMEZONE = 'America/Sao_Paulo'; // Mesmo fuso efetivo da RPC 042.
const cascatasPendentes = new Map();
const indisponivel = () => createAppError('SLOT_UNAVAILABLE', 'Horário não está mais disponível', 409);

class CascadeWaitlistService {
  constructor(empresaId, { repo, agora = () => clock.agora() } = {}) {
    if (!empresaId) throw createAppError('TENANT_CONTEXT_MISSING', 'Empresa obrigatória.', 500);
    this.repo = repo || new SupabaseRepository(empresaId);
    this.empresaId = empresaId;
    this.agora = agora;
  }

  async dispararCascataCancelamento(agendamento, { unidadeId } = {}) {
    const anterior = cascatasPendentes.get(this.empresaId) || Promise.resolve();
    const atual = anterior.catch(() => {}).then(() => this.gerarOfertas(agendamento, unidadeId));
    cascatasPendentes.set(this.empresaId, atual);
    try { return await atual; }
    finally { if (cascatasPendentes.get(this.empresaId) === atual) cascatasPendentes.delete(this.empresaId); }
  }

  async gerarOfertas(agendamento, unidadeId) {
    const vazio = motivo => ({ ofertas: [], motivo });
    if (agendamento.status !== 'cancelado') return vazio('cancelamento_nao_confirmado');
    if (agendamento.empresa_id !== this.empresaId || !unidadeId || agendamento.unidade_id !== unidadeId) return vazio('sem_escopo_unidade');
    const agora = this.agora();
    const inicio = scheduledDateTime(agendamento, CAPACITY_TIMEZONE);
    const duracao = Number(agendamento.duracao_min);
    const antecedencia = inicio && inicio.getTime() - agora.getTime();
    if (!inicio || antecedencia < 0 || antecedencia > 24 * 3600000 || !Number.isInteger(duracao) || duracao < 30) return vazio('fora_dos_limites');
    const filtro = { empresa_id: this.empresaId };
    const [esperas, ofertas, clientes, servicos, agenda, empresa, profissional, unidade, vinculos] = await Promise.all([
      this.repo.list('waitlist_entries', filtro), this.repo.list('gap_fill_offers', filtro),
      this.repo.list('clientes', filtro), this.repo.list('servicos', filtro),
      this.repo.list('agendamentos', filtro), this.repo.empresaComDisponibilidade(),
      this.repo.getByIdScoped('profissionais', agendamento.profissional_id),
      this.repo.getByIdScoped('unidades', unidadeId), this.repo.list('profissional_servicos', filtro)
    ]);
    if (!empresa || !profissional || profissional.ativo === false || (profissional.unidade_id && profissional.unidade_id !== unidadeId) || !unidade || unidade.ativo === false) return vazio('contexto_indisponivel');
    const recurso = agendamento.resource_id ? await this.repo.getByIdScoped('unit_resources', agendamento.resource_id) : null;
    if (agendamento.resource_id && (!recurso || recurso.unidade_id !== unidadeId || recurso.ativo === false)) return vazio('recurso_indisponivel');
    const versao = await this.repo.versaoDisponibilidade();
    if (!Number.isSafeInteger(versao) || versao < 0) throw createAppError('DISPONIBILIDADE_INDISPONIVEL', 'Disponibilidade temporariamente indisponível.', 503);
    const habilitado = habilitadoPor(vinculos);
    const livresProfissional = livresDoProfissional({ profissional, empresa, data: agendamento.data, agendamentos: agenda });
    const livres = disponibilidadeRecursoDoDia({
      data: agendamento.data, recurso, empresaId: this.empresaId, periodos: livresProfissional, agendamentos: agenda
    });
    const porCliente = new Map(clientes.map(c => [c.id, c]));
    const porServico = new Map(servicos.filter(s => s.ativo !== false).map(s => [s.id, s]));
    const clienteDaEspera = new Map(esperas.map(e => [e.id, e.cliente_id]));
    const recentes = new Set(ofertas.filter(o => Date.parse(o.created_at) > agora.getTime() - CLIENT_COOLDOWN_HOURS * 3600000)
      .map(o => clienteDaEspera.get(o.waitlist_entry_id)));
    const candidatos = [];
    const vistos = new Set();
    const incluir = (clienteId, espera, origem) => {
      const cliente = porCliente.get(clienteId);
      if (!cliente || cliente.ativo === false || cliente.opt_out_marketing === true || cliente.opt_out_em
        || recentes.has(clienteId) || vistos.has(clienteId) || clienteId === agendamento.cliente_id) return;
      const servico = porServico.get(espera?.servico_id || agendamento.servico_id);
      if (!servico || !habilitado(profissional.id, servico.id) || (servico.unidade_id && servico.unidade_id !== unidadeId)) return;
      const minutos = resolveDuracaoMin({ servico, profissional });
      if (!Number.isInteger(minutos) || minutos <= 0 || minutos > 480 || minutos > duracao) return;
      const fim = inicio.getTime() + minutos * 60000;
      if (espera && (Date.parse(espera.janela_inicio) > inicio.getTime() || Date.parse(espera.janela_fim) < fim
        || !Number.isFinite(Date.parse(espera.janela_inicio)) || !Number.isFinite(Date.parse(espera.janela_fim)))) return;
      const iniMin = timeToMinutes(agendamento.horario);
      if (!cabe(livres, iniMin, minutos)) return;
      vistos.add(clienteId);
      candidatos.push({ clienteId, espera, servico, minutos, origem });
    };
    esperas.filter(e => e.unidade_id === unidadeId && e.status === 'ativa'
      && (!e.profissional_id || e.profissional_id === profissional.id))
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id.localeCompare(b.id))
      .forEach(e => incluir(e.cliente_id, e, 'lista_espera'));
    const ultimaVisita = new Map();
    for (const a of agenda) {
      if (a.unidade_id !== unidadeId || !['concluido', 'fechado'].includes(a.status)) continue;
      const instante = scheduledDateTime(a, CAPACITY_TIMEZONE)?.getTime();
      if (instante && instante <= agora.getTime()) ultimaVisita.set(a.cliente_id, Math.max(ultimaVisita.get(a.cliente_id) || 0, instante));
    }
    clientes.filter(c => Number(c.avg_return_cycle_days) > 0 && ultimaVisita.has(c.id)
      && ultimaVisita.get(c.id) + Number(c.avg_return_cycle_days) * 86400000 <= inicio.getTime())
      .sort((a, b) => (ultimaVisita.get(a.id) + Number(a.avg_return_cycle_days) * 86400000)
        - (ultimaVisita.get(b.id) + Number(b.avg_return_cycle_days) * 86400000) || a.id.localeCompare(b.id))
      .forEach(c => incluir(c.id, null, 'ciclo_retorno'));
    const payloads = [];
    for (const candidato of candidatos.slice(0, 5)) {
      const espera = candidato.espera || await this.repo.insertScoped('waitlist_entries', {
        unidade_id: unidadeId, cliente_id: candidato.clienteId, servico_id: candidato.servico.id,
        profissional_id: profissional.id, janela_inicio: inicio.toISOString(),
        janela_fim: new Date(inicio.getTime() + duracao * 60000).toISOString(), status: 'ativa', created_at: agora.toISOString()
      });
      const oferta = await this.repo.insertScoped('gap_fill_offers', {
        unidade_id: unidadeId, waitlist_entry_id: espera.id, slot_token: randomBytes(32).toString('hex'),
        profissional_id: profissional.id, data: agendamento.data, horario: agendamento.horario,
        duracao_min: candidato.minutos, resource_id: recurso?.id || null, disp_versao: versao,
        status: 'open', created_at: agora.toISOString(), expires_at: new Date(agora.getTime() + OFFER_TTL_MINUTES * 60000).toISOString()
      });
      payloads.push({ oferta_id: oferta.id, slot_token: oferta.slot_token, cliente_id: candidato.clienteId,
        unidade_id: unidadeId, origem: candidato.origem, expires_at: oferta.expires_at,
        slot: { data: oferta.data, horario: oferta.horario, duracao_min: oferta.duracao_min,
          profissional_id: oferta.profissional_id, resource_id: oferta.resource_id } });
    }
    return { ofertas: payloads, motivo: payloads.length ? 'ofertas_criadas' : 'sem_candidatos' };
  }

  async claimOffer(slotToken, clienteId, { unidadeId, actorId = null } = {}) {
    if (!unidadeId || typeof slotToken !== 'string' || slotToken.length < 32) throw indisponivel();
    const [oferta] = await this.repo.list('gap_fill_offers', { empresa_id: this.empresaId, unidade_id: unidadeId, slot_token: slotToken });
    if (!oferta || oferta.status !== 'open' || !Number.isFinite(Date.parse(oferta.expires_at)) || Date.parse(oferta.expires_at) <= this.agora().getTime()) throw indisponivel();
    const espera = await this.repo.getByIdScoped('waitlist_entries', oferta.waitlist_entry_id);
    if (!espera || espera.unidade_id !== unidadeId || espera.cliente_id !== clienteId) throw indisponivel();
    const cliente = await this.repo.getByIdScoped('clientes', clienteId);
    if (!cliente || cliente.ativo === false) throw indisponivel();
    return this.repo.claimGapFillOffer({ unidadeId, slotToken, createdBy: actorId });
  }
}

module.exports = { CascadeWaitlistService, OFFER_TTL_MINUTES, CLIENT_COOLDOWN_HOURS, CAPACITY_TIMEZONE };
