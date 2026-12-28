# SPEC 047 · Leitura direta das tabelas da 040 e índices de agenda e caixa

> **Status (27/12/2026): PROMOVIDA.** Integrada no PR #232 (`1f766e7`) e aplicada em produção em 26/12. O SQL vigente é `supabase/migrations/047_leitura_direta_e_indices.sql`; o texto abaixo é o registro do desenho e não deve ser executado.

**Registro original · PR rascunho autorizado em 23/12/2026 (D-143) · não aplicar · merge pendente de liberação do Platform Owner.**

A autorização cobre só o PR; merge e SQL remoto continuam proibidos. Pela **D-010**, o merge de uma migration na `main` a aplica em produção. Todas as provas abaixo são de PostgreSQL 16.15 local e descartável, com fixtures fictícias. Produção usa PostgreSQL 17 (17.11 no inventário de 20/12, D-141) e não foi consultada.

## 1. Resumo

| Parte | Mudança | Motivo |
|---|---|---|
| 1 | Revogar `SELECT` de `authenticated` nas quatro tabelas da 040 | Um `profissional` lê assinaturas, sinais, presenças e políticas da filial sem passar pelo RBAC da API |
| 2 | Índice `agendamento_eventos (empresa_id, tipo, created_at desc)` | Teto diário do link público e consulta periódica de agendamentos online |
| 3 | Índice `caixa_movimentos (empresa_id, data)` | Caixa do dia e caixa por período |

A parte 1 é correção de segurança. As partes 2 e 3 são preventivas: no volume pequeno, o ganho medido é inferior a 1 ms.

## 2. Contexto e evidência

### Leitura direta

Fatos, conferidos no repositório e no banco local:

- `supabase/migrations/040_b2c_noshow_deposits.sql:172–188` concede `SELECT` a `authenticated` em `no_show_governance_policies`, `appointment_deposits_ledger`, `client_b2c_subscriptions` e `no_show_attendance_events`.
- A policy `escopo_de_leitura_040` chama `flow_escopo_permitido_038`. A função exige vínculo ativo e, para quem não é `admin` ou `gestor`, a filial. Não distingue as ações de cada papel.
- Após as migrations 001–045, essas são as **únicas quatro tabelas** do schema `public` legíveis por `authenticated`. A 047 alinha a 040 às demais.
- `rg` não encontrou nenhuma referência às quatro tabelas em `apps/` ou `packages/`, nem uso de `.from()` do cliente Supabase no front. O front usa esse cliente só para autenticação.
- O backend lê as tabelas em `BookingDepositRepository.js`, `Onda05Repository.js`, `BusinessSaasService.js` e `PublicBookingService.js`. O cliente Supabase usa a chave de servidor (`backend/src/db/supabaseClient.js:20`) e as transações usam `DATABASE_URL`. Nenhum trecho de `backend/src` troca o papel para `authenticated`.
- Nenhuma função, view ou policy de outra tabela cita as quatro tabelas no banco local.

Inferências, não testadas:

- A exposição pelo PostgREST decorre do grant e da policy. O ensaio usou `SET ROLE authenticated` com a claim `sub`, não uma requisição HTTP.
- O papel de `DATABASE_URL` em produção é DESCONHECIDO. Se não for o dono das tabelas nem `service_role`, conferir seus grants antes da promoção.
- Não se sabe se houve leitura indevida em produção, nem quantas linhas estão expostas. A pré-checagem conta as linhas.

### Índices

| Consulta | Origem | Filtro |
|---|---|---|
| `contarDesde` | `SupabaseRepository.js:75`; `PublicBookingService.js:690,766` | empresa, `tipo='origem_link_publico'`, `created_at >=` meia-noite do salão |
| `eventosAgendaDesde` | `SupabaseRepository.js:348`; `GET /agenda/online-novos` (`routes/index.js:1105`), consultado a cada 60 s | empresa, tipo, `created_at >=`, ordem decrescente, limite 100 |
| `resumoDoDia` | `routes/financeiroOps.js:145` | empresa e `data` |
| Caixa por período | `routes/caixa.js:114` | empresa e intervalo de `data` |

Hoje só há `(empresa_id, agendamento_id)` em eventos e o parcial `(empresa_id, comando_id)` em caixa, ambos da 033. Nenhum atende a `tipo` com `created_at`, nem a `data`.

## 3. SQL proposto

### Up

