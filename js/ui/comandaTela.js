// Tela de montar e fechar a comanda: blocos de um toque e janelas de escolha (protótipo aprovado em 27/12/2026).
// Só apresentação. As contas, o rascunho, a conferência e o fechamento continuam em checkout.js e contasOnda05.js.
import { state, stateBus, sessionPode } from '../state.js';
import { onAuthContextChanged } from '../api.js';
import { centsToBRL, escapeHtml, todayStr } from '../utils.js';
import { FuzzyField, BUSCA_CLIENTE } from '../components/fuzzy-field.js';
import { maskAttrs, readCents, setMasked, unmaskToCents } from '../components/number-mask.js';
import {
  adicionarNaComanda, definirGorjeta, dispensarPlano, encerrarEscolha, escolhaDeServico, formaPadrao, mudarPreco, mudarQuantidade, onCheckoutFieldChanged, planoSemResposta, precoAtual, quemFaria, quemFaz, removerItem,
  rotuloDePreco, simular, situacaoDaComanda, tabelaDoItem, textosDoItem, trocarProfissional, trocarServico, validateSplitPayment
} from './checkout.js';
import {
  anotarBaseDoRecebido, baseDoRecebido, carteiraDigitada, confirmarRecebido, consultarContaDeNovo, creditoAntesDoFiado, definirRecebido, desistirDoRecebido, editarRecebido, isOfflineCheckoutBlocked,
  perguntarRecebido, podeLancarCarteira, resumoDaConta, sugerirRecebido, usarCredito, valorDeAntes, valorInformado
} from './contasOnda05.js';
import { botoesDeAbrir, caixaFechado } from './gaveta.js';

const ATE_QUANTOS_BOTOES = 6; // acima disso, escolher pessoa é buscar pelo nome
const ESPERA_PARA_CONFERIR = 400;
const COMO_PAGA = { credito: 'no crédito', debito: 'no débito', pix: 'no Pix', dinheiro: 'em dinheiro' };

const el = id => document.getElementById(id);
const mostrar = (id, sim) => el(id).classList.toggle('hidden', !sim);
const texto = (id, t) => { if (el(id).textContent !== t) el(id).textContent = t; };
const servicos = () => state.comandaItens.map((item, i) => ({ item, i })).filter(x => x.item.tipo === 'servico');
const nomeDe = (lista, id) => (lista || []).find(x => x.id === id)?.nome;
const nomeDoColaborador = id => nomeDe(state.catalog.profissionais, id);
const rotuloDaForma = code => (state.catalog.formas_pagamento || []).find(f => f.code === code)?.label || '';
const semRepetir = lista => [...new Set(lista)];

let espera = 0;
let buscaCliente, buscaItem, buscaColaborador;
let trocandoServico = null; // índice do item que a busca de item vai trocar; null adiciona
let escolhendo = []; // itens que vão receber o colaborador escolhido
let editando = null; // índice do item aberto
let precoMostrado = null; // como a janela do item mostrou o preço: normal, plano, consultando ou indisponivel
let sugerido = null; // total que a janela do valor recebido mostra antes de alguém digitar

// ---------- Janelas ----------
function abrir(id) {
  clearTimeout(espera);
  for (const d of document.querySelectorAll('#comandasCheckout dialog[open]')) if (d.id !== id) d.close();
  if (!el(id).open) el(id).showModal();
}
const fecharJanelas = () => { for (const d of document.querySelectorAll('#comandasCheckout dialog[open]')) d.close(); };
const aberta = id => el(id).open;

function abrirCliente() {
  // Quem tem horário hoje vem primeiro; digitando, vale a busca em todos.
  const hoje = new Set((state.weekAgenda[todayStr()] || []).map(a => a.cliente_id));
  const clientes = state.catalog.clientes || [];
  buscaCliente.setItems([...clientes.filter(c => hoje.has(c.id)), ...clientes.filter(c => !hoje.has(c.id))]);
  buscaCliente.clear();
  mostrar('btnSemCliente', Boolean(state.fuzzyCliente.getValue()));
  abrir('dlgCliente');
  el('coBuscaCliente').focus();
}

function escolherCliente(id) {
  fecharJanelas();
  state.fuzzyCliente.setValue(id);
  onCheckoutFieldChanged('cliente');
}

// Trocar o serviço mantém quem fez, se a pessoa faz o novo. O preço mostrado é o dela.
const quemFicaria = (indice, servicoId) => quemFaz([servicoId]).find(p => p.id === state.comandaItens[indice]?.profissionalId)?.id || null;

