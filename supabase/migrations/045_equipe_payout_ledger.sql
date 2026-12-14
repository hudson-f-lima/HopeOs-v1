-- D-140 — preparação estrutural M16. Não paga, não faz backfill nem ativa rotas.
-- Recusa históricos incompatíveis; nenhuma linha operacional é reescrita.
begin;

lock table public.cash_flow_ledger, public.professional_settlement_batches,
  public.professional_wallet_ledger in access exclusive mode;

do $$
begin
  if exists (select from public.professional_settlement_batches where status = 'paid') then
    raise exception '045: lote paid legado sem auditoria; reconciliar por procedimento autorizado antes de promover';
  end if;
  if exists (
    select from public.professional_settlement_batches a
    join public.professional_settlement_batches b
      on a.id < b.id and a.empresa_id = b.empresa_id and a.unidade_id = b.unidade_id
      and a.professional_id = b.professional_id
      and a.period_start <= b.period_end and b.period_start <= a.period_end
  ) then
    raise exception '045: lotes ativos sobrepostos; revisar sem apagar histórico antes de promover';
  end if;
end $$;

alter table public.professional_settlement_batches
  drop constraint professional_settlement_batches_status_check,
  add constraint professional_settlement_batches_status_check
    check (status in ('draft', 'approved', 'paid', 'reversed')),
  add column paid_at timestamptz,
  add column paid_by_user_id uuid,
  add column cash_flow_entry_id uuid,
  add constraint settlement_batch_scope_045 unique (empresa_id, unidade_id, professional_id, id),
  add constraint settlement_batch_payment_metadata_045 check (
    (status in ('paid', 'reversed') and paid_at is not null
      and paid_by_user_id is not null and cash_flow_entry_id is not null)
    or (status in ('draft', 'approved') and paid_at is null
      and paid_by_user_id is null and cash_flow_entry_id is null)),
  add constraint settlement_batch_paid_by_045 foreign key (empresa_id, paid_by_user_id)
    references public.empresa_memberships(empresa_id, user_id),
  add constraint settlement_batch_cash_once_045 unique (cash_flow_entry_id);

alter table public.cash_flow_ledger
  add constraint cash_flow_scope_045 unique (empresa_id, unidade_id, id);
alter table public.professional_settlement_batches
  add constraint settlement_batch_cash_scope_045 foreign key (empresa_id, unidade_id, cash_flow_entry_id)
    references public.cash_flow_ledger(empresa_id, unidade_id, id);

create unique index uq_active_settlement_batch_period
  on public.professional_settlement_batches(empresa_id, unidade_id, professional_id, period_start, period_end)
  where status <> 'reversed';
-- btree_gist já pertence à 042. Datas inclusivas: até um dia comum é sobreposição.
alter table public.professional_settlement_batches
  add constraint excl_active_settlement_batch_period_045 exclude using gist (
    empresa_id with =, unidade_id with =, professional_id with =,
    daterange(period_start, period_end, '[]') with &&
  ) where (status <> 'reversed');

alter table public.professional_wallet_ledger
  drop constraint professional_wallet_ledger_tax_classification_check,
  add constraint professional_wallet_ledger_tax_classification_check check (tax_classification in (
    'partner_quota', 'tip_exempt', 'indemnity_no_show', 'advance_offset', 'bonus',
    'payout', 'payout_reversal', 'opening_balance', 'tip_reversal')),
  add column settlement_batch_id uuid,
  add constraint professional_wallet_batch_scope_045
    foreign key (empresa_id, unidade_id, professional_id, settlement_batch_id)
    references public.professional_settlement_batches(empresa_id, unidade_id, professional_id, id),
  add constraint professional_wallet_payment_shape_045 check (
    (tax_classification = 'payout' and net_cents < 0 and settlement_batch_id is not null and reference_ledger_id is null)
    or (tax_classification = 'payout_reversal' and net_cents > 0 and settlement_batch_id is not null and reference_ledger_id is not null)
    or (tax_classification = 'tip_reversal' and net_cents < 0 and reference_ledger_id is not null and settlement_batch_id is null)
    or (tax_classification not in ('payout', 'payout_reversal', 'tip_reversal') and settlement_batch_id is null));

create unique index uq_payout_per_batch on public.professional_wallet_ledger(settlement_batch_id)
  where tax_classification = 'payout';
create unique index uq_payout_reversal_per_entry on public.professional_wallet_ledger(reference_ledger_id)
  where tax_classification = 'payout_reversal';
-- Abertura é fotografia única do corte por conta (empresa/unidade/profissional): evita saldo duplicado.
create unique index uq_opening_balance_per_account
  on public.professional_wallet_ledger(empresa_id, unidade_id, professional_id)
  where tax_classification = 'opening_balance';

-- paid conserva snapshot e vínculo original de caixa; reversed é terminal.
-- Exceção única: nfse_reference pode ser preenchida uma vez (NULL -> valor) após paid,
-- pois a NFSe da cota-parte (Lei 13.352/2016) costuma ser emitida depois do pagamento.
create function public.settlement_batch_preservar_045() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if tg_op = 'DELETE' then
    if old.status in ('paid', 'reversed') then
      raise exception '045: lote liquidado imutável; use estorno compensatório';
    end if;
    return old;
  end if;
  if old.status = 'reversed' and new is distinct from old then
    raise exception '045: lote reversed é terminal';
  end if;
  if old.status = 'paid' and (
    new.status not in ('paid', 'reversed')
    or (to_jsonb(new) - 'status' - 'nfse_reference')
      is distinct from (to_jsonb(old) - 'status' - 'nfse_reference')
  ) then
    raise exception '045: snapshot de lote paid é imutável';
  end if;
  if old.status = 'paid' and new.nfse_reference is distinct from old.nfse_reference
    and (old.nfse_reference is not null or new.nfse_reference is null
      or btrim(new.nfse_reference) = '') then
    raise exception '045: nfse_reference de lote paid só aceita preenchimento único';
  end if;
  return new;
end $$;
revoke all on function public.settlement_batch_preservar_045() from public, anon, authenticated;
create trigger settlement_batch_preservar_045 before update or delete
  on public.professional_settlement_batches for each row
  execute function public.settlement_batch_preservar_045();
create trigger settlement_batch_sem_truncate_045 before truncate
  on public.professional_settlement_batches for each statement
  execute function public.flow_ledger_imutavel_038();

-- RLS/policies da 038/041 e privilégios dos demais papéis permanecem intactos.
grant update (paid_at, paid_by_user_id, cash_flow_entry_id)
  on public.professional_settlement_batches to service_role;
comment on column public.professional_wallet_ledger.settlement_batch_id is
  'D-140: vínculo estruturado e escopado de payout/reversal; source_id não substitui FK.';
comment on column public.professional_settlement_batches.cash_flow_entry_id is
  'Saída original 1:1 de caixa. Reversão exige nova entrada compensatória em serviço futuro.';
commit;
