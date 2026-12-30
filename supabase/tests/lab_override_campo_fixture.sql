-- DRAFT ONLY. Fixture para banco vazio e descartável, nunca no projeto publicado.
-- Recortes mínimos das três tabelas utilizadas pela RPC 006; não representa RLS real.
create role anon;
create role authenticated;
create role service_role;
create table profissionais(id uuid primary key, empresa_id uuid not null, ativo boolean, overrides jsonb, updated_at timestamptz);
create table servicos(id uuid primary key, empresa_id uuid not null, ativo boolean);
create table profissional_servicos(empresa_id uuid, profissional_id uuid, servico_id uuid);
insert into profissionais values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010',true,'{"00000000-0000-4000-8000-000000000002":{"valor_centavos":6500,"duracao_min":45,"comissao_pct":50},"00000000-0000-4000-8000-000000000003":{"valor_centavos":7000}}',now());
insert into servicos values ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000010',true),('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000010',true);
insert into profissional_servicos values ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