function abrirBuscaDeItem(indice = null) {
  trocandoServico = indice;
  const ativos = lista => (lista || []).filter(x => x.ativo !== false);
  const quem = id => (indice === null ? quemFaria(id) : quemFicaria(indice, id));
  const deServico = ativos(state.catalog.servicos).map(s => ({ tipo: 'servico', id: s.id, nome: s.nome, preco: rotuloDePreco(s.id, quem(s.id)) }));
  const deProduto = ativos(state.catalog.produtos).map(p => ({ tipo: 'produto', id: p.id, nome: p.nome, preco: centsToBRL(p.preco_venda_centavos || 0) }));
  buscaItem.setItems(indice === null ? [...deServico, ...deProduto] : deServico);
  buscaItem.clear();
  texto('dlgItemNovoTitulo', indice === null ? 'Outro item' : 'Trocar o serviço');
  abrir('dlgItemNovo');
  el('coBuscaItem').focus();
}

function escolherItem(chave) {
  const [tipo, id] = chave.split(':');
  const indice = trocandoServico;
  fecharJanelas();
  if (indice === null) adicionar(tipo, id);
  else trocar(indice, id);
}

function trocar(indice, servicoId) {
  trocarServico(indice, servicoId);
  if (!state.comandaItens[indice]?.profissionalId) abrirColaborador([indice]);
}

function adicionar(tipo, id) {
  const indice = adicionarNaComanda(tipo, id);
  if (indice < 0) return false;
  if (tipo === 'servico' && !state.comandaItens[indice].profissionalId) abrirColaborador([indice]);
  else texto('coAtalhosMsg', textosDoItem(state.comandaItens[indice]).titulo + ' na comanda.');
  return true;
}

// ---------- Trocar ou somar (comanda guardada antes desta tela) ----------
const tituloDoServico = servicoId => textosDoItem({ tipo: 'servico', servicoId }).titulo;

function abrirEscolha() {
  const escolha = escolhaDeServico();
  if (!escolha) return;
  const { servicoId, indice } = escolha;
  const novo = tituloDoServico(servicoId);
  const opcao = (como, frase, quem) => `<button type="button" class="co-opcao co-opcao-linha" data-escolha="${como}"><span>${escapeHtml(frase)}<small>${escapeHtml([nomeDoColaborador(quem), rotuloDePreco(servicoId, quem)].filter(Boolean).join(' · '))}</small></span></button>`;
  const daAgenda = indice < 0 ? '' : tituloDoServico(state.comandaItens[indice].servicoId);
  texto('dlgEscolhaTitulo', novo);
  texto('coEscolhaNota', daAgenda ? `Foi escolhido com ${daAgenda} já na comanda, e ninguém disse se troca ou se soma.` : 'Foi escolhido antes, e ninguém disse se entra na comanda.');
  el('coEscolhaOpcoes').innerHTML = (daAgenda ? opcao('trocar', `Trocar ${daAgenda} por ${novo}`, quemFicaria(indice, servicoId)) : '') +
    opcao('somar', `Somar ${novo}`, quemFaria(servicoId)) +
    '<button type="button" class="co-opcao" data-escolha="deixar">Deixar de fora</button>';
  abrir('dlgEscolha');
}

function decidirEscolha(como) {
  const escolha = escolhaDeServico();
  fecharJanelas();
  if (!escolha) return;
  if (como === 'trocar' && escolha.indice >= 0) trocar(escolha.indice, escolha.servicoId);
  else if (como === 'somar' && !adicionar('servico', escolha.servicoId)) return;
  encerrarEscolha();
}

// ---------- Quem atendeu ----------
const candidatos = indices => {
  const itens = indices.map(i => state.comandaItens[i]).filter(Boolean);
  const deServico = itens.filter(i => i.tipo === 'servico').map(i => i.servicoId);
  const lista = quemFaz(deServico);
  const naComanda = new Set(state.comandaItens.map(i => i.profissionalId));
  return [...lista.filter(p => naComanda.has(p.id)), ...lista.filter(p => !naComanda.has(p.id))];
};

function botoesDePessoa(pessoas, atual, semNinguem) {
  const botao = (id, nome) => `<button type="button" class="co-opcao" data-colaborador="${escapeHtml(id)}" aria-pressed="${id === atual ? 'true' : 'false'}">${escapeHtml(nome)}</button>`;
  const botoes = pessoas.map(p => botao(p.id, p.nome));
  if (semNinguem) botoes.unshift(botao('', 'Sem vendedor'));
  return '<div class="co-opcoes">' + botoes.join('') + '</div>';
}

