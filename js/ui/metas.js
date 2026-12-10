// Gestão > Ganhos: metas do mês e ranking (D-019, migration 011).
// Gestão define a meta de cada profissional e liga ou desliga o ranking para a equipe.
// O profissional vê as próprias metas e, se o salão ligou, a posição dele no ranking —
// sem o valor em reais dos colegas. O progresso vem do servidor; nada é calculado aqui.
import { api } from '../api.js';
import { sessionRoleIn, sessionPode, salvarEmpresa, stateBus, state } from '../state.js';
import { escapeHtml, centsToBRL } from '../utils.js';
import { readCents, readNumber, setMasked } from '../components/number-mask.js';

const el = id => document.getElementById(id);
// Meta do salão (D-101): percentual com uma casa, vírgula decimal.
const pctSalao = v => String(v).replace('.', ',') + '%';
const NOTA_META_SALAO = '<p class="body-sm text-tertiary" data-meta-salao-nota style="margin:4px 0 0;">Soma das metas de faturamento e de produtos da equipe contra tudo o que o salão vendeu. Desde a D-101 (29/11) entram os produtos: o percentual de meses passados pode ter mudado.</p>';
const gestao = () => sessionPode('metas:definir');
const ROTULO = { faturamento: 'Faturamento em serviços', atendimentos: 'Atendimentos', produtos: 'Venda de produtos' };
const valor = (tipo, v) => (tipo === 'atendimentos' ? String(v) : centsToBRL(v));
let contexto = { mes: null, profissionalId: null };
let metasSeq = 0;
let salvandoMetas = false;
export function cancelarEdicaoMetas() { metasSeq++; contexto = { mes: null, profissionalId: null }; }

function renderMetas(lista) {
  const linhas = lista.map(m => `
    <div class="meta-linha" data-meta="${escapeHtml(m.tipo)}" data-percentual="${m.percentual}" data-atingida="${m.atingida ? 1 : 0}">
      <div class="row"><span>${ROTULO[m.tipo]}${m.atingida ? ' · meta atingida' : ''}</span><b>${valor(m.tipo, m.realizado)} de ${valor(m.tipo, m.alvo)} (${m.percentual}%)</b></div>${m.revisada ? `
      <p class="list-count-hint meta-revisada" data-meta-original="${m.alvoOriginal}">Meta revisada no mês · original ${valor(m.tipo, m.alvoOriginal)}</p>` : ''}
      <progress max="100" value="${Math.min(100, m.percentual)}" aria-label="${ROTULO[m.tipo]}: ${m.percentual}% da meta"></progress>
    </div>`).join('');
  el('metasLista').innerHTML = linhas || `<p class="empty-state">${gestao() ? 'Nenhuma meta definida para este mês.' : 'O salão não definiu meta para você neste mês.'}</p>`;
}

// Meta do salão (D-027): reconhecimento sem valor. Só totais do salão; não entra em
// comissão nem em pagamento. Some quando o mês não tem metas de faturamento.
async function atualizarMetaSalao(mes) {
  const bloco = el('metaSalaoBloco');
  if (!bloco) return;
  try {
    const m = await api(`/gamificacao/meta-salao?mes=${encodeURIComponent(mes)}`);
    if (!m.temMetas) { bloco.classList.add('hidden'); bloco.innerHTML = ''; return; }
    const pct = Math.min(100, Math.max(0, m.percentual));
    bloco.innerHTML = m.reconhecida
      ? `<div class="meta-salao-selo"><span aria-hidden="true">★</span> Meta do salão atingida neste mês</div><p class="body-sm text-tertiary" style="margin:4px 0 0;">${centsToBRL(m.realizadoCentavos)} de ${centsToBRL(m.metaCentavos)} em serviços e produtos.</p>${NOTA_META_SALAO}`
      : `<div class="body-sm"><b>Meta do salão:</b> ${pctSalao(m.percentual)} (${centsToBRL(m.realizadoCentavos)} de ${centsToBRL(m.metaCentavos)} em serviços e produtos)</div><progress max="100" value="${pct}" aria-label="Meta do salão: ${pctSalao(m.percentual)}"></progress>${NOTA_META_SALAO}`;
    bloco.classList.remove('hidden');
  } catch (_) {
    bloco.classList.add('hidden'); bloco.innerHTML = '';
  }
}

