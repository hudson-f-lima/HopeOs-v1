import { unmaskToCents } from '../components/number-mask.js';
import { api, getSession, onAuthContextChanged, getInsightsAttach } from '../api.js';
import { showToast } from './toast.js';
import { criarRegistroDeFechamentos, dadosDoFechamento, transacionar } from '../checkout-pending.js';
import { criarRegistroDeRascunhos, novoRascunho } from '../checkout-rascunho.js';
import { sessionIdentity } from '../auth-storage.js';
import { state, stateBus, sessionPode, podeFecharAtendimento, findAgendaItemById } from '../state.js';
import {
  centsToBRL,
  escapeHtml,
  genIdempotencyKey,
  clearBanner,
  showBanner,
  formatDDMM
} from '../utils.js';
import {
  atualizarCarteiraCliente as _atualizarCarteiraCliente,
  atualizarPreviewDelta as _atualizarPreviewDelta,
  carteiraDigitada as _carteiraDigitada,
  dividirComCarteira as _dividirComCarteira,
  carteiraDoFechamento as _carteiraDoFechamento,
  exibirResultadoEcossistema as _exibirResultadoEcossistema,
  resetarEcossistemaCheckout as _resetarEcossistemaCheckout,
  isOfflineCheckoutBlocked as _isOfflineCheckoutBlocked,
  syncOfflineBanner as _syncOfflineBanner,
  lerExtrasDoRascunho as _lerExtrasDoRascunho,
  restaurarExtrasDoRascunho as _restaurarExtrasDoRascunho,
  relerContaRecusada as _relerContaRecusada
} from './contasOnda05.js';
import { avisoDeCaixaFechado, oferecerAbertura } from './gaveta.js';

const atualizarCarteiraCliente = (...a) => (typeof _atualizarCarteiraCliente === 'function' ? _atualizarCarteiraCliente(...a) : undefined);
const atualizarPreviewDelta = (...a) => (typeof _atualizarPreviewDelta === 'function' ? _atualizarPreviewDelta(...a) : undefined);
const carteiraDigitada = () => (typeof _carteiraDigitada === 'function' ? _carteiraDigitada() : null);
const dividirComCarteira = total => (typeof _dividirComCarteira === 'function' ? _dividirComCarteira(total) : { dinheiroCentavos: total, trocoCentavos: 0 });
const carteiraDoFechamento = (...a) => (typeof _carteiraDoFechamento === 'function' ? _carteiraDoFechamento(...a) : null);
const exibirResultadoEcossistema = (...a) => (typeof _exibirResultadoEcossistema === 'function' ? _exibirResultadoEcossistema(...a) : undefined);
const resetarEcossistemaCheckout = (...a) => (typeof _resetarEcossistemaCheckout === 'function' ? _resetarEcossistemaCheckout(...a) : undefined);
const isOfflineCheckoutBlocked = () => (typeof _isOfflineCheckoutBlocked === 'function' ? _isOfflineCheckoutBlocked() : false);
const lerExtrasDoRascunho = () => (typeof _lerExtrasDoRascunho === 'function' ? _lerExtrasDoRascunho() : {});
const restaurarExtrasDoRascunho = (...a) => (typeof _restaurarExtrasDoRascunho === 'function' ? _restaurarExtrasDoRascunho(...a) : undefined);
const relerContaRecusada = err => (typeof _relerContaRecusada === 'function' ? _relerContaRecusada(err) : undefined);
const syncOfflineBanner = () => (typeof _syncOfflineBanner === 'function' ? _syncOfflineBanner() : undefined);

export function getVisibleCartItems() {
  const tab = state.checkoutTab;
  return tab === 'servicos' ? state.cart.servicos : state.cart.produtos;
}

// A última linha do pagamento dividido é calculada. Nas demais, o valor vem da máscara RTL (R$ 20,50).
function valorDaLinha(v) {
  return Math.max(0, unmaskToCents(v ?? ''));
}

function totalParaDividir() {
  if (totalConfirmado?.base === chaveDoTotal()) return totalConfirmado.centavos;
  let itens = state.comandaItens;
  try { itens = [...state.comandaItens, ...camposQueContam()]; } catch (_) { /* campo incompleto: conta só a lista */ }
  return itens.reduce((t, item) => t + precoDoItem(item), 0) + (state.tip || 0);
}

function buildSplitPayments(totalCentavos) {
  if (state.splits.length < 2) throw new Error('Para dividir, use pelo menos duas formas de pagamento.');

  const outras = state.splits.slice(0, -1);
  const last = state.splits[state.splits.length - 1];

  let somaOutras = 0;
  const payments = outras.map((split, idx) => {
    if (!split.method) throw new Error(`Selecione a forma de pagamento na linha ${idx + 1}.`);
    const valorCentavos = valorDaLinha(split.amount);
    if (valorCentavos <= 0) throw new Error(`Informe um valor maior que zero na linha ${idx + 1}.`);
    somaOutras += valorCentavos;
    return { formaCode: split.method, valorCentavos };
  });

  if (!last.method) throw new Error('Selecione a forma de pagamento na última linha.');
  const restanteCentavos = totalCentavos - somaOutras;
  if (restanteCentavos <= 0) throw new Error('A soma das formas de pagamento já cobre o total. Ajuste os valores.');
  payments.push({ formaCode: last.method, valorCentavos: restanteCentavos });

  return payments;
}

const MAX_ITENS = 50;
const fechamentos = criarRegistroDeFechamentos();
let fechamentoEmCurso = false;
let pendenciaExibida = null;
let reparoDaAgenda = null;
let resumoExibido = null;
let totalConfirmado = null;
let revisaoRascunho = 0;
let pedidoDeSimulacao = 0;
// Cobertura do plano consultada assim que cliente e itens mudam (antes era só no Simular e o
// total mudava depois de o operador já ter conferido — teste de 13/12/2026).
let pedidoDeCobertura = 0;
let coberturaChave = null;
let coberturaPendente = false;
// Chave da última consulta que respondeu: sem ela, não se sabe se o plano cobre.
let coberturaSabida = null;
// Cobertura dos itens ainda nos campos (agendamento único abre com o serviço nos campos).
let coberturaDosCampos = null;
let clienteDoRascunho = null;
let agendamentoDoRascunho = null;
let identificacaoAgenda = null; // evento do servidor: autorização de trocar/desfazer só a própria identificação
let identificandoAgenda = null;
// Item que a agenda pôs na lista ao abrir: é o alvo de "Substituir serviço da agenda".
let itemDaAgenda = null;
// Profissional com que os preços das opções e atalhos de serviço foram escritos.
let profissionalDosPrecos = null;
let agendamentosGrupoDisponiveis = [];
let servicoEmDuvida = false; // serviço no campo que ninguém disse se troca o da agenda ou se soma
let rascunhoInicial = null;
// Comanda em andamento guardada no aparelho. Só grava depois de tentar recuperar a anterior.
const rascunhos = criarRegistroDeRascunhos(transacionar);
// `envio` acompanha a própria comanda: o desfecho de outra nunca apaga a lembrança de que esta já foi enviada.
let comandaGuardada = novoRascunho();
let recuperacaoPedida = false;
let guardarAtivo = false;
let guardarAgendado = false;
let textoGuardado = 'null';
let filaDoRascunho = Promise.resolve();
let falhaAvisada = false;
// A tela confere o total sozinha (comandaTela.js). Depois de um erro ou recusa, só de novo quando a comanda
// mudar ou a pessoa tocar em "Conferir": senão o aviso sumiria e o erro se repetiria.
let conferindo = false;
let conferenciaParada = null;
state.comandaItens = state.comandaItens || [];
state.agendamentoIdsParaCheckout = state.agendamentoIdsParaCheckout || [];

const STATUS_AGRUPAVEIS = ['agendado', 'confirmado', 'aguardando', 'em_atendimento'];
function agendamentosAbertosDoClienteNoDia(clienteId, dia) {
  if (!clienteId || !dia) return [];
  const lista = (state.weekAgenda && Array.isArray(state.weekAgenda[dia]) ? state.weekAgenda[dia] : [])
    .filter(a => a && a.id && a.cliente_id === clienteId && STATUS_AGRUPAVEIS.includes(a.status) && podeFecharAtendimento(state.session, a));
  return lista.slice().sort((a, b) => String(a.horario || '').localeCompare(String(b.horario || '')) || String(a.id).localeCompare(String(b.id)));
}

function selecaoDeItem() {
  return [
    state.fuzzyServico?.getValue(), state.fuzzyProduto?.getValue(),
    state.fuzzyProfissional?.getValue(), document.getElementById('coProdutoQtd')?.value || '1'
  ];
}

function chaveDoTotal() {
  return JSON.stringify([
    state.agendamentoIdParaCheckout || null,
    (state.agendamentoIdsParaCheckout || []).length > 1 ? state.agendamentoIdsParaCheckout : null,
    state.fuzzyCliente?.getValue(),
    state.comandaItens.map(i => [i.tipo, i.servicoId, i.produtoId, i.quantidade, i.profissionalId, i.semPlano, i.assinaturaId, ...(i.ajustePreco ? [precoAjustado(i)] : [])]),
    selecaoDeItem(), state.tip || 0
  ]);
}

function chaveDoRascunho() {
  return JSON.stringify([
    chaveDoTotal(), state.fuzzyForma?.getValue(), Boolean(state.splitEnabled),
    (state.splits || []).map(({ method, amount }) => [method, amount]), carteiraDigitada()
  ]);
}

function versaoDoRascunho() {
  return revisaoRascunho + ':' + chaveDoRascunho();
}

function temDadosDoRascunho() {
  return Boolean(clienteDoRascunho || state.agendamentoIdParaCheckout ||
    state.fuzzyCliente?.getValue() || state.comandaItens?.length || state.tip ||
    (state.fuzzyForma?.getValue() || formaPadrao()) !== formaPadrao() || state.splitEnabled || selecaoDeItem().slice(0, 3).some(Boolean) || faltaConfirmarRecebido());
}

// O pagamento já vem em cartão de crédito, para ninguém fechar em outra forma por impulso.
export function formaPadrao() {
  return (state.catalog.formas_pagamento || []).find(f => f.code === 'credito' && f.ativo !== false)?.code || null;
}

export function temRascunhoCheckout() {
  return Boolean(pendenciaExibida || temDadosDoRascunho());
}

// Preço de tabela do serviço com o profissional, na mesma ordem do backend (override, catálogo).
function valorDeTabela(servicoId, profissionalId) {
  const servico = state.catalog.servicos.find(s => s.id === servicoId);
  let overrides = state.catalog.profissionais.find(p => p.id === profissionalId)?.overrides;
  if (typeof overrides === 'string') {
    try { overrides = JSON.parse(overrides); } catch (_) { overrides = null; }
  }
  const override = overrides?.[servicoId];
  return override?.valor_centavos ?? override?.valorCentavos ?? servico?.valor_centavos ?? servico?.valorCentavos;
}

// Para exibir antes de escolher. null = não dá para afirmar: sem valor, ou sem profissional quando
// algum deles cobra diferente.
function precoDoServico(servicoId, profissionalId) {
  const valor = valorDeTabela(servicoId, profissionalId);
  if (valor === undefined || valor === null || !Number.isFinite(Number(valor))) return null;
  if (!profissionalId && state.catalog.profissionais.some(p => p.ativo !== false && Number(valorDeTabela(servicoId, p.id)) !== Number(valor))) return null;
  return Math.round(Number(valor));
}

const textoDoPreco = centavos => centavos === null ? 'A confirmar' : centsToBRL(centavos);
export const rotuloDePreco = (servicoId, profissionalId) => textoDoPreco(precoDoServico(servicoId, profissionalId));

export function rotuloDeServico(servico) {
  // Texto puro: o FuzzyField escapa ao montar as opções.
  return servico.nome + ' (' + textoDoPreco(precoDoServico(servico.id, state.fuzzyProfissional?.getValue())) + ')';
}

// Só quando muda quem pode fazer o próximo item: reescreve opções, campo e atalhos com o catálogo já carregado.
function sincronizarPrecos() {
  const pessoas = JSON.stringify([state.fuzzyProfissional?.getValue() || null, ...(state.comandaItens || []).map(i => (i.tipo === 'servico' && i.profissionalId) || null)]);
  if (pessoas === profissionalDosPrecos) return;
  profissionalDosPrecos = pessoas;
  const campo = state.fuzzyServico;
  if (campo) {
    campo.searchLabels = null;
    if (campo.getValue()) campo.setValue(campo.getValue());
  }
  renderAtalhos();
}

// Preço combinado ou cortesia (D-150). A tela guarda a escolha; quem calcula e confere a permissão é o servidor.
const precoAjustado = ({ ajustePreco }) => (ajustePreco.tipo === 'cortesia' ? 0 : ajustePreco.valorCentavos);
const nomeDoAjuste = item => (!item.ajustePreco ? '' : item.ajustePreco.tipo === 'cortesia' ? 'cortesia' : 'preço combinado');
// null: produto, item no plano ou preço que ainda depende de quem fez.
export const tabelaDoItem = item => (item.tipo !== 'servico' || item.assinaturaId ? null : precoDoServico(item.servicoId, item.profissionalId));
export const precoAtual = item => (item.ajustePreco ? precoAjustado(item) : tabelaDoItem(item));

// Serviço sem quem fez, quando o preço depende da pessoa: não há valor a mostrar.
const precoIncerto = item => item.tipo === 'servico' && !item.profissionalId && !item.assinaturaId && !item.ajustePreco && precoDoServico(item.servicoId, null) === null;

function precoDoItem(item) {
  // Plano de assinatura: valor estimado pela consulta de cobertura; o servidor confirma no resumo.
  if (item.assinaturaId && Number.isFinite(item.precoPlanoCentavos)) return item.precoPlanoCentavos;
  if (item.ajustePreco) return precoAjustado(item);
  if (item.tipo === 'servico') return Math.round(Number(valorDeTabela(item.servicoId, item.profissionalId) ?? 0)) || 0;
  return ((state.catalog.produtos || []).find(p => p.id === item.produtoId) || {}).preco_venda_centavos * item.quantidade || 0;
}
function rotuloDoItem(item) {
  // Texto puro: quem monta o HTML passa por escapeHtml (renderComandaItens).
  const nomeDe = (lista, id) => ((lista || []).find(x => x.id === id) || {}).nome;
  const prof = nomeDe(state.catalog.profissionais, item.profissionalId);
  if (item.tipo === 'servico') return [nomeDe(state.catalog.servicos, item.servicoId) || 'Serviço', prof || '⚠ sem profissional', nomeDoAjuste(item), item.planoTexto].filter(Boolean).join(' · ');
  return [String(item.quantidade) + '× ' + (nomeDe(state.catalog.produtos, item.produtoId) || 'Produto'), prof || 'sem vendedor'].join(' · ');
}

const horaDe = ag => (ag?.horario ? String(ag.horario).slice(0, 5) : '');
// Dois itens com o mesmo serviço e a mesma pessoa: a hora diz qual é qual.
function horaParaDistinguir(item) {
  const igual = item._agendamentoId && state.comandaItens.some(i => i !== item && i.tipo === 'servico' && i.servicoId === item.servicoId && i.profissionalId === item.profissionalId);
  return igual ? horaDe(agendamentosGrupoDisponiveis.find(a => a.id === item._agendamentoId)) : '';
}

// As duas linhas do item na tela. Texto puro: quem monta o HTML escapa.
export function textosDoItem(item) {
  const nomeDe = (lista, id) => (lista || []).find(x => x.id === id)?.nome;
  const quem = nomeDe(state.catalog.profissionais, item.profissionalId);
  if (item.tipo === 'servico') {
    return { titulo: nomeDe(state.catalog.servicos, item.servicoId) || 'Serviço', falta: !quem, apoio: [quem || 'Falta quem fez', horaParaDistinguir(item), nomeDoAjuste(item), item.planoTexto].filter(Boolean).join(' · ') };
  }
  return { titulo: (nomeDe(state.catalog.produtos, item.produtoId) || 'Produto') + (item.quantidade > 1 ? ' × ' + item.quantidade : ''), falta: false, apoio: quem ? 'Vendido por ' + quem : 'Produto' };
}

