// Caixa por período (D-155, protótipo adotado em 28/12/2026): abrir, retirar, colocar, conferir, fechar e reabrir.
// O servidor calcula e decide; aqui só se pergunta e se mostra. Quem conta às cegas (D-099) nunca recebe o esperado.
// Até a primeira abertura da empresa nada muda: a tela de um dia (caixa.js) continua inteira.
import { api, onAuthContextChanged, StaleContextError } from '../api.js';
import { stateBus, sessionPode } from '../state.js';
import { escapeHtml, centsToBRL, genIdempotencyKey, hojeNoSalao } from '../utils.js';
import { maskAttrs, readCents, setMasked } from '../components/number-mask.js';
import { showToast } from './toast.js';
import { atualizarCaixa } from './caixa.js';

const el = id => document.getElementById(id);
const FUSO = 'America/Sao_Paulo';
const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const DESTINOS = [['cofre', 'Cofre'], ['banco', 'Banco'], ['dono', 'Dono']];
const OPCOES = {
  abrir: ['Usaram como troco', 'Contaram errado no fechamento', 'Não sei'],
  fechar: ['Troco errado', 'Retirada sem registro', 'Não sei'],
  reabrir: ['Contei errado', 'Esqueci uma retirada', 'Fechei antes da hora'],
  retirar: ['Depósito no banco', 'Compra', 'Pagamento da equipe', 'Outro'],
  colocar: ['Troco do cofre', 'Troca de notas', 'Outro']
};
const CEDULAS = [100, 50, 20, 10, 5, 2];

let dados = null;          // última resposta de /caixa/atual
let carregadoEm = 0;
let consulta = 0;
let J = null;              // janela aberta: { nome, ...o que a pessoa já respondeu }
let duvida = null;         // fechamento enviado sem resposta: o mesmo pedido, com a mesma chave
let enviando = false;
let comandaPorFechar = () => false;
const chaves = new Map();  // pedido ainda sem resposta → chave, para repetir sem gravar duas vezes

const podeVer = () => sessionPode('caixa:conferir');
const podeOperar = () => sessionPode('caixa:fechar');
const gestao = () => Boolean(dados && !dados.contagemCega);
export const caixaEmUso = () => Boolean(dados && dados.situacao !== 'nunca_aberto');
export const caixaFechado = () => dados?.situacao === 'fechado';