// O bloco Colaborador: com uma pessoa só, um toque vale para todos os serviços; com mais, a escolha é por serviço.
function abrirColaboradores() {
  const itens = servicos();
  const indices = itens.map(x => x.i);
  const quem = semRepetir(itens.map(x => x.item.profissionalId).filter(Boolean));
  if (quem.length < 2 && candidatos(indices).length) return abrirColaborador(indices);
  texto('dlgColaboradorTitulo', 'Quem atendeu');
  el('coColaboradorOpcoes').innerHTML = itens.map(({ item, i }) => {
    const { titulo, falta } = textosDoItem(item);
    return `<button type="button" class="co-opcao co-opcao-linha" data-colaborador-de="${i}"><span>${escapeHtml(titulo)}<small>${escapeHtml(falta ? 'Falta quem fez' : nomeDoColaborador(item.profissionalId))}</small></span></button>`;
  }).join('');
  mostrar('coBuscaColaboradorBox', false);
  texto('coColaboradorNota', '');
  abrir('dlgColaborador');
}

function abrirColaborador(indices) {
  const itens = indices.map(i => state.comandaItens[i]).filter(Boolean);
  if (!itens.length) return;
  escolhendo = indices;
  const pessoas = candidatos(indices);
  const produto = itens[0].tipo === 'produto';
  const atual = itens.every(i => i.profissionalId === itens[0].profissionalId) ? itens[0].profissionalId || '' : null;
  const nome = textosDoItem(itens[0]).titulo;
  texto('dlgColaboradorTitulo', produto ? 'Quem vendeu ' + nome : itens.length > 1 ? 'Quem atendeu' : 'Quem fez ' + nome);
  const comBusca = pessoas.length > ATE_QUANTOS_BOTOES;
  el('coColaboradorOpcoes').innerHTML = !comBusca ? botoesDePessoa(pessoas, atual, produto) : produto ? botoesDePessoa([], atual, true) : '';
  texto('coColaboradorNota', !pessoas.length ? 'Ninguém da equipe ativa faz este serviço. Isso se ajusta no cadastro da equipe.'
    : itens.length > 1 ? `Vale para os ${itens.length} serviços. Para trocar só um, toque no item.` : '');
  mostrar('coBuscaColaboradorBox', comBusca);
  if (comBusca) {
    el('coBuscaColaborador').placeholder = `Buscar entre ${pessoas.length} pessoas`;
    buscaColaborador.setItems(pessoas);
    buscaColaborador.clear();
  }
  abrir('dlgColaborador');
  if (comBusca) el('coBuscaColaborador').focus();
}

function escolherColaborador(id) {
  const indices = escolhendo;
  fecharJanelas();
  trocarProfissional(indices, id);
}

// ---------- Item ----------
const estadoDoPreco = item => (item.assinaturaId ? 'plano' : planoSemResposta(item) || 'normal');

// O campo é o preço combinado, e não o que o cliente pagou. O proprietário libera quem muda (D-150).
function blocoDePreco(item, digitado) {
  const tabela = tabelaDoItem(item);
  if (tabela === null) return '';
  const voltar = item.ajustePreco ? `<button type="button" class="co-link" id="btnPrecoDeTabela">Voltar para ${escapeHtml(centsToBRL(tabela))}</button>` : '';
  if (!sessionPode('comanda:preco')) return `<p class="co-dlg-nota">Preço: ${escapeHtml(centsToBRL(precoAtual(item)))}. Só quem o proprietário liberar muda o preço ou dá cortesia.</p>${voltar}`;
  const semResposta = planoSemResposta(item);
  if (semResposta === 'indisponivel') return `<p class="co-dlg-nota">Não deu para saber se o plano do cliente cobre este serviço. Para combinar um preço, escolha não usar o plano.</p>
    <button type="button" class="co-opcao" data-sem-plano="${editando}">Não usar o plano</button>`;
  return `<label class="co-dlg-nota" for="coItemPreco">Preço combinado. Tabela: ${escapeHtml(centsToBRL(tabela))}</label>
    <input id="coItemPreco" class="input-light co-valor-grande" enterkeyhint="done" aria-describedby="coItemPrecoNota" ${maskAttrs('currency', digitado ?? precoAtual(item))}${semResposta ? ' disabled' : ''}/>
    <p class="co-dlg-nota" id="coItemPrecoNota" role="status"></p>${voltar}`;
}

// Valor digitado que muda o preço do item. null: campo ausente ou sem mudança.
function precoDigitado() {
  const campo = el('coItemPreco');
  const item = state.comandaItens[editando];
  if (!campo || !item) return null;
  const valor = unmaskToCents(campo.value);
  return valor === precoAtual(item) ? null : valor;
}

function pintarPreco() {
  if (!el('coItemPreco')) return;
  const novo = precoDigitado();
  const consultando = el('coItemPreco').disabled;
  el('btnItemPronto').disabled = consultando && novo !== null;
  texto('coItemPrecoNota', consultando ? 'Consultando o plano do cliente…' : unmaskToCents(el('coItemPreco').value) ? 'A comissão segue este preço. Zero entra como cortesia. Se o cliente só pagou diferente, mude no total.' : 'Entra como cortesia, sem comissão.');
  texto('btnItemPronto', novo === null ? 'Pronto' : novo ? 'Usar ' + centsToBRL(novo) : 'Dar cortesia');
}

