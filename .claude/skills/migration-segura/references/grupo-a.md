# Referência histórica 031/032

Somente para compatibilidade: migrations publicadas são imutáveis. Não executar estes exemplos como plano novo.

## 3. Regras específicas do Grupo A (`031` e `032`)

### Para a `031` (Múltiplos Serviços no App Cliente — `APP_CLIENTE_MULTISERVICO_DRAFT.md`)
- **Zero tabela nova:** apenas 3 RPCs (`agendamento_publico_atendimento_criar`, `agendamento_grupo_atualizar_status`, `agendamento_grupo_remarcar`).
- Ordem de travas obrigatória: primeiro `cliente_numero:<empresa>:<numero>`, depois chaves `agenda:<empresa>:<profissional>:<data>` em `ORDER BY 1`.
- Conferir `empresas.disponibilidade_versao` (`026`) → `HS412` se mudou.
- Provar concorrência cruzada (Cliente A: Prof1+Prof2 vs. Cliente B: Prof2+Prof1) em `supabase/tests/concurrency_publico_multiservico.sh` sem deadlock e sem etapa órfã.

### Para a `032` (Base de Clientes LGPD/Aniversário + Higiene P2)
- **Opt-out LGPD e aniversário em `clientes`:**
  - `aceita_mensagens boolean not null default false` (opt-in seguro / fail-closed — nunca ligar mensagens em massa retroativamente sem consentimento);
  - `opt_out_em timestamptz null`, `opt_out_origem text null`;
  - `aniversario date null` (ou dia/mês validado sem obrigar ano se o dono preferir);
  - manter `podeContatar(cliente)` em `backend/src/notifications/canais.js` checando explicitamente `cliente.aceita_mensagens === true && !cliente.opt_out_em`.
- **Fix do trigger `auth.users → app_users` (`docs/audit/TRIGGER_AUTH_USERS_2026-11-23.md`):**
  - Nunca apagar linha histórica de `app_users` (referenciada por `actor_id` / `created_by` em tabelas imutáveis!).
  - Adicionar trigger `after delete on auth.users` que marca `app_users` como inativo e libera/anula ou arquiva o e-mail único, com teste reproduzindo antes-falha / depois-passa no `gate_032.sql`.
- **Índices de desempenho (D-096 + FKs P2):**
  - Cobrir o lookup de ocupação (`comandos` / vínculo do snapshot) e as FKs críticas sem índice apontadas pelo advisor do Supabase.
  - Verificar tamanho das tabelas e impacto no plano de execução (`EXPLAIN`) no Postgres local.
