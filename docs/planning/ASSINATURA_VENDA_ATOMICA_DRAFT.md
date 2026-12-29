# Venda inicial com pagamento — DRAFT técnico (P1)

Base: b5ff6752b7dcc5fc8640313315af5296b93dab97. Não autoriza merge, migration, deploy, ajuste de registros ou alteração de regra financeira. Complementa #329 (validação pré-INSERT); não duplica essa correção.

## Prova
HTTP contra app e banco sintético memoryBackend: POST /api/assinaturas com pix válido, falha injetada somente em persistência de assinatura_cobrancas. Resultado 500, 1 assinatura viva, 0 cobranças, repetição 409 ASSINATURA_DUPLICADA. Gate 19/20 (novo cenário RED; restantes verdes). A falha persiste mesmo validando todos os campos antes.
A rota atual faz duas chamadas PostgREST independentes (insertScoped em SupabaseRepository.js). Não há transação de venda; RPC assinatura_plano_salvar trata cadastro de plano, checkout_close_assinatura trata uso no checkout, não venda. A 022 garante unicidade de assinatura viva e cobrança por ciclo; não garante que a segunda chamada ocorra. DELETE/TRUNCATE de assinaturas e cobranças revogados de service_role. A 029 congela a regra/taxa quando paga; não admite compensar por alteração retroativa. Não existe transação aberta compartilhável entre duas chamadas REST.

## Contrato mínimo de correção
* Criar uma RPC aditiva de venda de assinatura com pagamento inicial (nome sugerido assinatura_vender_paga), SECURITY INVOKER e privilégios de EXECUTE somente service_role, sem fallback de dois INSERTs. Não altera migrations existentes. Não definir número de migration antes de conciliar fila #236/#312 etc.
* Usar somente empresa autenticada, ator da sessão, cliente/plano validado; RBAC assinatura:vender, exceção vitrine somente assinatura:gerir; nunca confiar em empresa/ator/preço recebido do browser. Triggers de referência e unicidade da 022 continuam mandando. A RPC verifica tenant, plano não arquivado/vitrine e forma ativa na mesma transação e controla concorrência; use locks de linha curtos no plano/forma (ordem determinística) e unique index existente, sem lock global.
* Reusar AssinaturaCicloEngine para calcular vencimento e primeiro ciclo, data comercial única capturada na rota. Na entrada RPC passar o vencimento calculado e a fotografia esperada dos campos de preço/tipo_vencimento/dia_vencimento/preço, rejeitando divergência concorrente antes dos INSERTs; preço vem da linha canônica bloqueada. A 029 continua sendo autora única do snapshot taxa/comissão no banco. Não duplicar regras de vencimento/comissão em SQL; novos parâmetros são internos, não do navegador.
* Inserir assinatura e imediatamente a cobrança correspondente em uma única transação SQL, retornar ID/linha. Falha do segundo INSERT aborta ambos sem compensação. Venda sem pagamento intencional, inclusive o contrato atual de início futuro, permanece separada; não transformar ausência ou falha do pagamento em venda sem pagamento. Contrato existente para pagamento enviado junto com início futuro: forma validada, cobrança não gravada; apresentar isso explicitamente ao Owner se desejar alterar, sem mudança silenciosa nesta correção.
* Duas janelas: índice de assinatura viva escolhe um vencedor; outra requisição recebe 409, jamais duas assinaturas vivas nem duas cobranças. Constraint de ciclo único também protege a rota /pagar. Não pagar, cancelar, excluir, estornar ou completar uma assinatura já existente em retry automático: estado existente pode pertencer a criação sem pagamento ou a outro operador.
* Se retorno da RPC se perder APÓS commit, a integridade garante ambos gravados, não confirmação visual do resultado. Manter 409 no retry e permitir GET por assinaturaId escopado como reconciliação; não interpretar 409 como sucesso. Idempotência exata de intenção entre sessões exigiria chave persistida, binding de payload e resposta de operação; é uma entrega separada, sem afirmar replay idempotente neste slice. Se pós-commit carregarContexto falhar, o mesmo princípio se aplica.
* Reutilizar trilha 029 (snapshot pago), tabelas de uso/estorno e motores financeiros sem mudança; estorno de comanda devolve uso, não cancela cobrança de assinatura. Não criar movimentos de Caixa/M16, não estornar cobrança ou mover dinheiro, não inferir recebimento bancário do registro manual.
* Memória deve espelhar rollback e unicidade, incluindo simultaneidade de assinatura viva (atualmente memoryBackend só reproduz unique da cobrança; o teste precisa acrescentar esse controle para validar duas janelas). Não usar restauração de todo array em concorrência; isolar linhas da operação sintética. Não chamar DELETE real.