<!-- up-047 -->
```sql
begin;
set local lock_timeout = '5s';

-- 1. Leitura direta: o cliente autenticado passa a depender só da API.
--    As policies escopo_de_leitura_040 permanecem e ficam inertes sem o grant.
revoke select on public.no_show_governance_policies, public.appointment_deposits_ledger,
  public.client_b2c_subscriptions, public.no_show_attendance_events from authenticated;

-- Falha fechada: um REVOKE pode não ter efeito se o privilégio vier de outra origem (PUBLIC, papel herdado, outro concedente).
do $$
declare tabela text;
begin
  foreach tabela in array array['no_show_governance_policies','appointment_deposits_ledger',
    'client_b2c_subscriptions','no_show_attendance_events'] loop
    if has_any_column_privilege('authenticated','public.'||tabela,'select')
      or has_any_column_privilege('anon','public.'||tabela,'select') then
      raise exception '047: leitura direta ainda permitida em %',tabela;
    end if;
    if not has_table_privilege('service_role','public.'||tabela,'select')
      or not has_table_privilege('service_role','public.'||tabela,'insert') then
      raise exception '047: service_role sem acesso a %',tabela;
    end if;
  end loop;
end $$;

-- 2. contarDesde (teto diário do link público) e eventosAgendaDesde (novos agendamentos online).
create index ix_agendamento_eventos_empresa_tipo_criado
  on public.agendamento_eventos (empresa_id, tipo, created_at desc);

-- 3. Caixa do dia e caixa por período.
create index ix_caixa_movimentos_empresa_data
  on public.caixa_movimentos (empresa_id, data);

commit;
```

### Down

<!-- down-047 -->
```sql
begin;
set local lock_timeout = '5s';

drop index public.ix_caixa_movimentos_empresa_data;
drop index public.ix_agendamento_eventos_empresa_tipo_criado;

-- Restaura exatamente o grant da 040 para authenticated. As policies nunca saíram.
grant select on public.no_show_governance_policies, public.appointment_deposits_ledger,
  public.client_b2c_subscriptions, public.no_show_attendance_events to authenticated;

commit;
```

SHA-256 do conteúdo entre as cercas, com LF final:

- `up-047`: `2c496f06cc09317f7a7d6f15e2d4940d7eb6554a8d64c1004708ca5c85e47bd0`
- `down-047`: `72fd49006d62850d10dccc524885154d73fc8b10117b3fba25fa98efbdb5309b`
- `precheck-047`: `6060fdb0e0a31e82cce22d2b6b29862088513346d40c11c6897c2ce35822673a`

### `CREATE INDEX` com ou sem `CONCURRENTLY`

- **Sem `CONCURRENTLY` (recomendado agora):** roda na transação e reverte por inteiro em caso de erro. Bloqueia escritas em cada tabela até o `COMMIT`; leituras continuam. A trava em `agendamento_eventos` também vale enquanto o segundo índice é criado.
- **Com `CONCURRENTLY`:** não bloqueia escritas, mas não roda em bloco de transação. Exigiria separar a parte 1, e uma falha pode deixar um índice inválido para remoção manual.

O único volume de produção conhecido é o de 20/12: 52 comandas. O de eventos e movimentos é DESCONHECIDO, mas provavelmente da mesma ordem. Com 3.000 eventos e 1.000 movimentos, os dois índices levaram cerca de 5 ms; com 800 mil e 200 mil, cerca de 1 s. Recomendação: usar a forma simples e reavaliar se a pré-checagem mostrar mais de 1 milhão de linhas em alguma das tabelas.

`lock_timeout` limita a **espera** pela trava, não a duração da criação do índice.

## 4. Resultados medidos (PG16 local)

O SQL foi extraído dos blocos deste Markdown. Base: shim e migrations 001–045 (a 036 não existe no repositório).

### Acesso

Fixtures por tabela: 7 linhas na filial do profissional e 3 em outra filial da mesma empresa.

| Sessão | Antes | Depois da up | Depois da down |
|---|---|---|---|
| `profissional`, empresa 1, filial U1 | lê 7 em cada uma das 4 | `permission denied` nas 4 | igual a antes |
| `gestor`, empresa 2 | lê 0 nas 4 | `permission denied` nas 4 | igual a antes |
| `service_role` | lê 10 e insere nas 4; atualiza 2 | igual a antes | igual a antes |

As duas tabelas com `UPDATE` são políticas e assinaturas, como na 040. O teste de escrita desligou FKs e triggers na sessão, pois avalia privilégios e não regras de negócio.

