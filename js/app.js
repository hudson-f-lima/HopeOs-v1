// Anti-clickjacking (D-052): o GitHub Pages não envia X-Frame-Options/frame-ancestors. Se o app for
// aberto dentro de um iframe de outro site, some e tenta abrir na janela de cima.
if (window.top !== window.self) {
  document.documentElement.style.display = 'none';
  try { window.top.location = window.location.href; } catch (_) { /* outro domínio: fica oculto */ }
}
import {
  api, authFeatures, AuthError, StaleContextError, loadConfig, getSession, login, logout, fetchMe,
  aceitarPrivacidade, selectEmpresa, consumeAuthLink, pendingPassword, definirSenha, recuperarSenha,
  onAuthContextChanged, openOAuth, requestEmailAccess, verifyEmailCode, getEmpresaIdentidade
} from './api.js';
import { readAuthStorage, writeAuthStorage } from './auth-storage.js';
import {
  state, stateBus, loadCatalog, loadWeekAgenda, loadWeekExcecoes,
  notifyCatalogUpdated, notifyAgendaUpdated, sessionPode, capturarContextoAgenda
} from './state.js';
import { 
  centsToBRL, 
  openModal, 
  closeModal,
  escapeHtml,
  getInitials,
  overlayDoTopo,
  showBanner
} from './utils.js';
import { FuzzyField, buscar, BUSCA_CLIENTE, AVISO_PARECIDOS } from './components/fuzzy-field.js';
import { initAgenda, openNovoAgendamentoModal, updateNovoAgendamentoPreview, refreshAgendaSlots, avisarReguaCliente } from './ui/agenda.js';
import { initCheckout, temRascunhoCheckout, onServicoSelected, onCheckoutFieldChanged, rotuloDeServico } from './ui/checkout.js';
import { initContasOnda05 } from './ui/contasOnda05.js';
import { initComandaTela } from './ui/comandaTela.js';
import { initAgendaNovo } from './ui/agendaNovo.js';
import { initRetornoCliente } from './ui/retornoCliente.js';
import { initComandas, abrirComandas } from './ui/comandas.js';
import { initDashboard, atualizarDashboard } from './ui/dashboard.js';
import { initCockpit, atualizarCockpit } from './ui/cockpit.js';
import { initPainelComposicao } from './ui/painelComposicao.js';
import { initPainelDinheiro } from './ui/painelDinheiro.js';
import { initPainelSaude } from './ui/painelSaude.js';
import { initPainelCapacidadeHistorica } from './ui/painelCapacidadeHistorica.js';
import { initPainelPreferencias } from './ui/painelPreferencias.js';
import { initPainelPrecisa } from './ui/painelPrecisa.js';
import { initPainelPeriodo } from './ui/painelPeriodo.js';
import { initPainelSobDemanda } from './ui/painelSobDemanda.js';
import { atualizarRitmo } from './ui/painelRitmo.js';
import { initPainelBento, abrirFolha, fecharFolhas, folhaAberta, atualizarCartoes } from './ui/painelBento.js';
import { initDesempenho, atualizarAcessoDesempenho, fecharDesempenho } from './ui/desempenhoSalao.js';
import {
  initCadastros,
  openListaEsperaModal, renderProdutosList
} from './ui/cadastros.js';
import { initEquipe } from './ui/equipe.js';
import { initComissoes } from './ui/comissoes.js';
import { initGanhos, abrirMetas, podeVerMetasGanhos } from './ui/ganhos.js';
import { initPagarEquipe } from './ui/pagarEquipe.js';
import { initTema, aplicarTemaEmpresa, limparTemaEmpresa } from './ui/tema.js';
import { initPermissoes } from './ui/permissoes.js';
import { initSaasConta } from './ui/saasConta.js';
import { initAgendamentoOnline } from './ui/agendamentoOnline.js';
import { initIdentidadeMarca } from './ui/identidadeMarca.js';
import { initRegrasAgenda } from './ui/regrasAgenda.js';
import { initPlanos } from './ui/planos.js';
import { initAssinantes } from './ui/assinantes.js';
import { initAgora } from './ui/agora.js';
import { initLembretes } from './ui/lembretes.js';
import { initOnlineNovos } from './ui/onlineNovos.js';
import { initSeries } from './ui/series.js';
import { initAtendimento } from './ui/atendimento.js';
import { initCaixa, atualizarCaixa } from './ui/caixa.js';
import { initGaveta, atualizarGaveta } from './ui/gaveta.js';
import { initEstorno, atualizarComandasEstorno, podeEstornar } from './ui/estorno.js';
import { abrirOnboarding } from './ui/onboarding.js';
import { initNumberMasks } from './components/number-mask.js';
initNumberMasks();

const tabScroll = new Map();