function usarPreco() {
  const novo = precoDigitado();
  if (novo !== null) mudarPreco(editando, novo);
}

function abrirItem(indice, digitado = null) {
  const item = state.comandaItens[indice];
  if (!item) return fecharJanelas();
  editando = indice;
  precoMostrado = estadoDoPreco(item);
  const { titulo } = textosDoItem({ ...item, quantidade: 1 });
  texto('dlgItemTitulo', titulo);
  const pessoas = candidatos([indice]);
  const produto = item.tipo === 'produto';
  const escolha = pessoas.length > ATE_QUANTOS_BOTOES
    ? `<button type="button" class="co-opcao co-opcao-linha" data-colaborador-de="${indice}"><span>${escapeHtml(nomeDoColaborador(item.profissionalId) || 'Escolher')}<small>${produto ? 'Quem vendeu' : 'Quem fez'}</small></span></button>`
    : `<p class="co-dlg-nota">${produto ? 'Quem vendeu' : 'Quem fez'}</p>${botoesDePessoa(pessoas, item.profissionalId || '', produto)}`;
  const quantidade = !produto ? '' : `<div class="co-quantidade" role="group" aria-label="Quantidade"><span>Quantidade</span>
    <button type="button" class="stepper-btn" data-quantidade="-1" aria-label="Diminuir"${item.quantidade < 2 ? ' disabled' : ''}>−</button><b id="coItemQuantidade">${Number(item.quantidade)}</b>
    <button type="button" class="stepper-btn" data-quantidade="1" aria-label="Aumentar">+</button></div>`;
  const plano = item.assinaturaId ? `<p class="co-dlg-nota">${escapeHtml(item.planoTexto || '')}</p><button type="button" class="co-opcao" data-sem-plano="${indice}">Não usar o plano</button>` : '';
  el('coItemCorpo').innerHTML = `${blocoDePreco(item, digitado)}${escolha}${quantidade}${plano}
    ${produto ? '' : '<button type="button" class="co-opcao" id="btnTrocarServico">Trocar o serviço</button>'}
    <div class="co-dlg-acoes"><button type="button" class="co-opcao co-opcao-perigo" data-remover-item="${indice}">Remover</button><button type="button" class="co-cta" id="btnItemPronto" data-co-fechar>Pronto</button></div>`;
  pintarPreco();
  abrir('dlgItem');
}

// ---------- Gorjeta e valor recebido ----------
function pintarGorjeta(outro = false) {
  const atalhos = [...document.querySelectorAll('[data-gorjeta]')];
  const noAtalho = atalhos.some(b => Number(b.dataset.gorjeta) === state.tip);
  const outroValor = outro || (state.tip > 0 && !noAtalho);
  for (const b of atalhos) b.setAttribute('aria-pressed', String(!outroValor && Number(b.dataset.gorjeta) === state.tip));
  el('btnOutraGorjeta').setAttribute('aria-pressed', String(outroValor));
  mostrar('coGorjetaForm', outroValor);
  mostrar('btnSemGorjeta', state.tip > 0);
  setMasked(el('coGorjetaValor'), state.tip || 0, 'cents');
}

const sugerir = total => { sugerido = total; sugerirRecebido(total); };

function abrirRecebido() {
  if (!state.comandaItens.length) return;
  if (!podeLancarCarteira()) { // só resta dizer que entrou o total: a diferença é de quem tem a permissão
    if (!carteiraDigitada().aConfirmar) return;
    mostrar('btnRecebidoExato', false);
    pintarRecebido();
    abrir('dlgRecebido');
    return;
  }
  const { recebido } = editarRecebido();
  if (recebido === null) sugerir(aReceber(situacaoDaComanda()));
  mostrar('btnRecebidoExato', recebido !== null);
  texto('btnRecebidoExato', aReceber(situacaoDaComanda()) ? 'Voltar para o total' : 'Não entrou nada');
  pintarRecebido();
  abrir('dlgRecebido');
  el('coValorRecebido').focus();
  el('coValorRecebido').select();
}

