# Guarda do fechamento de caixa — efetivar ou cancelar (DRAFT ONLY)

**Não autoriza migration, merge, SQL remoto nem liberação do #235.** Base: `main@9251c38`. Autorização: D-145, só para este PR rascunho.

## Por que não é uma migration numerada
- `047` está no PR #232; `048` e `049` estão reservadas em `MIGRACOES_PENDENTES.md`. Um arquivo `050` aplicado antes deixaria as três fora de ordem no histórico do Supabase.
- `supabase/migrations.lock` significa autorização, e aqui só a preparação foi autorizada.
- O número e o lock saem na promoção, com decisão própria.

## Problema
Um fechamento enviado sem justificativa pode ficar sem resposta e depois ser recusado por falta dela. Consulta negativa e tempo não provam que o primeiro envio não gravará. Sem prova, o app (#235) prende os fechamentos daquele dia para a pessoa naquele aparelho.

## Contrato
| Estado | Registro | Significado |
|---|---|---|
| PENDENTE | sem linha | o servidor ainda não decidiu; não é falha |
| EFETIVADA | linha imutável | há fechamento gravado; cancelar não muda nada |
| CANCELADA | linha imutável | nenhum envio com essa chave gravará, em qualquer versão do backend |

- **Um só desfecho:** a chave primária (empresa, operação, chave) decide. Quem chega depois espera o commit do outro.
- **Todos os escritores:** o gatilho está no banco e cobre o insert direto de instâncias e PWAs antigas. Nenhuma RPC grava nessa tabela.
- **Cancelar:** `caixa_fechamento_cancelar`, só `service_role`. Exige vínculo ativo, mesmo ator, empresa, dia, valores e texto. Nulo, vazio e só espaços são a mesma ausência de justificativa; o texto é aparado como no `trim()` do backend e o miolo não muda.
- **D-099:** a resposta traz só o estado, nunca o esperado nem a diferença.
- **D-013:** nenhum fechamento é criado, alterado ou estornado. O registro não é lançamento financeiro e guarda o hash do texto, não o texto.

## Aplicação e reversão
- Tabela, gatilho, carga histórica e RPC entram na mesma transação: se a RPC existe, a guarda existe. Sem ela, o cancelamento falha fechado (`PGRST202`).
- `lock_timeout` de 5 s. O UP espera fechamentos em curso, confere a carga linha a linha e aborta inteiro se divergir. Aplicar fora do horário de fechamento.
- Voltar só o backend mantém a guarda. O DOWN recusa se houver cancelamento gravado ou se o caixa por período estiver aplicado: em composição, reverta primeiro o período (somente se vazio). Nunca apague cancelamentos para reverter. A trava compartilhada por chave impede registrar um cancelamento sobre uma contagem de fechamento já registrada.

## O que falta para promover
1. Autorização, número, lock e gate SQL definitivos.
2. Rota no backend, depois do #235: `POST /caixa/fechamentos/tentativa/cancelar`, `authorize('caixa:fechar')`, empresa e ator de `req.auth`, texto normalizado como no POST. Tradução de `INTENCAO_CANCELADA`: hoje vira 422 sem gravar, mas o app não a reconhece como desfecho.
3. Paridade do `memoryBackend`, `doctor.js`, tela e E2E do cancelamento.
4. Backup e restauração devem levar `caixa_intencoes` junto: restaurar só os fechamentos perderia os cancelamentos.
5. Pré-checagem somente leitura em produção.

## Prova
`TEST_DB=<banco com 001–046> node supabase/tests/prova_guarda_caixa_draft.mjs` extrai os blocos abaixo e roda em clones descartáveis: 29 verificações e 9 controles negativos. `supabase/tests/run.sh` a executa.

<!-- up -->
```sql
begin;
set local lock_timeout = '5s';
-- Espera os fechamentos em curso e barra novos até o commit: nada escapa entre a guarda e a carga.
lock table public.caixa_fechamentos in share row exclusive mode;

create table public.caixa_intencoes (
  empresa_id uuid not null references public.empresas(id) on delete restrict,
  operacao text not null check (operacao = 'fechamento'),
  chave text not null check (char_length(chave) between 1 and 200),
  estado text not null check (estado in ('EFETIVADA', 'CANCELADA')),
  actor_id uuid not null references public.app_users(id),
  competencia date not null,
  contado_centavos int not null check (contado_centavos >= 0),
  fundo_centavos int not null check (fundo_centavos >= 0),
  pedido_hash text not null check (pedido_hash ~ '^[0-9a-f]{64}
```

<!-- down -->
```sql
begin;
set local lock_timeout = '5s';
lock table public.caixa_fechamentos, public.caixa_intencoes in access exclusive mode;
do $
begin
  if pg_catalog.to_regclass('public.caixa_periodos') is not null then
    raise exception 'DOWN_RECUSADO: reverta primeiro o caixa por periodo' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.caixa_intencoes where estado = 'CANCELADA') then
    raise exception 'DOWN_RECUSADO: há cancelamentos gravados; a guarda precisa continuar' using errcode = 'P0001';
  end if;
end $;
drop function public.caixa_fechamento_cancelar(uuid, uuid, text, date, int, int, text);
drop trigger trg_caixa_fechamento_efetivar on public.caixa_fechamentos;
drop function public.caixa_fechamento_efetivar();
drop table public.caixa_intencoes;
drop function public.caixa_pedido_hash(date, int, int, text);
commit;
```
),
  created_at timestamptz not null default now(),
  primary key (empresa_id, operacao, chave)
);
comment on table public.caixa_intencoes is 'Desfecho único e imutável de cada tentativa de fechamento de caixa. Não é lançamento financeiro.';
create trigger trg_ledger_imutavel before update or delete on public.caixa_intencoes
  for each row execute function public.ledger_imutavel();