export function showTab(name, { abrirLista = true } = {}) {
  const target = document.getElementById('tab-' + name);
  if (!target) return;
  const anterior = state.activeTab;
  if (anterior === 'dashboard' && name !== 'dashboard') { fecharDesempenho(); fecharFolhas({ devolverFoco: false }); }
  if (anterior !== name) tabScroll.set(anterior, window.scrollY);
  state.activeTab = name;
  document.querySelectorAll('.tab-content').forEach(el => el.classList.toggle('hidden', el !== target));
  // Abrir o Dashboard busca os números de novo: outra pessoa pode ter fechado comanda
  // ou caixa em outro aparelho, e as pendências do topo precisam estar em dia.
  if (name === 'metas' && anterior !== 'metas' && state.session && podeVerMetasGanhos()) abrirMetas();
  if (name === 'dashboard' && anterior !== 'dashboard' && state.session && sessionPode('painel:operacional')) {
    atualizarAcessoDesempenho();
    atualizarDashboard();
    atualizarCockpit();
    atualizarRitmo();
    if (folhaAberta('folhaComandas') && podeEstornar()) atualizarComandasEstorno();
  }
  // Hotfix H: o Caixa vale para quem confere caixa, com ou sem acesso ao painel operacional.
  if (name === 'dashboard' && anterior !== 'dashboard' && state.session && sessionPode('caixa:conferir')) atualizarCaixa();
  if (name === 'checkout' && anterior !== 'checkout' && state.session) atualizarGaveta(); // a comanda avisa antes se o caixa está fechado
  if (name === 'checkout' && anterior !== 'checkout' && abrirLista) abrirComandas();
  document.querySelectorAll('.nav-btn[data-tab]').forEach(btn => {
    const current = btn.dataset.tab === name;
    btn.classList.toggle('active', current);
    if (current) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  if (name !== 'dashboard') hide('btnVoltarGestao');
  const fab = document.getElementById('fab');
  if (fab) fab.classList.toggle('hidden', name !== 'agenda');
  if (anterior !== name) window.scrollTo(0, tabScroll.get(name) || 0);
}

// Horários e escalas (Onda 2): o atalho aparece com a permissão, como antes; o módulo e o estilo da tela
// só descem no primeiro toque. O init roda então uma vez e já assume os próximos toques (recarregar).
function iniciarEscalasSobDemanda() {
  if (!sessionPode('escala:ver')) return;
  const botao = document.getElementById('subtabBtnEscalas');
  if (!botao) return;
  botao.classList.remove('hidden');
  botao.addEventListener('click', abrirEscalas);
}

// "Carregando…" já está no HTML do painel. Sem rede, o painel mostra o erro e um botão para tentar de novo.
async function abrirEscalas() {
  try {
    const escalas = await import('./ui/escalas.js');
    await escalas.prepararEscalas();
  } catch (_) {
    const conteudo = document.getElementById('escConteudo');
    if (!conteudo || conteudo.querySelector('[data-escalas-tentar]')) return;
    conteudo.innerHTML = '<p class="modal-error" role="alert">Não foi possível abrir os horários agora. Verifique a conexão.</p>'
      + '<button type="button" class="btn btn-secondary" data-escalas-tentar>Tentar de novo</button>';
    conteudo.querySelector('[data-escalas-tentar]').addEventListener('click', () => {
      conteudo.innerHTML = '<p class="body-sm text-tertiary">Carregando…</p>';
      abrirEscalas();
    }, { once: true });
  }
}

let gestaoAntesDaBusca = null;
function filtrarGestao() {
  const consulta = document.getElementById('buscaGestao').value.trim();
  const botoes = [...document.querySelectorAll('.gestao-grupo .gestao-atalho')];
  const grupos = [...document.querySelectorAll('.gestao-grupo')];
  if (consulta && !gestaoAntesDaBusca) gestaoAntesDaBusca = new Map(grupos.map(grupo => [grupo, grupo.open]));
  const texto = b => `${b.closest('.gestao-grupo').querySelector('h3').textContent} ${b.textContent} ${b.dataset.termos || ''}`;
  // Atalho sem permissão (classe hidden) nunca conta como resultado.
  const { certos, parecidos } = buscar(consulta, botoes.filter(b => !b.classList.contains('hidden')), { texto, max: botoes.length });
  const achados = new Set(certos.length ? certos : parecidos);
  let total = 0;
  for (const grupo of grupos) {
    let resultados = 0;
    for (const botao of grupo.querySelectorAll('.gestao-atalho')) {
      botao.hidden = Boolean(consulta) && !achados.has(botao);
      if (!botao.hidden && !botao.classList.contains('hidden')) resultados++;
    }
    grupo.hidden = !resultados;
    if (consulta) grupo.open = resultados > 0;
    else if (gestaoAntesDaBusca?.has(grupo)) grupo.open = gestaoAntesDaBusca.get(grupo);
    total += resultados;
  }
  if (!consulta) gestaoAntesDaBusca = null;
  const soParecidos = Boolean(consulta) && !certos.length && total > 0;
  const aviso = document.getElementById('gestaoSemResultados');
  aviso.textContent = soParecidos ? AVISO_PARECIDOS : 'Nenhum recurso encontrado.';
  aviso.classList.toggle('hidden', total > 0 && !soParecidos);
  if (!consulta) document.getElementById('navGestao').classList.toggle('hidden', total === 0);
}

// D-083: o atalho da Agenda usa o mesmo destino, mesmo após recolher ou buscar.
function revelarAtalhoGestao(btn) {
  if (!btn || btn.classList.contains('hidden')) return false;
  if (btn.hidden) {
    if (btn.id !== 'subtabBtnAparencia') return false;
    document.getElementById('buscaGestao').value = '';
    filtrarGestao();
  }
  const grupo = btn.closest('.gestao-grupo');
  if (grupo) grupo.open = true;
  return !btn.hidden;
}

// Isola falhas de montagem da Gestão sem remover os nós usados pelos outros módulos.
function montarModuloGestao(containers, iniciar) {
  const falhou = () => {
    for (const id of containers) {
      const container = document.getElementById('subtab-' + id);
      if (!container || container.querySelector('[data-gestao-falha]')) continue;
      for (const child of container.children) { child.hidden = true; child.inert = true; child.classList?.add('hidden'); }
      const aviso = document.createElement('p');
      aviso.dataset.gestaoFalha = 'true';
      aviso.className = 'modal-error';
      aviso.setAttribute('role', 'alert');
      aviso.textContent = 'Não foi possível carregar este recurso. As outras áreas continuam disponíveis.';
      container.append(aviso);
    }
  };
  try {
    const pending = iniciar();
    if (pending?.catch) pending.catch(falhou);
  } catch (_) { falhou(); }
}

function initNavegacao() {
  const conta = document.getElementById('sheetConta');
  const avatar = document.getElementById('navAvatar');
  const gestao = document.getElementById('sheetGestao');
  const caixaGestao = gestao.querySelector('.sheet-box');
  const app = document.getElementById('appRoot');
  const tituloDetalhe = document.getElementById('gestaoDetalheTitulo');
  const fecharGestao = document.getElementById('btnFecharGestao');
  const voltarMetas = document.getElementById('btnVoltarMetas');
  const metas = document.getElementById('navMetas');
  const caixa = document.getElementById('gestaoCaixa');
  const gestaoScroll = new Map();
  let atalhoDetalhe;
  let retornoMetas;

  document.querySelectorAll('.nav-btn[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tab === 'checkout' && state.activeTab === 'checkout') abrirComandas();
      hide('btnVoltarGestao');
      showTab(btn.dataset.tab);
    });
  });

  avatar.addEventListener('click', () => conta.showModal());
  document.getElementById('btnFecharConta').addEventListener('click', () => conta.close());
  metas.addEventListener('click', () => {
    const pessoal = conta.open;
    if (pessoal) conta.close();
    if (state.activeTab !== 'metas') retornoMetas = { tab: state.activeTab, atalho: pessoal ? avatar : metas };
    voltarMetas.classList.toggle('hidden', !retornoMetas);
    showTab('metas');
    document.getElementById('metasTitulo').focus();
  });
  voltarMetas.addEventListener('click', () => {
    if (!retornoMetas) return;
    showTab(retornoMetas.tab);
    retornoMetas.atalho.focus({ preventScroll: true });
    retornoMetas = null;
  });
  caixa.addEventListener('click', () => {
    // Já no Painel, a troca de aba não busca o caixa de novo: busca aqui, senão a folha
    // mostrava o caixa de antes da última comanda (teste de 13/12/2026).
    const jaNoPainel = state.activeTab === 'dashboard';
    showTab('dashboard');
    show('btnVoltarGestao');
    abrirFolha('folhaCaixa');
    if (jaNoPainel && sessionPode('caixa:conferir')) atualizarCaixa();
  });
  // Folha Equipe do Painel (D-089): atalho para Metas e ganhos; "Voltar" devolve ao cartão Equipe.
  const metasDoPainel = atalho => {
    fecharFolhas({ devolverFoco: false });
    retornoMetas = { tab: 'dashboard', atalho };
    voltarMetas.classList.remove('hidden');
    showTab('metas');
    document.getElementById('metasTitulo').focus();
  };
  document.getElementById('btnEquipeMetas').addEventListener('click', () => metasDoPainel(document.getElementById('bentoEquipe')));
  // "Cadastrar a meta do mês" do Ritmo de hoje (D-094): o mesmo caminho, voltando ao cartão que abriu a folha.
  document.addEventListener('click', ev => {
    const botao = ev.target.closest('[data-ritmo-metas]');
    if (botao) metasDoPainel(document.getElementById(botao.dataset.ritmoMetas));
  });
  document.getElementById('btnVoltarGestao').addEventListener('click', () => {
    showTab('gestao');
    caixa.focus({ preventScroll: true });
  });

  document.getElementById('buscaGestao').addEventListener('input', filtrarGestao);
  caixaGestao.addEventListener('scroll', () => {
    if (atalhoDetalhe && !gestao.classList.contains('hidden')) gestaoScroll.set(atalhoDetalhe.dataset.subtab, caixaGestao.scrollTop);
  });
  document.getElementById('subtabRow').addEventListener('click', ev => {
    const btn = ev.target.closest('[data-subtab]');
    if (!btn || btn.classList.contains('hidden') || (btn.hidden && btn.id !== 'subtabBtnAparencia')) return;
    const alvo = document.getElementById('subtab-' + btn.dataset.subtab);
    if (!alvo) {
      showBanner('Este recurso não pôde ser aberto. Atualize a página e tente novamente.');
      return;
    }
    if (!revelarAtalhoGestao(btn)) return;
    document.querySelectorAll('.subtab-content').forEach(el => el.classList.toggle('hidden', el !== alvo));
    atalhoDetalhe = btn;
    tituloDetalhe.textContent = btn.textContent;
    openModal('sheetGestao');
    app.inert = true;
    caixaGestao.scrollTop = gestaoScroll.get(btn.dataset.subtab) || 0;
    tituloDetalhe.focus({ preventScroll: true });
    if (btn.dataset.subtab === 'produtos') {
      // Estoque muda no checkout/estorno (inclusive em outro aparelho). Só
      // consultar quando a gestão pede o estoque, sem duplicar a leitura na venda.
      const lista = document.getElementById('listProdutos');
      const filtro = document.getElementById('chkProdutosInativos');
      const contextoValido = capturarContextoAgenda();
      const pedido = Symbol('estoque');
      lista.pedidoEstoque = pedido;
      lista.textContent = 'Consultando estoque…';
      filtro.disabled = true;
      loadCatalog({ seguirAtual: true }).then(catalogo => {
        if (!contextoValido() || lista.pedidoEstoque !== pedido) return;
        if (!catalogo) throw new Error('Estoque não confirmado');
        renderProdutosList();
        filtro.disabled = false;
      }).catch(() => {
        if (contextoValido() && lista.pedidoEstoque === pedido) {
          lista.textContent = 'Não foi possível confirmar o estoque. Feche e abra Produtos para tentar de novo.';
        }
      });
    }
  });
  const fechar = () => closeModal('sheetGestao');
  fecharGestao.addEventListener('click', fechar);
  gestao.addEventListener('click', ev => { if (ev.target === gestao) fechar(); });
  new MutationObserver(() => {
    if (!gestao.classList.contains('hidden') || !atalhoDetalhe) return;
    app.inert = false;
    atalhoDetalhe.focus({ preventScroll: true });
    atalhoDetalhe = null;
  }).observe(gestao, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Tab' || gestao.classList.contains('hidden') || overlayDoTopo() !== gestao || document.querySelector('dialog[open]')) return;
    const focaveis = [...gestao.querySelectorAll('button, input, select, textarea, a[href], summary')]
      .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    const primeiro = focaveis[0];
    const ultimo = focaveis.at(-1);
    const atual = document.activeElement;
    if (ev.shiftKey ? atual === primeiro || !focaveis.includes(atual) : atual === ultimo || !gestao.contains(atual)) {
      ev.preventDefault();
      (ev.shiftKey ? ultimo : primeiro)?.focus();
    }
  });
}

