-- Rollback 043 (D-130). Só remove a função: as exceções que ela gravou são linhas comuns de
-- disponibilidade_excecoes e continuam válidas (e na trilha) sem ela.
begin;
drop function if exists public.disponibilidade_dias_substituir(uuid, uuid, date, date[], jsonb, jsonb);
commit;
