---
name: migration-segura
description: Ciclo completo e seguro de criação, validação e registro de uma migration SQL autorizada (mediante autorização específica) no HOPE OS / KortexOS — pré-condições de governança, regras SECURITY DEFINER / RLS / locks sem deadlock, rollback obrigatório, gate SQL, concorrência, espelho em memoryBackend.js e migrations.lock. Use sempre que o Platform Owner autorizar uma migration nova (os casos 031/032 abaixo são referência histórica).
---

# Migration segura autorizada — HOPE OS / KortexOS

Aplique AGENTS.md para boot, Git, orçamento, QA e saída. Preserve abaixo as regras específicas desta skill.

 **Lembrete crítico (D-010):** merge na `main` aplica `supabase/migrations/` automaticamente em produção pela integração GitHub do Supabase.

## 1. Travas obrigatórias ANTES de criar qualquer arquivo `.sql`
1. **Autorização explícita do Platform Owner** registrada como `D-xxx` em `docs/DECISIONS.md` indicando número e escopo exato da migration.
2. **Desenho `DRAFT ONLY` revisado** em `docs/planning/<TEMA>_DRAFT.md`.
3. **Nunca editar** migrations publicadas já aplicadas (`check_migrations.sh` reprova qualquer alteração de hash).
4. **Um tema coeso por migration:** não misturar escopos independentes (ex.: manter `031` = RPCs multisserviço separada de `032` = clientes LGPD + higiene P2).

## 2. Os 5 artefatos sincronizados de toda migration `NNN`
1. **`supabase/migrations/NNN_nome_claro.sql`:**
   - Sempre envolvida em `begin; ... commit;`.
   - Toda tabela nova:
     - `empresa_id uuid not null references public.empresas(id) on delete cascade`;
     - se for tabela operacional (agenda, comanda, caixa, assinatura, cobrança), prever **`unidade_id uuid null references public.unidades(id)`** (D-073);
     - `alter table public.<tabela> enable row level security;` (deny-all: sem policy para `anon`/`authenticated`);
     - `revoke all on table public.<tabela> from public, anon, authenticated;`;
     - `grant select, insert ... to service_role;` (se ledger/histórico imutável, **nunca** dar `update`/`delete` e reutilizar o trigger `ledger_imutavel` da `009`).
   - Toda função/RPC nova:
     - `security definer` com `set search_path = pg_catalog, public`;
     - `revoke all on function public.<fn>(...) from public, anon, authenticated;`;
     - `grant execute on function public.<fn>(...) to service_role;`;
     - validação explícita de `p_empresa_id` e pertencimento ao tenant de cada FK recebida (nunca confiar em input do cliente);
     - múltiplas travas `pg_advisory_xact_lock` sempre adquiridas em **ordem determinística (`ORDER BY 1`)** para eliminar deadlock;
     - conflito de agenda/escala usando `errcode = 'HS409'` / `'HS412'` / `'HS410'` (mapeados para `409` no backend).
2. **`supabase/rollback/NNN_down.sql`:**
   - Reverte exatamente tudo que a `NNN` criou (em ordem inversa, dentro de `begin; ... commit;`).
   - Obrigatório passar no ciclo `WITH_ROLLBACK=1 supabase/tests/run.sh` (aplica → testa → rollback → reaplica → testa).
3. **`supabase/tests/gate_NNN.sql`** (+ `concurrency_*.sh` quando houver corrida):
   - Caminho feliz + controles negativos (tenant cruzado, `anon`/`authenticated` sem acesso, payload inválido, conflito de versão/estado).
   - Registrar em `supabase/tests/run.sh`.
4. **`supabase/migrations.lock`:**
   - Adicionar linha `<sha256>  supabase/migrations/NNN_nome_claro.sql  # D-xxx`.
   - Validar com `bash supabase/tests/check_migrations.sh`.
5. **Espelho no backend offline:**
   - Atualizar `backend/src/repositories/SupabaseRepository.js` (chamada `.rpc(...)`) e espelhar exatamente a semântica/erros em `backend/src/dev/memoryBackend.js` para todos os gates offline e E2E rodarem sem Supabase.

Abra [references/grupo-a.md](references/grupo-a.md) apenas para compatibilidade com 031/032; nunca reexecute exemplos como migrations novas.

## 4. Atualização documental e operacional após a migration
- Registrar decisão autorizada, hash no lock e estado da frente; preservar AGENTS.md/CLAUDE.md como contratos sem inventário histórico.
- Atualizar `backend/scripts/ops/doctor.js` para conhecer todas as tabelas até `NNN`.
- Confirmar 3/3 checks no CI (`Gates offline`, `Migrations + gates SQL`, `E2E da PWA`) antes de mesclar.