const ROLE_LABEL = { admin: 'Admin', gestor: 'Gestão', recepcao: 'Recepção', profissional: 'Profissional' };

function hide(id) { document.getElementById(id)?.classList.add('hidden'); }
function show(id) { document.getElementById(id)?.classList.remove('hidden'); }

const NOTICE_KEY = 'hopeos.auth.notice';
const noAccess = 'Sua conta ainda não tem acesso a nenhuma empresa. Peça ao administrador.';

function setAuthNotice(message) {
  if (message) writeAuthStorage(NOTICE_KEY, message, true);
}

function getAuthNotice() {
  const message = readAuthStorage(NOTICE_KEY, true);
  writeAuthStorage(NOTICE_KEY, null, true);
  return message;
}

function runLogin(mensagem) {
  hide('loadingScreen'); hide('appRoot'); hide('fatalError'); hide('senhaForm'); hide('empresaCard'); show('loginScreen'); show('loginForm');
  const get = id => document.getElementById(id);
  const form = get('loginForm');
  const erro = get('loginErro');
  const status = get('loginStatus');
  const emailInput = get('loginEmail');
  const senhaInput = get('loginSenha');
  const codeInput = get('loginCodigo');
  const emailAccess = authFeatures.magicLink || authFeatures.otp;
  const alternate = Boolean(emailAccess || authFeatures.google || authFeatures.apple);
  const social = { google: get('btnGoogle'), apple: get('btnApple') };
  const buttons = [...form.querySelectorAll('button')];
  let mode = alternate ? 'email' : 'password';
  let reenable;
  let busy = false;
  let completed = false;
  let authenticated = false;
  for (const input of [emailInput, senhaInput, codeInput]) input.oninput = () => { authenticated = false; };

  function render() {
    get('loginSocial').classList.toggle('hidden', !(authFeatures.google || authFeatures.apple));
    for (const [provider, element] of Object.entries(social)) element.classList.toggle('hidden', !authFeatures[provider]);
    get('loginSenhaCampos').classList.toggle('hidden', mode !== 'password');
    get('btnLinkAcesso').classList.toggle('hidden', !emailAccess || mode === 'password');
    get('btnMostrarCodigo').classList.toggle('hidden', !authFeatures.otp || mode !== 'email');
    get('loginCodigoCampos').classList.toggle('hidden', mode !== 'code');
    get('btnMostrarSenha').classList.toggle('hidden', !alternate || mode === 'password');
    get('btnVoltarAcesso').classList.toggle('hidden', !alternate || mode === 'email');
    get('btnLinkAcesso').textContent = authFeatures.magicLink ? 'Receber link de acesso' : 'Receber código por e-mail';
  }

  function address() {
    if (!emailInput.value.trim() || !emailInput.validity.valid) {
      erro.textContent = 'Informe um e-mail válido.';
      emailInput.focus();
      return null;
    }
    return emailInput.value.trim();
  }

  function report(message) {
    status.textContent = message;
    status.classList.toggle('hidden', !message);
  }

  async function perform(operation) {
    if (busy || completed) return;
    busy = true;
    for (const button of buttons) button.disabled = true;
    for (const input of [emailInput, senhaInput, codeInput]) input.disabled = true;
    erro.textContent = '';
    report('');
    try {
      await operation();
    } catch (error) {
      if (['NO_ACTIVE_MEMBERSHIP', 'USER_INACTIVE'].includes(error.code)) authenticated = false;
      erro.textContent = error.message || 'Não foi possível continuar. Tente novamente.';
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = completed;
      for (const input of [emailInput, senhaInput, codeInput]) input.disabled = completed;
      if (reenable > Date.now()) get('btnLinkAcesso').disabled = true;
    }
  }

  erro.textContent = mensagem || '';
  report('');
  render();
  return new Promise(resolve => {
    for (const [provider, button] of Object.entries(social)) button.onclick = () => perform(() => openOAuth(provider));
    get('btnMostrarSenha').onclick = () => {
      mode = 'password';
      render();
      senhaInput.focus();
    };
    get('btnVoltarAcesso').onclick = () => {
      mode = 'email';
      senhaInput.value = '';
      codeInput.value = '';
      render();
      emailInput.focus();
    };
    get('btnMostrarCodigo').onclick = () => {
      mode = 'code';
      render();
      codeInput.focus();
    };
    get('btnLinkAcesso').onclick = () => {
      const email = address();
      if (!email || reenable > Date.now()) return;
      perform(async () => {
        await requestEmailAccess(email);
        if (authFeatures.otp) mode = 'code';
        const method = authFeatures.otp && authFeatures.magicLink
          ? 'o link ou o código' : authFeatures.otp ? 'o código' : 'o link';
        report('Se houver uma conta com esse e-mail, você receberá ' + method + ' de acesso.');
        reenable = Date.now() + 60000;
        setTimeout(() => { if (!busy) get('btnLinkAcesso').disabled = false; }, 60000);
        render();
      });
    };
    const verify = () => {
      const email = address();
      if (!email) return;
      const code = codeInput.value.trim();
      if (!/^\d{6,10}$/.test(code)) {
        erro.textContent = 'Informe o código recebido por e-mail.';
        codeInput.focus();
        return;
      }
      perform(async () => {
        if (!authenticated) {
          await verifyEmailCode(email, code);
          authenticated = true;
        }
        await carregarSessao();
        completed = true;
        codeInput.value = '';
        resolve();
      });
    };
    get('btnValidarCodigo').onclick = verify;
    form.onsubmit = (event) => {
      event.preventDefault();
      if (mode === 'code') { verify(); return; }
      if (mode !== 'password') { get('btnLinkAcesso').click(); return; }
      const email = address();
      if (!email) return;
      const password = senhaInput.value;
      if (!password) { erro.textContent = 'Informe sua senha.'; senhaInput.focus(); return; }
      perform(async () => {
        try {
          if (!authenticated) {
            await login(email, password);
            authenticated = true;
          }
          report('Confirmando acesso…');
          await carregarSessao();
          completed = true;
          senhaInput.value = '';
          resolve();
        } catch (error) {
          if (error.status === 401 && !(error instanceof AuthError)) throw new Error('E-mail ou senha incorretos.');
          throw error;
        }
      });
    };
    get('btnEsqueciSenha').onclick = () => {
      const email = address();
      if (!email) return;
      perform(async () => {
        const result = await recuperarSenha(email);
        erro.textContent = result.message;
      });
    };
  });
}