export async function atualizarMetas(mes, profissionalId, { apenasEdicao = false } = {}) {
  const seq = ++metasSeq, sessao = state.session;
  contexto = { mes, profissionalId: profissionalId || null, apenasEdicao };
  el('metasErro').textContent = '';
  // Gestão vê a meta do salão no topo da lista da equipe; aqui só o profissional.
  if (!gestao() && !apenasEdicao) atualizarMetaSalao(mes);
  try {
    const r = await api(`/metas?mes=${encodeURIComponent(mes)}`);
    if (seq !== metasSeq || sessao !== state.session) return;
    const lista = sessionPode('metas:ver', true) ? r.metas.filter(m => m.profissionalId === profissionalId) : r.metas;
    if (!apenasEdicao) renderMetas(lista);
    if (gestao()) {
      const alvo = tipo => (lista.find(m => m.tipo === tipo) || {}).alvo;
      setMasked(el('metaFaturamento'), alvo('faturamento'), 'cents');
      setMasked(el('metaProdutos'), alvo('produtos'), 'cents');
      el('metaAtendimentos').value = alvo('atendimentos') || '';
      el('metasForm').classList.toggle('hidden', !profissionalId);
      travarMesFechado(Boolean(r.mesFechado));
      prepararMotivo(r);
      prepararCorte(r.diaCorte);
    }
    el('metasBloco').classList.remove('hidden');
    prepararHistorico();
  } catch (err) {
    if (seq !== metasSeq || sessao !== state.session) return;
    el('metasErro').textContent = err.message;
  }
}

// D-104: depois do dia de corte, mudar a meta do mês atual pede motivo (o servidor exige).
function prepararMotivo(r) {
  contexto.exigeMotivo = Boolean(r.exigeMotivo) && !r.mesFechado;
  el('metaMotivoWrap').classList.toggle('hidden', !contexto.exigeMotivo);
  el('metaMotivoRotulo').textContent = `Motivo da mudança (obrigatório depois do dia ${r.diaCorte})`;
  el('metaMotivo').value = '';
}

// Dia de corte: só quem configura a empresa muda.
function prepararCorte(diaCorte) {
  const pode = sessionPode('empresa:configurar');
  el('metaCorteWrap').classList.toggle('hidden', !pode);
  if (pode) { el('metaDiaCorte').value = String(diaCorte || 10); el('metaCorteMsg').textContent = ''; }
}

async function salvarCorte() {
  const msg = el('metaCorteMsg');
  const n = Number(el('metaDiaCorte').value.trim());
  if (!Number.isInteger(n) || n < 1 || n > 28) { msg.textContent = 'Use um dia entre 1 e 28.'; return; }
  const botao = el('btnSalvarCorte');
  botao.disabled = true;
  try {
    await salvarEmpresa({ metasDiaCorte: n });
    const aviso = `Dia de corte salvo: a partir do dia ${n + 1}, mudar a meta do mês pede motivo.`;
    if (contexto.mes) await atualizarMetas(contexto.mes, contexto.profissionalId, { apenasEdicao: contexto.apenasEdicao }); // recarrega e limpa a mensagem
    msg.textContent = aviso;
  } catch (err) {
    msg.textContent = err.message;
  } finally { botao.disabled = false; }
}

// Histórico das alterações (D-104): carregado quando a pessoa abre o bloco.
const ACAO = { criacao: 'Definiu', alteracao: 'Mudou', remocao: 'Retirou', migracao_030: 'Valor de base' };
const dataBr = d => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
function prepararHistorico() {
  const det = el('metasHistorico');
  if (!det) return;
  const alvo = gestao() ? contexto.profissionalId : 'eu';
  det.classList.toggle('hidden', !alvo);
  det.open = false;
  el('metasHistoricoLista').replaceChildren();
}