function validarSelecoesDigitadas() {
  const campos = [
    ['coCliente', state.fuzzyCliente, 'o cliente'],
    ['coServico', state.fuzzyServico, 'o serviço'],
    ['coProduto', state.fuzzyProduto, 'o produto'],
    ['coProfissional', state.fuzzyProfissional, 'o profissional']
  ];
  for (const [id, campo, rotulo] of campos) {
    if (document.getElementById(id).value?.trim() && !campo.getValue()) {
      throw new Error('Selecione ' + rotulo + ' da lista ou limpe o campo.');
    }
  }
}

// Lê os campos de escolha. exigir=true: reclama se não houver nada escolhido.
// Hotfix H: serviço vindo da agenda sem profissional entra na comanda marcado (antes era descartado
// em silêncio) e a simulação/fechamento só seguem depois que alguém atribuir quem atendeu.
const MSG_ITEM_SEM_PROFISSIONAL = 'Há serviço sem profissional na comanda. Toque no item e escolha quem atendeu.';
function servicosSemProfissional() {
  return state.comandaItens.filter(i => i.tipo === 'servico' && !i.profissionalId).length;
}
function marcarProfissionalObrigatorio(ligado) {
  const campo = document.getElementById('coProfissional');
  if (!campo) return;
  if (ligado) campo.setAttribute?.('aria-invalid', 'true'); else campo.removeAttribute?.('aria-invalid');
  campo.closest?.('.field')?.classList?.toggle('co-campo-obrigatorio', ligado);
}

// Atendimento único: o item já está na lista e o campo "Profissional" vale para o próximo item. Se o
// operador troca o campo e não há próximo item, a intenção era corrigir quem atendeu: não seguir calado.
const MSG_PROFISSIONAL_DIVERGENTE = 'Confirme quem fez o serviço da agenda: toque no item e escolha a pessoa.';
function profissionalDivergeDaAgenda() {
  const ag = agendamentoDoRascunho;
  const [item, ...resto] = state.comandaItens;
  const campo = state.fuzzyProfissional.getValue();
  return Boolean(ag && !agendamentosGrupoDisponiveis.length && item && !resto.length && item.tipo === 'servico' &&
    item.servicoId === ag.servico_id && campo && campo !== ag.profissional_id && campo !== item.profissionalId);
}

// Com um serviço escolhido no campo e o item da agenda na lista, nada entra sozinho: o operador diz
// se ele substitui o da agenda ou se soma.
const MSG_ESCOLHA_PENDENTE = 'Decida se o serviço escolhido troca o da agenda ou soma antes de conferir.';
function escolhaPendente() {
  return itemDaAgenda && state.comandaItens.includes(itemDaAgenda) && state.fuzzyServico?.getValue() ? itemDaAgenda : null;
}
// Comanda guardada com a escolha em aberto: a dúvida continua mesmo se o item da agenda sair da lista.
const escolhaEmAberto = () => Boolean(state.fuzzyServico?.getValue() && (servicoEmDuvida || escolhaPendente()));

// O que os campos somam à lista agora (sem o serviço ainda não decidido).
function camposQueContam() {
  const itens = itensDosCamposComCobertura(false);
  return escolhaEmAberto() ? itens.filter(i => i.tipo !== 'servico') : itens;
}

function itensDosCampos(exigir) {
  const servicoId = state.fuzzyServico.getValue();
  const produtoId = state.fuzzyProduto.getValue();
  const profissionalId = state.fuzzyProfissional.getValue();
  const itens = [];
  if (servicoId) {
    if (!profissionalId) throw new Error('Selecione o profissional do serviço.');
    itens.push({ tipo: 'servico', servicoId, profissionalId });
  }
  if (produtoId) {
    const quantidade = Number(document.getElementById('coProdutoQtd').value || 1);
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > 99) throw new Error('Quantidade do produto deve ser um número inteiro de 1 a 99.');
    itens.push({ tipo: 'produto', produtoId, quantidade, profissionalId: profissionalId || undefined });
  }
  if (exigir && !itens.length) throw new Error('Escolha um serviço ou um produto.');
  return itens;
}

function limparCamposDeItem({ manterProfissional = false } = {}) {
  state.fuzzyServico?.setValue(null);
  state.fuzzyProduto?.setValue(null);
  if (!manterProfissional) state.fuzzyProfissional?.setValue(null);
  document.getElementById('coProdutoQtd').value = '1';
}

export function renderComandaItens() {
  const bloco = document.getElementById('coItens');
  if (!bloco) return;
  const itens = state.comandaItens;
  if (itens.length && !state.splitEnabled && !state.fuzzyForma?.getValue() && formaPadrao()) {
    state.fuzzyForma.setValue(formaPadrao());
    renderFormaChips();
  }
  bloco.classList.toggle('hidden', !itens.length);
  document.getElementById('coItensLista').innerHTML = itens.map((item, i) => {
    const { titulo, apoio, falta } = textosDoItem(item);
    const tabela = item.ajustePreco ? tabelaDoItem(item) : null;
    const antes = tabela === null ? '' : `<s>${centsToBRL(tabela)}</s> `;
    return `
      <button type="button" class="co-item" data-item="${i}" data-tipo="${escapeHtml(item.tipo)}" aria-haspopup="dialog">
        <span class="co-item-desc"><b>${escapeHtml(titulo)}</b><small${falta ? ' class="co-item-falta"' : ''}>${escapeHtml(apoio)}</small></span>
        <strong class="co-item-valor">${precoIncerto(item) ? 'A confirmar' : antes + (item.ajustePreco?.tipo === 'cortesia' ? 'Cortesia' : centsToBRL(precoDoItem(item)))}</strong>
        <svg class="co-lapis" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 013 3L8 18.5z"/><path d="M14 6.5l3 3"/></svg>
      </button>`;
  }).join('');
  const subtotal = itens.reduce((t, item) => t + precoDoItem(item), 0);
  const el = document.getElementById('coItensSubtotal');
  el.dataset.subtotal = String(subtotal);
  renderBarraViva();
}

function renderBarraViva() {
  const valorEl = document.getElementById('coTotalVivo');
  const metaEl = document.getElementById('coTotalMeta');
  const pendenteEl = document.getElementById('coCampoPendenteAviso');
  sincronizarPrecos();
  sincronizarCobertura();
  guardarRascunho();
  let nosCampos = [];
  try { nosCampos = itensDosCamposComCobertura(false); } catch (_) { nosCampos = []; }
  const escolha = renderAcoesDeServico(nosCampos);
  if (!valorEl || !metaEl) return;
  if (coberturaPendente) {
    valorEl.textContent = 'calculando…';
    metaEl.textContent = 'Consultando o plano do cliente…';
    if (pendenteEl) pendenteEl.classList.add('hidden');
    avisarTela();
    return;
  }
  let camposPendentes = [];
  try { camposPendentes = camposQueContam(); } catch (_) { camposPendentes = []; }
  const total = totalParaDividir();
  const todosItens = [...state.comandaItens, ...camposPendentes];
  const agora = emDinheiro(total) + dividirComCarteira(total).trocoCentavos;
  valorEl.textContent = state.comandaItens.some(precoIncerto) ? 'A confirmar' : centsToBRL(agora);
  // O número grande é o que entra agora. Se não for o total da comanda, o rótulo diz qual é o total.
  const parcial = agora !== total && !state.comandaItens.some(precoIncerto);
  if (parcial && (resumoAtual() || (!escolha && !camposPendentes.length))) {
    metaEl.textContent = 'Recebe agora · total ' + centsToBRL(total);
  } else if (resumoAtual()) {
    const taxa = state.currentPreview?.totals?.taxaTotalCentavos;
    metaEl.textContent = taxa > 0 ? 'Conferido · taxa ' + centsToBRL(taxa) : 'Total conferido';
  } else if (semCobranca(total, todosItens) && !agora) {
    metaEl.textContent = soCortesia(total, todosItens) ? 'Cortesia' : 'Coberto pelo plano';
  } else if (escolha) {
    metaEl.textContent = 'Escolha: substituir ou adicionar';
  } else if (state.comandaItens.length && camposPendentes.length) {
    metaEl.textContent = `${state.comandaItens.length} na lista + ${camposPendentes.length} nos campos`;
  } else if (todosItens.length) {
    metaEl.textContent = `Total · ${todosItens.length} ${todosItens.length === 1 ? 'item' : 'itens'}`;
  } else {
    metaEl.textContent = 'Total estimado';
  }
  if (pendenteEl) {
    // Plano do serviço ainda nos campos (agendamento): aparece desde a abertura da comanda.
    const planoDosCampos = camposPendentes.map(i => i.planoTexto).filter(Boolean).join(' · ');
    const mostrarPendente = Boolean(escolha) || (state.comandaItens.length > 0 && camposPendentes.length > 0) || Boolean(planoDosCampos);
    pendenteEl.classList.toggle('hidden', !mostrarPendente);
    pendenteEl.textContent = !mostrarPendente ? ''
      : escolha ? escolha + (planoDosCampos ? ` ${planoDosCampos}` : '')
      : planoDosCampos ? `${planoDosCampos} — entra na comanda ao adicionar ou simular`
        : `+${camposPendentes.length} nos campos entra ao simular`;
  }
  atualizarPreviewDelta(total);
  avisarTela();
}

const avisarTela = () => stateBus.dispatchEvent(new Event('comanda:tela'));

// Alguém informou um valor e a comanda mudou: não fecha até a pessoa dizer quanto entrou, também quando o plano
// ou o crédito zeram a conta. O dinheiro informado não some sem resposta.
const faltaConfirmarRecebido = () => Boolean(carteiraDigitada()?.aConfirmar);

// O que a tela precisa para se desenhar (comandaTela.js). Só leitura: as contas são as mesmas do fechamento.
export function situacaoDaComanda() {
  const total = totalParaDividir();
  const { dinheiroCentavos, trocoCentavos, fiadoCentavos, resgateCentavos } = dividirComCarteira(total);
  const conferido = Boolean(resumoAtual());
  const planoAviso = document.getElementById('coPlanoAviso');
  return {
    total, resgate: resgateCentavos, fiado: fiadoCentavos, troco: trocoCentavos, agora: dinheiroCentavos + trocoCentavos,
    semCobranca: semCobranca(total, state.comandaItens), cortesia: soCortesia(total, state.comandaItens),
    incerto: state.comandaItens.some(precoIncerto), recebidoAConfirmar: faltaConfirmarRecebido(),
    conferido, taxa: conferido ? state.currentPreview?.totals?.taxaTotalCentavos || 0 : 0,
    ocupada: conferindo || coberturaPendente || fechamentoEmCurso || Boolean(identificandoAgenda), fechando: fechamentoEmCurso, pendente: Boolean(pendenciaExibida),
    // Erro, recusa ou preço do plano que mudou: a pessoa confere com um toque.
    parada: conferenciaParada === versaoDoRascunho() || (!planoAviso.classList.contains('hidden') && planoAviso.textContent === AVISO_COBERTURA_MUDOU)
  };
}

const ORDEM_FORMAS_RAPIDAS = ['credito', 'debito', 'pix', 'dinheiro'];

