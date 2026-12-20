// Consultas públicas do Brasil (CEP, CNPJ, feriados nacionais) pela API do HopeOS: o navegador nunca
// chama o fornecedor (o CSP só libera a própria API). Tudo aqui é ajuda de preenchimento: nada grava sozinho
// e, se a consulta falhar, a pessoa segue digitando.
import { api } from '../api.js';

const digitos = v => String(v ?? '').replace(/\D/g, '');

export const cepCompleto = v => digitos(v).length === 8;
export const cnpjCompleto = v => digitos(v).length === 14;
export const buscarCep = cep => api(`/consultas/cep?${new URLSearchParams({ cep: digitos(cep) })}`);
export const buscarCnpj = cnpj => api(`/consultas/cnpj?${new URLSearchParams({ cnpj: digitos(cnpj) })}`);

// "Praça da Sé - Sé" e "São Paulo/SP": o formato dos campos de texto livre da empresa.
export const textoEndereco = e => [e && e.logradouro, e && e.bairro].filter(Boolean).join(' - ');
export const textoCidade = e => (e && e.cidade ? (e.uf ? `${e.cidade}/${e.uf}` : e.cidade) : '');

// Feriados nacionais entre duas datas (YYYY-MM-DD, inclusivas). Um pedido por ano, guardado na sessão;
// falha vira lista vazia (é só sugestão) e não fica guardada.
const porAno = new Map();
function feriadosDoAno(ano) {
  if (!porAno.has(ano)) {
    porAno.set(ano, api(`/consultas/feriados?${new URLSearchParams({ ano: String(ano) })}`)
      .then(r => (r && Array.isArray(r.feriados) ? r.feriados : []))
      .catch(() => { porAno.delete(ano); return []; }));
  }
  return porAno.get(ano);
}
export async function feriadosEntre(de, ate) {
  const anos = [];
  for (let a = Number(de.slice(0, 4)); a <= Number(ate.slice(0, 4)); a++) anos.push(a);
  const listas = await Promise.all(anos.map(feriadosDoAno));
  const vistos = new Set();
  return listas.flat().filter(f => f.data >= de && f.data <= ate && !vistos.has(f.data) && vistos.add(f.data));
}