// ---------- Textos ----------
const diaDe = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: FUSO });
const horaDe = iso => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' });
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
function diaFalado(iso) {
  const dia = diaDe(iso);
  const passou = diasEntre(dia, hojeNoSalao());
  if (passou === 0) return 'hoje';
  if (passou === 1) return 'ontem';
  return `${SEMANA[new Date(`${dia}T12:00:00Z`).getUTCDay()]}, ${Number(dia.slice(8))}/${Number(dia.slice(5, 7))}`;
}
const quando = iso => (diaFalado(iso) === 'hoje' ? `às ${horaDe(iso)}` : `${diaFalado(iso)} às ${horaDe(iso)}`);
function haQuanto(iso) {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4));
  if (min < 1) return 'instantes';
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h`;
  const dias = diasEntre(diaDe(iso), hojeNoSalao());
  return `${dias} ${dias === 1 ? 'dia' : 'dias'}`;
}
const diferenca = c => (c === 0 ? 'Bateu certinho' : c < 0 ? `Faltaram ${centsToBRL(-c)}` : `Sobraram ${centsToBRL(c)}`);
const pessoa = n => n || 'Alguém';
const linha = (rotulo, valor, nota = '') => `<div class="gv-linha"><span>${escapeHtml(rotulo)}${nota ? `<small>${escapeHtml(nota)}</small>` : ''}</span><b>${escapeHtml(valor)}</b></div>`;
const aviso = (titulo, texto, id = '') => `<div class="gv-aviso"${id ? ` id="${id}"` : ''}><b>${escapeHtml(titulo)}</b>${escapeHtml(texto)}</div>`;

// ---------- Servidor ----------
// Sessão vencida, limite de uso e falta de resposta não dizem se gravou.
const recusou = err => err.status >= 400 && err.status < 500 && ![401, 408, 425, 429].includes(err.status);
async function gravar(rota, corpo) {
  const pedido = rota + JSON.stringify(corpo);
  if (!chaves.has(pedido)) chaves.set(pedido, genIdempotencyKey());
  try {
    const r = await api(rota, { method: 'POST', body: { ...corpo, idempotencyKey: chaves.get(pedido) } });
    chaves.delete(pedido);
    return r;
  } catch (err) {
    if (recusou(err)) chaves.delete(pedido);
    throw err;
  }
}

export async function atualizarGaveta() {
  if (!podeVer()) return;
  const esta = ++consulta;
  try {
    const r = await api('/caixa/atual');
    if (esta !== consulta) return;
    dados = r;
    carregadoEm = Date.now();
    if (duvida && !(r.situacao === 'aberto' && r.periodo.id === duvida.periodoId)) duvida = null;
    pintar();
  } catch (err) {
    if (esta !== consulta || err instanceof StaleContextError) return;
    const erro = el('gavetaErro');
    if (erro) erro.textContent = dados ? 'Sem resposta do servidor. O que está abaixo pode ter mudado.' : err.message;
  }
}
async function depoisDeGravar() {
  await atualizarGaveta();
  atualizarCaixa();
}

// ---------- Tela ----------
function pintar() {
  const erro = el('gavetaErro');
  erro.textContent = '';
  const card = el('cardCaixa');
  card.classList.toggle('gv-em-uso', caixaEmUso());
  card.classList.toggle('gv-cego', Boolean(dados.contagemCega));
  el('gaveta').innerHTML = dados.situacao === 'aberto' ? telaAberto() : telaFechado();
  stateBus.dispatchEvent(new CustomEvent('gaveta:status', { detail: {
    situacao: dados.situacao, abertoPor: dados.periodo?.abertoPor || null, abertoEm: dados.periodo?.abertoEm || null, ficaCentavos: dados.sugeridoCentavos
  } }));
}

export const botoesDeAbrir = (pre = 'gv') => (!podeOperar() ? '' : dados.sugeridoCentavos !== null
  ? `<button type="button" class="co-cta" data-gv="abrir-certo" id="${pre}AbrirCerto">Abrir caixa: contei ${centsToBRL(dados.sugeridoCentavos)}</button>
     <button type="button" class="co-opcao" data-gv="janela" data-v="abrir" id="${pre}AbrirOutro">Contei outro valor</button>`
  : `<button type="button" class="co-cta" data-gv="janela" data-v="abrir" id="${pre}AbrirOutro">Contar e abrir</button>`);

function telaFechado() {
  const u = dados.ultimoFechamento;
  if (!u) return `<div class="gv-bloco"><h3>Caixa ainda não aberto</h3><p class="gv-nota">Conte a gaveta para começar. Depois disso, comanda só fecha com o caixa aberto.</p></div>${botoesDeAbrir()}`;
  return `<p class="gv-nota" id="gvSituacao" data-situacao="fechado">Fechado por ${escapeHtml(pessoa(u.fechadoPor))}, ${quando(u.fechadoEm)}</p>
    <div class="gv-bloco"><h3>Deve ter na gaveta</h3><div class="gv-valor" id="gvSugerido">${centsToBRL(dados.sugeridoCentavos)}</div><p class="gv-nota">Foi o que ficou no último fechamento.</p></div>
    <button type="button" class="co-opcao co-opcao-linha" data-gv="janela" data-v="ultimo" id="gvUltimo"><span>Último fechamento<small>${diferenca(u.diferencaCentavos)}${u.saiCentavos ? `. Saíram ${centsToBRL(u.saiCentavos)}` : ''}</small></span></button>
    ${botoesDeAbrir()}`;
}

const ROTULOS = { venda: 'Comanda', estorno: 'Devolução ao cliente', recebimento: 'Recebimento de carteira', conferencia: 'Conferência sem fechar', reabertura: 'Caixa reaberto', saida_fechamento: 'Saiu no fechamento' };
function linhaDoMovimento(m) {
  const oQue = escapeHtml(m.motivo && m.tipo !== 'reabertura' ? m.motivo : ROTULOS[m.tipo]);
  const nota = [m.em ? horaDe(m.em) : '', m.autor ? escapeHtml(m.autor) : '', m.tipo === 'reabertura' ? escapeHtml(m.motivo) : '', m.destino ? `para ${escapeHtml(m.destino)}` : '',
    m.tipo === 'conferencia' && m.diferencaCentavos !== undefined ? diferenca(m.diferencaCentavos) : '', m.desfeita ? 'Desfeita' : ''].filter(Boolean).join('. ');
  const miolo = `<span>${m.desfeita ? `<s>${oQue}</s>` : oQue}<small>${nota}</small></span>${m.valorCentavos === null ? '' : `<b>${centsToBRL(m.valorCentavos)}</b>`}`;
  const desfaz = ['retirada', 'reforco'].includes(m.tipo) && !m.desfeita && sessionPode('caixa:movimentar') && (gestao() || m.meu);
  return desfaz ? `<button type="button" class="gv-linha" data-gv="janela" data-v="movimento" data-id="${escapeHtml(m.id)}" data-tipo="${m.tipo}">${miolo}</button>`
    : `<div class="gv-linha" data-tipo="${m.tipo}">${miolo}</div>`;
}
function listaDeMovimentos(movimentos, variosDias) {
  if (!movimentos.length) return '<p class="gv-nota">Nada ainda.</p>';
  let dia = null;
  return [...movimentos].reverse().map(m => {
    const d = m.em ? diaDe(m.em) : null;
    const titulo = variosDias && d && d !== dia ? `<h4>${diaFalado(m.em)}</h4>` : '';
    dia = d || dia;
    return titulo + linhaDoMovimento(m);
  }).join('');
}

function telaAberto() {
  const p = dados.periodo;
  const dias = diasEntre(diaDe(p.abertoEm), hojeNoSalao());
  const conferiuHoje = p.movimentos.some(m => m.tipo === 'conferencia' && diaDe(m.em) === hojeNoSalao());
  const mexe = sessionPode('caixa:movimentar');
  return `<p class="gv-nota" id="gvSituacao" data-situacao="aberto">Aberto por ${escapeHtml(pessoa(p.abertoPor))}, ${quando(p.abertoEm)}</p>
    ${duvida ? `<div class="gv-aviso" id="gvDuvida"><b>Não sei se o fechamento foi gravado</b>A resposta não chegou. Conferir envia o mesmo pedido, e ele grava uma vez só.<button type="button" class="co-opcao" data-gv="conferir-envio">Conferir agora</button></div>` : ''}
    <div class="gv-bloco">${gestao() ? `<h3>Deve ter na gaveta</h3><div class="gv-valor" id="gvEsperado" data-centavos="${p.esperadoCentavos}">${centsToBRL(p.esperadoCentavos)}</div>`
      : `<h3>Caixa aberto há</h3><div class="gv-valor" id="gvTempo">${haQuanto(p.abertoEm)}</div>`}
      <p class="gv-nota">Fundo contado na abertura: ${centsToBRL(p.fundoCentavos)}</p>
      ${gestao() && p.foraDaGavetaCentavos ? `<p class="gv-nota">Pix e cartão: ${centsToBRL(p.foraDaGavetaCentavos)}, fora da gaveta</p>` : ''}
      ${dias > 0 ? '<p class="gv-nota">Pode continuar aberto. Cada venda fica no próprio dia nos relatórios.</p>' : ''}</div>
    ${dias > 0 && !conferiuHoje && podeOperar() ? '<div class="gv-aviso" id="gvLembrete"><b>Conferir antes de seguir?</b>Se faltar dinheiro, fica fácil saber de que dia foi.<button type="button" class="co-opcao" data-gv="janela" data-v="conferir">Conferir</button></div>' : ''}
    ${mexe ? `<div class="gv-par"><button type="button" class="co-opcao" data-gv="janela" data-v="retirar" id="gvRetirar">Retirar<small>Sai da gaveta</small></button>
      <button type="button" class="co-opcao" data-gv="janela" data-v="colocar" id="gvColocar">Colocar<small>Troco, reforço</small></button></div>` : ''}
    <div class="gv-bloco"><h3>${gestao() ? 'O que mexeu na gaveta' : 'O que você registrou'}</h3>${listaDeMovimentos(p.movimentos, dias > 0)}
      ${podeOperar() ? '<button type="button" class="co-link gv-solto" data-gv="janela" data-v="conferir" id="gvConferir">Conferir sem fechar</button>' : ''}</div>
    ${podeOperar() ? `<button type="button" class="co-cta" data-gv="janela" data-v="fechar" id="gvFechar"${duvida ? ' disabled' : ''}>Fechar caixa</button>` : ''}`;
}

// ---------- Janelas ----------
const botaoDeEscolha = (acao, valor, rotulo, sel) => `<button type="button" class="co-opcao" data-gv="${acao}" data-v="${escapeHtml(valor)}" aria-pressed="${sel}">${escapeHtml(rotulo)}</button>`;
const opcoesDe = lista => `<div class="gv-escolhas">${OPCOES[lista].map(m => botaoDeEscolha('causa', m, m, J.causa === m)).join('')}</div>`;
const campoDoValor = rotulo => `<label class="gv-campo" for="gvCont">${escapeHtml(rotulo)}<input id="gvCont" class="input-light co-valor-grande" ${maskAttrs('currency', J.contado, { unit: 'cents', optional: true })}/></label>`;
const campoDaCedula = n => `<label for="gvCed${n}">R$ ${n} ×<input id="gvCed${n}" class="input-light" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="0" data-cedula="${n}"/></label>`;
const porCedula = () => (J.cedulas
  ? `<div class="gv-cedulas">${CEDULAS.map(campoDaCedula).join('')}</div>
     <label class="gv-campo" for="gvMoedas">Moedas<input id="gvMoedas" class="input-light" ${maskAttrs('currency', null, { optional: true })}/></label>`
  : '<button type="button" class="co-link gv-solto" data-gv="cedulas" id="gvPorCedula">Somar por cédula</button>');
const explicar = rotulo => `<label class="gv-campo" for="gvTexto">${escapeHtml(rotulo)}<input id="gvTexto" class="input-light" maxlength="200" autocomplete="off" value="${escapeHtml(J.texto || '')}"/></label>`;
const linhaDaCausa = u => (u.motivo ? linha('Motivo', u.motivo) : '');
const resumoDoFechamento = u => `<div class="gv-bloco" id="gvResumo">${linha('Abriu', pessoa(u.abertoPor), quando(u.abertoEm))}${linha('Fechou', pessoa(u.fechadoPor), quando(u.fechadoEm))}
  ${linha('Dinheiro contado', centsToBRL(u.contadoCentavos), u.primeiraContagemCentavos !== null && u.primeiraContagemCentavos !== u.contadoCentavos ? `Primeira contagem: ${centsToBRL(u.primeiraContagemCentavos)}` : '')}
  ${linha('Deveria ter', centsToBRL(u.esperadoCentavos))}${linha('Fica na gaveta', centsToBRL(u.ficaCentavos))}${u.saiCentavos ? linha(`Sai para ${u.destino}`, centsToBRL(u.saiCentavos)) : ''}
  ${linhaDaCausa(u)}</div>`;

const ficaNaGaveta = () => Math.min(J.contado || 0, J.fica === 'tudo' ? J.contado || 0 : J.fica === 'outro' ? J.ficaValor || 0 : dados.periodo.fundoCentavos);
const textoDoMotivo = () => {
  const t = (J.texto || '').trim();
  if (J.causa === 'Compra') return `Compra: ${t}`;
  if (J.causa === 'Outro') return t;
  return J.causa ? (t ? `${J.causa}: ${t}` : J.causa) : null;
};
const faltaTexto = () => ['Outro', 'Compra'].includes(J.causa) && (J.texto || '').trim().length < 3;
const diferencaDaAbertura = () => (dados.sugeridoCentavos === null || J.contado === null ? 0 : J.contado - dados.sugeridoCentavos);

// Cada janela: título, corpo e a parte que muda enquanto a pessoa digita (sem tocar no campo em foco).
const JANELAS = {
  fechado: { cabeca: () => 'O caixa está fechado', corpo: () => `<p class="gv-nota">Abra aqui mesmo para continuar. Nada do que você lançou se perde.</p>
    ${dados.sugeridoCentavos !== null ? `<div class="gv-bloco"><h3>Deve ter na gaveta</h3><div class="gv-valor">${centsToBRL(dados.sugeridoCentavos)}</div></div>` : ''}${botoesDeAbrir('dlg')}` },
  abrir: { cabeca: () => 'Abrir o caixa', corpo: () => campoDoValor('Dinheiro na gaveta agora') + porCedula(), vivo: () => {
    const d = diferencaDaAbertura();
    return (d ? `${aviso(diferenca(d), 'Não conta contra a pessoa que abre. Fica registrado para a gestão.', 'gvDiferencaAbertura')}<p class="gv-pergunta">O que pode ter sido?</p>${opcoesDe('abrir')}` : '')
      + enviar(J.contado === null ? 'Abrir caixa' : `Abrir com ${centsToBRL(J.contado)}`, J.contado !== null && (!d || J.causa));
  } },
  fechar: { cabeca: () => (J.etapa === 3 ? 'Ainda não bateu' : J.etapa === 2 ? 'Conte de novo' : 'Fechar caixa'), corpo: () => {
    if (J.etapa === 3) return aviso(J.diferenca !== undefined ? diferenca(J.diferenca) : 'O valor contado é diferente do registrado', 'As contagens ficam guardadas.', 'gvNaoBateu')
      + `<p class="gv-pergunta">O que pode ter sido?</p>${opcoesDe('fechar')}${explicar('Se quiser, explique')}`;
    return (J.etapa === 2 ? aviso('Não bateu', J.diferenca !== undefined ? `Você contou ${centsToBRL(J.primeira)}. Deveria ter ${centsToBRL(J.primeira - J.diferenca)}.` : 'Conte mais uma vez, com calma.', 'gvNaoBateu')
      : comandaPorFechar() ? aviso('Há uma comanda por fechar neste aparelho', 'Com o caixa fechado, ela só fecha depois de abrir de novo.') : '') + campoDoValor('Notas e moedas na gaveta') + porCedula();
  }, vivo: () => {
    if (J.etapa === 3) return enviar(`Fechar com ${centsToBRL(J.contado)}`, J.causa);
    if (J.contado === null) return enviar('Fechar caixa', false);
    const sai = J.contado - ficaNaGaveta();
    return `<p class="gv-pergunta">Quanto fica na gaveta</p><div class="gv-escolhas">${[['fundo', centsToBRL(Math.min(J.contado, dados.periodo.fundoCentavos))], ['tudo', 'Tudo'], ['outro', 'Outro']].map(([v, r]) => botaoDeEscolha('fica', v, r, J.fica === v)).join('')}</div>
      ${J.fica === 'outro' ? `<label class="gv-campo" for="gvFica">Fica na gaveta<input id="gvFica" class="input-light" ${maskAttrs('currency', J.ficaValor, { unit: 'cents', optional: true })}/></label>` : ''}
      <div id="gvSaida">${saida(sai)}</div>${enviar(`Fechar com ${centsToBRL(J.contado)}`, J.fica !== 'outro' || J.ficaValor !== null)}`;
  } },
  conferir: { cabeca: () => 'Conferir sem fechar', corpo: () => campoDoValor('Notas e moedas na gaveta') + porCedula(), vivo: () => enviar('Registrar conferência', J.contado !== null) },
  retirar: { cabeca: () => 'Retirar da gaveta', corpo: () => `${campoDoValor('Valor')}<p class="gv-pergunta">Para quê?</p>${opcoesDe('retirar')}${faltaCampo()}`, vivo: () => mexer('Retirar') },
  colocar: { cabeca: () => 'Colocar na gaveta', corpo: () => `${campoDoValor('Valor')}<p class="gv-pergunta">De onde veio?</p>${opcoesDe('colocar')}${faltaCampo()}`, vivo: () => mexer('Colocar') },
  movimento: { cabeca: () => (J.movimento.tipo === 'retirada' ? 'Retirada' : 'Reforço'), corpo: () => `<div class="gv-valor">${centsToBRL(Math.abs(J.movimento.valorCentavos))}</div><p class="gv-nota">${escapeHtml(J.movimento.motivo)}. ${escapeHtml(pessoa(J.movimento.autor))}, ${quando(J.movimento.em)}</p>
    <p class="gv-nota">Desfazer não apaga. Fica o registro e quem desfez.</p>`, vivo: () => enviar('Desfazer', true) },
  ultimo: { cabeca: () => 'Último fechamento', corpo: () => resumoDoFechamento(dados.ultimoFechamento) + (J.reabrindo
    ? `<p class="gv-pergunta">Por que reabrir?</p>${opcoesDe('reabrir')}<p class="gv-nota">O fechamento anterior continua guardado. O que saiu da gaveta entra como retirada.</p>`
    : dados.ultimoFechamento.podeReabrir ? '<button type="button" class="co-opcao" data-gv="reabrindo" id="gvReabrir">Reabrir este caixa</button>' : '<p class="gv-nota">Só a gestão reabre.</p>'),
  vivo: () => (J.reabrindo ? enviar('Reabrir o caixa', J.causa) : '') },
  feito: { cabeca: () => 'Caixa fechado', corpo: () => { const u = dados.ultimoFechamento; return u ? `<div class="gv-feito${u.diferencaCentavos ? ' gv-feito-dif' : ''}" id="gvFeito"><div class="gv-valor">${diferenca(u.diferencaCentavos)}</div>${u.diferencaCentavos ? '<p>Fica registrado para a gestão.</p>' : ''}</div>${resumoDoFechamento(u)}` : ''; },
    vivo: () => '<button type="button" class="co-cta" data-gv="sair" id="gvPronto">Pronto</button>' }
};
const enviar = (acao, pronto) => `<button type="button" class="co-cta" data-gv="enviar" id="gvEnviar"${pronto && !enviando ? '' : ' disabled'}>${enviando ? 'Gravando…' : escapeHtml(acao)}</button>`;
const saida = sai => (sai > 0 ? `<p class="gv-pergunta">Saem ${centsToBRL(sai)} para</p><div class="gv-escolhas">${DESTINOS.map(([v, r]) => botaoDeEscolha('destino', v, r, J.destino === v)).join('')}</div>` : '');
const faltaCampo = () => (['Outro', 'Compra'].includes(J.causa) ? explicar(J.causa === 'Compra' ? 'O que comprou' : 'Escreva o motivo') : '');
function mexer(verbo) {
  const passa = verbo === 'Retirar' && gestao() && J.contado > dados.periodo.esperadoCentavos;
  return (passa ? aviso('É mais do que o registrado na gaveta', `Registrado: ${centsToBRL(dados.periodo.esperadoCentavos)}.`, 'gvMuito') : '')
    + enviar(passa ? 'Retirar mesmo assim' : J.contado ? `${verbo} ${centsToBRL(J.contado)}` : verbo, J.contado > 0 && J.causa && !faltaTexto());
}

function pintarJanela() {
  const j = JANELAS[J.nome];
  el('dlgGaveta').innerHTML = `<div class="co-dlg-cab"><h2 id="dlgGavetaTitulo" tabindex="-1">${escapeHtml(j.cabeca())}</h2><button type="button" class="co-link" data-gv="sair">Voltar</button></div>
    ${j.corpo()}<p class="gv-erro" id="gvErro" role="alert">${escapeHtml(J.erro || '')}</p><div id="gvVivo" class="gv-vivo"></div>`;
  pintarVivo();
}
function pintarVivo() { el('gvVivo').innerHTML = JANELAS[J.nome].vivo?.() || ''; }
function focar() { (el('gvCont') || el('dlgGavetaTitulo')).focus(); }
function abrirJanela(nome, extra = {}) {
  J = { nome, contado: null, causa: null, texto: '', etapa: 1, fica: 'fundo', ficaValor: null, destino: 'cofre', ...extra };
  pintarJanela();
  const d = el('dlgGaveta');
  if (!d.open) d.showModal();
  focar();
}
const fecharJanela = () => { if (el('dlgGaveta').open) el('dlgGaveta').close(); };

// Comanda, devolução e recebimento recusados porque o caixa está fechado: abre ali mesmo e a pessoa continua.
export async function oferecerAbertura() {
  await atualizarGaveta();
  if (caixaFechado() && podeOperar()) { abrirJanela('fechado'); return true; }
  return false;
}
export const avisoDeCaixaFechado = () => (podeOperar() ? 'O caixa está fechado. Abra para continuar.' : 'O caixa está fechado. Peça para a recepção ou a gestão abrir.');

// ---------- Ações ----------
async function abrirCaixa(contadoCentavos, motivo) {
  await gravar('/caixa/periodos', { contadoCentavos, ...(motivo ? { motivo } : {}) });
  fecharJanela();
  await depoisDeGravar();
  showToast({ type: 'success', message: `Caixa aberto com ${centsToBRL(contadoCentavos)}.` });
}

async function enviarFechamento(pedido) {
  const { periodoId, idempotencyKey, ...corpo } = pedido;
  const r = await api(`/caixa/periodos/${periodoId}/fechamento`, { method: 'POST', body: { ...corpo, idempotencyKey } });
  duvida = null;
  if (r.resultado === 'fechado') {
    await depoisDeGravar();
    abrirJanela('feito');
    return;
  }
  const comum = { primeira: J?.primeira ?? corpo.contadoCentavos, diferenca: r.diferencaCentavos, fica: J?.fica || 'fundo', ficaValor: J?.ficaValor ?? null, destino: J?.destino || 'cofre' };
  if (r.resultado === 'precisa_motivo') abrirJanela('fechar', { ...comum, etapa: 3, contado: corpo.contadoCentavos });
  else abrirJanela('fechar', { ...comum, etapa: 2, primeira: corpo.contadoCentavos });
}
async function fecharCaixa() {
  const fica = ficaNaGaveta();
  const motivo = J.etapa === 3 ? textoDoMotivo() : null;
  // Tudo o que identifica o caixa da tela vai no pedido: o reenvio depois da meia-noite é o mesmo.
  const pedido = { periodoId: dados.periodo.id, cicloId: dados.periodo.cicloId, data: hojeNoSalao(), contadoCentavos: J.contado, ficaCentavos: fica,
    ...(fica < J.contado ? { destino: J.destino } : {}), ...(motivo ? { motivo } : {}), idempotencyKey: genIdempotencyKey() };
  try { await enviarFechamento(pedido); } catch (err) {
    if (err instanceof StaleContextError) throw err;
    if (!recusou(err)) { duvida = pedido; fecharJanela(); pintar(); return; }
    if (err.code === 'CAIXA_MOTIVO_OBRIGATORIO') { abrirJanela('fechar', { etapa: 3, contado: J.contado, fica: J.fica, ficaValor: J.ficaValor, destino: J.destino }); return; }
    throw err;
  }
}

const ENVIOS = {
  abrir: () => abrirCaixa(J.contado, diferencaDaAbertura() ? J.causa : null),
  fechar: fecharCaixa,
  async conferir() {
    const r = await gravar(`/caixa/periodos/${dados.periodo.id}/contagens`, { contadoCentavos: J.contado });
    fecharJanela();
    await atualizarGaveta();
    showToast({ type: r.diferencaCentavos ? 'warning' : 'success', message: r.diferencaCentavos === undefined ? 'Conferência registrada. A gestão vê o resultado.' : `${diferenca(r.diferencaCentavos)}.` });
  },
  retirar: () => mover('sangria', 'Retirada'),
  colocar: () => mover('suprimento', 'Entrada'),
  async movimento() {
    await gravar(`/caixa/ajustes/${J.movimento.id}/desfazer`, {});
    fecharJanela();
    await depoisDeGravar();
    showToast({ type: 'success', message: 'Desfeito, com registro.' });
  },
  async ultimo() {
    await gravar(`/caixa/periodos/${dados.ultimoFechamento.periodoId}/reabertura`, { motivo: J.causa });
    fecharJanela();
    await depoisDeGravar();
    showToast({ type: 'success', message: 'Caixa reaberto. Conte e feche de novo.' });
  }
};
async function mover(tipo, nome) {
  const valorCentavos = J.contado;
  await gravar('/caixa/ajustes', { tipo, valorCentavos, motivo: textoDoMotivo() });
  fecharJanela();
  await depoisDeGravar();
  showToast({ type: 'success', message: `${nome} de ${centsToBRL(valorCentavos)} registrada.` });
}

// O caixa mudou em outro aparelho: mostra como está agora em vez de repetir o pedido.
const MUDOU = ['CAIXA_JA_ABERTO', 'CAIXA_JA_FECHADO', 'CAIXA_CICLO_ALTERADO', 'CAIXA_SEGUINTE_JA_ABERTO', 'CAIXA_FECHADO', 'CAIXA_EM_ANDAMENTO', 'CAIXA_DESFAZER_INVALIDO'];
async function executar(acao) {
  if (enviando) return;
  enviando = true;
  if (J) { J.erro = ''; pintarVivo(); }
  for (const b of document.querySelectorAll('[data-gv="abrir-certo"], [data-gv="conferir-envio"]')) b.disabled = true;
  let falha = '';
  try { await acao(); } catch (err) {
    if (err instanceof StaleContextError) return;
    if (MUDOU.includes(err.code)) {
      fecharJanela();
      await atualizarGaveta();
      const p = dados?.periodo;
      showToast({ type: 'warning', message: err.code === 'CAIXA_JA_ABERTO' && p ? `${p.abertoPor || 'Alguém'} abriu este caixa ${quando(p.abertoEm)}, em outro aparelho. O seu toque não abriu outro.` : err.message });
    } else falha = recusou(err) ? err.message : 'A resposta não chegou. Toque de novo: grava uma vez só.';
  } finally {
    enviando = false;
    if (falha && !J) showToast({ type: 'error', message: falha });
    if (J) { J.erro = falha; el('gvErro').textContent = falha; pintarVivo(); }
    for (const b of document.querySelectorAll('[data-gv="abrir-certo"], [data-gv="conferir-envio"]')) b.disabled = false;
  }
}

const ACOES = {
  janela: b => abrirJanela(b.dataset.v, b.dataset.id ? { movimento: dados.periodo.movimentos.find(m => m.id === b.dataset.id) } : {}),
  sair: fecharJanela,
  enviar: () => executar(ENVIOS[J.nome]),
  'abrir-certo': () => executar(() => abrirCaixa(dados.sugeridoCentavos, null)),
  'conferir-envio': () => duvida && executar(() => enviarFechamento(duvida)),
  reabrindo() { J.reabrindo = true; pintarJanela(); el('dlgGavetaTitulo').focus(); },
  cedulas() { J.cedulas = {}; pintarJanela(); el('gvCed100').focus(); },
  causa(b) {
    J.causa = b.dataset.v;
    if (J.nome === 'abrir') pintarVivo(); else pintarJanela();
    const alvo = ['Outro', 'Compra'].includes(J.causa) ? el('gvTexto') : el('dlgGaveta').querySelector('[data-gv="causa"][aria-pressed="true"]');
    alvo?.focus();
  },
  fica(b) { J.fica = b.dataset.v; pintarVivo(); (el('gvFica') || el('gvVivo').querySelector('[data-gv="fica"][aria-pressed="true"]')).focus(); },
  destino(b) { J.destino = b.dataset.v; el('gvSaida').innerHTML = saida(J.contado - ficaNaGaveta()); el('gvSaida').querySelector('[aria-pressed="true"]').focus(); }
};
function aoDigitar(ev) {
  const i = ev.target;
  if (!J || enviando) return;
  if (i.id === 'gvCont') J.contado = readCents(i);
  else if (i.id === 'gvTexto') J.texto = i.value;
  else if (i.id === 'gvFica') {
    J.ficaValor = readCents(i);
    el('gvSaida').innerHTML = saida(J.contado - ficaNaGaveta());
    el('gvEnviar').disabled = J.ficaValor === null;
    return;
  } else if (i.dataset.cedula || i.id === 'gvMoedas') {
    if (i.dataset.cedula) { i.value = i.value.replace(/\D/g, ''); J.cedulas[i.dataset.cedula] = Number(i.value) || 0; } else J.cedulas.moedas = readCents(i) || 0;
    J.contado = CEDULAS.reduce((s, n) => s + n * 100 * (J.cedulas[n] || 0), J.cedulas.moedas || 0);
    setMasked(el('gvCont'), J.contado, 'cents');
  } else return;
  pintarVivo();
}

let iniciada = false;
export function initGaveta({ temComandaPorFechar } = {}) {
  if (temComandaPorFechar) comandaPorFechar = temComandaPorFechar;
  if (iniciada) return;
  iniciada = true;
  document.addEventListener('click', ev => {
    const b = ev.target.closest('[data-gv]');
    if (b && !b.disabled) ACOES[b.dataset.gv](b);
  });
  const d = el('dlgGaveta');
  d.addEventListener('input', aoDigitar);
  d.addEventListener('cancel', ev => { if (enviando) ev.preventDefault(); });
  // Fechar a janela encerra a intenção: a próxima, mesmo igual, é outro lançamento.
  d.addEventListener('close', () => { J = null; chaves.clear(); d.innerHTML = ''; });
  stateBus.addEventListener('caixa:consultado', () => { if (Date.now() - carregadoEm > 1500) atualizarGaveta(); });
  onAuthContextChanged(() => { dados = null; duvida = null; carregadoEm = 0; consulta += 1; fecharJanela(); });
}