function runDefinirSenha(tipo) {
  hide('loadingScreen'); hide('appRoot'); hide('loginForm'); show('loginScreen'); show('senhaForm');
  const get = id => document.getElementById(id);
  const erro = get('senhaErro');
  const btn = get('btnSalvarSenha');
  const a = get('novaSenha');
  const b = get('novaSenha2');
  get('senhaTitulo').textContent = tipo === 'invite' ? 'Defina sua senha' : 'Redefina sua senha';
  erro.textContent = '';
  get('btnReiniciarSenha').onclick = () => {
    setAuthNotice('Informe seu e-mail e selecione Esqueci minha senha para solicitar outro link.');
    logout();
  };
  get('senhaForm').onsubmit = async (event) => {
    event.preventDefault();
    if (a.value.length < 8) { erro.textContent = 'Use ao menos 8 caracteres.'; return; }
    if (new TextEncoder().encode(a.value).length > 72) { erro.textContent = 'Use até 72 caracteres (menos, se tiver acento ou emoji).'; return; }
    if (a.value !== b.value) { erro.textContent = 'As senhas não conferem.'; return; }
    btn.disabled = true; erro.textContent = '';
    try {
      await definirSenha(a.value);
      a.value = ''; b.value = '';
      setAuthNotice('Senha salva. Entre com a nova senha.');
      await logout();
    } catch (error) {
      erro.textContent = error.code === 'PASSWORD_PROOF_REQUIRED'
        ? 'Este link perdeu a validade. Solicite outro link de recuperação.'
        : error.message || 'Não foi possível salvar a senha.';
    } finally { btn.disabled = false; }
  };
}

