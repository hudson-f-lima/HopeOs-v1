import { api, getListaEspera, createListaEspera, updateListaEspera } from '../api.js';
import { state, stateBus, sessionRoleIn, sessionPode, loadCatalog, capturarContextoAgenda } from '../state.js';
import { readCents, readNumber, setMasked, resetMasked, maskAttrs } from '../components/number-mask.js';
import { buscar, BUSCA_CLIENTE, AVISO_PARECIDOS } from '../components/fuzzy-field.js';
import { abrirSobDemanda } from './toast.js';
import {
  centsToBRL,
  preencherComissoesServicos,
  escapeHtml,
  openModal,
  closeModal,
  clearModalError,
  showModalError,
  submitCadastro,
  toggleAtivo,
  confirmAction,
  renderList,
  showBanner,
  waLink,
  clientesComNomeParecido,
  escolherOpcao
} from '../utils.js';

const MODELO_COMISSAO_LABEL = { bruto_salao: 'Bruto salão', dividido: 'Dividido', bruto_staff: 'Bruto staff' };

/* ---------- Clientes ---------- */
function mesAniversarioDe(c) {
  if (c.aniversario && /^\d{4}-\d{2}-\d{2}/.test(String(c.aniversario))) return Number(String(c.aniversario).slice(5, 7));
  if (c.aniversario_dia_mes && /^\d{2}\/\d{2}$/.test(String(c.aniversario_dia_mes))) return Number(String(c.aniversario_dia_mes).slice(3, 5));
  return null;
}

// Ficha e edição unificadas: a linha tem uma única entrada (nome ou "Abrir"), que leva à ficha.
// Editar, ativar e desativar ficam na aba Cadastro da própria ficha (clientes:editar).
function renderClienteRow(c) {
  const metaPartes = [
    c.apelido ? `"${c.apelido}"` : '',
    c.whatsapp || '',
    c.faltas ? `${c.faltas} falta(s)` : '',
    c.ativo === false ? 'inativo' : '',
    c.opt_out_em ? 'sem avisos' : ''
  ].filter(Boolean);
  return `<div class="cadastro-row${c.ativo === false ? ' inactive' : ''}" data-id="${c.id}">
    <div class="info cadastro-info-clicavel" data-action="ficha-cliente">
      <div class="nome">${escapeHtml(c.nome)}</div>
      <div class="meta">${escapeHtml(metaPartes.join(' · '))}</div>
    </div>
    <div class="actions">
      <button data-action="ficha-cliente" aria-label="Abrir ficha de ${escapeHtml(c.nome)}">Abrir</button>
    </div>
  </div>`;
}

export function renderClientesList() {
  const mostrarInativos = document.getElementById('chkClientesInativos').checked;
  const soAniversarioMes = Boolean(document.getElementById('chkClientesAniversarioMes')?.checked);
  const mesAtual = new Date().getMonth() + 1;
  const query = document.getElementById('buscaClientes').value.trim();
  const base = (state.catalog.clientes || [])
    .filter(c => mostrarInativos || c.ativo !== false)
    .filter(c => !soAniversarioMes || mesAniversarioDe(c) === mesAtual);
  const limit = query || soAniversarioMes ? 50 : 20;
  const { certos, parecidos, total } = query
    ? buscar(query, base, { ...BUSCA_CLIENTE, texto: c => BUSCA_CLIENTE.texto(c) + ' ' + (c.whatsapp || ''), max: limit })
    : { certos: base.slice(0, limit), parecidos: [], total: base.length };
  const hint = document.getElementById('clientesListHint');
  if (hint) {
    if (!base.length) hint.textContent = soAniversarioMes ? 'Nenhum aniversariante cadastrado neste mês.' : 'Nenhum cliente cadastrado.';
    else if (query && !certos.length && parecidos.length) hint.textContent = 'Ninguém escrito assim. Confira os parecidos.';
    else if (query) hint.textContent = `${certos.length} de ${total} resultado(s) para a busca.`;
    else hint.textContent = `Mostrando ${certos.length} de ${total} cliente(s). Use a busca para encontrar rapidamente.`;
  }
  renderList('listClientes', [...certos, ...parecidos], c =>
    (c === parecidos[0] ? `<p class="list-count-hint" data-parecidos>${AVISO_PARECIDOS}</p>` : '') + renderClienteRow(c));
}

function openClienteModal(cliente) {
  document.getElementById('modalClienteTitulo').textContent = cliente ? 'Editar cliente' : 'Novo cliente';
  document.getElementById('clId').value = cliente ? cliente.id : '';
  document.getElementById('clNome').value = cliente ? cliente.nome : '';
  document.getElementById('clApelido').value = cliente ? (cliente.apelido || '') : '';
  document.getElementById('clWhatsapp').value = cliente ? (cliente.whatsapp || '') : '';
  document.getElementById('clAniversario').value = cliente && cliente.aniversario ? String(cliente.aniversario).slice(0, 10) : '';
  document.getElementById('clEmail').value = cliente ? (cliente.email || '') : '';
  document.getElementById('clCpf').value = cliente ? (cliente.cpf || '') : '';
  document.getElementById('clObservacoes').value = cliente ? (cliente.observacoes || '') : '';
  document.getElementById('clAceitaMensagens').checked = cliente ? cliente.aceita_mensagens === true : false;
  const optInfo = document.getElementById('clOptOutInfo');
  if (optInfo) {
    if (cliente && cliente.opt_out_em) {
      const dataOpt = String(cliente.opt_out_em).slice(0, 10).split('-').reverse().join('/');
      optInfo.textContent = `Recusa de mensagens registrada em ${dataOpt}${cliente.opt_out_origem ? ' (' + cliente.opt_out_origem + ')' : ''}.`;
      optInfo.classList.remove('hidden');
    } else {
      optInfo.textContent = '';
      optInfo.classList.add('hidden');
    }
  }
  document.getElementById('clAtivoField').classList.toggle('hidden', !cliente);
  document.getElementById('clAtivo').checked = cliente ? cliente.ativo !== false : true;
  clearModalError('clError');
  openModal('modalCliente');
}

