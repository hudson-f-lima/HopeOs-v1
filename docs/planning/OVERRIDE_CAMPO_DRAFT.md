# #316 P0.2 — Alteração atômica de campo de serviço

**DRAFT ONLY / laboratório.** Sem migration numerada, alteração da RPC 006, API, PWA ou configuração real. Não publicar antes da prova PostgreSQL 17 nativa, compatibilidade, auditoria e autorização correspondente.

## Contrato

O PATCH existente substitui o objeto completo (inclusive remoção integral explícita); não mudar seu significado para clientes antigos. Proposta: no mesmo endpoint, ação explícita `acao: "ajustar_campos"`, com `alteracoes` e `esperado` contendo os mesmos campos selecionados. Ausência preserva; null restaura a herança; zero explícito preserva valor zero. Caso o campo contenha alias legado, recusar ajuste/restauração até normalização comprovada, sem esconder override efetivo. O esperado é o **override gravado**, não o valor efetivo herdado; ausência é representada por null. A API continua exigindo a mesma autorização, escopo, validação e guarda de dinheiro próprio já existentes. Um novo contrato só será habilitado depois de seu backend de banco; nenhuma alteração silenciosa da API antiga.

O adaptador abaixo compõe a atualização dentro do lock existente sobre o profissional e delega a gravação e validação do vínculo à RPC 006. Alterações independentes preservam umas às outras; conflito de mesmo campo retorna erro sem escrever. Repetir a intenção já aplicada é idempotente no estado; se houver nova mudança incompatível, exige reler, sem reenvio automático. A remoção de todos os campos personalizados selecionados elimina somente a entrada vazia desse serviço.

```sql
create or replace function public.profissional_servico_override_ajustar_campos(
  p_empresa_id uuid,
  p_profissional_id uuid,
  p_servico_id uuid,
  p_alteracoes jsonb,
  p_esperado jsonb
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_overrides jsonb;
  v_atual jsonb;
  v_novo jsonb;
  v_campo text;
  v_valor jsonb;
  v_num numeric;
begin
  if p_empresa_id is null or p_profissional_id is null or p_servico_id is null then
    raise exception 'identificadores obrigatorios' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_alteracoes) is distinct from 'object'
     or jsonb_typeof(p_esperado) is distinct from 'object'
     or p_alteracoes = '{}'::jsonb then
    raise exception 'alteracoes e esperado devem ser objetos nao vazios' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_object_keys(p_alteracoes) as k(campo) where not (p_esperado ? k.campo))
     or exists (select 1 from jsonb_object_keys(p_esperado) as k(campo) where not (p_alteracoes ? k.campo)) then
    raise exception 'esperado deve corresponder aos campos selecionados' using errcode = 'P0001';
  end if;
  -- Valida todo o pedido antes de calcular ou escrever.
  for v_campo, v_valor in select key, value from jsonb_each(p_alteracoes) loop
    if v_campo not in ('valor_centavos', 'duracao_min', 'comissao_pct') then
      raise exception 'campo de override invalido' using errcode = 'P0001';
    end if;
    if v_valor <> 'null'::jsonb then
      if jsonb_typeof(v_valor) <> 'number' then
        raise exception 'valor de override invalido' using errcode = 'P0001';
      end if;
      v_num := (v_valor #>> '{}')::numeric;
      if (v_campo = 'valor_centavos' and (v_num < 0 or v_num <> trunc(v_num) or v_num > 9007199254740991))
         or (v_campo = 'duracao_min' and (v_num < 5 or v_num > 480 or v_num <> trunc(v_num)))
         or (v_campo = 'comissao_pct' and (v_num < 0 or v_num > 100)) then
        raise exception 'valor de override fora do limite' using errcode = 'P0001';
      end if;
    end if;
  end loop;
  select coalesce(overrides, '{}'::jsonb) into v_overrides
  from profissionais
  where id = p_profissional_id and empresa_id = p_empresa_id and ativo is not false
  for update;
  if not found then
    raise exception 'profissional nao encontrado ou inativo' using errcode = 'P0001';
  end if;
  v_atual := coalesce(v_overrides -> p_servico_id::text, '{}'::jsonb);
  if jsonb_typeof(v_atual) <> 'object' then
    raise exception 'override atual invalido' using errcode = 'P0001';
  end if;
  v_novo := v_atual;
  for v_campo, v_valor in select key, value from jsonb_each(p_alteracoes) loop
    -- Um alias antigo poderia voltar a prevalecer ao restaurar o canônico.
    if (v_campo = 'valor_centavos' and v_atual ? 'valorCentavos')
       or (v_campo = 'duracao_min' and (v_atual ? 'duracaoMin' or v_atual ? 'duracao'))
       or (v_campo = 'comissao_pct' and v_atual ? 'comissaoPct') then
      raise exception 'OVERRIDE_LEGADO_REQUER_NORMALIZACAO' using errcode = 'P0001';
    end if;
    if coalesce(v_atual -> v_campo, 'null'::jsonb) is distinct from p_esperado -> v_campo
       and coalesce(v_atual -> v_campo, 'null'::jsonb) is distinct from v_valor then
      raise exception 'OVERRIDE_CAMPO_ALTERADO' using errcode = 'P0001';
    end if;
    if v_valor = 'null'::jsonb then
      v_novo := v_novo - v_campo;
    else
      v_novo := jsonb_set(v_novo, array[v_campo], v_valor, true);
    end if;
  end loop;
  -- A função canônica revalida serviço ativo/vínculo e escreve sob o mesmo lock.
  return public.profissional_servico_override_set(
    p_empresa_id, p_profissional_id, p_servico_id, v_novo, v_novo = '{}'::jsonb
  );
end;
$$;
revoke all on function public.profissional_servico_override_ajustar_campos(uuid, uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.profissional_servico_override_ajustar_campos(uuid, uuid, uuid, jsonb, jsonb) to service_role;
```

## Homologação

O laboratório `supabase/tests/lab_override_campo.sql` pressupõe banco descartável com fixture sintética de `supabase/tests/lab_override_campo_fixture.sql` e apenas a função canônica extraída da migration 006. Em banco descartável vazio: executar fixture, extrair/aplicar somente a função de override da 006 (inclusive grants), executar o bloco SQL acima e depois a prova. A fixture reduzida não prova RLS nem concorrência de conexões. Não registrar no runner de produção, não numerar migration ainda. Provar os casos de preservação, restauração, zero explícito, conflito, retorno após resposta perdida, validação integral e permissão. Além dos testes sequenciais, provar duas transações reais concorrentes no PG17 e o comportamento com o PATCH anterior. Backend, validação de DTO, tratamento de conflito, refresh do editor, offline, testes HTTP/E2E e intervenção de duas janelas são a próxima fatia; não disponibilizar o novo comando até essas provas. Roll-forward preferencial; não remover ou alterar a função antiga.

### Evidência focal (30/12/2026 UTC)
- Base `29107a0`. RED: chamada da RPC 006 existente com somente duração retornou `{"duracao_min":40}`, descartando preço e comissão. É a semântica do contrato legado, não um defeito da operação de substituição integral.
- GREEN: PGlite 0.3.14, PostgreSQL 17.5 WASM, banco novo em memória, 23 asserções executadas + 9 controles negativos recusados; sem cliente/banco real. Não equivale a PostgreSQL 17 nativo, RLS real nem teste de duas conexões.
- Próxima prova: PostgreSQL 17 nativo, concorrência entre sessões, migração aditiva e recuperação; API/UI em fatia separada. Sem ativação.
