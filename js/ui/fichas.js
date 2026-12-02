// Ficha Inteligente do Cliente + Ficha Unificada do Colaborador (Etapa 1B, zero migration).
// Tudo vem das rotas reais já protegidas no servidor; nenhuma aba mockada, nenhum style inline (CSP).
import { api } from '../api.js';
import { state, stateBus, sessionPode, sessionRoleIn } from '../state.js';
import {
  centsToBRL,
  escapeHtml,
  openModal,
  closeModal,
  showModalError,
  clearModalError,
  submitCadastro,
  waLink
} from '../utils.js';
import { abrirEscalaDoProfissional } from './escalas.js';
import { abrirPermissoesDaPessoa } from './permissoes.js';

const MODELO_COMISSAO_LABEL = {
  bruto_salao: 'Bruto salão',
  dividido: 'Dividido',
  bruto_staff: 'Bruto staff'
};

const STATUS_AG_LABEL = {
  agendado: 'Agendado',
  confirmado: 'Confirmado',
  aguardando: 'Aguardando',
  em_atendimento: 'Em atendimento',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
  no_show: 'Falta'
};

const FAIXA_CONF_LABEL = {
  confiavel: 'Confiável',
  normal: 'Regular',
  atencao: 'Atenção',
  risco: 'Risco de falta'
};

const PAPEL_LABEL = {
  admin: 'Proprietário',
  gestor: 'Gerente',
  recepcao: 'Recepção',
  profissional: 'Profissional'
};

const LETRA_DIA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const CURTO_DIA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const TIPO_EXCECAO = {
  horario: 'Horário excepcional',
  fechamento: 'Fechado',
  ausencia: 'Ausência',
  bloqueio: 'Bloqueio'
};

let callbacks = {
  editarCliente: null,
  editarVinculos: null,
  atualizarProfissionais: null
};

let fichaClienteAtualId = null;
let fichaClienteSeq = 0;

let fichaProfAtualId = null;
let fichaProfAba = 'perfil';
let fichaProfSeq = 0;

function iniciaisDe(nome) {
  const partes = String(nome || '?').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return '?';
  if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
  return (partes[0][0] + partes[partes.length - 1][0]).toUpperCase();
}

function dataBR(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(String(iso))) return '—';
  return String(iso).slice(0, 10).split('-').reverse().join('/');
}

function horasCompactas(semanal) {
  const porDia = new Map();
  for (let d = 0; d < 7; d++) {
    const t = (semanal || []).filter(p => p.diaSemana === d).map(p => `${p.inicio}–${p.fim}`).join(', ');
    if (t) porDia.set(d, t);
  }
  if (!porDia.size) return 'Sem horário definido';
  const grupos = new Map();
  for (const [d, t] of porDia) grupos.set(t, [...(grupos.get(t) || []), d]);
  return [...grupos].map(([t, ds]) => {
    const seq = ds.every((d, i) => !i || d === ds[i - 1] + 1);
    const dias = ds.length === 1 ? CURTO_DIA[ds[0]] : seq ? `${CURTO_DIA[ds[0]]}–${CURTO_DIA[ds[ds.length - 1]]}` : ds.map(d => CURTO_DIA[d]).join(', ');
    return `${dias} ${t}`;
  }).join(' · ');
}

function pontosSemana(semanal) {
  return '<span class="esc-dias" aria-hidden="true">' + LETRA_DIA.map((l, d) =>
    `<i class="esc-d${(semanal || []).some(p => p.diaSemana === d) ? ' on' : ''}">${l}</i>`
  ).join('') + '</span>';
}

/* ==================== FICHA INTELIGENTE DO CLIENTE ==================== */

