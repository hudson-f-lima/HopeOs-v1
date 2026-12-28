// Rótulos vêm de cadastro (nome de cliente criado pela recepção, por integração ou
// pelo link público): sempre escapados antes do innerHTML (Red Team 2026-11, RT-12).
import { escapeHtml, normalizeSearchText } from '../utils.js';

// ---------------------------------------------------------------------------------------------
// Busca única do app: a mesma regra no campo com sugestões e nas listas. Roda no aparelho, sobre
// o que a tela já carregou: não pede nada ao servidor, então não muda o que cada pessoa pode ver.
//
// Dois grupos, nunca misturados:
//   certos     o que foi digitado está escrito no cadastro (palavras em qualquer ordem) ou no telefone
//   parecidos  mesmo som ("Tiago" e "Thiago") ou letra trocada, faltando, sobrando ou invertida
// A tela mostra os parecidos com aviso, para ninguém escolher a pessoa errada sem perceber.
// ---------------------------------------------------------------------------------------------
export const AVISO_PARECIDOS = 'Parecidos, confira';
const MAX_PARECIDOS = 8;
const MAX_LETRAS = 100; // texto colado enorme não trava a tela
const LIGACOES = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);

// Onde o cliente é procurado em qualquer tela. Sem permissão de contato, o telefone nem chega ao app.
export const BUSCA_CLIENTE = {
  texto: c => [c.nome, c.apelido].filter(Boolean).join(' '),
  fone: c => c.whatsapp || c.telefone
};

// Como a palavra soa em português, só para comparar: Thaís = Tais, Wagner = Vagner, Souza = Sousa.
function somDe(palavra) {
  return normalizeSearchText(palavra.replace(/ç/g, 'ss')).replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f').replace(/[cs]h/g, 'x').replace(/sc(?=[ei])/g, 's').replace(/c(?=[ei])/g, 's')
    .replace(/qu(?=[ei])/g, 'k').replace(/[cq]/g, 'k').replace(/g(?=[ei])/g, 'j').replace(/gu(?=[ei])/g, 'g')
    .replace(/w/g, 'v').replace(/y/g, 'i').replace(/z/g, 's').replace(/h/g, '').replace(/m$/, 'n')
    .replace(/(.)\1+/g, '$1');
}

function palavrasDe(texto) {
  return String(texto ?? '').normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u)
    .map(p => ({ escrita: normalizeSearchText(p).replace(/[^\p{L}\p{N}]/gu, ''), som: somDe(p) }))
    .filter(p => p.escrita);
}

// Letras trocadas, faltando, sobrando ou vizinhas invertidas. Para assim que passa do limite.
function errosEntre(a, b, limite) {
  if (Math.abs(a.length - b.length) > limite) return Infinity;
  let antes = null;
  let linha = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const nova = [i];
    let menor = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(linha[j] + 1, nova[j - 1] + 1, linha[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, antes[j - 2] + 1);
      nova[j] = v;
      if (v < menor) menor = v;
    }
    if (menor > limite) return Infinity;
    antes = linha;
    linha = nova;
  }
  return linha[b.length] <= limite ? linha[b.length] : Infinity;
}

// Notas: quanto menor, melhor. 0 palavra igual, 1 começo, 2 no meio.
function notaEscrita(digitada, palavra) {
  if (palavra.escrita === digitada.escrita) return 0;
  if (palavra.escrita.startsWith(digitada.escrita)) return 1;
  return palavra.escrita.includes(digitada.escrita) ? 2 : Infinity;
}

// 3 mesmo som, 4 começo do som, 5 ou mais: erro de digitação. Número não tem parecido.
function notaParecida(digitada, palavra) {
  const escrita = notaEscrita(digitada, palavra);
  const d = digitada.escrita;
  const p = palavra.escrita;
  if (escrita < Infinity || d.length < 3 || /\d/.test(d)) return escrita;
  if (digitada.som.length > 1 && palavra.som === digitada.som) return 3;
  if (digitada.som.length > 2 && palavra.som.startsWith(digitada.som)) return 4;
  // Palavra de 3 letras só aceita uma letra faltando ("lma" → Lima): trocar letra viraria outro nome.
  if (d.length === 3) return p.length === 4 && errosEntre(d, p, 1) === 1 ? 6 : Infinity;
  const limite = d.length < 8 ? 1 : 2;
  let erros = errosEntre(d, p, limite);
  // Palavra ainda pela metade: compara com o começo do nome.
  for (let n = d.length - 1; n <= d.length + 1; n++) if (n < p.length) erros = Math.min(erros, errosEntre(d, p.slice(0, n), limite) + 0.5);
  if (digitada.som.length > 3) erros = Math.min(erros, errosEntre(digitada.som, palavra.som, limite) + 0.6);
  return 5 + erros;
}

