-- Rollback 032_down.sql: reverte 032_cadastros_profundos_lgpd_auth_trigger.sql (D-116).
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