const recusado = () => !el('coDeltaErro').classList.contains('hidden');
const aReceber = s => Math.max(0, s.total - s.resgate);
function pintarRecebido() {
  const digitado = carteiraDigitada().recebido;
  const total = aReceber(situacaoDaComanda());
  const antes = valorDeAntes();
  const pode = podeLancarCarteira();
  mostrar('btnRecebidoAntes', pode && Boolean(antes) && antes !== digitado);
  texto('btnRecebidoAntes', antes ? `Antes: ${centsToBRL(antes)}. Usar de novo` : '');
  mostrar('coRecebidoSemPermissao', !pode);
  if (!pode) {
    texto('coRecebidoSemPermissao', `Antes: ${centsToBRL(antes || 0)}. Diferença do total só com quem tem a permissão.`);
    el('btnUsarRecebido').disabled = false;
    texto('btnUsarRecebido', total ? 'Entrou o total: ' + centsToBRL(total) : 'Não entrou nada');
    return;
  }
  const valor = digitado === null ? total : digitado;
  if (digitado === null && total !== sugerido && unmaskToCents(el('coValorRecebido').value) === sugerido) sugerir(total); // o plano chegou com a janela aberta
  // Campo apagado mostra R$ 0,00 sem valor nenhum: não é o total nem tudo fiado, falta digitar.
  const apagado = digitado === null && unmaskToCents(el('coValorRecebido').value) !== total;
  // Sem cliente, a pessoa informa o valor e a tela pede o cliente depois. Com cliente e sem limite, não dá para usar.
  el('btnUsarRecebido').disabled = apagado || (recusado() && Boolean(state.fuzzyCliente.getValue()));
  texto('btnUsarRecebido', apagado ? 'Digite quanto entrou' : valor ? 'Usar ' + centsToBRL(valor) : total ? 'Deixar tudo fiado' : 'Não entrou nada');
}

function usarRecebido() {
  if (el('btnUsarRecebido').disabled) return;
  const total = aReceber(situacaoDaComanda());
  if (!podeLancarCarteira()) confirmarRecebido(null, total);
  else confirmarRecebido(carteiraDigitada().recebido ?? total, total); // o valor exato também vale só para este total
  fecharJanelas();
}

// O valor foi informado para um total. Se o total muda, ele não vale mais: viraria fiado ou crédito por engano.
function conferirRecebido(s) {
  if (valorInformado() === null || carteiraDigitada().aConfirmar) return false;
  const base = aReceber(s);
  // Consulta do plano em andamento ou serviço sem quem fez: o total ainda pode mudar.
  if (s.ocupada || servicos().some(x => !x.item.profissionalId) || base === baseDoRecebido()) return false;
  if (baseDoRecebido() === null || aberta('dlgRecebido')) { anotarBaseDoRecebido(base); return false; }
  perguntarRecebido();
  return true;
}

// O crédito cobre parte do que faltava. O que entrou em dinheiro é o mesmo, então não se pergunta de novo.
function usarCreditoAntesDoFiado(s) {
  const credito = creditoAntesDoFiado();
  anotarBaseDoRecebido(aReceber(s) - credito);
  usarCredito(s.resgate + credito);
}

// ---------- O que falta para fechar ----------
function oQueFalta(s) {
  const escolha = escolhaDeServico();
  if (escolha) return [(escolha.indice < 0 ? 'Decida sobre ' : 'Trocar ou somar ') + tituloDoServico(escolha.servicoId), abrirEscolha];
  if (!state.comandaItens.length) return ['Adicione um serviço ou produto', () => { el('btnOutroItem').scrollIntoView({ block: 'center' }); el('btnOutroItem').focus({ preventScroll: true }); }];
  const semQuem = servicos().find(x => !x.item.profissionalId);
  if (semQuem) return ['Escolha quem fez ' + textosDoItem(semQuem.item).titulo, () => abrirColaborador([semQuem.i])];
  if ((s.fiado || s.troco || s.resgate) && !state.fuzzyCliente.getValue()) return [`Escolha o cliente do ${s.troco ? 'crédito' : 'fiado'}`, abrirCliente];
  if (s.resgate > s.total) return ['Reveja o crédito usado', () => abrir('dlgConta')];
  if (s.recebidoAConfirmar) return ['Confirme o valor recebido', abrirRecebido];
  if (recusado()) return ['Reveja o valor recebido', abrirRecebido];
  if (s.fiado && creditoAntesDoFiado()) return [`Usar ${centsToBRL(creditoAntesDoFiado())} do crédito`, () => usarCreditoAntesDoFiado(s)];
  if (!s.agora) return null; // com troco guardado, até a comanda coberta pelo plano tem forma
  // Nada a receber pela comanda: o que entrou vira crédito inteiro, e o caixa registra em uma forma só.
  if (state.splitEnabled && s.troco === s.agora) return ['Escolha uma forma só', () => abrir('dlgPagamento')];
  if (state.splitEnabled) return validateSplitPayment() ? null : ['Complete a divisão do pagamento', () => abrir('dlgPagamento')];
  return state.fuzzyForma.getValue() ? null : ['Escolha a forma de pagamento', () => abrir('dlgPagamento')];
}

function textoDeFechar(s) {
  if (s.semCobranca && !s.troco) return s.cortesia ? 'Fechar como cortesia' : 'Fechar pelo plano';
  if (!s.agora) return s.fiado ? 'Fechar tudo no fiado' : 'Fechar com o crédito do cliente';
  const forma = state.fuzzyForma.getValue();
  const como = state.splitEnabled ? `em ${state.splits.length} formas` : COMO_PAGA[forma] || '· ' + rotuloDaForma(forma);
  return `Fechar ${centsToBRL(s.agora)} ${como}`;
}