// Toda palavra digitada precisa bater em alguma do cadastro, em qualquer ordem. Nos certos, cada uma na sua:
// "silvana silva" não é a Silvana Souza. Nos parecidos, a mesma palavra pode servir de novo e "da", "de", "e"
// podem sobrar, com nota pior.
function somarNotas(digitadas, palavras, nota, exato) {
  const usadas = new Set();
  let total = 0;
  for (const digitada of digitadas) {
    let melhor = Infinity;
    let qual = -1;
    palavras.forEach((palavra, i) => {
      const v = nota(digitada, palavra) + (usadas.has(i) ? (exato ? Infinity : 2) : 0);
      if (v < melhor) { melhor = v; qual = i; }
    });
    if (qual >= 0) { usadas.add(qual); total += melhor; }
    else if (!exato && LIGACOES.has(digitada.escrita)) total += 0.5;
    else return Infinity;
  }
  return usadas.size ? total : Infinity;
}

// Texto já separado em palavras, por item; refeito sozinho quando o cadastro muda. Palavra repetida entre
// cadastros ("Maria", "Silva") é uma só, e a nota dela é calculada uma vez por busca.
const prontos = new WeakMap();
const dicionario = new Map();
function preparar(item, texto, fone) {
  const cru = String(texto(item) ?? '');
  const foneCru = fone(item);
  const pronto = prontos.get(item);
  if (pronto && pronto.cru === cru && pronto.foneCru === foneCru) return pronto;
  const novo = {
    cru, foneCru,
    frase: normalizeSearchText(cru),
    fone: String(foneCru ?? '').replace(/\D/g, ''),
    palavras: palavrasDe(cru).map(p => {
      const chave = p.escrita + ' ' + p.som;
      if (!dicionario.has(chave)) dicionario.set(chave, p);
      return dicionario.get(chave);
    })
  };
  prontos.set(item, novo);
  return novo;
}

export function buscar(digitado, itens, { texto, fone = () => '', max = MAX_PARECIDOS }) {
  const consulta = String(digitado ?? '').trim().slice(0, MAX_LETRAS);
  const frase = normalizeSearchText(consulta);
  if (!frase) return { certos: [], parecidos: [], total: 0 };
  // A palavra mais longa escolhe primeiro: "jo joao" não gasta "João" com o "jo".
  const digitadas = palavrasDe(consulta).sort((a, b) => b.escrita.length - a.escrita.length);
  const semNumeros = digitadas.filter(p => !/^\d+$/.test(p.escrita));
  const numeros = palavrasDe(consulta).map(p => p.escrita).filter(p => /^\d+$/.test(p)).join('');
  const telefone = numeros.length > 11 && numeros.startsWith('55') ? numeros.slice(2) : numeros;

  // Telefone vale a partir de 4 dígitos: com 2 ou 3 (o DDD, por exemplo) quase todo mundo bateria.
  const avaliar = (pronto, nota, exato) => {
    const pontos = somarNotas(digitadas, pronto.palavras, nota, exato);
    if (telefone.length < 4 || !pronto.fone.includes(telefone)) return pontos;
    let nome = semNumeros.length ? somarNotas(semNumeros, pronto.palavras, nota, exato) : 0;
    // Número inteiro com um nome que não bate: provavelmente é a pessoa, mas quem escolhe confere.
    if (nome === Infinity && !exato && telefone.length >= 8) nome = 9;
    return Math.min(pontos, nome + (pronto.fone.endsWith(telefone) ? 0 : 1));
  };
  const daFrase = (pronto, pontos) => {
    const onde = pronto.frase.indexOf(frase);
    if (onde < 0) return pontos;
    if (onde === 0) return Math.min(pontos, 1) - 1;
    return pontos < Infinity ? pontos - 0.5 : 3;
  };
  const emOrdem = lista => lista.sort((a, b) => a.pontos - b.pontos || a.ordem - b.ordem).map(x => x.item);

  const certos = [];
  const resto = [];
  itens.forEach((item, ordem) => {
    const pronto = preparar(item, texto, fone);
    const pontos = daFrase(pronto, avaliar(pronto, notaEscrita, true));
    if (pontos < Infinity) certos.push({ item, ordem, pontos });
    else resto.push({ item, ordem, pronto });
  });

  const vagas = Math.max(0, Math.min(MAX_PARECIDOS, max) - certos.length);
  const parecidos = [];
  if (vagas) {
    const vistas = new Map(digitadas.map(d => [d, new Map()]));
    const nota = (digitada, palavra) => {
      const notas = vistas.get(digitada);
      if (!notas.has(palavra)) notas.set(palavra, notaParecida(digitada, palavra));
      return notas.get(palavra);
    };
    for (const { item, ordem, pronto } of resto) {
      const pontos = avaliar(pronto, nota, false);
      if (pontos < Infinity) parecidos.push({ item, ordem, pontos });
    }
  }
  return { certos: emOrdem(certos).slice(0, max), parecidos: emOrdem(parecidos).slice(0, vagas), total: certos.length };
}

