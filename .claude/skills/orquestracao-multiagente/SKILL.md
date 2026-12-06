---
name: orquestracao-multiagente
description: Protocolo do Motor Multiagente Assíncrono (plan -> exec_t1/t2/t3 -> consolidate) adaptado ao HOPE OS / KortexOS para decompor entregas complexas (como o Grupo A: migrations 031 e 032) em DAGs com menor tier viável, contexto cirúrgico, trava de PII e consolidação rigorosa. Use quando o usuário pedir orquestração multiagente, execução paralela por tiers ou ao coordenar ondas com banco + backend + PWA + testes.
---

# Orquestração Multiagente Assíncrona — HOPE OS / KortexOS

Aplique AGENTS.md para boot, Git, orçamento, QA e saída. Preserve abaixo as regras específicas desta skill.

Alinhada às regras de **Delegação eficiente de tarefas** (`AGENTS.md`) e à política de zero PII (`docs/SECURITY_PII_POLICY.md`).

## 1. Quando usar (e quando NÃO usar)
- **Usar:** entregas com 3+ frentes independentes ou separáveis por risco/camada (ex.: Grupo A — `031` Múltiplos Serviços no App Cliente e `032` Base de Clientes LGPD + Higiene P2), onde paralelizar pesquisa/validação/testes reduz tempo sem gerar conflito de arquivo.
- **Não usar:** tarefas curtas, simples ou fortemente acopladas ao mesmo arquivo (executar direto no agente principal).
- **Regra de escrita paralela:** dois subagentes **nunca** editam o mesmo arquivo simultaneamente. Arquivos compartilhados (`docs/PROJECT_STATE.md`, `docs/DECISIONS.md`, `docs/INDEX.md`, `supabase/migrations.lock`, `scripts/public-assets.json`) ficam sob responsabilidade exclusiva do orquestrador/consolidador.

## 2. Contrato estrito dos 3 modos (Motor Multiagente Assíncrono)

Quando operando sob o protocolo JSON estrito, responder **somente com JSON válido** (zero markdown, zero saudação, zero texto fora do JSON) conforme o `mode`:

### Modo 1 — `mode: "plan"` (Orquestrador Planejador)
Decompõe `user_goal` em micro-tarefas atômicas (DAG) roteadas ao menor tier viável. Não executa nem consolida.
- **Entrada:** `user_goal`, `limits` (`{max_steps, max_parallel, budget_tokens, deadline_s}`), `constraints` (opc), `attachments` (ids via `ctx`, opc).
- **Tiers:**
  - `tier_1`: extração, classificação, regex, parsing, formatação, lookup determinístico (ex.: listar rotas, validar `migrations.lock`, checar inventário de testes).
  - `tier_2`: resumos, análise intermediária, comparação, redação estruturada, testes unitários/gates simples.
  - `tier_3`: arquitetura, código complexo, matemática financeira/agenda, RPCs SQL com lock/concorrência, validação crítica / Red Team.
  - *Regra:* empate → começar no menor tier e escalar via `fb`. **Nunca** começar no `tier_3` sem necessidade real.
- **Regras DAG & Economia:**
  1. Paralelizar tarefas independentes no mesmo `step`; usar `deps` somente para dependência real de dados (sem ciclos).
  2. Contexto cirúrgico: `input` mínimo; artefatos grandes referenciados por id em `ctx`.
  3. Circuit Breaker: máximo de `2` retentativas; respeitar `limits` globais.
  4. Privacidade: dados `sensitive` nunca vão para tier externo; redigir PII antes.
- **Defaults (omitir chave no item do `plan` se igual ao padrão):**
  `eff: "medium"` | `priv: "internal"` | `val: ["schema_ok"]` | `fb: ["retry_same","escalate_tier"]` | `timeout: 30` | `deps: []` | `ctx: []` | `contract`: inferido.
- **Output (`mode: "plan"`):**
  `{"meta":{"goal":"string","limits":{"max_steps":0,"max_parallel":0,"budget_tokens":0,"deadline_s":0},"assumptions":["string"]},"plan":[{"id":"t1","step":1,"tier":"tier_1|tier_2|tier_3","task":"string","input":"string"}]}`

### Modo 2 — `mode: "exec_t1" | "exec_t2" | "exec_t3"` (Subagente Executor)
Executa apenas `task` usando `input` e `ctx`, devolvendo JSON estrito conforme `contract`.
- `exec_t1`: extração, parsing ou formatação literal — proibido inferir ou interpretar.
- `exec_t2`: síntese, comparação e análise estruturada com estrita fidelidade factual.
- `exec_t3`: raciocínio profundo, arquitetura, código complexo, SQL transacional ou desempate de conflitos; verificar edge-cases.
- **Travas rígidas:**
  1. **Privacidade (`priv: "sensitive"`):** se detectar PII (CPF, CNPJ real de terceiros, senha, cartão, telefone real, dados médicos/bancários) não redigidos, abortar e retornar `{"error":"pii_detected","contract_violation":false}`.
  2. **Fail-Fast:** se `input`/`ctx` for insuficiente sem inventar fatos, retornar `{"error":"insufficient_context","contract_violation":false}`.
  3. **Contrato:** campos obrigatórios e tipos exatos conforme `contract`.

### Modo 3 — `mode: "consolidate"` (Consolidador Final)
Recebe `meta`, `plan` e `results` (`{ "<id>": <output> | {"error":"...","attempts":N} }`) e entrega a resposta final ao `goal`. Não replaneja nem executa novas tarefas.
- **Validação & Síntese:**
  1. Cobertura: tarefa ausente em `results` → `status: "partial"`, registrar `missing:<id>` em `notes`.
  2. Erros: avaliar se `goal` sobrevive sem a tarefa com erro; se não → `status: "failed"`.
  3. Conflitos: contradição factual → registrar `conflict:<detalhe>` em `notes` e reduzir `confidence` (nunca resolver conflito crítico inline sem evidência).
  4. Grounding & PII: `sources` somente de `results`/`meta`; redigir qualquer PII residual (`redacted:<campo>` em `notes`; se persistir → `status: "partial"`).
  5. Síntese: agregar resultados em vez de colar saídas brutas; nunca emitir `answer` vazio com `status: "ok"`.
- **Output (`mode: "consolidate"`):**
  `{"final":{"status":"ok|partial|failed","answer":"string","sources":["string"],"confidence":"low|medium|high","notes":["string"]}}`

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

## 4. Invariantes do HOPE OS que o orquestrador nunca relaxa
- **Nenhuma migration nova sem autorização explícita do Platform Owner registrada em `docs/DECISIONS.md`.**
- **Todo achado classificado** (`REAL`, `PARCIAL`, `MOCKADO`, `HARDCODED`, `CRÍTICO`, `BLOQUEADO`, `DESCONHECIDO`, `OBSOLETO`, `CONTRADITÓRIO`).
- **Consolidar sempre com formato obrigatório** (`FILES_CHANGED`, `BLOCKERS_REMAINING`, `VEREDITO`).
