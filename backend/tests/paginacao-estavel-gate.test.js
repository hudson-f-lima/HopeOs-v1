// Leitura paginada estável (SupabaseRepository.list) e aviso de online novos sem varrer cadastros.
process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY ||= 'paginacao-fixture';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CHAVES_SEM_ID, SupabaseRepository } = require('../src/repositories/SupabaseRepository');

// Tabela viva: sem ORDER BY devolve a ordem física, e um UPDATE leva a linha para o fim, como no
// PostgreSQL. `entrePaginas` roda depois de cada página lida.
function repositorio(linhas, entrePaginas = () => {}) {
  const chamadas = [];
  const repo = Object.create(SupabaseRepository.prototype);
  repo.empresaId = 'e1';
  repo.supabase = {
    from(tabela) {
      const ordem = [];
      const q = {
        select() { return q; }, eq() { return q; }, in() { return q; },
        order(coluna) { ordem.push(coluna); return q; },
        async range(de, ate) {
          chamadas.push({ tabela, ordem: [...ordem], de });
          const lidas = ordem.length ? [...linhas].sort((a, b) => {
            for (const c of ordem) if (a[c] !== b[c]) return a[c] < b[c] ? -1 : 1;
            return 0;
          }) : [...linhas];
          const data = lidas.slice(de, ate + 1).map(l => ({ ...l }));
          entrePaginas(linhas, chamadas.length);
          return { data, error: null };
        }
      };
      return q;
    }
  };
  return { repo, chamadas };
}
const gerar = n => Array.from({ length: n }, (_, i) => ({ id: String((i * 7919) % 100003).padStart(6, '0'), empresa_id: 'e1', n: i }));
const atualizarPrimeiras = linhas => { linhas.push(...linhas.splice(0, 50)); };

test('gravação entre páginas não perde nem repete linhas', async () => {
  const { repo } = repositorio(gerar(2500), atualizarPrimeiras);
  const lidas = await repo.list('comandos', { empresa_id: 'e1' });
  assert.equal(lidas.length, 2500);
  assert.equal(new Set(lidas.map(l => l.id)).size, 2500);
});

test('lista de uma página mantém a ordem do banco e faz uma consulta só', async () => {
  for (const total of [0, 3, 999]) {
    const linhas = gerar(total);
    const { repo, chamadas } = repositorio(linhas);
    assert.deepEqual(await repo.list('servicos', { empresa_id: 'e1' }), linhas);
    assert.deepEqual(chamadas, [{ tabela: 'servicos', ordem: [], de: 0 }]);
  }
});

test('exatamente 1000 linhas: confirma pela chave primária e termina', async () => {
  const { repo, chamadas } = repositorio(gerar(1000));
  assert.equal((await repo.list('clientes')).length, 1000);
  assert.deepEqual(chamadas.map(c => [c.ordem, c.de]), [[[], 0], [['id'], 0], [['id'], 1000]]);
});

test('ordem pedida e limite continuam valendo', async () => {
  const comOrdem = repositorio(gerar(1500));
  assert.equal((await comOrdem.repo.list('comandos', {}, { ordem: 'n' }))[1499].n, 1499);
  assert.deepEqual(comOrdem.chamadas.map(c => [c.ordem, c.de]), [[['n'], 0], [['n'], 1000]]);
  for (const limite of [10, 1000, 1200]) {
    const { repo } = repositorio(gerar(2500), atualizarPrimeiras);
    const lidas = await repo.list('comandos', {}, { limite });
    assert.equal(new Set(lidas.map(l => l.id)).size, limite);
  }
});

test('tabela sem id pagina pela chave composta', async () => {
  const linhas = Array.from({ length: 1800 }, (_, i) => ({ empresa_id: 'e1', profissional_id: `p${i % 40}`, servico_id: `s${i}` }));
  const { repo, chamadas } = repositorio(linhas, atualizarPrimeiras);
  const lidas = await repo.list('profissional_servicos');
  assert.equal(new Set(lidas.map(l => l.servico_id)).size, 1800);
  assert.deepEqual(chamadas.at(-1).ordem, ['profissional_id', 'servico_id']);
});

test('CHAVES_SEM_ID acompanha as chaves primárias das migrations', () => {
  const dir = path.join(__dirname, '../../supabase/migrations');
  const semId = {};
  let tabelas = 0;
  for (const arquivo of fs.readdirSync(dir).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort()) {
    const sql = fs.readFileSync(path.join(dir, arquivo), 'utf8');
    for (const [, tabela, corpo] of sql.matchAll(/create table (?:if not exists )?(?:public\.)?(\w+)\s*\(([\s\S]*?)\n\);/gi)) {
      tabelas++;
      if (/^\s*id\s+\w/im.test(corpo)) continue;
      const composta = corpo.match(/primary key\s*\(([^)]+)\)/i);
      const simples = corpo.match(/^\s*(\w+)\s[^\n]*primary key/im);
      semId[tabela] = composta ? composta[1].split(',').map(c => c.trim()) : [simples?.[1]];
    }
  }
  assert.ok(tabelas >= 80, `leu só ${tabelas} tabelas`);
  assert.deepEqual(CHAVES_SEM_ID, semId);
});