async function submitClienteForm() {
  const id = document.getElementById('clId').value;
  const apelido = document.getElementById('clApelido').value.trim();
  const aniversario = document.getElementById('clAniversario').value.trim();
  const email = document.getElementById('clEmail').value.trim();
  const cpf = document.getElementById('clCpf').value.trim();
  const body = {
    nome: document.getElementById('clNome').value.trim(),
    whatsapp: document.getElementById('clWhatsapp').value.trim() || undefined,
    observacoes: document.getElementById('clObservacoes').value.trim() || undefined,
    apelido: apelido || (id ? null : undefined),
    aniversario: aniversario || (id ? null : undefined),
    email: email || (id ? null : undefined),
    cpf: cpf || (id ? null : undefined),
    aceitaMensagens: document.getElementById('clAceitaMensagens').checked
  };
  if (id) body.ativo = document.getElementById('clAtivo').checked;
  // Cadastro novo com nome parecido (D-062): avisa antes de duplicar.
  if (!id) {
    const parecidos = clientesComNomeParecido(body.nome, state.catalog.clientes);
    if (parecidos.length) {
      const escolha = await escolherOpcao({
        title: 'Cliente parecido já cadastrado',
        message: 'Já existe: ' + parecidos.map(c => c.nome).join(', ') + '. Confira antes de criar outro cadastro.',
        opcoes: [{ valor: 'novo', rotulo: 'Cadastrar novo mesmo assim' }],
        voltar: 'Não cadastrar'
      });
      if (escolha !== 'novo') return;
    }
  }
  const data = await submitCadastro(
    () => api(id ? `/clientes/${id}` : '/clientes', { method: id ? 'PATCH' : 'POST', body }),
    id ? 'Cliente atualizado.' : 'Cliente criado.',
    renderClientesList,
    'clError'
  );
  if (data) closeModal('modalCliente');
}

/* ---------- Serviços ---------- */
function renderServicoRow(s) {
  return `<div class="cadastro-row${s.ativo === false ? ' inactive' : ''}" data-id="${s.id}">
    <div class="info">
      <div class="nome">${escapeHtml(s.nome)}</div>
      <div class="meta">${escapeHtml(s.categoria || '')} · ${centsToBRL(s.valor_centavos)} · ${s.duracao_min}min · comissão ${s.comissao_pct}%</div>
    </div>
    <div class="actions">
      <button data-action="editar-servico">Editar</button>
      <button data-action="toggle-servico" class="${s.ativo === false ? '' : 'danger'}">${s.ativo === false ? 'Reativar' : 'Desativar'}</button>
    </div>
  </div>`;
}

export function renderServicosList() {
  const mostrarInativos = document.getElementById('chkServicosInativos').checked;
  renderList('listServicos', state.catalog.servicos.filter(s => mostrarInativos || s.ativo !== false), renderServicoRow);
}

let servicoModalVersao = 0;
function atualizarResumoRegrasServico() {
  const n = ['svAntecedencia', 'svPrazo'].filter(id => document.getElementById(id).value !== '').length;
  document.getElementById('svRegrasOnlineResumo').textContent = n ? `Personalizado · ${n}/2` : 'Padrão do salão';
  return n > 0;
}
function openServicoModal(servico) {
  servicoModalVersao++;
  document.getElementById('btnSalvarServico').disabled = false;
  document.getElementById('modalServicoTitulo').textContent = servico ? 'Editar serviço' : 'Novo serviço';
  document.getElementById('svId').value = servico ? servico.id : '';
  document.getElementById('svNome').value = servico ? servico.nome : '';
  document.getElementById('svCategoria').value = servico ? (servico.categoria || '') : '';
  setMasked(document.getElementById('svValor'), servico ? servico.valor_centavos : null, 'cents');
  document.getElementById('svDuracao').value = servico ? servico.duracao_min : '';
  document.getElementById('svSlot').value = servico ? (servico.slot_min || '') : '';
  setMasked(document.getElementById('svComissao'), servico ? servico.comissao_pct : null);
  // Regras próprias do serviço (D-049): vazio = segue a do salão.
  const regra = v => (v === null || v === undefined ? '' : String(v));
  for (const [idCampo, valor] of [['svAntecedencia', servico && servico.antecedencia_min_online], ['svPrazo', servico && servico.cancelamento_prazo_min]]) {
    const sel = document.getElementById(idCampo); const v = regra(valor);
    if (v && ![...sel.options].some(o => o.value === v)) sel.add(new Option(v + ' min', v));
    sel.value = v;
  }
  document.getElementById('svRegrasOnline').open = atualizarResumoRegrasServico();
  document.getElementById('svAtivoField').classList.toggle('hidden', !servico);
  document.getElementById('svAtivo').checked = servico ? servico.ativo !== false : true;
  clearModalError('svError');
  openModal('modalServico');
}

async function submitServicoForm() {
  const versao = servicoModalVersao, sessao = state.session, contextoValido = capturarContextoAgenda();
  const botao = document.getElementById('btnSalvarServico');
  const mesmaSessao = () => sessao === state.session && contextoValido();
  const modalAtual = () => versao === servicoModalVersao && mesmaSessao() && !document.getElementById('modalServico').classList.contains('hidden');
  if (botao.disabled || !modalAtual()) return;
  const id = document.getElementById('svId').value;
  const body = {
    nome: document.getElementById('svNome').value.trim(),
    categoria: document.getElementById('svCategoria').value.trim() || undefined,
    valorCentavos: readCents(document.getElementById('svValor')),
    duracaoMin: Number(document.getElementById('svDuracao').value),
    slotMin: document.getElementById('svSlot').value ? Number(document.getElementById('svSlot').value) : undefined,
    comissaoPct: readNumber(document.getElementById('svComissao')),
    antecedenciaMinOnline: document.getElementById('svAntecedencia').value === '' ? null : Number(document.getElementById('svAntecedencia').value),
    cancelamentoPrazoMin: document.getElementById('svPrazo').value === '' ? null : Number(document.getElementById('svPrazo').value)
  };
  if (id) body.ativo = document.getElementById('svAtivo').checked;
  // Efeitos do modal são locais à abertura original; releitura canônica continua
  // necessária após uma gravação confirmada, mesmo quando outro serviço foi aberto.
  botao.disabled = true;
  clearModalError('svError');
  let gravado = false;
  try {
    await api(id ? `/servicos/${id}` : '/servicos', { method: id ? 'PATCH' : 'POST', body });
    gravado = true;
    if (!mesmaSessao()) return;
    const atualizado = await loadCatalog({ seguirAtual: true });
    if (!mesmaSessao()) return;
    if (!atualizado) throw new Error('Catálogo não confirmado.');
    renderServicosList();
    if (!modalAtual()) return;
    showBanner(id ? 'Serviço atualizado.' : 'Serviço criado.', 'ok');
    closeModal('modalServico');
  } catch (err) {
    if (!modalAtual()) return;
    if (gravado) {
      // A API já confirmou: não repetir a mesma mutação só porque a leitura falhou.
      showModalError('svError', 'Serviço salvo, mas catálogo não confirmado. Feche e reabra para conferir.');
      return;
    }
    showModalError('svError', err.message);
    const campo = err.details?.field === 'antecedenciaMinOnline' ? 'svAntecedencia'
      : err.details?.field === 'cancelamentoPrazoMin' ? 'svPrazo' : null;
    if (campo) {
      document.getElementById('svRegrasOnline').open = true;
      document.getElementById(campo).focus();
    }
  } finally {
    if (modalAtual() && !gravado) botao.disabled = false;
  }
}

