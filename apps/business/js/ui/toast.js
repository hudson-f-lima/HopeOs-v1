import { escapeHtml } from '../utils.js';

const TOAST_LIMIT = 3;
let toastQueue = [];
let activeToasts = [];

export function showToast({ type = 'info', title, message, duration = 4000, action }) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const id = 'toast-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5);

  const toastObj = { id, type, title, message, duration, action };
  
  if (activeToasts.length >= TOAST_LIMIT) {
    toastQueue.push(toastObj);
    return;
  }
  
  renderToast(toastObj, container);
}

function renderToast(toastObj, container) {
  activeToasts.push(toastObj);
  
  const toastEl = document.createElement('div');
  toastEl.className = `toast toast-${toastObj.type}`;
  toastEl.id = toastObj.id;
  
  let icon = '';
  if (toastObj.type === 'success') icon = '✅';
  else if (toastObj.type === 'error') icon = '❌';
  else if (toastObj.type === 'warning') icon = '⚠️';
  else icon = 'ℹ️';

  let html = `<div class="toast-icon">${icon}</div>
              <div class="toast-content">`;
              
  if (toastObj.title) {
    html += `<div class="toast-title">${escapeHtml(toastObj.title)}</div>`;
  }
  
  html += `<div class="toast-message">${escapeHtml(toastObj.message)}</div>`;
  
  if (toastObj.action) {
    html += `<button class="toast-action-btn">${escapeHtml(toastObj.action.label)}</button>`;
  }
  
  html += `</div><button class="toast-close" aria-label="Fechar toast">×</button>`;
  
  toastEl.innerHTML = html;
  container.appendChild(toastEl);
  
  // Animate in
  requestAnimationFrame(() => {
    toastEl.classList.add('toast-visible');
  });

  const removeToast = () => {
    toastEl.classList.remove('toast-visible');
    toastEl.addEventListener('transitionend', () => {
      if (toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
      activeToasts = activeToasts.filter(t => t.id !== toastObj.id);
      if (toastQueue.length > 0) {
        const nextToast = toastQueue.shift();
        renderToast(nextToast, container);
      }
    });
  };

  const closeBtn = toastEl.querySelector('.toast-close');
  if (closeBtn) closeBtn.addEventListener('click', removeToast);

  if (toastObj.action && toastObj.action.onClick) {
    const actionBtn = toastEl.querySelector('.toast-action-btn');
    if (actionBtn) {
      actionBtn.addEventListener('click', () => {
        toastObj.action.onClick();
        removeToast();
      });
    }
  }

  if (toastObj.duration > 0) {
    setTimeout(() => {
      if (activeToasts.find(t => t.id === toastObj.id)) {
        removeToast();
      }
    }, toastObj.duration);
  }
}

// Tela sob demanda (Onda 2 de desempenho): carregar() traz o módulo da tela com import(). Passando de
// 150 ms, avisa que está carregando; sem rede, explica e oferece tentar de novo. Erro de dentro de
// abrir() segue para quem chamou, como antes.
export async function abrirSobDemanda(carregar, abrir) {
  const aviso = setTimeout(() => showToast({ type: 'info', message: 'Carregando…', duration: 2000 }), 150);
  let modulo;
  try {
    modulo = await carregar();
  } catch (_) {
    showToast({
      type: 'error',
      message: 'Não foi possível abrir agora. Verifique a conexão.',
      action: { label: 'Tentar de novo', onClick: () => { abrirSobDemanda(carregar, abrir); } }
    });
    return undefined;
  } finally {
    clearTimeout(aviso);
  }
  return abrir(modulo);
}