### Planos

Dez empresas, 800 mil eventos e 200 mil movimentos em 730 dias; segunda execução, com cache quente. Os tempos são de uma amostra. Páginas lidas são o melhor comparativo.

| Consulta | Antes | Depois |
|---|---|---|
| `contarDesde` | 40,0 ms · 10.601 páginas · índice da 033 e filtro de 80 mil linhas | 0,05 ms · 4 páginas · Index Only Scan no índice novo |
| `eventosAgendaDesde`, 24 h | 27,7 ms · 10.604 páginas | 0,12 ms · 17 páginas · Bitmap no índice novo e ordenação de 11 linhas |
| Caixa do dia | 11,5 ms · 2.273 páginas · Seq Scan paralelo | 0,13 ms · 31 páginas · Bitmap no índice novo |
| Caixa de 31 dias | 10,6 ms · 2.273 páginas · Seq Scan paralelo | 0,45 ms · 130 páginas · Bitmap no índice novo |

Com 3.000 eventos e 1.000 movimentos, os índices novos também foram escolhidos. As quatro consultas já levavam menos de 0,3 ms antes.

Tamanho no volume grande: 40 MB no índice de eventos (tabela de 78 MB) e 1,6 MB no de caixa (tabela de 18 MB).

### Ciclo e gates

| Prova | Resultado | Exit |
|---|---|---|
| up → down → up | sem erro | 0, 0, 0 |
| Grants e índices após a down | conjunto idêntico ao da 045 | 0 (`diff`) |
| up com uma escrita aberta em `caixa_movimentos` | aborta após 5 s; grants e índices intactos | 3, esperado |
| `supabase/tests/run.sh` com a 047 e o `gate_040.sql` **atual** | falha na linha 93, `permission denied` | 3, esperado |
| `supabase/tests/run.sh` com a 047 e o `gate_040.sql` **ajustado** (seção 5) | gates, concorrência, rollback completo e reaplicação | 0 |
| `gate_040.sql` ajustado **sem** a 047 (controle negativo) | falha: `authenticated ainda lê` | falha esperada |
| Pré-checagem, antes e depois da up | executa sem erro | 0 |

O runner rodou em cópia temporária de `supabase/`. Nenhum arquivo do repositório foi alterado além deste.

Também executados na árvore local: `check_migrations.sh` (exit 0) e `node --test tests/schema-tabelas.test.mjs tests/test-inventory.test.mjs` (exit 0).

Não executado: PostgreSQL 17, PostgREST por HTTP, suíte do backend, E2E e qualquer consulta à produção.

## 5. Teste que precisa mudar na promoção

`supabase/tests/gate_040.sql:90–101` lê `no_show_governance_policies` como `authenticated`, então depende do grant e quebra com a 047. Substituir a única linha `set local role authenticated;` pelo bloco abaixo. Ele prova a recusa nas quatro tabelas e mantém a prova de isolamento da RLS com um grant desfeito pelo `rollback` do gate.

```sql
set local role authenticated;
do $$
declare tabela text;
begin
  -- 047: a API é a única via de leitura.
  foreach tabela in array array['no_show_governance_policies','appointment_deposits_ledger',
    'client_b2c_subscriptions','no_show_attendance_events'] loop
    begin
      execute format('select 1 from public.%I limit 1',tabela);
      raise exception 'authenticated ainda lê %',tabela;
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
-- As policies seguem corretas caso o grant volte (down da 047). Grant só nesta transação.
reset role;
grant select on public.no_show_governance_policies to authenticated;
set local role authenticated;
```

Criar também `gate_047.sql` para conferir os dois índices (existentes e válidos), os grants de `service_role` e a permanência das quatro policies. Esse gate ainda não foi escrito.

## 6. Riscos

| Risco | Tratamento |
|---|---|
| Consumidor externo lê as tabelas com token de usuário | Nenhum no repositório. O Owner deve confirmar integrações e relatórios externos |
| `REVOKE` sem efeito porque o grant veio de outro concedente ou de `PUBLIC` | A up confere o privilégio efetivo e aborta. A pré-checagem mostra o concedente |
| Escritas de agenda e caixa esperam a criação dos índices | Aplicar fora do pico. A transação aborta se esperar mais de 5 s por uma trava |
| Merge aplica com a trava ocupada e a migration falha | Aborto integral. Conferir o histórico de migrations antes de tentar de novo |
| Custo de escrita e espaço dos índices | Um índice a mais por inserção em cada tabela. Custo de inserção não medido |
| Uma migration futura restaura o grant | O gate ajustado falha no CI |
| Número 047 reservado antes para Pacotes flexíveis (M30) | Resolvido em 22/12/2026: o Owner manteve a 047 nesta proposta e Pacotes passa a 048 |

