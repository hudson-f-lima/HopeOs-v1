# Grupo A — Ondas 2 e 3: Cadastros Profundos (Clientes + Colaboradores), LGPD, Foto via Storage, Fix Trigger `auth.users`, D-096 e Índices P2 (`DRAFT ONLY`)

> **STATUS:** **`DRAFT ONLY`** — **`BLOQUEADO`** até autorização explícita do Platform Owner registrada em [`../DECISIONS.md`](../DECISIONS.md) e linhas em [`../../supabase/migrations.lock`](../../supabase/migrations.lock).  
> **Nenhum arquivo `.sql` executável foi criado.** Todo SQL abaixo é rascunho técnico para revisão; lembrar que merge na `main` aplica `supabase/migrations/` em produção automaticamente (D-010).  
> **Base factual:** `main` @ `d9d6883` (2026-12-02, migrations `001–031` aplicadas em produção; Etapa 1A **PR #123** fechamento agrupado no dia e Etapa 1B **PR #124** Ficha Inteligente do Cliente + Ficha Unificada do Colaborador já mescladas na `main`).

---

## 1. Objetivo e separação em 2 ondas coesas

Seguindo a regra de **um tema coeso por migration** (`.claude/skills/migration-segura/SKILL.md`) e incorporando as **8 decisões fechadas no `/grill-me` (Q1–Q8)** com o Platform Owner em 2026-12-02:

| Onda | Migration proposta | Tema coeso | Risco em produção | Pré-requisito |
|---|---|---|---|---|
| **Onda 2** | **`032`** | Profundidade de **Clientes** (LGPD opt-in/opt-out, `aniversario`, `apelido`, `email`, `cpf`) + **Colaboradores** (perfil operacional/online, dados gerenciais Salão-Parceiro, `foto_path`) + **Fix Trigger `auth.users → app_users`** + `doctor.js` + proxy seguro de fotos (Storage) | Baixo (colunas nulas/defaults seguros + trigger `after delete` sem alterar `007`) | Autorização formal `032` (D-116) |
| **Onda 3** | **`033`** | Desempenho da ocupação (D-096: índice de expressão + RPC `comandas_por_agendamentos`, compatível com agrupamento 1A) + **18 índices seletivos nas FKs operacionais quentes** (P2) | Baixo (somente `CREATE INDEX` + 1 RPC read-only) | Autorização formal `033` (D-117) |

---

## 2. Diagnóstico factual no código atual (`REAL`)

| Componente | Estado atual (`REAL`) | Evidência no repositório |
|---|---|---|
| Tabela `clientes` | Colunas: `id`, `empresa_id`, `nome`, `whatsapp`, `observacoes`, `faltas`, `ativo`, `created_at`, `updated_at` (+ `created_by`, `updated_by` da `007`). Sem consentimento LGPD, aniversário, apelido, e-mail ou CPF. | [`supabase/migrations/001_init.sql`](../../supabase/migrations/001_init.sql) |
| Tabela `profissionais` | Colunas: `id`, `empresa_id`, `nome`, `whatsapp`, `modelo_comissao`, `ativo`, `overrides`, `horario`, `escala_publicada`, `cargo_id`. Sem perfil público (`apelido`, `cor_agenda`, `bio`, `ordem_agenda`, `aceita_online`, `foto_path`) nem dados gerenciais/Salão-Parceiro (`email`, `cpf_cnpj`, `chave_pix`, `tipo_vinculo`, `data_nascimento`, `data_admissao`, `observacoes`). | [`supabase/migrations/001_init.sql`](../../supabase/migrations/001_init.sql), `013`, `014` |
| Ficha do Cliente + Ficha Unificada do Colaborador (Etapa 1B) | Já na `main` (**PR #124**): `GET /api/clientes/:id/ficha` + `fichaCliente.js` já respeita Q5 (`aniversarioDiaMes` sem ano para profissional, `financeiro: null` sem `painel:financeiro`); Ficha do Colaborador já consolida 4 abas (`Perfil · Serviços · Escala · Acesso`) com RBAC Q7. | [`backend/src/engines/insights/fichaCliente.js`](../../backend/src/engines/insights/fichaCliente.js), [`apps/business/js/ui/fichas.js`](../../apps/business/js/ui/fichas.js) |
| Trava LGPD de mensageria | `criarCanalProvedor()` devolve `podeContatar() { return false; }` sempre. Mesmo com `WHATSAPP_ENABLED=true` + provedor registrado, nada sai sem opt-in/opt-out no cliente. | [`backend/src/notifications/canais.js`](../../backend/src/notifications/canais.js) |
| Trigger `auth.users → app_users` | `trg_app_users_sync_from_auth` roda apenas `after insert or update of email on auth.users`. `ux_app_users_email` já é parcial (`where email is not null`). Ao excluir usuário no Auth, a linha em `app_users` mantém o `email`, travando recriação futura (`duplicate key value violates unique constraint "ux_app_users_email"`). | [`supabase/migrations/007_identity_tenant_rbac_actor.sql`](../../supabase/migrations/007_identity_tenant_rbac_actor.sql), [`../audit/TRIGGER_AUTH_USERS_2026-11-23.md`](../audit/TRIGGER_AUTH_USERS_2026-11-23.md) |
| `doctor.js` (ops read-only) | Verifica tabelas somente até `011` (`TABLES`) e 4 RPCs (`001–009`); não conhece `012–031`. | [`backend/scripts/ops/doctor.js`](../../backend/scripts/ops/doctor.js) |
| Ocupação fora do período (D-096/D-097) | `recibosForaDoPeriodo` lê até `20.000` comandas fora da janela em memória; acima do teto volta para lotes `ilike` (3,4 s medidos no Postgres local na D-096). Desde o PR #123 também aceita `agendamentoIds[]`. | [`backend/src/repositories/producaoPeriodo.js`](../../backend/src/repositories/producaoPeriodo.js) |
| FKs sem índice (P2) | Varredura nas 31 migrations: **51 tabelas**, **62 índices**, **96 FKs sem índice dedicado** (~18 operacionais quentes + colunas frias de auditoria `created_by`/`updated_by`/`actor_id`). | Varredura de `supabase/migrations/001–031` (2026-12-02) |

---

## 3. Onda 2 — Proposta Migration `032` (`DRAFT ONLY`)

### 3.1 Decisões de domínio incorporadas (`/grill-me` Q4–Q7)

#### Clientes (Q4 e Q5)
- **Novos campos aprovados:**
  - `aceita_mensagens boolean not null default false` (LGPD fail-closed — ninguém passa a receber avisos retroativamente).
  - `opt_out_em timestamptz null` e `opt_out_origem text null` (`'cliente' | 'recepcao' | 'gestao' | 'sistema'`), sempre gravados pelo servidor (nunca aceitos no body).
  - `aniversario date null` (`AAAA-MM-DD`, faixa `1900-01-01`..`2100-01-01` no SQL; backend valida data real `<= hoje`).
  - `apelido text null` (até 60 caracteres).
  - `email text null` (opcional, formato validado no backend, até 160 caracteres).
  - `cpf text null` (opcional, preparado para futura NFS-e; armazenado normalizado somente 11 dígitos `^[0-9]{11}$`, dígito verificador validado no backend).
- **Excluídos por decisão explícita (Q4):** `como_conheceu`, `alerta_equipe`, `endereco`; dados de saúde/alergias seguem **`BLOQUEADO`** sem parecer jurídico (LGPD art. 11).
- **RBAC (Q5 — obrigatório no backend em `/clientes`, `/catalog` e `/clientes/:id/ficha`):**
  - `admin` / `gestor`: contato completo (`whatsapp`, `email`, `aniversario` completo, `cpf`, `observacoes`, opt-in/opt-out) + bloco financeiro (`painel:financeiro`).
  - `recepcao` (`clientes:contato`, sem `painel:financeiro`): contato completo + operacional/assinaturas/espera; **`financeiro: null`**.
  - `profissional` (sem `clientes:contato`): apenas `id`, `nome`, `apelido`, `ativo`, próprios atendimentos e **`aniversarioDiaMes` (`DD/MM`, sem ano de nascimento)** — nunca WhatsApp, e-mail, CPF, observações ou financeiro.

#### Colaboradores / `profissionais` (Q6 #2, #3, #4 e Q7)
- **Perfil operacional & App Cliente (Q6 #2):**
  - `apelido text null` (nome curto de exibição na agenda e no App Cliente, até 40 caracteres).
  - `cor_agenda text null` (hex `#RRGGBB` para diferenciação visual na grade e fallback de avatar).
  - `bio text null` (especialidades / apresentação curta exibida no App Cliente, até 280 caracteres).
  - `ordem_agenda integer not null default 100` (`0..9999`, define ordem das colunas na Agenda e no App Cliente).
  - `aceita_online boolean not null default true` (toggle: aparece ou não no agendamento público `agendar.html`).
  - `foto_path text null` (caminho relativo no bucket privado do Supabase Storage; preenchido exclusivamente pelo endpoint de upload autenticado, recusado em `POST/PATCH /profissionais`).
- **Dados gerenciais / Salão-Parceiro (Q6 #3):**
  - `email text null` (até 160 caracteres).
  - `cpf_cnpj text null` (normalizado só dígitos: 11 dígitos CPF ou 14 dígitos CNPJ, dígito verificador validado no backend).
  - `chave_pix text null` (até 140 caracteres — referência rápida na conferência de repasse de comissões).
  - `tipo_vinculo text null` (`'clt' | 'parceiro' | 'autonomo' | 'socio'`).
  - `data_nascimento date null` (`1900-01-01`..`2100-01-01`).
  - `data_admissao date null` (`1950-01-01`..`2100-01-01`).
  - `observacoes text null` (notas internas de gestão, até 2000 caracteres).
- **RBAC estrito (Q7 — obrigatório no servidor em `GET /api/profissionais`, `GET /api/catalog`, `PATCH /api/profissionais/:id` e `/api/public/*`):**
  - **`admin` e `gestor`:** veem e editam todos os campos (respeitando `assertNaoProprioDinheiro` quando o gerente também atende).
  - **`recepcao`:** recebe **apenas** perfil operacional (`id`, `nome`, `apelido`, `whatsapp`, `cor_agenda`, `bio`, `ordem_agenda`, `aceita_online`, `foto_path`, `ativo`, `overrides` de preço/duração, `escala_publicada`, `cargo_id`); **campos sensíveis (`email`, `cpf_cnpj`, `chave_pix`, `tipo_vinculo`, `data_nascimento`, `data_admissao`, `observacoes`) são removidos no servidor**.
  - **`profissional`:** para colegas recebe apenas perfil operacional; para **si mesmo** (`p.id === req.auth.profissional_id`) recebe também a própria `chave_pix` **somente leitura** (nunca dados sensíveis de colegas).
  - **App Cliente (`/api/public/*`):** expõe apenas `id`, `nome` (ou `apelido`), `bio`, `cor_agenda`, `temFoto`, `ordem_agenda`, e filtra `ativo = true and aceita_online = true`.

#### Fix Trigger `auth.users → app_users`
- `app_users` **nunca** é deletada (PK referenciada por `actor_id`/`created_by` em ledgers imutáveis da `009` e `030`).
- Como `ux_app_users_email` na `007` já tem predicado `where email is not null`, o trigger `after delete on auth.users` atualiza `app_users set ativo = false, email = null, updated_at = now() where id = old.id`.
- Zero edição na `007`, preservação integral de auditoria, e liberação imediata do e-mail para recriação.

---

### 3.2 SQL rascunho — `032_cadastros_profundos_lgpd_auth_trigger.sql` (`DRAFT ONLY`)

```sql
-- DRAFT ONLY — NÃO EXECUTÁVEL SEM AUTORIZAÇÃO FORMAL EM docs/DECISIONS.md
begin;

-- 1. Clientes: consentimento LGPD (fail-closed) + profundidade aprovada (Q4)
alter table public.clientes
  add column if not exists aceita_mensagens boolean not null default false,
  add column if not exists opt_out_em timestamptz null,
  add column if not exists opt_out_origem text null,
  add column if not exists aniversario date null,
  add column if not exists apelido text null,
  add column if not exists email text null,
  add column if not exists cpf text null;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_opt_out_origem' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_opt_out_origem
      check (opt_out_origem is null or opt_out_origem in ('cliente', 'recepcao', 'gestao', 'sistema'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_aniversario_faixa' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_aniversario_faixa
      check (aniversario is null or (aniversario >= date '1900-01-01' and aniversario <= date '2100-01-01'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_opt_out_coerencia' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_opt_out_coerencia
      check (not (aceita_mensagens = true and opt_out_em is not null));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_clientes_cpf_digitos' and conrelid = 'public.clientes'::regclass
  ) then
    alter table public.clientes
      add constraint chk_clientes_cpf_digitos
      check (cpf is null or cpf ~ '^[0-9]{11}$');
  end if;
end $$;

create index if not exists ix_clientes_empresa_aniversario
  on public.clientes (empresa_id, aniversario)
  where ativo = true and aniversario is not null;

create index if not exists ix_clientes_empresa_cpf
  on public.clientes (empresa_id, cpf)
  where cpf is not null;

-- 2. Profissionais: perfil operacional/App Cliente (Q6 #2, #4) + dados gerenciais Salão-Parceiro (Q6 #3)
alter table public.profissionais
  add column if not exists apelido text null,
  add column if not exists cor_agenda text null,
  add column if not exists bio text null,
  add column if not exists ordem_agenda integer not null default 100,
  add column if not exists aceita_online boolean not null default true,
  add column if not exists foto_path text null,
  add column if not exists email text null,
  add column if not exists cpf_cnpj text null,
  add column if not exists chave_pix text null,
  add column if not exists tipo_vinculo text null,
  add column if not exists data_nascimento date null,
  add column if not exists data_admissao date null,
  add column if not exists observacoes text null;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_cor_agenda' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_cor_agenda
      check (cor_agenda is null or cor_agenda ~ '^#[0-9a-fA-F]{6}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_ordem_agenda' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_ordem_agenda
      check (ordem_agenda >= 0 and ordem_agenda <= 9999);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_cpf_cnpj' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_cpf_cnpj
      check (cpf_cnpj is null or cpf_cnpj ~ '^[0-9]{11}([0-9]{3})?$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_tipo_vinculo' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_tipo_vinculo
      check (tipo_vinculo is null or tipo_vinculo in ('clt', 'parceiro', 'autonomo', 'socio'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_profissionais_datas_faixa' and conrelid = 'public.profissionais'::regclass
  ) then
    alter table public.profissionais
      add constraint chk_profissionais_datas_faixa
      check (
        (data_nascimento is null or (data_nascimento >= date '1900-01-01' and data_nascimento <= date '2100-01-01'))
        and (data_admissao is null or (data_admissao >= date '1950-01-01' and data_admissao <= date '2100-01-01'))
      );
  end if;
end $$;

-- 3. Fix do trigger auth.users -> app_users ao excluir conta no Auth
-- Preserva app_users (histórico/ledgers imutáveis), desativa e libera email
-- (ux_app_users_email na 007 já é parcial: where email is not null).
create or replace function public.app_users_on_auth_delete()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.app_users
     set ativo = false,
         email = null,
         updated_at = now()
   where id = old.id;
  return old;
end;
$$;

revoke all on function public.app_users_on_auth_delete() from public, anon, authenticated;
grant execute on function public.app_users_on_auth_delete() to service_role;

drop trigger if exists trg_app_users_on_auth_delete on auth.users;
create trigger trg_app_users_on_auth_delete
  after delete on auth.users
  for each row execute function public.app_users_on_auth_delete();

commit;
```

---

### 3.3 Rollback rascunho — `032_down.sql` (`DRAFT ONLY`)

```sql
-- DRAFT ONLY — Reverte 032_cadastros_profundos_lgpd_auth_trigger.sql
begin;

drop trigger if exists trg_app_users_on_auth_delete on auth.users;
drop function if exists public.app_users_on_auth_delete();

alter table public.profissionais
  drop constraint if exists chk_profissionais_datas_faixa,
  drop constraint if exists chk_profissionais_tipo_vinculo,
  drop constraint if exists chk_profissionais_cpf_cnpj,
  drop constraint if exists chk_profissionais_ordem_agenda,
  drop constraint if exists chk_profissionais_cor_agenda;

alter table public.profissionais
  drop column if exists observacoes,
  drop column if exists data_admissao,
  drop column if exists data_nascimento,
  drop column if exists tipo_vinculo,
  drop column if exists chave_pix,
  drop column if exists cpf_cnpj,
  drop column if exists email,
  drop column if exists foto_path,
  drop column if exists aceita_online,
  drop column if exists ordem_agenda,
  drop column if exists bio,
  drop column if exists cor_agenda,
  drop column if exists apelido;

drop index if exists public.ix_clientes_empresa_cpf;
drop index if exists public.ix_clientes_empresa_aniversario;

alter table public.clientes
  drop constraint if exists chk_clientes_cpf_digitos,
  drop constraint if exists chk_clientes_opt_out_coerencia,
  drop constraint if exists chk_clientes_aniversario_faixa,
  drop constraint if exists chk_clientes_opt_out_origem;

alter table public.clientes
  drop column if exists cpf,
  drop column if exists email,
  drop column if exists apelido,
  drop column if exists aniversario,
  drop column if exists opt_out_origem,
  drop column if exists opt_out_em,
  drop column if exists aceita_mensagens;

commit;
```

---

### 3.4 Arquitetura de Upload Seguro de Foto do Colaborador (Q6 #4 — Supabase Storage + Proxy API)

Para evitar qualquer abertura desnecessária na CSP do `render.yaml`, eliminar risco de XSS via SVG/HTML e impedir enumeração cross-tenant no Storage:

1. **Bucket privado no Supabase Storage:**
   - Nome: `profissionais-fotos`, **`public = false`** (sem policy para `anon`/`authenticated`; acesso exclusivamente via `service_role` do backend no Render).
   - Nota operacional: o bucket é criado no painel Supabase Storage (ou via chamada idempotente de ops), pois `storage.buckets` não existe no Postgres 16 local do CI (`supabase_shim.sql`).
2. **Upload e remoção autenticados (backend):**
   - `POST /api/profissionais/:id/foto` (`authorize('catalogo:editar')`) — recebe imagem (binário `image/jpeg|image/png|image/webp` ou base64 controlado até **2 MB**).
   - **Validação rigorosa no servidor:**
     - Verifica `requireScopedEntity(repo, 'profissionais', id)` (tenant isolation).
     - Valida **magic bytes** reais do arquivo (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WebP `RIFF....WEBP`). **Recusa SVG, GIF animado, HTML, PDF ou qualquer outro tipo.**
     - Caminho determinístico no bucket: `<empresa_id>/<profissional_id>.<ext>` (zero path traversal, sobrescreve/remove extensão antiga se mudou) e grava `profissionais.foto_path`.
   - `DELETE /api/profissionais/:id/foto` (`authorize('catalogo:editar')`) — remove objeto do Storage e grava `foto_path = null`.
   - `foto_path` é **recusado** se enviado diretamente no JSON de `POST/PATCH /profissionais`.
3. **Leitura via proxy da API (CSP 100% preservada):**
   - `GET /api/profissionais/:id/foto` (`authorize('cadastros:ver')`) — verifica tenant e serve os bytes da foto com `Content-Type` restrito (`image/jpeg|png|webp`), `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=3600`.
   - `GET /api/public/saloes/:slug/profissionais/:id/foto` (rota pública de leitura, adicionada à lista explícita de exceções verificadas no `RT-20`) — verifica `empresa.online_ativo = true`, `profissional.ativo = true`, `profissional.aceita_online = true` e `foto_path is not null`; caso contrário devolve `404`.
   - **Vantagens:**
     - `agendar.html` e `index.html` carregam a foto da mesma origem da API (`https://hopeos-v1.onrender.com`), exigindo apenas `img-src 'self' https://hopeos-v1.onrender.com data:` (ou `blob:`) sem expor URL do Supabase Storage;
     - Ao desativar colaborador ou desligar `aceita_online`, a foto pública deixa de responder imediatamente;
     - Sem foto (`foto_path is null`), o Business App e o App Cliente exibem o **avatar de iniciais + `cor_agenda`** (fallback imediato).

---

### 3.5 Backend, ERP, App Cliente e `doctor.js` na Onda 2

1. **`backend/src/validators/cadastros.validator.js`:**
   - Clientes: validar `aniversario` (`YYYY-MM-DD`, `<= hoje`), `aceita_mensagens` (`boolean`), `apelido`, `email`, `cpf` (normalizado 11 dígitos + dígitos verificadores). Recusar `opt_out_em` e `opt_out_origem` vindos do body.
   - Profissionais: validar `apelido`, `cor_agenda` (`#RRGGBB`), `bio`, `ordem_agenda` (`0..9999`), `aceita_online` (`boolean`), `email`, `cpf_cnpj` (11 ou 14 dígitos + dígitos verificadores), `chave_pix`, `tipo_vinculo`, `data_nascimento`, `data_admissao`, `observacoes`. Recusar `foto_path` vindo do JSON.
2. **Recorte RBAC no servidor (`backend/src/routes/index.js` + `publicBooking.js`):**
   - `clientesVisiveis(req, lista)`: mantém `aniversarioDiaMes` (`DD/MM`) e `apelido` para quem tem apenas `clientes:ver`, ocultando `whatsapp`, `email`, `cpf`, `observacoes`, `aniversario` (ano) e `opt_out_*` sem `clientes:contato` (Q5).
   - `profissionaisVisiveis(req, lista)`: filtra campos sensíveis conforme Q7 (`admin`/`gestor` veem tudo; `recepcao` só perfil operacional; `profissional` vê operacional + própria `chave_pix` somente leitura).
   - `publicBooking.js`: ordena profissionais por `ordem_agenda, nome`, filtra `aceita_online !== false`, expõe `apelido || nome`, `bio`, `cor_agenda` e `temFoto`.
3. **`backend/src/notifications/canais.js`:**
   - `podeContatar(cliente)` passa a retornar `Boolean(cliente && cliente.ativo !== false && cliente.aceita_mensagens === true && !cliente.opt_out_em)`.
   - **Trava dupla preservada:** `ativo()` continua exigindo `WHATSAPP_ENABLED === 'true'` / `SMS_ENABLED === 'true'` **e** provedor registrado.
4. **UI (`apps/business/` + `apps/client/`) + `npm run compat:sync`:**
   - Modal e Ficha do Cliente: campos `apelido`, `aniversario`, `email`, `cpf`, `aceita_mensagens` (com indicador de `opt_out_em` se houver) e filtro *"Aniversariantes do mês"*.
   - Ficha Unificada do Colaborador (aba `Perfil`): seção **Perfil na Agenda e Link Online** (`apelido`, `cor_agenda`, `bio`, `ordem_agenda`, `aceita_online`, upload/remover foto com preview) e seção **Dados Gerenciais / Salão-Parceiro** (visível e editável apenas para `admin`/`gestor`: `email`, `cpf_cnpj`, `chave_pix`, `tipo_vinculo`, `data_nascimento`, `data_admissao`, `observacoes`; para o próprio profissional, exibe apenas `chave_pix` somente leitura).
   - App Cliente (`apps/client/js/agendar.js`): mostra foto (ou avatar com iniciais + `cor_agenda`) e `bio` curta ao escolher o profissional, respeitando `aceita_online` e `ordem_agenda`.
5. **`backend/scripts/ops/doctor.js`:**
   - Estender `TABLES` e `RPCS` para cobrir `001–032` + atualizar `ops-gate.test.js`.

---

## 4. Onda 3 — Proposta Migration `033` (`DRAFT ONLY`)

### 4.1 D-096 — Índice de expressão + RPC `comandas_por_agendamentos`
- **Problema medido na D-096 (`REAL`):** em salões acima do teto de 20.000 comandas fora da janela (D-097), `recibosForaDoPeriodo` volta a rodar lotes de 40 `ilike '%<uuid>%'` sem índice (~3,4 s de banco).
- **Solução exata (D-096, atualizada para o fechamento agrupado da Etapa 1A):**
  1. Índice de expressão parcial em `comandos` usando a mesma normalização do motor (`lower(btrim(...))` = `idAgendaDoRecibo`):
     ```sql
     -- DRAFT ONLY
     create index if not exists ix_comandos_empresa_agendamento_checkout
       on public.comandos (empresa_id, lower(btrim(snapshot->'request'->'raw'->>'agendamentoId')))
       where snapshot->'request'->'raw'->>'agendamentoId' is not null;
     ```
  2. RPC read-only `public.comandas_por_agendamentos(p_empresa_id uuid, p_agendamento_ids text[], p_comanda_ids uuid[], p_inicio date, p_fim date)` (`SECURITY DEFINER`, `set search_path = pg_catalog, public`, restrita a `service_role`) retornando `comandos` fora da janela `[p_inicio, p_fim]` que casem por `lower(btrim(snapshot->'request'->'raw'->>'agendamentoId')) = any(p_agendamento_ids)`, ou por elemento em `snapshot->'request'->'raw'->'agendamentoIds'` (fechamento agrupado 1A), **ou** por `id = any(p_comanda_ids)`, ordenadas por `id`.
  3. **Gate de equivalência obrigatório (D-096/D-097):** manter `producaoPeriodo.js` com fallback automático caso a RPC `033` não exista e provar no gate `ocupacao-leitura` + `gate_033.sql` o **mesmo sha256** da ocupação e do Desempenho do salão (incluindo recibos antigos com espaços/maiúsculas, recibos agrupados e controle negativo).

### 4.2 Índices das FKs operacionais quentes (P2 — seletivo, sem inchar escrita)
Em vez de indexar cegamente 96 FKs (muitas colunas frias `created_by` / `updated_by` / `actor_id`), a Onda 3 cria **18 índices cirúrgicos nas FKs operacionais realmente consultadas/unidas** (com `empresa_id` à frente quando a tabela é multi-tenant):

| # | Tabela | Colunas do índice proposto | Consulta / FK atendida |
|---|---|---|---|
| 1 | `agendamentos` | `(empresa_id, cliente_id)` | Ficha do cliente, histórico e limite de futuros |
| 2 | `agendamentos` | `(empresa_id, servico_id)` | Regras de intervalo por serviço / relatórios |
| 3 | `comandos` | `(empresa_id, cliente_id)` | Ficha do cliente, retenção, RFM e oportunidades |
| 4 | `comando_itens` | `(comando_id)` | Join itens da comanda (checkout, estorno, ganhos, painel) |
| 5 | `comando_itens` | `(servico_id)` | Integridade FK e relatórios por serviço |
| 6 | `comando_pagamentos` | `(comando_id)` | Join pagamentos da comanda (caixa, estorno, taxas) |
| 7 | `comando_gorjetas` | `(comando_id)` | Join gorjetas da comanda (estorno, ganhos) |
| 8 | `caixa_movimentos` | `(empresa_id, comando_id)` | Fechamento de caixa e estorno por comanda |
| 9 | `produto_estoque_movimentos` | `(comando_id)` | Rastreabilidade de estoque por comanda |
| 10 | `agendamento_eventos` | `(empresa_id, agendamento_id)` | Linha do tempo do agendamento e online novos |
| 11 | `comanda_estorno_itens` | `(comando_id)` | Cálculo de saldo estornável na comanda |
| 12 | `comanda_estorno_gorjetas` | `(comando_id)` | Cálculo de gorjeta estornada na comanda |
| 13 | `lista_espera` | `(empresa_id, cliente_id)` | Ficha do cliente e baixa da lista de espera |
| 14 | `agendamento_lembretes` | `(agendamento_id)` | Agendador de lembretes push (a cada 60 s) |
| 15 | `agendamento_series` | `(empresa_id, cliente_id)` | Recorrência por cliente |
| 16 | `assinaturas` | `(empresa_id, plano_id)` | Margem e listagem de assinantes por plano |
| 17 | `assinatura_cobrancas` | `(assinatura_id)` | Histórico de cobranças da assinatura |
| 18 | `assinatura_usos` | `(comando_item_id)` | Vínculo uso de assinatura ↔ item da comanda / estorno |

*(Todas com `CREATE INDEX IF NOT EXISTS` e rollback exato `DROP INDEX IF EXISTS` em `033_down.sql`, validado no ciclo `WITH_ROLLBACK=1` do Postgres 16 + verificação `EXPLAIN`.)*

---

## 5. Plano de testes e critérios de aceite (quando autorizado)

- **Onda 2 (`032`):**
  - `supabase/tests/gate_032.sql`: todas as colunas e constraints de `clientes` (LGPD, `cpf` 11 dígitos, faixa `aniversario`) e `profissionais` (`cor_agenda`, `ordem_agenda`, `cpf_cnpj`, `tipo_vinculo`, faixa datas), `anon`/`authenticated` sem acesso, **reprodução do bug `auth.users` → exclusão libera e-mail e recriação com novo UUID preserva histórico em `app_users`**, e controle negativo (e-mail de usuário ativo continua único).
  - `WITH_ROLLBACK=1 supabase/tests/run.sh` (aplica `001–032`, testa, faz rollback da `032`, reaplica, testa novamente).
  - Gates offline: `cadastros-reais-gate`, `ficha-cliente-gate`, `permissoes-gate` (controles negativos Q5 e Q7: recepção/profissional não recebem `cpf_cnpj`/`chave_pix`/`observacoes` de colegas; profissional recebe própria `chave_pix` read-only e `aniversarioDiaMes` sem ano), `lembretes-push-gate` (`podeContatar`), `ops-gate` (`doctor.js`), `redteam-gate` (rejeição de `opt_out_*` e `foto_path` forjados no body + validação de magic bytes no upload de foto recusando SVG/HTML).
  - E2E na PWA (`apps/business/` e `apps/client/`): editar novos campos de cliente e colaborador, verificar ocultação de sensíveis para recepção (Q7), verificar `aceita_online = false` removendo profissional do `agendar.html`, e fallback de avatar + cor.
- **Onda 3 (`033`):**
  - `supabase/tests/gate_033.sql`: existência dos 19 índices (D-096 + 18 FKs), permissões `service_role`-only da RPC `comandas_por_agendamentos`, equivalência com `idAgendaDoRecibo` (espaços/maiúsculas e agrupado 1A) e `EXPLAIN` usando o índice em volume sintético.
  - `WITH_ROLLBACK=1 supabase/tests/run.sh` + `ocupacao-leitura-gate` com mesmo sha256.

---

## 6. Riscos, limites e itens fora de escopo
- **WhatsApp/SMS automáticos continuam `DESLIGADOS`:** a Onda 2 remove apenas a trava de schema (`podeContatar`), **não** contrata fornecedor nem habilita envios.
- **Dados de saúde (alergias/anamnese):** continuam **`BLOQUEADO`** sem parecer jurídico (LGPD art. 11).
- **Supabase Storage (`profissionais-fotos`):** exige criação única do bucket privado no projeto Supabase de produção (fora do Postgres `public`) antes de testar upload de foto em produção; sem o bucket configurado, a tela degrada com mensagem clara e mantém o avatar com iniciais + `cor_agenda`.
- **Supabase Auth real (`auth.users` delete trigger):** o `gate_032.sql` valida no Postgres 16 com `supabase_shim.sql`; após merge em produção, validar em conta descartável no Supabase real.
- **Red Team:** nenhum documento/feature é declarado aprovado em produção sem Red Team registrado.

---

## 7. Autorização pendente do Platform Owner para iniciar Etapa 3
1. **Migration `032` (Onda 2 — D-116):** autoriza criar `032_cadastros_profundos_lgpd_auth_trigger.sql` (+ rollback `032_down.sql`, `gate_032.sql`, linha no `migrations.lock`, registro em `DECISIONS.md`, validadores/RBAC Q5+Q7, `canais.js`, UI ERP/App Cliente, `doctor.js` e proxy de foto para bucket privado `profissionais-fotos`)?
2. **Migration `033` (Onda 3 — D-117):** autoriza criar `033_desempenho_ocupacao_indices_fk.sql` (+ rollback `033_down.sql`, `gate_033.sql`, RPC D-096 + 18 índices FKs quentes) em PR sequencial logo após a `032`?
