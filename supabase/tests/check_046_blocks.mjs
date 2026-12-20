// D-141: extraia cada bloco do arquivo promovido e confira seu hash e a SPEC.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const spec = read('../../docs/planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md');
const blocks = new Map(Array.from(spec.matchAll(/<!-- ([a-z-]+) -->\n```sql\n([\s\S]*?)\n```/g), m => [m[1], m[2]]));
const hashes = {
    "vinculo-up": "da9265856bf1d6594138875bdb72a50027428ce65bf21a97c929fdb27bc9fdd1",
    "assinatura-up": "f69705c12397f6d005dba398a7ee1033127039f18cd9f1ee8dd99cc3f5025308",
    "assinatura-down": "d5d4795b9b58508970f53512e0369dd84a16e07fe62e4fec3772c4a43dae6899",
    "vinculo-down": "babf660e5ffe80a32f33d279f6acf1e70bf47035f2315ec5f3906a6eb1d984ff",
};
const prefix = "begin;\nSET LOCAL lock_timeout = '5s';\n";
const suffix = "\ncommit;\n";
for (const [file, first, second] of [
  ['../migrations/046_checkout_vinculo_assinatura.sql', 'vinculo-up', 'assinatura-up'],
  ['../rollback/046_down.sql', 'assinatura-down', 'vinculo-down'],
]) {
  const sql = read(file);
  const split = prefix.length + blocks.get(first).length;
  if (!sql.startsWith(prefix) || !sql.endsWith(suffix) || sql[split] !== '\n') {
    throw new Error('Envelope divergente: ' + file);
  }
  for (const [name, block] of [[first, sql.slice(prefix.length, split)], [second, sql.slice(split + 1, -suffix.length)]]) {
    if (block !== blocks.get(name) || createHash('sha256').update(block).digest('hex') !== hashes[name]) {
      throw new Error('Bloco divergente: ' + name);
    }
    console.log(name, hashes[name]);
  }
}
