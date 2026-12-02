-- Gate SQL da Migration 032 (D-116):
-- Valida colunas, defaults fail-closed, check constraints de clientes e profissionais,
-- índices, permissões da função do trigger e o ciclo delete -> recriação em auth.users
-- preservando o histórico em app_users e mantendo unicidade de contas ativas.
begin;

do $$
declare
  v_emp uuid := '00000000-0000-4000-8000-000000000032';
  v_cli uuid := '00000000-0000-4000-8000-00000000c032';
  v_prof uuid := '00000000-0000-4000-8000-00000000e032';
  v_u1 uuid := '00000000-0000-4000-8000-00000000a032';
  v_u2 uuid := '00000000-0000-4000-8000-00000000b032';
  v_u3 uuid := '00000000-0000-4000-8000-00000000d032';
  v_aceita boolean;
  v_ordem integer;
  v_online boolean;
  v_ativo boolean;
  v_email text;
  v_ok boolean;
begin
  -- 0. Permissões da função do trigger: bloqueada para anon/authenticated/public
  if has_function_privilege('anon', 'public.app_users_on_auth_delete()', 'execute')
     or has_function_privilege('authenticated', 'public.app_users_on_auth_delete()', 'execute') then
    raise exception 'FALHA 032: app_users_on_auth_delete nao deve ser executavel por anon/authenticated';
  end if;

  insert into public.empresas (id, nome) values (v_emp, 'Salao Gate 032') on conflict (id) do nothing;

  -- 1. Clientes: default fail-closed + colunas novas
  insert into public.clientes (id, empresa_id, nome, apelido, email, cpf, aniversario)
  values (v_cli, v_emp, 'Cliente 032', 'Cli', 'cli32@example.test', '12345678901', date '1992-05-10');

  select aceita_mensagens into v_aceita from public.clientes where id = v_cli;
  if v_aceita is distinct from false then
    raise exception 'FALHA 032: default aceita_mensagens deve ser false';
  end if;

  -- Check: aceita_mensagens=true com opt_out_em preenchido deve falhar
  v_ok := false;
  begin
    update public.clientes set aceita_mensagens = true, opt_out_em = now(), opt_out_origem = 'cliente' where id = v_cli;
  exception when check_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: coerencia opt_out nao barrou estado invalido'; end if;

  -- Check: opt_out_origem invalida deve falhar
  v_ok := false;
  begin
    update public.clientes set opt_out_origem = 'origem_invalida' where id = v_cli;
  exception when check_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: opt_out_origem invalida nao barrada'; end if;

  -- Check: CPF fora de 11 digitos deve falhar
  v_ok := false;
  begin
    update public.clientes set cpf = '123.456.789-01' where id = v_cli;
  exception when check_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: cpf com pontuacao deveria ser barrado'; end if;

  -- Check: aniversario fora da faixa deve falhar
  v_ok := false;
  begin
    update public.clientes set aniversario = date '1850-01-01' where id = v_cli;
  exception when check_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: aniversario fora da faixa nao barrado'; end if;

  -- 2. Profissionais: defaults e constraints
  insert into public.profissionais (id, empresa_id, nome, apelido, cor_agenda, bio, email, cpf_cnpj, chave_pix, tipo_vinculo, data_nascimento, data_admissao, observacoes)
  values (v_prof, v_emp, 'Prof 032', 'Pro', '#174536', 'Especialista em corte', 'pro32@example.test', '12345678000195', 'pro32@pix.test', 'parceiro', date '1990-01-20', date '2024-03-01', 'Contrato salao parceiro');

  select ordem_agenda, aceita_online into v_ordem, v_online from public.profissionais where id = v_prof;
  if v_ordem <> 100 or v_online is distinct from true then
    raise exception 'FALHA 032: defaults de profissionais divergentes';
  end if;

  -- Check: cor hex invalida deve falhar
  v_ok := false;
  begin
    update public.profissionais set cor_agenda = 'red' where id = v_prof;
  exception when check_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: cor_agenda invalida nao barrada'; end if;

  -- Check: tipo_vinculo invalido deve falhar
  v_ok := false;
  begin
    update public.profissionais set tipo_vinculo = 'estagiario' where id = v_prof;
  exception when check_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: tipo_vinculo invalido nao barrado'; end if;

  -- Check: cpf_cnpj tamanho invalido deve falhar
  v_ok := false;
  begin
    update public.profissionais set cpf_cnpj = '12345' where id = v_prof;
  exception when check_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: cpf_cnpj invalido nao barrado'; end if;

  -- 3. Trigger auth.users -> app_users ao excluir conta: preserva app_users, zera email e permite recriacao
  insert into auth.users (id, email, raw_user_meta_data)
  values (v_u1, 'recriar32@example.test', '{"name":"Conta 1"}'::jsonb);

  delete from auth.users where id = v_u1;

  select ativo, email into v_ativo, v_email from public.app_users where id = v_u1;
  if v_ativo is distinct from false or v_email is not null then
    raise exception 'FALHA 032: exclusao no auth.users deve marcar app_users ativo=false e email=null (ativo=%, email=%)', v_ativo, v_email;
  end if;

  -- Recriacao com o MESMO email e novo UUID deve funcionar
  insert into auth.users (id, email, raw_user_meta_data)
  values (v_u2, 'recriar32@example.test', '{"name":"Conta 2"}'::jsonb);

  select ativo, email into v_ativo, v_email from public.app_users where id = v_u2;
  if v_ativo is distinct from true or v_email <> 'recriar32@example.test' then
    raise exception 'FALHA 032: recriacao do email apos exclusao falhou';
  end if;

  -- Controle negativo: segundo usuario ativo com o mesmo email continua barrado
  v_ok := false;
  begin
    insert into public.app_users (id, email, nome, ativo) values (v_u3, 'recriar32@example.test', 'Duplicado', true);
  exception when unique_violation then
    v_ok := true;
  end;
  if not v_ok then raise exception 'FALHA 032: unicidade de email ativo deixou de funcionar'; end if;
end $$;

rollback;