function renderFormaChips() {
  const box = document.getElementById('coFormaChips');
  if (!box) return;
  const formas = (state.catalog.formas_pagamento || []).filter(f => f.ativo !== false);
  if (!formas.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  const ordenadas = formas.slice().sort((a, b) => {
    const ia = ORDEM_FORMAS_RAPIDAS.indexOf(String(a.code || '').toLowerCase());
    const ib = ORDEM_FORMAS_RAPIDAS.indexOf(String(b.code || '').toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return 0;
  });
  const atual = state.splitEnabled ? '' : state.fuzzyForma?.getValue() || '';
  box.innerHTML = ordenadas.map(f => {
    const ativo = atual === f.code;
    return `<button type="button" class="co-opcao" data-forma-chip="${escapeHtml(f.code)}" aria-pressed="${ativo ? 'true' : 'false'}">${escapeHtml(f.label)}</button>`;
  }).join('');
  box.classList.remove('hidden');
}

// Botões "Substituir" e "Adicionar item", cada um com o preço que vai valer. Devolve a explicação.
function renderAcoesDeServico(nosCampos) {
  const trocar = document.getElementById('btnSubstituirServico');
  const somar = document.getElementById('btnAddItem');
  const alvo = escolhaPendente();
  trocar?.classList.toggle('hidden', !alvo);
  if (!alvo) {
    if (somar) somar.textContent = '+ Adicionar à comanda';
    return '';
  }
  const novo = state.fuzzyServico.getValue();
  const profissional = state.fuzzyProfissional.getValue();
  const nome = id => state.catalog.servicos.find(s => s.id === id)?.nome || 'Serviço';
  const quem = id => state.catalog.profissionais.find(p => p.id === id)?.nome;
  const noCampo = nosCampos.find(i => i.tipo === 'servico');
  // Com plano, o valor de tabela não é o que se cobra: só a consulta de cobertura sabe.
  const comPlano = Boolean(alvo.assinaturaId || noCampo?.assinaturaId);
  if (trocar) trocar.textContent = `Substituir ${nome(alvo.servicoId)} · ${textoDoPreco(comPlano ? null : precoDoServico(novo, alvo.profissionalId))}`;
  if (somar) somar.textContent = `+ Adicionar item · ${textoDoPreco(noCampo?.assinaturaId ? precoDoItem(noCampo) : precoDoServico(novo, profissional))}`;
  // Texto puro: vai para textContent.
  return 'Substituir: ' + nome(novo) + ' com ' + (quem(alvo.profissionalId) || 'o mesmo profissional') + ' no lugar de ' + nome(alvo.servicoId) +
    '. Adicionar: soma com ' + (quem(profissional) || 'o profissional que você escolher') + '.';
}

// O preço combinado não acompanha outro serviço nem outro cliente. O total muda, então a tela diz.
function voltarATabela(itens, motivo) {
  const ajustados = itens.filter(i => i.ajustePreco);
  ajustados.forEach(i => delete i.ajustePreco);
  if (ajustados.length) showBanner(`O preço combinado ou a cortesia voltou à tabela, porque ${motivo}. Confira o total.`, 'error');
}

// O item continua o mesmo (agendamento e profissional); só o serviço muda.
function substituirServico() {
  clearBanner();
  const alvo = escolhaPendente();
  if (!alvo) return;
  alvo.servicoId = state.fuzzyServico.getValue();
  delete alvo.semPlano; // a recusa do plano era do serviço que saiu
  voltarATabela([alvo], 'o serviço mudou'); // e o preço combinado também
  limparCobertura(alvo);
  state.fuzzyServico.setValue(null);
  hideAttachSuggestion();
  renderComandaItens();
  invalidatePreview();
}

function adicionarItem() {
  clearBanner();
  try {
    validarSelecoesDigitadas();
    const novos = itensDosCamposComCobertura(true);
    if (state.comandaItens.length + novos.length > MAX_ITENS) throw new Error(`Uma comanda aceita até ${MAX_ITENS} itens.`);
    state.comandaItens.push(...novos);
    // O profissional continua no campo para o próximo item (teste de 13/12/2026).
    limparCamposDeItem({ manterProfissional: true });
    renderComandaItens();
    invalidatePreview();
  } catch (err) {
    showBanner(err.message, 'error');
  }
}

// ---- Atalhos "Mais vendidos": um toque põe o item na comanda ----
let maisVendidos = { servicos: [], produtos: [] };
let versaoDosAtalhos = 0;
let atalhosProntos = false;
let consultaDosAtalhos = null;

function renderAtalhos() {
  const bloco = document.getElementById('coAtalhos');
  if (!bloco) return;
  const doCatalogo = (lista, ids) => ids.map(id => (lista || []).find(x => x.id === id && x.ativo !== false)).filter(Boolean);
  const servicos = doCatalogo(state.catalog.servicos, maisVendidos.servicos);
  const produtos = doCatalogo(state.catalog.produtos, maisVendidos.produtos);
  const botao = (tipo, x, preco) => [
    `<button type="button" class="co-atalho" data-atalho="${tipo}" data-id="${escapeHtml(x.id)}">`,
    `<span>${escapeHtml(x.nome)}</span><small>${preco}</small></button>`
  ].join('');
  // Três atalhos: com "Outro item", a grade fecha em duas linhas.
  const naTela = servicos.slice(0, produtos.length ? 2 : 3);
  const lista = document.getElementById('coAtalhosLista');
  const emFoco = document.activeElement?.dataset?.atalho ? document.activeElement.dataset.id : null;
  lista.innerHTML = naTela.map(x => botao('servico', x, textoDoPreco(precoDoServico(x.id, quemFaria(x.id)))))
    .concat(produtos.slice(0, 3 - naTela.length).map(x => botao('produto', x, centsToBRL(x.preco_venda_centavos || 0)))).join('');
  if (emFoco) [...lista.querySelectorAll('[data-atalho]')].find(b => b.dataset.id === emFoco)?.focus({ preventScroll: true });
  bloco.classList.toggle('hidden', !(servicos.length + produtos.length));
}

function carregarAtalhos() {
  if (atalhosProntos || consultaDosAtalhos || !sessionPode('comanda:fechar')) return;
  const versao = versaoDosAtalhos;
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  consultaDosAtalhos = api('/checkout/mais-vendidos').then(resultado => {
    if (versao !== versaoDosAtalhos || !mesmoContexto(sessao, identidade)) return;
    maisVendidos = resultado;
    atalhosProntos = true;
    renderAtalhos();
  }).catch(() => {
    // A comanda segue disponível. A próxima abertura pode tentar de novo.
  }).finally(() => {
    if (versao === versaoDosAtalhos) consultaDosAtalhos = null;
  });
}

// Quem faz o serviço, pelo cadastro da equipe (o servidor recusa os outros). Empresa sem nenhum vínculo
// cadastrado: todos os ativos, como na agenda e no fechamento.
export function quemFaz(servicoIds) {
  const vinculos = state.catalog.profissional_servicos || [];
  return (state.catalog.profissionais || []).filter(p => p.ativo !== false &&
    (!vinculos.length || servicoIds.every(id => vinculos.some(v => v.profissional_id === p.id && v.servico_id === id))));
}

// Quem já está na comanda e faz este serviço. Sem ninguém, a tela pergunta: comissão não se adivinha.
export function quemFaria(servicoId) {
  const aptos = quemFaz([servicoId]).map(p => p.id);
  return [state.fuzzyProfissional?.getValue(), ...(state.comandaItens || []).map(i => i.tipo === 'servico' && i.profissionalId)]
    .find(id => id && aptos.includes(id)) || null;
}

// Um toque põe o item na comanda. Devolve a posição dele, ou -1 se não entrou.
export function adicionarNaComanda(tipo, id) {
  clearBanner();
  const quem = tipo === 'servico' ? quemFaria(id) : state.fuzzyProfissional.getValue() || undefined;
  const igual = tipo === 'produto' ? state.comandaItens.findIndex(i => i.produtoId === id && (i.profissionalId || undefined) === quem && i.quantidade < 99) : -1;
  if (igual >= 0) state.comandaItens[igual].quantidade++;
  else {
    if (state.comandaItens.length + 1 > MAX_ITENS) { showBanner(`Uma comanda aceita até ${MAX_ITENS} itens.`, 'error'); return -1; }
    state.comandaItens.push(tipo === 'servico' ? { tipo, servicoId: id, profissionalId: quem } : { tipo, produtoId: id, quantidade: 1, profissionalId: quem });
  }
  mudouItens();
  if (tipo === 'servico') onServicoSelected(id);
  return igual >= 0 ? igual : state.comandaItens.length - 1;
}

function mudouItens() {
  renderComandaItens();
  invalidatePreview();
}

// Troca quem fez (ou quem vendeu) nos itens indicados. O próximo item já entra com a mesma pessoa.
export function trocarProfissional(indices, profissionalId) {
  for (const i of indices) {
    const item = state.comandaItens[i];
    // Mesma pessoa: nada mudou, e a cobertura do plano já consultada continua valendo.
    if (!item || (item.tipo === 'servico' && !profissionalId) || (item.profissionalId || '') === (profissionalId || '')) continue;
    item.profissionalId = profissionalId || undefined;
    if (item.ajustePreco && precoAjustado(item) === tabelaDoItem(item)) delete item.ajustePreco; // é a tabela desta pessoa
    limparCobertura(item);
  }
  if (profissionalId) state.fuzzyProfissional.setValue(profissionalId);
  mudouItens();
}

// O horário da agenda e quem atendeu continuam; só o serviço muda. Quem não faz o novo serviço sai, e a tela
// pergunta: passar sozinho para outra pessoa mudaria a comissão.
export function trocarServico(indice, servicoId) {
  const item = state.comandaItens[indice];
  if (item?.tipo !== 'servico' || item.servicoId === servicoId) return;
  item.servicoId = servicoId;
  if (!quemFaz([servicoId]).some(p => p.id === item.profissionalId)) item.profissionalId = null;
  delete item.semPlano; // a recusa do plano era do serviço que saiu
  voltarATabela([item], 'o serviço mudou'); // e o preço combinado também
  limparCobertura(item);
  mudouItens();
}

// 'consultando' ou 'indisponivel' enquanto não se sabe se o plano do cliente cobre este item; senão, null.
// Combinar um preço dispensa o plano: antes da resposta, isso aconteceria sem ninguém escolher.
export function planoSemResposta(item) {
  if (item.tipo !== 'servico' || item.semPlano || item.ajustePreco || !item.profissionalId || !state.fuzzyCliente?.getValue() || !sessionPode('assinatura:ver')) return null;
  if (coberturaSabida === chaveDaCobertura()) return null;
  return coberturaPendente || conferindo ? 'consultando' : 'indisponivel';
}

// O preço combinado é o que o serviço custa, e não o que o cliente entregou. Zero é cortesia; null volta à tabela.
export function mudarPreco(indice, centavos) {
  const item = state.comandaItens[indice];
  if (item?.tipo !== 'servico' || item.assinaturaId || (centavos !== null && (!Number.isSafeInteger(centavos) || centavos < 0))) return;
  if (centavos !== null && planoSemResposta(item)) return;
  if (centavos === null || centavos === tabelaDoItem(item)) delete item.ajustePreco;
  else item.ajustePreco = centavos ? { tipo: 'combinado', valorCentavos: centavos } : { tipo: 'cortesia' };
  limparCobertura(item); // o serviço usa o plano ou um preço combinado, nunca os dois
  mudouItens();
}

export function mudarQuantidade(indice, quantidade) {
  const item = state.comandaItens[indice];
  if (item?.tipo !== 'produto' || !Number.isInteger(quantidade) || quantidade < 1 || quantidade > 99) return;
  item.quantidade = quantidade;
  mudouItens();
}

export function dispensarPlano(indice) {
  const item = state.comandaItens[indice];
  if (!item) return;
  item.semPlano = true;
  limparCobertura(item);
  mudouItens();
}

// Serviço que ainda estava só nos campos (horário sem profissional, comanda guardada por versão anterior):
// vira item na abertura, para o que se cobra estar sempre à vista.
function trazerCamposParaLista() {
  const [servicoId, produtoId, profissionalId, quantidade] = selecaoDeItem();
  if (!servicoId && !produtoId) return;
  servicoEmDuvida = escolhaEmAberto();
  if (servicoEmDuvida && !produtoId) return;
  const intacta = rascunhoInicial !== null && chaveDoRascunho() === rascunhoInicial;
  if (servicoId && !servicoEmDuvida) state.comandaItens.push({ tipo: 'servico', servicoId, profissionalId: profissionalId || null });
  if (produtoId) state.comandaItens.push({ tipo: 'produto', produtoId, quantidade: Math.min(99, Math.max(1, Math.trunc(Number(quantidade)) || 1)), profissionalId: profissionalId || undefined });
  if (intacta && servicoId) itemDaAgenda = state.comandaItens[0];
  limparCamposDeItem({ manterProfissional: true });
  if (servicoEmDuvida) state.fuzzyServico.setValue(servicoId);
  renderComandaItens();
  if (intacta) rascunhoInicial = chaveDoRascunho();
}

// A escolha em aberto, para a tela perguntar: qual serviço e em qual item ele entraria (-1: o da agenda já saiu).
export function escolhaDeServico() {
  return escolhaEmAberto() ? { servicoId: state.fuzzyServico.getValue(), indice: state.comandaItens.indexOf(escolhaPendente()) } : null;
}

export function encerrarEscolha() {
  servicoEmDuvida = false;
  state.fuzzyServico.setValue(null);
  alinharProfissionalDaAgenda();
  mudouItens();
}

// Quem faria o próximo item saiu junto com ele: não é dúvida sobre quem fez o da agenda.
function alinharProfissionalDaAgenda() {
  if (profissionalDivergeDaAgenda()) state.fuzzyProfissional.setValue(state.comandaItens[0].profissionalId);
}

export function removerItem(indice) {
  servicoEmDuvida = escolhaEmAberto(); // tirar o item da agenda não responde se o outro entra
  const [removido] = state.comandaItens.splice(indice, 1);
  if (removido?._agendamentoId) acertarHorarios(); // o horário sai com o item e segue aberto na agenda
  alinharProfissionalDaAgenda();
  renderComandaItens();
  invalidatePreview();
}

// Cobertura do plano de assinatura (D-043): para cada serviço da comanda com cliente escolhido,
// consulta o servidor e marca o plano quando ele cobre (ou cobra só uma parte). Conta os usos da
// própria comanda para o limite do ciclo. É só estimativa para a tela: o servidor recalcula tudo
// no resumo e no fechamento.
function limparCobertura(item) {
  delete item.assinaturaId;
  delete item.precoPlanoCentavos;
  item.planoTexto = item.semPlano ? 'sem o plano' : undefined;
}

const COBERTURA_INDISPONIVEL = 'Não foi possível consultar a cobertura do plano. Tente conferir de novo.';

async function atualizarCobertura(itens, clienteId, agendamentoId, continua) {
  const usadosNaComanda = new Map();
  const ag = agendamentoId ? findAgendaItemById(agendamentoId) || agendamentoDoRascunho : null;
  const agora = new Date();
  for (const item of itens) {
    if (item.tipo !== 'servico') continue;
    limparCobertura(item);
    if (!clienteId || item.semPlano || item.ajustePreco || !item.profissionalId || !sessionPode('assinatura:ver')) continue;
    // Comanda vinda de um agendamento: estima pelo dia e hora dele (o servidor faz o mesmo).
    const q = new URLSearchParams({ clienteId, servicoId: item.servicoId, profissionalId: item.profissionalId,
      data: ag && ag.data ? String(ag.data).slice(0, 10) : agora.toLocaleDateString('en-CA'),
      horario: ag && ag.horario ? String(ag.horario).slice(0, 5) : agora.toTimeString().slice(0, 5) });
    let cob;
    try { cob = await api('/assinaturas/cobertura?' + q.toString()); }
    catch (err) { throw new Error(COBERTURA_INDISPONIVEL, { cause: err }); }
    if (!continua()) return;
    if (!cob || !Object.hasOwn(cob, 'melhor')) throw new Error(COBERTURA_INDISPONIVEL);
    const m = cob.melhor;
    if (!m) continue;
    const chave = m.assinaturaId + ':' + item.servicoId;
    const ja = usadosNaComanda.get(chave) || 0;
    const limite = m.usoDoCiclo && m.usoDoCiclo.limite;
    const esgotou = limite !== null && limite !== undefined && m.consomeUso && (m.usoDoCiclo.usados + ja) >= limite;
    const aplica = !esgotou && (m.situacaoUso === 'coberto' || (m.situacaoUso === 'fora_da_regra' && m.cobrarCentavos < m.precoTabelaCentavos) || (m.situacaoUso === 'fora_da_regra' && m.coberto));
    if (aplica) {
      item.assinaturaId = m.assinaturaId;
      item.precoPlanoCentavos = m.cobrarCentavos;
      if (m.consomeUso) usadosNaComanda.set(chave, ja + 1);
      item.planoTexto = 'Plano ' + m.planoNome + ': ' + (m.situacaoUso === 'coberto'
        ? 'coberto' + (limite ? ' (' + (m.usoDoCiclo.usados + ja + 1) + ' de ' + limite + ')' : '')
        : 'fora da regra, ' + centsToBRL(m.cobrarCentavos) + (m.consomeUso ? ', gasta 1 uso' : '') +
          // O porquê (dia, horário, profissional ou intervalo) vem do servidor; sem ele a tela parecia erro.
          (m.motivos && m.motivos[0] ? ' — ' + m.motivos[0].texto : ''));
    } else {
      const motivo = esgotou ? 'limite do ciclo atingido' : ((m.motivos && m.motivos[0] && m.motivos[0].texto) || 'não cobre');
      item.planoTexto = 'Plano ' + m.planoNome + ': ' + motivo;
    }
  }
}

const CAMPOS_DA_COBERTURA = ['assinaturaId', 'precoPlanoCentavos', 'planoTexto'];
const AVISO_COBERTURA_MUDOU = 'Valores do plano atualizados. Confira a comanda antes de fechar.';

// O que decide a cobertura: cliente, vínculo com a agenda e os serviços (com profissional e a
// escolha "Não usar o plano"). O resultado da consulta não entra na chave.
function camposSemErro() {
  try { return itensDosCampos(false); } catch (_) { return []; }
}

// Lista e campos entram na mesma ordem em que o Simular os junta: adicionar o item dos campos
// à lista não muda a chave nem refaz a consulta.
function chaveDaCobertura() {
  return JSON.stringify([
    state.fuzzyCliente?.getValue() || null, state.agendamentoIdParaCheckout || null,
    [...(state.comandaItens || []), ...camposSemErro()]
      .map(i => i.tipo === 'servico' ? [i.servicoId, i.profissionalId || null, Boolean(i.semPlano || i.ajustePreco)] : i.tipo)
  ]);
}

function itensDosCamposComCobertura(exigir) {
  const itens = itensDosCampos(exigir);
  if (coberturaDosCampos && coberturaDosCampos.chave === chaveDaCobertura() && coberturaDosCampos.itens.length === itens.length) {
    copiarCobertura(itens, coberturaDosCampos.itens);
  }
  return itens;
}

function coberturaMudou(antes, depois) {
  return antes.length !== depois.length || antes.some((item, i) =>
    (item.assinaturaId || null) !== (depois[i].assinaturaId || null) ||
    (item.assinaturaId ? item.precoPlanoCentavos : null) !== (depois[i].assinaturaId ? depois[i].precoPlanoCentavos : null));
}

function copiarCobertura(destino, origem) {
  destino.forEach((item, i) => {
    for (const campo of CAMPOS_DA_COBERTURA) {
      if (origem[i][campo] === undefined) delete item[campo];
      else item[campo] = origem[i][campo];
    }
  });
}

function avisarPlano(texto) {
  const aviso = document.getElementById('coPlanoAviso');
  if (!aviso) return;
  aviso.textContent = texto;
  aviso.classList.remove('hidden');
}

// Consulta a cobertura em segundo plano. Enquanto ela não volta, o total aparece como
// "calculando…" e Simular/Fechar ficam desabilitados. Se o resultado chega e muda valores,
// a simulação exibida é invalidada com aviso: nunca troca o total por baixo do operador.
function sincronizarCobertura() {
  if (identificandoAgenda || !Array.isArray(state.comandaItens)) return;
  const chave = chaveDaCobertura();
  if (chave === coberturaChave) return;
  coberturaChave = chave;
  const pedido = ++pedidoDeCobertura;
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  const continua = () => pedido === pedidoDeCobertura && chaveDaCobertura() === chave && mesmoContexto(sessao, identidade);
  const itens = [...state.comandaItens, ...camposSemErro()].map(item => ({ ...item }));
  const clienteId = state.fuzzyCliente?.getValue() || null;
  const consulta = clienteId && sessionPode('assinatura:ver') && itens.some(i => i.tipo === 'servico' && i.profissionalId && !i.semPlano && !i.ajustePreco);
  coberturaDosCampos = null;
  if (!consulta) {
    // Nada a consultar: resolve na hora, sem "calculando…".
    coberturaPendente = false;
    const mudou = state.comandaItens.some(i => i.assinaturaId);
    state.comandaItens.forEach(i => { if (i.tipo === 'servico') limparCobertura(i); });
    if (mudou) { invalidatePreview(); renderComandaItens(); }
    return;
  }
  coberturaPendente = true;
  coberturaSabida = null;
  queueMicrotask(updateSubmitButtonState);
  atualizarCobertura(itens, clienteId, state.agendamentoIdParaCheckout, continua).then(() => {
    if (!continua()) return;
    coberturaSabida = chave;
    // Conta agora, não na partida: um item pode ter ido dos campos para a lista durante a consulta.
    // A chave igual garante os mesmos serviços na mesma ordem.
    const naLista = state.comandaItens.length;
    const daLista = itens.slice(0, naLista);
    const dosCampos = itens.slice(naLista);
    const mudou = coberturaMudou(state.comandaItens, daLista) || dosCampos.some(i => i.assinaturaId);
    const tinhaResumo = Boolean(resumoAtual());
    // A cobertura do plano muda a chave do rascunho sem o operador ter mexido em nada.
    const intacto = rascunhoInicial !== null && chaveDoRascunho() === rascunhoInicial;
    copiarCobertura(state.comandaItens, daLista);
    if (intacto) rascunhoInicial = chaveDoRascunho();
    coberturaDosCampos = { chave, itens: dosCampos };
    if (mudou) {
      invalidatePreview();
      if (tinhaResumo) avisarPlano(AVISO_COBERTURA_MUDOU);
    }
  }).catch(err => {
    if (!continua()) return;
    // Sem a consulta, a comanda segue sem plano; o Simular tenta de novo.
    state.comandaItens.forEach(limparCobertura);
    coberturaChave = null;
    avisarPlano(err.message === COBERTURA_INDISPONIVEL ? err.message : COBERTURA_INDISPONIVEL);
  }).finally(() => {
    if (pedido !== pedidoDeCobertura) return;
    coberturaPendente = false;
    if (coberturaChave === null) coberturaChave = chaveDaCobertura();
    renderComandaItens();
    updateSubmitButtonState();
  });
}

// Quanto entra agora para pagar a comanda: o total menos o crédito usado e o que ficou fiado (D-146).
const emDinheiro = totalCentavos => dividirComCarteira(totalCentavos).dinheiroCentavos;

// `payments` leva só dinheiro de verdade; crédito, fiado e troco vão em `carteira`, no mesmo pedido.
function pagamentosDoRascunho(totalCentavos, itens) {
  // Tudo no plano ou em cortesia (total R$ 0): fecha sem forma de pagamento.
  if (semCobranca(totalCentavos, itens)) return { payments: [], carteira: carteiraDoFechamento(totalCentavos, formaDoTroco()) };
  const carteira = carteiraDoFechamento(totalCentavos, formaDoTroco());
  const dinheiro = emDinheiro(totalCentavos);
  if (carteira && !dinheiro) return { payments: [], carteira };
  if (state.splitEnabled) return { payments: buildSplitPayments(dinheiro), carteira };
  const formaCode = state.fuzzyForma.getValue();
  if (!formaCode) throw new Error('Selecione uma forma de pagamento.');
  return { payments: [{ formaCode, valorCentavos: dinheiro }], carteira };
}

// O troco fica na forma em que entrou. Dividido: dinheiro, se houver, senão a última linha.
function formaDoTroco() {
  if (!state.splitEnabled) return state.fuzzyForma.getValue() || null;
  const formas = state.splits.map(split => split.method).filter(Boolean);
  return formas.includes('dinheiro') ? 'dinheiro' : formas.at(-1) || null;
}

function semCobranca(totalCentavos, itens) {
  return totalCentavos === 0 && itens.some(i => i.assinaturaId || i.ajustePreco?.tipo === 'cortesia');
}
const soCortesia = (totalCentavos, itens) => semCobranca(totalCentavos, itens) && !itens.some(i => i.assinaturaId);

function buildPayload() {
  const itens = state.comandaItens;
  const ids = Array.isArray(state.agendamentoIdsParaCheckout) ? state.agendamentoIdsParaCheckout.filter(Boolean) : [];
  return dadosDoFechamento({
    clienteId: state.fuzzyCliente.getValue() || null,
    idempotencyKey: genIdempotencyKey(),
    itens,
    ...pagamentosDoRascunho(totalParaDividir(), itens),
    gorjetaCentavos: state.tip || 0,
    agendamentoId: state.agendamentoIdParaCheckout || undefined,
    ...(ids.length > 1 ? { agendamentoIds: ids } : {})
  });
}

// Aviso no balcão: quanto a forma escolhida custa ao salão nesta comanda e qual seria a
// mais barata. Os valores vêm do preview do servidor (mesma conta do fechamento).
function renderTaxaAviso(preview, payload) {
  const aviso = document.getElementById('coTaxaAviso');
  if (!aviso) return;
  const lista = Array.isArray(preview.comparativoFormas) ? preview.comparativoFormas : [];
  const pagamentos = payload.payments || [];
  aviso.classList.add('hidden');
  aviso.innerHTML = '';
  // Pagamento dividido: a taxa total já aparece no resumo; não há uma forma única para comparar.
  if (pagamentos.length !== 1 || !lista.length) return;
  const escolhida = lista.find(f => f.formaCode === pagamentos[0].formaCode);
  if (!escolhida) return;
  const barata = lista[0];
  aviso.dataset.taxa = String(escolhida.taxaCentavos);
  if (escolhida.taxaCentavos <= 0) {
    aviso.innerHTML = '<span>Esta forma não tem taxa para o salão.</span>';
  } else {
    const economia = escolhida.taxaCentavos - barata.taxaCentavos;
    const texto = [`<span>Esta forma custa <b>${centsToBRL(escolhida.taxaCentavos)}</b> de taxa ao salão (ficam ${centsToBRL(escolhida.liquidoCentavos)}).`];
    if (economia > 0) texto.push(` Com ${escapeHtml(barata.label)} a taxa seria ${centsToBRL(barata.taxaCentavos)}: <b>${centsToBRL(economia)} a menos</b>.`);
    texto.push('</span>');
    if (economia > 0) texto.push(`<button type="button" id="btnTrocarForma" data-forma="${escapeHtml(barata.formaCode)}">Trocar para ${escapeHtml(barata.label)}</button>`);
    aviso.innerHTML = texto.join('');
  }
  aviso.classList.remove('hidden');
}

function renderPlanoAviso(preview) {
  const aviso = document.getElementById('coPlanoAviso');
  if (!aviso) return;
  const lista = Array.isArray(preview.assinaturas) ? preview.assinaturas : [];
  aviso.classList.toggle('hidden', !lista.length);
  aviso.textContent = lista.map(a => 'Plano ' + a.planoNome + ': ' + (a.aplicada
    ? (a.situacao === 'coberto' ? 'coberto' : 'fora da regra') + ', cobra ' + centsToBRL(a.cobrarCentavos) + ' de ' + centsToBRL(a.precoTabelaCentavos) + (a.consomeUso ? ', gasta 1 uso' : '') +
      (a.situacao !== 'coberto' && a.motivos && a.motivos[0] ? ' (' + a.motivos[0].texto + ')' : '')
    : 'não aplicado (' + (a.motivos?.[0]?.texto || a.situacao) + '), cobra o valor cheio') + (a.aviso ? ' — ' + a.aviso : '')).join(' · ');
}

function renderIntencao(preview, payload) {
  const cliente = state.catalog.clientes?.find(c => c.id === payload.clienteId);
  document.getElementById('pvCliente').textContent = cliente?.nome || (payload.clienteId ? 'Cliente selecionado' : 'Sem cliente');
  document.getElementById('pvItens').textContent = payload.itens.map((item, i) => {
    const valor = preview.itens?.[i]?.valorLiquidoCentavos;
    return Number.isFinite(valor) ? rotuloDoItem(item) + ' · ' + centsToBRL(valor) : rotuloDoItem(item);
  }).join(' | ');
  const formas = payload.payments.map((p, i) => {
    const label = preview.payments?.[i]?.label || state.catalog.formas_pagamento?.find(f => f.code === p.formaCode)?.label;
    return (label || p.formaCode) + ' · ' + centsToBRL(p.valorCentavos);
  }).concat(partesDaCarteira(payload.carteira));
  document.getElementById('pvFormas').textContent = formas.join(' | ') || 'Sem valor a pagar';
}

function partesDaCarteira(carteira) {
  return [['Crédito do cliente', carteira?.resgateCentavos], ['Fiado', carteira?.fiadoCentavos], ['Troco guardado', carteira?.trocoCentavos]]
    .filter(([, valor]) => valor > 0).map(([rotulo, valor]) => rotulo + ' · ' + centsToBRL(valor));
}

function mesmoContexto(sessao, identidade) {
  const atual = getSession();
  return Boolean(identidade && sessao?.principal === 'user' && state.session === sessao &&
    atual?.empresa_id === sessao.empresa_id && sessionIdentity(atual) === identidade);
}

function esconderPendencia() {
  pendenciaExibida = null;
  const card = document.getElementById('checkoutPendente');
  if (!card) return;
  card.classList.add('hidden');
  document.getElementById('checkoutPendenteItens').textContent = '';
  document.getElementById('checkoutPendenteCliente').textContent = '';
  document.getElementById('checkoutPendenteTotal').textContent = '';
}

function mostrarPendencia(payload) {
  pendenciaExibida = payload;
  limparResumo();
  const cliente = state.catalog.clientes?.find(c => c.id === payload.clienteId);
  document.getElementById('checkoutPendenteCliente').textContent = cliente?.nome || (payload.clienteId ? 'Cliente selecionado' : 'Sem cliente');
  document.getElementById('checkoutPendenteItens').textContent = payload.itens.map(rotuloDoItem).join(' | ');
  const total = payload.payments.reduce((soma, pagamento) => soma + pagamento.valorCentavos, 0);
  document.getElementById('checkoutPendenteTotal').textContent = ['Total informado no fechamento: ' + centsToBRL(total + (payload.carteira?.resgateCentavos || 0) + (payload.carteira?.fiadoCentavos || 0)),
    ...partesDaCarteira(payload.carteira)].join(' | ');
  document.getElementById('checkoutPendente').classList.remove('hidden');
}

export async function simular() {
  if (fechamentoEmCurso || identificandoAgenda) return;
  if (isOfflineCheckoutBlocked()) {
    syncOfflineBanner();
    showBanner('Sem conexão: simulação e confirmação bloqueadas até reconectar.', 'error');
    return;
  }
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  if (!mesmoContexto(sessao, identidade)) return;
  const pedido = ++pedidoDeSimulacao;
  let versao = versaoDoRascunho();
  const continua = () => pedido === pedidoDeSimulacao && mesmoContexto(sessao, identidade) && versao === versaoDoRascunho();
  let falhou = false;
  conferindo = true;
  conferenciaParada = null;
  clearBanner();
  limparResumo();
  ocultarResultado();
  try {
    const pendente = await fechamentos.ler(sessao);
    if (!continua()) return;
    if (pendente) {
      mostrarPendencia(pendente);
      return;
    }
    if (comandaGuardada.rev) delete comandaGuardada.envio; // idem: a trava do envio confere o registro
    if (comandaGuardada.envio) {
      // Enviada sem nunca ter sido guardada, e a pendência sumiu em outra janela: antes de montar um pedido
      // novo, o servidor precisa dizer o que aconteceu com o primeiro.
      mostrarPendencia(comandaGuardada.envio.payload);
      return;
    }
    esconderPendencia();
    validarSelecoesDigitadas();
    if (escolhaEmAberto()) throw new Error(MSG_ESCOLHA_PENDENTE);
    if (faltaConfirmarRecebido()) throw new Error('A comanda mudou. Confirme o valor recebido antes de conferir.');
    const clienteId = state.fuzzyCliente.getValue();
    // O que ficou nos campos (sem tocar em "Adicionar à comanda") entra na lista antes da conta:
    // assim passa pela checagem do plano de assinatura como qualquer item. Antes, ia para o
    // fechamento sem a checagem e cobrava o valor cheio sem aviso (achado do dono, 2026-11-16).
    const pendentes = itensDosCamposComCobertura(false);
    const quantidade = state.comandaItens.length + pendentes.length;
    if (!quantidade) throw new Error('Adicione ao menos um serviço ou produto à comanda.');
    if (quantidade > MAX_ITENS) throw new Error(`Uma comanda aceita até ${MAX_ITENS} itens.`);
    if (servicosSemProfissional()) throw new Error(MSG_ITEM_SEM_PROFISSIONAL);
    if (!pendentes.length && profissionalDivergeDaAgenda()) throw new Error(MSG_PROFISSIONAL_DIVERGENTE);
    if (pendentes.length) {
      state.comandaItens.push(...pendentes);
      limparCamposDeItem({ manterProfissional: true });
      renderComandaItens();
    }
    versao = versaoDoRascunho();
    // Uma consulta que começou para outro cliente nunca altera os itens da tela.
    const itens = state.comandaItens.map(item => ({ ...item }));
    // A consulta do Simular substitui a de segundo plano: sem isso, a de segundo plano chegava
    // primeiro, trocava os itens e o Simular parava sem resumo e sem aviso.
    ++pedidoDeCobertura;
    coberturaChave = chaveDaCobertura();
    coberturaPendente = false;
    await atualizarCobertura(itens, clienteId, state.agendamentoIdParaCheckout, continua);
    if (!continua()) return;
    coberturaSabida = coberturaChave;
    const mudou = coberturaMudou(state.comandaItens, itens);
    // A lista é trocada pela cópia: o alvo de "Substituir" passa a ser o item copiado.
    const posicaoDaAgenda = state.comandaItens.indexOf(itemDaAgenda);
    if (posicaoDaAgenda >= 0) itemDaAgenda = itens[posicaoDaAgenda];
    state.comandaItens = itens;
    coberturaChave = chaveDaCobertura();
    versao = versaoDoRascunho();
    renderComandaItens();
    updateSubmitButtonState();
    // Simular nunca muda preço em silêncio: se a cobertura mudou desde o que está na tela,
    // mostra os valores novos e pede outra simulação.
    if (mudou) {
      avisarPlano(AVISO_COBERTURA_MUDOU);
      return;
    }
    const payload = buildPayload();
    let preview;
    try {
      preview = await api('/checkout/preview', { method: 'POST', body: payload });
    } catch (err) {
      if (!continua()) return;
      const esperado = err.details?.expectedTotal;
      if (err.code !== 'PAYMENT_TOTAL_MISMATCH' || !Number.isSafeInteger(esperado) || esperado < 0) throw err;
      // Só ajusta a parcela calculada. Preserva valores que o operador digitou.
      totalConfirmado = { base: chaveDoTotal(), centavos: esperado };
      if (state.splitEnabled) updateLastSplitRowDisplay();
      Object.assign(payload, pagamentosDoRascunho(esperado, itens));
      preview = await api('/checkout/preview', { method: 'POST', body: payload });
    }
    if (!continua()) return;
    if (typeof preview?.revisaoFinanceira !== 'string' || !preview.revisaoFinanceira.trim()) {
      throw new Error('O servidor não confirmou a revisão financeira. Confira de novo antes de fechar.');
    }
    // Servidor de outra versão (publicação em andamento): sem a resposta da carteira, nada garante o lançamento.
    if (payload.carteira && !preview.carteira) throw new Error('O servidor ainda não confirma crédito, fiado e troco. Tente de novo em alguns minutos.');
    payload.revisaoFinanceira = preview.revisaoFinanceira;
    renderPlanoAviso(preview);
    renderIntencao(preview, payload);
    const t = preview.totals;
    document.getElementById('pvServicos').textContent = centsToBRL(t.servicosLiquidosCentavos);
    document.getElementById('pvProdutos').textContent = centsToBRL(t.produtosLiquidosCentavos);
    document.getElementById('pvGorjetaBruta').textContent = centsToBRL(t.gorjetaBrutaCentavos);
    document.getElementById('pvRecebido').textContent = centsToBRL(preview.carteira
      ? preview.carteira.recebidoCentavos + preview.carteira.trocoCentavos : t.totalRecebidoCentavos);
    document.getElementById('pvCustoProdutos').textContent = centsToBRL(t.totalCustoProdutosCentavos);
    document.getElementById('pvComissao').textContent = centsToBRL(t.totalComissaoCentavos);
    document.getElementById('pvTaxa').textContent = centsToBRL(t.taxaTotalCentavos);
    document.getElementById('pvGorjetaLiquida').textContent = centsToBRL(t.totalGorjetaLiquidaCentavos);
    document.getElementById('pvReceita').textContent = centsToBRL(t.receitaEmpresaCentavos);
    totalConfirmado = Number.isSafeInteger(t.totalRecebidoCentavos)
      ? { base: chaveDoTotal(), centavos: t.totalRecebidoCentavos }
      : null;
    payload.itens.forEach(Object.freeze);
    payload.payments.forEach(Object.freeze);
    Object.freeze(payload.carteira);
    Object.freeze(payload.itens);
    Object.freeze(payload.payments);
    state.currentPayload = Object.freeze(payload);
    state.currentPreview = preview;
    resumoExibido = { payload, versao, sessao, identidade };
    document.getElementById('cardPreview').classList.remove('hidden');
    renderTaxaAviso(preview, payload);
    renderSplitRows();
    updateSubmitButtonState();
  } catch (err) {
    if (continua()) {
      limparResumo();
      if (err.message === COBERTURA_INDISPONIVEL) {
        const aviso = document.getElementById('coPlanoAviso');
        aviso.textContent = err.message;
        aviso.classList.remove('hidden');
      } else {
        relerContaRecusada(err);
        showBanner(desvincularSeAgendaInvalida(err), 'error');
      }
      falhou = true;
    }
  } finally {
    if (pedido === pedidoDeSimulacao) {
      conferindo = false;
      if (falhou) conferenciaParada = versaoDoRascunho();
      if (mesmoContexto(sessao, identidade)) updateSubmitButtonState();
    }
  }
}

// O backend recusa (antes de gravar) checkout vinculado a agendamento que não
// pode ser concluído (cancelado, falta, reagendado) ou que não existe mais. A
// tela tira o vínculo para a recepção poder fechar a comanda avulsa.
const VINCULO_INVALIDO = ['INVALID_STATUS_TRANSITION', 'AGENDAMENTO_NOT_FOUND'];
function desvincularSeAgendaInvalida(err) {
  if (!state.agendamentoIdParaCheckout || !VINCULO_INVALIDO.includes(err && err.code)) return err.message;
  state.agendamentoIdParaCheckout = null;
  state.agendamentoIdsParaCheckout = [];
  agendamentoDoRascunho = null;
  identificacaoAgenda = null;
  agendamentosGrupoDisponiveis = [];
  state.comandaItens.forEach(limparCobertura);
  renderVinculo();
  renderHorariosFora();
  renderComandaItens();
  invalidatePreview();
  return `${err.message} O vínculo com a agenda foi removido: toque em "Conferir o total" para fechar sem ele.`;
}

export async function fechar() {
  return enviarFechamento(false);
}

function resumoAtual() {
  return resumoExibido && resumoExibido.payload === state.currentPayload &&
    !pendenciaExibida && !document.getElementById('cardPreview').classList.contains('hidden') &&
    mesmoContexto(resumoExibido.sessao, resumoExibido.identidade) &&
    resumoExibido.versao === versaoDoRascunho() ? resumoExibido : null;
}

async function enviarFechamento(retomando) {
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  if (fechamentoEmCurso || identificandoAgenda || !mesmoContexto(sessao, identidade)) return;
  // Cobertura do plano ainda em consulta: o total na tela pode mudar.
  if (coberturaPendente && !retomando) return;
  if (isOfflineCheckoutBlocked()) {
    syncOfflineBanner();
    showBanner('Sem conexão: não é possível confirmar pagamento offline.', 'error');
    return;
  }
  const resumo = retomando ? null : resumoAtual();
  const candidato = retomando ? pendenciaExibida : resumo?.payload;
  const previewEnviado = resumo ? state.currentPreview : null; // rótulos e preços do recibo
  if (!candidato) {
    if (!retomando) limparResumo();
    return;
  }
  const versaoAoEnviar = versaoDoRascunho();
  const pertenceAoRascunho = () => versaoAoEnviar === versaoDoRascunho() &&
    (!retomando || (comandaGuardada.envio?.chave === candidato.idempotencyKey && comandaGuardada.envio.versao === versaoAoEnviar));
  fechamentoEmCurso = true;
  clearBanner();
  const btn = document.getElementById(retomando ? 'btnRetomarFechamento' : 'btnFechar');
  const simularBtn = document.getElementById('btnSimular');
  simularBtn.disabled = true;
  btn.disabled = true;
  btn.textContent = 'Fechando…';
  let tentativa;
  let payload;
  const comandaDaTela = comandaGuardada;
  try {
    if (!retomando) await filaDoRascunho; // a trava abaixo compara com a última versão guardada
    tentativa = await fechamentos.iniciar(sessao, candidato, retomando, comandaDaTela);
    if (!mesmoContexto(sessao, identidade)) return;
    if (!tentativa.iniciou && tentativa.motivo) {
      // Outra janela já enviou, fechou ou mudou esta mesma comanda.
      falhaAvisada = false;
      mostrarSalvamento(tentativa.motivo);
      return;
    }
    if (!tentativa.iniciou && retomando && !tentativa.payload && comandaDaTela.envio?.chave === candidato.idempotencyKey) {
      if (comandaDaTela.rev) delete comandaDaTela.envio; // o registro no aparelho diz se ela ainda pode ser enviada
      else {
        // Nunca foi guardada, então só esta janela a tem, mas outra resolveu a pendência. O mesmo pedido, com a
        // mesma chave, faz o servidor dizer: se já fechou, devolve a comanda existente; se não, fecha agora.
        tentativa = await fechamentos.iniciar(sessao, candidato);
        if (!mesmoContexto(sessao, identidade)) return;
      }
    }
    if (!tentativa.iniciou) {
      if (tentativa.payload) mostrarPendencia(tentativa.payload);
      else esconderPendencia();
      if (retomando) showBanner('A pendência mudou neste aparelho. Confira o caixa antes de seguir.', 'error');
      return;
    }
    payload = tentativa.payload;
    if (!retomando) comandaDaTela.envio = { chave: payload.idempotencyKey, versao: versaoAoEnviar, payload };

    const resultado = await api('/checkout/close', { method: 'POST', body: payload, retryOnAuth: false });
    const s = resultado?.saved;
    if (!s?.comandoId) throw new Error('O servidor não confirmou qual comanda foi fechada.');
    let limpo = true;
    try { await fechamentos.confirmar(sessao, payload); }
    catch (_) { limpo = false; }
    if (!mesmoContexto(sessao, identidade)) return;
    const { clienteId } = payload;

    let ecoData = null;
    let ecoAlert = '';
    // Crédito, fiado e troco já foram no fechamento. Aqui só o cashback, com a chave da comanda: repetir não soma.
    if (clienteId) {
      try {
        ecoData = await api('/contas/checkout/ecossistema', {
          method: 'POST',
          body: { comandoId: s.comandoId, clienteId, cashbackOffPeak: true, idempotencyKey: `eco:${payload.idempotencyKey}` },
          retryOnAuth: false
        });
      } catch (ecoErr) {
        ecoAlert = ecoErr.message || 'Falha ao gerar o cashback.';
      }
    }

    esconderPendencia();
    // A comanda enviada sai da tela mesmo que tenha sido mexida depois do envio: deixá-la ali cobraria de novo
    // o que já foi cobrado. Outra comanda que já esteja na tela continua.
    const daTela = comandaGuardada.envio?.chave === payload.idempotencyKey;
    const mudouDepois = daTela && !pertenceAoRascunho();
    if (daTela) limparRascunho();
    const trocouRascunho = !daTela && temDadosDoRascunho();
    if (!trocouRascunho) {
      const pendente = resultado.vinculoAgenda?.aplicado === false && payload.agendamentoId;
      mostrarResultado(s, payload, { preview: previewEnviado, horario: findAgendaItemById(payload.agendamentoId)?.horario }, pendente ? { comandoId: s.comandoId, payload, sessao, identidade } : null);
      exibirResultadoEcossistema(ecoData, { carteira: payload.carteira });
    }
    if (resultado.vinculoAgenda?.aplicado === false) {
      showBanner('Comanda salva. A conclusão do agendamento ficou pendente. Confira na Agenda.' + (limpo ? '' : ' Confira também a pendência no caixa.'), 'error');
    } else if (!limpo) {
      showBanner('Comanda fechada. O navegador não removeu a pendência. Confira o caixa antes de seguir.', 'error');
    } else if (ecoAlert) {
      showBanner('Comanda fechada, mas o cashback não foi gerado: ' + ecoAlert, 'error');
    } else {
      if (mudouDepois) showBanner('Comanda fechada como foi enviada. O que você mudou depois do envio não entrou.', 'error');
      else if (trocouRascunho) showBanner('Comanda anterior fechada com sucesso.', 'ok'); // sem troca, o próprio resultado diz
    }

    stateBus.dispatchEvent(new CustomEvent('checkout:closed', { detail: { comandoId: s.comandoId } }));
  } catch (err) {
    let recusada = false;
    if (payload && err.status >= 400 && err.status < 500 && err.status !== 401 && err.details?.checkoutNotCommitted === true) {
      try { recusada = await tentativa.recusar(); }
      catch (_) { /* a falha de armazenamento preserva a pendência */ }
    }
    if (!mesmoContexto(sessao, identidade)) return;
    if (recusada) {
      esconderPendencia();
      const daTela = pertenceAoRascunho();
      if (comandaDaTela.envio?.chave === payload.idempotencyKey) delete comandaDaTela.envio;
      if (daTela && err.code === 'CAIXA_FECHADO') {
        // Nada a corrigir na comanda: o total conferido e a chave continuam. Abre o caixa ali e fecha com outro toque.
        showBanner(avisoDeCaixaFechado(), 'error');
        void oferecerAbertura();
      } else if (daTela) {
        invalidatePreview();
        const msg = desvincularSeAgendaInvalida(err);
        relerContaRecusada(err); // antes de marcar a parada: zerar o crédito usado muda o rascunho
        conferenciaParada = versaoDoRascunho();
        showBanner(msg === err.message ? msg + ' Corrija a comanda e confira de novo.' : msg, 'error');
      } else {
        showBanner('A comanda anterior foi recusada. ' + err.message, 'error');
      }
      return;
    }
    if (payload) mostrarPendencia(payload);
    showBanner(payload ? err.message + ' Confira o caixa ou retome o mesmo fechamento.' : err.message, 'error');
  } finally {
    fechamentoEmCurso = false;
    if (mesmoContexto(sessao, identidade)) {
      btn.textContent = retomando ? 'Retomar fechamento pendente' : 'Fechar comanda';
      if (retomando) btn.disabled = false;
      updateSubmitButtonState();
    }
  }
}

function ocultarResultado() {
  reparoDaAgenda = null;
  document.getElementById('cardResultado').classList.add('hidden');
  document.getElementById('coGrade').classList.remove('co-fechada');
  exibirResultadoEcossistema(null, {});
  stateBus.dispatchEvent(new CustomEvent('checkout:resultado', { detail: null }));
}

async function repararVinculo() {
  const reparo = reparoDaAgenda;
  const btn = document.getElementById('btnRepararVinculo');
  const aviso = document.getElementById('resVinculoAgenda');
  if (!reparo || btn.disabled || !mesmoContexto(reparo.sessao, reparo.identidade)) return;
  btn.disabled = true;
  aviso.textContent = 'Consultando a comanda salva e tentando concluir o agendamento…';
  try {
    const resultado = await api('/checkout/comandas/' + encodeURIComponent(reparo.comandoId) + '/reconciliar-agenda', {
      method: 'POST', body: reparo.payload, retryOnAuth: false
    });
    if (reparoDaAgenda !== reparo || !mesmoContexto(reparo.sessao, reparo.identidade)) return;
    if (resultado?.saved?.comandoId !== reparo.comandoId || resultado.vinculoAgenda?.aplicado !== true) {
      aviso.textContent = 'Comanda salva. A conclusão continua pendente. Confira a situação do agendamento na Agenda.';
      return;
    }
    aviso.textContent = 'Agendamento concluído para esta comanda.';
    reparoDaAgenda = null;
    btn.classList.add('hidden');
    stateBus.dispatchEvent(new Event('agenda:recarregar'));
  } catch (_) {
    if (reparoDaAgenda === reparo && mesmoContexto(reparo.sessao, reparo.identidade)) {
      aviso.textContent = 'Comanda salva. Não foi possível confirmar a conclusão do agendamento. Tente novamente ou confira na Agenda.';
    }
  } finally {
    if (reparoDaAgenda === reparo && mesmoContexto(reparo.sessao, reparo.identidade)) btn.disabled = false;
  }
}

// Depois de fechar, só o resultado fica na tela: o formulário volta ao abrir outra comanda.
function mostrarResultado(s, payload, { preview, horario }, reparo) {
  reparoDaAgenda = reparo;
  const btn = document.getElementById('btnRepararVinculo');
  btn.disabled = false;
  btn.classList.toggle('hidden', !reparo);
  document.getElementById('resVinculoAgenda').textContent = reparo
    ? 'Comanda salva. A conclusão do agendamento está pendente.' : '';
  limparResumo();
  document.getElementById('resComandaId').textContent = s.comandoId;
  document.getElementById('resStatus').textContent = s.idempotent ? 'Esta comanda já estava fechada. Nada foi cobrado de novo.' : '';
  const cliente = payload.clienteId && ((state.catalog.clientes || []).find(c => c.id === payload.clienteId)?.nome || 'Cliente selecionado');
  const somar = pagamentos => pagamentos.reduce((t, p) => t + p.valorCentavos, 0);
  const total = somar(payload.payments) + (payload.carteira?.resgateCentavos || 0) + (payload.carteira?.fiadoCentavos || 0);
  const entrou = somar(oQueEntrou(payload));
  document.getElementById('resValor').textContent = centsToBRL(total);
  document.getElementById('resForma').textContent = [entrou && entrou !== total ? 'Entrou ' + centsToBRL(entrou) : '', formasDoPagamento(payload, preview).join(' + ') || 'Nada recebido agora', cliente].filter(Boolean).join(' · ');
  document.getElementById('resItens').innerHTML = linhasDoRecibo(payload, preview);
  document.getElementById('resCaixa').textContent = s.caixaMovimentos ?? '—';
  document.getElementById('cardResultado').classList.remove('hidden');
  document.getElementById('coGrade').classList.add('co-fechada');
  document.getElementById('resTitulo').focus?.({ preventScroll: true });
  document.getElementById('comandasCheckout').scrollIntoView?.({ block: 'start' });
  stateBus.dispatchEvent(new CustomEvent('checkout:resultado', { detail: { clienteId: payload.clienteId, clienteNome: cliente, itens: payload.itens, horario } }));
}

// O que o cliente entregou, como no resumo: os pagamentos da comanda mais o troco que ficou de crédito.
function oQueEntrou({ payments, carteira }) {
  const troco = carteira?.trocoCentavos || 0;
  if (!troco) return payments;
  const naForma = payments.findIndex(p => p.formaCode === carteira.trocoFormaCode);
  if (naForma < 0) return [...payments, { formaCode: carteira.trocoFormaCode, valorCentavos: troco }];
  return payments.map((p, i) => (i === naForma ? { ...p, valorCentavos: p.valorCentavos + troco } : p));
}

const formasDoPagamento = (payload, preview, entrou = oQueEntrou(payload), comValor = entrou.length > 1) => entrou.map(p => {
  // Pela forma, nunca pela posição: a prévia também traz crédito e fiado na lista.
  const label = preview?.payments?.find(x => x.formaCode === p.formaCode)?.label || state.catalog.formas_pagamento?.find(f => f.code === p.formaCode)?.label || p.formaCode;
  return comValor ? label + ' ' + centsToBRL(p.valorCentavos) : label;
});

function linhasDoRecibo(payload, preview) {
  const linha = (rotulo, valor) => `<div class="row"><span>${escapeHtml(rotulo)}</span><b>${escapeHtml(valor)}</b></div>`;
  const itens = payload.itens.map((item, i) => {
    const valor = preview?.itens?.[i]?.valorLiquidoCentavos;
    return linha(rotuloDoItem(item), Number.isFinite(valor) ? centsToBRL(valor) : '');
  });
  const { gorjetaBrutaCentavos: gorjeta, taxaTotalCentavos: taxa } = preview?.totals || {};
  if (gorjeta > 0) itens.push(linha('Gorjeta', centsToBRL(gorjeta)));
  if (taxa > 0) itens.push(linha('Taxa do pagamento', centsToBRL(taxa)));
  return itens.join('');
}

// Acabou: a tela de onde a pessoa veio volta sozinha (comandas.js), com o que aconteceu escrito na chegada.
function sairDaComanda(aviso) {
  ocultarResultado();
  stateBus.dispatchEvent(new CustomEvent('checkout:sair', { detail: aviso }));
}

function limparRascunho() {
  clienteDoRascunho = null;
  agendamentoDoRascunho = null;
  identificacaoAgenda = null;
  agendamentosGrupoDisponiveis = [];
  itemDaAgenda = null;
  servicoEmDuvida = false;
  rascunhoInicial = null;
  state.agendamentoIdParaCheckout = null;
  state.agendamentoIdsParaCheckout = [];
  marcarProfissionalObrigatorio(false);
  state.fuzzyCliente?.setValue(null);
  state.fuzzyForma?.setValue(null);
  state.comandaItens = [];
  state.tip = 0;
  state.splitEnabled = false;
  state.splits = [{ id: 's1', method: '', amount: '' }];
  resetarEcossistemaCheckout();
  avisarRecuperacao('');
  encerrarComandaGuardada();
  limparCamposDeItem();
  invalidatePreview();
  renderVinculo();
  renderHorariosFora();
  renderComandaItens();
  hideAttachSuggestion();
  document.getElementById('coAtalhosMsg').textContent = '';
  document.getElementById('coFormaField')?.classList.remove('hidden');
  renderTipStepper();
  renderSplitToggle();
  renderSplitRows();
  renderFormaChips();
  renderBarraViva();
}

// ---- Comanda em andamento guardada neste aparelho ----
const TEXTO_DO_SALVAMENTO = {
  salvando: 'Salvando…',
  enviando: 'Fechando… Mudanças feitas agora ainda não estão salvas.',
  falhou: 'Não salvo: este aparelho não deixou guardar a comanda. Se fechar o app, ela se perde.',
  outra: 'Não salvo: há outra comanda em andamento guardada neste aparelho. Conclua esta antes de fechar o app.',
  fechada: 'Esta comanda foi fechada ou descartada em outra janela. Descarte esta cópia.',
  mudou: 'Esta comanda mudou em outra janela. Reabra o app para continuar da versão mais nova.',
  pendente: 'Há um fechamento pendente. Mudanças feitas agora não são salvas até concluir.'
};

function mostrarSalvamento(estado, em = Date.now()) {
  const el = document.getElementById('coRascunhoStatus');
  const texto = estado === 'salvo'
    ? 'Salvo neste aparelho às ' + new Date(em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) +
      (lerExtrasDoRascunho().tinhaResgate ? '. O uso da carteira não fica salvo.' : '')
    : TEXTO_DO_SALVAMENTO[estado] || '';
  const erro = Boolean(estado) && !['salvo', 'salvando', 'enviando'].includes(estado);
  if (el) {
    el.textContent = texto;
    el.classList.toggle('hidden', !texto);
    el.classList.toggle('co5-rascunho-erro', erro);
  }
  document.getElementById('btnDescartarComanda')?.classList.toggle('hidden', !estado);
  if (erro && !falhaAvisada) showBanner(texto, 'error');
  if (estado !== 'salvando') falhaAvisada = erro;
}

function avisarRecuperacao(texto) {
  const el = document.getElementById('coRascunhoAviso');
  if (!el) return;
  el.textContent = texto;
  el.classList.toggle('hidden', !texto);
}

const totalDeTabela = () => [...state.comandaItens, ...camposSemErro()].reduce((t, item) => t + precoDoItem({ ...item, assinaturaId: null }), 0);

// Só ids, quantidades e valores digitados. Profissional ou forma sozinhos não são uma comanda.
function dadosDoRascunho() {
  const [servicoId, produtoId, profissionalId, quantidade] = selecaoDeItem();
  const clienteId = identificandoAgenda ? clienteDoRascunho : (state.fuzzyCliente?.getValue() || clienteDoRascunho || null);
  if (!state.comandaItens.length && !clienteId && !state.agendamentoIdParaCheckout && !servicoId && !produtoId && !faltaConfirmarRecebido()) return null;
  const daAgenda = a => ({ id: a.id, data: a.data, horario: a.horario, cliente_id: a.cliente_id, servico_id: a.servico_id, profissional_id: a.profissional_id });
  return {
    clienteId,
    itens: state.comandaItens.map(i => ({ tipo: i.tipo, servicoId: i.servicoId, produtoId: i.produtoId, quantidade: i.quantidade,
      profissionalId: i.profissionalId, semPlano: i.semPlano, ajustePreco: i.ajustePreco, _agendamentoId: i._agendamentoId })),
    itemDaAgenda: state.comandaItens.indexOf(itemDaAgenda),
    campos: { servicoId, produtoId, profissionalId, quantidade },
    servicoEmDuvida: escolhaEmAberto(),
    forma: state.fuzzyForma?.getValue() || null,
    dividir: Boolean(state.splitEnabled),
    splits: (state.splits || []).map(({ method, amount }) => ({ method, amount })),
    gorjetaCentavos: state.tip || 0,
    agendamentoId: state.agendamentoIdParaCheckout || null,
    agendamentoIds: state.agendamentoIdsParaCheckout || [],
    agendamento: agendamentoDoRascunho ? daAgenda(agendamentoDoRascunho) : null,
    identificacaoAgenda,
    grupo: agendamentosGrupoDisponiveis.map(daAgenda),
    intacta: rascunhoInicial !== null && chaveDoRascunho() === rascunhoInicial,
    tabelaCentavos: totalDeTabela(),
    extras: lerExtrasDoRascunho()
  };
}

// A próxima comanda da tela é outra: não herda o registro (nem o conflito) da que saiu.
// Comanda marcada como enviada não é apagada aqui; quem resolve é o desfecho do envio.
function encerrarComandaGuardada() {
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  const anterior = comandaGuardada;
  comandaGuardada = novoRascunho();
  textoGuardado = 'null';
  mostrarSalvamento('');
  filaDoRascunho = filaDoRascunho.then(() => (anterior.rev ? rascunhos.apagar(sessao, anterior) : null)).catch(() => {
    if (mesmoContexto(sessao, identidade)) showBanner('Não foi possível apagar a comanda anterior deste aparelho. Ela pode reaparecer ao reabrir o app.', 'error');
  });
}

// Uma gravação por rodada de eventos: quem limpa e preenche a tela em sequência gera um só registro.
function guardarRascunho() {
  if (!guardarAtivo || guardarAgendado) return;
  guardarAgendado = true;
  queueMicrotask(() => { guardarAgendado = false; gravarRascunho(); });
}

function gravarRascunho() {
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  if (!guardarAtivo || !mesmoContexto(sessao, identidade)) return;
  const dados = dadosDoRascunho();
  const texto = JSON.stringify(dados);
  if (texto === textoGuardado) return;
  if (fechamentoEmCurso) { mostrarSalvamento('enviando'); return; } // grava quando o envio terminar
  // Envio sem resposta desta mesma comanda: guardá-la solta permitiria cobrar de novo ao reabrir.
  if (comandaGuardada.envio) { mostrarSalvamento('pendente'); return; }
  if (!dados) { encerrarComandaGuardada(); return; }
  textoGuardado = texto;
  const comanda = comandaGuardada;
  mostrarSalvamento('salvando');
  filaDoRascunho = filaDoRascunho.then(async () => {
    if (texto !== textoGuardado) return; // uma mudança mais nova já está na fila
    let r;
    try {
      r = await rascunhos.salvar(sessao, comanda, dados);
      if (r.motivo === 'pendente' && (await fechamentos.recuperar(sessao)).orfa) r = await rascunhos.salvar(sessao, comanda, dados);
    }
    catch (_) { r = { ok: false, motivo: 'falhou' }; }
    if (r.ok) comanda.rev = r.rev;
    if (texto !== textoGuardado) return;
    if (!r.ok) textoGuardado = ''; // a próxima ação tenta gravar de novo
    if (mesmoContexto(sessao, identidade)) mostrarSalvamento(r.ok ? 'salvo' : r.motivo);
  });
}

// Preço, plano e vínculo não voltam prontos: a tela mostra o catálogo de agora e o Simular é obrigatório.
function restaurarRascunho({ id, rev, em, dados }) {
  const mudancas = [];
  // Campo que não aceita mais o valor guardado fica vazio, e a tela diz qual foi.
  const repor = (campo, valor, rotulo) => {
    campo.setValue(valor || null);
    if (valor && !campo.getValue()) mudancas.push(rotulo + ' não está mais disponível');
  };
  const ativo = (lista, x) => (lista || []).some(i => i.id === x && i.ativo !== false);
  const { servicos, produtos, profissionais, formas_pagamento: formas } = state.catalog;
  const atual = a => (a ? findAgendaItemById(a.id) || a : null);
  repor(state.fuzzyCliente, dados.clienteId, 'o cliente');
  clienteDoRascunho = state.fuzzyCliente.getValue();
  const guardados = dados.itens.map(i => ({ ...i }));
  state.comandaItens = guardados.filter(i => (i.tipo === 'servico' ? ativo(servicos, i.servicoId) : ativo(produtos, i.produtoId)));
  if (state.comandaItens.length < guardados.length) mudancas.push('saiu item que não está mais no catálogo');
  // Quem combinou o preço saiu do cadastro: o próximo cliente escolhido não herda.
  const precoSemDono = Boolean(dados.clienteId && !clienteDoRascunho) && state.comandaItens.some(i => i.ajustePreco);
  if (precoSemDono) {
    state.comandaItens.forEach(i => delete i.ajustePreco);
    mudancas.push('o preço combinado ou a cortesia desse cliente voltou à tabela');
  }
  let semProfissional = false;
  for (const item of state.comandaItens) {
    if (!item.profissionalId || ativo(profissionais, item.profissionalId)) continue;
    item.profissionalId = item.tipo === 'servico' ? null : undefined;
    semProfissional = true;
  }
  if (semProfissional) mudancas.push('há item sem profissional ativo');
  itemDaAgenda = state.comandaItens.find(i => i === guardados[dados.itemDaAgenda]) || null;
  state.agendamentoIdParaCheckout = dados.agendamentoId || null;
  state.agendamentoIdsParaCheckout = dados.agendamentoIds || [];
  agendamentoDoRascunho = atual(dados.agendamento);
  const prova = dados.identificacaoAgenda;
  identificacaoAgenda = prova?.agendamentoId === agendamentoDoRascunho?.id && prova?.clienteId === agendamentoDoRascunho?.cliente_id ? prova : null;
  agendamentosGrupoDisponiveis = (dados.grupo || []).map(atual);
  const campos = dados.campos || {};
  repor(state.fuzzyProfissional, campos.profissionalId, 'o profissional escolhido');
  repor(state.fuzzyServico, campos.servicoId, 'o serviço escolhido');
  // Versão anterior: item da agenda na lista e serviço no campo era a pergunta "trocar ou somar" sem resposta.
  servicoEmDuvida = Boolean(state.fuzzyServico.getValue() && (dados.servicoEmDuvida || dados.itemDaAgenda >= 0));
  repor(state.fuzzyProduto, campos.produtoId, 'o produto escolhido');
  document.getElementById('coProdutoQtd').value = campos.quantidade || '1';
  repor(state.fuzzyForma, dados.forma, 'a forma de pagamento');
  state.tip = dados.gorjetaCentavos || 0;
  state.splitEnabled = Boolean(dados.dividir);
  state.splits = (dados.splits || []).map(({ method, amount }, i) => ({
    id: 's' + (i + 1), method: (formas || []).some(f => f.code === method && f.ativo !== false) ? method : '', amount
  }));
  if (state.splits.some((x, i) => x.method !== dados.splits[i].method)) mudancas.push('uma forma da divisão não está mais disponível');
  const { valorRecebidoCentavos, gorjetas = [], tinhaResgate, recebidoBaseCentavos = null, recebidoAConfirmar, recebidoAntesCentavos = null } = dados.extras || {};
  const tabelaMudou = totalDeTabela() !== dados.tabelaCentavos;
  // Rascunho de versão anterior: a gorjeta por profissional saiu da tela (D-146).
  if (gorjetas.length) mudancas.push('informe a gorjeta de novo, no campo Gorjeta');
  // O saldo da carteira pode ter mudado, e o valor recebido dependia dele: os dois são pedidos de novo.
  // Quem nunca informou valor recebido só refaz o uso da carteira.
  const informado = Number.isFinite(valorRecebidoCentavos);
  if (tinhaResgate) mudancas.push('informe de novo o uso da carteira' + (informado ? ' e o valor recebido' : ''));
  const aConfirmar = Boolean(recebidoAConfirmar || (informado && (tinhaResgate || recebidoBaseCentavos === null || tabelaMudou || gorjetas.length > 0)));
  restaurarExtrasDoRascunho({
    valorRecebidoCentavos: tinhaResgate ? null : valorRecebidoCentavos, recebidoBaseCentavos,
    recebidoAConfirmar: aConfirmar, recebidoAntesCentavos: aConfirmar && informado ? valorRecebidoCentavos : recebidoAntesCentavos
  });
  if (tabelaMudou) {
    mudancas.push(`o total ${precoSemDono ? '' : 'de tabela '}mudou de ` + centsToBRL(dados.tabelaCentavos) + ' para ' + centsToBRL(totalDeTabela()));
  }
  // Item que saiu do catálogo leva o horário dele: sem cobrança, ele segue aberto.
  if (agendamentosGrupoDisponiveis.length) acertarHorarios();
  else { renderVinculo(); renderHorariosFora(); }
  renderComandaItens();
  renderTipStepper();
  document.getElementById('coFormaField')?.classList.toggle('hidden', state.splitEnabled);
  renderSplitToggle();
  renderSplitRows();
  renderFormaChips();
  rascunhoInicial = dados.intacta && !mudancas.length ? chaveDoRascunho() : null;
  comandaGuardada = { id, rev };
  textoGuardado = JSON.stringify(dadosDoRascunho());
  mostrarSalvamento('salvo', em);
  avisarRecuperacao(mudancas.length ? 'Comanda recuperada, mas confira: ' + mudancas.join('; ') + '.' : '');
  const nome = state.catalog.clientes?.find(c => c.id === clienteDoRascunho)?.nome;
  showBanner('Comanda ' + (nome ? 'de ' + nome : 'em andamento') + ' recuperada. Abra Comandas e toque em "Continuar comanda".', 'ok');
}

async function recuperarRascunho() {
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  const continua = () => mesmoContexto(sessao, identidade);
  if (!continua()) return;
  try {
    const { pendente, rascunho, orfa, expirada } = await fechamentos.recuperar(sessao);
    if (!continua()) return;
    if (orfa) showBanner('A última comanda foi enviada para fechamento. Confira no Histórico antes de lançar de novo.', 'error');
    if (expirada) showBanner('Uma comanda ficou mais de 24 horas sem mudanças e saiu deste aparelho.', 'error');
    if (pendente) {
      mostrarPendencia(pendente);
      showBanner('Há um fechamento pendente. Abra Comandas para conferir e retomar.', 'error');
      return;
    }
    if (!rascunho) return;
    if (!temDadosDoRascunho()) restaurarRascunho(rascunho);
  } catch (_) {
    if (continua()) showBanner('Não foi possível ler a comanda guardada neste aparelho.', 'error');
  } finally {
    if (continua()) {
      guardarAtivo = true;
      guardarRascunho();
    }
  }
}

function descartarComanda() {
  if (fechamentoEmCurso || !window.confirm('Descartar esta comanda? Os itens saem da tela e deste aparelho.')) return;
  limparRascunho();
}

function renderVinculo() {
  const el = document.getElementById('coVinculo');
  const ids = Array.isArray(state.agendamentoIdsParaCheckout) ? state.agendamentoIdsParaCheckout.filter(Boolean) : [];
  const id = state.agendamentoIdParaCheckout || ids[0] || null;
  const ag = id ? findAgendaItemById(id) || agendamentoDoRascunho : null;
  el.classList.toggle('hidden', !id);
  if (!id) { el.textContent = ''; return; }
  if (ids.length > 1) {
    const dia = ag?.data ? ` de ${formatDDMM(String(ag.data).slice(0, 10))}` : '';
    el.textContent = `${ids.length} horários${dia}`;
    return;
  }
  el.textContent = ag?.data && ag?.horario
    ? `Agenda de ${formatDDMM(String(ag.data).slice(0, 10))}, ${String(ag.horario).slice(0, 5)}`
    : 'Horário da agenda';
}

// Horário do dia está na comanda quando um item é dele: entra e sai junto com o item.
function acertarHorarios() {
  const naComanda = new Set(state.comandaItens.map(i => i._agendamentoId).filter(Boolean));
  const dentro = agendamentosGrupoDisponiveis.filter(a => naComanda.has(a.id));
  agendamentoDoRascunho = dentro.find(a => a.id === state.agendamentoIdParaCheckout) || dentro[0] || null;
  state.agendamentoIdsParaCheckout = dentro.map(a => a.id);
  state.agendamentoIdParaCheckout = agendamentoDoRascunho?.id || null;
  renderVinculo();
  renderHorariosFora();
}

function incluirHorario(agendamentoId) {
  const ag = agendamentosGrupoDisponiveis.find(a => a.id === agendamentoId);
  if (!ag || state.comandaItens.some(i => i._agendamentoId === ag.id)) return;
  // O mesmo serviço, com a mesma pessoa, já lançado sem horário é este: não cobra duas vezes.
  const semHorario = state.comandaItens.find(i => i.tipo === 'servico' && !i._agendamentoId && i.servicoId === ag.servico_id && i.profissionalId === ag.profissional_id);
  if (!semHorario && state.comandaItens.length >= MAX_ITENS) return showBanner(`Uma comanda aceita até ${MAX_ITENS} itens.`, 'error');
  if (semHorario) semHorario._agendamentoId = ag.id;
  else state.comandaItens.push({ tipo: 'servico', servicoId: ag.servico_id, profissionalId: ag.profissional_id || null, _agendamentoId: ag.id });
  acertarHorarios();
  renderComandaItens();
  invalidatePreview();
}

// Só o que falta: horário aberto deste cliente, no dia, que não está em nenhum item.
function renderHorariosFora() {
  const box = document.getElementById('coHorariosFora');
  if (!box) return;
  const fora = agendamentosGrupoDisponiveis.filter(a => a.servico_id && !state.comandaItens.some(i => i._agendamentoId === a.id));
  box.classList.toggle('hidden', !fora.length);
  if (!fora.length) { box.innerHTML = ''; return; }
  const nomeDe = (lista, id) => (lista || []).find(x => x.id === id)?.nome;
  const dia = String(fora[0].data || '').slice(0, 10);
  const quando = !dia || dia === new Date().toLocaleDateString('en-CA') ? 'hoje' : 'em ' + formatDDMM(dia);
  box.innerHTML = `<p class="co-dlg-nota">Horário aberto ${escapeHtml(quando)}, fora desta comanda</p>` + fora.map(a =>
    `<button type="button" class="co-opcao co-opcao-linha" data-incluir-horario="${escapeHtml(a.id)}"><span>${escapeHtml(horaDe(a))} · ${escapeHtml(nomeDe(state.catalog.servicos, a.servico_id) || 'Serviço')}<small>${escapeHtml(nomeDe(state.catalog.profissionais, a.profissional_id) || 'Sem profissional')}</small></span><b>Incluir</b></button>`).join('');
}

function aplicarGrupoDoDia(doDia, principal) {
  agendamentosGrupoDisponiveis = doDia;
  state.agendamentoIdParaCheckout = principal?.id || null;
  state.comandaItens = [];
  for (const a of doDia) {
    if (a.servico_id && state.comandaItens.length < MAX_ITENS) {
      state.comandaItens.push({ tipo: 'servico', servicoId: a.servico_id, profissionalId: a.profissional_id || null, _agendamentoId: a.id });
    }
  }
  if (servicosSemProfissional()) showBanner(MSG_ITEM_SEM_PROFISSIONAL, 'error');
  state.fuzzyServico?.setValue(null);
  state.fuzzyProfissional?.setValue(principal?.profissional_id || doDia[0].profissional_id || null);
  acertarHorarios();
  renderComandaItens();
}

async function atualizarPendenciaAoAbrir() {
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  if (!mesmoContexto(sessao, identidade) || fechamentoEmCurso) return;
  const pedido = pedidoDeSimulacao;
  try {
    const pendente = await fechamentos.ler(sessao);
    if (!mesmoContexto(sessao, identidade) || fechamentoEmCurso || pedido !== pedidoDeSimulacao) return;
    if (pendente) mostrarPendencia(pendente);
    else esconderPendencia();
  } catch (_) { /* o armazenamento também será verificado antes de simular ou fechar */ }
}

function abrirRascunho(item) {
  trazerCamposParaLista();
  stateBus.dispatchEvent(new CustomEvent('checkout:draft-open', { detail: item }));
  return atualizarPendenciaAoAbrir();
}

export function prefillCheckoutFromAgendamento(item) {
  if (!item?.id || !state.fuzzyCliente || !podeFecharAtendimento(state.session, item)) return;
  if (state.agendamentoIdParaCheckout === item.id || (state.agendamentoIdsParaCheckout || []).includes(item.id)) return abrirRascunho(item);
  if (temDadosDoRascunho() && chaveDoRascunho() !== rascunhoInicial &&
    !window.confirm('Trocar de atendimento e descartar os dados da comanda atual?')) return;
  limparRascunho();
  state.fuzzyCliente.setValue(item.cliente_id || null);
  clienteDoRascunho = state.fuzzyCliente.getValue();
  const dia = item.data ? String(item.data).slice(0, 10) : '';
  const doDia = item.cliente_id && dia ? agendamentosAbertosDoClienteNoDia(item.cliente_id, dia) : [];
  if (doDia.length && !doDia.some(a => a.id === item.id)) {
    doDia.push(item);
    doDia.sort((a, b) => String(a.horario || '').localeCompare(String(b.horario || '')) || String(a.id).localeCompare(String(b.id)));
  }
  if (doDia.length > 1) {
    aplicarGrupoDoDia(doDia, item);
  } else {
    agendamentoDoRascunho = item;
    agendamentosGrupoDisponiveis = [];
    state.agendamentoIdParaCheckout = item.id;
    state.agendamentoIdsParaCheckout = [item.id];
    state.fuzzyServico.setValue(item.servico_id || null);
    state.fuzzyProfissional.setValue(item.profissional_id || null);
    // Com serviço e profissional da agenda, o item já entra na lista (o mesmo que o Simular montaria
    // a partir dos campos). Sem profissional, segue nos campos até alguém dizer quem atendeu.
    if (item.servico_id && item.profissional_id) {
      const daAgenda = camposSemErro();
      if (daAgenda.length) {
        state.comandaItens.push(...daAgenda);
        itemDaAgenda = daAgenda[0];
        limparCamposDeItem({ manterProfissional: true });
        renderComandaItens();
      }
    }
    if (item.servico_id && !item.profissional_id) {
      marcarProfissionalObrigatorio(true);
      showBanner('Agendamento sem profissional: escolha quem atendeu.', 'error');
    }
    renderVinculo();
    renderHorariosFora();
  }
  renderFormaChips();
  renderBarraViva();
  atualizarCarteiraCliente(clienteDoRascunho);
  rascunhoInicial = chaveDoRascunho();
  return abrirRascunho(item);
}

// Aplicar a escolha só depois de o servidor confirmar o titular, quando ela afeta a agenda.
function aplicarClienteMudado(cliente, preservarVinculo) {
  if (clienteDoRascunho) {
    resetarEcossistemaCheckout({ perguntarRecebido: true });
    voltarATabela(state.comandaItens, 'o cliente mudou'); // o preço foi combinado com quem saiu
  }
  clienteDoRascunho = cliente;
  agendamentosGrupoDisponiveis = preservarVinculo ? [] : agendamentosAbertosDoClienteNoDia(cliente, new Date().toLocaleDateString('en-CA'));
  renderHorariosFora();
  state.comandaItens.forEach(i => { delete i.semPlano; limparCobertura(i); });
  renderComandaItens();
  atualizarCarteiraCliente(cliente || null);
  invalidatePreview();
}

async function identificarAgendaAntesDeFechar(cliente, ag) {
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  const comanda = comandaGuardada;
  const anteriorId = ag.cliente_id ?? null;
  const body = { clienteId: cliente ?? null, anteriorId, eventoId: anteriorId ? identificacaoAgenda?.eventoId : null, chave: genIdempotencyKey() };
  const tentativa = { cliente, agendamentoId: ag.id, comanda };
  identificandoAgenda = tentativa;
  const mesmaComanda = () => identificandoAgenda === tentativa && mesmoContexto(sessao, identidade) && comandaGuardada === comanda && state.agendamentoIdParaCheckout === ag.id;
  const enviar = () => api('/agenda/' + encodeURIComponent(ag.id) + '/identificar-cliente', { method: 'POST', body, retryOnAuth: false });
  guardarRascunho();
  updateSubmitButtonState();
  try {
    let resposta;
    try { resposta = await enviar(); }
    catch (erro) {
      if (!mesmaComanda() || (erro.status >= 400 && erro.status < 500)) throw erro;
      resposta = await enviar(); // mesma chave: se a resposta se perdeu, não altera duas vezes
    }
    if (!mesmoContexto(sessao, identidade)) return;
    // O servidor confirmou, mesmo se o operador navegou para outra comanda enquanto esperava.
    if (resposta?.id !== ag.id || resposta.cliente_id !== (cliente ?? null) || !resposta.eventoId) throw new Error('A identificação não foi confirmada.');
    stateBus.dispatchEvent(new Event('agenda:recarregar'));
    if (!mesmaComanda()) return;
    agendamentoDoRascunho = { ...ag, cliente_id: resposta.cliente_id };
    const atual = findAgendaItemById(ag.id);
    if (atual && (atual.cliente_id ?? null) === anteriorId) atual.cliente_id = resposta.cliente_id;
    const prova = { agendamentoId: ag.id, clienteId: resposta.cliente_id, eventoId: resposta.eventoId };
    identificacaoAgenda = resposta.cliente_id ? prova : null;
    state.fuzzyCliente.setValue(cliente ?? null);
    aplicarClienteMudado(cliente ?? null, true);
    if (typeof showToast === 'function') showToast({ type: 'success', title: 'Agenda atualizada', message: cliente ? 'Cliente identificado no mesmo horário.' : 'Horário sem cliente.',
      ...(cliente ? { action: { label: 'Desfazer', onClick: () => {
        if (!mesmoContexto(sessao, identidade) || comandaGuardada !== comanda || identificacaoAgenda !== prova || identificandoAgenda || fechamentoEmCurso || pendenciaExibida) return;
        state.fuzzyCliente.setValue(anteriorId);
        onCheckoutFieldChanged('cliente');
      } } } : {}) });
  } catch (erro) {
    if (!mesmaComanda()) return;
    state.fuzzyCliente.setValue(clienteDoRascunho || null);
    if (erro.status === 404 && erro.code !== 'AGENDAMENTO_NOT_FOUND' && anteriorId === null) {
      // Backend anterior: a proteção #325 segue funcionando no fechamento atômico.
      state.fuzzyCliente.setValue(cliente);
      aplicarClienteMudado(cliente, true);
      showBanner('O cliente será identificado na Agenda ao fechar a comanda.', 'info');
    } else {
      showBanner('Não confirmei a identificação na Agenda. Confira o horário e escolha de novo. ' + (erro.message || ''), 'error');
      stateBus.dispatchEvent(new Event('agenda:recarregar'));
      invalidatePreview();
    }
  } finally {
    if (identificandoAgenda === tentativa) {
      identificandoAgenda = null;
      if (mesmoContexto(sessao, identidade)) updateSubmitButtonState();
    }
  }
}

export function onCheckoutFieldChanged(campo) {
  if (campo === 'forma') {
    renderFormaChips();
    invalidatePayload();
    return;
  }
  if (campo === 'cliente') {
    const cliente = state.fuzzyCliente.getValue() || null;
    if (identificandoAgenda) {
      state.fuzzyCliente.setValue(identificandoAgenda.comanda === comandaGuardada ? identificandoAgenda.cliente : clienteDoRascunho);
      showBanner('Aguarde a atualização do cliente na Agenda.', 'info');
      return;
    }
    if (cliente !== clienteDoRascunho) {
      const ag = agendamentoDoRascunho;
      // Somente o horário originalmente anônimo ou a identificação feita por esta própria comanda.
      const unico = Boolean(state.agendamentoIdParaCheckout && ag?.id === state.agendamentoIdParaCheckout && (state.agendamentoIdsParaCheckout || []).length <= 1);
      const nossaIdentificacao = Boolean(ag && identificacaoAgenda && identificacaoAgenda.agendamentoId === ag.id && identificacaoAgenda.clienteId === ag.cliente_id);
      const identificar = unico && (ag.cliente_id == null || nossaIdentificacao || cliente === ag.cliente_id);
      const podeIdentificarJa = identificar && cliente !== (ag.cliente_id ?? null) && (cliente || nossaIdentificacao) && !ag.grupo_id && (!ag.deposit_status || ag.deposit_status === 'none') &&
        sessionPode('agenda:editar') && !fechamentoEmCurso && !pendenciaExibida;
      if (podeIdentificarJa) return identificarAgendaAntesDeFechar(cliente, ag);
      // Um titular já confirmado não pode divergir do rascunho quando não podemos alterá-lo.
      if (nossaIdentificacao && cliente !== (ag.cliente_id ?? null)) {
        state.fuzzyCliente.setValue(clienteDoRascunho);
        showBanner('O cliente da Agenda não pode ser alterado agora. Confira o horário e tente novamente.', 'warning');
        return;
      }
      if (state.agendamentoIdParaCheckout && !identificar) {
        if (!window.confirm('Trocar de cliente? Os itens ficam. O horário da agenda continua aberto, no nome de quem marcou.')) {
          state.fuzzyCliente.setValue(clienteDoRascunho);
          return;
        }
        state.agendamentoIdParaCheckout = null;
        state.agendamentoIdsParaCheckout = [];
        agendamentoDoRascunho = null;
        identificacaoAgenda = null;
        agendamentosGrupoDisponiveis = [];
        itemDaAgenda = null;
        rascunhoInicial = null;
        state.comandaItens.forEach(i => { delete i._agendamentoId; });
        renderVinculo();
        renderHorariosFora();
      }
      aplicarClienteMudado(cliente, identificar);
      return;
    }
    atualizarCarteiraCliente(cliente);
  }
  invalidatePreview();
}

function renderCheckoutTabs() {
  const tabs = document.getElementById('checkoutTabs');
  if (!tabs) return;

  Array.from(tabs.querySelectorAll('.checkout-tab-btn')).forEach(btn => {
    const isActive = btn.dataset.tab === state.checkoutTab;
    btn.classList.toggle('active', isActive);
  });
}

function renderCheckoutItems() {
  const visibleItems = getVisibleCartItems();
  // Abas antigas (removidas da tela): a lista de itens real é renderComandaItens().
  return visibleItems;
}

export function renderTipStepper() {
  const tipValue = document.getElementById('tipValue');
  if (tipValue) {
    tipValue.textContent = centsToBRL(state.tip);
  }
}

function limparResumo() {
  resumoExibido = null;
  state.currentPayload = null;
  state.currentPreview = null;
  const card = document.getElementById('cardPreview');
  if (card) card.classList.add('hidden');
  document.getElementById('coTaxaAviso')?.classList.add('hidden');
  document.getElementById('coPlanoAviso')?.classList.add('hidden');
  updateSubmitButtonState();
}

function invalidatePreview() {
  totalConfirmado = null;
  invalidatePayload();
}

// Alterar somente a forma de pagar conserva o total confirmado para as parcelas.
function invalidatePayload() {
  revisaoRascunho++;
  limparResumo();
  ocultarResultado();
  if (state.splitEnabled) updateLastSplitRowDisplay();
}

export function incrementTip() {
  state.tip = (state.tip || 0) + 100;
  renderTipStepper();
  invalidatePreview();
}

export function decrementTip() {
  if (state.tip > 0) {
    state.tip -= 100; // decrementa 1 real
    renderTipStepper();
    invalidatePreview();
  }
}

export function renderSplitToggle() {
  const toggle = document.getElementById('splitToggle');
  if (toggle) {
      toggle.setAttribute('aria-checked', state.splitEnabled ? 'true' : 'false');
  }
}

export function toggleSplitPayment() {
  state.splitEnabled = !state.splitEnabled;
  if (state.splitEnabled && state.splits.length < 2) {
    // Já abre com duas linhas: a primeira herda a forma escolhida, com metade do valor.
    const metade = Math.ceil(emDinheiro(totalParaDividir()) / 2);
    state.splits = [{ id: 's1', method: state.fuzzyForma.getValue() || '', amount: metade ? centsToBRL(metade) : '' }, { id: 's2', method: '', amount: '' }];
  }
  // Dividido: o campo de forma única sai da tela para não haver duas respostas à mesma pergunta.
  document.getElementById('coFormaField')?.classList.toggle('hidden', state.splitEnabled);
  renderSplitToggle();
  renderFormaChips();
  renderSplitRows();
  invalidatePayload();
}

// Um toque escolhe a forma. Se estava dividido, volta a ser uma só.
export function escolherForma(code) {
  if (state.splitEnabled) toggleSplitPayment();
  state.fuzzyForma.setValue(code);
  renderFormaChips();
  invalidatePayload();
}

export function definirGorjeta(centavos) {
  state.tip = Math.max(0, Math.trunc(Number(centavos)) || 0);
  renderTipStepper();
  invalidatePreview();
}

// Restante da última linha (não digitável) = total confirmado no preview - soma das outras linhas
function lastSplitRemainderCentavos(total = emDinheiro(totalParaDividir())) {
  const outrasCentavos = state.splits.slice(0, -1).reduce((sum, s) => sum + valorDaLinha(s.amount), 0);
  return total - outrasCentavos;
}

function updateLastSplitRowDisplay() {
  const lastIdx = state.splits.length - 1;
  const el = document.querySelector(`.split-row-amount[data-split-idx="${lastIdx}"]`);
  const dica = document.getElementById('splitDica');
  const total = totalParaDividir();
  const coberta = semCobranca(total, state.comandaItens);
  const semPagar = coberta || (total > 0 && !emDinheiro(total));
  const restante = lastSplitRemainderCentavos();
  if (el) el.textContent = semPagar ? 'sem cobrança' : restante > 0 ? centsToBRL(restante) : 'sem restante';
  if (dica) dica.textContent = semPagar && dividirComCarteira(total).trocoCentavos ? 'O valor vira crédito do cliente e entra em uma forma só. Desligue a divisão e escolha a forma.'
    : coberta ? (soCortesia(total, state.comandaItens) ? 'Esta comanda é cortesia.' : 'Esta comanda está coberta pelo plano.')
    : semPagar ? 'Nada a receber agora: a comanda fica no crédito ou fiado do cliente.'
    : restante > 0 ? 'A última forma recebe o restante.'
    : 'Os valores já cobrem o total. Diminua um valor ou remova uma forma.';
}

export function renderSplitRows() {
  const splitContainer = document.getElementById('splitRowsContainer');
  const splitList = document.getElementById('splitRowsList');
  if (!splitContainer || !splitList) return;

  if (!state.splitEnabled) {
    splitContainer.classList.add('hidden');
    return;
  }

  splitContainer.classList.remove('hidden');
  const formas = (state.catalog.formas_pagamento || []).filter(f => f.ativo !== false);
  const restanteCentavos = lastSplitRemainderCentavos();

  splitList.innerHTML = state.splits.map((split, idx) => {
    const isLast = idx === state.splits.length - 1;

    return `
      <div class="split-row">
        <select class="split-row-form input-light" data-split-idx="${idx}" aria-label="Forma de pagamento ${idx + 1}">
          <option value="">Selecione...</option>
          ${formas.map(f => `<option value="${escapeHtml(f.code)}" ${split.method === f.code ? 'selected' : ''}>${escapeHtml(f.label)}</option>`).join('')}
        </select>
        ${isLast ? `
          <div class="split-row-amount display-only" data-split-idx="${idx}" aria-label="Restante">${centsToBRL(Math.max(0, restanteCentavos))}</div>
        ` : `
          <input type="text" inputmode="numeric" autocomplete="off" data-mask="currency" class="split-row-input input-light" data-split-idx="${idx}" aria-label="Valor da forma ${idx + 1} em reais" value="${escapeHtml(split.amount || '')}" />
        `}
        ${state.splits.length > 2 ? `
          <button type="button" class="split-row-remove" data-split-idx="${idx}" aria-label="Remover forma ${idx + 1}">×</button>
        ` : ''}
      </div>
    `;
  }).join('');

  updateLastSplitRowDisplay();

  splitList.querySelectorAll('.split-row-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.splitIdx, 10);
      state.splits.splice(idx, 1);
      renderSplitRows();
      invalidatePayload();
    });
  });

  splitList.querySelectorAll('.split-row-form').forEach(select => {
    select.addEventListener('change', () => {
      const idx = parseInt(select.dataset.splitIdx, 10);
      state.splits[idx].method = select.value;
      invalidatePayload();
    });
  });

  splitList.querySelectorAll('.split-row-input').forEach(input => {
    input.addEventListener('input', () => {
      const idx = parseInt(input.dataset.splitIdx, 10);
      state.splits[idx].amount = input.value;
      invalidatePayload();
    });
  });
}