/* ---------- Profissionais ---------- */
// Ficha e edição unificadas: uma única entrada por colaborador. Perfil (edição, ativo, foto),
// Serviços (vínculos e comissões), Escala e Acesso ficam nas abas da própria ficha.
function renderProfissionalRow(p) {
  const podeEditar = sessionPode('catalogo:editar');
  const servCount = (state.catalog.profissional_servicos || []).filter(l => l.profissional_id === p.id).length;
  const metaParts = [p.whatsapp || '', podeEditar ? (MODELO_COMISSAO_LABEL[p.modelo_comissao] || p.modelo_comissao) : '', servCount ? `${servCount} serviço(s)` : '', p.ativo === false ? 'inativo' : ''].filter(Boolean);
  return `<div class="cadastro-row${p.ativo === false ? ' inactive' : ''}" data-id="${p.id}">
    <div class="info cadastro-info-clicavel" data-action="ficha-profissional">
      <div class="nome">${escapeHtml(p.nome)}</div>
      <div class="meta">${escapeHtml(metaParts.join(' · '))}</div>
    </div>
    <div class="actions">
      <button data-action="ficha-profissional" aria-label="Abrir ficha de ${escapeHtml(p.nome)}">Abrir</button>
    </div>
  </div>`;
}

export function renderProfissionaisList() {
  const mostrarInativos = document.getElementById('chkProfissionaisInativos').checked;
  renderList('listProfissionais', state.catalog.profissionais.filter(p => mostrarInativos || p.ativo !== false), renderProfissionalRow);
}

function openProfissionalModal(prof) {
  document.getElementById('modalProfissionalTitulo').textContent = prof ? 'Editar profissional' : 'Novo profissional';
  document.getElementById('pfId').value = prof ? prof.id : '';
  document.getElementById('pfNome').value = prof ? prof.nome : '';
  document.getElementById('pfApelido').value = prof ? (prof.apelido || '') : '';
  document.getElementById('pfWhatsapp').value = prof ? (prof.whatsapp || '') : '';
  const modeloComissao = document.getElementById('pfModeloComissao');
  modeloComissao.value = prof ? prof.modelo_comissao : 'bruto_salao';
  modeloComissao.closest('.field').classList.toggle('hidden', !sessionPode('painel:financeiro'));
  document.getElementById('pfAceitaOnline').checked = prof ? prof.aceita_online !== false : true;
  document.getElementById('pfAtivoField').classList.toggle('hidden', !prof);
  document.getElementById('pfAtivo').checked = prof ? prof.ativo !== false : true;
  clearModalError('pfError');
  openModal('modalProfissional');
}

async function submitProfissionalForm() {
  const id = document.getElementById('pfId').value;
  const apelido = document.getElementById('pfApelido').value.trim();
  const body = {
    nome: document.getElementById('pfNome').value.trim(),
    apelido: apelido || (id ? null : undefined),
    whatsapp: document.getElementById('pfWhatsapp').value.trim() || undefined,
    modeloComissao: sessionPode('painel:financeiro') ? document.getElementById('pfModeloComissao').value : undefined,
    aceitaOnline: document.getElementById('pfAceitaOnline').checked
  };
  if (id) body.ativo = document.getElementById('pfAtivo').checked;
  const data = await submitCadastro(
    () => api(id ? `/profissionais/${id}` : '/profissionais', { method: id ? 'PATCH' : 'POST', body }),
    id ? 'Profissional atualizado.' : 'Profissional criado.',
    renderProfissionaisList,
    'pfError'
  );
  if (data) closeModal('modalProfissional');
  // Cadastro novo continua na ficha unificada: sem serviço vinculado o colaborador não aparece na agenda.
  if (data && !id && data.id) abrirFicha(m => m.openFichaProfissional(data.id, 'servicos'));
}

/* ---------- Vínculos & Overrides ---------- */
let vinculosProfissionalAtual = null;

function servicosVinculadosIds(profissionalId) {
  return (state.catalog.profissional_servicos || [])
    .filter(l => l.profissional_id === profissionalId)
    .map(l => l.servico_id);
}