create trigger trg_ledger_imutavel_truncate before truncate on public.caixa_intencoes
  for each statement execute function public.ledger_imutavel();
alter table public.caixa_intencoes enable row level security;
revoke all on table public.caixa_intencoes from public, anon, authenticated, service_role;
grant select on table public.caixa_intencoes to service_role;

-- Nulo, vazio e só espaços são a mesma ausência de justificativa. O texto não é guardado aqui, só o hash.
-- Retira das pontas os mesmos 25 caracteres do trim() do backend. Sempre por código: E'\v' vira a letra v até o PG16.
create function public.caixa_pedido_hash(p_data date, p_contado int, p_fundo int, p_observacao text)
returns text language sql stable set search_path = '' as $
  select encode(sha256(convert_to(jsonb_build_array('caixa-fechamento:v1', to_char(p_data, 'YYYY-MM-DD'), p_contado, p_fundo,
    nullif(btrim(p_observacao, E'\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'), ''))::text, 'UTF8')), 'hex')
$;

-- No banco, para valer também para o insert direto de instâncias e clientes antigos.
create function public.caixa_fechamento_efetivar()
returns trigger language plpgsql security definer set search_path = '' as $
declare v_estado text;
begin
  insert into public.caixa_intencoes (empresa_id, operacao, chave, estado, actor_id, competencia, contado_centavos, fundo_centavos, pedido_hash)
  values (new.empresa_id, 'fechamento', new.idempotency_key, 'EFETIVADA', new.actor_id, new.data, new.contado_dinheiro_centavos, new.fundo_troco_centavos,
    public.caixa_pedido_hash(new.data, new.contado_dinheiro_centavos, new.fundo_troco_centavos, new.observacao))
  on conflict (empresa_id, operacao, chave) do nothing;
  select i.estado into strict v_estado from public.caixa_intencoes i
    where i.empresa_id = new.empresa_id and i.operacao = 'fechamento' and i.chave = new.idempotency_key;
  if v_estado = 'CANCELADA' then
    raise exception 'INTENCAO_CANCELADA' using errcode = 'P0001';
  end if;
  return new; -- chave já efetivada segue para ux_caixa_fechamentos_idem (23505), como hoje
end $;
create trigger trg_caixa_fechamento_efetivar before insert on public.caixa_fechamentos
  for each row execute function public.caixa_fechamento_efetivar();

