-- Gate SQL da migration 029 (regra de comissão e taxa gravadas na cobrança paga, D-098). Transação
-- desfeita no final. O backfill sobre dados anteriores à 029 é provado em backfill_029.sh (banco
-- descartável com 001–028, dados legados e depois a 029).
\set ON_ERROR_STOP 1
begin;
set local client_min_messages = warning;

create function pg_temp.erro_de(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;

insert into empresas (id, nome) values ('e2900000-0000-4000-8000-00000000000a', 'A');
insert into clientes (id, empresa_id, nome) values ('d2900000-0000-4000-8000-0000000000a1', 'e2900000-0000-4000-8000-00000000000a', 'Cli A');
insert into formas_pagamento (empresa_id, code, label, taxa_pct, taxa_fixa_centavos) values
  ('e2900000-0000-4000-8000-00000000000a', 'credito', 'Crédito', 3, 10);
insert into assinatura_planos (id, empresa_id, nome, preco_centavos, comissao_regra, comissao_percentual) values
  ('f2900000-0000-4000-8000-0000000000a1', 'e2900000-0000-4000-8000-00000000000a', 'Plano A', 10000, 'rateio', 40);
insert into assinaturas (id, empresa_id, cliente_id, plano_id, inicio) values
  ('a2900000-0000-4000-8000-0000000000a1', 'e2900000-0000-4000-8000-00000000000a', 'd2900000-0000-4000-8000-0000000000a1', 'f2900000-0000-4000-8000-0000000000a1', current_date - 60);

-- 1. O pagamento grava a regra e a taxa vigentes; o que o cliente da API mandar é ignorado.
do $$ declare c record; begin
  insert into assinatura_cobrancas (id, empresa_id, assinatura_id, ciclo_inicio, vencimento, valor_centavos, estado, pago_em, forma,
    comissao_regra, comissao_percentual, taxa_pct, regra_origem, regra_gravada_em)
  values ('c2900000-0000-4000-8000-000000000001', 'e2900000-0000-4000-8000-00000000000a', 'a2900000-0000-4000-8000-0000000000a1',
    current_date - 60, current_date - 60, 10000, 'paga', current_date - 59, 'credito', 'rateio', 99, 0, 'migracao_029', '2000-01-01');
  select * into c from assinatura_cobrancas where id = 'c2900000-0000-4000-8000-000000000001';
  if (c.comissao_regra, c.comissao_percentual, c.comissao_fixa_centavos, c.taxa_pct, c.taxa_fixa_centavos, c.regra_origem)
     is distinct from ('rateio'::text, 40::numeric, null::int, 3::numeric, 10, 'pagamento'::text) or c.regra_gravada_em < now() - interval '1 minute' then
    raise exception 'gate_029 bloco 1: regra não gravada do cadastro: %', row_to_json(c);
  end if;
end $$;

-- 2. Editar o plano e a forma depois não muda a cobrança paga; a paga depois usa o novo cadastro.
do $$ declare c1 record; c2 record; begin
  update assinatura_planos set comissao_percentual = 50 where id = 'f2900000-0000-4000-8000-0000000000a1';
  update formas_pagamento set taxa_pct = 5, taxa_fixa_centavos = 0 where empresa_id = 'e2900000-0000-4000-8000-00000000000a' and code = 'credito';
  insert into assinatura_cobrancas (id, empresa_id, assinatura_id, ciclo_inicio, vencimento, valor_centavos, estado, pago_em, forma)
  values ('c2900000-0000-4000-8000-000000000002', 'e2900000-0000-4000-8000-00000000000a', 'a2900000-0000-4000-8000-0000000000a1',
    current_date - 30, current_date - 30, 10000, 'paga', current_date - 29, 'credito');
  select * into c1 from assinatura_cobrancas where id = 'c2900000-0000-4000-8000-000000000001';
  select * into c2 from assinatura_cobrancas where id = 'c2900000-0000-4000-8000-000000000002';
  if (c1.comissao_percentual, c1.taxa_pct, c1.taxa_fixa_centavos) is distinct from (40::numeric, 3::numeric, 10) then
    raise exception 'gate_029 bloco 2: a cobrança paga antes mudou com o cadastro';
  end if;
  if (c2.comissao_percentual, c2.taxa_pct, c2.taxa_fixa_centavos) is distinct from (50::numeric, 5::numeric, 0) then
    raise exception 'gate_029 bloco 2: a cobrança paga depois não usou o cadastro novo';
  end if;
end $$;

-- 3. Imutável depois de paga: regra, taxa, origem, estado e forma; observação continua editável.
do $$ declare e text; begin
  foreach e in array array[
    $q$update assinatura_cobrancas set comissao_percentual = 50 where id = 'c2900000-0000-4000-8000-000000000001'$q$,
    $q$update assinatura_cobrancas set taxa_pct = 0 where id = 'c2900000-0000-4000-8000-000000000001'$q$,
    $q$update assinatura_cobrancas set regra_origem = 'migracao_029' where id = 'c2900000-0000-4000-8000-000000000001'$q$,
    $q$update assinatura_cobrancas set forma = null where id = 'c2900000-0000-4000-8000-000000000001'$q$,
    $q$update assinatura_cobrancas set estado = 'pendente', pago_em = null where id = 'c2900000-0000-4000-8000-000000000001'$q$] loop
    if coalesce(pg_temp.erro_de(e), '') not like '55000%' then raise exception 'gate_029 bloco 3: aceito ou outro erro: %', e; end if;
  end loop;
  update assinatura_cobrancas set observacao = 'nota' where id = 'c2900000-0000-4000-8000-000000000001';
end $$;

-- 4. Cobrança não paga fica sem regra; ao virar paga, grava a regra daquele instante.
do $$ declare c record; begin
  insert into assinatura_cobrancas (id, empresa_id, assinatura_id, ciclo_inicio, vencimento, valor_centavos, forma, comissao_regra, comissao_percentual)
  values ('c2900000-0000-4000-8000-000000000003', 'e2900000-0000-4000-8000-00000000000a', 'a2900000-0000-4000-8000-0000000000a1',
    current_date, current_date, 10000, 'credito', 'rateio', 10);
  select * into c from assinatura_cobrancas where id = 'c2900000-0000-4000-8000-000000000003';
  if c.comissao_regra is not null or c.regra_gravada_em is not null then raise exception 'gate_029 bloco 4: pendente com regra'; end if;
  update assinatura_planos set comissao_regra = 'fixo_por_uso', comissao_percentual = null, comissao_fixa_centavos = 700 where id = 'f2900000-0000-4000-8000-0000000000a1';
  update assinatura_cobrancas set estado = 'paga', pago_em = current_date where id = 'c2900000-0000-4000-8000-000000000003';
  select * into c from assinatura_cobrancas where id = 'c2900000-0000-4000-8000-000000000003';
  if (c.comissao_regra, c.comissao_percentual, c.comissao_fixa_centavos, c.regra_origem) is distinct from ('fixo_por_uso'::text, null::numeric, 700, 'pagamento'::text) then
    raise exception 'gate_029 bloco 4: pendente → paga não gravou a regra: %', row_to_json(c);
  end if;
end $$;

-- 5. Forma que não está cadastrada: regra gravada, taxa nula (o motor marca a forma como desconhecida).
do $$ declare c record; begin
  insert into assinatura_cobrancas (id, empresa_id, assinatura_id, ciclo_inicio, vencimento, valor_centavos, estado, pago_em, forma)
  values ('c2900000-0000-4000-8000-000000000004', 'e2900000-0000-4000-8000-00000000000a', 'a2900000-0000-4000-8000-0000000000a1',
    current_date - 90, current_date - 90, 10000, 'paga', current_date - 90, 'cheque');
  select * into c from assinatura_cobrancas where id = 'c2900000-0000-4000-8000-000000000004';
  if c.comissao_regra is null or c.taxa_pct is not null or c.taxa_fixa_centavos is not null then raise exception 'gate_029 bloco 5: %', row_to_json(c); end if;
end $$;

-- 6. Check: regra fora da combinação do plano é recusada; cobrança paga sem regra não existe.
do $$ begin
  alter table assinatura_cobrancas disable trigger trg_assinatura_cobranca_regra;
  if pg_temp.erro_de($q$update assinatura_cobrancas set comissao_percentual = null where id = 'c2900000-0000-4000-8000-000000000001'$q$) not like '23514%'
     or pg_temp.erro_de($q$update assinatura_cobrancas set regra_origem = null where id = 'c2900000-0000-4000-8000-000000000001'$q$) not like '23514%' then
    raise exception 'gate_029 bloco 6: check aceitou regra incoerente';
  end if;
  alter table assinatura_cobrancas enable trigger trg_assinatura_cobranca_regra;
  if exists (select 1 from assinatura_cobrancas where estado = 'paga' and regra_gravada_em is null) then
    raise exception 'gate_029 bloco 6: cobrança paga sem regra';
  end if;
end $$;

-- 7. Controle negativo: sem o gatilho, a edição da regra de cobrança paga passa. É o gatilho que barra.
do $$ begin
  alter table assinatura_cobrancas disable trigger trg_assinatura_cobranca_regra;
  if pg_temp.erro_de($q$update assinatura_cobrancas set comissao_percentual = 90 where id = 'c2900000-0000-4000-8000-000000000001'$q$) is not null then
    raise exception 'gate_029 bloco 7: sem o gatilho a edição deveria passar';
  end if;
  alter table assinatura_cobrancas enable trigger trg_assinatura_cobranca_regra;
  if pg_temp.erro_de($q$update assinatura_cobrancas set comissao_percentual = 40 where id = 'c2900000-0000-4000-8000-000000000001'$q$) not like '55000%' then
    raise exception 'gate_029 bloco 7: com o gatilho religado a edição deveria falhar';
  end if;
end $$;

-- 8. Acesso: a função do gatilho não é executável por anon/authenticated.
do $$ begin
  if has_function_privilege('anon', 'public.assinatura_cobranca_regra()', 'execute')
     or has_function_privilege('authenticated', 'public.assinatura_cobranca_regra()', 'execute') then
    raise exception 'gate_029 bloco 8: função exposta';
  end if;
end $$;

rollback;
\echo 'gate_029 OK'