function renderOverridesSection(profissional) {
  const linkedIds = servicosVinculadosIds(profissional.id);
  const section = document.getElementById('vinculosOverridesSection');
  if (!linkedIds.length) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');

  const overrides = profissional.overrides || {};
  const lista = document.getElementById('vinculosOverridesList');
  lista.innerHTML = linkedIds.map(servicoId => {
    const servico = state.catalog.servicos.find(s => s.id === servicoId);
    if (!servico) return '';
    const ov = overrides[servicoId] || {};
    const duracao = ov.duracao_min != null ? ov.duracao_min : '';
    return `<div class="card" style="margin-bottom:8px;background:var(--md-surface-variant);" data-servico-id="${servicoId}">
      <div style="font-weight:700;font-size:13px;margin-bottom:6px;">${escapeHtml(servico.nome)}</div>
      <div style="font-size:11px;color:var(--md-outline);margin-bottom:6px;">Padrão: ${centsToBRL(servico.valor_centavos)} · ${servico.duracao_min}min · <span data-comissao-servico="${escapeHtml(servicoId)}" data-comissao-tipo="padrao">Consultando comissão…</span></div>
      <div style="display:flex;gap:6px;margin-bottom:6px;">
        <input class="ov-valor" ${maskAttrs('currency', ov.valor_centavos, { unit: 'cents', optional: true })} style="flex:1;"/>
        <input type="number" min="5" max="480" step="1" class="ov-duracao" placeholder="min" value="${duracao}" style="flex:1;"/>
        <input class="ov-comissao" ${maskAttrs('percent', ov.comissao_pct, { optional: true })} style="flex:1;"/>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-primary" data-action="salvar-override" style="flex:1;padding:8px;">Salvar</button>
        <button class="btn btn-secondary" data-action="remover-override" style="flex:1;padding:8px;">Remover override</button>
      </div>
    </div>`;
  }).join('');
  const sessao = state.session;
  void preencherComissoesServicos(profissional.id, lista, () => state.session === sessao && vinculosProfissionalAtual?.id === profissional.id);
}

function openVinculosModal(profissional) {
  vinculosProfissionalAtual = profissional;
  document.getElementById('vinculosNomeProfissional').textContent = `Serviços de ${profissional.nome}`;
  clearModalError('vnError');

  const linkedIds = servicosVinculadosIds(profissional.id);
  document.getElementById('vinculosChecklist').innerHTML = state.catalog.servicos
    .filter(s => s.ativo !== false)
    .map(s => `<label class="checklist-row"><input type="checkbox" value="${s.id}" ${linkedIds.includes(s.id) ? 'checked' : ''}/> ${escapeHtml(s.nome)} (${centsToBRL(s.valor_centavos)})</label>`)
    .join('') || '<p class="empty-state">Cadastre serviços antes de configurar vínculos.</p>';

  renderOverridesSection(profissional);
  openModal('modalVinculos');
}

function refreshVinculosProfissionalAtual() {
  vinculosProfissionalAtual = state.catalog.profissionais.find(p => p.id === vinculosProfissionalAtual.id) || vinculosProfissionalAtual;
}

async function salvarVinculos() {
  const servicoIds = Array.from(document.querySelectorAll('#vinculosChecklist input[type=checkbox]:checked')).map(el => el.value);
  if (!servicoIds.length) {
    const ok = await confirmAction({
      title: 'Remover vínculos',
      message: 'Isso vai remover todos os serviços deste profissional.',
      confirmLabel: 'Remover vínculos',
      danger: true
    });
    if (!ok) return;
  }
  const body = servicoIds.length ? { servicoIds } : { servicoIds: [], confirmarSubstituicaoTotal: true };

  await submitCadastro(
    () => api(`/profissionais/${vinculosProfissionalAtual.id}/servicos`, { method: 'PUT', body }),
    'Vínculos atualizados.',
    () => {
      renderProfissionaisList();
      refreshVinculosProfissionalAtual();
      const linkedIds = servicosVinculadosIds(vinculosProfissionalAtual.id);
      document.querySelectorAll('#vinculosChecklist input[type=checkbox]').forEach(el => { el.checked = linkedIds.includes(el.value); });
      renderOverridesSection(vinculosProfissionalAtual);
    },
    'vnError'
  );
}

async function salvarOverride(servicoId, card) {
  const valorInput = readCents(card.querySelector('.ov-valor'));
  const duracaoInput = card.querySelector('.ov-duracao').value;
  const comissaoInput = readNumber(card.querySelector('.ov-comissao'));
  const body = {};
  if (valorInput !== null) body.valorCentavos = valorInput;
  if (duracaoInput !== '') body.duracaoMin = Number(duracaoInput);
  if (comissaoInput !== null) body.comissaoPct = comissaoInput;
  if (!Object.keys(body).length) { showModalError('vnError', 'Informe ao menos um campo de override.'); return; }

  await submitCadastro(
    () => api(`/profissionais/${vinculosProfissionalAtual.id}/servicos/${servicoId}/override`, { method: 'PATCH', body }),
    'Override salvo.',
    () => { refreshVinculosProfissionalAtual(); renderOverridesSection(vinculosProfissionalAtual); },
    'vnError'
  );
}

async function removerOverride(servicoId) {
  await submitCadastro(
    () => api(`/profissionais/${vinculosProfissionalAtual.id}/servicos/${servicoId}/override`, { method: 'PATCH', body: { remover: true } }),
    'Override removido.',
    () => { refreshVinculosProfissionalAtual(); renderOverridesSection(vinculosProfissionalAtual); },
    'vnError'
  );
}

/* ---------- Produtos ---------- */
function renderProdutoRow(p) {
  return `<div class="cadastro-row${p.ativo === false ? ' inactive' : ''}" data-id="${p.id}">
    <div class="info">
      <div class="nome">${escapeHtml(p.nome)}${p.sku ? '<span class="produto-sku">SKU: ' + escapeHtml(p.sku) + '</span>' : ''}</div>
      <div class="meta produto-valores"><span>${escapeHtml(centsToBRL(p.preco_venda_centavos))}</span><span>Estoque: ${escapeHtml(String(p.estoque_atual ?? 0))} · Mínimo: ${escapeHtml(String(p.estoque_minimo ?? 0))}</span></div>
    </div>
    <div class="actions">
      <button data-action="editar-produto">Editar</button>
      <button data-action="ajustar-estoque-produto">Estoque</button>
      <button data-action="toggle-produto" class="${p.ativo === false ? '' : 'danger'}">${p.ativo === false ? 'Reativar' : 'Desativar'}</button>
    </div>
  </div>`;
}

export function renderProdutosList() {
  const mostrarInativos = document.getElementById('chkProdutosInativos').checked;
  renderList('listProdutos', (state.catalog.produtos || []).filter(p => mostrarInativos || p.ativo !== false), renderProdutoRow);
}