export class FuzzyField {
  constructor(inputId, items, { labelFn, valueFn, onSelect, busca = { texto: labelFn }, detalheFn = () => '', fixa = false }) {
    this.input = document.getElementById(inputId);
    if (!this.input) return;
    this.items = items;
    this.labelFn = labelFn;
    this.valueFn = valueFn;
    this.onSelect = onSelect;
    this.busca = busca;
    this.detalheFn = detalheFn;
    this.dropdown = null;
    this.fixa = fixa; // dentro de uma janela só de busca: a lista fica à vista até alguém escolher
    this.activeIndex = -1;
    this.listId = inputId + '-options';
    this.input.setAttribute('role', 'combobox');
    this.input.setAttribute('aria-autocomplete', 'list');
    this.input.setAttribute('aria-expanded', 'false');
    this.input.addEventListener('keydown', e => this.onKey(e));
    this.selectedValue = null;

    // O fechamento ao sair espera 200 ms (para o clique na opção chegar antes). Se o campo
    // voltar a ser usado nesse intervalo, o fechamento pendente é cancelado: sem isso a
    // lista recém-aberta sumia sozinha.
    this.closeTimer = null;
    const cancelarFechamento = () => { clearTimeout(this.closeTimer); this.closeTimer = null; };
    this.input.addEventListener('blur', () => { cancelarFechamento(); if (!this.fixa) this.closeTimer = setTimeout(() => this.closeDropdown(), 200); });
    this.input.addEventListener('focus', () => { cancelarFechamento(); this.onInput({ target: this.input }); });
    // Texto editado à mão deixa de ser a opção escolhida: o que vale é o que aparece.
    // Sem isso, apagar o campo mantinha a escolha anterior escondida. Só no evento de
    // digitação: o foco reabre a lista e não pode desfazer a escolha.
    this.input.addEventListener('input', e => {
      cancelarFechamento();
      this.selectedValue = null;
      this.closeDropdown();
      if (this.items.length >= 500 && this.input.value.trim()) {
        this.searchTimer = setTimeout(() => this.onInput({ target: this.input }), 100);
      } else this.onInput(e);
    });
  }

  fuzzyMatch(q, t) {
    if (t.includes(q)) return 0;
    let score = 0, qi = 0;
    for (let ti = 0; ti < t.length && qi < q.length; ti++) {
      if (t[ti] === q[qi]) { score += 1; qi++; }
      else { score += 2; }
    }
    return qi === q.length ? score : Infinity;
  }

  onInput(e) {
    clearTimeout(this.searchTimer);
    const query = normalizeSearchText(e.target.value.trim());
    if (!query) {
      this.showDropdown(this.items.slice(0, 8));
      return;
    }
    const { certos, parecidos } = buscar(e.target.value, this.items, this.busca);
    // Abreviação ("jp", "mrcs slv"): letras na ordem, com outras no meio. Só quando nada bateu por escrito
    // ou quando são poucas letras, que podem ser as iniciais.
    const vagas = 8 - certos.length - parecidos.length;
    if (vagas > 0 && (!certos.length || query.length <= 3)) {
      const soltos = this.items.map(item => ({ item, score: this.fuzzyMatch(query, normalizeSearchText(this.labelFn(item))) }))
        .filter(x => x.score < Infinity && !certos.includes(x.item) && !parecidos.includes(x.item)).sort((a, b) => a.score - b.score);
      parecidos.push(...soltos.slice(0, vagas).map(x => x.item));
    }
    this.showDropdown(certos, parecidos);
  }