function renderFichaClienteConteudo(ficha) {
  const c = ficha.cliente || {};
  const resumo = ficha.resumo || {};
  const conf = ficha.confiabilidade || {};
  const fin = ficha.financeiro;
  const prox = ficha.proximoAgendamento;
  const podeEditar = sessionPode('clientes:editar');

  const badges = [];
  badges.push(`<span class="ficha-badge ${c.ativo === false ? 'ficha-badge-muted' : 'ficha-badge-ok'}">${c.ativo === false ? 'Inativo' : 'Ativo'}</span>`);
  const confTxt = FAIXA_CONF_LABEL[conf.faixa] || 'Regular';
  badges.push(`<span class="ficha-badge ficha-badge-conf-${escapeHtml(conf.faixa || 'normal')}">${escapeHtml(confTxt)} · ${Number(conf.score ?? 100)}</span>`);
  if (c.aniversario) badges.push(`<span class="ficha-badge">Aniversário ${escapeHtml(dataBR(c.aniversario))}</span>`);
  else if (c.aniversarioDiaMes) badges.push(`<span class="ficha-badge">Aniversário ${escapeHtml(c.aniversarioDiaMes)}</span>`);
  if (ficha.escopo === 'proprio') badges.push('<span class="ficha-badge ficha-badge-muted">Seus atendimentos</span>');

  const acoes = [];
  if (podeEditar) {
    acoes.push('<button type="button" class="btn btn-secondary ficha-acao-btn" data-ficha-cl="editar">Editar cadastro</button>');
  }
  if (c.whatsapp) {
    acoes.push(`<a class="btn btn-primary ficha-acao-btn" href="${escapeHtml(waLink(c.whatsapp, `Olá ${c.nome}!`))}" target="_blank" rel="noopener">WhatsApp</a>`);
  }

  const proxHtml = prox ? `
    <section class="ficha-secao ficha-destaque">
      <h3>Próximo horário</h3>
      <p class="ficha-destaque-linha"><b>${escapeHtml(dataBR(prox.data))} às ${escapeHtml(prox.horario || '--:--')}</b> · ${escapeHtml(prox.servicoNome || 'Serviço')}</p>
      <p class="body-sm text-tertiary">Com ${escapeHtml(prox.profissionalNome || 'Profissional')} · ${escapeHtml(STATUS_AG_LABEL[prox.status] || prox.status)}</p>
    </section>` : '';

  const ultimaTxt = resumo.ultimaVisita
    ? `${dataBR(resumo.ultimaVisita)}${resumo.diasDesdeUltimaVisita === 0 ? ' (hoje)' : resumo.diasDesdeUltimaVisita === 1 ? ' (ontem)' : ` (há ${resumo.diasDesdeUltimaVisita} d)`}`
    : 'Ainda sem visitas';
  const cicloTxt = resumo.cicloMedioDias ? `A cada ${resumo.cicloMedioDias} d` : 'Sem ciclo ainda';

  const kpis = [
    `<div class="ficha-kpi"><span class="ficha-kpi-rotulo">Visitas</span><b>${Number(resumo.totalVisitas || 0)}</b><small>${escapeHtml(ultimaTxt)}</small></div>`,
    `<div class="ficha-kpi"><span class="ficha-kpi-rotulo">Retorno médio</span><b>${escapeHtml(cicloTxt)}</b><small>${Number(conf.noShows365d || 0)} falta(s) · ${Number(conf.cancelTardios365d || 0)} cancel. tardio(s)</small></div>`
  ];
  if (fin) {
    kpis.push(
      `<div class="ficha-kpi"><span class="ficha-kpi-rotulo">Total gasto</span><b>${escapeHtml(centsToBRL(fin.totalGastoCentavos || 0))}</b><small>${Number(fin.totalComandas || 0)} comanda(s) válidas</small></div>`,
      `<div class="ficha-kpi"><span class="ficha-kpi-rotulo">Ticket médio</span><b>${fin.ticketMedioCentavos != null ? escapeHtml(centsToBRL(fin.ticketMedioCentavos)) : '—'}</b><small>${fin.ultimaComandaData ? 'Última em ' + escapeHtml(dataBR(fin.ultimaComandaData)) : 'Sem compras'}</small></div>`
    );
  }

  const favServ = (resumo.servicosFavoritos || []).map(s => `<span class="ficha-chip">${escapeHtml(s.nome)} (${Number(s.vezes)}×)</span>`).join('');
  const favProf = (resumo.profissionaisFavoritos || []).map(p => `<span class="ficha-chip">${escapeHtml(p.nome)} (${Number(p.vezes)}×)</span>`).join('');
  const favHtml = (favServ || favProf) ? `
    <section class="ficha-secao">
      <h3>Preferências</h3>
      ${favServ ? `<div class="ficha-chips-grupo"><span class="ficha-mini-rotulo">Serviços:</span><div class="ficha-chips">${favServ}</div></div>` : ''}
      ${favProf ? `<div class="ficha-chips-grupo"><span class="ficha-mini-rotulo">Profissionais:</span><div class="ficha-chips">${favProf}</div></div>` : ''}
    </section>` : '';

  const assHtml = (ficha.assinaturas || []).length ? `
    <section class="ficha-secao">
      <h3>Assinatura</h3>
      ${ficha.assinaturas.map(a => {
        const usos = (a.usosDoCiclo || []).map(u => u.servicoNome + ': ' + u.usados + (u.limite != null ? '/' + u.limite : '')).join(' · ');
        return `<div class="ficha-item-card">
          <b>${escapeHtml(a.planoNome)}</b>
          <span class="body-sm text-tertiary">${escapeHtml(a.texto || a.estado)}</span>
          ${usos ? `<span class="body-sm">${escapeHtml(usos)}</span>` : ''}
        </div>`;
      }).join('')}
    </section>` : '';

  const esperaHtml = (ficha.listaEspera || []).length ? `
    <section class="ficha-secao">
      <h3>Lista de espera</h3>
      ${ficha.listaEspera.map(e => {
        const detalhes = [e.profissionalNome, e.dataPreferencia ? 'pref. ' + dataBR(e.dataPreferencia) : null, e.faixaInicio && e.faixaFim ? `${e.faixaInicio}–${e.faixaFim}` : null].filter(Boolean).join(' · ');
        return `<div class="ficha-item-card">
          <b>${escapeHtml(e.servicoNome)}</b>
          ${detalhes ? `<span class="body-sm text-tertiary">${escapeHtml(detalhes)}</span>` : ''}
        </div>`;
      }).join('')}
    </section>` : '';

  const obsHtml = c.observacoes ? `
    <section class="ficha-secao">
      <h3>Observações</h3>
      <p class="ficha-obs">${escapeHtml(c.observacoes)}</p>
    </section>` : '';

  const visitasHtml = (ficha.ultimasVisitas || []).length
    ? ficha.ultimasVisitas.map(v => `
      <div class="ficha-visita-row">
        <div class="ficha-visita-info">
          <b>${escapeHtml(dataBR(v.data))} · ${escapeHtml(v.horario || '--:--')}</b>
          <span>${escapeHtml(v.servicoNome || 'Serviço')} · ${escapeHtml(v.profissionalNome || 'Profissional')}</span>
        </div>
        <span class="ficha-badge ficha-badge-status-${escapeHtml(v.status || '')}">${escapeHtml(STATUS_AG_LABEL[v.status] || v.status || '')}</span>
      </div>`).join('')
    : '<p class="body-sm text-tertiary">Nenhum atendimento registrado ainda.</p>';

  return `
    <div class="ficha-cabecalho">
      <div class="ficha-avatar" aria-hidden="true">${escapeHtml(iniciaisDe(c.nome))}</div>
      <div class="ficha-cabecalho-info">
        <div class="ficha-nome">${escapeHtml(c.nome || 'Cliente')}${c.apelido ? ` <span class="ficha-apelido">(${escapeHtml(c.apelido)})</span>` : ''}</div>
        ${c.whatsapp ? `<div class="body-sm text-tertiary">${escapeHtml(c.whatsapp)}</div>` : ''}
        <div class="ficha-badges">${badges.join('')}</div>
      </div>
    </div>
    ${acoes.length ? `<div class="ficha-acoes">${acoes.join('')}</div>` : ''}
    ${proxHtml}
    <div class="ficha-kpis">${kpis.join('')}</div>
    ${favHtml}
    ${assHtml}
    ${esperaHtml}
    ${obsHtml}
    <section class="ficha-secao">
      <h3>Últimos atendimentos</h3>
      <div class="ficha-visitas">${visitasHtml}</div>
    </section>
  `;
}

