function createAppError(code, message, statusCode = 422, details = null) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  if (details) err.details = details;
  return err;
}

// RPCs Postgres (produto_estoque_ajuste, produto_criar_com_estoque, profissional_servicos_replace,
// profissional_servico_override_set) sinalizam violacao de regra de negocio com
// `raise exception ... using errcode = 'P0001'`. O cliente supabase-js repassa esse erro sem
// statusCode, entao sem este mapeamento ele cairia como 500 generico mesmo sendo um bloqueio
// de negocio esperado (ex: estoque negativo) — visto ao vivo no smoke test contra o Supabase real.
const POSTGRES_BUSINESS_ERROR_CODE = 'P0001';

// Violações de integridade do Postgres que chegam sem tratamento da rota (D-100). Antes viravam 500 e o erro
// inteiro ia para o log; a mensagem do banco repete o valor da linha (WhatsApp, e-mail). Agora o cliente
// recebe 409/422 com texto genérico (nunca o texto do banco) e o log só leva o código. Só vale para erro SEM
// status de aplicação: as rotas que tratam o caso (createAppError) continuam com a própria mensagem.
const POSTGRES_INTEGRIDADE = {
  '23505': { statusCode: 409, code: 'REGISTRO_DUPLICADO', message: 'Já existe um registro com esses dados.' },
  '23514': { statusCode: 422, code: 'DADO_INVALIDO', message: 'Os dados enviados não passam nas regras de validação.' }
};

// Resumo de erro para o log (D-100): nunca o objeto inteiro. Só o código, o nome e os frames da pilha. A mensagem,
// `detail`, `hint`, `details` e os valores de linha do Postgres ficam de fora, e a primeira linha da pilha também
// (ela é "Nome: mensagem"). Os valores saem só pela resposta ao cliente, que já é genérica.
function resumoErroParaLog(err) {
  const seguro = (v, padrao) => (typeof v === 'string' || typeof v === 'number') && /^[\w.:-]{1,40}$/.test(String(v)) ? String(v) : padrao;
  const code = seguro(err && err.code, 'sem_codigo');
  const name = seguro(err && err.name, typeof err === 'object' ? 'Object' : typeof err);
  const frames = String((err && err.stack) || '').split('\n').filter(l => /^\s+at /.test(l)).slice(0, 6).map(l => l.trim());
  return `code=${code} name=${name}${frames.length ? ` stack=${frames.join(' | ')}` : ''}`;
}

function mapErrorForResponse(err) {
  if (err?.type === 'entity.parse.failed') {
    return { statusCode: 400, body: { ok: false, error: { code: 'INVALID_JSON', message: 'O corpo da requisição deve conter JSON válido.', details: null } } };
  }
  const hasAppStatus = Boolean(err && (err.statusCode || err.status));
  let statusCode = (err && (err.statusCode || err.status)) || 500;
  let code = (err && err.code) || 'INTERNAL_ERROR';
  const message = (err && err.message) || 'Erro interno';

  if (!hasAppStatus && err && err.code === POSTGRES_BUSINESS_ERROR_CODE) {
    statusCode = 422;
    code = 'BUSINESS_RULE_VIOLATION';
  }

  if (!hasAppStatus && err && POSTGRES_INTEGRIDADE[err.code]) {
    const { statusCode: st, code: c, message: m } = POSTGRES_INTEGRIDADE[err.code];
    return { statusCode: st, body: { ok: false, error: { code: c, message: m, details: null } } };
  }

  // Erro inesperado (sem status de aplicação): a mensagem pode trazer nome de tabela,
  // coluna ou detalhe do banco. O cliente recebe texto genérico; o detalhe fica no log,
  // localizável pelo requestId.
  if (statusCode >= 500 && !hasAppStatus) {
    return { statusCode, body: { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Erro interno. Tente de novo; se continuar, informe o código ao suporte.', details: null } } };
  }

  return {
    statusCode,
    body: {
      ok: false,
      error: {
        code,
        message,
        details: (err && err.details) || null
      }
    }
  };
}

module.exports = { createAppError, mapErrorForResponse, resumoErroParaLog };