  onKey(event) {
    if (event.isComposing) return;
    const open = this.dropdown && this.dropdown.style.display !== 'none';
    if (event.key === 'Escape' && open && !this.fixa) {
      event.preventDefault();
      event.stopPropagation();
      this.closeDropdown();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    if (!open) {
      if (event.key === 'Enter') return;
      this.onInput({ target: this.input });
    }
    const options = this.dropdown.querySelectorAll('[role="option"]');
    if (!options.length) return;
    if (event.key === 'Enter') {
      if (this.activeIndex < 0) return;
      event.preventDefault();
      options[this.activeIndex].click();
      return;
    }
    event.preventDefault();
    const first = event.key === 'ArrowDown' ? 0 : options.length - 1;
    const step = event.key === 'ArrowDown' ? 1 : -1;
    this.activeIndex = this.activeIndex < 0 ? first : (this.activeIndex + step + options.length) % options.length;
    options.forEach((option, i) => option.setAttribute('aria-selected', String(i === this.activeIndex)));
    const active = options[this.activeIndex];
    this.input.setAttribute('aria-activedescendant', active.id);
    active.scrollIntoView({ block: 'nearest' });
  }

  showDropdown(certos, parecidos = []) {
    if (!this.dropdown) {
      this.dropdown = document.createElement('div');
      this.dropdown.id = this.listId;
      this.dropdown.setAttribute('role', 'listbox');
      this.dropdown.setAttribute('aria-label', this.input.labels?.[0]?.textContent?.trim() || this.input.getAttribute('aria-label') || 'Opções');
      this.input.setAttribute('aria-controls', this.listId);
      this.input.parentElement.style.position = 'relative';
      this.input.parentElement.appendChild(this.dropdown);
      // Impede que o clique no dropdown tire o foco do input antes do 'click'
      // disparar — sem isso, o blur (200ms) pode fechar/limpar o dropdown antes
      // do clique no item ser processado, especialmente em dispositivos lentos.
      this.dropdown.addEventListener('mousedown', (e) => e.preventDefault());
    }
    this.activeIndex = -1;
    this.input.removeAttribute('aria-activedescendant');
    this.input.setAttribute('aria-expanded', 'true');
    this.dropdown.style.cssText = `
      position: absolute; top: 100%; left: 0; right: 0;
      background: var(--surface); border: 1px solid var(--surface-variant);
      border-radius: 8px; margin-top: 2px; max-height: 200px; overflow-y: auto;
      z-index: 1000; box-shadow: var(--elevation-1); display: block;
    `;

    if (!certos.length && !parecidos.length) {
      this.dropdown.innerHTML = '<div style="padding: 8px; color: var(--outline); font-size: 12px;">Sem resultados</div>';
      return;
    }

    const opcao = (item, i) => {
      const label = this.labelFn(item);
      const value = this.valueFn(item);
      const detalhe = this.detalheFn(item);
      return `<div role="option" id="${this.listId}-${i}" aria-selected="false" style="padding: 8px 12px; cursor: pointer; border-bottom: 1px solid var(--surface-variant); font-size: 13px;" data-value="${escapeHtml(value)}" data-label="${escapeHtml(label)}">
          ${escapeHtml(label)}${detalhe ? ` · ${escapeHtml(detalhe)}` : ''}
        </div>`;
    };
    // O aviso fica preso no topo enquanto a lista rola: parecido nunca aparece sem dizer que é parecido.
    this.dropdown.innerHTML = certos.map(opcao).join('') + (parecidos.length
      ? `<div role="group" aria-label="${AVISO_PARECIDOS}"><div aria-hidden="true" data-parecidos style="position: sticky; top: 0; padding: 8px 12px; background: var(--surface); color: var(--text-secondary); border-bottom: 1px solid var(--surface-variant); font-size: 12px; font-weight: 700;">${AVISO_PARECIDOS}</div>${parecidos.map((item, i) => opcao(item, certos.length + i)).join('')}</div>`
      : '');

    this.dropdown.querySelectorAll('div[data-value]').forEach(el => {
      el.addEventListener('click', () => {
        this.input.value = el.dataset.label;
        this.selectedValue = el.dataset.value;
        this.onSelect(this.selectedValue);
        this.closeDropdown();
      });
    });
  }

  closeDropdown() {
    clearTimeout(this.searchTimer);
    this.activeIndex = -1;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
    if (this.dropdown) {
      this.dropdown.innerHTML = '';
      this.dropdown.style.display = 'none';
    }
  }

  getValue() {
    return this.selectedValue;
  }

  setValue(value) {
    this.selectedValue = value;
    const item = this.items.find(i => this.valueFn(i) === value);
    // Valor sem item (inclusive null) limpa o texto: campo vazio = nada escolhido.
    this.input.value = item ? this.labelFn(item) : '';
    if (!item) this.selectedValue = null;
  }

  setItems(newItems) {
    this.items = newItems;
    this.closeDropdown();
    // Se o valor selecionado não existe mais na nova lista (cross-filter), limpa
    if (this.selectedValue && !newItems.some(i => this.valueFn(i) === this.selectedValue)) {
      this.clear();
    }
  }

  clear() {
    this.input.value = '';
    this.selectedValue = null;
    this.closeDropdown();
  }
}