// ---------- Pintura ----------
function pintarBlocos(s) {
  const clienteId = state.fuzzyCliente.getValue();
  const vinculo = !el('coVinculo').classList.contains('hidden');
  texto('coTileClienteNome', nomeDe(state.catalog.clientes, clienteId) || (clienteId ? 'Cliente selecionado' : 'Escolher'));
  el('coTileClienteNome').classList.toggle('co-vazio', !clienteId);
  mostrar('coTileClienteInfo', !vinculo);
  texto('coTileClienteInfo', clienteId ? 'Sem horário na comanda' : 'Opcional');

  const itens = servicos();
  const quem = semRepetir(itens.map(x => x.item.profissionalId).filter(Boolean)).map(nomeDoColaborador).filter(Boolean);
  mostrar('coTileColaborador', itens.length > 0);
  texto('coTileColaboradorNome', !quem.length ? 'Escolher' : quem.length > 2 ? quem[0] + ' e mais ' + (quem.length - 1) : quem.join(' e '));
  el('coTileColaboradorNome').classList.toggle('co-vazio', !quem.length);
  texto('coTileColaboradorInfo', itens.length > 1 ? itens.length + ' serviços' : 'Fez o serviço');

  const temItens = state.comandaItens.length > 0;
  const nadaAgora = temItens && !s.agora;
  el('coTilePagamento').disabled = !temItens || nadaAgora;
  texto('coTilePagamentoNome', s.semCobranca && temItens && !s.troco ? (s.cortesia ? 'Cortesia' : 'Coberto pelo plano') : nadaAgora && s.fiado ? 'Tudo fiado' : nadaAgora && s.resgate ? 'Crédito do cliente'
    : state.splitEnabled ? 'Dividido' : rotuloDaForma(state.fuzzyForma.getValue() || formaPadrao()) || 'Escolher');
  texto('coTilePagamentoInfo', nadaAgora ? 'Nada a receber' : state.splitEnabled ? state.splits.map(x => rotuloDaForma(x.method) || '?').join(' + ') : '');
  mostrar('coTilePagamentoTaxa', s.taxa > 0);
  texto('coTilePagamentoTaxa', s.taxa > 0 ? 'Taxa ' + centsToBRL(s.taxa) : '');

  el('coTileGorjeta').disabled = !temItens && !state.tip;
  texto('coTileGorjetaValor', state.tip ? centsToBRL(state.tip) : 'Adicionar');
  el('coTileGorjetaValor').classList.toggle('co-vazio', !state.tip);
}

// Sem saldo e sem fiado, a linha não aparece. Se a consulta falha, ela avisa: sumir pareceria zero.
function pintarConta(s) {
  const conta = resumoDaConta();
  const aparece = Boolean(conta && (conta.erro || conta.divida || conta.usado || (conta.saldo && s.total)));
  mostrar('coLinhaConta', aparece);
  if (!aparece) return;
  const { erro, saldo, divida, usado, podeUsar } = conta;
  texto('btnLinhaConta', erro ? 'Não consegui ver o saldo do cliente' : usado ? 'Crédito usado: − ' + centsToBRL(usado)
    : [divida ? 'Deve ' + centsToBRL(divida) : '', saldo ? 'Saldo ' + centsToBRL(saldo) : ''].filter(Boolean).join(' · '));
  el('coLinhaConta').classList.toggle('co-linha-aviso', Boolean(erro || (divida && !usado)));
  mostrar('btnLinhaContaUsar', Boolean(erro || usado || (saldo && podeUsar && s.total && !s.incerto)));
  texto('btnLinhaContaUsar', erro ? 'Tentar de novo' : usado ? 'Desfazer' : 'Usar');
}