export async function openFichaCliente(clienteId) {
  if (!clienteId) return;
  fichaClienteAtualId = clienteId;
  const seq = ++fichaClienteSeq;
  const corpo = document.getElementById('fichaClienteCorpo');
  const tituloEl = document.getElementById('modalFichaClienteTitulo');
  const cached = (state.catalog.clientes || []).find(c => c.id === clienteId);
  if (tituloEl) tituloEl.textContent = cached ? cached.nome : 'Ficha do cliente';
  clearModalError('fichaClienteErro');
  if (corpo) corpo.innerHTML = '<p class="body-sm text-tertiary">Carregando ficha do cliente…</p>';
  openModal('modalFichaCliente');
  try {
    const ficha = await api(`/clientes/${encodeURIComponent(clienteId)}/ficha`);
    if (seq !== fichaClienteSeq) return;
    if (tituloEl && ficha.cliente?.nome) tituloEl.textContent = ficha.cliente.nome;
    if (corpo) corpo.innerHTML = renderFichaClienteConteudo(ficha);
  } catch (err) {
    if (seq !== fichaClienteSeq) return;
    showModalError('fichaClienteErro', err.message || 'Não foi possível carregar a ficha do cliente.');
    if (corpo) corpo.innerHTML = '';
  }
}

/* ==================== FICHA UNIFICADA DO COLABORADOR ==================== */

