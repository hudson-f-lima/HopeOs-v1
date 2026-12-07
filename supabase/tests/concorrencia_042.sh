#!/usr/bin/env bash
# D-129: sessões PostgreSQL independentes disputam o mesmo profissional/recurso.
set -euo pipefail
DB=${TEST_DB:-hopeos_migrations_test}
q() { psql -v ON_ERROR_STOP=1 -qXtA -d "$DB" "$@"; }
E=e1420000-0000-4000-8000-000000000001
U=d1420000-0000-4000-8000-000000000001
P1=a1420000-0000-4000-8000-000000000001
P2=a1420000-0000-4000-8000-000000000002
S=b1420000-0000-4000-8000-000000000001
C1=c1420000-0000-4000-8000-000000000001
C2=c1420000-0000-4000-8000-000000000002
R=f1420000-0000-4000-8000-000000000001
W1=91420000-0000-4000-8000-000000000001
W2=91420000-0000-4000-8000-000000000002
T1=$(printf 'a%.0s' {1..64})
T2=$(printf 'b%.0s' {1..64})
TMP042=$(mktemp -d)
cleanup() {
 q -c "drop trigger if exists conc042_pausa on public.agendamentos; drop function if exists public.conc042_pausa();
delete from gap_fill_offers where empresa_id='$E';
 delete from waitlist_entries where empresa_id='$E';
 delete from agendamento_eventos where empresa_id='$E';
 delete from agendamentos where empresa_id='$E';
 delete from unit_resources where empresa_id='$E';
 delete from clientes where empresa_id='$E';
 delete from servicos where empresa_id='$E';
 delete from profissionais where empresa_id='$E';
 delete from unidades where empresa_id='$E';
 delete from empresas where id='$E';" >/dev/null
}
finish() { cleanup; rm -rf -- "$TMP042"; }
trap finish EXIT
cleanup
q -c "insert into empresas(id,nome) values('$E','Conc042');
insert into unidades(id,empresa_id,nome) values('$U','$E','U');
insert into profissionais(id,empresa_id,nome) values('$P1','$E','P1'),('$P2','$E','P2');
insert into servicos(id,empresa_id,nome,duracao_min) values('$S','$E','S',60);
insert into clientes(id,empresa_id,nome) values('$C1','$E','C1'),('$C2','$E','C2');
insert into unit_resources(id,empresa_id,unidade_id,nome) values('$R','$E','$U','R');" >/dev/null
for caso in espera_espera espera_publico recurso_duplo espera_profissional espera_insert_direto; do
 q -c "delete from gap_fill_offers where empresa_id='$E'; delete from waitlist_entries where empresa_id='$E';
 delete from agendamento_eventos where empresa_id='$E'; delete from agendamentos where empresa_id='$E';" >/dev/null
 pro2=$P1
 recurso=NULL
 if [ "$caso" = recurso_duplo ]; then pro2=$P2; recurso="'$R'"; fi
 q -c "insert into waitlist_entries(id,empresa_id,unidade_id,cliente_id,servico_id,janela_inicio,janela_fim)
 values('$W1','$E','$U','$C1','$S','2032-06-01 00:00Z','2032-06-02 00:00Z'),
 ('$W2','$E','$U','$C2','$S','2032-06-01 00:00Z','2032-06-02 00:00Z');
 insert into gap_fill_offers(empresa_id,unidade_id,waitlist_entry_id,slot_token,profissional_id,data,horario,duracao_min,resource_id,disp_versao,expires_at)
 values('$E','$U','$W1','$T1','$P1','2032-06-01','10:00',60,$recurso,0,clock_timestamp()+interval '10 minutes'),
 ('$E','$U','$W2','$T2','$pro2','2032-06-01','10:00',60,$recurso,0,clock_timestamp()+interval '10 minutes');" >/dev/null
 cmd_a="select gap_fill_offer_claim('$E','$U','$T1')"
 cmd_b="select gap_fill_offer_claim('$E','$U','$T2')"
 if [ "$caso" = espera_publico ]; then
   cmd_b="select agendamento_publico_criar('$E','5511999994242',null,'{\"nome\":\"Publico042\"}',
   '{\"profissional_id\":\"$P1\",\"servico_id\":\"$S\",\"data\":\"2032-06-01\",\"horario\":\"10:00\",\"duracao_min\":60,\"disp_versao\":0}',
   '{\"tipo\":\"origem_link_publico\",\"payload\":{}}')"
 fi
 if [ "$caso" = espera_profissional ]; then
   cmd_b="select agendamento_criar('$E','{\"profissional_id\":\"$P1\",\"servico_id\":\"$S\",\"data\":\"2032-06-01\",\"horario\":\"10:00\",\"duracao_min\":60,\"disp_versao\":0}')"
 fi
 if [ "$caso" = espera_insert_direto ]; then
   cmd_b="insert into agendamentos(empresa_id,profissional_id,servico_id,data,horario,duracao_min)
     values('$E','$P1','$S','2032-06-01','10:00',60)"
 fi
 (
   q -c "set application_name='conc042_vencedor'; begin; set local role service_role;
   $cmd_a; select pg_sleep(2); commit" >"$TMP042/a" 2>&1
 ) &
 pid_a=$!
 # Barreira observável: A já gravou a reserva, segura a transação aberta e ainda não commitou.
 pronto=0
 for tentativa in {1..100}; do
   if [ "$(q -c "select count(*) from pg_stat_activity where application_name='conc042_vencedor' and wait_event='PgSleep'")" = 1 ]; then pronto=1; break; fi
   sleep 0.05
 done
 if [ "$pronto" != 1 ]; then cat "$TMP042/a"; echo "FALHA barreira 042"; wait "$pid_a"; exit 1; fi
 set +e
 papel="set role service_role;"
 if [ "$caso" = espera_insert_direto ]; then papel=""; fi
 q -c "$papel $cmd_b" >"$TMP042/b" 2>&1
 rc_b=$?
 wait "$pid_a"
 rc_a=$?
 set -e
 bookings=$(q -c "select count(*) from agendamentos where empresa_id='$E'")
 claims=$(q -c "select count(*) from gap_fill_offers where empresa_id='$E' and status='claimed'")
 open=$(q -c "select count(*) from gap_fill_offers where empresa_id='$E' and status='open'")
 atendidas=$(q -c "select count(*) from waitlist_entries where empresa_id='$E' and status='atendida'")
 orfaos=$(q -c "select count(*) from clientes where empresa_id='$E' and whatsapp='5511999994242'")
 if [ "$rc_a" != 0 ] || [ "$rc_b" = 0 ] || [ "$bookings" != 1 ] || [ "$claims" != 1 ] || [ "$open" != 1 ] || [ "$atendidas" != 1 ] || [ "$orfaos" != 0 ] ||
   ! grep -q 'Horário não está mais disponível' "$TMP042/b"; then
   cat "$TMP042/a" "$TMP042/b"
   echo "FALHA 042 $caso a=$rc_a b=$rc_b reservas=$bookings claims=$claims open=$open atendidas=$atendidas orfaos=$orfaos"
   exit 1
 fi
 echo "OK 042 $caso: 1 reserva, 1 claim, perdedor recusado e sem órfãos"