## Gate obrigatório em PG17 descartável e HTTP
1. Trigger sintético falha após INSERT de assinatura e antes da conclusão da cobrança: 500/rollback (0/0), remover injeção e repetir = 201 (1/1). Controle negativo na rota antiga RED.
2. Sem pagamento = 201 (1/0), preservando regra atual e acesso permitido pela tolerância; primeiro ciclo futuro não vira cobrança.
3. Duas sessões/mesma empresa mesmo cliente/plano, pagamento igual ou diferente: 201+409; 1/1. Outro cliente e outro tenant não podem ser bloqueados indevidamente; cruzar referências deve falhar sem writes.
4. Perda de resposta após commit/retry: 409, verificação de assinatura/cobrança original, sem pagamento novamente. /pagar mesmo ciclo = 409.
5. Plano arquivado/fora da vitrine, forma inativa, divergência de preço/vencimento durante venda: rejeitar antes dos INSERTs; roles recepção/gestão/profissional e anon/authenticated/tenant cruzado; RPC não exposta ao cliente.
6. Snapshot da 029 permaneceu imutável após alterar cadastro; valor em centavos canônico, vencimento igual ao engine, data São Paulo na virada; receita/relatório de assinatura, comissão, usos e estorno sem regressão. Casos com data fixa/fim de mês/regras de comissão.
7. CI Node22 + PG17 + CodeQL + auditor independente no SHA final; prova de rollback/recuperação e promoção explicitamente aprovada. Rollback do aplicativo deve evitar reintroduzir dupla gravação; preferir roll-forward, sem DROP destrutivo/alterar dados.

Status: somente diagnóstico, teste RED e especificação; não há PostgreSQL local neste ambiente (psql/postgres ausentes), RPC ou migration não implementada/testada, sem GREEN ou alteração de produção.

## RPC experimental para laboratório (NÃO É MIGRATION)
O bloco abaixo é candidato de teste somente depois de carregar shim + migrations 001–047 num PostgreSQL descartável. A aplicação ainda não invoca esta RPC. O contrato requer que a rota compute vencimentoNoCiclo/plano esperado usando o engine e aplique RBAC antes de chamar a RPC; autorização de vitrine é derivada de req.auth, não de JSON do usuário. Nenhum parâmetro define valor cobrado.