function openProdutoModal(produto) {
  document.getElementById('modalProdutoTitulo').textContent = produto ? 'Editar produto' : 'Novo produto';
  document.getElementById('pdId').value = produto ? produto.id : '';
  document.getElementById('pdNome').value = produto ? produto.nome : '';
  document.getElementById('pdSku').value = produto ? (produto.sku || '') : '';
  document.getElementById('pdCategoria').value = produto ? (produto.categoria || '') : '';
  setMasked(document.getElementById('pdCusto'), produto ? produto.custo_centavos : null, 'cents');
  setMasked(document.getElementById('pdPreco'), produto ? produto.preco_venda_centavos : null, 'cents');
  document.getElementById('pdEstoqueInicialField').classList.toggle('hidden', !!produto);
  document.getElementById('pdEstoqueInicial').value = '0';
  document.getElementById('pdEstoqueMinimo').value = produto ? produto.estoque_minimo : '0';
  setMasked(document.getElementById('pdComissao'), produto ? produto.comissao_pct : null);
  document.getElementById('pdModeloComissao').value = produto ? produto.modelo_comissao : 'bruto_salao';
  document.getElementById('pdControlaEstoque').checked = produto ? produto.controla_estoque !== false : true;
  document.getElementById('pdAtivoField').classList.toggle('hidden', !produto);
  document.getElementById('pdAtivo').checked = produto ? produto.ativo !== false : true;
  clearModalError('pdError');
  openModal('modalProduto');
}

async function submitProdutoForm() {
  const id = document.getElementById('pdId').value;
  const bodyBase = {
    nome: document.getElementById('pdNome').value.trim(),
    sku: document.getElementById('pdSku').value.trim() || undefined,
    categoria: document.getElementById('pdCategoria').value.trim() || undefined,
    custoCentavos: readCents(document.getElementById('pdCusto')),
    precoVendaCentavos: readCents(document.getElementById('pdPreco')),
    estoqueMinimo: Number(document.getElementById('pdEstoqueMinimo').value || 0),
    comissaoPct: readNumber(document.getElementById('pdComissao')),
    modeloComissao: document.getElementById('pdModeloComissao').value,
    controlaEstoque: document.getElementById('pdControlaEstoque').checked
  };
  let data;
  if (id) {
    data = await submitCadastro(
      () => api(`/produtos/${id}`, { method: 'PATCH', body: { ...bodyBase, ativo: document.getElementById('pdAtivo').checked } }),
      'Produto atualizado.', renderProdutosList, 'pdError'
    );
  } else {
    data = await submitCadastro(
      () => api('/produtos', { method: 'POST', body: { ...bodyBase, estoqueInicial: Number(document.getElementById('pdEstoqueInicial').value || 0) } }),
      'Produto criado.', renderProdutosList, 'pdError'
    );
  }
  if (data) closeModal('modalProduto');
}

let ajusteEstoqueProdutoAtual = null;

function openAjusteEstoqueModal(produto) {
  ajusteEstoqueProdutoAtual = produto;
  document.getElementById('ajusteEstoqueProdutoNome').textContent = `${produto.nome} · estoque atual: ${produto.estoque_atual}`;
  document.getElementById('aeTipo').value = 'entrada';
  document.getElementById('aeQuantidade').value = '';
  resetMasked(document.getElementById('aeCusto'));
  document.getElementById('aeMotivo').value = '';
  clearModalError('aeError');
  openModal('modalAjusteEstoque');
}

async function submitAjusteEstoqueForm() {
  const body = {
    tipo: document.getElementById('aeTipo').value,
    quantidade: Number(document.getElementById('aeQuantidade').value),
    custoUnitarioCentavos: readCents(document.getElementById('aeCusto')) ?? undefined,
    motivo: document.getElementById('aeMotivo').value.trim() || undefined
  };
  const data = await submitCadastro(
    () => api(`/produtos/${ajusteEstoqueProdutoAtual.id}/estoque/ajuste`, { method: 'POST', body }),
    'Estoque ajustado.', renderProdutosList, 'aeError'
  );
  if (data) closeModal('modalAjusteEstoque');
}

/* ---------- Formas de Pagamento ---------- */
function renderFormaRow(f) {
  return `<div class="cadastro-row${f.ativo === false ? ' inactive' : ''}" data-code="${escapeHtml(f.code)}">
    <div class="info">
      <div class="nome">${f.icon ? escapeHtml(f.icon) + ' ' : ''}${escapeHtml(f.label)} <span style="color:var(--md-outline);font-weight:400;">(${escapeHtml(f.code)})</span></div>
      <div class="meta">Taxa ${f.taxa_pct}% + ${centsToBRL(f.taxa_fixa_centavos)} · ${f.dias_recebimento}d</div>
    </div>
    <div class="actions">
      <button data-action="editar-forma">Editar</button>
      <button data-action="toggle-forma" class="${f.ativo === false ? '' : 'danger'}">${f.ativo === false ? 'Reativar' : 'Desativar'}</button>
    </div>
  </div>`;
}

export function renderFormasList() {
  const mostrarInativas = document.getElementById('chkFormasInativas').checked;
  renderList('listFormas', (state.catalog.formas_pagamento || []).filter(f => mostrarInativas || f.ativo !== false), renderFormaRow);
}

function openFormaModal(forma) {
  document.getElementById('modalFormaTitulo').textContent = forma ? 'Editar forma de pagamento' : 'Nova forma de pagamento';
  document.getElementById('fmCode').value = forma ? forma.code : '';
  document.getElementById('fmCode').disabled = !!forma;
  document.getElementById('fmLabel').value = forma ? forma.label : '';
  document.getElementById('fmIcon').value = forma ? (forma.icon || '') : '';
  setMasked(document.getElementById('fmTaxaPct'), forma?.taxa_pct, 'number', { preservePrecision: true });
  setMasked(document.getElementById('fmTaxaFixa'), forma ? forma.taxa_fixa_centavos : null, 'cents');
  document.getElementById('fmDiasRecebimento').value = forma ? forma.dias_recebimento : '0';
  document.getElementById('fmAtivoField').classList.toggle('hidden', !forma);
  document.getElementById('fmAtivo').checked = forma ? forma.ativo !== false : true;
  document.getElementById('fmCalc').open = false;
  document.getElementById('fmCalcMsg').textContent = '';
  clearModalError('fmError');
  openModal('modalForma');
}