function pintarBarra(s) {
  const falta = oQueFalta(s);
  const temItens = state.comandaItens.length > 0;
  const semInternet = isOfflineCheckoutBlocked();
  const podeInformar = temItens && podeLancarCarteira() && !s.incerto;
  el('btnValorRecebido').disabled = !podeInformar;
  const diferenca = s.troco ? `Sobram ${centsToBRL(s.troco)}: vira crédito` : s.fiado ? `Faltam ${centsToBRL(s.fiado)}${recusado() || creditoAntesDoFiado() ? '' : ': vira fiado'}` : podeInformar ? 'Valor recebido' : '';
  texto('coTotalDif', diferenca);
  el('coTotalDif').classList.toggle('co-dif-fiado', s.fiado > 0);
  texto('coTelaAviso', !s.recebidoAConfirmar ? '' : temItens ? 'A comanda mudou. Diga quanto entrou.' : `Esta comanda tinha ${centsToBRL(valorDeAntes() || 0)} de valor recebido.`);
  mostrar('coTelaAviso', s.recebidoAConfirmar);

  mostrar('btnFalta', Boolean(falta) && !s.pendente);
  if (falta) texto('btnFalta', falta[0]);
  const caixaParado = !falta && !s.pendente && !s.fechando && caixaFechado() && sessionPode('caixa:fechar');
  mostrar('coCaixaFechado', caixaParado);
  mostrar('btnFechar', !falta && !caixaParado && (s.conferido || s.fechando));
  mostrar('btnSimular', !falta && !caixaParado && !s.conferido && !s.fechando);
  if (s.conferido && !s.fechando) texto('btnFechar', textoDeFechar(s));
  const automatica = !semInternet && !s.parada && !s.pendente;
  el('btnSimular').classList.toggle('co-cta-espera', automatica || semInternet);
  if (!falta && automatica) { texto('btnSimular', 'Conferindo…'); el('btnSimular').disabled = true; }
  return falta;
}

const telaAberta = () => state.activeTab === 'checkout' && !el('comandasCheckout').classList.contains('hidden') && !el('coGrade').classList.contains('co-fechada');

function pintar() {
  if (!state.fuzzyCliente || !state.fuzzyForma) return;
  const s = situacaoDaComanda();
  if (conferirRecebido(s)) return; // já pediu nova pintura
  pintarBlocos(s);
  pintarConta(s);
  const falta = pintarBarra(s);
  if (aberta('dlgRecebido')) pintarRecebido();
  // A consulta do plano começou, respondeu ou falhou com o item aberto: a janela mostra o estado de agora.
  const itemAberto = aberta('dlgItem') ? state.comandaItens[editando] : null;
  if (itemAberto && estadoDoPreco(itemAberto) !== precoMostrado) abrirItem(editando, precoDigitado());
  // Comanda completa: o total é conferido no servidor sem ninguém pedir. Fechar continua sendo um toque.
  clearTimeout(espera);
  if (falta || s.conferido || s.ocupada || s.pendente || s.parada || isOfflineCheckoutBlocked() || !telaAberta() || document.querySelector('#comandasCheckout dialog[open]')) return;
  espera = setTimeout(() => { if (telaAberta()) simular(); }, ESPERA_PARA_CONFERIR);
}

