-- Gate 041 (D-128) — fixtures revertidas ao final.
begin;

insert into public.empresas(id, nome) values
  ('50000000-0000-4000-8000-000000000001', 'Tenant Onda05 A'),
  ('50000000-0000-4000-8000-000000000002', 'Tenant Onda05 B');
insert into public.unidades(id, empresa_id, nome) values
  ('50000000-0000-4000-8000-000000000011', '50000000-0000-4000-8000-000000000001', 'UA1'),
  ('50000000-0000-4000-8000-000000000012', '50000000-0000-4000-8000-000000000001', 'UA2'),
  ('50000000-0000-4000-8000-000000000021', '50000000-0000-4000-8000-000000000002', 'UB1');
insert into auth.users(id, email) values
  ('50000000-0000-4000-8000-000000000040', 'gate041@example.invalid');
insert into public.empresa_memberships(id, empresa_id, user_id, role) values
  ('50000000-0000-4000-8000-000000000041', '50000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000040', 'recepcao');
insert into public.membership_units values
  ('50000000-0000-4000-8000-000000000041', '50000000-0000-4000-8000-000000000011');

do $$
declare
  e1 uuid := '50000000-0000-4000-8000-000000000001';
  e2 uuid := '50000000-0000-4000-8000-000000000002';
  u1 uuid := '50000000-0000-4000-8000-000000000011';
  u2b uuid := '50000000-0000-4000-8000-000000000021';
  cli uuid := gen_random_uuid();
  prof uuid := gen_random_uuid();
  cmd uuid := gen_random_uuid();
  tabela text;
begin
  foreach tabela in array array[
    'dynamic_pricing_rules',
    'order_tips',
    'professional_wallet_accounts',
    'professional_advances',
    'professional_settlement_batches'
  ] loop
    if not (select relrowsecurity from pg_class where oid = to_regclass('public.' || tabela)) or
      has_table_privilege('anon', 'public.' || tabela, 'select') or
      has_table_privilege('authenticated', 'public.' || tabela, 'insert') then
      raise exception 'RLS/privilégio inválido em %', tabela;
    end if;
  end loop;

  insert into public.clientes(id, empresa_id, nome, credit_limit_cents, avg_return_cycle_days)
    values (cli, e1, 'Cliente 041', 10000, 21);
  insert into public.profissionais(id, empresa_id, nome) values (prof, e1, 'Prof 041');
  insert into public.comandos(id, empresa_id, cliente_id, data, subtotal_servicos_centavos, total_recebido_centavos, status)
    values (cmd, e1, cli, '2026-06-01', 10000, 10000, 'fechado');

  -- Cross-tenant FK bloqueada em order_tips
  begin
    insert into public.order_tips(empresa_id, unidade_id, order_id, professional_id, amount_cents, idempotency_key)
      values (e1, u2b, cmd, prof, 500, 'tip-cross-tenant');
    raise exception 'FK cross-tenant aceita em order_tips';
  exception when foreign_key_violation then null; end;

  insert into public.order_tips(empresa_id, unidade_id, order_id, professional_id, amount_cents, idempotency_key)
    values (e1, u1, cmd, prof, 500, 'tip-ok-1');

  -- Imutabilidade de order_tips (D-013)
  begin
    update public.order_tips set amount_cents = 900 where idempotency_key = 'tip-ok-1';
    raise exception 'order_tips aceitou UPDATE';
  exception when sqlstate '55000' then null; end;

  -- Check max_advance_pct 0..100
  begin
    insert into public.professional_wallet_accounts(empresa_id, unidade_id, professional_id, max_advance_pct)
      values (e1, u1, prof, 101);
    raise exception 'max_advance_pct acima de 100 aceito';
  exception when check_violation then null; end;

  -- Check net_payout_cents consistente em lote
  begin
    insert into public.professional_settlement_batches(
      empresa_id, unidade_id, professional_id, period_start, period_end,
      pure_commission_cents, min_guarantee_topup_cents, bonus_cents, tips_cents,
      indemnity_no_show_cents, advances_offset_cents, net_payout_cents, idempotency_key
    ) values (
      e1, u1, prof, '2026-06-01', '2026-06-30',
      5000, 1000, 200, 500, 0, 100, 9999, 'batch-inconsistente'
    );
    raise exception 'net_payout_cents inconsistente aceito';
  exception when check_violation then null; end;

  insert into public.professional_settlement_batches(
    empresa_id, unidade_id, professional_id, period_start, period_end,
    pure_commission_cents, min_guarantee_topup_cents, bonus_cents, tips_cents,
    indemnity_no_show_cents, advances_offset_cents, net_payout_cents, nfse_reference, idempotency_key
  ) values (
    e1, u1, prof, '2026-06-01', '2026-06-30',
    5000, 1000, 200, 500, 0, 100, 6600, 'NFSE-2026-001', 'batch-ok-1'
  );
end $$;

grant select on public.order_tips to authenticated;
set local role authenticated;
set local "request.jwt.claim.sub" = '50000000-0000-4000-8000-000000000040';
do $$
begin
  if (select count(*) from public.order_tips) <> 1 then
    raise exception 'RLS deveria retornar 1 gorjeta na unidade autorizada';
  end if;
end $$;

rollback;
