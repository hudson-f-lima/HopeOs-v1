#!/usr/bin/env bash
# Prova a corrida cruzada da migration 031 (D-115): duas sessões simultâneas pedem visitas
# multisserviço em ordem inversa de profissionais (Cliente A: P1+P2 vs Cliente B: P2+P1)
# disputando o mesmo horário. Como agendamento_publico_atendimento_criar ordena as chaves de
# pg_advisory_xact_lock (ORDER BY 1), NÃO há deadlock: exatamente 1 visita vence (2 etapas +
# 1 cliente + 1 evento) e a outra recebe SCHEDULE_CONFLICT (0 etapas, 0 cliente órfão).
set -euo pipefail
DB=${TEST_DB:-hopeos_migrations_test}
q() { psql -v ON_ERROR_STOP=1 -qXtA -d "$DB" "$@"; }
E=e1310000-0000-4000-8000-000000000001
P1=a1310000-0000-4000-8000-000000000001
P2=a1310000-0000-4000-8000-000000000002
S1=b1310000-0000-4000-8000-000000000001
S2=b1310000-0000-4000-8000-000000000002
cleanup() {
  q -c "delete from agendamento_eventos where empresa_id='$E'; delete from agendamentos where empresa_id='$E'; delete from clientes where empresa_id='$E'; delete from servicos where empresa_id='$E'; delete from profissionais where empresa_id='$E'; delete from unidades where empresa_id='$E'; delete from empresas where id='$E';" >/dev/null
}
cleanup
q -c "insert into empresas(id,nome) values('$E','Conc031'); insert into profissionais(id,empresa_id,nome) values('$P1','$E','P1'),('$P2','$E','P2'); insert into servicos(id,empresa_id,nome) values('$S1','$E','Corte'),('$S2','$E','Barba');" >/dev/null

ET_A="[{\"profissional_id\":\"$P1\",\"servico_id\":\"$S1\",\"horario\":\"10:00\",\"duracao_min\":30,\"valor_centavos\":5000},{\"profissional_id\":\"$P2\",\"servico_id\":\"$S2\",\"horario\":\"10:30\",\"duracao_min\":30,\"valor_centavos\":4000}]"
ET_B="[{\"profissional_id\":\"$P2\",\"servico_id\":\"$S2\",\"horario\":\"10:30\",\"duracao_min\":30,\"valor_centavos\":4000},{\"profissional_id\":\"$P1\",\"servico_id\":\"$S1\",\"horario\":\"11:00\",\"duracao_min\":30,\"valor_centavos\":5000}]"
# B usa ordem inversa de profissionais (P2 depois P1) e disputa P2 10:30 com A.
CMD_A="select agendamento_publico_atendimento_criar('$E','5511988881111',null,'{\"nome\":\"Cliente A\"}','2030-06-01','$ET_A',0,'{\"tipo\":\"origem_link_publico\",\"payload\":{}}')->>'grupo_id'"
CMD_B="select agendamento_publico_atendimento_criar('$E','5511988882222',null,'{\"nome\":\"Cliente B\"}','2030-06-01','$ET_B',0,'{\"tipo\":\"origem_link_publico\",\"payload\":{}}')->>'grupo_id'"

OUT_A=$(mktemp) OUT_B=$(mktemp)
( q -c "begin" -c "$CMD_A" -c "select pg_sleep(1.5)" -c "commit" >"$OUT_A" 2>&1 ) &
A=$!
sleep 0.4
set +e
q -c "$CMD_B" >"$OUT_B" 2>&1
B_RC=$?
set -e
wait $A

CLIENTES=$(q -c "select count(*) from clientes where empresa_id='$E'")
HORARIOS=$(q -c "select count(*) from agendamentos where empresa_id='$E'")
EVENTOS=$(q -c "select count(*) from agendamento_eventos where empresa_id='$E'")
CLI_B=$(q -c "select count(*) from clientes where empresa_id='$E' and whatsapp='5511988882222'")
cleanup

if [ "$B_RC" -eq 0 ] || ! grep -q SCHEDULE_CONFLICT "$OUT_B" || grep -qi deadlock "$OUT_A" "$OUT_B" || [ "$CLIENTES" != 1 ] || [ "$HORARIOS" != 2 ] || [ "$EVENTOS" != 1 ] || [ "$CLI_B" != 0 ]; then
  echo "FALHA concorrência pública multisserviço: B_rc=$B_RC clientes=$CLIENTES horarios=$HORARIOS eventos=$EVENTOS cliB=$CLI_B"
  cat "$OUT_A" "$OUT_B"
  exit 1
fi
echo "OK concorrência pública multisserviço: P1+P2 vs P2+P1 → zero deadlock, 1 visita inteira (2 etapas, 1 cliente, 1 evento) e 0 órfão"
