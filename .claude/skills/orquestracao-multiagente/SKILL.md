---
name: orquestracao-multiagente
description: Protocolo plan → exec → consolidate para dividir entrega complexa do HOPE OS entre agentes por tier. Use quando o usuário pedir orquestração multiagente ou execução paralela por tiers, ou ao coordenar ondas com banco, backend, PWA e testes.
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
  3. Circuit Breaker: máximo de `2` tentativas totais, cada correção com evidência nova; sem progresso → HALT; respeitar `limits` globais.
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

## 3. Handoff e fallback
- Aplique o [rodízio dinâmico e a revisão por diff de AGENTS.md](../../../AGENTS.md#evidência-e-colaboração). Ao transferir, devolva somente `pr`, `head_sha`, `base_sha`, `autor/modelo`, `etapa`, `achado`, `evidencia`, `limite`, `proximo`. Use YAML curto fora do protocolo JSON.
- `retry_same` só vale com evidência nova e cota disponível; falta de cota não é motivo para repetir. O coordenador redireciona a etapa a runtime competente disponível, preservando a separação de autoria/revisão. O fallback não libera merge.

Abra [references/dags-historicos.md](references/dags-historicos.md) somente se precisar de exemplos de decomposição; não são planos atuais.

## 4. Invariantes do HOPE OS que o orquestrador nunca relaxa
- **Nenhuma migration nova sem autorização explícita do Platform Owner registrada em `docs/DECISIONS.md`.**
- **Todo achado classificado** (`REAL`, `PARCIAL`, `MOCKADO`, `HARDCODED`, `CRÍTICO`, `BLOQUEADO`, `DESCONHECIDO`, `OBSOLETO`, `CONTRADITÓRIO`).
- Consolidar pelo JSON do modo consolidate quando o protocolo estiver ativo; fora dele, usar AGENTS.md. Não exigir um segundo formato concorrente.
