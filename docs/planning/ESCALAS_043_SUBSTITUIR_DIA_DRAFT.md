# Migration 043 — substituir o dia de escala numa transação (DRAFT ONLY)

> **Desenho aprovado pelo Owner em 2026-12-08 (D-130).** Implementado em `supabase/migrations/043_escala_dias_substituir.sql`
> com rollback, gate, concorrência e lock. Pela D-010, o merge na `main` aplica a 043 em produção.

## 1. Problema
O redesenho de Escalas (auditoria de 2026-12-07, mockup "Bidirecional Booksy + Ficha") troca as 4 intenções e o
lote por **uma folha liga/desliga preenchida com o estado do dia**. Salvar essa folha significa "o dia passa a ser
assim". Hoje o banco só sabe **criar** exceção (`disponibilidade_excecoes_criar`, 013:210) e **remover/encurtar uma
por vez** (023:115-178). Editar um dia que já tem exceção exigiria remover e depois criar em chamadas separadas:

- se a segunda chamada falha, o dia fica pela metade (ex.: horário especial removido e equipe não gravada);
- entre as duas chamadas o link público lê um estado intermediário (a `disp_versao` muda duas vezes);
- intervalos que atravessam a data (férias 01–06/01 editadas só no dia 03) não têm como ser fatiados.

## 2. Escopo exato (um tema)
Uma RPC nova. **Sem tabela nova, sem coluna nova, sem mudança de constraint, sem mudança nas funções 013/015/023.**

```
public.disponibilidade_dias_substituir(
  p_empresa_id uuid,
  p_actor_id   uuid,
  p_hoje       date,      -- "hoje" do app (APP_TIMEZONE), calculado no backend
  p_datas      date[],    -- 1..92 datas, sem repetição
  p_alvos      jsonb,     -- [{ "profissionalId": uuid|null, "excecoes": [ {tipo,inicio,fim,motivo}, ... ] }]
  p_decisoes   jsonb      -- decisões de conflito (mesmo formato de hoje)
) returns jsonb           -- { removidas: [...], criadas: [...], fatiadas: [...], versao: bigint }
```

Semântica, para cada **alvo** (unidade = `profissionalId null`, ou um profissional) e cada **data**:
1. **Gerenciado pela folha:** unidade → `horario`, `fechamento`; profissional → `horario`, `ausencia`.
   `bloqueio` (trecho do dia) **nunca** é tocado por esta função: continua com remover/encurtar da 023.
2. Toda exceção gerenciada do alvo que **cobre a data** sai daquela data:
   - se cobre só a data → removida;
   - se é um intervalo maior → **fatiada**: a linha original é removida e recriada como "antes" e/ou "depois"
     da data, com o mesmo tipo, horas, motivo e `created_by` original (autoria preservada).
3. As `excecoes` do alvo são gravadas para a data (uma linha por período). Lista vazia = **o dia volta ao padrão**
   (escala semanal), que é como a folha representa "desfazer a exceção".
4. Tudo numa transação; se qualquer passo falha, nada muda.

## 3. Regras de proteção (no banco, não só na tela)
| Regra | Comportamento | Erro |
|---|---|---|
| Ator com vínculo ativo na empresa | Igual a 013/023 | `P0001` |
| Profissional de outro tenant | Recusa | `P0002` |
| **Passado (`R-01`, M13)** | Qualquer data `< p_hoje` recusa a chamada inteira; fatiar nunca altera trecho `< p_hoje` | `P0001` |
| `p_hoje` adulterado | Precisa estar entre `current_date - 1` e `current_date + 1` (tolerância de fuso UTC × São Paulo) | `22023` |
| **D-046 (Salão-Parceiro)** | Exceção que o próprio profissional marcou (`disponibilidade_excecao_do_profissional`) e que cobre a data: recusa, salvo se o ator é esse profissional | `P0001` |
| Limites | 1–92 datas, 1–50 alvos, até 2.000 linhas novas | `22023` |
| Payload | Tipo compatível com o alvo; horas válidas (`fim > inicio`); motivo ≤ 200 | `22023` |

