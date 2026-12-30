// Metas & Ganhos: só apresenta contratos do servidor. Escrita fica no drawer M16.
import { api, onAuthContextChanged } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { escapeHtml, todayStr } from '../utils.js';
import { createHopeDateCalendar, MONTH_PRESETS } from './components/dateCalendar.js';
import { atualizarMetas, initMetas, cancelarEdicaoMetas } from './metas.js';
import { moedaM16, canManageCollaborator } from './contasOnda05.js';
const el = id => document.getElementById(id);
export const podeVerMetasGanhos = (total = false) => ['metas:ver', 'ganhos:ver'].some(c => sessionPode(c,total));
let dados = null, dadosContexto = null, seq = 0, ordem = 'meta', selecionado = null, pendente = null, calendario;
const dinheiro = moedaM16;
const contexto = () => JSON.stringify([state.session?.empresaId,state.session?.unit_id,state.session?.unidade_id,state.session?.role,state.session?.permissoes,el('ganhosMes')?.value]);
function render() {
  if (!dados) return;
  const p = dados.periodo;
  el('mgPeriodo').textContent = p.label;
  el('mgEscopo').textContent = `Unidade: ${p.unidade_nome || p.unidade_id} · Meta: empresa · ${p.timezone}`;
  const m = dados.pulso;
  const comparavel = dados.base_escala === 'empresa_unica_unidade';
  const baseMeta = m?.base === 'servicos' ? 'Meta de serviços' : m?.base === 'servicos_e_produtos' ? 'Meta de serviços e produtos' : 'Meta (base não informada)';
  const baseRitmo = m?.ritmo_base === 'servicos_e_produtos' ? ' (serviços e produtos)' : ' (base não informada)';
  const podeCompararPulso = comparavel && ['servicos', 'servicos_e_produtos'].includes(m?.base);
  el('mgPulso').innerHTML = `<h3>${baseMeta}</h3>${m?.temMetas ? `<p>Realizado: <b>${escapeHtml(dinheiro(m.realizadoCentavos))}</b> · Meta: ${escapeHtml(dinheiro(m.metaCentavos))}${podeCompararPulso ? ` · <strong>${escapeHtml(String(m.percentual))}%</strong></p><progress max="100" value="${escapeHtml(String(m.percentual))}" aria-label="Atingimento da meta"></progress>` : '</p><p>Sem comparação: bases diferentes ou não confirmadas.</p>'}` : '<p>Meta não definida</p>'}<p>Ritmo diário necessário${baseRitmo}: <b>${escapeHtml(dinheiro(comparavel && m?.ritmo_base === 'servicos_e_produtos' ? m.ritmo_diario_centavos : null))}</b></p>`;
  const r = m?.ritmo_detalhe;
  if (comparavel && m?.ritmo_base === 'servicos_e_produtos' && r?.estimativa === true && r.dias_restantes > 0 &&
      [r.dias_restantes, r.feito_hoje_centavos, r.previsto_agenda_centavos, r.falta_hoje_centavos].every(Number.isSafeInteger)) {
    el('mgPulso').innerHTML += `<section aria-label="Ritmo de hoje: serviços e produtos"><p><strong>Falta hoje após agenda: ${escapeHtml(dinheiro(r.falta_hoje_centavos))}</strong></p><p>Realizado hoje: <b>${escapeHtml(dinheiro(r.feito_hoje_centavos))}</b> · Previsto na agenda: <b>${escapeHtml(dinheiro(r.previsto_agenda_centavos))}</b></p><p class="mg-nota">Estimativa · serviços e produtos · ${escapeHtml(String(r.dias_restantes))} dias de trabalho restantes, incluindo hoje quando aplicável.</p></section>`;
  }
  const valor = r => ordem === 'saldo' ? (r.liquido_centavos == null ? null : BigInt(r.liquido_centavos)) : ordem === 'hora' ? r.rendimento_hora_cents : comparavel ? r.meta?.percentual : null;
  const linhas = dados.linhas.slice().sort((a,b) => { const x=valor(a),y=valor(b);return x==null?(y==null?a.nome.localeCompare(b.nome):1):y==null?-1:x<y?1:x>y?-1:a.nome.localeCompare(b.nome); });
  el('metasEquipe').innerHTML = `<table class="mg-equipe"><caption>Serviços do período · R$/h líquido do salão · saldo atual do profissional nesta unidade</caption><thead><tr><th>Profissional</th><th>Meta %</th><th>Produção / R$h</th><th>A Pagar Líquido</th></tr></thead><tbody>${linhas.map(r=>`<tr data-equipe-prof="${escapeHtml(r.profissional_id)}"><td data-label="Profissional"><button type="button" class="mg-pessoa">${escapeHtml(r.nome)}</button></td><td data-label="Meta %">${r.meta?(comparavel?escapeHtml(String(r.meta.percentual))+'%':'Sem comparação'):'Meta não definida'}</td><td data-label="Produção / R$h">${escapeHtml(dinheiro(r.producao_centavos))}<small>${escapeHtml(dinheiro(r.rendimento_hora_cents))}${r.rendimento_hora_cents==null?'':'/h'}</small></td><td data-label="A Pagar Líquido"><b>${escapeHtml(dinheiro(r.liquido_centavos))}</b></td></tr>`).join('')}</tbody></table>${linhas.length?'':'<p>Nenhum profissional neste escopo.</p>'}${dados.base_escala === 'sem_vinculo_historico_de_unidade'?'<p class="mg-nota">Sem base para R$/h e ritmo: a escala histórica não identifica a unidade.</p>':''}`;
  el('ganhosProfissional').innerHTML = dados.linhas.map(r=>`<option value="${escapeHtml(r.profissional_id)}">${escapeHtml(r.nome)}</option>`).join('');
  if (selecionado) el('ganhosProfissional').value = selecionado;
  if (el('mgDrawer').open) renderDrawerContexto();
}
function renderDrawerContexto() {
  const r = dados?.linhas.find(r=>r.profissional_id===selecionado);
  if (!r) { el('mgDrawer').close(); return; }
  el('mgDrawerTitulo').textContent = r.nome;
  el('mgDrawerPeriodo').textContent = `${dados.periodo.label} · Unidade: ${dados.periodo.unidade_nome || dados.periodo.unidade_id}`;
  el('mgDrawerSaldo').textContent = `A pagar líquido (saldo atual): ${dinheiro(r.liquido_centavos)}`;
  const podeGerenciar = canManageCollaborator(r.profissional_id);
  el('mgVale').classList.toggle('hidden', !podeGerenciar);
  el('mgLote').classList.toggle('hidden', !podeGerenciar || !el('o5LoteDisclosure'));
  el('mgPagar').classList.toggle('hidden',!sessionPode('comissoes:pagar'));
  const podeMeta=sessionPode('metas:definir')&&sessionPode('metas:ver')&&(state.session?.role==='admin'||state.session?.profissional_id!==r.profissional_id||sessionPode('financeiro:proprio'));
  el('mgMeta').classList.toggle('hidden',!podeMeta);
}
function abrirExtrato(id) {
  if (!dados?.linhas.some(r=>r.profissional_id===id)) return;
  cancelarEdicaoMetas();
  selecionado = id; el('ganhosProfissional').value = id;
  el('metasBloco').classList.add('hidden'); el('ganhosContaOnda05').classList.remove('hidden');
  el('ganhosContaOnda05').innerHTML = dados.pode_extrato ? '<p role="status" aria-busy="true">Carregando extrato…</p>' : '<p>Sem permissão para consultar o extrato.</p>';
  renderDrawerContexto();
  if (!el('mgDrawer').open) el('mgDrawer').showModal();
  if (dados.pode_extrato) stateBus.dispatchEvent(new CustomEvent('ganhos:profissional-carregado',{detail:{profissionalId:id,mes:el('ganhosMes').value,novoDrawer:true}}));
}
export async function atualizarGanhos() {
  if (!podeVerMetasGanhos()) return;
  const atual = ++seq, sessao = state.session, chave = contexto();
  if (dadosContexto !== chave) {
    dados = null; dadosContexto = chave; cancelarEdicaoMetas();
    el('metasEquipe').replaceChildren(); el('mgPulso').replaceChildren();
    el('mgPeriodo').textContent = 'Carregando período…'; el('mgEscopo').textContent = '';
    if (el('mgDrawer').open) el('mgDrawer').close();
  }
  el('mgStatus').textContent = dados ? 'Atualizando…' : 'Carregando metas e ganhos…';
  el('metasEquipe').setAttribute('aria-busy','true');
  try {
    const r = await api(`/metas/visao?mes=${encodeURIComponent(el('ganhosMes').value)}`);
    if (atual!==seq || sessao!==state.session || chave!==contexto()) return;
    dados=r; dadosContexto=chave; render(); el('mgStatus').textContent='';
    if (pendente) { const id=pendente;pendente=null;if(state.activeTab==='metas') abrirExtrato(id); }
  } catch(e) {
    if (atual!==seq || sessao!==state.session || chave!==contexto()) return;
    if (e.status === 403 || e.status === 401) { dados=null; el('metasEquipe').replaceChildren(); el('mgPulso').replaceChildren(); if(el('mgDrawer').open)el('mgDrawer').close(); }
    el('mgStatus').innerHTML=`<p role="alert">${escapeHtml(e.message || 'Não foi possível carregar.')}</p><button class="btn btn-secondary" type="button" data-mg-retry>Tentar novamente</button>`;
  } finally { if(atual===seq) el('metasEquipe').setAttribute('aria-busy','false'); }
}
export function abrirMetas() {
  if (!el('ganhosMes').value) el('ganhosMes').value=todayStr().slice(0,7);
  calendario?.setSelection({month:el('ganhosMes').value});
  return atualizarGanhos();
}
export function abrirGanhosDoProfissional(id) {
  pendente=id;
  if(state.activeTab==='metas') abrirMetas(); else stateBus.dispatchEvent(new CustomEvent('tab:change',{detail:'metas'}));
}
export function initGanhos() {
  if(!podeVerMetasGanhos()) return;
  el('navMetas')?.classList.remove('hidden');
  if(!podeVerMetasGanhos(true)){el('navMetasLabel').textContent='Meu mês';el('navMetas').setAttribute('aria-label','Abrir meu mês');el('metasTitulo').textContent='Meu mês';el('metasSubtitulo').textContent='Minhas metas, minha produção e meu saldo nesta unidade.';}
  calendario=createHopeDateCalendar(el('ganhosMesSeletor'),{mode:'month',presets:MONTH_PRESETS,today:todayStr,maxDate:todayStr,label:'Período de metas e ganhos',onSelect:s=>{el('ganhosMes').value=s.month; dados=null; abrirMetas();}});
  el('ganhosMes').addEventListener('change',()=>{dados=null;abrirMetas();});
  el('ganhosProfissional').addEventListener('change',()=>abrirExtrato(el('ganhosProfissional').value));
  el('tab-metas').addEventListener('click',e=>{
    const sort=e.target.closest('[data-mg-sort]'); if(sort){ordem=sort.dataset.mgSort;el('tab-metas').querySelectorAll('[data-mg-sort]').forEach(b=>b.setAttribute('aria-pressed',String(b===sort)));render();return;}
    if(e.target.closest('[data-mg-retry]')) return atualizarGanhos();
    const row=e.target.closest('[data-equipe-prof]');if(row) abrirExtrato(row.dataset.equipeProf);
    if(e.target.closest('[data-mg-close]')) el('mgDrawer').close();
  });
  el('mgDrawer').addEventListener('close',()=>el('metasEquipe').querySelector(`[data-equipe-prof="${selecionado}"] button`)?.focus());
  el('mgVale').addEventListener('click',()=>{const d=el('o5ValeDisclosure');if(d){d.open=true;el('o5ValeValor')?.focus();}});
  el('mgLote').addEventListener('click',()=>{const d=el('o5LoteDisclosure');if(d){d.open=true;el('o5LoteInicio')?.focus();}});
  // Pagamento da equipe sai só pelo fluxo D-137 (tela "Pagar a equipe"); o extrato legado é histórico somente leitura.
  el('mgPagar').addEventListener('click',()=>{el('mgDrawer').close();stateBus.dispatchEvent(new Event('equipe:abrir-pagamento'));});
  el('mgMeta').addEventListener('click',()=>{if(sessionPode('metas:definir')) atualizarMetas(el('ganhosMes').value,selecionado,{apenasEdicao:true});});
  initMetas();
  for(const evento of ['checkout:closed','estorno:feito','metas:updated','ganhos:conta-atualizada','catalog:updated','caixa:status']) stateBus.addEventListener(evento,()=>{if(state.activeTab==='metas'){atualizarGanhos();if(evento!=='ganhos:conta-atualizada'&&el('mgDrawer').open&&dados?.pode_extrato)stateBus.dispatchEvent(new CustomEvent('ganhos:profissional-carregado',{detail:{profissionalId:selecionado,mes:el('ganhosMes').value}}));}});
  window.addEventListener('focus',()=>{if(state.activeTab==='metas'){atualizarGanhos();if(el('mgDrawer').open&&dados?.pode_extrato)stateBus.dispatchEvent(new CustomEvent('ganhos:profissional-carregado',{detail:{profissionalId:selecionado,mes:el('ganhosMes').value}}));}});
  onAuthContextChanged(()=>{cancelarEdicaoMetas();seq++;dados=null;dadosContexto=null;pendente=null;selecionado=null;el('metasEquipe')?.replaceChildren();el('mgPulso')?.replaceChildren();el('mgDrawer')?.close();});
}
