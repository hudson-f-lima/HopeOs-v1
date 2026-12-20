"""Confere os blocos da D-141 e a composição exata do up/down publicados."""
from hashlib import sha256
from pathlib import Path
import re

root = Path(__file__).resolve().parents[2]
spec = root / "docs/planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md"
blocks = dict(re.findall(rb"<!-- ([a-z-]+) -->\n```sql\n([\s\S]*?)\n```", spec.read_bytes()))
hashes = {
    "vinculo-up": "da9265856bf1d6594138875bdb72a50027428ce65bf21a97c929fdb27bc9fdd1",
    "assinatura-up": "f69705c12397f6d005dba398a7ee1033127039f18cd9f1ee8dd99cc3f5025308",
    "assinatura-down": "d5d4795b9b58508970f53512e0369dd84a16e07fe62e4fec3772c4a43dae6899",
    "vinculo-down": "babf660e5ffe80a32f33d279f6acf1e70bf47035f2315ec5f3906a6eb1d984ff",
}
for path, names in [
    ("migrations/046_checkout_vinculo_assinatura.sql", ("vinculo-up", "assinatura-up")),
    ("rollback/046_down.sql", ("assinatura-down", "vinculo-down")),
]:
    data = (root / "supabase" / path).read_bytes()
    prefix = b"begin;\nSET LOCAL lock_timeout = '5s';\n"
    suffix = b"\ncommit;\n"
    if not data.startswith(prefix) or not data.endswith(suffix):
        raise SystemExit(f"Envelope divergente: {path}")
    payload = data[len(prefix):-len(suffix)]
    split = len(blocks[names[0].encode()])
    if payload[split:split+1] != b"\n":
        raise SystemExit(f"Separador divergente: {path}")
    for name, block in zip(names, (payload[:split], payload[split+1:])):
        if sha256(block).hexdigest() != hashes[name] or block != blocks[name.encode()]:
            raise SystemExit(f"Bloco divergente: {name}")
        print(f"{name} {hashes[name]}")
