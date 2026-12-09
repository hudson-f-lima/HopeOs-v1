-- 044 (D-131) — auditoria da carteira e recebimentos avulsos no caixa.
-- Aprovada pelo Platform Owner em 2026-12-09 (decisões 1–4 do desenho docs/planning/CARTEIRA_044_AUDITORIA_E_CAIXA_DRAFT.md).
-- A: autor e motivo no client_wallet_ledger, obrigatórios só para os tipos manuais; nada é reescrito.
-- B: caixa_recebimentos_carteira, append-only, por empresa/unidade e forma do cadastro; sem comanda (zero cota-parte).
begin;

-- A. Auditoria no ledger da carteira (retrocompatível; nenhum dado é reescrito).
alter table public.client_wallet_ledger
  add column created_by_user_id uuid null references public.app_users(id),
  add column reason text null,
  add constraint client_wallet_ledger_reason_044 check (reason is null or btrim(reason) <> ''),
  add constraint client_wallet_ledger_manual_auditado_044 check (
    tx_type not in ('manual_adjust', 'manual_credit_deposit', 'debt_settled_manual')
    or (created_by_user_id is not null and reason is not null)
  );

-- B. Recebimentos de carteira no caixa, fora da comanda.
create table public.caixa_recebimentos_carteira (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  unidade_id uuid not null,
  cliente_id uuid not null,
  data date not null,
  operation_type text not null check (operation_type in ('credit_deposit', 'debt_settlement')),
  forma_code text not null,
  amount_cents bigint not null check (amount_cents > 0),
  debt_settled_cents bigint not null default 0 check (debt_settled_cents >= 0),
  credit_added_cents bigint not null default 0 check (credit_added_cents >= 0),
  idempotency_key text not null unique check (btrim(idempotency_key) <> ''),
  created_by_user_id uuid not null references public.app_users(id),
  reason text not null check (btrim(reason) <> ''),
  created_at timestamptz not null default now(),
  check (debt_settled_cents + credit_added_cents = amount_cents),
  check ((operation_type = 'credit_deposit') = (debt_settled_cents = 0)),
  unique (empresa_id, unidade_id, cliente_id, id),
  foreign key (empresa_id, unidade_id) references public.unidades(empresa_id, id),
  foreign key (empresa_id, cliente_id) references public.clientes(empresa_id, id),
  foreign key (empresa_id, forma_code) references public.formas_pagamento(empresa_id, code)
);
create index caixa_receb_carteira_unidade_044 on public.caixa_recebimentos_carteira (empresa_id, unidade_id, created_at desc);
create index caixa_receb_carteira_cliente_044 on public.caixa_recebimentos_carteira (empresa_id, cliente_id, created_at desc);
create index caixa_receb_carteira_dia_044 on public.caixa_recebimentos_carteira (empresa_id, unidade_id, data);

-- Ligação ledger → recebimento, sempre do mesmo cliente na mesma unidade da mesma empresa.
alter table public.client_wallet_ledger
  add column cash_receipt_id uuid null,
  add constraint client_wallet_ledger_receipt_fk_044
    foreign key (empresa_id, unidade_id, cliente_id, cash_receipt_id)
    references public.caixa_recebimentos_carteira(empresa_id, unidade_id, cliente_id, id),
  add constraint client_wallet_ledger_receipt_tipo_044 check (
    cash_receipt_id is null or tx_type in ('manual_credit_deposit', 'debt_settled_manual')
  );
create index client_wallet_ledger_receipt_044 on public.client_wallet_ledger (cash_receipt_id) where cash_receipt_id is not null;

-- RLS e privilégios no padrão 038/041; append-only pelo trigger da 038.
alter table public.caixa_recebimentos_carteira enable row level security;
revoke all on public.caixa_recebimentos_carteira from public, anon, authenticated, service_role;
create policy escopo_de_leitura on public.caixa_recebimentos_carteira
  for select to authenticated using (public.flow_escopo_permitido_038(empresa_id, unidade_id));
grant select, insert on public.caixa_recebimentos_carteira to service_role;
create trigger historico_imutavel
  before update or delete or truncate on public.caixa_recebimentos_carteira
  for each statement execute function public.flow_ledger_imutavel_038();

commit;