export function initComandaTela() {
  const paraRotulo = { valueFn: x => x.id, fixa: true };
  buscaCliente = new FuzzyField('coBuscaCliente', [], { ...paraRotulo, labelFn: c => c.nome, busca: BUSCA_CLIENTE, onSelect: escolherCliente,
    detalheFn: c => [c.apelido, BUSCA_CLIENTE.fone(c) ? 'final ' + String(BUSCA_CLIENTE.fone(c)).replace(/\D/g, '').slice(-4) : ''].filter(Boolean).join(' · ') });
  buscaItem = new FuzzyField('coBuscaItem', [], { fixa: true, valueFn: x => x.tipo + ':' + x.id, labelFn: x => x.nome, detalheFn: x => x.preco, onSelect: escolherItem });
  buscaColaborador = new FuzzyField('coBuscaColaborador', [], { ...paraRotulo, labelFn: p => p.nome, onSelect: escolherColaborador });

  // Desenha uma vez por rodada de eventos.
  let marcada = false;
  stateBus.addEventListener('comanda:tela', () => {
    if (marcada) return;
    marcada = true;
    queueMicrotask(() => { marcada = false; pintar(); });
  });
  stateBus.addEventListener('comanda:adicionar', ({ detail }) => adicionar(detail.tipo, detail.id));
  onAuthContextChanged(() => { clearTimeout(espera); fecharJanelas(); });
  stateBus.addEventListener('checkout:draft-open', pintar);
  stateBus.addEventListener('gaveta:status', () => { el('coCaixaAbrir').innerHTML = caixaFechado() ? botoesDeAbrir('co') : ''; pintar(); });

  const toque = (id, fn) => el(id).addEventListener('click', fn);
  toque('coTileCliente', abrirCliente);
  toque('btnSemCliente', () => escolherCliente(null));
  toque('coTileColaborador', abrirColaboradores);
  toque('btnOutroItem', () => abrirBuscaDeItem());
  toque('coTilePagamento', () => abrir('dlgPagamento'));
  toque('coTileGorjeta', () => { pintarGorjeta(); abrir('dlgGorjeta'); });
  toque('btnFalta', () => oQueFalta(situacaoDaComanda())?.[1]());
  toque('btnLinhaConta', () => abrir('dlgConta'));
  toque('btnLinhaContaUsar', () => {
    const conta = resumoDaConta();
    if (conta?.erro) consultarContaDeNovo();
    else usarCredito(conta?.usado ? 0 : null);
  });
  toque('btnMaisComanda', () => {
    el('btnVerConta').disabled = !state.fuzzyCliente.getValue();
    el('btnVerDinheiro').disabled = !situacaoDaComanda().conferido;
    abrir('dlgMais');
  });
  toque('btnVerConta', () => abrir('dlgConta'));
  toque('btnVerDinheiro', () => abrir('dlgDinheiro'));
  toque('btnDescartarComanda', fecharJanelas);
  toque('btnValorRecebido', abrirRecebido);
  toque('btnUsarRecebido', usarRecebido);
  toque('btnRecebidoAntes', () => { definirRecebido(valorDeAntes()); el('coValorRecebido').focus(); });
  toque('btnRecebidoExato', () => { confirmarRecebido(null); fecharJanelas(); });
  el('coValorRecebido').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); if (carteiraDigitada().recebido ?? aReceber(situacaoDaComanda())) usarRecebido(); } }); // tudo fiado ou nada recebido, só pelo botão
  // Cancelar, Esc ou tocar fora devolve o que valia antes.
  el('dlgRecebido').addEventListener('close', desistirDoRecebido);

  // Um toque na forma resolve e fecha; dividir continua na janela até "Pronto".
  toque('coFormaChips', ev => { if (ev.target.closest('[data-forma-chip]')) fecharJanelas(); });
  el('dlgGorjeta').addEventListener('click', ev => {
    const atalho = ev.target.closest('[data-gorjeta]');
    if (atalho) { definirGorjeta(Number(atalho.dataset.gorjeta)); fecharJanelas(); }
  });
  toque('btnOutraGorjeta', () => { pintarGorjeta(true); el('coGorjetaValor').focus(); el('coGorjetaValor').select(); });
  toque('btnSemGorjeta', () => { definirGorjeta(0); fecharJanelas(); });
  for (const id of ['tipMinusBtn', 'tipPlusBtn']) toque(id, () => pintarGorjeta(true));
  el('coGorjetaForm').addEventListener('submit', ev => { ev.preventDefault(); definirGorjeta(readCents(el('coGorjetaValor'))); fecharJanelas(); });

  toque('coItensLista', ev => { const linha = ev.target.closest('[data-item]'); if (linha) abrirItem(Number(linha.dataset.item)); });
  toque('coItemCorpo', ev => {
    const alvo = seletor => ev.target.closest(seletor);
    const item = state.comandaItens[editando];
    if (alvo('#btnItemPronto')) usarPreco();
    else if (alvo('#btnPrecoDeTabela')) { mudarPreco(editando, null); abrirItem(editando); }
    else if (alvo('[data-remover-item]')) { fecharJanelas(); removerItem(editando); }
    else if (alvo('[data-quantidade]')) { mudarQuantidade(editando, item.quantidade + Number(alvo('[data-quantidade]').dataset.quantidade)); abrirItem(editando); }
    else if (alvo('[data-sem-plano]')) { fecharJanelas(); dispensarPlano(editando); }
    else if (alvo('#btnTrocarServico')) abrirBuscaDeItem(editando);
    else if (alvo('[data-colaborador]')) { const digitado = precoDigitado(); trocarProfissional([editando], alvo('[data-colaborador]').dataset.colaborador); abrirItem(editando, digitado); }
    else if (alvo('[data-colaborador-de]')) abrirColaborador([editando]);
  });
  el('coItemCorpo').addEventListener('input', pintarPreco);
  el('coItemCorpo').addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' || ev.target.id !== 'coItemPreco') return;
    ev.preventDefault();
    if (unmaskToCents(ev.target.value)) { usarPreco(); fecharJanelas(); } // cortesia, só pelo botão
  });
  toque('coColaboradorOpcoes', ev => {
    const pessoa = ev.target.closest('[data-colaborador]');
    const servico = ev.target.closest('[data-colaborador-de]');
    if (pessoa) escolherColaborador(pessoa.dataset.colaborador);
    else if (servico) abrirColaborador([Number(servico.dataset.colaboradorDe)]);
  });

  toque('coEscolhaOpcoes', ev => { const opcao = ev.target.closest('[data-escolha]'); if (opcao) decidirEscolha(opcao.dataset.escolha); });

  for (const janela of document.querySelectorAll('#comandasCheckout dialog')) {
    janela.addEventListener('click', ev => { if (ev.target === janela || ev.target.closest('[data-co-fechar]')) janela.close(); });
    // No campo de busca, o primeiro Esc só limparia o texto: aqui ele fecha a janela, como nas outras.
    janela.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.preventDefault(); janela.close(); } });
    janela.addEventListener('close', pintar);
  }
  for (const evento of ['online', 'offline']) window.addEventListener(evento, pintar);
}
