// Gestão → Identidade da marca (D-119, Migration 035).
// - Extração automática client-side via Canvas 2D (regras de barbearia, salão e wellness).
// - 3 amostras clicáveis + color picker manual + seletor de atmosfera (Automático/Claro/Escuro).
// - Preview instantâneo lado a lado: Agenda (com status travados) + App do Cliente White-Label.
// - Backend valida e recomputa todos os tokens WCAG AA ao salvar.
import { sessionPode } from '../state.js';
import {
  getEmpresaIdentidade,
  salvarEmpresaIdentidade,
  uploadEmpresaLogo,
  deleteEmpresaLogo,
  fetchEmpresaLogoBlob
} from '../api.js';
import { derivarTokensMarca, extrairPaletaDeImagem, normalizarHex } from '../brand-theme.js';
import { aplicarTemaEmpresa } from './tema.js';
import { showToast } from './toast.js';
import { escapeHtml } from '../utils.js';

const el = id => document.getElementById(id);

let estado = {
  carregado: false,
  salvo: null,
  themeMode: 'auto',
  themePrimaryHex: '#6D28D9',
  personalizadoCor: false,
  amostras: ['#18181B', '#174536', '#C59B5F'],
  avisoExtracao: '',
  logoUrl: null,
  temLogo: false
};

function limparLogoUrl() {
  if (estado.logoUrl) {
    URL.revokeObjectURL(estado.logoUrl);
    estado.logoUrl = null;
  }
}