export function addSplitRow() {
  state.splits.push({ id: 's' + Date.now(), method: '', amount: '' });
  renderSplitRows();
  invalidatePayload();
}

export function validateSplitPayment() {
  if (!state.splitEnabled) return true; // Sem split, sempre válido
  const total = totalParaDividir();
  if (semCobranca(total, state.comandaItens) || !emDinheiro(total)) return true;
  if (state.splits.length < 2 || state.splits.some(split => !split.method)) return false;

  const outras = state.splits.slice(0, -1);
  if (outras.some(split => valorDaLinha(split.amount) <= 0)) return false;

  return lastSplitRemainderCentavos() > 0;
}

export function updateSubmitButtonState() {
  const temResumo = Boolean(resumoAtual());
  const btnFechar = document.getElementById('btnFechar');
  if (btnFechar) {
    btnFechar.disabled = fechamentoEmCurso || Boolean(identificandoAgenda) || coberturaPendente || !temResumo;
  }
  const btnSimular = document.getElementById('btnSimular');
  if (btnSimular) {
    // Sem internet, Simular não teria resposta: o botão espera, em vez de falhar depois do toque.
    const semInternet = isOfflineCheckoutBlocked();
    btnSimular.disabled = fechamentoEmCurso || Boolean(identificandoAgenda) || coberturaPendente || semInternet;
    btnSimular.textContent = semInternet ? 'Fechar quando a internet voltar' : 'Conferir o total';
  }
  renderBarraViva();
}