## 7. Rollback

Executar o bloco `down-047` com autorização própria. Ele não altera dados, mas **reabre a leitura direta**. Se o problema for só um índice, remover apenas esse índice por nova migration e manter a revogação.

Sem deploy associado: a API não muda e funciona antes e depois da 047.

## 8. Pré-checagem de produção

Somente leitura, sem PII: retorna contagens, grants e definições de índices. Exige autorização expressa do Owner. Executar o bloco inteiro.

<!-- precheck-047 -->
```sql
begin read only;
set local statement_timeout = '15s';

select current_setting('server_version') as versao, now() as instante;

-- Privilégios atuais nas quatro tabelas. Esperado antes: authenticated=SELECT.
select c.relname as tabela, r.rolname as papel, c.relrowsecurity as rls,
       has_table_privilege(r.oid,c.oid,'select') as pode_ler,
       has_table_privilege(r.oid,c.oid,'insert') as pode_inserir,
       has_table_privilege(r.oid,c.oid,'update') as pode_atualizar
from pg_class c cross join pg_roles r
where c.oid in ('public.no_show_governance_policies'::regclass,'public.appointment_deposits_ledger'::regclass,
                'public.client_b2c_subscriptions'::regclass,'public.no_show_attendance_events'::regclass)
  and r.rolname in ('anon','authenticated','service_role')
order by 1,2;

-- Origem do grant (concedente, PUBLIC ou papel). O REVOKE só alcança o que o executor concedeu.
select c.relname as tabela, coalesce(nullif(a.grantee,0)::regrole::text,'PUBLIC') as papel,
       a.grantor::regrole::text as concedente, string_agg(a.privilege_type,',' order by a.privilege_type) as privilegios
from pg_class c cross join lateral aclexplode(c.relacl) a
where c.oid in ('public.no_show_governance_policies'::regclass,'public.appointment_deposits_ledger'::regclass,
                'public.client_b2c_subscriptions'::regclass,'public.no_show_attendance_events'::regclass)
group by 1,2,3 order by 1,2;

-- Somente contagens: exposição atual e volume que define a duração dos índices.
select (select count(*) from public.no_show_governance_policies) as politicas,
       (select count(*) from public.appointment_deposits_ledger) as sinais,
       (select count(*) from public.client_b2c_subscriptions) as assinaturas_b2c,
       (select count(*) from public.no_show_attendance_events) as presencas,
       (select count(*) from public.agendamento_eventos) as eventos_agenda,
       (select count(*) from public.caixa_movimentos) as movimentos_caixa,
       pg_size_pretty(pg_relation_size('public.agendamento_eventos')) as tam_eventos,
       pg_size_pretty(pg_relation_size('public.caixa_movimentos')) as tam_caixa;

-- Índices já existentes. Esperado: nenhum com os nomes da 047 nem com as mesmas colunas.
select tablename, indexname, indexdef from pg_indexes
where schemaname='public' and tablename in ('agendamento_eventos','caixa_movimentos') order by 1,2;

-- Funções e views do schema public que citam as tabelas (dependência indireta). Esperado: zero.
select (select count(*) from pg_proc where pronamespace='public'::regnamespace
          and prosrc ~ 'no_show_governance_policies|appointment_deposits_ledger|client_b2c_subscriptions|no_show_attendance_events') as funcoes,
       (select count(*) from pg_views where schemaname='public'
          and definition ~ 'no_show_governance_policies|appointment_deposits_ledger|client_b2c_subscriptions|no_show_attendance_events') as views;

rollback;
```

Interromper a promoção se:

- `anon` ou `PUBLIC` aparecer com leitura;
- o concedente do grant de `authenticated` não for o papel que aplica as migrations;
- houver função ou view dependente;
- já existir índice com as mesmas colunas ou nomes;
- `agendamento_eventos` ou `caixa_movimentos` passar de 1 milhão de linhas.

## 9. Critérios de aceite