insert into public.caixa_intencoes (empresa_id, operacao, chave, estado, actor_id, competencia, contado_centavos, fundo_centavos, pedido_hash, created_at)
select f.empresa_id, 'fechamento', f.idempotency_key, 'EFETIVADA', f.actor_id, f.data, f.contado_dinheiro_centavos, f.fundo_troco_centavos,
  public.caixa_pedido_hash(f.data, f.contado_dinheiro_centavos, f.fundo_troco_centavos, f.observacao), f.created_at
from public.caixa_fechamentos f;

do $
begin
  if exists (
    select 1 from public.caixa_fechamentos f
    full join public.caixa_intencoes i on i.empresa_id = f.empresa_id and i.chave = f.idempotency_key
    where f.id is null or i.chave is null or i.estado <> 'EFETIVADA' or i.actor_id <> f.actor_id
      or i.pedido_hash <> public.caixa_pedido_hash(f.data, f.contado_dinheiro_centavos, f.fundo_troco_centavos, f.observacao)
  ) then
    raise exception 'CARGA_HISTORICA_DIVERGENTE' using errcode = 'P0001';
  end if;
end $;

-- Devolve só o desfecho; nunca o esperado nem a diferença (D-099). caixa:fechar é conferido pelo backend.
create function public.caixa_fechamento_cancelar(
  p_empresa_id uuid, p_actor_id uuid, p_chave text, p_data date, p_contado int, p_fundo int, p_observacao text
) returns text language plpgsql security definer set search_path = '' as $
declare
  v public.caixa_intencoes;
  v_hash text := public.caixa_pedido_hash(p_data, p_contado, p_fundo, p_observacao);
begin
  if not exists (select 1 from public.empresa_memberships m where m.empresa_id = p_empresa_id and m.user_id = p_actor_id and m.status = 'ativo') then
    raise exception 'ATOR_SEM_VINCULO' using errcode = 'P0001';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('caixa-intencao:' || p_empresa_id || ':' || p_chave, 0));
  if pg_catalog.to_regclass('public.caixa_contagens') is not null then
    if exists (select 1 from public.caixa_contagens c where c.empresa_id = p_empresa_id and c.chave = p_chave and c.tipo = 'fechamento') then
      raise exception 'INTENCAO_PERIODO' using errcode = 'P0001';
    end if;
  end if;
  insert into public.caixa_intencoes (empresa_id, operacao, chave, estado, actor_id, competencia, contado_centavos, fundo_centavos, pedido_hash)
  values (p_empresa_id, 'fechamento', p_chave, 'CANCELADA', p_actor_id, p_data, p_contado, p_fundo, v_hash)
  on conflict (empresa_id, operacao, chave) do nothing;
  select i.* into strict v from public.caixa_intencoes i
    where i.empresa_id = p_empresa_id and i.operacao = 'fechamento' and i.chave = p_chave;
  if v.actor_id <> p_actor_id or v.pedido_hash <> v_hash then
    raise exception 'INTENCAO_DIVERGENTE' using errcode = 'P0001';
  end if;
  return v.estado;
end $;
revoke all on function public.caixa_pedido_hash(date, int, int, text), public.caixa_fechamento_efetivar(),
  public.caixa_fechamento_cancelar(uuid, uuid, text, date, int, int, text) from public, anon, authenticated, service_role;
grant execute on function public.caixa_fechamento_cancelar(uuid, uuid, text, date, int, int, text) to service_role;
commit;
```

<!-- down -->
```sql
begin;
set local lock_timeout = '5s';
lock table public.caixa_fechamentos, public.caixa_intencoes in access exclusive mode;
do $$
begin
  if exists (select 1 from public.caixa_intencoes where estado = 'CANCELADA') then
    raise exception 'DOWN_RECUSADO: há cancelamentos gravados; a guarda precisa continuar' using errcode = 'P0001';
  end if;
end $$;
drop function public.caixa_fechamento_cancelar(uuid, uuid, text, date, int, int, text);
drop trigger trg_caixa_fechamento_efetivar on public.caixa_fechamentos;
drop function public.caixa_fechamento_efetivar();
drop table public.caixa_intencoes;
drop function public.caixa_pedido_hash(date, int, int, text);
commit;
```
