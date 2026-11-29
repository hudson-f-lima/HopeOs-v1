-- Migration 029 — A regra de comissão e a taxa da forma ficam gravadas na cobrança paga (D-098).
-- Autorizada pelo Platform Owner em 2026-11-29 ("Migração aprovada"). Regra do dono: "alterar
-- comissões ou preços não altera o passado, só o futuro". Aplica em produção só no merge.
--
--   assinatura_cobrancas ganha, todas nulas:
--     comissao_regra, comissao_percentual, comissao_fixa_centavos  a regra do plano no pagamento
--                                                                  (mesmos tipos e checks da 021)
--     taxa_pct, taxa_fixa_centavos                                 a taxa da forma no pagamento
--                                                                  (mesmos tipos da 001; nulas se a
--                                                                  forma não estava cadastrada)
--     regra_gravada_em, regra_origem ('pagamento' | 'migracao_029')
--   Gravação: o pagamento é gravado pelo backend (insert direto, sem RPC; rotas de assinantes). O
--   gatilho trg_assinatura_cobranca_regra grava a regra no banco quando a cobrança passa a "paga",
--   lendo o plano e a forma vigentes naquele instante; o que o cliente da API mandar nesses campos é
--   ignorado. Cobrança não paga fica sem regra.
--   Imutabilidade: depois de paga, esses campos não mudam (mesmo erro 55000 do ledger da 009).
--   Backfill: cobranças já pagas recebem o cadastro ATUAL, com regra_origem = 'migracao_029'. É o
--   melhor dado disponível: se o plano ou a forma foram editados antes da 029, o valor original se
--   perdeu e não há como reconstruí-lo.
-- Não toca 001–028. Rollback: supabase/rollback/029_down.sql.
begin;

alter table public.assinatura_cobrancas
  add column if not exists comissao_regra text null check (comissao_regra in ('rateio', 'tabela', 'fixo_por_uso')),
  add column if not exists comissao_percentual numeric(5,2) null check (comissao_percentual between 0 and 100),
  add column if not exists comissao_fixa_centavos int null check (comissao_fixa_centavos between 0 and 1000000),
  add column if not exists taxa_pct numeric(8,4) null check (taxa_pct >= 0),
  add column if not exists taxa_fixa_centavos int null check (taxa_fixa_centavos >= 0),
  add column if not exists regra_gravada_em timestamptz null,
  add column if not exists regra_origem text null check (regra_origem in ('pagamento', 'migracao_029'));

-- Backfill antes do gatilho (o gatilho barra mudar a regra de cobrança paga). Forma que não está
-- mais cadastrada: a cobrança recebe a regra do plano e fica sem taxa (o motor usa o cadastro atual).
update public.assinatura_cobrancas c
   set comissao_regra = p.comissao_regra,
       comissao_percentual = p.comissao_percentual,
       comissao_fixa_centavos = p.comissao_fixa_centavos,
       taxa_pct = (select f.taxa_pct from public.formas_pagamento f where f.empresa_id = c.empresa_id and f.code = c.forma),
       taxa_fixa_centavos = (select f.taxa_fixa_centavos from public.formas_pagamento f where f.empresa_id = c.empresa_id and f.code = c.forma),
       regra_gravada_em = now(),
       regra_origem = 'migracao_029'
  from public.assinaturas a
  join public.assinatura_planos p on p.id = a.plano_id
 where a.id = c.assinatura_id
   and c.estado = 'paga'
   and c.regra_gravada_em is null;

alter table public.assinatura_cobrancas
  drop constraint if exists assinatura_cobrancas_regra,
  add constraint assinatura_cobrancas_regra check (
    (regra_gravada_em is null) = (regra_origem is null)
    and (regra_gravada_em is null) = (comissao_regra is null)
    and (regra_gravada_em is null or estado = 'paga')
    and (comissao_regra is null and comissao_percentual is null and comissao_fixa_centavos is null
      or comissao_regra = 'rateio' and comissao_percentual is not null and comissao_fixa_centavos is null
      or comissao_regra = 'fixo_por_uso' and comissao_fixa_centavos is not null and comissao_percentual is null
      or comissao_regra = 'tabela' and comissao_percentual is null and comissao_fixa_centavos is null)
    and (regra_gravada_em is not null or (taxa_pct is null and taxa_fixa_centavos is null)));

create or replace function public.assinatura_cobranca_regra() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_plano record;
  v_forma record;
begin
  if tg_op = 'UPDATE' and old.estado = 'paga' then
    if (new.comissao_regra, new.comissao_percentual, new.comissao_fixa_centavos, new.taxa_pct, new.taxa_fixa_centavos,
        new.regra_gravada_em, new.regra_origem, new.estado, new.forma)
       is distinct from
       (old.comissao_regra, old.comissao_percentual, old.comissao_fixa_centavos, old.taxa_pct, old.taxa_fixa_centavos,
        old.regra_gravada_em, old.regra_origem, old.estado, old.forma) then
      raise exception 'assinatura_cobrancas: a regra gravada de uma cobrança paga não muda (D-098)' using errcode = '55000';
    end if;
    return new;
  end if;
  if new.estado = 'paga' then
    select p.comissao_regra, p.comissao_percentual, p.comissao_fixa_centavos into v_plano
      from public.assinaturas a join public.assinatura_planos p on p.id = a.plano_id
     where a.id = new.assinatura_id;
    select f.taxa_pct, f.taxa_fixa_centavos into v_forma
      from public.formas_pagamento f where f.empresa_id = new.empresa_id and f.code = new.forma;
    new.comissao_regra := v_plano.comissao_regra;
    new.comissao_percentual := v_plano.comissao_percentual;
    new.comissao_fixa_centavos := v_plano.comissao_fixa_centavos;
    new.taxa_pct := v_forma.taxa_pct;
    new.taxa_fixa_centavos := v_forma.taxa_fixa_centavos;
    new.regra_gravada_em := now();
    new.regra_origem := 'pagamento';
  else
    new.comissao_regra := null; new.comissao_percentual := null; new.comissao_fixa_centavos := null;
    new.taxa_pct := null; new.taxa_fixa_centavos := null; new.regra_gravada_em := null; new.regra_origem := null;
  end if;
  return new;
end $$;
revoke all on function public.assinatura_cobranca_regra() from public, anon, authenticated;

drop trigger if exists trg_assinatura_cobranca_regra on public.assinatura_cobrancas;
create trigger trg_assinatura_cobranca_regra before insert or update on public.assinatura_cobrancas
  for each row execute function public.assinatura_cobranca_regra();

commit;