```sql
create function public.assinatura_vender_paga(
  p_empresa_id uuid, p_cliente_id uuid, p_plano_id uuid,
  p_inicio date, p_dia date, p_vencimento date, p_preco_esperado int,
  p_tipo_vencimento text, p_dia_vencimento int, p_forma text,
  p_observacao text, p_actor_id uuid, p_pode_fora_vitrine boolean
) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, public as $fn$
declare
  v_plano public.assinatura_planos%rowtype;
  v_assinatura public.assinaturas%rowtype;
  v_cobranca public.assinatura_cobrancas%rowtype;
begin
  if p_inicio is null or p_dia is null or p_vencimento is null
     or p_inicio > p_dia or p_dia - p_inicio > 400 then
    raise exception 'ASSINATURA_DADOS_INVALIDOS' using errcode='22023';
  end if;
  select * into v_plano from public.assinatura_planos
    where id=p_plano_id and empresa_id=p_empresa_id for share;
  if not found or v_plano.arquivado_em is not null then
    raise exception 'ASSINATURA_PLANO_INVALIDO' using errcode='22023';
  end if;
  if v_plano.disponivel_venda is false and p_pode_fora_vitrine is distinct from true then
    raise exception 'PLANO_FORA_DE_VENDA' using errcode='42501';
  end if;
  if (v_plano.preco_centavos, v_plano.tipo_vencimento, v_plano.dia_vencimento)
     is distinct from (p_preco_esperado,p_tipo_vencimento,p_dia_vencimento) then
    raise exception 'ASSINATURA_PLANO_ALTERADO' using errcode='40001';
  end if;
  if not exists(select 1 from public.clientes where id=p_cliente_id and empresa_id=p_empresa_id) then
    raise exception 'ASSINATURA_CLIENTE_INVALIDO' using errcode='22023';
  end if;
  perform 1 from public.formas_pagamento where empresa_id=p_empresa_id and code=p_forma and ativo for share;
  if not found then raise exception 'ASSINATURA_FORMA_INVALIDA' using errcode='22023'; end if;

  insert into public.assinaturas(empresa_id,cliente_id,plano_id,status,inicio,created_by,updated_by)
    values(p_empresa_id,p_cliente_id,p_plano_id,'ativa',p_inicio,p_actor_id,p_actor_id)
    returning * into v_assinatura;
  -- 022 garante mesma empresa/ciclo único; 029 materializa a regra/taxa.
  -- Falha de qualquer espécie aborta os dois inserts.
  insert into public.assinatura_cobrancas(empresa_id,assinatura_id,ciclo_inicio,vencimento,
      valor_centavos,estado,pago_em,forma,observacao,created_by,updated_by)
    values(p_empresa_id,v_assinatura.id,p_inicio,p_vencimento,v_plano.preco_centavos,
      'paga',p_dia,p_forma,p_observacao,p_actor_id,p_actor_id)
    returning * into v_cobranca;
  return jsonb_build_object('assinatura',to_jsonb(v_assinatura),'cobrancaId',v_cobranca.id);
end $fn$;
revoke all on function public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean) to service_role;
```

### Gate focal de PostgreSQL 17 — candidato não executado
Em banco descartável, após carregar o SQL de laboratório acima, executar o bloco integral. Gate usa fixtures sintéticas e transação revertida. Necessário também testar duas sessões independentes conforme checklist (este teste sozinho não comprova concorrência).

```sql
begin;
set local timezone='America/Sao_Paulo';
create function pg_temp.atomic_id(n int) returns uuid language sql immutable strict as $$
  select ('0a700000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
insert into public.empresas(id,nome) values(pg_temp.atomic_id(1),'Atomic lab');
insert into public.app_users(id,nome) values(pg_temp.atomic_id(2),'Operador lab');
insert into public.empresa_memberships(empresa_id,user_id,role)
  values(pg_temp.atomic_id(1),pg_temp.atomic_id(2),'admin');
insert into public.clientes(id,empresa_id,nome) values(pg_temp.atomic_id(3),pg_temp.atomic_id(1),'Cliente lab');
insert into public.assinatura_planos(id,empresa_id,nome,preco_centavos,comissao_regra)
  values(pg_temp.atomic_id(4),pg_temp.atomic_id(1),'Plano lab',9490,'tabela');
insert into public.formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos)
  values(pg_temp.atomic_id(1),'pix','Pix lab',1.5,10)
  on conflict(empresa_id,code) do update set taxa_pct=1.5,taxa_fixa_centavos=10,ativo=true;

create function pg_temp.inject_atomic_failure() returns trigger language plpgsql as $$
begin
  if new.empresa_id=pg_temp.atomic_id(1) and current_setting('hopeos.test_fail_initial_charge',true)='yes'
  then raise exception 'FALHA_INJETADA' using errcode='P0001'; end if;
  return new;
end $$;
create trigger lab_atomic_charge_failure before insert on public.assinatura_cobrancas
  for each row execute function pg_temp.inject_atomic_failure();

set local role service_role;
do $test$
declare a uuid;
begin
  if has_function_privilege('anon','public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean)','EXECUTE')
     or has_function_privilege('authenticated','public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean)','EXECUTE')
  then raise exception 'RPC exposta a papel de cliente'; end if;
  perform set_config('hopeos.test_fail_initial_charge','yes',true);
  begin
    perform public.assinatura_vender_paga(pg_temp.atomic_id(1),pg_temp.atomic_id(3),pg_temp.atomic_id(4),
      date '2026-11-16',date '2026-11-16',date '2026-11-16',9490,'base_contratacao',null,'pix',null,pg_temp.atomic_id(2),false);
    raise exception 'injeção não disparou' using errcode='22000';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'FALHA_INJETADA' then raise; end if;
  end;
  if exists(select 1 from public.assinaturas where cliente_id=pg_temp.atomic_id(3))
     or exists(select 1 from public.assinatura_cobrancas where empresa_id=pg_temp.atomic_id(1)) then
    raise exception 'falha da cobrança deixou registro órfão'; end if;
  perform set_config('hopeos.test_fail_initial_charge','no',true);
  a := ((public.assinatura_vender_paga(pg_temp.atomic_id(1),pg_temp.atomic_id(3),pg_temp.atomic_id(4),
      date '2026-11-16',date '2026-11-16',date '2026-11-16',9490,'base_contratacao',null,'pix',null,pg_temp.atomic_id(2),false)
      ->'assinatura')->>'id')::uuid;
  if (select count(*) from public.assinatura_cobrancas where assinatura_id=a and estado='paga'
      and valor_centavos=9490 and ciclo_inicio=date '2026-11-16' and vencimento=date '2026-11-16'
      and comissao_regra='tabela' and taxa_pct=1.5 and taxa_fixa_centavos=10 and regra_origem='pagamento'
      and created_by=pg_temp.atomic_id(2)) <> 1 then raise exception 'snapshot ou cobrança inválida'; end if;
  begin
    perform public.assinatura_vender_paga(pg_temp.atomic_id(1),pg_temp.atomic_id(3),pg_temp.atomic_id(4),
      date '2026-11-16',date '2026-11-16',date '2026-11-16',9490,'base_contratacao',null,'pix',null,pg_temp.atomic_id(2),false);
    raise exception 'repetição aceitou nova assinatura' using errcode='22000';
  exception when unique_violation then null;
  end;
  if (select count(*) from public.assinaturas where cliente_id=pg_temp.atomic_id(3)) <> 1
     or (select count(*) from public.assinatura_cobrancas where assinatura_id=a) <> 1
  then raise exception 'repetição duplicou registro'; end if;
end $test$;
reset role;
rollback;
```

