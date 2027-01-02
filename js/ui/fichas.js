// Ficha Inteligente do Cliente + Ficha Unificada do Colaborador (Etapa 1B, zero migration).
// Tudo vem das rotas reais já protegidas no servidor; nenhuma aba mockada, nenhum style inline (CSP).
import { api, uploadProfissionalFoto, deleteProfissionalFoto, fetchProfissionalFotoBlob } from '../api.js';
import { state, stateBus, sessionPode, sessionRoleIn } from '../state.js';
import {
  centsToBRL,
  preencherComissoesServicos,
  escapeHtml,
  openModal,
  closeModal,
  confirmAction,
  showModalError,
  clearModalError,
  submitCadastro,
  waLink,
  todayStr,
  showBanner,
  genIdempotencyKey
} from '../utils.js';
// Escalas (85 KB) sob demanda (Onda 2): só desce quando a aba Escala da ficha ou uma ação dela é usada.
import { abrirSobDemanda } from './toast.js';
import { abrirPermissoesDaPessoa } from './permissoes.js';
import { htmlContaClienteLeitura, htmlContaColaboradorLeitura, htmlAcoesCarteira, htmlFormCarteira, textoPreviaQuitacao } from './contasOnda05.js';
import { readCents, maskAttrs } from '../components/number-mask.js';
import { abrirGanhosDoProfissional } from './ganhos.js';
import { avisoDeCaixaFechado, oferecerAbertura } from './gaveta.js';

const MODELO_COMISSAO_LABEL = {
  bruto_salao: 'Bruto salão',
  dividido: 'Dividido',
  bruto_staff: 'Bruto staff'
};

const VINCULO_LABEL = {
  clt: 'CLT',
  parceiro: 'Salão-Parceiro',
  autonomo: 'Autônomo / MEI',
  socio: 'Sócio(a)'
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
  atualizarClientes: null,
  editarVinculos: null,
  atualizarProfissionais: null
};

let fichaClienteAtualId = null;
let fichaClienteAba = 'resumo';
let fichaClienteDados = null;
let fichaClienteSeq = 0;
// Aba Conta (somente leitura): GET /contas/cliente/:id só ao abrir a aba. Estado: null (não pedido),
// { carregando }, { dados }, { erro, status }. `fichaContaSeq` descarta respostas de outro cliente.
let fichaContaEstado = null;
let fichaContaSeq = 0;

let fichaProfAtualId = null;
let fichaProfAba = 'perfil';
// Aba Conta do colaborador: GET /contas/colaborador/:id só ao abrir a aba (a leitura cria a conta da
// unidade se faltar, então não roda a cada ficha aberta). Mesmo ciclo de estado da aba Conta do cliente.
let fichaProfContaEstado = null;
let fichaProfContaSeq = 0;
let fichaProfSeq = 0;
let fotoBlobUrlAtiva = null;

function formatarCpfCnpj(doc) {
  const d = String(doc || '').replace(/\D/g, '');
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return doc || '';
}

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

function podeDesfazerMescla(merge) {
  const instante = Date.parse(merge?.created_at);
  return Boolean(state.session?.principal === 'user' && ['admin','gestor'].includes(state.session.role)
    && merge?.audit_id && merge.unidade_id && !merge.undone_at && Number.isFinite(instante)
    && Date.now() >= instante && Date.now() < instante + 24 * 60 * 60 * 1000);
}

function avisosIdentidade(identidade) {
  if (!identidade) return '';
  const avisos = [];
  if (identidade.shared_phone_family) avisos.push('Telefone compartilhado na família. Confira o nome antes de agendar.');
  if (identidade.possible_duplicate) avisos.push('Possível cadastro duplicado. Confira os dados antes de usar esta ficha.');
  const merge = identidade.merge;
  if (merge && !merge.undone_at) avisos.push('Este cadastro participa de uma mescla.');
  if (!avisos.length) return '';
  return '<section class="crm-alerta" aria-label="Identidade do cliente">' +
    avisos.map(texto => '<p>' + texto + '</p>').join('') +
    (podeDesfazerMescla(merge) ? '<button type="button" class="btn btn-secondary" data-ficha-cl="desfazer-mescla" id="crmDesfazerMescla">Desfazer mescla</button><small>Disponível por 24 horas após a mescla.</small>' : '') +
    '</section>';
}

