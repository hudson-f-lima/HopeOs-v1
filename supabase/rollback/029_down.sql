-- Rollback da migration 029 (D-098): tira a regra gravada da cobrança de assinatura. Os motores
-- voltam a ler o plano e a forma atuais (toda unidade fica com regraProvisoria: true) e a edição do
-- cadastro volta a reescrever ciclos passados. Os valores gravados se perdem.
begin;
drop trigger if exists trg_assinatura_cobranca_regra on public.assinatura_cobrancas;
drop function if exists public.assinatura_cobranca_regra();
alter table public.assinatura_cobrancas
  drop constraint if exists assinatura_cobrancas_regra,
  drop column if exists comissao_regra,
  drop column if exists comissao_percentual,
  drop column if exists comissao_fixa_centavos,
  drop column if exists taxa_pct,
  drop column if exists taxa_fixa_centavos,
  drop column if exists regra_gravada_em,
  drop column if exists regra_origem;
commit;