### Reprodutor HTTP RED (não incluir gate vermelho na main)

```diff
--- a/backend/tests/assinantes-gate.test.js
+++ b/backend/tests/assinantes-gate.test.js
@@ -104,6 +104,28 @@
 const test = (n, f) => tests.push({ n, f });
 const ids = {};
 
+test('ATOMIC venda com pagamento: falha de persistência da cobrança não deixa assinatura', async () => {
+  const P = require('../src/repositories/SupabaseRepository').SupabaseRepository.prototype;
+  const orig = P.insertScoped;
+  const cli = randomUUID();
+  db.clientes.push({ id: cli, empresa_id: A, nome: 'Atomic Test' });
+  P.insertScoped = async function(table, row) {
+    if (table === 'assinatura_cobrancas') throw new Error('falha injetada na persistência');
+    return orig.call(this, table, row);
+  };
+  const body = { clienteId: cli, planoId: SMART, pagamento: { forma: 'pix' } };
+  let r;
+  try { r = await request('POST', '/api/assinaturas', { token: 'h.recep.a', body }); }
+  finally { P.insertScoped = orig; }
+  assert.strictEqual(r.status, 500, r.raw);
+  const after = db.assinaturas.filter(a => a.cliente_id === cli);
+  const retry = await request('POST', '/api/assinaturas', { token: 'h.recep.a', body });
+  const cobrancas = db.assinatura_cobrancas.filter(c => after.some(a => a.id === c.assinatura_id));
+  console.log('ATOMIC rows=' + after.length + ' cobrança=' + cobrancas.length + ' retry=' + retry.status + ' ' + code(retry));
+  assert.strictEqual(after.length, 0, 'assinatura não pode sobreviver à falha de cobrança');
+  assert.strictEqual(retry.status, 201, retry.raw);
+});
+
 test('A01 vender com pagamento: em dia, ciclo de um mês a partir de hoje, valor do plano (nunca o da tela)', async () => {
   const r = await request('POST', '/api/assinaturas', { token: 'h.recep.a', body: { clienteId: CLI1, planoId: SMART, pagamento: { forma: 'pix' }, valorCentavos: 1 } });
   assert.strictEqual(r.status, 201, r.raw);
```