async function desfazerMescla(btn) {
  const id = fichaClienteAtualId;
  const merge = fichaClienteDados?.identidade?.merge;
  if (!podeDesfazerMescla(merge)) {
    showModalError('fichaClienteErro', 'A janela de 24 horas para desfazer a mescla encerrou.');
    btn.disabled = true;
    return;
  }
  btn.disabled = true;
  try {
    const confirmar = await confirmAction({ title: 'Desfazer mescla?', message: 'Os cadastros voltarão a ficar separados. As comandas históricas mantêm seus vínculos.', confirmLabel: 'Desfazer mescla' });
    if (!confirmar || id !== fichaClienteAtualId || merge !== fichaClienteDados?.identidade?.merge) return;
    if (!podeDesfazerMescla(merge)) throw new Error('A janela de 24 horas encerrou.');
    await api('/clientes/merge/' + encodeURIComponent(merge.audit_id) + '/undo', { method: 'POST', body: {}, headers: { 'X-Unidade-Id': merge.unidade_id } });
    if (id === fichaClienteAtualId) await carregarFichaClienteResumo();
  } catch (erro) {
    if (id === fichaClienteAtualId) showModalError('fichaClienteErro', erro.message || 'Não foi possível desfazer a mescla.');
  } finally {
    btn.disabled = !podeDesfazerMescla(merge);
  }
}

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
  if (Object.hasOwn(c, 'aceitaMensagens')) {
    if (c.aceitaMensagens) badges.push('<span class="ficha-badge ficha-badge-ok">Aceita avisos</span>');
    else if (c.optOutEm) badges.push(`<span class="ficha-badge ficha-badge-muted">Recusou avisos em ${escapeHtml(dataBR(c.optOutEm))}</span>`);
    else badges.push('<span class="ficha-badge ficha-badge-muted">Sem aceite de avisos</span>');
  }
  if (ficha.escopo === 'proprio') badges.push('<span class="ficha-badge ficha-badge-muted">Seus atendimentos</span>');

  const acoes = [];
  if (podeEditar) {
    // Ficha e edição unificadas: o botão leva à aba Cadastro desta mesma ficha (sem modal por cima).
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
        ${c.email ? `<div class="body-sm text-tertiary">${escapeHtml(c.email)}</div>` : ''}
        ${c.cpf ? `<div class="body-sm text-tertiary">CPF: ${escapeHtml(formatarCpfCnpj(c.cpf))}</div>` : ''}
        <div class="ficha-badges">${badges.join('')}</div>
      </div>
    </div>
    ${avisosIdentidade(ficha.identidade)}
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

function clienteDoCatalogo(id) {
  return (state.catalog.clientes || []).find(c => c.id === id) || null;
}

function podeEditarCliente() {
  return Boolean(sessionPode('clientes:editar'));
}

// Aba Cadastro: o mesmo formulário que antes abria em modal separado, agora dentro da ficha.
// Contato (WhatsApp, e-mail, CPF, observações) só aparece e só é enviado com clientes:contato (Q5):
// quem não vê o dado não pode apagá-lo sem querer ao salvar.
function renderFichaClienteCadastro(c) {
  const verContato = sessionPode('clientes:contato');
  const aniversario = c.aniversario ? String(c.aniversario).slice(0, 10) : '';
  const optOut = c.opt_out_em
    ? `<p class="list-count-hint">Recusa de mensagens registrada em ${escapeHtml(dataBR(c.opt_out_em))}${c.opt_out_origem ? ' (' + escapeHtml(c.opt_out_origem) + ')' : ''}.</p>`
    : '';
  return `
    <form id="fichaClienteForm" class="ficha-form" novalidate>
      <div class="field"><label for="fcNome">Nome</label><input id="fcNome" type="text" value="${escapeHtml(c.nome || '')}"/></div>
      <div class="field"><label for="fcApelido">Apelido (opcional)</label><input id="fcApelido" type="text" maxlength="60" placeholder="Como prefere ser chamado" value="${escapeHtml(c.apelido || '')}"/></div>
      ${verContato ? `<div class="field"><label for="fcWhatsapp">WhatsApp (opcional)</label><input id="fcWhatsapp" type="text" inputmode="tel" value="${escapeHtml(c.whatsapp || '')}"/></div>` : ''}
      <div class="field"><label for="fcAniversario">Aniversário (opcional)</label><input id="fcAniversario" type="date" value="${escapeHtml(aniversario)}"/></div>
      ${verContato ? `
      <div class="field"><label for="fcEmail">E-mail (opcional)</label><input id="fcEmail" type="email" maxlength="160" value="${escapeHtml(c.email || '')}"/></div>
      <div class="field"><label for="fcCpf">CPF (opcional, para futura NFS-e)</label><input id="fcCpf" type="text" inputmode="numeric" maxlength="14" placeholder="Somente números" value="${escapeHtml(c.cpf || '')}"/></div>
      <div class="field"><label for="fcObservacoes">Observações (opcional)</label><textarea id="fcObservacoes" rows="2" maxlength="2000">${escapeHtml(c.observacoes || '')}</textarea></div>` : ''}
      <div class="field">
        <label class="filter-inline"><input type="checkbox" id="fcAceitaMensagens"${c.aceita_mensagens === true ? ' checked' : ''}/> Aceita receber lembretes e avisos por mensagem</label>
        ${optOut}
      </div>
      <label class="filter-inline"><input type="checkbox" id="fcAtivo"${c.ativo !== false ? ' checked' : ''}/> Cliente ativo</label>
      <div class="ficha-acoes">
        <button type="submit" class="btn btn-primary ficha-acao-btn" id="btnFichaClienteSalvar">Salvar cadastro</button>
      </div>
    </form>`;
}

// A mesma ação que a rota exige (authorize('comanda:fechar')); a API decide de novo.
function podeVerContaCliente() {
  return sessionPode('comanda:fechar');
}

function abaClientePermitida(aba) {
  if (aba === 'cadastro') return podeEditarCliente();
  if (aba === 'conta') return podeVerContaCliente();
  return aba === 'resumo';
}

function renderFichaClienteTabs() {
  const tabs = document.getElementById('fichaClienteTabs');
  if (!tabs) return;
  const editar = podeEditarCliente();
  const conta = podeVerContaCliente();
  tabs.classList.toggle('hidden', !editar && !conta);
  if (!abaClientePermitida(fichaClienteAba)) fichaClienteAba = 'resumo';
  tabs.querySelector('[data-ficha-cl-tab="cadastro"]')?.classList.toggle('hidden', !editar);
  tabs.querySelector('[data-ficha-cl-tab="conta"]')?.classList.toggle('hidden', !conta);
  tabs.querySelectorAll('[data-ficha-cl-tab]').forEach(btn => {
    const ativo = btn.dataset.fichaClTab === fichaClienteAba;
    btn.classList.toggle('active', ativo);
    btn.setAttribute('aria-selected', ativo ? 'true' : 'false');
  });
}

function renderFichaClienteAba() {
  const corpo = document.getElementById('fichaClienteCorpo');
  renderFichaClienteTabs();
  if (!corpo) return;
  if (fichaClienteAba === 'conta') {
    corpo.innerHTML = renderFichaClienteConta();
    return;
  }
  if (fichaClienteAba === 'cadastro') {
    const cliente = clienteDoCatalogo(fichaClienteAtualId);
    corpo.innerHTML = cliente
      ? renderFichaClienteCadastro(cliente)
      : '<p class="body-sm text-tertiary">Cliente não encontrado na lista atual.</p>';
    return;
  }
  corpo.innerHTML = fichaClienteDados
    ? renderFichaClienteConteudo(fichaClienteDados)
    : '<p class="body-sm text-tertiary">Carregando ficha do cliente…</p>';
}

function renderFichaClienteConta() {
  const e = fichaContaEstado;
  if (!e || e.carregando) return '<p class="fconta-estado" role="status" aria-busy="true">Carregando a conta do cliente…</p>';
  if (e.erro) {
    if (e.status === 403) return '<p class="fconta-estado" role="status">A conta deste cliente não está disponível para o seu acesso nesta unidade.</p>';
    return `<div class="fconta-estado fconta-erro" role="alert"><p>${escapeHtml(e.erro)}</p>`
      + '<button type="button" class="btn btn-secondary fconta-retry" data-ficha-cl="conta-retry">Tentar de novo</button></div>';
  }
  const permissoes = permissoesCarteira();
  return htmlContaClienteLeitura(e.dados) + (permissoes.podeAjustar ? htmlLimiteFiado(e.dados) : '') + htmlAcoesCarteira(e.dados, permissoes);
}

// Limite de fiado (D-151): a gestão vê o total e muda. Zero é o padrão: o cliente não pode ficar devendo.
function htmlLimiteFiado(dados) {
  const limite = Number(dados.credit_limit_cents || 0);
  return '<div class="fconta-limite"><span>Limite de fiado <b id="fcontaLimiteAtual">' + escapeHtml(limite ? centsToBRL(limite) : 'Sem fiado') + '</b></span>'
    + '<button type="button" class="btn btn-secondary fconta-acao" data-ficha-cl="conta-acao" data-conta-acao="limite">' + (limite ? 'Mudar' : 'Definir') + '</button></div>';
}
function htmlFormLimite(dados) {
  const divida = Number(dados.debt_balance_cents || 0);
  return '<form class="fconta-form" id="fcontaForm" data-conta-tipo="limite" novalidate><h3 class="fconta-titulo">Limite de fiado</h3>'
    + '<div class="field"><label for="fcontaValor">Até quanto este cliente pode ficar devendo (R$)</label><input id="fcontaValor" class="input-light" ' + maskAttrs('currency', Number(dados.credit_limit_cents || 0)) + ' /></div>'
    + '<p class="fconta-aviso" role="note">' + (divida ? 'Deve hoje ' + escapeHtml(centsToBRL(divida)) + '; a dívida não muda. ' : '') + 'Vale para fiado novo, em todas as unidades. Com R$ 0,00, o cliente não pode ficar devendo.</p>'
    + '<p class="fconta-erro-msg hidden" id="fcontaErro" role="alert"></p>'
    + '<div class="fconta-form-botoes"><button type="button" class="btn btn-secondary" data-ficha-cl="conta-cancelar">Cancelar</button>'
    + '<button type="submit" class="btn btn-primary" id="fcontaEnviar">Confirmar</button></div></form>';
}

// ---------- Ações da carteira (D-131) ----------
// Recepção e gestão (comanda:fechar total) recebem crédito avulso e quitam fiado; só a gestão ajusta.
function permissoesCarteira() {
  return { podeReceber: sessionPode('comanda:fechar', true), podeAjustar: sessionPode('comissoes:pagar') };
}
// Uma chave por intenção: nasce ao abrir o formulário, vale para "tentar de novo" com os mesmos dados e
// é trocada quando o formulário muda (outra intenção) ou depois do sucesso.
let contaAcao = null;
const novaChave = () => (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') ? globalThis.crypto.randomUUID() : genIdempotencyKey();
function formasAtivas() {
  return (state.catalog.formas_pagamento || []).filter(f => f.ativo !== false);
}
function abrirAcaoCarteira(tipo) {
  const painel = document.getElementById('fcontaPainel');
  if (!painel || !fichaContaEstado || !fichaContaEstado.dados) return;
  contaAcao = { tipo, chave: novaChave(), enviando: false };
  painel.innerHTML = tipo === 'limite' ? htmlFormLimite(fichaContaEstado.dados) : htmlFormCarteira(tipo, fichaContaEstado.dados, formasAtivas());
  document.getElementById('fcontaValor')?.focus();
}
function fecharAcaoCarteira() {
  contaAcao = null;
  const painel = document.getElementById('fcontaPainel');
  if (painel) painel.innerHTML = '';
}
function erroAcao(msg) {
  const p = document.getElementById('fcontaErro');
  if (!p) return;
  p.textContent = msg;
  p.classList.toggle('hidden', !msg);
}
function aoMudarFormCarteira(ev) {
  if (!contaAcao || !ev.target.closest('#fcontaForm')) return;
  contaAcao.chave = novaChave();
  erroAcao('');
  if (ev.target.id === 'fcontaBucket') {
    document.getElementById('fcontaValidadeWrap')?.classList.toggle('hidden', ev.target.value !== 'cashback');
  }
  if (contaAcao.tipo === 'quitacao') {
    const previa = document.getElementById('fcontaPrevia');
    const valor = readCents(document.getElementById('fcontaValor')) || 0;
    if (previa) previa.textContent = textoPreviaQuitacao(Number(fichaContaEstado?.dados?.debt_balance_cents || 0), valor);
  }
}
async function enviarAcaoCarteira(ev) {
  ev.preventDefault();
  if (!contaAcao || contaAcao.enviando) return;
  const clienteId = fichaClienteAtualId;
  const tipo = contaAcao.tipo;
  const valor = readCents(document.getElementById('fcontaValor')) || 0;
  const motivo = (document.getElementById('fcontaMotivo')?.value || '').trim();
  if (tipo !== 'limite' && valor <= 0) return erroAcao('Informe um valor maior que zero.');
  if (tipo !== 'limite' && motivo.length < 5) return erroAcao('Escreva o motivo (pelo menos 5 caracteres).');
  let rota; let corpo;
  if (tipo === 'limite') {
    corpo = { limiteCentavos: valor, versaoLimite: Number(fichaContaEstado?.dados?.credit_limit_version || 0) };
    rota = 'limite-fiado';
  } else if (tipo === 'ajuste') {
    const direcao = document.querySelector('#fcontaForm input[name="fcontaDirecao"]:checked')?.value === '-' ? -1 : 1;
    const bucket = document.getElementById('fcontaBucket')?.value === 'cashback' ? 'cashback' : 'livre';
    corpo = { valorCentavos: direcao * valor, bucket, motivo, idempotencyKey: contaAcao.chave };
    if (bucket === 'cashback' && direcao > 0) {
      const dia = document.getElementById('fcontaValidade')?.value || '';
      if (!/^\d{4}-\d\d-\d\d$/.test(dia) || dia <= todayStr()) return erroAcao('Escolha uma validade futura para o cashback.');
      corpo.validade = dia + 'T23:59:59-03:00';
    }
    rota = 'ajustes';
  } else {
    const formaCode = document.getElementById('fcontaForma')?.value || '';
    if (!formaCode) return erroAcao('Escolha a forma de pagamento.');
    corpo = { valorCentavos: valor, formaCode, motivo, idempotencyKey: contaAcao.chave };
    rota = tipo === 'quitacao' ? 'quitar-fiado' : 'creditos';
  }
  const botao = document.getElementById('fcontaEnviar');
  contaAcao.enviando = true;
  if (botao) { botao.disabled = true; botao.textContent = 'Enviando…'; }
  erroAcao('');
  try {
    const r = await api(`/contas/cliente/${encodeURIComponent(clienteId)}/${rota}`, { method: 'POST', body: corpo });
    if (clienteId !== fichaClienteAtualId) return;
    contaAcao = null;
    fichaContaEstado = { dados: r.conta };
    if (fichaClienteAba === 'conta') renderFichaClienteAba();
    showBanner(tipo === 'limite' ? 'Limite de fiado salvo.' : tipo === 'ajuste' ? 'Ajuste registrado.' : tipo === 'quitacao' ? 'Fiado quitado.' : 'Crédito registrado.', 'ok');
  } catch (err) {
    if (!contaAcao || clienteId !== fichaClienteAtualId) return; // a ficha já é de outro cliente
    contaAcao.enviando = false;
    if (err.code === 'LIMITE_JA_MUDOU') {
      contaAcao = null;
      showBanner(err.message, 'error');
      void carregarFichaClienteConta(); // mostra o limite que a outra pessoa gravou
      return;
    }
    if (err.code === 'IDEMPOTENCY_CONFLICT') contaAcao.chave = novaChave();
    if (botao) { botao.disabled = false; botao.textContent = 'Confirmar'; }
    if (err.code === 'CAIXA_FECHADO') { erroAcao(avisoDeCaixaFechado()); void oferecerAbertura(); return; }
    erroAcao(err.status === 403 ? 'Sem permissão para esta ação nesta unidade.'
      : (err.status >= 500 || !err.status) ? 'Não foi possível concluir agora. Os dados continuam no formulário; tente de novo.'
        : (err.message || 'Não foi possível concluir.'));
  }
}

async function carregarFichaClienteConta() {
  const clienteId = fichaClienteAtualId;
  if (!clienteId || !podeVerContaCliente()) return;
  const seq = ++fichaContaSeq;
  fichaContaEstado = { carregando: true };
  if (fichaClienteAba === 'conta') renderFichaClienteAba();
  try {
    const dados = await api(`/contas/cliente/${encodeURIComponent(clienteId)}`);
    if (seq !== fichaContaSeq || clienteId !== fichaClienteAtualId) return;
    fichaContaEstado = { dados };
  } catch (err) {
    if (seq !== fichaContaSeq || clienteId !== fichaClienteAtualId) return;
    fichaContaEstado = { erro: err.message || 'Não foi possível carregar a conta do cliente.', status: err.status || null };
  }
  if (fichaClienteAba === 'conta') renderFichaClienteAba();
}

// Somente resumo; contas financeiras continuam consultadas sob demanda.
const resumosRecentes = new Map();
let resumoContexto = null;
let resumoVersao = 0;
function contextoResumo() {
  const unidade = state.session?.unit_id || state.session?.unidade_id || '';
  const autoridade = JSON.stringify([state.session?.role, state.session?.permissoes]);
  if (!resumoContexto || resumoContexto.sessao !== state.session || resumoContexto.unidade !== unidade || resumoContexto.autoridade !== autoridade) {
    resumosRecentes.clear(); resumoContexto = { sessao: state.session, unidade, autoridade };
  }
  return resumoContexto;
}
for (const evento of ['catalog:updated', 'agenda:updated', 'checkout:closed', 'estorno:feito', 'permissoes:updated']) {
  stateBus.addEventListener(evento, () => { resumosRecentes.clear(); resumoVersao++; });
}

async function carregarFichaClienteResumo() {
  const clienteId = fichaClienteAtualId;
  const seq = ++fichaClienteSeq;
  const contexto = contextoResumo();
  const versao = resumoVersao;
  const tituloEl = document.getElementById('modalFichaClienteTitulo');
  try {
    const ficha = await api(`/clientes/${encodeURIComponent(clienteId)}/ficha`);
    if (seq !== fichaClienteSeq || clienteId !== fichaClienteAtualId || contexto !== contextoResumo() || versao !== resumoVersao) return;
    if (resumosRecentes.size >= 32) resumosRecentes.delete(resumosRecentes.keys().next().value);
    resumosRecentes.set(clienteId, { ficha, ate: Date.now() + 30000 });
    fichaClienteDados = ficha;
    if (tituloEl && ficha.cliente?.nome) tituloEl.textContent = ficha.cliente.nome;
    if (fichaClienteAba === 'resumo') renderFichaClienteAba();
  } catch (err) {
    if (seq !== fichaClienteSeq || clienteId !== fichaClienteAtualId || contexto !== contextoResumo() || versao !== resumoVersao) return;
    showModalError('fichaClienteErro', err.message || 'Não foi possível carregar a ficha do cliente.');
    const corpo = document.getElementById('fichaClienteCorpo');
    if (corpo && fichaClienteAba === 'resumo') corpo.innerHTML = '';
  }
}

export async function openFichaCliente(clienteId, abaInicial = 'resumo') {
  if (!clienteId) return;
  fichaClienteAtualId = clienteId;
  contextoResumo();
  const recente = resumosRecentes.get(clienteId);
  fichaClienteDados = recente?.ate > Date.now() ? recente.ficha : null;
  fichaContaEstado = null;
  contaAcao = null;
  fichaContaSeq++;
  fichaClienteAba = abaClientePermitida(abaInicial) ? abaInicial : 'resumo';
  const tituloEl = document.getElementById('modalFichaClienteTitulo');
  const cached = clienteDoCatalogo(clienteId);
  if (tituloEl) tituloEl.textContent = cached ? cached.nome : 'Ficha do cliente';
  clearModalError('fichaClienteErro');
  renderFichaClienteAba();
  openModal('modalFichaCliente');
  if (fichaClienteAba === 'conta') void carregarFichaClienteConta();
  if (!fichaClienteDados) await carregarFichaClienteResumo();
}

async function salvarCadastroNaFicha(ev) {
  ev.preventDefault();
  const id = fichaClienteAtualId;
  if (!id || !podeEditarCliente()) return;
  const campo = el => document.getElementById(el);
  const texto = el => (campo(el) ? campo(el).value.trim() : '');
  const body = {
    nome: texto('fcNome'),
    apelido: texto('fcApelido') || null,
    aniversario: texto('fcAniversario') || null,
    aceitaMensagens: Boolean(campo('fcAceitaMensagens')?.checked),
    ativo: Boolean(campo('fcAtivo')?.checked)
  };
  if (campo('fcWhatsapp')) {
    body.whatsapp = texto('fcWhatsapp') || null;
    body.email = texto('fcEmail') || null;
    body.cpf = texto('fcCpf') || null;
    body.observacoes = texto('fcObservacoes') || null;
  }
  const btn = campo('btnFichaClienteSalvar');
  if (btn) btn.disabled = true;
  try {
    await submitCadastro(
      () => api(`/clientes/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
      'Cliente atualizado.',
      () => {
        if (callbacks.atualizarClientes) callbacks.atualizarClientes();
        if (id !== fichaClienteAtualId) return;
        const atualizado = clienteDoCatalogo(id);
        const tituloEl = document.getElementById('modalFichaClienteTitulo');
        if (tituloEl && atualizado?.nome) tituloEl.textContent = atualizado.nome;
        fichaClienteDados = null;
        fichaClienteAba = 'resumo';
        renderFichaClienteAba();
        carregarFichaClienteResumo();
      },
      'fichaClienteErro'
    );
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

/* ==================== FICHA UNIFICADA DO COLABORADOR ==================== */

function podeVerAbaAcesso() {
  return Boolean(sessionPode('equipe:permissoes') || sessionRoleIn(['admin', 'gestor']));
}

function ehProprioProfissional(profId) {
  return Boolean(state.session && state.session.profissional_id && state.session.profissional_id === profId);
}

// Mesma regra da rota: ganhos:ver total vê qualquer colaborador; alcance próprio só a si.
function podeVerContaProf(profId) {
  return sessionPode('ganhos:ver', true) || (sessionPode('ganhos:ver') && ehProprioProfissional(profId));
}

function renderFichaProfConta(prof) {
  const e = fichaProfContaEstado;
  if (!e || e.carregando) return '<p class="fconta-estado" role="status" aria-busy="true">Carregando a conta do colaborador…</p>';
  if (e.erro) {
    if (e.status === 403) return '<p class="fconta-estado" role="status">A conta deste colaborador não está disponível para o seu acesso nesta unidade.</p>';
    return '<div class="fconta-estado fconta-erro" role="alert"><p>' + escapeHtml(e.erro) + '</p>'
      + '<button type="button" class="btn btn-secondary fconta-retry" data-ficha-pf="conta-retry">Tentar de novo</button></div>';
  }
  return htmlContaColaboradorLeitura(e.dados, prof.apelido || prof.nome);
}

async function carregarFichaProfConta(prof) {
  const profId = prof.id;
  if (!podeVerContaProf(profId)) return;
  const seq = ++fichaProfContaSeq;
  fichaProfContaEstado = { carregando: true };
  const alvo = sessionPode('ganhos:ver', true) ? encodeURIComponent(profId) : 'eu';
  try {
    const dados = await api('/contas/colaborador/' + alvo);
    if (seq !== fichaProfContaSeq || profId !== fichaProfAtualId) return;
    fichaProfContaEstado = { dados, profId };
  } catch (err) {
    if (seq !== fichaProfContaSeq || profId !== fichaProfAtualId) return;
    fichaProfContaEstado = { erro: err.message || 'Não foi possível carregar a conta do colaborador.', status: err.status || null, profId };
  }
  if (fichaProfAba === 'conta' && profId === fichaProfAtualId) {
    const painel = document.getElementById('fichaProfPainel');
    if (painel) painel.innerHTML = renderFichaProfConta(prof);
  }
}

function limparFotoBlobUrl() {
  if (fotoBlobUrlAtiva) {
    URL.revokeObjectURL(fotoBlobUrlAtiva);
    fotoBlobUrlAtiva = null;
  }
}

async function carregarFotoAvatar(profId, seq) {
  const avatar = document.getElementById('fichaProfAvatar');
  if (!avatar) return;
  try {
    const blob = await fetchProfissionalFotoBlob(profId);
    if (!blob || seq !== fichaProfSeq || fichaProfAtualId !== profId) return;
    limparFotoBlobUrl();
    fotoBlobUrlAtiva = URL.createObjectURL(blob);
    const img = document.createElement('img');
    img.className = 'ficha-avatar-img';
    img.alt = '';
    img.src = fotoBlobUrlAtiva;
    avatar.textContent = '';
    avatar.appendChild(img);
  } catch (_) { /* mantém iniciais + cor */ }
}

function renderFichaProfHeader(prof, seq) {
  const podeComissao = sessionPode('catalogo:editar') || sessionPode('ganhos:ver', true) || ehProprioProfissional(prof.id);
  const modelo = MODELO_COMISSAO_LABEL[prof.modelo_comissao] || prof.modelo_comissao || '';
  const badges = [
    `<span class="ficha-badge ${prof.ativo === false ? 'ficha-badge-muted' : 'ficha-badge-ok'}">${prof.ativo === false ? 'Inativo' : 'Ativo'}</span>`,
    `<span class="ficha-badge ${prof.aceita_online === false ? 'ficha-badge-muted' : 'ficha-badge-ok'}">${prof.aceita_online === false ? 'Oculto no link online' : 'Online ativo'}</span>`
  ];
  if (podeComissao && modelo) {
    badges.push(`<span class="ficha-badge">${escapeHtml(modelo)}</span>`);
  }
  const header = document.getElementById('fichaProfHeader');
  if (!header) return;
  limparFotoBlobUrl();
  header.innerHTML = `
    <div class="ficha-avatar" id="fichaProfAvatar" aria-hidden="true">${escapeHtml(iniciaisDe(prof.apelido || prof.nome))}</div>
    <div class="ficha-cabecalho-info">
      <div class="ficha-nome">${escapeHtml(prof.nome)}${prof.apelido ? ` <span class="ficha-apelido">(${escapeHtml(prof.apelido)})</span>` : ''}</div>
      ${prof.whatsapp ? `<div class="body-sm text-tertiary">${escapeHtml(prof.whatsapp)}</div>` : ''}
      <div class="ficha-badges">${badges.join('')}</div>
    </div>`;
  const avatar = document.getElementById('fichaProfAvatar');
  if (avatar && prof.cor_agenda && /^#[0-9a-f]{6}$/i.test(prof.cor_agenda)) {
    avatar.style.backgroundColor = prof.cor_agenda;
    avatar.style.color = '#ffffff';
  }
  if (prof.tem_foto || prof.foto_path) {
    carregarFotoAvatar(prof.id, seq);
  }
}

function renderFichaProfPerfil(prof) {
  const podeEditar = sessionPode('catalogo:editar');
  const podeEditarFinanceiro = sessionPode('painel:financeiro');
  const proprio = ehProprioProfissional(prof.id);
  const podeComissao = podeEditar || proprio;
  const waBtn = prof.whatsapp
    ? `<a class="btn btn-secondary ficha-acao-btn" href="${escapeHtml(waLink(prof.whatsapp, `Olá ${prof.nome}!`))}" target="_blank" rel="noopener">Abrir WhatsApp</a>`
    : '';

  if (!podeEditar) {
    const modelo = MODELO_COMISSAO_LABEL[prof.modelo_comissao] || prof.modelo_comissao || '—';
    return `
      <section class="ficha-secao">
        <div class="ficha-item-card">
          <span class="ficha-mini-rotulo">Nome</span>
          <b>${escapeHtml(prof.nome)}${prof.apelido ? ` (${escapeHtml(prof.apelido)})` : ''}</b>
        </div>
        <div class="ficha-item-card">
          <span class="ficha-mini-rotulo">WhatsApp</span>
          <b>${escapeHtml(prof.whatsapp || 'Não informado')}</b>
        </div>
        ${prof.bio ? `<div class="ficha-item-card"><span class="ficha-mini-rotulo">Apresentação</span><span>${escapeHtml(prof.bio)}</span></div>` : ''}
        ${podeComissao ? `<div class="ficha-item-card"><span class="ficha-mini-rotulo">Modelo de comissão</span><b>${escapeHtml(modelo)}</b></div>` : ''}
        ${prof.cpf_cnpj ? `<div class="ficha-item-card"><span class="ficha-mini-rotulo">CPF ou CNPJ (somente leitura)</span><b>${escapeHtml(prof.cpf_cnpj)}</b></div>` : ''}
        ${prof.chave_pix ? `<div class="ficha-item-card"><span class="ficha-mini-rotulo">Chave Pix (somente leitura)</span><b>${escapeHtml(prof.chave_pix)}</b></div>` : ''}
        ${waBtn ? `<div class="ficha-acoes">${waBtn}</div>` : ''}
      </section>`;
  }

  const temFoto = Boolean(prof.tem_foto || prof.foto_path);
  const corValor = prof.cor_agenda && /^#[0-9a-f]{6}$/i.test(prof.cor_agenda) ? prof.cor_agenda : '#174536';
  const vinculoSel = String(prof.tipo_vinculo || '');

  return `
    <form id="fichaProfPerfilForm" class="ficha-form" novalidate>
      <div class="ficha-item-card">
        <span class="ficha-mini-rotulo">Foto do colaborador</span>
        <span class="body-sm text-tertiary">JPEG, PNG ou WebP até 2 MB. Sem foto, exibe iniciais e cor.</span>
        <input type="file" id="fpFotoInput" accept="image/jpeg,image/png,image/webp" class="hidden"/>
        <div class="ficha-acoes">
          <button type="button" class="btn btn-secondary ficha-acao-btn" data-ficha-pf="escolher-foto">${temFoto ? 'Trocar foto' : 'Enviar foto'}</button>
          ${temFoto ? '<button type="button" class="btn btn-secondary ficha-acao-btn" data-ficha-pf="remover-foto">Remover foto</button>' : ''}
        </div>
      </div>

      <h3 class="ficha-grupo-titulo">Perfil na agenda e link online</h3>
      <div class="field"><label for="fpNome">Nome completo</label><input id="fpNome" type="text" value="${escapeHtml(prof.nome)}"/></div>
      <div class="field"><label for="fpApelido">Nome curto / apelido (opcional)</label><input id="fpApelido" type="text" maxlength="40" value="${escapeHtml(prof.apelido || '')}"/></div>
      <div class="field"><label for="fpWhatsapp">WhatsApp (opcional)</label><input id="fpWhatsapp" type="text" value="${escapeHtml(prof.whatsapp || '')}"/></div>
      <div class="field"><label for="fpBio">Apresentação curta no app do cliente (opcional)</label><textarea id="fpBio" rows="2" maxlength="280" placeholder="Ex.: Especialista em degradê e barba">${escapeHtml(prof.bio || '')}</textarea></div>
      <div class="ficha-kpis">
        <div class="field"><label for="fpCorAgenda">Cor na agenda</label><input id="fpCorAgenda" type="color" class="ficha-cor-input" value="${escapeHtml(corValor)}"/></div>
        <div class="field"><label for="fpOrdemAgenda">Ordem na agenda</label><input id="fpOrdemAgenda" type="number" min="0" max="9999" value="${Number(prof.ordem_agenda ?? 100)}"/></div>
      </div>
      <label class="filter-inline"><input type="checkbox" id="fpAceitaOnline"${prof.aceita_online !== false ? ' checked' : ''}/> Disponível no agendamento online</label>
      <label class="filter-inline"><input type="checkbox" id="fpAtivo"${prof.ativo !== false ? ' checked' : ''}/> Colaborador ativo</label>

      ${podeEditarFinanceiro ? `
      <h3 class="ficha-grupo-titulo">Gestão e Salão-Parceiro</h3>
      <div class="field">
        <label for="fpModeloComissao">Modelo de comissão</label>
        <select id="fpModeloComissao">
          <option value="bruto_salao"${prof.modelo_comissao === 'bruto_salao' ? ' selected' : ''}>Bruto salão</option>
          <option value="dividido"${prof.modelo_comissao === 'dividido' ? ' selected' : ''}>Dividido</option>
          <option value="bruto_staff"${prof.modelo_comissao === 'bruto_staff' ? ' selected' : ''}>Bruto staff</option>
        </select>
      </div>
      <div class="field">
        <label for="fpTipoVinculo">Tipo de vínculo</label>
        <select id="fpTipoVinculo">
          <option value=""${vinculoSel === '' ? ' selected' : ''}>Não informado</option>
          <option value="parceiro"${vinculoSel === 'parceiro' ? ' selected' : ''}>${escapeHtml(VINCULO_LABEL.parceiro)}</option>
          <option value="clt"${vinculoSel === 'clt' ? ' selected' : ''}>${escapeHtml(VINCULO_LABEL.clt)}</option>
          <option value="autonomo"${vinculoSel === 'autonomo' ? ' selected' : ''}>${escapeHtml(VINCULO_LABEL.autonomo)}</option>
          <option value="socio"${vinculoSel === 'socio' ? ' selected' : ''}>${escapeHtml(VINCULO_LABEL.socio)}</option>
        </select>
      </div>
      <div class="field"><label for="fpEmail">E-mail (opcional)</label><input id="fpEmail" type="email" maxlength="160" value="${escapeHtml(prof.email || '')}"/></div>
      <div class="field"><label for="fpCpfCnpj">CPF ou CNPJ (opcional)</label><input id="fpCpfCnpj" type="text" inputmode="numeric" maxlength="18" value="${escapeHtml(prof.cpf_cnpj ? formatarCpfCnpj(prof.cpf_cnpj) : '')}"/></div>
      <div class="field"><label for="fpChavePix">Chave Pix para repasse (opcional)</label><input id="fpChavePix" type="text" maxlength="140" value="${escapeHtml(prof.chave_pix || '')}"/></div>
      <div class="ficha-kpis">
        <div class="field"><label for="fpDataNascimento">Nascimento</label><input id="fpDataNascimento" type="date" value="${escapeHtml(prof.data_nascimento ? String(prof.data_nascimento).slice(0, 10) : '')}"/></div>
        <div class="field"><label for="fpDataAdmissao">Admissão</label><input id="fpDataAdmissao" type="date" value="${escapeHtml(prof.data_admissao ? String(prof.data_admissao).slice(0, 10) : '')}"/></div>
      </div>
      <div class="field"><label for="fpObservacoes">Observações internas (opcional)</label><textarea id="fpObservacoes" rows="2" maxlength="2000">${escapeHtml(prof.observacoes || '')}</textarea></div>
      ` : ''}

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
      const meta = [centsToBRL(valor), `${duracao} min`].join(' · ');
      const comissao = podeVerComissao ? ` · <span data-comissao-servico="${escapeHtml(s.id)}" data-comissao-tipo="efetiva">Consultando comissão…</span>` : '';
      return `<div class="ficha-visita-row">
        <div class="ficha-visita-info">
          <b>${escapeHtml(s.nome)}</b>
          <span>${escapeHtml(meta)}${comissao}</span>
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

let fichaProfExcecoes = [];

// Só a lista (regras de exceção) não precisa do init; as ações abrem os modais da escala, que precisam.
async function carregarEscalasDaFicha({ iniciar = true } = {}) {
  const escalas = await import('./escalas.js');
  await escalas.prepararEscalas({ iniciar });
  return escalas;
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
    const [dados, { acoesExcecao }] = await Promise.all([
      api('/disponibilidade'),
      carregarEscalasDaFicha({ iniciar: false }).catch(() => { throw new Error('Não foi possível abrir a escala. Verifique a conexão e toque na aba de novo.'); })
    ]);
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
    const excecoes = (dados.excecoes || []).filter(e => e.profissionalId === prof.id || e.profissionalId == null);
    // Exceção igual para outras pessoas (recesso, férias da equipe): o botão diz que sai só desta pessoa.
    const chaveGrupo = e => [e.dataInicio, e.dataFim, e.tipo, e.inicio || '', e.fim || '', e.motivo || ''].join('|');
    const coletiva = e => (dados.excecoes || []).some(x => x.profissionalId && x.profissionalId !== e.profissionalId && chaveGrupo(x) === chaveGrupo(e));
    fichaProfExcecoes = excecoes;
    const podeEditarEscala = sessionPode('escala:editar');
    const podeNovaExcecao = sessionPode('escala:bloquear') && (sessionPode('escala:bloquear', true) || ehProprioProfissional(prof.id));

    const excHtml = excecoes.length
      ? excecoes.map(e => {
        const datas = e.dataInicio === e.dataFim ? dataBR(e.dataInicio) : `${dataBR(e.dataInicio)} a ${dataBR(e.dataFim)}`;
        const horas = e.inicio ? ` · ${e.inicio}–${e.fim}` : '';
        const unidade = e.profissionalId == null;
        const acoes = acoesExcecao(e);
        const encurtavel = e.tipo === 'bloqueio' || (e.tipo === 'ausencia' && e.dataFim > e.dataInicio);
        return `<div class="ficha-item-card ficha-escala-excecao" data-excecao-id="${escapeHtml(e.id)}">
          <b>${escapeHtml(datas)}${escapeHtml(horas)}</b>
          <span class="body-sm text-tertiary">${escapeHtml(TIPO_EXCECAO[e.tipo] || e.tipo)}${e.motivo ? ' · ' + escapeHtml(e.motivo) : ''}</span>
          ${unidade ? '<span class="ficha-badge">Definido na unidade</span>' : `
            ${e.marcadoPeloProfissional ? '<span class="ficha-badge">Marcado pelo profissional</span>' : ''}
            ${acoes.motivo ? `<span class="body-sm">${escapeHtml(acoes.motivo)}</span>` : ''}
            ${acoes.exibir ? `<div class="ficha-acoes">
              ${encurtavel ? `<button type="button" class="btn btn-secondary ficha-acao-btn" data-ficha-pf="encurtar-excecao" data-excecao-id="${escapeHtml(e.id)}"${acoes.encurtar && !e.marcadoPeloProfissional ? '' : ' disabled'}>Encurtar</button>` : ''}
              <button type="button" class="btn btn-secondary ficha-acao-btn" data-ficha-pf="remover-excecao" data-excecao-id="${escapeHtml(e.id)}"${acoes.remover && !e.marcadoPeloProfissional ? '' : ' disabled'}>${coletiva(e) ? 'Remover só para ' + escapeHtml(prof.nome) : 'Remover'}</button>
            </div>` : ''}`}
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
        ${podeNovaExcecao ? '<button type="button" class="btn btn-secondary ficha-acao-btn" data-ficha-pf="nova-excecao">Configurar datas</button>' : ''}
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
  renderFichaProfHeader(prof, seq);

  const tabAcesso = document.querySelector('#fichaProfTabs [data-ficha-tab="acesso"]');
  const mostrarAcesso = podeVerAbaAcesso();
  if (tabAcesso) tabAcesso.classList.toggle('hidden', !mostrarAcesso);
  if (fichaProfAba === 'acesso' && !mostrarAcesso) fichaProfAba = 'perfil';
  const tabConta = document.querySelector('#fichaProfTabs [data-ficha-tab="conta"]');
  const mostrarConta = podeVerContaProf(prof.id);
  if (tabConta) tabConta.classList.toggle('hidden', !mostrarConta);
  if (fichaProfAba === 'conta' && !mostrarConta) fichaProfAba = 'perfil';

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
    const sessao = state.session;
    void preencherComissoesServicos(prof.id, painel, () => seq === fichaProfSeq && fichaProfAba === 'servicos' && state.session === sessao);
  } else if (fichaProfAba === 'escala') {
    carregarFichaProfEscala(prof, seq);
  } else if (fichaProfAba === 'acesso') {
    carregarFichaProfAcesso(prof, seq);
  } else if (fichaProfAba === 'conta') {
    if (!fichaProfContaEstado || fichaProfContaEstado.profId !== prof.id) {
      if (!(fichaProfContaEstado && fichaProfContaEstado.carregando)) carregarFichaProfConta(prof);
    }
    painel.innerHTML = renderFichaProfConta(prof);
  }
}

export function openFichaProfissional(profissionalId, abaInicial = 'perfil') {
  const prof = (state.catalog.profissionais || []).find(p => p.id === profissionalId);
  if (!prof) return;
  if (fichaProfAtualId !== prof.id) fichaProfContaEstado = null;
  fichaProfAtualId = prof.id;
  fichaProfAba = abaInicial;
  const tituloEl = document.getElementById('modalFichaProfTitulo');
  if (tituloEl) tituloEl.textContent = prof.nome;
  renderFichaProfAba();
  openModal('modalFichaProfissional');
}

async function salvarPerfilNaFicha(ev) {
  ev.preventDefault();
  if (!fichaProfAtualId || !sessionPode('catalogo:editar')) return;
  const campos = {
    nome: 'fpNome', apelido: 'fpApelido', whatsapp: 'fpWhatsapp', bio: 'fpBio',
    corAgenda: 'fpCorAgenda', ordemAgenda: 'fpOrdemAgenda', aceitaOnline: 'fpAceitaOnline', ativo: 'fpAtivo'
  };
  if (sessionPode('painel:financeiro')) Object.assign(campos, {
    modeloComissao: 'fpModeloComissao', tipoVinculo: 'fpTipoVinculo', email: 'fpEmail',
    cpfCnpj: 'fpCpfCnpj', chavePix: 'fpChavePix', dataNascimento: 'fpDataNascimento',
    dataAdmissao: 'fpDataAdmissao', observacoes: 'fpObservacoes'
  });
  const body = {};
  for (const [campo, id] of Object.entries(campos)) {
    const input = ev.target.querySelector('#' + id);
    if (!input) continue;
    if (input.type === 'checkbox') {
      if (input.checked !== input.defaultChecked) body[campo] = input.checked;
      continue;
    }
    const inicial = input.options
      ? ([...input.options].find(opcao => opcao.defaultSelected) || input.options[0]).value
      : input.defaultValue;
    const valor = input.value.trim();
    if (valor === inicial.trim()) continue;
    if (campo === 'ordemAgenda') body[campo] = valor ? Number(valor) : 100;
    else if (campo === 'nome') body[campo] = valor;
    else if (campo !== 'whatsapp' || valor) body[campo] = valor || null;
  }
  if (!Object.keys(body).length) return;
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

async function enviarFotoNaFicha(file) {
  if (!fichaProfAtualId || !file) return;
  if (file.size > 2 * 1024 * 1024) {
    showModalError('fichaProfErro', 'A imagem deve ter no máximo 2 MB.');
    return;
  }
  await submitCadastro(
    () => uploadProfissionalFoto(fichaProfAtualId, file),
    'Foto atualizada.',
    () => {
      if (callbacks.atualizarProfissionais) callbacks.atualizarProfissionais();
      renderFichaProfAba();
    },
    'fichaProfErro'
  );
}

async function removerFotoNaFicha() {
  if (!fichaProfAtualId) return;
  await submitCadastro(
    () => deleteProfissionalFoto(fichaProfAtualId),
    'Foto removida.',
    () => {
      if (callbacks.atualizarProfissionais) callbacks.atualizarProfissionais();
      renderFichaProfAba();
    },
    'fichaProfErro'
  );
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

// Onda 2: o módulo desce sob demanda e cada abertura chama initFichas; os ouvintes entram uma vez só.
let fichasIniciadas = false;
export function initFichas(opts = {}) {
  callbacks = { ...callbacks, ...opts };
  if (fichasIniciadas) return;
  fichasIniciadas = true;

  document.getElementById('fichaClienteCorpo')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ficha-cl]');
    if (!btn || !fichaClienteAtualId) return;
    if (btn.dataset.fichaCl === 'desfazer-mescla') { void desfazerMescla(btn); return; }
    if (btn.dataset.fichaCl === 'conta-retry') { void carregarFichaClienteConta(); return; }
    if (btn.dataset.fichaCl === 'conta-acao') { abrirAcaoCarteira(btn.dataset.contaAcao); return; }
    if (btn.dataset.fichaCl === 'conta-cancelar') { fecharAcaoCarteira(); return; }
    if (btn.dataset.fichaCl === 'editar' && podeEditarCliente()) {
      clearModalError('fichaClienteErro');
      fichaClienteAba = 'cadastro';
      renderFichaClienteAba();
      document.getElementById('fcNome')?.focus();
    }
  });

  document.getElementById('fichaClienteCorpo')?.addEventListener('submit', (ev) => {
    if (ev.target && ev.target.id === 'fichaClienteForm') salvarCadastroNaFicha(ev);
    if (ev.target && ev.target.id === 'fcontaForm') void enviarAcaoCarteira(ev);
  });
  document.getElementById('fichaClienteCorpo')?.addEventListener('input', aoMudarFormCarteira);
  document.getElementById('fichaClienteCorpo')?.addEventListener('change', aoMudarFormCarteira);

  document.getElementById('fichaClienteTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ficha-cl-tab]');
    if (!btn || !fichaClienteAtualId) return;
    clearModalError('fichaClienteErro');
    fichaClienteAba = abaClientePermitida(btn.dataset.fichaClTab) ? btn.dataset.fichaClTab : 'resumo';
    renderFichaClienteAba();
    if (fichaClienteAba === 'resumo' && !fichaClienteDados) carregarFichaClienteResumo();
    if (fichaClienteAba === 'conta' && (!fichaContaEstado || fichaContaEstado.erro)) carregarFichaClienteConta();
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

  document.getElementById('fichaProfPainel')?.addEventListener('change', (ev) => {
    if (ev.target && ev.target.id === 'fpFotoInput') {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (file) enviarFotoNaFicha(file);
    }
  });

  document.getElementById('fichaProfPainel')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ficha-pf]');
    if (!btn || !fichaProfAtualId) return;
    if (btn.disabled) return;
    const acao = btn.dataset.fichaPf;
    if (acao === 'escolher-foto') {
      document.getElementById('fpFotoInput')?.click();
    } else if (acao === 'remover-foto') {
      removerFotoNaFicha();
    } else if (acao === 'editar-servicos') {
      const prof = (state.catalog.profissionais || []).find(p => p.id === fichaProfAtualId);
      if (prof && callbacks.editarVinculos) callbacks.editarVinculos(prof);
    } else if (acao === 'nova-excecao') {
      const profissionalId = fichaProfAtualId;
      abrirSobDemanda(carregarEscalasDaFicha, m => m.abrirFolhaDia([todayStr()], { profissionalId }));
    } else if (acao === 'remover-excecao' || acao === 'encurtar-excecao') {
      const excecao = fichaProfExcecoes.find(e => e.id === btn.dataset.excecaoId && e.profissionalId === fichaProfAtualId);
      if (excecao) {
        if (acao === 'remover-excecao') abrirSobDemanda(carregarEscalasDaFicha, m => m.removerExcecao(excecao));
        else abrirSobDemanda(carregarEscalasDaFicha, m => m.encurtarExcecao(excecao));
      }
    } else if (acao === 'conta-retry') {
      const prof = (state.catalog.profissionais || []).find(p => p.id === fichaProfAtualId);
      if (prof) { fichaProfContaEstado = null; renderFichaProfAba(); }
    } else if (acao === 'abrir-ganhos') {
      const id = fichaProfAtualId;
      closeModal('modalFichaProfissional');
      abrirGanhosDoProfissional(id);
    } else if (acao === 'editar-escala') {
      const profissionalId = fichaProfAtualId;
      abrirSobDemanda(carregarEscalasDaFicha, m => m.abrirEscalaDoProfissional(profissionalId));
    } else if (acao === 'editar-permissoes') {
      abrirPermissoesDaPessoa(btn.dataset.membershipId);
    } else if (acao === 'convidar-acesso') {
      irParaConviteEquipe(fichaProfAtualId);
    }
  });

  stateBus.addEventListener('catalog:updated', () => {
    const modalCl = document.getElementById('modalFichaCliente');
    if (fichaClienteAtualId && modalCl && !modalCl.classList.contains('hidden') && fichaClienteAba === 'resumo') {
      carregarFichaClienteResumo();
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