function pedirAceitePrivacidade(versao) {
  hide('loadingScreen'); hide('appRoot'); show('loginScreen');
  hide('loginForm'); hide('senhaForm'); show('privacyCard');
  document.getElementById('privacyVersao').textContent = versao;
  const erro = document.getElementById('privacyErro');
  const btn = document.getElementById('btnAceitarPrivacidade');
  erro.textContent = '';
  return new Promise(resolve => {
    document.getElementById('btnRecusarPrivacidade').onclick = () => logout();
    btn.onclick = async () => {
      btn.disabled = true; erro.textContent = '';
      try {
        await aceitarPrivacidade(versao);
        hide('privacyCard'); show('loginForm');
        resolve();
      } catch (err) {
        erro.textContent = err.message || 'Não foi possível registrar o aceite.';
      } finally { btn.disabled = false; }
    };
  });
}

function escolherEmpresa(empresas, selecionada = null, mensagem = '') {
  const box = document.getElementById('loginEmpresas');
  hide('loadingScreen'); hide('appRoot'); hide('loginForm'); show('loginScreen'); show('empresaCard');
  document.getElementById('btnTrocarConta').onclick = () => logout();
  const hint = document.getElementById('empresaMensagem');
  hint.textContent = mensagem;
  hint.classList.toggle('hidden', !mensagem);
  document.getElementById('empresaTitulo').textContent = empresas.length ? 'Escolha a empresa' : 'Acesso à unidade';
  const cancel = document.getElementById('btnVoltarEmpresa');
  cancel.classList.toggle('hidden', !selecionada);
  box.innerHTML = empresas.map(e => `<button type="button" class="btn" data-empresa="${escapeHtml(e.empresa_id)}">${escapeHtml(e.nome || e.empresa_id)} · ${escapeHtml(ROLE_LABEL[e.role] || e.role)}</button>`).join('');
  return new Promise(resolve => {
    cancel.onclick = () => {
      hide('empresaCard');
      resolve(selecionada);
    };
    box.onclick = (ev) => {
      const b = ev.target.closest('[data-empresa]');
      if (!b) return;
      hide('empresaCard');
      resolve(empresas.find(e => e.empresa_id === b.dataset.empresa));
    };
  });
}

// Contexto da sessão: quem é, em qual empresa e com qual papel (só para a UI).
async function carregarSessao() {
  const me = await fetchMe();
  const empresas = me.empresas || [];
  if (!empresas.length) throw Object.assign(new Error(noAccess), { code: 'NO_ACTIVE_MEMBERSHIP' });
  // Aviso de privacidade (D-018): volta a aparecer se a versão mudar.
  if (me.privacidade?.pendente) await pedirAceitePrivacidade(me.privacidade.versaoAtual);
  let atual = empresas.find(e => e.empresa_id === getSession()?.empresa_id);
  if (!atual) atual = empresas.length === 1 ? empresas[0] : await escolherEmpresa(empresas);
  selectEmpresa(atual.empresa_id);
  state.session = {
    principal: 'user', user_id: me.user.id, nome: me.user.nome, email: me.user.email, role: atual.role,
    empresa_id: atual.empresa_id, empresas, permissoes: atual.permissoes || null, profissional_id: atual.profissional_id || null
  };
  hide('loginScreen');
}

function aplicarSessaoNaUI() {
  const s = state.session;
  document.documentElement.setAttribute('data-brand-scope', 'tenant');
  if (s && s.principal === 'user') {
    if (s.role) document.documentElement.setAttribute('data-role', s.role);
    else document.documentElement.removeAttribute('data-role');
    document.getElementById('sessionLabel').textContent = `${s.nome} · ${ROLE_LABEL[s.role] || s.role}`;
    document.getElementById('navAvatarIniciais').textContent = getInitials(s.nome);
    show('sessionChip');
    if (s.empresas.length > 1) {
      const switcher = document.getElementById('btnTrocarEmpresa');
      switcher.classList.remove('hidden');
      switcher.onclick = async () => {
        document.getElementById('sheetConta').close();
        const empresa = await escolherEmpresa(s.empresas, s.empresas.find(e => e.empresa_id === s.empresa_id));
        if (empresa.empresa_id === s.empresa_id) { hide('loginScreen'); show('appRoot'); return; }
        limparTemaEmpresa();
        selectEmpresa(empresa.empresa_id);
      };
    }
    if (authFeatures.linkIdentity) {
      const providers = { google: 'btnVincularGoogle', apple: 'btnVincularApple' };
      for (const [provider, id] of Object.entries(providers)) {
        if (!authFeatures[provider]) continue;
        const button = document.getElementById(id);
        show('vincularProvedores');
        show(id);
        button.onclick = async () => {
          const error = document.getElementById('vincularErro');
          button.disabled = true;
          error.textContent = '';
          try {
            const me = await fetchMe();
            if (me.user.id !== s.user_id || !me.empresas.some(e => e.empresa_id === s.empresa_id)) throw new AuthError();
            await openOAuth(provider, s.user_id);
          } catch (err) {
            error.textContent = err.message;
            button.disabled = false;
          }
        };
      }
    }
  }
  // Painel e lista de espera seguem a permissão efetiva (D-032): um profissional com o
  // pacote Recepção passa a ver os dois; sem ele, não vê.
  if (!sessionPode('painel:operacional')) hide('navDashboard');
  if (s?.permissoes && !['comanda:fechar', 'agenda:ver', 'comanda:historico'].some(codigo => sessionPode(codigo))) hide('navCheckout');
  if (sessionPode('painel:operacional') && sessionPode('caixa:conferir')) show('gestaoCaixa');
  if (s?.permissoes) {
    for (const [codigo, secoes] of [
      ['cadastros:ver', ['profissionais', 'servicos', 'produtos', 'formas']],
      ['clientes:ver', ['clientes']]
    ]) {
      if (sessionPode(codigo)) continue;
      secoes.forEach(secao => document.querySelector(`[data-subtab="${secao}"]`).classList.add('hidden'));
    }
  }
  if (!sessionPode('espera:ver')) {
    document.getElementById('btnAbrirListaEspera')?.classList.add('hidden');
    document.querySelector('.subtab-btn[data-subtab="espera"]')?.classList.add('hidden');
  }
  // Profissional: a agenda é o dia dele (D-030), salvo se ele também atua na recepção.
  if (s && s.principal === 'user' && s.role === 'profissional' && !sessionPode('agenda:ver', true)) {
    const rotuloAgenda = document.getElementById('navAgendaLabel');
    if (rotuloAgenda) rotuloAgenda.textContent = 'Hoje';
  }
  document.getElementById('btnEquipeMetas').classList.toggle('hidden', !podeVerMetasGanhos());
  if (podeVerMetasGanhos() && !podeVerMetasGanhos(true)) {
    document.getElementById('contaAcoes').before(document.getElementById('navMetas'));
  }
}

