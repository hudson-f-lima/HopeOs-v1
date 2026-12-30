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
  pedido_hash text not null check (pedido_hash ~ '^[0-9a-f]{64}$'),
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
returns text language sql stable set search_path = '' as $$
  select encode(sha256(convert_to(jsonb_build_array('caixa-fechamento:v1', to_char(p_data, 'YYYY-MM-DD'), p_contado, p_fundo,
    nullif(btrim(p_observacao, E'\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'), ''))::text, 'UTF8')), 'hex')
$$;

-- No banco, para valer também para o insert direto de instâncias e clientes antigos.
create function public.caixa_fechamento_efetivar()
returns trigger language plpgsql security definer set search_path = '' as $$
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
end $$;
create trigger trg_caixa_fechamento_efetivar before insert on public.caixa_fechamentos
  for each row execute function public.caixa_fechamento_efetivar();

insert into public.caixa_intencoes (empresa_id, operacao, chave, estado, actor_id, competencia, contado_centavos, fundo_centavos, pedido_hash, created_at)
select f.empresa_id, 'fechamento', f.idempotency_key, 'EFETIVADA', f.actor_id, f.data, f.contado_dinheiro_centavos, f.fundo_troco_centavos,
  public.caixa_pedido_hash(f.data, f.contado_dinheiro_centavos, f.fundo_troco_centavos, f.observacao), f.created_at
from public.caixa_fechamentos f;

do $$
begin
  if exists (
    select 1 from public.caixa_fechamentos f
    full join public.caixa_intencoes i on i.empresa_id = f.empresa_id and i.chave = f.idempotency_key
    where f.id is null or i.chave is null or i.estado <> 'EFETIVADA' or i.actor_id <> f.actor_id
      or i.pedido_hash <> public.caixa_pedido_hash(f.data, f.contado_dinheiro_centavos, f.fundo_troco_centavos, f.observacao)
  ) then
    raise exception 'CARGA_HISTORICA_DIVERGENTE' using errcode = 'P0001';
  end if;
end $$;

-- Devolve só o desfecho; nunca o esperado nem a diferença (D-099). caixa:fechar é conferido pelo backend.
create function public.caixa_fechamento_cancelar(
  p_empresa_id uuid, p_actor_id uuid, p_chave text, p_data date, p_contado int, p_fundo int, p_observacao text
) returns text language plpgsql security definer set search_path = '' as $$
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
end $$;
revoke all on function public.caixa_pedido_hash(date, int, int, text), public.caixa_fechamento_efetivar(),
  public.caixa_fechamento_cancelar(uuid, uuid, text, date, int, int, text) from public, anon, authenticated, service_role;
grant execute on function public.caixa_fechamento_cancelar(uuid, uuid, text, date, int, int, text) to service_role;
commit;