function podeVerAbaAcesso() {
  return Boolean(sessionPode('equipe:permissoes') || sessionRoleIn(['admin', 'gestor']));
}

function ehProprioProfissional(profId) {
  return Boolean(state.session && state.session.profissional_id && state.session.profissional_id === profId);
}

function renderFichaProfHeader(prof) {
  const podeComissao = sessionPode('catalogo:editar') || sessionPode('ganhos:ver', true) || ehProprioProfissional(prof.id);
  const modelo = MODELO_COMISSAO_LABEL[prof.modelo_comissao] || prof.modelo_comissao || '';
  const badges = [
    `<span class="ficha-badge ${prof.ativo === false ? 'ficha-badge-muted' : 'ficha-badge-ok'}">${prof.ativo === false ? 'Inativo' : 'Ativo'}</span>`
  ];
  if (podeComissao && modelo) {
    badges.push(`<span class="ficha-badge">${escapeHtml(modelo)}</span>`);
  }
  const header = document.getElementById('fichaProfHeader');
  if (!header) return;
  header.innerHTML = `
    <div class="ficha-avatar" aria-hidden="true">${escapeHtml(iniciaisDe(prof.nome))}</div>
    <div class="ficha-cabecalho-info">
      <div class="ficha-nome">${escapeHtml(prof.nome)}</div>
      ${prof.whatsapp ? `<div class="body-sm text-tertiary">${escapeHtml(prof.whatsapp)}</div>` : ''}
      <div class="ficha-badges">${badges.join('')}</div>
    </div>`;
}