function showFatalError(error, retry = () => window.location.reload()) {
  const loading = document.getElementById('loadingScreen');
  const app = document.getElementById('appRoot');
  const fatal = document.getElementById('fatalError');
  if (loading) loading.classList.add('hidden');
  if (app) app.classList.add('hidden');
  if (fatal) fatal.classList.remove('hidden');
  const title = document.getElementById('fatalTitulo');
  const message = document.getElementById('fatalMensagem');
  const semInternet = error?.status !== 429 && navigator.onLine === false;
  if (title) title.textContent = error?.status === 429 ? 'Aguarde antes de tentar' : semInternet ? 'Você está sem internet' : 'Acesso indisponível';
  if (message) message.textContent = error?.status === 429
    ? 'Muitas tentativas. Aguarde e tente novamente.'
    : semInternet ? 'O app abre quando a conexão voltar. Se havia uma comanda salva neste aparelho, ela continua guardada.'
    : 'Não foi possível conectar ao servidor agora. Tente novamente em instantes.';
  document.getElementById('btnTentarNovamente').onclick = retry;
}

async function prepararAcesso() {
  for (;;) {
    try {
      await loadConfig({ prefetchMe: true });
      return;
    } catch (error) {
      // Enquanto a confirmação do callback não começou, é seguro repetir a configuração
      // nesta página. A URL já foi saneada; recarregar descartaria o retorno capturado.
      await new Promise(resolve => showFatalError(error, resolve));
      hide('fatalError');
      show('loadingScreen');
    }
  }
}

function onboardingAdiado() {
  try { return sessionStorage.getItem('hopeos.onboarding.adiado') === '1'; } catch { return false; }
}

// Troca de conta ou de empresa: os dados da outra empresa saem da tela na hora, antes do
// recarregamento. O assistente, o app e tudo o que vem depois dele no body (folhas, modais,
// diálogos, avisos) são esvaziados e escondidos; carregamento, erro e login ficam antes do
// app e continuam de pé. Diálogo aberto fecha antes (sairia vazio na camada do topo).
function apagarTelasOperacionais() {
  const appRoot = document.getElementById('appRoot');
  if (!appRoot) return;
  const operacionais = [...document.body.children].filter(node =>
    node.id === 'onboardingScreen' || node === appRoot ||
    (appRoot.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING && node.tagName !== 'SCRIPT'));
  for (const node of operacionais) {
    if (node.tagName === 'DIALOG' && node.open) node.close();
    node.replaceChildren();
    node.classList.add('hidden');
  }
}

function watchOperationalContext() {
  const initialState = structuredClone(state);
  let leaving = false;
  onAuthContextChanged(reason => {
    if (leaving) return;
    leaving = true;
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, structuredClone(initialState));
    // Depois dos outros ouvintes desta troca (comandas, checkout, conta SaaS), que ainda limpam
    // o próprio estado nos nós da tela; antes de qualquer pintura.
    queueMicrotask(apagarTelasOperacionais);
    hide('senhaForm'); hide('privacyCard'); hide('empresaCard'); hide('loginScreen');
    document.getElementById('loginSenha').value = '';
    document.getElementById('loginCodigo').value = '';
    document.getElementById('novaSenha').value = '';
    document.getElementById('novaSenha2').value = '';
    show('loadingScreen');
    if (reason === 'account') setAuthNotice('A conta deste navegador mudou.');
    // A navegação descarta também os dados privados nos módulos já inicializados.
    window.location.reload();
  });
  return () => leaving;
}