// F4.6: attach é sempre sugestão — nunca adiciona produto sozinho ao carrinho.
async function ensureAttachLoaded() {
  if (state.insights.attach) return state.insights.attach;
  if (!sessionPode('painel:operacional')) return null;
  try {
    const attach = await getInsightsAttach();
    state.insights.attach = attach;
    return attach;
  } catch (err) {
    return null;
  }
}

function hideAttachSuggestion() {
  const el = document.getElementById('attachSuggestion');
  if (el) el.classList.add('hidden');
}

export async function onServicoSelected(servicoId) {
  hideAttachSuggestion();
  if (!servicoId) return;
  const sessao = state.session;
  const identidade = sessionIdentity(getSession());
  const versao = versaoDoRascunho();
  const attach = await ensureAttachLoaded();
  if (!mesmoContexto(sessao, identidade) || versao !== versaoDoRascunho()) return;
  const sugestao = attach?.sugestoes?.find(s => s.servicoId === servicoId);
  const top = sugestao?.produtos?.[0];
  if (!top) return;

  const el = document.getElementById('attachSuggestion');
  const text = document.getElementById('attachSuggestionText');
  if (!el || !text) return;
  text.textContent = `Sugestão: adicionar ${top.nome}?`;
  el.dataset.produtoId = top.produtoId;
  el.classList.remove('hidden');
}

