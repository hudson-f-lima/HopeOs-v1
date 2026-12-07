-- Gate 042 D-129. Fixtures sintéticas revertidas, controles negativos reais.
BEGIN;
CREATE FUNCTION pg_temp.erro_042(sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE sql; RETURN 'aceitou'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $$;
INSERT INTO public.empresas(id,nome) VALUES
 ('e0420000-0000-4000-8000-000000000001','A042'),
 ('e0420000-0000-4000-8000-000000000002','B042');
INSERT INTO public.unidades(id,empresa_id,nome) VALUES
 ('d0420000-0000-4000-8000-000000000001','e0420000-0000-4000-8000-000000000001','UA'),
 ('d0420000-0000-4000-8000-000000000002','e0420000-0000-4000-8000-000000000002','UB');
INSERT INTO public.profissionais(id,empresa_id,nome) VALUES
 ('a0420000-0000-4000-8000-000000000001','e0420000-0000-4000-8000-000000000001','P1'),
 ('a0420000-0000-4000-8000-000000000002','e0420000-0000-4000-8000-000000000001','P2');
INSERT INTO public.servicos(id,empresa_id,nome,duracao_min) VALUES
 ('b0420000-0000-4000-8000-000000000001','e0420000-0000-4000-8000-000000000001','S',60);
INSERT INTO public.clientes(id,empresa_id,nome) VALUES
 ('c0420000-0000-4000-8000-000000000001','e0420000-0000-4000-8000-000000000001','C');
INSERT INTO public.unit_resources(id,empresa_id,unidade_id,nome) VALUES
 ('f0420000-0000-4000-8000-000000000001','e0420000-0000-4000-8000-000000000001','d0420000-0000-4000-8000-000000000001','R');
DO $$
DECLARE
 e uuid := 'e0420000-0000-4000-8000-000000000001';
 u uuid := 'd0420000-0000-4000-8000-000000000001';
 p uuid := 'a0420000-0000-4000-8000-000000000001';
 p2 uuid := 'a0420000-0000-4000-8000-000000000002';
 s uuid := 'b0420000-0000-4000-8000-000000000001';
 c uuid := 'c0420000-0000-4000-8000-000000000001';
 r uuid := 'f0420000-0000-4000-8000-000000000001';
 payload jsonb;
 reserva jsonb;
 espera uuid;
 tabela text;
 versao bigint;
BEGIN
 FOREACH tabela IN ARRAY ARRAY['unit_resources','waitlist_entries','gap_fill_offers'] LOOP
   IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.'||tabela))
     OR has_table_privilege('anon','public.'||tabela,'select')
     OR has_table_privilege('authenticated','public.'||tabela,'insert') THEN
     RAISE EXCEPTION 'RLS/privilégios 042 inválidos em %',tabela;
   END IF;
 END LOOP;
 IF has_function_privilege('authenticated','public.gap_fill_offer_claim(uuid,uuid,text,uuid)','execute')
   OR has_function_privilege('anon','public.gap_fill_offer_claim(uuid,uuid,text,uuid)','execute') THEN
   RAISE EXCEPTION 'claim exposto ao cliente';
 END IF;
 IF EXISTS (SELECT 1 FROM public.servicos WHERE id=s
   AND (has_interleave_pause OR pause_start_offset_min IS NOT NULL OR pause_duration_min IS NOT NULL)) THEN
   RAISE EXCEPTION 'defaults split-time ativos';
 END IF;
 IF pg_temp.erro_042(format('UPDATE public.servicos SET has_interleave_pause=true WHERE id=%L',s)) <> '23514'
   OR pg_temp.erro_042(format('UPDATE public.servicos SET has_interleave_pause=true,pause_start_offset_min=40,pause_duration_min=20 WHERE id=%L',s)) <> '23514'
   OR pg_temp.erro_042(format('UPDATE public.servicos SET pause_start_offset_min=1 WHERE id=%L',s)) <> '23514' THEN
   RAISE EXCEPTION 'checks pausa aceitaram combinação inválida';
 END IF;
 IF pg_temp.erro_042(format('INSERT INTO public.unit_resources(empresa_id,unidade_id,nome) VALUES(%L,%L,%L)',
   e,'d0420000-0000-4000-8000-000000000002','cross')) <> '23503' THEN RAISE EXCEPTION 'FK unidade cruzada aceita'; END IF;
 IF pg_temp.erro_042(format('INSERT INTO public.agendamentos(empresa_id,profissional_id,data,horario,duracao_min) VALUES(%L,%L,%L,%L,30)',
   'e0420000-0000-4000-8000-000000000002',p,'2031-06-01','10:00')) <> '23503' THEN
   RAISE EXCEPTION 'profissional de outra empresa aceito no write direto';
 END IF;
 payload := jsonb_build_object('profissional_id',p,'servico_id',s,'cliente_id',c,
   'data','2031-06-01','horario','10:00','duracao_min',60,'unidade_id',u,'resource_id',r);
 reserva := public.agendamento_criar(e,payload);
 IF (reserva->>'is_flexible_pro')::boolean OR reserva->>'resource_id' <> r::text THEN
   RAISE EXCEPTION 'default/escopo recurso inválido';
 END IF;
 BEGIN
   INSERT INTO public.agendamentos(empresa_id,profissional_id,servico_id,data,horario,duracao_min)
     VALUES(e,p,s,'2031-06-01','10:30',30);
   RAISE EXCEPTION 'INSERT direto sobreposto aceito';
 EXCEPTION WHEN SQLSTATE 'HS409' THEN NULL; END;
 BEGIN
   PERFORM public.agendamento_criar(e,payload || jsonb_build_object('profissional_id',p2),true);
   RAISE EXCEPTION 'recurso duplicado aceito mesmo em encaixe forçado';
 EXCEPTION WHEN SQLSTATE 'HS409' THEN NULL; END;
 -- Controle negativo dirigido: com o guard desabilitado apenas nesta subtransação,
 -- a exclusão física do recurso ainda precisa recusar a gravação.
 BEGIN
   ALTER TABLE public.agendamentos DISABLE TRIGGER agendamento_capacity_guard_042;
   INSERT INTO public.agendamentos(empresa_id,unidade_id,profissional_id,servico_id,data,horario,duracao_min,resource_id)
     VALUES(e,u,p2,s,'2031-06-01','10:30',30,r);
   RAISE EXCEPTION 'exclusão física do recurso ausente';
 EXCEPTION WHEN exclusion_violation THEN NULL; END;
 -- O encaixe forçado autorizado continua possível somente para o profissional, sem recurso duplicado.
 PERFORM public.agendamento_criar(e,payload || jsonb_build_object('resource_id',NULL),true);
 IF coalesce(current_setting('hopeos.forcado_042',true),'')='true' THEN
   RAISE EXCEPTION 'exceção forçada vazou após RPC';
 END IF;
 INSERT INTO public.agendamentos(empresa_id,profissional_id,servico_id,data,horario,duracao_min)
   VALUES(e,p2,s,'2031-06-01','12:00',30) RETURNING id INTO espera;
 BEGIN
   UPDATE public.agendamentos SET profissional_id=p,horario='10:00' WHERE id=espera;
   RAISE EXCEPTION 'UPDATE direto sobreposto aceito';
 EXCEPTION WHEN SQLSTATE 'HS409' THEN NULL; END;
 INSERT INTO public.waitlist_entries(empresa_id,unidade_id,cliente_id,servico_id,profissional_id,janela_inicio,janela_fim)
   VALUES(e,u,c,s,p,'2031-06-02 00:00Z','2031-06-03 00:00Z') RETURNING id INTO espera;
 SELECT coalesce(max(seq),0) INTO versao FROM public.disponibilidade_eventos WHERE empresa_id=e;
 INSERT INTO public.gap_fill_offers(empresa_id,unidade_id,waitlist_entry_id,slot_token,profissional_id,data,horario,duracao_min,disp_versao,expires_at)
   VALUES(e,u,espera,repeat('a',64),p,'2031-06-02','10:00',60,versao,clock_timestamp()+interval '10 minutes');
 reserva := public.gap_fill_offer_claim(e,u,repeat('a',64));
 IF NOT EXISTS (SELECT 1 FROM public.gap_fill_offers WHERE slot_token=repeat('a',64) AND status='claimed'
    AND claimed_agendamento_id=(reserva->>'id')::uuid)
   OR NOT EXISTS (SELECT 1 FROM public.waitlist_entries WHERE id=espera AND status='atendida') THEN
   RAISE EXCEPTION 'claim e reserva não confirmaram juntos';
 END IF;
 BEGIN
   PERFORM public.gap_fill_offer_claim(e,u,repeat('a',64));
   RAISE EXCEPTION 'token consumido duas vezes';
 EXCEPTION WHEN SQLSTATE 'HS409' THEN
   IF SQLERRM <> 'Horário não está mais disponível' THEN RAISE; END IF;
 END;
 -- Controle negativo de versão e expiração deixa oferta e espera intactas.
 INSERT INTO public.waitlist_entries(empresa_id,unidade_id,cliente_id,servico_id,janela_inicio,janela_fim)
   VALUES(e,u,c,s,'2031-06-03 00:00Z','2031-06-04 00:00Z') RETURNING id INTO espera;
 INSERT INTO public.gap_fill_offers(empresa_id,unidade_id,waitlist_entry_id,slot_token,profissional_id,data,horario,duracao_min,disp_versao,expires_at)
   VALUES(e,u,espera,repeat('b',64),p,'2031-06-03','10:00',60,versao+1,clock_timestamp()+interval '10 minutes');
 BEGIN
   PERFORM public.gap_fill_offer_claim(e,u,repeat('b',64));
   RAISE EXCEPTION 'versão obsoleta aceita';
 EXCEPTION WHEN SQLSTATE 'HS409' THEN NULL; END;
 IF EXISTS (SELECT 1 FROM public.agendamentos WHERE empresa_id=e AND data='2031-06-03')
   OR NOT EXISTS(SELECT 1 FROM public.gap_fill_offers WHERE slot_token=repeat('b',64) AND status='open') THEN
   RAISE EXCEPTION 'falha de versão deixou gravação parcial';
 END IF;
 UPDATE public.gap_fill_offers SET created_at=clock_timestamp()-interval '2 minutes', expires_at=clock_timestamp()-interval '1 minute'
   WHERE slot_token=repeat('b',64);
 BEGIN
   PERFORM public.gap_fill_offer_claim(e,u,repeat('b',64));
   RAISE EXCEPTION 'oferta expirada aceita';
 EXCEPTION WHEN SQLSTATE 'HS409' THEN NULL; END;
END $$;
-- RLS comportamental com grant temporário e JWT real da fixture. Nada persiste no rollback.
INSERT INTO auth.users(id,email) VALUES ('90420000-0000-4000-8000-000000000001','gate042@example.invalid');
INSERT INTO public.empresa_memberships(id,empresa_id,user_id,role,status)
 VALUES('90420000-0000-4000-8000-000000000002','e0420000-0000-4000-8000-000000000001','90420000-0000-4000-8000-000000000001','recepcao','ativo');
INSERT INTO public.membership_units VALUES ('90420000-0000-4000-8000-000000000002','d0420000-0000-4000-8000-000000000001');
INSERT INTO public.unit_resources(empresa_id,unidade_id,nome)
 VALUES ('e0420000-0000-4000-8000-000000000002','d0420000-0000-4000-8000-000000000002','fora');
GRANT SELECT ON public.unit_resources, public.waitlist_entries, public.gap_fill_offers TO authenticated;
GRANT INSERT ON public.agendamentos TO authenticated;
SELECT set_config('request.jwt.claim.sub','90420000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.unit_resources) <> 1
   OR EXISTS(SELECT 1 FROM public.waitlist_entries WHERE empresa_id <> 'e0420000-0000-4000-8000-000000000001')
   OR EXISTS(SELECT 1 FROM public.gap_fill_offers WHERE empresa_id <> 'e0420000-0000-4000-8000-000000000001')
   THEN RAISE EXCEPTION 'RLS vazou empresa/unidade'; END IF;
END $$;
SELECT set_config('hopeos.forcado_042','true',true);
DO $$ BEGIN
 BEGIN
   INSERT INTO public.agendamentos(empresa_id,profissional_id,servico_id,data,horario,duracao_min)
     VALUES('e0420000-0000-4000-8000-000000000001','a0420000-0000-4000-8000-000000000001',
       'b0420000-0000-4000-8000-000000000001','2031-06-01','10:00',30);
   RAISE EXCEPTION 'GUC de usuário contornou a proteção de profissional';
 EXCEPTION WHEN SQLSTATE 'HS409' THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
