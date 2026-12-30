-- DRAFT ONLY; executar somente com fixture isolada.
-- IDs sintéticos: profissional ...001, serviços ...002 e ...003, empresa ...010.
-- ...002 começa com valor_centavos 6500, duracao_min 45, comissao_pct 50.
-- ...003 contém valor_centavos 7000, mesmo sem vínculo; serve de testemunha.
do $$
declare
  e constant uuid := '00000000-0000-4000-8000-000000000010';
  p constant uuid := '00000000-0000-4000-8000-000000000001';
  s constant uuid := '00000000-0000-4000-8000-000000000002';
  t constant uuid := '00000000-0000-4000-8000-000000000003';
  r jsonb;
  antes jsonb;
begin
  r := public.profissional_servico_override_ajustar_campos(e,p,s,'{"duracao_min":40}','{"duracao_min":45}');
  assert r->'overrides'->s::text = '{"valor_centavos":6500,"duracao_min":40,"comissao_pct":50}'::jsonb, 'preservar os demais campos';
  assert r->'overrides'->t::text = '{"valor_centavos":7000}'::jsonb, 'preservar outros serviços';
  r := public.profissional_servico_override_ajustar_campos(e,p,s,'{"comissao_pct":0}','{"comissao_pct":50}');
  assert r->'overrides'->s::text = '{"valor_centavos":6500,"duracao_min":40,"comissao_pct":0}'::jsonb, 'zero válido e edição independente';
  r := public.profissional_servico_override_ajustar_campos(e,p,s,'{"duracao_min":40}','{"duracao_min":45}');
  assert r->'overrides'->s::text = '{"valor_centavos":6500,"duracao_min":40,"comissao_pct":0}'::jsonb, 'repetição não modifica outro campo';
  r := public.profissional_servico_override_ajustar_campos(e,p,s,'{"duracao_min":null}','{"duracao_min":40}');
  assert r->'overrides'->s::text = '{"valor_centavos":6500,"comissao_pct":0}'::jsonb, 'restaurar apenas duração';
  antes := r->'overrides';
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"valor_centavos":8000,"comissao_pct":55}','{"valor_centavos":6500,"comissao_pct":50}');
    assert false, 'conflito deveria ser recusado';
  exception when raise_exception then
    assert sqlerrm = 'OVERRIDE_CAMPO_ALTERADO', 'motivo conflito incorreto';
  end;
  assert (select overrides from profissionais where id=p) = antes, 'conflito não escreve nenhum campo';
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"duracao_min":10.5}','{"duracao_min":null}');
    assert false, 'duração fracionária deveria ser recusada';
  exception when raise_exception then
    assert sqlerrm = 'valor de override fora do limite';
  end;
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"comissao_pct":100.01}','{"comissao_pct":0}');
    assert false, 'percentual inválido deveria ser recusado';
  exception when raise_exception then
    assert sqlerrm = 'valor de override fora do limite';
  end;
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"duracao_min":25}','{}');
    assert false, 'ausência de valor esperado seria perigosa';
  exception when raise_exception then
    assert sqlerrm = 'esperado deve corresponder aos campos selecionados';
  end;
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,t,'{"valor_centavos":7500}','{"valor_centavos":7000}');
    assert false, 'serviço sem vínculo deveria ser recusado';
  exception when raise_exception then
    assert sqlerrm like 'servico nao vinculado ao profissional:%';
  end;
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"desconhecido":42}','{"desconhecido":null}');
    assert false, 'campo desconhecido deveria ser recusado';
  exception when raise_exception then
    assert sqlerrm = 'campo de override invalido';
  end;
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"valor_centavos":-1}','{"valor_centavos":6500}');
    assert false, 'preço negativo deveria ser recusado';
  exception when raise_exception then
    assert sqlerrm = 'valor de override fora do limite';
  end;
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"valor_centavos":"0"}','{"valor_centavos":6500}');
    assert false, 'número textual deveria ser recusado';
  exception when raise_exception then
    assert sqlerrm = 'valor de override invalido';
  end;
  assert (select overrides from profissionais where id=p) = antes, 'validação não altera nenhum campo';
  assert not has_function_privilege('anon','public.profissional_servico_override_ajustar_campos(uuid,uuid,uuid,jsonb,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.profissional_servico_override_ajustar_campos(uuid,uuid,uuid,jsonb,jsonb)','execute');
  assert has_function_privilege('service_role','public.profissional_servico_override_ajustar_campos(uuid,uuid,uuid,jsonb,jsonb)','execute');
  r := public.profissional_servico_override_ajustar_campos(e,p,s,'{"valor_centavos":null,"comissao_pct":null}','{"valor_centavos":6500,"comissao_pct":0}');
  assert not ((r->'overrides') ? s::text), 'remover entrada vazia';
  assert r->'overrides'->t::text = '{"valor_centavos":7000}'::jsonb, 'preservar outro serviço';
  -- Alias histórico não pode reaparecer como override após uma suposta restauração.
  r := public.profissional_servico_override_set(e,p,s,'{"duracao_min":45,"duracaoMin":55}',false);
  antes := r->'overrides';
  begin
    perform public.profissional_servico_override_ajustar_campos(e,p,s,'{"duracao_min":null}','{"duracao_min":45}');
    assert false, 'alias legado precisa ser recusado';
  exception when raise_exception then
    assert sqlerrm = 'OVERRIDE_LEGADO_REQUER_NORMALIZACAO';
  end;
  assert (select overrides from profissionais where id=p) = antes, 'alias permanece intacto';
  -- Legado segue substituindo integralmente, sem alteração do contrato.
  r := public.profissional_servico_override_set(e,p,s,'{"duracao_min":45,"valor_centavos":6500}',false);
  r := public.profissional_servico_override_set(e,p,s,'{"duracao_min":40}',false);
  assert r->'overrides'->s::text = '{"duracao_min":40}'::jsonb, 'compatibilidade com substituição explícita antiga';
end $$;