async function init() {
  const contextChanged = watchOperationalContext();
  const loadingMessage = document.getElementById('loadingMessage') || document.querySelector('#loadingScreen div:last-child');
  const slowBootTimer = setTimeout(() => {
    if (loadingMessage) loadingMessage.textContent = 'Conectando ao servidor... isso pode levar alguns segundos.';
  }, 3500);

  try {
    initNavegacao();
    initTema();
    document.getElementById('btnAbrirListaEspera')?.addEventListener('click', openListaEsperaModal);
    // Abrir a folha Comandas consulta as comandas (antes: abrir a dobra).
    stateBus.addEventListener('painel:folha', ev => {
      if (ev.detail === 'folhaComandas' && state.activeTab === 'dashboard' && podeEstornar()) atualizarComandasEstorno();
    });
  
    // FAB (New Appointment)
    const fab = document.getElementById('fab');
    if (fab) {
      fab.addEventListener('click', () => {
        openNovoAgendamentoModal();
      });
    }

    // Initialize UI sub-modules
    initAgenda();
    initLembretes();
    initCheckout();
    initRetornoCliente();
    initContasOnda05();
    initComandaTela();
    initAgendaNovo();
    initComandas(() => showTab('checkout', { abrirLista: false }));
    initDashboard();
    initCockpit();
    initPainelBento();
    initPainelComposicao();
    initPainelDinheiro();
    initPainelSaude();
    initPainelCapacidadeHistorica();
    initPainelPreferencias();
    initPainelPrecisa();
    initPainelPeriodo();
    initPainelSobDemanda();
    initDesempenho();
    montarModuloGestao(['clientes', 'profissionais', 'servicos', 'produtos', 'formas', 'espera'], initCadastros);

    document.getElementById('btnLogout')?.addEventListener('click', () => { limparTemaEmpresa(); logout(); });

    await prepararAcesso();
    let notice = getAuthNotice();
    try {
      if (await consumeAuthLink() === 'link') notice = 'Conta vinculada.';
    } catch (error) {
      if (contextChanged() || error instanceof StaleContextError) return;
      notice = error.message;
    }
    const passwordType = pendingPassword();
    if (passwordType) {
      clearTimeout(slowBootTimer);
      runDefinirSenha(passwordType);
      return;
    }
    if (!getSession()) await runLogin(notice);
    else {
      if (notice) showBanner(notice);
      await carregarSessao();
    }
    if (contextChanged()) return;
    aplicarSessaoNaUI();
    // Pós-/me: empresa e sessão confirmadas. Dispara onboarding, catálogo e agenda em paralelo
    // sem pintar #appRoot antes de confirmar se o assistente inicial deve abrir.
    const verificarOnboarding = sessionPode('empresa:configurar') && !onboardingAdiado();
    const [onboardingStatus] = await Promise.all([
      verificarOnboarding ? api('/onboarding/status') : Promise.resolve({ completo: true }),
      loadCatalog({ silent: true }),
      loadWeekAgenda({ deferExcecoes: true, silent: true })
    ]);
    if (contextChanged()) return;
    if (onboardingStatus && onboardingStatus.completo === false) {
      await abrirOnboarding(onboardingStatus.proximaFase);
      if (contextChanged()) return;
      document.getElementById('loadingScreen')?.classList.remove('hidden');
      await Promise.all([
        loadCatalog({ silent: true }),
        loadWeekAgenda({ deferExcecoes: true, silent: true })
      ]);
      if (contextChanged()) return;
    }


    // Instantiate Fuzzy Fields and store them in the global state
    state.fuzzyCliente = new FuzzyField('coCliente', state.catalog.clientes, {
      labelFn: c => c.nome,
      valueFn: c => c.id,
      busca: BUSCA_CLIENTE,
      detalheFn: c => c.apelido,
      onSelect: () => onCheckoutFieldChanged('cliente')
    });

    state.fuzzyServico = new FuzzyField('coServico', state.catalog.servicos.filter(s => s.ativo !== false), {
      labelFn: rotuloDeServico,
      valueFn: s => s.id,
      onSelect: servicoId => {
        onCheckoutFieldChanged('servico');
        onServicoSelected(servicoId);
      }
    });

    state.fuzzyProduto = new FuzzyField('coProduto', (state.catalog.produtos || []).filter(p => p.ativo !== false), {
      labelFn: p => `${p.nome} (${centsToBRL(p.preco_venda_centavos)})`,
      valueFn: p => p.id,
      onSelect: () => onCheckoutFieldChanged('produto')
    });

    state.fuzzyProfissional = new FuzzyField('coProfissional', state.catalog.profissionais.filter(p => p.ativo !== false), {
      labelFn: p => p.nome,
      valueFn: p => p.id,
      onSelect: () => onCheckoutFieldChanged('profissional')
    });

    state.fuzzyForma = new FuzzyField('coForma', state.catalog.formas_pagamento.filter(f => f.ativo !== false), {
      labelFn: f => f.label,
      valueFn: f => f.code,
      onSelect: () => onCheckoutFieldChanged('forma')
    });

    // Fuzzy search fields (modal novo agendamento) with cross-filtering
    state.fuzzyAgCliente = new FuzzyField('agCliente', state.catalog.clientes, {
      labelFn: c => c.nome,
      valueFn: c => c.id,
      busca: BUSCA_CLIENTE,
      detalheFn: c => c.apelido,
      fixa: true,
      onSelect: (clienteId) => { avisarReguaCliente(clienteId); stateBus.dispatchEvent(new CustomEvent('agenda:novo-escolha')); }
    });

    state.fuzzyAgServico = new FuzzyField('agServico', state.catalog.servicos.filter(s => s.ativo !== false), {
      labelFn: s => `${s.nome} (${centsToBRL(s.valor_centavos)})`,
      valueFn: s => s.id,
      fixa: true,
      onSelect: (servicoId) => {
        const links = state.catalog.profissional_servicos || [];
        const linkedProfIds = links.filter(l => l.servico_id === servicoId).map(l => l.profissional_id);
        state.fuzzyAgProfissional.setItems(state.catalog.profissionais.filter(p => p.ativo !== false && linkedProfIds.includes(p.id)));
        updateNovoAgendamentoPreview();
        refreshAgendaSlots();
        stateBus.dispatchEvent(new CustomEvent('agenda:novo-escolha'));
      }
    });

    state.fuzzyAgProfissional = new FuzzyField('agProfissional', state.catalog.profissionais.filter(p => p.ativo !== false), {
      labelFn: p => p.nome,
      valueFn: p => p.id,
      fixa: true,
      onSelect: (profissionalId) => {
        const links = state.catalog.profissional_servicos || [];
        const linkedServiceIds = links.filter(l => l.profissional_id === profissionalId).map(l => l.servico_id);
        state.fuzzyAgServico.setItems(state.catalog.servicos.filter(s => s.ativo !== false && linkedServiceIds.includes(s.id)));
        refreshAgendaSlots();
        stateBus.dispatchEvent(new CustomEvent('agenda:novo-escolha'));
      }
    });

    // Fuzzy search fields (modal reagendar) with cross-filtering
    state.fuzzyReNovoServico = new FuzzyField('reNovoServico', state.catalog.servicos.filter(s => s.ativo !== false), {
      labelFn: s => `${s.nome} (${centsToBRL(s.valor_centavos)})`,
      valueFn: s => s.id,
      onSelect: (servicoId) => {
        const links = state.catalog.profissional_servicos || [];
        const linkedProfIds = links.filter(l => l.servico_id === servicoId).map(l => l.profissional_id);
        state.fuzzyReNovoProfissional.setItems(state.catalog.profissionais.filter(p => p.ativo !== false && linkedProfIds.includes(p.id)));
      }
    });

    state.fuzzyReNovoProfissional = new FuzzyField('reNovoProfissional', state.catalog.profissionais.filter(p => p.ativo !== false), {
      labelFn: p => p.nome,
      valueFn: p => p.id,
      onSelect: (profissionalId) => {
        const links = state.catalog.profissional_servicos || [];
        const linkedServiceIds = links.filter(l => l.profissional_id === profissionalId).map(l => l.servico_id);
        state.fuzzyReNovoServico.setItems(state.catalog.servicos.filter(s => s.ativo !== false && linkedServiceIds.includes(s.id)));
      }
    });

    // Fuzzy search fields (modal lista de espera, F4.4)
    state.fuzzyLeCliente = new FuzzyField('leCliente', state.catalog.clientes, {
      labelFn: c => c.nome,
      valueFn: c => c.id,
      busca: BUSCA_CLIENTE,
      detalheFn: c => c.apelido,
      onSelect: () => {}
    });

    state.fuzzyLeServico = new FuzzyField('leServico', state.catalog.servicos.filter(s => s.ativo !== false), {
      labelFn: s => `${s.nome} (${centsToBRL(s.valor_centavos)})`,
      valueFn: s => s.id,
      onSelect: () => {}
    });

    state.fuzzyLeProfissional = new FuzzyField('leProfissional', state.catalog.profissionais.filter(p => p.ativo !== false), {
      labelFn: p => p.nome,
      valueFn: p => p.id,
      onSelect: () => {}
    });

    montarModuloGestao(['equipe'], initEquipe);
    montarModuloGestao(['equipe'], initPermissoes);
    montarModuloGestao(['escalas'], iniciarEscalasSobDemanda);
    montarModuloGestao(['online'], initAgendamentoOnline);
    montarModuloGestao(['identidade'], initIdentidadeMarca);
    montarModuloGestao(['regras'], initRegrasAgenda);
    montarModuloGestao(['planos'], initPlanos);
    montarModuloGestao(['assinantes'], initAssinantes);
    initSeries();
    initAtendimento();
    montarModuloGestao(['comissoes'], initComissoes);
    initGanhos();
    initPagarEquipe();
    initAgora();
    initCaixa();
    initGaveta({ temComandaPorFechar: temRascunhoCheckout });
    initEstorno();
    atualizarCartoes();
    if (sessionPode('empresa:configurar')) {
      const btnAssistente = document.getElementById('btnAbrirAssistente');
      btnAssistente?.classList.remove('hidden');
      btnAssistente?.addEventListener('click', async () => {
        if (btnAssistente.disabled) return;
        btnAssistente.disabled = true;
        try {
          await abrirOnboarding();
          if (!contextChanged()) {
            await Promise.all([loadCatalog({ silent: true }), loadWeekAgenda({ silent: true })]);
            if (!contextChanged()) { notifyCatalogUpdated(); notifyAgendaUpdated(); atualizarCartoes(); }
          }
        } catch (error) {
          if (!contextChanged()) showBanner(error.message || 'Não foi possível abrir o assistente. Tente novamente.');
        } finally {
          btnAssistente.disabled = false;
        }
      });
    }
    filtrarGestao();
  } catch (err) {
    clearTimeout(slowBootTimer);
    if (contextChanged() || err instanceof StaleContextError) return;
    if (['USER_INACTIVE', 'NO_ACTIVE_MEMBERSHIP'].includes(err.code)) {
      setAuthNotice(noAccess);
      await logout({ revoke: false });
      return;
    }
    if (err.code === 'NO_UNIT_ACCESS' && state.session) {
      const { empresa_id: bloqueada, empresas } = state.session;
      const alternativas = empresas.filter(empresa => empresa.empresa_id !== bloqueada);
      const outra = await escolherEmpresa(alternativas, null, 'Você não tem uma unidade ativa vinculada nesta empresa. Peça acesso ao administrador.');
      if (!contextChanged() && outra) selectEmpresa(outra.empresa_id);
      return;
    }
    if (err instanceof AuthError) {
      await runLogin('Sua sessão expirou. Entre novamente.');
      window.location.reload();
      return;
    }

    showFatalError(err);
    return;
  }

  clearTimeout(slowBootTimer);
  if (contextChanged()) return;

  const loading = document.getElementById('loadingScreen');
  const root = document.getElementById('appRoot');
  if (loading) loading.classList.add('hidden');
  if (root) root.classList.remove('hidden');

  // Pinta catálogo e agenda imediatamente com os dados já carregados em paralelo.
  notifyCatalogUpdated();
  notifyAgendaUpdated();

  // Fetches não críticos pós-paint: bloqueios da semana, dunning SaaS, avisos online e identidade.
  const agendarPosPaint = typeof requestAnimationFrame === 'function'
    ? fn => requestAnimationFrame(() => setTimeout(fn, 0))
    : fn => setTimeout(fn, 0);
  agendarPosPaint(() => {
    if (contextChanged()) return;
    loadWeekExcecoes().catch(() => {});
    initSaasConta();
    initOnlineNovos();
    getEmpresaIdentidade().then(tema => { if (!contextChanged()) aplicarTemaEmpresa(tema); }).catch(() => {});
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./service-worker.js', { scope: './' }).catch(() => {});
    // Versão nova instalada: a página aberta ainda roda o código antigo até recarregar.
    const rotuloVersao = v => String(v || '').replace('hope-os-shell-', '');
    navigator.serviceWorker.addEventListener('message', ev => {
      const d = ev.data || {};
      if (d.tipo === 'nova-versao') document.getElementById('bannerAtualizacao')?.classList.remove('hidden'); // fica até atualizar
      if (d.tipo === 'versao' && document.getElementById('appVersao')) document.getElementById('appVersao').textContent = rotuloVersao(d.versao);
    });
    document.getElementById('btnAtualizarApp')?.addEventListener('click', () => window.location.reload());
    // Versão em uso (para suporte) e checagem de atualização: ao voltar para o app e a cada 30 min
    // (a recepção deixa o app aberto o dia todo; o navegador sozinho demora a perguntar).
    navigator.serviceWorker.ready.then(reg => {
      const perguntar = () => { if (reg.active) reg.active.postMessage({ tipo: 'versao' }); };
      perguntar();
      const checar = () => reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checar(); });
      setInterval(checar, 30 * 60 * 1000);
    }).catch(() => {});
  }
}