// Calculadora: o servidor devolve a taxa efetiva (MDR + antecipação pro rata) e a tela
// só preenche o campo "Taxa (%)". O que vale é o que for salvo na forma de pagamento.
async function calcularTaxaParcelado() {
  const msg = document.getElementById('fmCalcMsg');
  const mdr = readNumber(document.getElementById('fmCalcMdr'));
  const ant = readNumber(document.getElementById('fmCalcAnt')) ?? 0;
  const v = id => encodeURIComponent(document.getElementById(id).value.trim().replace(',', '.'));
  if (mdr === null) { msg.textContent = 'Informe a taxa da maquininha.'; return; }
  try {
    const r = await api(`/formas-pagamento/simular-taxa?mdrPct=${mdr}&antecipacaoMesPct=${ant}&parcelas=${v('fmCalcParcelas')}`);
    setMasked(document.getElementById('fmTaxaPct'), r.taxaEfetivaPct, 'number', { preservePrecision: true });
    msg.textContent = `${r.parcelas}x: taxa efetiva de ${String(r.taxaEfetivaPct).replace('.', ',')}% (antecipação ${String(r.antecipacaoPct).replace('.', ',')}%, prazo médio ${r.prazoMedioDias} dias). De cada R$ 100,00 sobram ${centsToBRL(r.liquidoPor100Centavos)}. É estimativa: confira com o extrato da maquininha.`;
  } catch (err) {
    msg.textContent = err.message;
  }
}

// Cartão parcelado em lote: a prévia e a gravação vêm do servidor. Mexer em qualquer
// campo depois da prévia desliga "Criar formas" até pedir a prévia de novo.
function corpoParcelados() {
  const num = id => readNumber(document.getElementById(id)) ?? undefined;
  const corpo = { mdrAte6Pct: num('pcMdr6'), antecipacaoMesPct: num('pcAnt') ?? 0, ateParcelas: Number(document.getElementById('pcAte').value) };
  const segunda = num('pcMdr12');
  if (segunda !== undefined) corpo.mdr7a12Pct = segunda;
  return corpo;
}

function abrirParcelados() {
  for (const id of ['pcMdr6', 'pcMdr12', 'pcAnt']) resetMasked(document.getElementById(id));
  document.getElementById('pcAte').value = '12';
  document.getElementById('pcPrevia').innerHTML = '';
  document.getElementById('btnPcGravar').disabled = true;
  clearModalError('pcError');
  openModal('modalParcelados');
}

async function previaParcelados() {
  clearModalError('pcError');
  document.getElementById('btnPcGravar').disabled = true;
  if (readNumber(document.getElementById('pcMdr6')) === null) { showModalError('pcError', 'Informe a taxa de 2x a 6x.'); return; }
  try {
    const r = await api('/formas-pagamento/parcelados', { method: 'POST', body: corpoParcelados() });
    const pct = v => String(v).replace('.', ',');
    const linhas = r.formas.map(f => [
      `<div class="row" data-parcelas="${f.parcelas}" data-taxa="${f.taxaPct}"><span>${escapeHtml(f.label)}`,
      f.jaExiste ? ` (já existe: ${pct(f.taxaAtualPct)}%)` : '',
      `</span><b>${pct(f.taxaPct)}% · sobram ${centsToBRL(f.liquidoPor100Centavos)} de R$ 100,00</b></div>`
    ].join(''));
    const existentes = r.formas.filter(f => f.jaExiste).length;
    document.getElementById('pcPrevia').innerHTML = linhas.join('') + `<p class="list-count-hint">${existentes ? `${existentes} forma(s) já existem: só a taxa e o prazo mudam. ` : ''}É estimativa: confira com o extrato da maquininha. Comandas já fechadas não mudam.</p>`;
    const botao = document.getElementById('btnPcGravar');
    botao.textContent = existentes === r.formas.length ? 'Atualizar taxas' : 'Criar formas';
    botao.disabled = false;
  } catch (err) {
    document.getElementById('pcPrevia').innerHTML = '';
    showModalError('pcError', err.message);
  }
}

async function gravarParcelados() {
  const botao = document.getElementById('btnPcGravar');
  botao.disabled = true;
  const data = await submitCadastro(
    () => api('/formas-pagamento/parcelados', { method: 'POST', body: { ...corpoParcelados(), gravar: true } }),
    'Formas de cartão parcelado gravadas.', renderFormasList, 'pcError'
  );
  if (data) closeModal('modalParcelados');
  else botao.disabled = false;
}

async function submitFormaForm() {
  const isEdit = document.getElementById('fmCode').disabled;
  const bodyBase = {
    label: document.getElementById('fmLabel').value.trim(),
    icon: document.getElementById('fmIcon').value.trim() || undefined,
    taxaPct: readNumber(document.getElementById('fmTaxaPct')),
    taxaFixaCentavos: readCents(document.getElementById('fmTaxaFixa')),
    diasRecebimento: Number(document.getElementById('fmDiasRecebimento').value || 0)
  };
  let data;
  if (isEdit) {
    const code = document.getElementById('fmCode').value.trim().toLowerCase();
    data = await submitCadastro(
      () => api(`/formas-pagamento/${code}`, { method: 'PATCH', body: { ...bodyBase, ativo: document.getElementById('fmAtivo').checked } }),
      'Forma de pagamento atualizada.', renderFormasList, 'fmError'
    );
  } else {
    const code = document.getElementById('fmCode').value.trim().toLowerCase();
    data = await submitCadastro(
      () => api('/formas-pagamento', { method: 'POST', body: { code, ...bodyBase } }),
      'Forma de pagamento criada.', renderFormasList, 'fmError'
    );
  }
  if (data) closeModal('modalForma');
}

/* ---------- Lista de espera (F4.4) ---------- */
const LISTA_ESPERA_STATUS_LABEL = { aguardando: 'Aguardando', contatado: 'Contatado', agendado: 'Agendado', cancelado: 'Cancelado' };

function findClienteById(id) {
  return (state.catalog.clientes || []).find(c => c.id === id);
}