function renderFichaProfPerfil(prof) {
  const podeEditar = sessionPode('catalogo:editar');
  const podeComissao = podeEditar || ehProprioProfissional(prof.id);
  const waBtn = prof.whatsapp
    ? `<a class="btn btn-secondary ficha-acao-btn" href="${escapeHtml(waLink(prof.whatsapp, `Olá ${prof.nome}!`))}" target="_blank" rel="noopener">Abrir WhatsApp</a>`
    : '';

  if (!podeEditar) {
    const modelo = MODELO_COMISSAO_LABEL[prof.modelo_comissao] || prof.modelo_comissao || '—';
    return `
      <section class="ficha-secao">
        <div class="ficha-item-card">
          <span class="ficha-mini-rotulo">Nome</span>
          <b>${escapeHtml(prof.nome)}</b>
        </div>
        <div class="ficha-item-card">
          <span class="ficha-mini-rotulo">WhatsApp</span>
          <b>${escapeHtml(prof.whatsapp || 'Não informado')}</b>
        </div>
        ${podeComissao ? `<div class="ficha-item-card"><span class="ficha-mini-rotulo">Modelo de comissão</span><b>${escapeHtml(modelo)}</b></div>` : ''}
        ${waBtn ? `<div class="ficha-acoes">${waBtn}</div>` : ''}
      </section>`;
  }

  return `
    <form id="fichaProfPerfilForm" class="ficha-form" novalidate>
      <div class="field"><label for="fpNome">Nome</label><input id="fpNome" type="text" value="${escapeHtml(prof.nome)}"/></div>
      <div class="field"><label for="fpWhatsapp">WhatsApp (opcional)</label><input id="fpWhatsapp" type="text" value="${escapeHtml(prof.whatsapp || '')}"/></div>
      <div class="field">
        <label for="fpModeloComissao">Modelo de comissão</label>
        <select id="fpModeloComissao">
          <option value="bruto_salao"${prof.modelo_comissao === 'bruto_salao' ? ' selected' : ''}>Bruto salão</option>
          <option value="dividido"${prof.modelo_comissao === 'dividido' ? ' selected' : ''}>Dividido</option>
          <option value="bruto_staff"${prof.modelo_comissao === 'bruto_staff' ? ' selected' : ''}>Bruto staff</option>
        </select>
      </div>
      <label class="filter-inline"><input type="checkbox" id="fpAtivo"${prof.ativo !== false ? ' checked' : ''}/> Colaborador ativo</label>
      <div class="ficha-acoes">
        <button type="submit" class="btn btn-primary ficha-acao-btn" id="btnFichaProfSalvar">Salvar perfil</button>
        ${waBtn}
      </div>
    </form>`;
}

function renderFichaProfServicos(prof) {
  const podeEditar = sessionPode('catalogo:editar');
  const podeVerComissao = podeEditar || ehProprioProfissional(prof.id);
  const linkedIds = (state.catalog.profissional_servicos || [])
    .filter(l => l.profissional_id === prof.id)
    .map(l => l.servico_id);
  const overrides = prof.overrides || {};
  const servicos = linkedIds
    .map(id => (state.catalog.servicos || []).find(s => s.id === id))
    .filter(Boolean);

  const linhas = servicos.length
    ? servicos.map(s => {
      const ov = overrides[s.id] || {};
      const temOv = ov.valor_centavos != null || ov.duracao_min != null || ov.comissao_pct != null;
      const valor = ov.valor_centavos != null ? ov.valor_centavos : s.valor_centavos;
      const duracao = ov.duracao_min != null ? ov.duracao_min : s.duracao_min;
      const comissao = ov.comissao_pct != null ? ov.comissao_pct : s.comissao_pct;
      const meta = [centsToBRL(valor), `${duracao} min`, podeVerComissao ? `${comissao}% comissão` : null].filter(Boolean).join(' · ');
      return `<div class="ficha-visita-row">
        <div class="ficha-visita-info">
          <b>${escapeHtml(s.nome)}</b>
          <span>${escapeHtml(meta)}</span>
        </div>
        ${temOv ? '<span class="ficha-badge">Personalizado</span>' : ''}
      </div>`;
    }).join('')
    : '<p class="body-sm text-tertiary">Nenhum serviço vinculado ainda.</p>';

  return `
    <section class="ficha-secao">
      <div class="ficha-secao-topo">
        <h3>${servicos.length} serviço(s) vinculados</h3>
        ${podeEditar ? '<button type="button" class="btn btn-primary ficha-acao-mini" data-ficha-pf="editar-servicos">Editar serviços e comissões</button>' : ''}
      </div>
      <div class="ficha-visitas">${linhas}</div>
    </section>`;
}