// Link de convite/recuperação aberto numa aba onde o app já está: só o fragmento
// muda e a página não recarrega. Recarrega para o boot consumir o token.
window.addEventListener('hashchange', () => {
  if (/(^|[#&])(access_token|error|error_code)=/.test(window.location.hash)) window.location.reload();
});

// Comanda fechada: o fechamento do dia muda. Fora do Dashboard, a troca de aba já busca de novo.
stateBus.addEventListener('checkout:closed', () => {
  if (state.activeTab !== 'dashboard') return;
  if (sessionPode('caixa:conferir')) atualizarCaixa();
  if (folhaAberta('folhaComandas') && podeEstornar()) atualizarComandasEstorno();
});
// Hotfix H: loadCatalog troca state.catalog inteiro; os autocompletes de cliente guardavam a lista
// antiga e o cliente recém-criado não aparecia na comanda sem recarregar a página.
stateBus.addEventListener('catalog:updated', () => {
  const clientes = state.catalog.clientes || [];
  for (const campo of [state.fuzzyCliente, state.fuzzyAgCliente, state.fuzzyLeCliente]) campo?.setItems(clientes);
});
// Estorno feito: caixa do dia e dashboard mudam (linha negativa, relatórios).
stateBus.addEventListener('estorno:feito', () => {
  if (state.activeTab !== 'dashboard') return;
  if (sessionPode('caixa:conferir')) atualizarCaixa();
  if (sessionPode('painel:operacional')) atualizarDashboard();
});

// Listen to Tab Change event from event bus
stateBus.addEventListener('tab:change', (e) => {
  showTab(e.detail);
});

// Run
init();
