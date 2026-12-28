// Cadastro rápido de cliente no novo agendamento (D-032, 2026-11-15). Quem tem
// clientes:criar (todos os papéis) cadastra nome e WhatsApp sem sair do agendamento.
// O profissional não vê o contato de clientes já cadastrados: só o nome volta do servidor.
import { api } from '../api.js';
import { state, stateBus, sessionPode, notifyCatalogUpdated } from '../state.js';
import { clientesComNomeParecido, escolherOpcao } from '../utils.js';

const el = id => document.getElementById(id);

function fechar() {
  el('agNovoCliente').classList.add('hidden');
  el('btnAgNovoCliente').classList.remove('hidden');
  el('agNovoClienteErro').classList.add('hidden');
}

// Chamado ao abrir o modal de novo agendamento.
export function resetClienteRapido() {
  if (!el('agNovoCliente')) return;
  el('agNovoClienteNome').value = '';
  el('agNovoClienteZap').value = '';
  fechar();
  el('btnAgNovoCliente').classList.toggle('hidden', !sessionPode('clientes:criar'));
}

// Nome escrito que ficou sem efeito (cadastro não salvo, ou ninguém escolhido na lista): leva ao campo e diz
// o que falta. Campo vazio = sem cliente mesmo.
export function clientePendente(escolhidoId) {
  if (!el('agNovoCliente').classList.contains('hidden') && el('agNovoClienteNome').value.trim()) {
    el('btnAgNovoClienteSalvar').focus();
    return 'Salve o cliente novo antes de agendar, ou toque em Cancelar no cadastro.';
  }
  const digitado = el('agCliente').value.trim();
  if (escolhidoId || !digitado) return '';
  el('agCliente').focus();
  return 'O cliente "' + digitado + '" não foi escolhido. Toque no nome na lista, cadastre, ou apague o campo para agendar sem cliente.';
}

async function salvar() {
  const nome = el('agNovoClienteNome').value.trim();
  const whatsapp = el('agNovoClienteZap').value.trim();
  const erro = el('agNovoClienteErro');
  if (!nome) { erro.textContent = 'Informe o nome do cliente.'; erro.classList.remove('hidden'); el('agNovoClienteNome').focus(); return; }
  // Nome parecido com cliente já cadastrado (D-062): oferece usar o cadastro existente.
  const parecidos = clientesComNomeParecido(nome, state.catalog.clientes);
  if (parecidos.length) {
    const escolha = await escolherOpcao({
      title: 'Cliente parecido já cadastrado',
      message: 'Já existe: ' + parecidos.map(c => c.nome).join(', ') + '. Usar o cadastro existente evita cliente duplicado.',
      opcoes: [
        ...parecidos.map((c, i) => ({ valor: 'usar:' + c.id, rotulo: 'Usar ' + c.nome, destaque: i === 0 })),
        { valor: 'novo', rotulo: 'Cadastrar novo mesmo assim' }
      ]
    });
    if (!escolha) return;
    if (escolha.startsWith('usar:')) {
      state.fuzzyAgCliente.setValue(escolha.slice(5));
      stateBus.dispatchEvent(new CustomEvent('agenda:novo-escolha'));
      fechar();
      return;
    }
  }
  const botao = el('btnAgNovoClienteSalvar');
  botao.disabled = true;
  try {
    const criado = await api('/clientes', { method: 'POST', body: whatsapp ? { nome, whatsapp } : { nome } });
    state.catalog.clientes.push({ id: criado.id, nome: criado.nome, ativo: true });
    state.fuzzyAgCliente.setItems(state.catalog.clientes);
    notifyCatalogUpdated(); // Hotfix H: a comanda também passa a achar o cliente novo.
    state.fuzzyAgCliente.setValue(criado.id);
    stateBus.dispatchEvent(new CustomEvent('agenda:novo-escolha'));
    fechar();
  } catch (err) {
    erro.textContent = err.message;
    erro.classList.remove('hidden');
  } finally {
    botao.disabled = false;
  }
}

export function initClienteRapido() {
  if (!el('agNovoCliente')) return;
  el('btnAgNovoCliente').addEventListener('click', () => {
    // O que já foi digitado na busca vira o nome, se ninguém foi escolhido.
    if (!state.fuzzyAgCliente.getValue()) el('agNovoClienteNome').value = el('agCliente').value.trim();
    el('btnAgNovoCliente').classList.add('hidden');
    el('agNovoCliente').classList.remove('hidden');
    state.fuzzyAgCliente.closeDropdown();
    el(el('agNovoClienteNome').value ? 'agNovoClienteZap' : 'agNovoClienteNome').focus();
  });
  el('btnAgNovoClienteCancelar').addEventListener('click', fechar);
  el('btnAgNovoClienteSalvar').addEventListener('click', salvar);
}