As constraints da 013 (`ck_disp_exc_alvo`, `ck_disp_exc_tipo_horas`, `ck_disp_exc_datas`) continuam valendo e
são a segunda linha de defesa.

## 4. Concorrência e versão
- Trava única e na mesma ordem das funções existentes: `perform 1 from empresas where id = p_empresa_id for update`.
  Sem advisory lock novo; duas edições do mesmo dia serializam e a segunda vê o resultado da primeira.
- Trilha: **um** evento `excecao_remover` (com tudo que saiu, inclusive as linhas originais fatiadas) e **um**
  `excecao_criar` (com tudo que entrou, inclusive os pedaços recriados), na mesma transação. Ações já aceitas pela
  check da 023; a cadeia SHA-256 (023) encadeia os dois. `escalaHistorica.js` só lê `semanal_definir`: M13 não muda.
- `disp_versao` (maior `seq`) muda uma vez por chamada, do ponto de vista de quem lê depois do commit: o link público
  com versão antiga recebe `HS412 ESCALA_MUDOU`, como hoje.
- Chamada sem nenhuma mudança efetiva (nada a remover e nada a criar) não grava evento e devolve `versao` atual.

## 5. Acesso
`security definer`, `set search_path = pg_catalog, public`, `revoke all ... from public, anon, authenticated`,
`grant execute ... to service_role`. Tabelas continuam sem `insert/update/delete` direto para `service_role` (013).

## 6. Backend (mesmo PR da migration)
- Rota `PUT /api/disponibilidade/dias` com `authorize('escala:editar')`; exige também `unidade:horario` quando há
  alvo unidade e `escala:bloquear` quando há `ausencia`. Tenant só de `req.auth.empresa_id`; `p_hoje = todayStr()`.
- Conflitos com agendamentos: o backend calcula antes de chamar a RPC, com o mesmo helper de hoje
  (`409 CONFLITOS_PENDENTES` + `afetados`; decisão `manter` exige `escala:conflitos`).
- `SupabaseRepository.substituirDias` (`.rpc`) e espelho **idêntico** em `memoryBackend.js` (mesmos erros e mesma
  fatia), traduzindo `P0001/P0002/22023` como os outros erros da disponibilidade.
- Nada muda nas rotas atuais (`/excecoes`, `/dia-especial`, `/lote`) neste PR.

## 7. Provas
- `supabase/tests/gate_043.sql`: caminho feliz (cria, troca, volta ao padrão), fatia de intervalo (antes e depois),
  `bloqueio` intocado, passado recusado, `p_hoje` adulterado, D-046 (gestão recusada × o próprio profissional
  aceito), tenant cruzado, `anon`/`authenticated` sem `execute`, limites, atomicidade (erro no meio não deixa
  resto), cadeia de eventos conferida (`disponibilidade_cadeia_conferir`).
- `supabase/tests/concorrencia_043.sh`: duas substituições simultâneas do mesmo dia → nenhuma linha duplicada,
  estado final = a última confirmada; substituição × reserva pública com `disp_versao` antiga → `HS412`.
- `WITH_ROLLBACK=1 supabase/tests/run.sh` (001–043, rollback, reaplica).
- Gate offline `disponibilidade-gate` com paridade memória × contrato e controle negativo (sem a trava de passado,
  o teste cai).

## 8. Rollback (`supabase/rollback/043_down.sql`)
`drop function public.disponibilidade_dias_substituir(uuid, uuid, date, date[], jsonb, jsonb);` Não há dado novo
para limpar: as linhas criadas são exceções comuns e seguem válidas sem a função.

## 9. Fora do escopo
Redesenho da tela (PRs A–D da auditoria), mudança de tabela, fuso por unidade (F4), `unidade_id` efetivo nas
tabelas de disponibilidade.

## 10. Decisões para o Owner revisar
1. **Lista vazia = volta ao padrão** (em vez de exigir uma exceção "padrão" explícita).
2. **Fatiar intervalos** que atravessam a data (em vez de recusar a edição desses dias).
3. **Exceção marcada pelo profissional bloqueia a chamada inteira** (em vez de pular só aquele alvo).
4. **`bloqueio` fica fora da folha** (continua com remover/encurtar da 023).