async function carregarFichaProfEscala(prof, seq) {
  const painel = document.getElementById('fichaProfPainel');
  if (!painel) return;
  const podeVerEscala = sessionPode('escala:ver') && (sessionPode('escala:ver', true) || ehProprioProfissional(prof.id));
  if (!podeVerEscala) {
    painel.innerHTML = '<p class="body-sm text-tertiary">Você só pode consultar a própria escala.</p>';
    return;
  }
  painel.innerHTML = '<p class="body-sm text-tertiary">Carregando escala…</p>';
  try {
    const dados = await api('/disponibilidade');
    if (seq !== fichaProfSeq || fichaProfAba !== 'escala') return;
    const item = (dados.profissionais || []).find(p => p.id === prof.id);
    if (!item) {
      painel.innerHTML = '<p class="body-sm text-tertiary">Escala indisponível para este colaborador.</p>';
      return;
    }
    const aceite = item.aceite;
    const textoAceite = !aceite ? ''
      : aceite.situacao === 'aceita' ? `Aceita pelo colaborador em ${dataBR(aceite.aceitaEm)}`
      : aceite.situacao === 'pendente' ? 'Aguardando aceite do colaborador'
      : 'Escala anterior ao registro: salve novamente para pedir aceite';
    const excecoes = (dados.excecoes || []).filter(e => e.profissionalId === prof.id).slice(0, 6);
    const podeEditarEscala = sessionPode('escala:editar');

    const excHtml = excecoes.length
      ? excecoes.map(e => {
        const datas = e.dataInicio === e.dataFim ? dataBR(e.dataInicio) : `${dataBR(e.dataInicio)} a ${dataBR(e.dataFim)}`;
        const horas = e.inicio ? ` · ${e.inicio}–${e.fim}` : '';
        return `<div class="ficha-item-card">
          <b>${escapeHtml(datas)}${escapeHtml(horas)}</b>
          <span class="body-sm text-tertiary">${escapeHtml(TIPO_EXCECAO[e.tipo] || e.tipo)}${e.motivo ? ' · ' + escapeHtml(e.motivo) : ''}</span>
        </div>`;
      }).join('')
      : '<p class="body-sm text-tertiary">Nenhuma ausência, bloqueio ou data especial futura.</p>';

    painel.innerHTML = `
      <section class="ficha-secao">
        <div class="ficha-item-card">
          <div class="ficha-badges">
            <span class="ficha-badge ${item.escalaPublicada ? 'ficha-badge-ok' : 'ficha-badge-conf-atencao'}">${item.escalaPublicada ? 'Escala publicada' : 'Não publicada'}</span>
          </div>
          <div class="ficha-escala-semana">${pontosSemana(item.semanal)}</div>
          <b>${escapeHtml(horasCompactas(item.semanal))}</b>
          ${textoAceite ? `<span class="body-sm text-tertiary">${escapeHtml(textoAceite)}</span>` : ''}
        </div>
        ${podeEditarEscala ? '<div class="ficha-acoes"><button type="button" class="btn btn-primary ficha-acao-btn" data-ficha-pf="editar-escala">Editar escala semanal</button></div>' : ''}
      </section>
      <section class="ficha-secao">
        <h3>Datas especiais e bloqueios</h3>
        ${excHtml}
      </section>`;
  } catch (err) {
    if (seq !== fichaProfSeq || fichaProfAba !== 'escala') return;
    painel.innerHTML = `<p class="modal-error">${escapeHtml(err.message || 'Erro ao carregar escala.')}</p>`;
  }
}