async function carregarHistorico() {
  const seq=metasSeq,sessao=state.session;
  const lista = el('metasHistoricoLista');
  if (!el('metasHistorico').open || !contexto.mes) return;
  lista.innerHTML = '<li class="empty-state">Carregando…</li>';
  try {
    const q = `mes=${encodeURIComponent(contexto.mes)}` + (gestao() && contexto.profissionalId ? `&profissionalId=${encodeURIComponent(contexto.profissionalId)}` : '');
    const r = await api(`/metas/historico?${q}`);
    if(seq!==metasSeq||sessao!==state.session)return;
    lista.innerHTML = r.eventos.length ? r.eventos.map(e => {
      const de = e.valorAnterior === null ? '' : valor(e.tipo, e.valorAnterior) + ' → ';
      const para = e.valorNovo === null ? 'sem meta' : valor(e.tipo, e.valorNovo);
      return `<li data-acao="${escapeHtml(e.acao)}"${e.reducaoTardia ? ' data-tardia="1"' : ''}>
        <div class="row"><span>${escapeHtml(dataBr(e.dataLocal))} · ${escapeHtml(ACAO[e.acao] || e.acao)} ${escapeHtml(ROTULO[e.tipo] || e.tipo)}</span><b>${escapeHtml(de + para)}</b></div>
        <p class="list-count-hint">${e.autor ? escapeHtml(e.autor) : 'Registro da migração'}${e.motivo ? ' · “' + escapeHtml(e.motivo) + '”' : ''}${e.reducaoTardia ? ' · <span class="meta-tardia">redução depois do dia de corte</span>' : ''}</p>
      </li>`;
    }).join('') : '<li class="empty-state">Nenhuma alteração neste mês.</li>';
  } catch (err) {
    if(seq===metasSeq&&sessao===state.session) lista.innerHTML = `<li class="empty-state">${escapeHtml(err.message)}</li>`;
  }
}

// Mês fechado (D-103): o servidor recusa; a tela já mostra o formulário só para leitura.
const CAMPOS_META = ['metaFaturamento', 'metaProdutos', 'metaAtendimentos', 'metaIncremento', 'btnSugerirMetas', 'btnSalvarMetas'];
function travarMesFechado(fechado) {
  contexto.fechado = fechado;
  CAMPOS_META.forEach(id => { const x = el(id); if (x) x.disabled = fechado; });
  const aviso = el('metasFechado');
  if (aviso) aviso.classList.toggle('hidden', !fechado);
}

async function salvarMetas() {
  if (salvandoMetas) return;
  const alvoContexto = { ...contexto };
  const versao = metasSeq;
  const msg = el('metasMsg');
  msg.textContent = '';
  if (!contexto.profissionalId) { msg.textContent = 'Escolha um profissional.'; return; }
  if (contexto.fechado) { msg.textContent = 'Mês fechado: as metas deste mês não podem mais ser alteradas.'; return; }
  const fat = readCents(el('metaFaturamento'));
  const atdTexto = el('metaAtendimentos').value.trim();
  const atd = atdTexto === '' ? null : Number(atdTexto);
  const prod = readCents(el('metaProdutos'));
  if (Number.isNaN(fat)) { msg.textContent = 'Meta de faturamento inválida. Use, por exemplo, 5000,00.'; return; }
  if (Number.isNaN(prod)) { msg.textContent = 'Meta de produtos inválida. Use, por exemplo, 800,00.'; return; }
  if (atd !== null && (!Number.isInteger(atd) || atd < 0)) { msg.textContent = 'Meta de atendimentos deve ser um número inteiro.'; return; }
  const botao = el('btnSalvarMetas');
  salvandoMetas = true;
  botao.disabled = true;
  msg.textContent = 'Salvando metas…';
  const motivo = el('metaMotivo').value.trim();
  try {
    // Campo vazio remove a meta daquele tipo.
    for (const [tipo, valorAlvo] of [['faturamento', fat], ['produtos', prod], ['atendimentos', atd]]) {
      await api('/metas', { method: 'PUT', body: { profissionalId: alvoContexto.profissionalId, mes: alvoContexto.mes, tipo, valorAlvo: valorAlvo || null, ...(motivo ? { motivo } : {}) } });
    }
    stateBus.dispatchEvent(new Event('metas:updated'));
    if (versao === metasSeq) {
      msg.textContent = 'Metas salvas.';
      await atualizarMetas(alvoContexto.mes, alvoContexto.profissionalId, { apenasEdicao: alvoContexto.apenasEdicao });
    }
  } catch (err) {
    msg.textContent = err.message;
  } finally { salvandoMetas = false; botao.disabled = Boolean(contexto.fechado); }
}

