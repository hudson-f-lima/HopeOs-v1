\set ON_ERROR_STOP on
-- Fixture sintética da D-141. Funções temporárias e transações revertidas.
set time zone 'America/Sao_Paulo';

create function pg_temp.id(n int) returns uuid language sql immutable strict as $$
  select ('04600000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;

create function pg_temp.seed() returns void language plpgsql as $seed$
declare
  e uuid := pg_temp.id(1); u uuid := pg_temp.id(2); ator uuid := pg_temp.id(3);
  c uuid := pg_temp.id(4); s uuid := pg_temp.id(5); p uuid := pg_temp.id(6);
  plano uuid := pg_temp.id(7); a uuid := pg_temp.id(8);
begin
  insert into empresas(id,nome) values(e,'Empresa 046');
  insert into unidades(id,empresa_id,nome) values(u,e,'Unidade 046'),(pg_temp.id(9),e,'Filial 046');
  insert into app_users(id,nome) values(ator,'Operador 046');
  insert into empresa_memberships(empresa_id,user_id,role) values(e,ator,'admin');
  insert into clientes(id,empresa_id,nome) values(c,e,'Cliente 046');
  insert into servicos(id,empresa_id,nome) values(s,e,'Serviço 046');
  insert into profissionais(id,empresa_id,nome) values(p,e,'Profissional 046');
  insert into assinatura_planos(id,empresa_id,nome,preco_centavos,comissao_regra)
    values(plano,e,'Mensal 046',9500,'tabela');
  insert into assinatura_plano_itens(empresa_id,plano_id,servico_id,limite_por_ciclo)
    values(e,plano,s,1);
  insert into assinaturas(id,empresa_id,cliente_id,plano_id,inicio)
    values(a,e,c,plano,date '2026-11-01');
  insert into assinatura_cobrancas(empresa_id,assinatura_id,ciclo_inicio,vencimento,valor_centavos,estado,pago_em)
    select e,a,d,d,9500,'paga',d from (values (date '2026-11-01'),(date '2026-12-01')) t(d);
  insert into agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario,duracao_min,valor_centavos)
    select pg_temp.id(n),e,case when n in (19,20) then pg_temp.id(9) else u end,c,p,s,
           case when n < 15 then date '2026-11-30' else date '2026-12-20' end,
           make_time(n-3,0,0),30,1000 from generate_series(11,21) n;
end $seed$;

create function pg_temp.fechar(comanda int, agenda int, com_plano boolean default false,
  dia date default date '2026-12-20', chave text default null, grupo int[] default null, legado uuid default null, excecao boolean default false, dados_raw jsonb default null)
returns jsonb language plpgsql as $fn$
declare
  e uuid := pg_temp.id(1); c uuid := pg_temp.id(4);
  s uuid := pg_temp.id(5); p uuid := pg_temp.id(6);
  preco int := case when com_plano then 0 else 1000 end;
  atendimento date; req jsonb; prev jsonb; usos jsonb;