- [ ] `authenticated` recebe `permission denied` nas quatro tabelas, em PG16 e PG17.
- [ ] `service_role` mantém exatamente os grants da 040.
- [ ] As quatro policies `escopo_de_leitura_040` permanecem.
- [ ] As quatro consultas usam os índices novos no volume de ensaio.
- [ ] `run.sh` passa com rollback completo e reaplicação.
- [ ] `gate_040.sql` ajustado falha sem a 047.
- [ ] Fluxos de sinal, no-show e assinatura B2C passam nos testes do backend.
- [ ] Após a aplicação, a pré-checagem mostra `pode_ler = f` para `authenticated` e os dois índices.

## Promoção a PR rascunho (2026-12-23)

- Autorização do Owner registrada na D-143, restrita ao PR. Merge e SQL remoto seguem sem autorização.
- `supabase/migrations/047_leitura_direta_e_indices.sql` e `supabase/rollback/047_down.sql` são cópia exata dos blocos acima (mesmos SHA-256).
- `gate_040.sql` ajustado conforme a seção 5 e `gate_047.sql` criado.
- PG16 descartável, 001–047: `supabase/tests/run.sh` com rollback completo e reaplicação, exit 0.
- Controles negativos do `gate_047.sql`: leitura em qualquer tabela do `public`, grant de coluna, policy aberta, policy extra, `delete` para `service_role` e índice removido. Todos reprovados.
- Red Team local: nenhum P0/P1. Três lacunas P2 do gate, corrigidas. Nenhuma mudança no SQL.
- Pendente: prova da 046 com comanda real, pré-checagem (seção 8) imediatamente antes do merge e liberação do Owner. A pré-checagem não cobre o papel do `DATABASE_URL`, o Realtime nem integrações externas: conferir à parte.
- Operação: como nas 041–046, o `commit` explícito encerra a transação antes do registro no histórico do Supabase. Se o aplicador falhar nesse intervalo, conferir os objetos antes de reaplicar.

## 10. O que falta para promover

1. ~~Conflito de número com Pacotes (M30)~~: resolvido pelo Owner em 22/12/2026; Pacotes passa a 048.
2. Merge e confirmação da **046** em produção antes da 047. Depois, repetir as provas sobre 001–046, pois este ensaio usou 001–045.
3. Decisão em `docs/DECISIONS.md`. D-142 é a última na árvore local, então a proposta é **D-143**; conferir contra a `main` na hora.
4. Autorização do Owner para abrir o PR da migration e, em separado, para o merge.
5. No mesmo PR: `supabase/migrations/047_<nome>.sql`, `supabase/rollback/047_down.sql`, `supabase/migrations.lock` com os dois hashes e a decisão, `gate_040.sql` ajustado e `gate_047.sql`.
6. Provas em PG17, testes do backend e Red Team.
7. Pré-checagem autorizada em produção imediatamente antes do merge.

## 11. Texto proposto da D-143

> ## D-143 — 047: fim da leitura direta das tabelas da 040 e índices de agenda e caixa
>
> - **Status** — PROPOSTA. Depende de aprovação do Platform Owner.
> - **Decisão** — Revogar `SELECT` de `authenticated` em `no_show_governance_policies`, `appointment_deposits_ledger`, `client_b2c_subscriptions` e `no_show_attendance_events`. A API passa a ser a única via de leitura, com o RBAC do backend. Policies e grants de `service_role` permanecem.
> - **Índices** — Criar `agendamento_eventos (empresa_id, tipo, created_at desc)` e `caixa_movimentos (empresa_id, data)`, sem `CONCURRENTLY`, na mesma transação e com `lock_timeout` de 5 s.
> - **Motivo** — O grant da 040 permite que qualquer vínculo ativo na filial, inclusive `profissional`, leia assinaturas e sinais de clientes sem verificação da ação.
> - **Escopo autorizado** — Abrir o PR com migration 047, rollback, lock, `gate_040.sql` ajustado e `gate_047.sql`. Não autoriza merge nem SQL remoto.
> - **Produção** — Pela D-010, o merge na `main` aplica a 047 e exige liberação própria, após a 046 confirmada em produção e a pré-checagem somente leitura.
> - **Rollback** — `047_down.sql` remove os índices e restaura o grant da 040, reabrindo a leitura direta. Exige autorização.
> - **Fonte técnica** — `docs/planning/LEITURA_DIRETA_E_INDICES_047_DRAFT.md`, com os hashes dos blocos. Divergência exige nova revisão.
> - **Imutabilidade** — Migrations e rollbacks já publicados permanecem inalterados.
