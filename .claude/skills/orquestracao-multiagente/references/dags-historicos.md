# DAGs históricos

Exemplos de decomposição, não instruções para reimplementar migrations publicadas. Adaptar números/contratos apenas com autorização vigente.

## 3. DAGs de referência para o Grupo A (executar somente após autorização das migrations)

### DAG · Onda 031 (Múltiplos Serviços no App Cliente — referência histórica; selecionar apenas uma skill na tarefa)
| Step | Paralelo | Tarefa | Tier | Escopo exclusivo de arquivos |
|---|---|---|---|---|
| 1 | `t1a` | Levantar contratos atuais de `AtendimentoEngine`, `publicBooking.js` e `agendar.js` | `tier_1` | Somente leitura |
| 1 | `t1b` | Conferir `supabase/migrations.lock`, `run.sh` e última numeração SQL | `tier_1` | Somente leitura |
| 2 | `t2a` | Implementar `031_*.sql`, `031_down.sql`, `gate_031.sql` e `concurrency_publico_multiservico.sh` | `tier_3` | `supabase/` (`deps: [t1b]`) |
| 2 | `t2b` | Espelhar RPCs da `031` em `memoryBackend.js` + `SupabaseRepository.js` + rotas `publicBooking.js` | `tier_3` | `backend/src/` (`deps: [t1a]`) |
| 3 | `t3a` | Implementar carrinho (1..4) e grupo em `apps/client/` preservando D-114 e CSP | `tier_2` | `apps/client/` (`deps: [t2b]`) |
| 3 | `t3b` | Escrever gates offline + Red Team (7 cenários) + E2E `agendar-multiservico.e2e.js` | `tier_2` | `backend/tests/` (`deps: [t2b]`) |
| 4 | `t4` | Consolidador: `npm run compat:sync`, atualizar `migrations.lock`, `DECISIONS.md`, `PROJECT_STATE.md`, `ROTAS.md`, selecionar gates de integração em TESTING.md | `tier_3` | Arquivos compartilhados (`deps: [t2a, t3a, t3b]`) |

### DAG · Onda 032 (Base de Clientes LGPD/Aniversário + Higiene P2)
| Step | Paralelo | Tarefa | Tier | Escopo exclusivo de arquivos |
|---|---|---|---|---|
| 1 | `t1a` | Mapear usos de `clientes`, `canais.js`, `auth.users` trigger e `doctor.js` | `tier_1` | Somente leitura |
| 2 | `t2a` | Implementar `032_*.sql`, `032_down.sql` e `gate_032.sql` (opt-out/aniversário + fix trigger `auth.users` + índice ocupação D-096) | `tier_3` | `supabase/` (`deps: [t1a]`) |
| 2 | `t2b` | Atualizar validadores/rotas de `clientes`, destravar `podeContatar(cliente)` em `canais.js` e atualizar `doctor.js` para `001–032` | `tier_2` | `backend/src/`, `backend/scripts/ops/doctor.js` (`deps: [t1a]`) |
| 3 | `t3a` | Atualizar tela de cadastro de clientes (`apps/business/`) com opt-out e aniversário | `tier_2` | `apps/business/` (`deps: [t2b]`) |
| 3 | `t3b` | Gates offline + controle negativo do trigger e de `podeContatar()` + E2E | `tier_2` | `backend/tests/` (`deps: [t2b]`) |
| 4 | `t4` | Consolidador: `compat:sync`, `migrations.lock`, docs canônicos e validação completa | `tier_3` | Arquivos compartilhados (`deps: [t2a, t3a, t3b]`) |
