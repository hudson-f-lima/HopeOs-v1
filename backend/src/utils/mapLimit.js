// Ordem de saída estável; no máximo `limit` operações de I/O simultâneas.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) { const i = index++; if (i >= items.length) return; results[i] = await fn(items[i], i); }
  }));
  return results;
}
module.exports = { mapLimit };