async function carregarFichaProfAcesso(prof, seq) {
  const painel = document.getElementById('fichaProfPainel');
  if (!painel) return;
  if (!podeVerAbaAcesso()) {
    painel.innerHTML = '<p class="body-sm text-tertiary">Acesso restrito à gestão.</p>';
    return;
  }
  painel.innerHTML = '<p class="body-sm text-tertiary">Carregando conta e permissões…</p>';
  try {
    const dados = await api('/equipe/permissoes');
    if (seq !== fichaProfSeq || fichaProfAba !== 'acesso') return;
    const pessoa = (dados.pessoas || []).find(p => p.profissionalId === prof.id);
    if (!pessoa) {
      const podeConvidar = state.session && state.session.role === 'admin';
      painel.innerHTML = `
        <section class="ficha-secao">
          <div class="ficha-item-card">
            <b>Sem conta de acesso vinculada</b>
            <span class="body-sm text-tertiary">Este colaborador aparece na agenda e no caixa, mas ainda não tem login vinculado no app.</span>
          </div>
          ${podeConvidar ? '<div class="ficha-acoes"><button type="button" class="btn btn-primary ficha-acao-btn" data-ficha-pf="convidar-acesso">Convidar / vincular acesso</button></div>' : ''}
        </section>`;
      return;
    }

    const rotuloPorCodigo = new Map((dados.catalogo || []).map(c => [c.codigo, c.rotuloProfissional || c.rotulo]));
    const extrasHtml = (pessoa.permissoesExtras || []).length
      ? `<div class="ficha-chips">${pessoa.permissoesExtras.map(c => `<span class="ficha-chip">${escapeHtml(rotuloPorCodigo.get(c) || c)}</span>`).join('')}</div>`
      : '<span class="body-sm text-tertiary">Somente o padrão do papel.</span>';

    painel.innerHTML = `
      <section class="ficha-secao">
        <div class="ficha-item-card">
          <span class="ficha-mini-rotulo">Conta vinculada</span>
          <b>${escapeHtml(pessoa.nome || pessoa.email || '—')}</b>
          ${pessoa.email ? `<span class="body-sm text-tertiary">${escapeHtml(pessoa.email)}</span>` : ''}
          <div class="ficha-badges">
            <span class="ficha-badge ficha-badge-ok">${escapeHtml(PAPEL_LABEL[pessoa.role] || pessoa.role)}</span>
            ${pessoa.voce ? '<span class="ficha-badge">Você</span>' : ''}
          </div>
        </div>
        <div class="ficha-item-card">
          <span class="ficha-mini-rotulo">Permissões além do papel</span>
          ${extrasHtml}
        </div>
        ${(pessoa.editaveis || []).length
          ? `<div class="ficha-acoes"><button type="button" class="btn btn-primary ficha-acao-btn" data-ficha-pf="editar-permissoes" data-membership-id="${escapeHtml(pessoa.membershipId)}">Gerir permissões individuais</button></div>`
          : ''}
      </section>`;
  } catch (err) {
    if (seq !== fichaProfSeq || fichaProfAba !== 'acesso') return;
    painel.innerHTML = `<p class="modal-error">${escapeHtml(err.message || 'Erro ao carregar acesso.')}</p>`;
  }
}

function renderFichaProfAba() {
  const prof = (state.catalog.profissionais || []).find(p => p.id === fichaProfAtualId);
  if (!prof) return;
  const seq = ++fichaProfSeq;
  clearModalError('fichaProfErro');
  renderFichaProfHeader(prof);

  const tabAcesso = document.querySelector('#fichaProfTabs [data-ficha-tab="acesso"]');
  const mostrarAcesso = podeVerAbaAcesso();
  if (tabAcesso) tabAcesso.classList.toggle('hidden', !mostrarAcesso);
  if (fichaProfAba === 'acesso' && !mostrarAcesso) fichaProfAba = 'perfil';

  document.querySelectorAll('#fichaProfTabs [data-ficha-tab]').forEach(btn => {
    const ativo = btn.dataset.fichaTab === fichaProfAba;
    btn.classList.toggle('active', ativo);
    btn.setAttribute('aria-selected', ativo ? 'true' : 'false');
  });

  const painel = document.getElementById('fichaProfPainel');
  if (!painel) return;
  if (fichaProfAba === 'perfil') {
    painel.innerHTML = renderFichaProfPerfil(prof);
  } else if (fichaProfAba === 'servicos') {
    painel.innerHTML = renderFichaProfServicos(prof);
  } else if (fichaProfAba === 'escala') {
    carregarFichaProfEscala(prof, seq);
  } else if (fichaProfAba === 'acesso') {
    carregarFichaProfAcesso(prof, seq);
  }
}

export function openFichaProfissional(profissionalId, abaInicial = 'perfil') {
  const prof = (state.catalog.profissionais || []).find(p => p.id === profissionalId);
  if (!prof) return;
  fichaProfAtualId = prof.id;
  fichaProfAba = abaInicial;
  const tituloEl = document.getElementById('modalFichaProfTitulo');
  if (tituloEl) tituloEl.textContent = prof.nome;
  renderFichaProfAba();
  openModal('modalFichaProfissional');
}