function renderListaEsperaRow(item) {
  const cliente = findClienteById(item.cliente_id);
  const servico = state.catalog.servicos.find(s => s.id === item.servico_id);
  const profissional = state.catalog.profissionais.find(p => p.id === item.profissional_id);
  const statusLabel = LISTA_ESPERA_STATUS_LABEL[item.status] || item.status;
  const isOpen = item.status === 'aguardando' || item.status === 'contatado';

  const metaParts = [servico ? servico.nome : 'Serviço removido'];
  if (profissional) metaParts.push(profissional.nome);
  if (item.data_preferencia) metaParts.push('pref. ' + item.data_preferencia);
  if (item.faixa_inicio && item.faixa_fim) metaParts.push(String(item.faixa_inicio).slice(0, 5) + '–' + String(item.faixa_fim).slice(0, 5));
  metaParts.push(statusLabel);

  const whatsappBtn = cliente?.whatsapp
    ? `<a class="btn btn-secondary" style="width:auto;padding:6px 12px;text-decoration:none;text-align:center;" href="${escapeHtml(waLink(cliente.whatsapp, `Olá ${cliente.nome}! Abriu uma vaga para ${servico ? servico.nome : 'seu atendimento'}, tem interesse?`))}" target="_blank" rel="noopener">WhatsApp</a>`
    : '';

  const actionsHtml = isOpen ? `
    ${item.status === 'aguardando' ? '<button data-action="le-contatado">Marcar contatado</button>' : ''}
    <button data-action="le-agendado">Marcar agendado</button>
    <button data-action="le-cancelado" class="danger">Cancelar</button>
  ` : '';

  return `<div class="cadastro-row" data-id="${item.id}">
    <div class="info">
      <div class="nome">${escapeHtml(cliente ? cliente.nome : 'Cliente removido')}</div>
      <div class="meta">${escapeHtml(metaParts.join(' · '))}</div>
    </div>
    <div class="actions">${whatsappBtn}${actionsHtml}</div>
  </div>`;
}

// A lista só é pedida depois que Gestão → Lista de espera foi aberta (antes: no boot, a cada
// catálogo, para uma tela escondida). Aberta uma vez, segue atualizando como antes.
let listaEsperaAberta = false;
export async function renderListaEsperaList() {
  const container = document.getElementById('listListaEspera');
  if (!container || !listaEsperaAberta) return;
  // Lista de espera é da operação (admin, gestão, recepção): o profissional recebe 403.
  if (!sessionPode('espera:ver')) return;
  const mostrarTodas = document.getElementById('chkListaEsperaTodas')?.checked;
  try {
    const items = await getListaEspera();
    const filtered = mostrarTodas ? items : items.filter(i => i.status === 'aguardando' || i.status === 'contatado');
    renderList('listListaEspera', filtered, renderListaEsperaRow);
  } catch (err) {
    container.innerHTML = `<p class="empty-state">Erro ao carregar lista de espera: ${escapeHtml(err.message)}</p>`;
  }
}

export function openListaEsperaModal() {
  document.getElementById('leDataPreferencia').value = '';
  document.getElementById('leObservacoes').value = '';
  document.getElementById('leFaixaInicio').value = '';
  document.getElementById('leFaixaFim').value = '';
  state.fuzzyLeCliente?.clear();
  state.fuzzyLeServico?.clear();
  state.fuzzyLeProfissional?.clear();
  clearModalError('leError');
  openModal('modalListaEspera');
}

async function submitListaEsperaForm() {
  const clienteId = state.fuzzyLeCliente?.getValue();
  const servicoId = state.fuzzyLeServico?.getValue();
  const profissionalId = state.fuzzyLeProfissional?.getValue();
  if (!clienteId || !servicoId) {
    showModalError('leError', 'Selecione cliente e serviço.');
    return;
  }
  const fi = document.getElementById('leFaixaInicio').value;
  const ff = document.getElementById('leFaixaFim').value;
  if (Boolean(fi) !== Boolean(ff)) { showModalError('leError', 'Faixa de horário: preencha o início e o fim, ou deixe os dois vazios.'); return; }
  if (fi && ff && fi >= ff) { showModalError('leError', 'Faixa de horário: o fim deve ser depois do início.'); return; }
  const body = {
    clienteId,
    servicoId,
    ...(fi && ff ? { faixaInicio: fi, faixaFim: ff } : {}),
    profissionalId: profissionalId || undefined,
    dataPreferencia: document.getElementById('leDataPreferencia').value || undefined,
    observacoes: document.getElementById('leObservacoes').value.trim() || undefined
  };
  const data = await submitCadastro(
    () => createListaEspera(body),
    'Adicionado à lista de espera.',
    renderListaEsperaList,
    'leError'
  );
  if (data) closeModal('modalListaEspera');
}

async function updateListaEsperaStatus(id, status) {
  try {
    await updateListaEspera(id, { status });
    showBanner('Status atualizado.', 'ok');
    await renderListaEsperaList();
  } catch (err) {
    showBanner(err.message, 'error');
  }
}

// Fichas (60 KB) sob demanda (Onda 2): o módulo desce na primeira ficha aberta, daqui ou do Painel, e
// recebe sempre os mesmos callbacks das listas de Cadastros.
async function carregarFichas() {
  const fichas = await import('./fichas.js');
  fichas.initFichas({
    atualizarClientes: renderClientesList,
    editarVinculos: openVinculosModal,
    atualizarProfissionais: renderProfissionaisList
  });
  return fichas;
}

export function abrirFicha(abrir) {
  return abrirSobDemanda(carregarFichas, abrir);
}