done


# Regressão de deadlock entre visitas legadas (versão opcional NULL), dias distintos e profissionais inversos.
# Um trigger temporário pausa a primeira etapa, expondo a inversão que o lock por empresa fecha.
q <<SQL >/dev/null
create function public.conc042_pausa() returns trigger language plpgsql as \$\$
begin
 if new.empresa_id='$E' and new.grupo_seq=1 then perform pg_sleep(0.6); end if;
 return new;
end \$\$;
create trigger conc042_pausa after insert on public.agendamentos for each row execute function public.conc042_pausa();
SQL
multia='[{"profissional_id":"'$P1'","servico_id":"'$S'","horario":"10:00","duracao_min":30},{"profissional_id":"'$P2'","servico_id":"b1420000-0000-4000-8000-000000000002","horario":"10:30","duracao_min":30}]'
multib='[{"profissional_id":"'$P2'","servico_id":"'$S'","horario":"10:00","duracao_min":30},{"profissional_id":"'$P1'","servico_id":"b1420000-0000-4000-8000-000000000002","horario":"10:30","duracao_min":30}]'
q -c "insert into servicos(id,empresa_id,nome) values('b1420000-0000-4000-8000-000000000002','$E','S2')" >/dev/null
(q -c "set role service_role; select agendamento_publico_atendimento_criar('$E','5511999994243',null,'{\"nome\":\"Multia\"}','2032-06-03','$multia',null,'{\"tipo\":\"origem_link_publico\"}')" >"$TMP042/multia" 2>&1) &
pid_a=$!
(q -c "set role service_role; select agendamento_publico_atendimento_criar('$E','5511999994244',null,'{\"nome\":\"Multib\"}','2032-06-04','$multib',null,'{\"tipo\":\"origem_link_publico\"}')" >"$TMP042/multib" 2>&1) &
pid_b=$!
set +e
wait "$pid_a"; rc_a=$?
wait "$pid_b"; rc_b=$?
set -e
q -c "drop trigger conc042_pausa on public.agendamentos; drop function public.conc042_pausa()" >/dev/null
if [ "$rc_a" != 0 ] || [ "$rc_b" != 0 ] ||
 [ "$(q -c "select count(*) from agendamentos where empresa_id='$E' and data in ('2032-06-03','2032-06-04')")" != 4 ]; then
 cat "$TMP042/multia" "$TMP042/multib"
 echo "FALHA 042 visitas inversas em dias distintos"
 exit 1
fi
echo "OK 042 visitas inversas em dias distintos: ambas confirmam sem deadlock"

# Executa o rollback verdadeiro com dados operacionais e verifica o guard antes de qualquer DDL.
set +e
q -f supabase/rollback/042_down.sql >"$TMP042/rollback" 2>&1
rollback_rc=$?
set -e
if [ "$rollback_rc" = 0 ] || ! grep -q 'rollback 042 bloqueado' "$TMP042/rollback" ||
  [ "$(q -c "select count(*) from gap_fill_offers where empresa_id='$E' and status='claimed'")" != 1 ]; then
  cat "$TMP042/rollback"
  echo "FALHA rollback042 com dados operacionais"
  exit 1
fi
echo "OK 042 rollback real recusado com claim operacional e schema preservado"