async function salvarPerfilNaFicha(ev) {
  ev.preventDefault();
  if (!fichaProfAtualId) return;
  const body = {
    nome: document.getElementById('fpNome').value.trim(),
    whatsapp: document.getElementById('fpWhatsapp').value.trim() || undefined,
    modeloComissao: document.getElementById('fpModeloComissao').value,
    ativo: document.getElementById('fpAtivo').checked
  };
  const data = await submitCadastro(
    () => api(`/profissionais/${fichaProfAtualId}`, { method: 'PATCH', body }),
    'Colaborador atualizado.',
    () => {
      if (callbacks.atualizarProfissionais) callbacks.atualizarProfissionais();
      const atualizado = (state.catalog.profissionais || []).find(p => p.id === fichaProfAtualId);
      const tituloEl = document.getElementById('modalFichaProfTitulo');
      if (tituloEl && atualizado) tituloEl.textContent = atualizado.nome;
      renderFichaProfAba();
    },
    'fichaProfErro'
  );
  return data;
}

function irParaConviteEquipe(profId) {
  closeModal('modalFichaProfissional');
  const btnEquipe = document.getElementById('subtabBtnEquipe');
  if (btnEquipe) btnEquipe.click();
  const roleSel = document.getElementById('eqRole');
  const profSel = document.getElementById('eqProfissional');
  if (roleSel) {
    roleSel.value = 'profissional';
    roleSel.dispatchEvent(new Event('change'));
  }
  if (profSel) profSel.value = profId;
  document.getElementById('eqEmail')?.focus();
}

export function initFichas(opts = {}) {
  callbacks = { ...callbacks, ...opts };

  document.getElementById('fichaClienteCorpo')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ficha-cl]');
    if (!btn || !fichaClienteAtualId) return;
    if (btn.dataset.fichaCl === 'editar') {
      const cliente = (state.catalog.clientes || []).find(c => c.id === fichaClienteAtualId);
      if (cliente && callbacks.editarCliente) callbacks.editarCliente(cliente);
    }
  });

  document.getElementById('fichaProfTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ficha-tab]');
    if (!btn || btn.classList.contains('hidden')) return;
    fichaProfAba = btn.dataset.fichaTab;
    renderFichaProfAba();
  });

  document.getElementById('fichaProfPainel')?.addEventListener('submit', (ev) => {
    if (ev.target && ev.target.id === 'fichaProfPerfilForm') salvarPerfilNaFicha(ev);
  });

  document.getElementById('fichaProfPainel')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ficha-pf]');
    if (!btn || !fichaProfAtualId) return;
    const acao = btn.dataset.fichaPf;
    if (acao === 'editar-servicos') {
      const prof = (state.catalog.profissionais || []).find(p => p.id === fichaProfAtualId);
      if (prof && callbacks.editarVinculos) callbacks.editarVinculos(prof);
    } else if (acao === 'editar-escala') {
      abrirEscalaDoProfissional(fichaProfAtualId);
    } else if (acao === 'editar-permissoes') {
      abrirPermissoesDaPessoa(btn.dataset.membershipId);
    } else if (acao === 'convidar-acesso') {
      irParaConviteEquipe(fichaProfAtualId);
    }
  });

  stateBus.addEventListener('catalog:updated', () => {
    const modalCl = document.getElementById('modalFichaCliente');
    if (fichaClienteAtualId && modalCl && !modalCl.classList.contains('hidden')) {
      openFichaCliente(fichaClienteAtualId);
    }
    const modalPf = document.getElementById('modalFichaProfissional');
    if (fichaProfAtualId && modalPf && !modalPf.classList.contains('hidden') && (fichaProfAba === 'perfil' || fichaProfAba === 'servicos')) {
      renderFichaProfAba();
    }
  });

  stateBus.addEventListener('escalas:updated', () => {
    const modalPf = document.getElementById('modalFichaProfissional');
    if (fichaProfAtualId && modalPf && !modalPf.classList.contains('hidden') && fichaProfAba === 'escala') {
      renderFichaProfAba();
    }
  });

  stateBus.addEventListener('permissoes:updated', () => {
    const modalPf = document.getElementById('modalFichaProfissional');
    if (fichaProfAtualId && modalPf && !modalPf.classList.contains('hidden') && fichaProfAba === 'acesso') {
      renderFichaProfAba();
    }
  });
}