begin
  if agenda is null then atendimento := dia;
  else select data into strict atendimento from agendamentos where id=pg_temp.id(agenda) and empresa_id=e;
  end if;
  req := jsonb_build_object('id',coalesce(legado,pg_temp.id(comanda)),'data',dia,'hora','10:00','clienteId',c,
    'idempotencyKey',coalesce(chave,'fixture-046-'||comanda),
    'raw',jsonb_build_object('clienteId',c,'agendamentoId',pg_temp.id(agenda),'unidadeOrigemId',pg_temp.id(case when agenda in (19,20) then 9 else 2 end))
      || case when grupo is null then '{}'::jsonb
              else jsonb_build_object('agendamentoIds',array(select pg_temp.id(i) from unnest(grupo) i)) end);
  if dados_raw is not null then req := jsonb_set(req,'{raw}',dados_raw); end if;
  if comanda >= 200 then
    req := jsonb_set(req,'{id}',to_jsonb(public.checkout_uuid_046(e,
      pg_temp.id(least(agenda,(select min(n) from unnest(grupo) n))))));
  end if;
  prev := jsonb_build_object(
    'totals',jsonb_build_object('subtotalServicosCentavos',preco,'servicosLiquidosCentavos',preco,
      'itensLiquidosCentavos',preco,'totalRecebidoCentavos',preco,'receitaEmpresaCentavos',preco),
    'payments',case when preco=0 then '[]'::jsonb else jsonb_build_array(jsonb_build_object('formaCode','pix','valorCentavos',preco)) end,
    'gorjetas','[]'::jsonb,
    'itens',jsonb_build_array(jsonb_build_object('tipo','servico','servicoId',s,'profissionalId',p,
      'quantidade',1,'precoUnitarioCentavos',preco,'valorBrutoCentavos',preco,
      'valorLiquidoCentavos',preco,'receitaEmpresaCentavos',preco)));
  if not com_plano then return public.checkout_close_autoria(e,req,prev,pg_temp.id(3),null); end if;
  usos := jsonb_build_array(jsonb_build_object('assinaturaId',pg_temp.id(8),'servicoId',s,
    'profissionalId',p,'precoUnitarioCentavos',preco,'cicloInicio',date_trunc('month',atendimento::timestamp)::date,
    'tipo','coberto','consomeUso',true,'valorTabelaCentavos',1000,'valorCobradoCentavos',preco));
  if excecao then
    usos := jsonb_build_array((usos->0) || jsonb_build_object('tipo','fora_da_regra','acao','cobertura_total'));
  end if;
  return public.checkout_close_assinatura(e,req,prev,usos,pg_temp.id(3),null);
end $fn$;

begin isolation level read committed;
select pg_temp.seed();
do $teste$
declare
  e uuid := pg_temp.id(1); r jsonb; repeticao jsonb;
begin
  r := pg_temp.fechar(100,11,false,current_date);
  repeticao := pg_temp.fechar(100,11,false,current_date);
  if r->>'idempotent' is distinct from 'false' or repeticao->>'idempotent' is distinct from 'true'
     or repeticao->>'comandoId' is distinct from pg_temp.id(100)::text
     or (select count(*) from caixa_movimentos where comando_id=pg_temp.id(100)) <> 1
  then raise exception '046 replay comum'; end if;
  perform public.comanda_estornar(e,pg_temp.id(100),jsonb_build_object('tipo','total',
    'motivoCodigo','erro_lancamento','motivo','Estorno integral de teste','data',current_date,
    'idempotencyKey','estorno-046-100'),pg_temp.id(3));
  begin
    perform pg_temp.fechar(101,11);
    raise exception '046 reutilizou agenda estornada';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'AGENDAMENTO_COMANDA_JA_FECHADA' then raise; end if;
  end;
  if (select count(*) from caixa_movimentos where comando_id=pg_temp.id(100)) <> 2
     or (select sum(valor_centavos) from caixa_movimentos where comando_id=pg_temp.id(100)) <> 0
     or not exists (select 1 from public.checkout_agendamentos_046
        where empresa_id=e and agendamento_id=pg_temp.id(11) and comando_id=pg_temp.id(100))
  then raise exception '046 estorno ou vínculo permanente'; end if;

  r := pg_temp.fechar(102,12,true);
  repeticao := pg_temp.fechar(102,12,true);
  if r->>'idempotent' is distinct from 'false' or repeticao->>'idempotent' is distinct from 'true'
     or repeticao->>'comandoId' is distinct from pg_temp.id(102)::text
     or (select count(*) from assinatura_usos where comando_id=pg_temp.id(102)) <> 1
     or not exists (select 1 from assinatura_usos u join comandos c on c.id=u.comando_id
       where c.id=pg_temp.id(102) and c.data=date '2026-12-20' and u.data=date '2026-11-30'
         and u.ciclo_inicio=date '2026-11-01' and u.consome_uso)
  then raise exception '046 replay com plano ou data do uso'; end if;
  begin
    perform pg_temp.fechar(103,13,true);
    raise exception '046 excedeu limite de um uso';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'ASSINATURA_REGRA_ALTERADA' then raise; end if;
  end;
  if exists (select 1 from comandos where id in (pg_temp.id(101),pg_temp.id(103)))
     or exists (select 1 from public.checkout_agendamentos_046 where agendamento_id=pg_temp.id(13))
  then raise exception '046 gravação parcial'; end if;
end $teste$;