function previewModoEscuro() {
  if (estado.themeMode === 'dark') return true;
  if (estado.themeMode === 'light') return false;
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

function atualizarPreviews() {
  const escuro = previewModoEscuro();
  const hex = normalizarHex(estado.themePrimaryHex) || '#6D28D9';
  const t = derivarTokensMarca(hex);
  const badge = el('marcaContrasteBadge');
  if (badge && t) {
    badge.textContent = `Contraste WCAG AA ${t.contrasteBotao.toFixed(1)}:1 (${t.onPrimaryHex === '#FFFFFF' ? 'texto branco' : 'texto escuro'})`;
  }
  const previews = document.querySelectorAll('#identidadeConteudo .marca-preview-card');
  previews.forEach(card => {
    card.style.setProperty('--pv-bg', escuro ? '#09090b' : '#fafafa');
    card.style.setProperty('--pv-surface', escuro ? '#18181b' : '#ffffff');
    card.style.setProperty('--pv-border', escuro ? '#27272a' : '#e4e4e7');
    card.style.setProperty('--pv-text', escuro ? '#fafafa' : '#09090b');
    if (t) {
      card.style.setProperty('--pv-primary', escuro ? t.darkPrimaryHex : t.primaryHex);
      card.style.setProperty('--pv-on-primary', escuro ? t.darkOnPrimaryHex : t.onPrimaryHex);
      card.style.setProperty('--pv-subtle', escuro ? t.darkSubtleRgba : t.subtleRgba);
      card.style.setProperty('--pv-accent', escuro ? t.accentDarkHex : t.accentLightHex);
    }
  });
}

function renderizar() {
  const box = el('identidadeConteudo');
  if (!box) return;
  const hexAtual = normalizarHex(estado.themePrimaryHex) || '#6D28D9';
  const t = derivarTokensMarca(hexAtual);
  const logoHtml = estado.logoUrl
    ? `<img src="${escapeHtml(estado.logoUrl)}" alt="Logotipo do estabelecimento"/>`
    : '<span>Sem logo</span>';

  const swatchesHtml = estado.amostras.map((cor, idx) => {
    const ativo = estado.personalizadoCor && cor.toUpperCase() === hexAtual.toUpperCase();
    return `<button type="button" class="marca-swatch" data-marca-swatch="${escapeHtml(cor)}" aria-pressed="${ativo ? 'true' : 'false'}" aria-label="Usar cor ${escapeHtml(cor)}">
      <span class="marca-swatch-cor" style="background:${escapeHtml(cor)}"></span>
      <span>${idx === 0 ? 'Sugestão 1' : idx === 1 ? 'Sugestão 2' : 'Sugestão 3'} · ${escapeHtml(cor)}</span>
    </button>`;
  }).join('');

  const atmosBtns = [
    ['auto', 'Automático'],
    ['light', 'Claro (Salão / Spa)'],
    ['dark', 'Escuro (Barbearia)']
  ].map(([val, rotulo]) => `<button type="button" class="marca-atmos-btn" data-marca-modo="${val}" aria-pressed="${estado.themeMode === val ? 'true' : 'false'}">${escapeHtml(rotulo)}</button>`).join('');

  box.innerHTML = `
    <div class="marca-studio">
      <section class="marca-bloco">
        <h3>1. Logotipo e extração automática</h3>
        <div class="marca-logo-area">
          <div class="marca-logo-box" id="marcaLogoBox">${logoHtml}</div>
          <div class="marca-logo-acoes">
            <input type="file" id="marcaLogoInput" accept="image/png,image/jpeg,image/webp" class="hidden"/>
            <button type="button" class="btn btn-secondary" id="btnMarcaEscolherLogo">${estado.temLogo ? 'Trocar logotipo' : 'Enviar logotipo'}</button>
            ${estado.temLogo ? '<button type="button" class="btn btn-secondary" id="btnMarcaRemoverLogo">Remover logo</button>' : ''}
          </div>
        </div>
        <p class="body-sm text-tertiary">PNG, JPEG ou WebP até 2 MB. Ao enviar o logotipo, o sistema ignora fundo branco/transparente e sugere 3 cores + atmosfera automaticamente (incluindo logos pretos e dourados).</p>
        ${estado.avisoExtracao ? `<p class="body-sm" id="marcaExtracaoInfo" role="status">${escapeHtml(estado.avisoExtracao)}</p>` : ''}
      </section>

      <section class="marca-bloco">
        <h3>2. Cor da marca (15% destaque · 5% botão principal)</h3>
        <div class="marca-amostras" id="marcaAmostras">${swatchesHtml}</div>
        <div class="marca-picker-row">
          <label for="marcaCorPicker" class="body-sm">Ajuste fino:</label>
          <input type="color" id="marcaCorPicker" value="${escapeHtml(hexAtual)}" aria-label="Escolher cor da marca"/>
          <input type="text" id="marcaCorHex" value="${escapeHtml(hexAtual)}" maxlength="7" aria-label="Código hexadecimal da cor"/>
          <span class="marca-contraste-badge" id="marcaContrasteBadge">Contraste WCAG AA ${t ? t.contrasteBotao.toFixed(1) : '4.5'}:1</span>
        </div>
      </section>

      <section class="marca-bloco">
        <h3>3. Atmosfera do estabelecimento</h3>
        <div class="marca-atmosferas" role="group" aria-label="Atmosfera do tema">${atmosBtns}</div>
        <p class="body-sm text-tertiary">Define o padrão do App do Cliente e da equipe (cada pessoa ainda pode escolher Claro/Escuro em Minha Conta).</p>
      </section>

      <section class="marca-bloco">
        <h3>4. Pré-visualização instantânea (80% neutro · status travados)</h3>
        <div class="marca-previews">
          <div class="marca-preview-card" id="marcaPreviewAgenda">
            <div class="marca-preview-head">
              <strong>Agenda · Recepção</strong>
              <span class="marca-preview-chip">Meta 84%</span>
            </div>
            <div class="marca-preview-surface">
              <div class="marca-preview-row"><span><span class="marca-preview-dot ok"></span>09:00 · Confirmado</span><span>10:00</span></div>
              <div class="marca-preview-row"><span><span class="marca-preview-dot svc"></span>10:00 · Em atendimento</span><span>10:45</span></div>
              <div class="marca-preview-row"><span><span class="marca-preview-dot pend"></span>11:00 · Aguardando</span><span>11:30</span></div>
              <div class="marca-preview-row"><span><span class="marca-preview-dot err"></span>14:00 · Falta</span><span>14:30</span></div>
            </div>
            <div class="marca-preview-cta">Novo agendamento</div>
          </div>

          <div class="marca-preview-card" id="marcaPreviewCliente">
            <div class="marca-preview-head">
              <div style="display:flex;align-items:center;gap:8px;">
                ${estado.logoUrl ? `<img class="marca-preview-logo" src="${escapeHtml(estado.logoUrl)}" alt=""/>` : ''}
                <strong>App do Cliente</strong>
              </div>
              <span class="marca-preview-chip">White-Label</span>
            </div>
            <div class="marca-preview-surface">
              <div class="marca-preview-row"><strong>Corte + Barba</strong><span>R$ 100</span></div>
              <div class="marca-preview-row"><span>Amanhã · 10:30</span><span>45 min</span></div>
            </div>
            <div class="marca-preview-cta">Confirmar reserva</div>
          </div>
        </div>
      </section>

      <div class="marca-acoes-rodape">
        <button type="button" class="btn btn-primary" id="btnMarcaSalvar">Salvar identidade visual</button>
        <button type="button" class="btn btn-secondary" id="btnMarcaRestaurar">Restaurar padrão</button>
      </div>
    </div>
  `;

  atualizarPreviews();
  ligarEventos();
}

function ligarEventos() {
  const inputFile = el('marcaLogoInput');
  el('btnMarcaEscolherLogo')?.addEventListener('click', () => inputFile?.click());
  inputFile?.addEventListener('change', async () => {
    const file = inputFile.files?.[0];
    if (!file) return;
    await enviarLogoEExtrair(file);
  });

  el('btnMarcaRemoverLogo')?.addEventListener('click', async () => {
    const btn = el('btnMarcaRemoverLogo');
    if (btn) btn.disabled = true;
    try {
      const data = await deleteEmpresaLogo();
      limparLogoUrl();
      estado.temLogo = false;
      estado.salvo = data;
      estado.avisoExtracao = 'Logotipo removido.';
      aplicarTemaEmpresa(data);
      renderizar();
      showToast('Logotipo removido.', 'ok');
    } catch (err) {
      showToast(err.message || 'Erro ao remover logotipo.', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.querySelectorAll('[data-marca-swatch]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cor = normalizarHex(btn.dataset.marcaSwatch);
      if (!cor) return;
      estado.themePrimaryHex = cor;
      estado.personalizadoCor = true;
      renderizar();
    });
  });

  el('marcaCorPicker')?.addEventListener('input', ev => {
    const cor = normalizarHex(ev.target.value);
    if (!cor) return;
    estado.themePrimaryHex = cor;
    estado.personalizadoCor = true;
    const hexInput = el('marcaCorHex');
    if (hexInput) hexInput.value = cor;
    atualizarPreviews();
  });

  el('marcaCorHex')?.addEventListener('change', ev => {
    const cor = normalizarHex(ev.target.value);
    if (!cor) {
      ev.target.value = estado.themePrimaryHex;
      showToast('Informe um hexadecimal válido (ex.: #C59B5F).', 'err');
      return;
    }
    estado.themePrimaryHex = cor;
    estado.personalizadoCor = true;
    const picker = el('marcaCorPicker');
    if (picker) picker.value = cor;
    atualizarPreviews();
  });

  document.querySelectorAll('[data-marca-modo]').forEach(btn => {
    btn.addEventListener('click', () => {
      estado.themeMode = btn.dataset.marcaModo || 'auto';
      renderizar();
    });
  });

  el('btnMarcaSalvar')?.addEventListener('click', salvar);
  el('btnMarcaRestaurar')?.addEventListener('click', restaurar);
}

async function enviarLogoEExtrair(file) {
  if (file.size > 2 * 1024 * 1024) {
    showToast('O logotipo deve ter no máximo 2 MB.', 'err');
    return;
  }
  const btn = el('btnMarcaEscolherLogo');
  if (btn) btn.disabled = true;
  try {
    // 1. Extração inteligente client-side via Canvas 2D
    let paleta = null;
    try {
      paleta = await extrairPaletaDeImagem(file);
    } catch (_) { /* imagem válida ainda pode subir sem extração */ }

    // 2. Upload binário seguro (magic bytes no backend)
    const data = await uploadEmpresaLogo(file);
    limparLogoUrl();
    estado.logoUrl = URL.createObjectURL(file);
    estado.temLogo = true;
    estado.salvo = data;

    if (paleta) {
      estado.amostras = paleta.amostras;
      estado.themePrimaryHex = paleta.primariaSugerida;
      estado.personalizadoCor = true;
      estado.themeMode = paleta.atmosferaSugerida;
      estado.avisoExtracao = paleta.monocromatico
        ? 'Logo monocromático detectado: aplicamos Preto Carvão (#18181B) no claro / Branco (#FFFFFF) no escuro e sugerimos atmosfera escura.'
        : `Paleta extraída do logotipo! Sugerimos atmosfera ${paleta.atmosferaSugerida === 'dark' ? 'Escura' : 'Clara'} e cor principal ${paleta.primariaSugerida}.`;
    } else {
      estado.avisoExtracao = 'Logotipo salvo com sucesso.';
    }
    renderizar();
    showToast('Logotipo salvo e paleta sugerida.', 'ok');
  } catch (err) {
    showToast(err.message || 'Não foi possível enviar o logotipo.', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function salvar() {
  const btn = el('btnMarcaSalvar');
  if (btn) btn.disabled = true;
  try {
    const payload = {
      themeMode: estado.themeMode,
      themePrimaryHex: estado.personalizadoCor ? normalizarHex(estado.themePrimaryHex) : null
    };
    const data = await salvarEmpresaIdentidade(payload);
    estado.salvo = data;
    estado.themeMode = data.themeMode || 'auto';
    if (data.themePrimaryHex) {
      estado.themePrimaryHex = data.themePrimaryHex;
      estado.personalizadoCor = true;
    }
    aplicarTemaEmpresa(data);
    renderizar();
    showToast('Identidade visual salva e aplicada!', 'ok');
  } catch (err) {
    showToast(err.message || 'Erro ao salvar identidade visual.', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function restaurar() {
  const btn = el('btnMarcaRestaurar');
  if (btn) btn.disabled = true;
  try {
    const data = await salvarEmpresaIdentidade({ resetar: true });
    estado.salvo = data;
    estado.themeMode = 'auto';
    estado.themePrimaryHex = '#6D28D9';
    estado.personalizadoCor = false;
    estado.avisoExtracao = 'Cores e atmosfera restauradas ao padrão KortexOS.';
    aplicarTemaEmpresa(data);
    renderizar();
    showToast('Identidade visual restaurada ao padrão.', 'ok');
  } catch (err) {
    showToast(err.message || 'Erro ao restaurar identidade.', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function carregarIdentidadeMarca() {
  const box = el('identidadeConteudo');
  if (box && !estado.carregado) box.innerHTML = '<p class="body-sm text-tertiary">Carregando…</p>';
  try {
    const data = await getEmpresaIdentidade();
    estado.carregado = true;
    estado.salvo = data;
    estado.themeMode = data.themeMode || 'auto';
    estado.temLogo = Boolean(data.temLogo);
    if (data.themePrimaryHex) {
      estado.themePrimaryHex = data.themePrimaryHex;
      estado.personalizadoCor = true;
      if (!estado.amostras.includes(data.themePrimaryHex)) {
        estado.amostras = [data.themePrimaryHex, ...estado.amostras.slice(0, 2)];
      }
    } else {
      estado.themePrimaryHex = '#6D28D9';
      estado.personalizadoCor = false;
    }
    limparLogoUrl();
    if (estado.temLogo) {
      const blob = await fetchEmpresaLogoBlob();
      if (blob) estado.logoUrl = URL.createObjectURL(blob);
    }
    renderizar();
  } catch (err) {
    if (box) box.innerHTML = `<p class="body-sm">${escapeHtml(err.message || 'Não foi possível carregar a identidade visual.')}</p>`;
  }
}

export function initIdentidadeMarca() {
  if (!sessionPode('empresa:configurar')) return;
  el('subtabBtnIdentidade')?.classList.remove('hidden');
  el('subtabBtnIdentidade')?.addEventListener('click', carregarIdentidadeMarca);
}
