// Consultas públicas do Brasil (BrasilAPI; ViaCep como reserva do CEP). Motor puro, sem I/O:
// valida a entrada e reduz a resposta do fornecedor ao que a tela usa. Nada de sócios (QSA),
// e-mail ou telefone do CNPJ: só razão social, nome fantasia, situação e endereço do estabelecimento.
const { cnpjValido } = require('../validators/empresa.validator');

const texto = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null);
const UF = /^[A-Z]{2}$/;
const uf = v => (typeof v === 'string' && UF.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null);

// CEP: 8 dígitos, aceita máscara (01001-000). 00000000 não existe.
function normalizarCep(entrada) {
  if (typeof entrada !== 'string' && typeof entrada !== 'number') return null;
  const s = String(entrada).trim();
  if (!/^\d{5}-?\d{3}$/.test(s)) return null;
  const d = s.replace('-', '');
  return d === '00000000' ? null : d;
}

// CNPJ: 14 dígitos com verificadores corretos (aceita máscara 00.000.000/0000-00).
function normalizarCnpj(entrada) {
  if (typeof entrada !== 'string' && typeof entrada !== 'number') return null;
  const s = String(entrada).trim();
  if (!/^[\d./-]{14,18}$/.test(s)) return null;
  const d = s.replace(/\D/g, '');
  return cnpjValido(d) ? d : null;
}

// Ano dos feriados: só perto de hoje (ano anterior até dois à frente), para não virar proxy aberto.
function validarAno(entrada, hoje) {
  const atual = Number(String(hoje).slice(0, 4));
  if (!/^\d{4}$/.test(String(entrada ?? '').trim())) return null;
  const ano = Number(entrada);
  return ano >= atual - 1 && ano <= atual + 2 ? ano : null;
}

const endereco = ({ cep, logradouro, bairro, cidade, uf: estado }) => {
  const r = { cep, logradouro: texto(logradouro), bairro: texto(bairro, 120), cidade: texto(cidade, 120), uf: uf(estado) };
  return r.cidade && r.uf ? r : null;
};

// BrasilAPI /cep/v2: { cep, state, city, neighborhood, street }.
function cepDeBrasilApi(json, cep) {
  if (!json || typeof json !== 'object') return null;
  return endereco({ cep, logradouro: json.street, bairro: json.neighborhood, cidade: json.city, uf: json.state });
}

// ViaCep /ws/{cep}/json: { logradouro, bairro, localidade, uf } ou { erro: true | "true" }.
function cepDeViaCep(json, cep) {
  if (!json || typeof json !== 'object' || json.erro) return null;
  return endereco({ cep, logradouro: json.logradouro, bairro: json.bairro, cidade: json.localidade, uf: json.uf });
}

// BrasilAPI /cnpj/v1. Logradouro montado com tipo + nome + número; complemento fica de fora.
function cnpjDeBrasilApi(json, cnpj) {
  if (!json || typeof json !== 'object') return null;
  const razaoSocial = texto(json.razao_social);
  if (!razaoSocial) return null;
  const tipo = texto(json.descricao_tipo_de_logradouro, 40);
  const nome = texto(json.logradouro);
  const numero = texto(json.numero == null ? null : String(json.numero), 20);
  const rua = nome ? [tipo && !nome.toUpperCase().startsWith(tipo.toUpperCase()) ? tipo : null, nome].filter(Boolean).join(' ') : null;
  return {
    cnpj,
    razaoSocial,
    nomeFantasia: texto(json.nome_fantasia),
    situacao: texto(json.descricao_situacao_cadastral, 40),
    endereco: {
      cep: normalizarCep(json.cep == null ? '' : String(json.cep).padStart(8, '0')),
      logradouro: rua ? (numero ? `${rua}, ${numero}` : rua) : null,
      bairro: texto(json.bairro, 120),
      cidade: texto(json.municipio, 120),
      uf: uf(json.uf)
    }
  };
}

// BrasilAPI /feriados/v1/{ano}: [{ date, name, type }]. Só datas do ano pedido, sem repetição, em ordem.
function feriadosDeBrasilApi(json, ano) {
  if (!Array.isArray(json)) return null;
  const vistos = new Set();
  const lista = [];
  for (const f of json) {
    const data = f && typeof f.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f.date) ? f.date : null;
    const nome = f && texto(f.name, 80);
    if (!data || !nome || Number(data.slice(0, 4)) !== ano) continue;
    if (Number.isNaN(Date.parse(`${data}T12:00:00Z`)) || new Date(`${data}T12:00:00Z`).toISOString().slice(0, 10) !== data) continue;
    const chave = `${data}|${nome}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    lista.push({ data, nome, tipo: 'nacional' });
  }
  return lista.sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));
}

module.exports = { normalizarCep, normalizarCnpj, validarAno, cepDeBrasilApi, cepDeViaCep, cnpjDeBrasilApi, feriadosDeBrasilApi };