export function initCadastros() {
  /* Clientes */
  document.getElementById('chkClientesInativos').addEventListener('change', renderClientesList);
  document.getElementById('chkClientesAniversarioMes')?.addEventListener('change', renderClientesList);
  document.getElementById('buscaClientes').addEventListener('input', renderClientesList);
  document.getElementById('btnNovoCliente').addEventListener('click', () => openClienteModal(null));
  document.getElementById('btnCancelarCliente').addEventListener('click', () => closeModal('modalCliente'));
  document.getElementById('btnSalvarCliente').addEventListener('click', submitClienteForm);
  document.getElementById('listClientes').addEventListener('click', (ev) => {
    const alvo = ev.target.closest('[data-action]');
    if (!alvo) return;
    const row = alvo.closest('[data-id]');
    const cliente = row && (state.catalog.clientes || []).find(c => c.id === row.dataset.id);
    if (!cliente) return;
    if (alvo.dataset.action === 'ficha-cliente') abrirFicha(m => m.openFichaCliente(cliente.id));
  });

  /* Serviços */
  document.getElementById('chkServicosInativos').addEventListener('change', renderServicosList);
  document.getElementById('btnNovoServico').addEventListener('click', () => openServicoModal(null));
  document.getElementById('btnCancelarServico').addEventListener('click', () => closeModal('modalServico'));
  document.getElementById('btnSalvarServico').addEventListener('click', submitServicoForm);
  for (const id of ['svAntecedencia', 'svPrazo']) document.getElementById(id).addEventListener('change', atualizarResumoRegrasServico);
  document.getElementById('listServicos').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const servico = state.catalog.servicos.find(s => s.id === btn.closest('[data-id]').dataset.id);
    if (!servico) return;
    if (btn.dataset.action === 'editar-servico') openServicoModal(servico);
    if (btn.dataset.action === 'toggle-servico') toggleAtivo('/servicos', servico.id, servico.ativo !== false, renderServicosList);
  });

  /* Profissionais */
  document.getElementById('chkProfissionaisInativos').addEventListener('change', renderProfissionaisList);
  document.getElementById('btnNovoProfissional').addEventListener('click', () => openProfissionalModal(null));
  document.getElementById('btnCancelarProfissional').addEventListener('click', () => closeModal('modalProfissional'));
  document.getElementById('btnSalvarProfissional').addEventListener('click', submitProfissionalForm);
  document.getElementById('listProfissionais').addEventListener('click', (ev) => {
    const alvo = ev.target.closest('[data-action]');
    if (!alvo) return;
    const row = alvo.closest('[data-id]');
    const profissional = row && state.catalog.profissionais.find(p => p.id === row.dataset.id);
    if (!profissional) return;
    if (alvo.dataset.action === 'ficha-profissional') abrirFicha(m => m.openFichaProfissional(profissional.id));
  });


  /* Vínculos & Overrides */
  document.getElementById('btnSalvarVinculos').addEventListener('click', salvarVinculos);
  document.getElementById('btnFecharVinculos').addEventListener('click', () => closeModal('modalVinculos'));
  document.getElementById('vinculosOverridesList').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const card = btn.closest('[data-servico-id]');
    const servicoId = card.dataset.servicoId;
    if (btn.dataset.action === 'salvar-override') salvarOverride(servicoId, card);
    if (btn.dataset.action === 'remover-override') removerOverride(servicoId);
  });

  /* Produtos */
  document.getElementById('chkProdutosInativos').addEventListener('change', renderProdutosList);
  document.getElementById('btnNovoProduto').addEventListener('click', () => openProdutoModal(null));
  document.getElementById('btnCancelarProduto').addEventListener('click', () => closeModal('modalProduto'));
  document.getElementById('btnSalvarProduto').addEventListener('click', submitProdutoForm);
  document.getElementById('listProdutos').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const produto = (state.catalog.produtos || []).find(p => p.id === btn.closest('[data-id]').dataset.id);
    if (!produto) return;
    if (btn.dataset.action === 'editar-produto') openProdutoModal(produto);
    if (btn.dataset.action === 'ajustar-estoque-produto') openAjusteEstoqueModal(produto);
    if (btn.dataset.action === 'toggle-produto') toggleAtivo('/produtos', produto.id, produto.ativo !== false, renderProdutosList);
  });
  document.getElementById('btnCancelarAjusteEstoque').addEventListener('click', () => closeModal('modalAjusteEstoque'));
  document.getElementById('btnSalvarAjusteEstoque').addEventListener('click', submitAjusteEstoqueForm);

  /* Formas de pagamento */
  document.getElementById('chkFormasInativas').addEventListener('change', renderFormasList);
  document.getElementById('btnNovaForma').addEventListener('click', () => openFormaModal(null));
  document.getElementById('btnCancelarForma').addEventListener('click', () => closeModal('modalForma'));
  document.getElementById('btnSalvarForma').addEventListener('click', submitFormaForm);
  document.getElementById('btnFmCalc').addEventListener('click', calcularTaxaParcelado);
  document.getElementById('btnParcelados').addEventListener('click', abrirParcelados);
  document.getElementById('btnPcPrevia').addEventListener('click', previaParcelados);
  document.getElementById('btnPcGravar').addEventListener('click', gravarParcelados);
  document.getElementById('btnPcCancelar').addEventListener('click', () => closeModal('modalParcelados'));
  for (const id of ['pcMdr6', 'pcMdr12', 'pcAnt', 'pcAte']) {
    document.getElementById(id).addEventListener('input', () => { document.getElementById('btnPcGravar').disabled = true; });
  }
  document.getElementById('listFormas').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const forma = (state.catalog.formas_pagamento || []).find(f => f.code === btn.closest('[data-code]').dataset.code);
    if (!forma) return;
    if (btn.dataset.action === 'editar-forma') openFormaModal(forma);
    if (btn.dataset.action === 'toggle-forma') toggleAtivo('/formas-pagamento', forma.code, forma.ativo !== false, renderFormasList);
  });

  /* Lista de espera */
  document.querySelector('.subtab-btn[data-subtab="espera"]')?.addEventListener('click', () => {
    if (listaEsperaAberta) return;
    listaEsperaAberta = true;
    renderListaEsperaList();
  });
  document.getElementById('chkListaEsperaTodas').addEventListener('change', renderListaEsperaList);
  document.getElementById('btnNovaListaEspera').addEventListener('click', openListaEsperaModal);
  document.getElementById('btnCancelarListaEspera').addEventListener('click', () => closeModal('modalListaEspera'));
  document.getElementById('btnSalvarListaEspera').addEventListener('click', submitListaEsperaForm);
  document.getElementById('listListaEspera').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.closest('[data-id]').dataset.id;
    if (btn.dataset.action === 'le-contatado') updateListaEsperaStatus(id, 'contatado');
    if (btn.dataset.action === 'le-agendado') updateListaEsperaStatus(id, 'agendado');
    if (btn.dataset.action === 'le-cancelado') updateListaEsperaStatus(id, 'cancelado');
  });

  stateBus.addEventListener('catalog:updated', () => {
    renderClientesList();
    renderServicosList();
    renderProfissionaisList();
    renderProdutosList();
    renderFormasList();
    renderListaEsperaList();
  });
}