-- Falha específica mais rollback integral do cabeçalho e dos efeitos da RPC.
create function pg_temp.recusar(consulta text, esperado text) returns void language plpgsql as $$
begin
  begin
    execute consulta;
  exception when sqlstate 'P0001' then
    if sqlerrm = esperado then return; end if;
    raise;
  end;
  raise exception '046: esperava % para %', esperado, consulta;
end $$;

do $$
declare
  papel text;
  historico comandos%rowtype;
begin
  perform pg_temp.fechar(151,null);
  if not exists (select from comandos where id=pg_temp.id(151))
     or exists (select from checkout_agendamentos_046 where comando_id=pg_temp.id(151))
    then raise exception '046 venda avulsa'; end if;

  perform pg_temp.recusar('select pg_temp.fechar(153,15,grupo=>array[15,19])','AGENDAMENTO_ESCOPO_INVALIDO');
  if exists (select from comandos where id=pg_temp.id(153))
    then raise exception '046 venda multiunidade parcial'; end if;

  insert into agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario,duracao_min,valor_centavos)
    select pg_temp.id(n),pg_temp.id(1),pg_temp.id(2),pg_temp.id(4),pg_temp.id(6),pg_temp.id(5),
           date '2027-01-01'+(n-40),time '08:00',30,1000 from generate_series(40,60) n;
  perform pg_temp.recusar('select pg_temp.fechar(154,40,grupo=>array(select generate_series(40,60)))','AGENDAMENTO_LISTA_INVALIDA');
  perform pg_temp.fechar(155,40,grupo=>array(select generate_series(40,59)));
  if (select count(*) from checkout_agendamentos_046 where comando_id=pg_temp.id(155)) <> 20
     or exists (select from comandos where id=pg_temp.id(154))
    then raise exception '046 fronteira de 20 agendas'; end if;

  -- Replica o cabeçalho pré-046 na transação da fixture. Apenas a carga histórica pode recuperar UUIDv8 sem raw.
  select * into strict historico from comandos where id=pg_temp.id(151);
  historico.id := checkout_uuid_046(pg_temp.id(1),pg_temp.id(21));
  historico.snapshot := '{}'::jsonb;
  alter table comandos disable trigger checkout_vincular_046;
  historico.idempotency_key := 'fixture-046-v8';
  insert into comandos select (historico).*;
  alter table comandos enable trigger checkout_vincular_046;
  perform checkout_vincular_046(historico,true);
  if not exists (select from checkout_agendamentos_046 where comando_id=historico.id and agendamento_id=pg_temp.id(21))
    then raise exception '046 recuperação histórica'; end if;

  foreach papel in array array['anon','authenticated'] loop
    if has_table_privilege(papel,'public.checkout_agendamentos_046','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      then raise exception '046 privilégio indevido para %',papel; end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid='public.checkout_agendamentos_046'::regclass)
    then raise exception '046 RLS inativa'; end if;
  begin
    delete from checkout_agendamentos_046 where comando_id=pg_temp.id(155);
    raise exception '046 vínculo removível';
  exception when sqlstate '55000' then null;
  end;
end $$;

savepoint intervalo;
update assinatura_plano_itens set intervalo_min_dias=2 where plano_id=pg_temp.id(7);
select pg_temp.recusar($q$select pg_temp.fechar(161,null,true,'2026-12-01')$q$,'ASSINATURA_REGRA_ALTERADA');
select pg_temp.fechar(162,null,true,'2026-12-02');
rollback to intervalo;

update assinatura_planos set fora_regra_acao='cobertura_total', fora_regra_teto_ciclo=1 where id=pg_temp.id(7);
update assinatura_plano_itens set dias_semana=array[1]::smallint[], limite_por_ciclo=2 where plano_id=pg_temp.id(7);
select pg_temp.fechar(163,18,true,excecao=>true);
select pg_temp.recusar('select pg_temp.fechar(164,19,true,excecao=>true)','ASSINATURA_REGRA_ALTERADA');
rollback;

begin isolation level repeatable read;
select pg_temp.seed();
do $$ begin
  begin
    perform pg_temp.fechar(165,18,true);
    raise exception '046 aceitou recontagem em REPEATABLE READ';
  exception when sqlstate '0A000' then
    if sqlerrm <> 'ASSINATURA_REQUER_READ_COMMITTED' then raise; end if;
  end;
end $$;
rollback;