// Preenche o formulário com a sugestão do servidor (média de 3 meses + crescimento).
// Nada é gravado até a gestão tocar em "Salvar metas".
async function sugerirMetas() {
  const seq=metasSeq,sessao=state.session;
  const msg = el('metasSugestaoMsg');
  msg.textContent = '';
  if (!contexto.profissionalId) { msg.textContent = 'Escolha um profissional.'; return; }
  const inc = readNumber(el('metaIncremento'));
  if (!Number.isFinite(inc) || inc < 0 || inc > 100) { msg.textContent = 'Crescimento deve ficar entre 0 e 100%.'; return; }
  const botao = el('btnSugerirMetas');
  botao.disabled = true;
  try {
    const r = await api(`/metas/sugestao?mes=${encodeURIComponent(contexto.mes)}&incrementoPct=${inc}`);
    if(seq!==metasSeq||sessao!==state.session)return;
    const s = r.sugestoes.find(x => x.profissionalId === contexto.profissionalId);
    if (!s || (!s.faturamento && !s.produtos && !s.atendimentos)) {
      msg.textContent = `Sem histórico suficiente: é preciso movimento nos 3 meses anteriores (${s ? s.mesesComMovimento : 0} de 3). Defina a meta à mão.`;
      return;
    }
    if (s.faturamento) setMasked(el('metaFaturamento'), s.faturamento.sugerido, 'cents');
    if (s.produtos) setMasked(el('metaProdutos'), s.produtos.sugerido, 'cents');
    if (s.atendimentos) el('metaAtendimentos').value = s.atendimentos.sugerido;
    const partes = [s.faturamento && `serviços ${centsToBRL(s.faturamento.media)}`, s.produtos && `produtos ${centsToBRL(s.produtos.media)}`, s.atendimentos && `${s.atendimentos.media} atendimentos`].filter(Boolean);
    msg.textContent = `Média de ${r.mesesBase[0]} a ${r.mesesBase[2]}: ${partes.join(', ')}. Sugestão com +${inc}%. Ajuste se quiser e salve.`;
  } catch (err) {
    msg.textContent = err.message;
  } finally { botao.disabled = false; }
}

function renderRanking(r) {
  const comValor = gestao();
  el('rankingLista').innerHTML = r.ranking.length ? r.ranking.map(x => `
    <div class="row" data-posicao="${x.posicao}" data-voce="${x.voce ? 1 : 0}">
      <span>${x.posicao}º · ${escapeHtml(x.nome)}${x.voce ? ' (você)' : ''} · ${x.atendimentos} atend.</span>
      <b>${comValor || x.voce ? centsToBRL(x.valorCentavos) : `${x.percentualDoLider}% do 1º`}</b>
    </div>${comValor ? `<p class="list-count-hint ranking-detalhe">serviços ${centsToBRL(x.faturamentoCentavos)} · produtos ${centsToBRL(x.produtosCentavos)} · ticket médio ${centsToBRL(x.ticketMedioCentavos)}</p>` : ''}`).join('') : '<p class="empty-state">Ninguém atendeu neste mês ainda.</p>';
}

export async function atualizarRanking(mes) {
  const bloco = el('rankingBloco');
  contexto.mes = mes;
  try {
    const criterio = el('rankingCriterio').value || 'servicos';
    const r = await api(`/gamificacao/ranking?mes=${encodeURIComponent(mes)}&criterio=${criterio}`);
    // Ranking desligado para a equipe: o bloco não aparece para o profissional.
    if (!gestao() && !r.visivelEquipe) { bloco.classList.add('hidden'); return; }
    renderRanking(r);
    if (gestao()) {
      el('rankingVisivelWrap').classList.remove('hidden');
      el('rankingVisivel').checked = r.visivelEquipe;
    }
    bloco.classList.remove('hidden');
  } catch (err) {
    bloco.classList.add('hidden');
    el('metasErro').textContent = err.message;
  }
}

async function alternarVisibilidade() {
  const caixa = el('rankingVisivel');
  const msg = el('rankingMsg');
  caixa.disabled = true; msg.textContent = '';
  try {
    await salvarEmpresa({ rankingVisivelEquipe: caixa.checked });
    msg.textContent = caixa.checked ? 'A equipe passa a ver o ranking (sem o valor em reais dos colegas).' : 'O ranking fica visível só para a gestão.';
  } catch (err) {
    caixa.checked = !caixa.checked;
    msg.textContent = err.message;
  } finally { caixa.disabled = false; }
}

export function initMetas() {
  if (!sessionPode('metas:ver')) return;
  el('metasForm').addEventListener('submit', ev => { ev.preventDefault(); salvarMetas(); });
  el('btnSugerirMetas').addEventListener('click', sugerirMetas);
  el('rankingVisivel').addEventListener('change', alternarVisibilidade);
  el('rankingCriterio').addEventListener('change', () => { if (contexto.mes) atualizarRanking(contexto.mes); });
  el('btnSalvarCorte').addEventListener('click', salvarCorte);
  el('metasHistorico').addEventListener('toggle', carregarHistorico);
}