function addAttachSuggestion() {
  const el = document.getElementById('attachSuggestion');
  const produtoId = el?.dataset.produtoId;
  if (!produtoId) return;
  hideAttachSuggestion();
  adicionarNaComanda('produto', produtoId);
}

export function initCheckout() {
  const pendente = document.createElement('section');
  pendente.id = 'checkoutPendente';
  pendente.className = 'card hidden';
  pendente.innerHTML = `<h2>Fechamento pendente</h2>
    <p>A comanda pode já ter sido registrada. Para conferir ou concluir, retome a mesma tentativa.</p>
    <p id="checkoutPendenteCliente"></p>
    <p id="checkoutPendenteItens"></p>
    <p id="checkoutPendenteTotal"></p>
    <div class="checkout-actions"><button type="button" class="btn btn-primary" id="btnRetomarFechamento">Retomar fechamento pendente</button></div>`;
  document.getElementById('coGrade').before(pendente);
  document.getElementById('btnRetomarFechamento').addEventListener('click', () => enviarFechamento(true));
  onAuthContextChanged(() => {
    guardarAtivo = false; // a tela esvazia na troca de conta: isso não pode apagar o que está guardado
    pedidoDeSimulacao++;
    versaoDosAtalhos++;
    consultaDosAtalhos = null;
    atalhosProntos = false;
    delete comandaGuardada.envio;
    reparoDaAgenda = null;
    totalConfirmado = null;
    resumoExibido = null;
    clienteDoRascunho = null;
    agendamentoDoRascunho = null;
    identificacaoAgenda = null;
    identificandoAgenda = null;
    agendamentosGrupoDisponiveis = [];
    state.agendamentoIdsParaCheckout = [];
    esconderPendencia();
  });
  document.getElementById('btnRepararVinculo').addEventListener('click', repararVinculo);
  document.getElementById('btnSimular').addEventListener('click', simular);
  for (const evento of ['online', 'offline']) window.addEventListener?.(evento, updateSubmitButtonState);
  document.getElementById('btnFechar').addEventListener('click', fechar);
  document.getElementById('btnAddItem').addEventListener('click', adicionarItem);
  document.getElementById('btnDescartarComanda').addEventListener('click', descartarComanda);
  stateBus.addEventListener('comanda:carteira', invalidatePayload);
  // Campos do bloco de recebimento não passam pela barra de total.
  for (const evento of ['input', 'change', 'click']) document.getElementById('comandasCheckout').addEventListener(evento, guardarRascunho);
  document.getElementById('btnSubstituirServico').addEventListener('click', substituirServico);
  document.getElementById('coAtalhosLista').addEventListener('click', ev => {
    const btn = ev.target.closest('[data-atalho]');
    if (!btn) return;
    stateBus.dispatchEvent(new CustomEvent('comanda:adicionar', { detail: { tipo: btn.dataset.atalho, id: btn.dataset.id } }));
  });
  stateBus.addEventListener('catalog:updated', () => {
    renderAtalhos();
    renderFormaChips();
    renderComandaItens();
    if (recuperacaoPedida || !state.fuzzyForma) return;
    recuperacaoPedida = true; // primeira pintura do app, com catálogo e campos prontos
    recuperarRascunho();
  });
  stateBus.addEventListener('checkout:draft-open', () => {
    carregarAtalhos();
    renderFormaChips();
    renderBarraViva();
  });
  stateBus.addEventListener('checkout:closed', event => {
    if (!event.detail?.comandoId) return;
    versaoDosAtalhos++;
    consultaDosAtalhos = null;
    atalhosProntos = false;
    const editor = document.getElementById('comandasCheckout');
    if (state.activeTab === 'checkout' && editor && !editor.classList.contains('hidden')) carregarAtalhos();
  });
  document.getElementById('coFormaChips')?.addEventListener('click', ev => {
    const btn = ev.target.closest('[data-forma-chip]');
    if (btn && state.fuzzyForma) escolherForma(btn.dataset.formaChip);
  });
  document.getElementById('coTaxaAviso').addEventListener('click', ev => {
    const btn = ev.target.closest('#btnTrocarForma');
    if (!btn) return;
    state.fuzzyForma.setValue(btn.dataset.forma);
    renderFormaChips();
    invalidatePayload();
    simular();
  });
  document.getElementById('coItensLista').addEventListener('click', ev => {
    const semPlano = ev.target.closest('[data-sem-plano]');
    if (semPlano) dispensarPlano(Number(semPlano.dataset.semPlano));
  });

  const tabs = document.getElementById('checkoutTabs');
  if (tabs) {
    Array.from(tabs.querySelectorAll('.checkout-tab-btn')).forEach(btn => {
      btn.addEventListener('click', () => {
        state.checkoutTab = btn.dataset.tab;
        renderCheckoutTabs();
        renderCheckoutItems();
      });
    });
  }

  const tipPlusBtn = document.getElementById('tipPlusBtn');
  const tipMinusBtn = document.getElementById('tipMinusBtn');
  if (tipPlusBtn) tipPlusBtn.addEventListener('click', incrementTip);
  if (tipMinusBtn) tipMinusBtn.addEventListener('click', decrementTip);
  const splitToggle = document.getElementById('splitToggle');
  if (splitToggle) splitToggle.addEventListener('click', toggleSplitPayment);

  const addSplitRowBtn = document.getElementById('addSplitRowBtn');
  if (addSplitRowBtn) addSplitRowBtn.addEventListener('click', addSplitRow);

  document.getElementById('btnSairDaComanda').addEventListener('click', () => {
    const { duvida } = document.getElementById('btnSairDaComanda').dataset || {};
    sairDaComanda({ tipo: duvida ? 'warning' : 'success', titulo: 'Comanda fechada, ' + document.getElementById('resValor').textContent,
      mensagem: duvida ? `Confira na Agenda se o retorno das ${duvida} foi marcado.` : '' });
  });
  // Retorno marcado também encerra, a não ser que a agenda desta comanda ainda peça conserto.
  stateBus.addEventListener('retorno:marcado', ev => { if (!reparoDaAgenda) sairDaComanda(ev.detail); });

  document.getElementById('coHorariosFora')?.addEventListener('click', ev => {
    const btn = ev.target.closest('[data-incluir-horario]');
    if (btn) incluirHorario(btn.dataset.incluirHorario);
  });

  document.getElementById('btnAttachSuggestionAdd')?.addEventListener('click', addAttachSuggestion);

  // O input do FuzzyField apaga a seleção também ao digitar. Lemos de novo
  // após os listeners do campo para atualizar a última parcela e o total vivo.
  for (const id of ['coCliente', 'coServico', 'coProduto', 'coProfissional', 'coProdutoQtd']) {
    document.getElementById(id).addEventListener('input', () => {
      if (id === 'coCliente') {
        state.comandaItens.forEach(limparCobertura);
        renderComandaItens();
        queueMicrotask(() => {
          atualizarCarteiraCliente(state.fuzzyCliente?.getValue() || null);
        });
      }
      if (id === 'coCliente' || id === 'coServico') hideAttachSuggestion();
      if (id === 'coProfissional') marcarProfissionalObrigatorio(false);
      // Este listener roda antes do do FuzzyField, que só então apaga a seleção digitada por cima.
      if (id === 'coServico' || id === 'coProfissional') setTimeout(renderBarraViva, 0);
      invalidatePreview();
      queueMicrotask(() => {
        if (state.splitEnabled) updateLastSplitRowDisplay();
        renderBarraViva();
      });
    });
  }
  document.getElementById('coCliente').addEventListener('blur', event => {
    if (clienteDoRascunho && !event.target.value.trim()) onCheckoutFieldChanged('cliente');
  });
  document.getElementById('coForma').addEventListener('input', () => {
    queueMicrotask(renderFormaChips);
    invalidatePayload();
  });

  renderTipStepper();
  renderSplitToggle();
  renderSplitRows();
  renderFormaChips();
  updateSubmitButtonState();

  stateBus.addEventListener('checkout:prefill', (e) => {
    prefillCheckoutFromAgendamento(e.detail);
  });
  stateBus.addEventListener('checkout:new', () => {
    if (!state.fuzzyCliente) return;
    if (!temRascunhoCheckout()) limparRascunho();
    abrirRascunho();
  });
}

export function updateCheckoutItems() {
  renderCheckoutItems();
}

export function updateCheckoutTabs() {
  renderCheckoutTabs();
}
