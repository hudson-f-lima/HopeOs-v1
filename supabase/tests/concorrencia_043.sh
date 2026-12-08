#!/usr/bin/env bash
# D-130 (migration 043): sessões PostgreSQL independentes disputam o mesmo dia de escala.
#   1) duas substituições simultâneas da mesma data serializam: nenhuma linha duplicada e o estado final é o da
#      última confirmada (a segunda vê o resultado da primeira);
#   2) reserva com a versão da escala lida antes da substituição é recusada (HS412 ESCALA_MUDOU);
#   3) a cadeia de eventos (023) continua íntegra.
# A trilha é imutável (013/023): os dados ficam no banco de teste, que o run.sh recria a cada rodada.
set -euo pipefail
DB=${TEST_DB:-hopeos_migrations_test}
q() { psql -v ON_ERROR_STOP=1 -qXtA -d "$DB" "$@"; }
E=e4310000-0000-4000-8000-000000000001
ADM=c4310000-0000-4000-8000-000000000001
P=a4310000-0000-4000-8000-000000000001
S=b4310000-0000-4000-8000-000000000001
TMP043=$(mktemp -d)
trap 'rm -rf -- "$TMP043"' EXIT

q -c "insert into empresas(id,nome) values('$E','Conc043');
insert into app_users(id,email,nome) values('$ADM','adm@conc043','Admin');
insert into empresa_memberships(empresa_id,user_id,role) values('$E','$ADM','admin');
insert into profissionais(id,empresa_id,nome) values('$P','$E','Ana');
insert into servicos(id,empresa_id,nome,duracao_min) values('$S','$E','Corte',30);" >/dev/null
D=$(q -c "select current_date + 3")

# 1) A abre a transação, substitui (horário 09–12) e segura 2 s; B tenta fechar o mesmo dia no meio.
q -c "begin;
select disponibilidade_dias_substituir('$E','$ADM',current_date,array['$D']::date[],
  '[{\"profissionalId\": null, \"excecoes\": [{\"tipo\": \"horario\", \"inicio\": \"09:00\", \"fim\": \"12:00\"}]}]',null);
select pg_sleep(2);
commit;" >"$TMP043/a.out" 2>&1 &
PA=$!
sleep 0.5
INICIO=$(date +%s%N)
q -c "select disponibilidade_dias_substituir('$E','$ADM',current_date,array['$D']::date[],
  '[{\"profissionalId\": null, \"excecoes\": [{\"tipo\": \"fechamento\", \"motivo\": \"Feriado\"}]}]',null);" >"$TMP043/b.out" 2>&1
FIM=$(date +%s%N)
wait "$PA" || { cat "$TMP043/a.out"; echo "FALHOU concorrencia_043: sessão A"; exit 1; }
ESPERA=$(( (FIM - INICIO) / 1000000 ))
[ "$ESPERA" -ge 1000 ] || { echo "FALHOU concorrencia_043: B não esperou A (${ESPERA} ms)"; exit 1; }
LINHAS=$(q -c "select string_agg(tipo || coalesce(':' || inicio::text, ''), ',' order by tipo) from disponibilidade_excecoes
  where empresa_id='$E' and profissional_id is null and data_inicio <= '$D' and data_fim >= '$D'")
[ "$LINHAS" = "fechamento" ] || { echo "FALHOU concorrencia_043: estado final '$LINHAS' (esperado só o fechamento de B)"; exit 1; }
REMOVIDAS_B=$(grep -o '"removidas": \[[^]]*' "$TMP043/b.out" | grep -c '"tipo": "horario"' || true)
[ "$REMOVIDAS_B" -ge 1 ] || { cat "$TMP043/b.out"; echo "FALHOU concorrencia_043: B não viu o horário gravado por A"; exit 1; }

# 2) Reserva com versão antiga, depois de uma nova substituição, é recusada; com a versão atual, passa.
V=$(q -c "select coalesce(max(seq),0) from disponibilidade_eventos where empresa_id='$E'")
q -c "select disponibilidade_dias_substituir('$E','$ADM',current_date,array['$D']::date[],
  '[{\"profissionalId\": null, \"excecoes\": [{\"tipo\": \"horario\", \"inicio\": \"08:00\", \"fim\": \"18:00\"}]}]',null);" >/dev/null
RES=$(q -c "do \$\$ begin
  perform agendamento_criar('$E', jsonb_build_object('profissional_id','$P','servico_id','$S','data','$D','horario','10:00','duracao_min',30,'disp_versao','$V'), false, null, null);
  raise notice 'aceitou';
exception when sqlstate 'HS412' then raise notice 'HS412';
end \$\$;" 2>&1)
case "$RES" in *HS412*) ;; *) echo "FALHOU concorrencia_043: versão antiga aceita ($RES)"; exit 1 ;; esac
V2=$(q -c "select coalesce(max(seq),0) from disponibilidade_eventos where empresa_id='$E'")
q -c "select agendamento_criar('$E', jsonb_build_object('profissional_id','$P','servico_id','$S','data','$D','horario','10:00','duracao_min',30,'disp_versao','$V2'), false, null, null);" >/dev/null

# 3) Cadeia íntegra.
OK=$(q -c "select (disponibilidade_cadeia_conferir('$E')->>'ok')")
[ "$OK" = "true" ] || { echo "FALHOU concorrencia_043: cadeia de eventos quebrada"; exit 1; }
echo "OK concorrencia_043 (B esperou ${ESPERA} ms; estado final = última confirmada; versão antiga → HS412)"
