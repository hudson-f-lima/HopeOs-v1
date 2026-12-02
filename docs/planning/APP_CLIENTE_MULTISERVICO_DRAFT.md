# Múltiplos serviços no App Cliente — desenho técnico (`DRAFT ONLY`)

**Status (2026-12-01): APROVADO PARA ONDA 1 (D-115) — migration `031` autorizada formalmente pelo Platform Owner em 2026-12-01.** O SQL canônico e executável vive em `supabase/migrations/031_agendamento_publico_multiservico.sql` (o SQL da §5 abaixo permanece como registro histórico de desenho).
**Base analisada:** `main` @ `b0f5308` (pós-D-114). Nenhuma tabela nova; a evolução reaproveita `AtendimentoEngine` (`D-040`/`D-055`), `grupo_id`/`grupo_seq` (`001`/`019`), `agendamento_acessos` (`017`) e o padrão atômico da `026`/`027` via **3 funções RPC na migration `031` (D-115)**.
**Origem:** [`docs/planning/APP_CLIENTE_ARQUITETURA.md`](APP_CLIENTE_ARQUITETURA.md) ("uma janela para a visita inteira") e telas `03 · Carrinho de serviços` / `04 · Profissional e horário` do Figma.
**Convenção:** **Fato** traz `arquivo:linha`. **Inferência** decorre dos fatos. **Hipótese** precisa de validação.

---

## 1. Fatos do código atual

| # | Fato | Classe | Evidência |
|---|---|---|---|
| F1 | O motor puro de múltiplos serviços já existe: calcula duração/preço por override, combinações com 1 profissional (sem buffer entre etapas do mesmo grupo), sequência entre profissionais sem espera (âncoras D-055) e fracionado até `empresas.atendimento_espera_max_min`, com teto `LIMITE_AVALIACOES = 20000` e validação determinística (`validarEtapas`) | `REAL` | `backend/src/engines/AtendimentoEngine.js:18-102` |
| F2 | A RPC `atendimento_criar` já grava 1 a 6 etapas atomicamente sob `grupo_id` + `grupo_seq`, com `pg_advisory_xact_lock` em ordem fixa por `(empresa_id, profissional_id, data)` (sem deadlock) e sem buffer entre etapas do mesmo grupo | `REAL` | `supabase/migrations/019_atendimento_multiservico.sql:26-133` |
| F3 | O link público atual aceita apenas **um único `servicoId`** em `GET /slots` e `POST /agendar/:slug` | `PARCIAL` | `backend/src/routes/publicBooking.js:39,371-373` |
| F4 | `agendamento_publico_criar` (`027`) trava por `(empresa_id, chave_numero_br)` e cria cliente + 1 agendamento + evento `origem_link_publico` na mesma transação, conferindo `disp_versao` (`026`) | `REAL` | `supabase/migrations/027_agendamento_atomico.sql:42-98` |
| F5 | `atendimento_criar` (`019`) exige `cliente_id` pré-existente, **não** trava por número de telefone, **não** grava `agendamento_eventos` na mesma transação e **não** confere `disp_versao` (`026`) | `PARCIAL` | `supabase/migrations/019_atendimento_multiservico.sql:26-133` |
| F6 | `agendamento_acessos` (`017`) vincula 1 token SHA-256 a 1 `agendamento_id`; no `meu-horario.html`, `/confirmar`, `/cancelar` e `/remarcar` operam sobre esse único registro | `PARCIAL` | `supabase/migrations/017_agendamento_acessos.sql:14-27`, `publicBooking.js:683-795` |
| F7 | `online_max_futuros` (padrão 2) conta **linhas** em `agendamentos`, não visitas (`grupo_id`) | `PARCIAL` | `backend/src/routes/publicBooking.js:416-418` |
| F8 | `agendamento_push` (`020`) aponta para `agendamento_acessos.id`, com idempotência `UNIQUE (agendamento_id, tipo, canal)` | `REAL` | `supabase/migrations/020_lembretes_push.sql`, `ServicoLembretes.js:51` |
| F9 | `versaoOferta` (D-068) é hash SHA-256 das condições da oferta única; qualquer mudança antes do POST retorna `409 OFERTA_ALTERADA` sem gravar | `REAL` | `backend/src/routes/publicBooking.js:353-364` |
| F10 | Merge na `main` aplica `supabase/migrations/` em produção (D-010); `031+` está bloqueada sem autorização em `docs/DECISIONS.md` e linha em `supabase/migrations.lock` | `BLOQUEADO` | `CLAUDE.md:9,29`, `AGENTS.md` |

### Inferências diretas
- Por **F1 + F2 + F6**, **não precisamos de tabela nova** para visitas multisserviço no App Cliente: cada visita é um `grupo_id` em `agendamentos` (etapas `grupo_seq = 1..N`), e o link pessoal (`agendamento_acessos`) continua apontando para a **etapa 1** (`grupo_seq = 1`), resolvendo o restante do grupo por `(empresa_id, grupo_id)`.
- Por **F4 + F5**, chamar `insert clientes` + `atendimento_criar` em duas chamadas no Node **reabriria** a corrida de duplicação de cliente/falha parcial fechada pela D-063 (`027`). A gravação pública multisserviço exige **uma RPC atômica própria** (migration `031`, somente funções — rollback limpo por `DROP FUNCTION`).
- Por **F7**, sem trocar a contagem de futuros para **visitas distintas** (`COALESCE(grupo_id, id)`), um cliente que marca 1 visita com 3 serviços estouraria o próprio `maxFuturos = 2` ou bloquearia a 2ª visita legítima.

---

## 2. Escopo e limites (o que entra vs. o que fica fora)

### Entra na Onda 1 (proposta deste DRAFT)
- **Carrinho de 1 a 4 serviços** em `apps/client/agendar.html` (limite público `MAX_SERVICOS_PUBLICO = 4`, menor que o teto interno de 6 para limitar custo de busca e impedir bloqueio abusivo de meio dia).
- **Modos suportados na Onda 1:**
  1. **1 profissional para toda a visita** (sem buffer entre etapas do mesmo grupo; mesmo profissional escolhido pelo cliente ou "Sem preferência");
  2. **Sequência entre profissionais diferentes sem espera** (`esperaMaxMin = 0` no público por padrão na Onda 1 — decisão aberta na §8 sobre habilitar fracionado com espera).
- **Retrocompatibilidade total:** fluxo de 1 serviço (`GET /slots` + `POST /agendar/:slug` com `servicoId`) continua funcionando sem quebrar nenhum E2E ou link salvo.
- **Gestão da visita inteira no `meu-horario.html`:** visualizar todas as etapas, confirmar todas juntas, cancelar todas juntas e remarcar a visita inteira atomicamente preservando o mesmo link `#t=`.
- **Web Push único por visita:** 1 notificação (D-1 e H-2 antes da etapa 1) listando `"Corte + Barba"`.

### Explicitamente FORA (evita acoplamento prematuro)
- Serviços em **paralelo** simultâneo, salas ou equipamentos (exigem modelo de recursos inexistente).
- **Pagamento online / sinal / Pix / cashback** (trilha separada da Onda Asaas em [`INTEGRACOES_FUTURAS.md`](INTEGRACOES_FUTURAS.md) §1).
- **Conta B2C / histórico / "Repetir último ritual"** (dependem de identidade do cliente e decisão de telefone familiar).
- **Multi-unidade / rede V1.5** (bloqueado em D-073).
- **Cancelamento parcial de 1 serviço da visita** pelo cliente (na Onda 1 o cliente cancela ou remarca a visita inteira; ajustes parciais ficam na recepção).

---

## 3. Contratos de API propostos (somente leitura vs. escrita atômica)

### 3.1 `POST /api/public/agendar/:slug/opcoes` (consulta de janelas completas — somente leitura)
Por que `POST` em vez de `GET` com querystring? Porque o carrinho leva uma lista estruturada de serviços + preferências opcionais sem estourar URL nem vazar escolhas em logs de proxy. Rate limit: mesmo bucket `get` (60/min por IPv4 `/24` / IPv6 `/64`) + corpo limitado (≤ 4 KB).

**Request:**
```json
{
  "data": "2026-12-20",
  "itens": [
    { "servicoId": "uuid-corte", "profissionalId": "qualquer" },
    { "servicoId": "uuid-barba", "profissionalId": "qualquer" }
  ],
  "profissionalUnicoId": "qualquer"
}
```
- `itens`: array de 1 a 4 itens, sem `servicoId` repetido.
- `profissionalUnicoId` (opcional): quando definido como UUID, trava todas as etapas naquele profissional (se habilitado para todos); quando `"qualquer"` ou omitido, o motor avalia primeiro **1 profissional para tudo** e depois **sequência sem espera entre profissionais** (exatamente como `AtendimentoEngine.combinar`).

**Response (`200`):**
```json
{
  "ok": true,
  "data": {
    "data": "2026-12-20",
    "opcoes": [
      {
        "inicio": "10:30",
        "fim": "11:30",
        "duracaoTotalMin": 60,
        "esperaTotalMin": 0,
        "precoTotalCentavos": 9000,
        "cancelamentoPrazoMin": 120,
        "tipo": "um_profissional",
        "etapas": [
          {
            "servicoId": "uuid-corte",
            "servicoNome": "Corte",
            "profissionalId": "uuid-ana",
            "profissionalNome": "Ana",
            "horario": "10:30",
            "fim": "11:00",
            "duracaoMin": 30,
            "precoCentavos": 5000
          },
          {
            "servicoId": "uuid-barba",
            "servicoNome": "Barba",
            "profissionalId": "uuid-ana",
            "profissionalNome": "Ana",
            "horario": "11:00",
            "fim": "11:30",
            "duracaoMin": 30,
            "precoCentavos": 4000
          }
        ],
        "versaoOferta": "<sha256-64-hex>"
      }
    ],
    "motivo": null
  }
}
```
- `profissionalNome`: **sempre primeiro nome** (`primeiroNome`), nunca nome completo nem dados privados.
- `precoCentavos` / `precoTotalCentavos`: `null` quando `empresas.online_mostrar_preco === false`.
- `cancelamentoPrazoMin`: **`Math.max(...)`** dos prazos de cancelamento dos serviços da visita (regra mais restritiva vence).
- `versaoOferta`: SHA-256 canônico de `[empresaId, data, cancelamentoPrazoMin, mostrarPreco, dispVersao, etapas.map(e => [e.servicoId, e.profissionalId, e.horario, e.duracaoMin, mostrarPreco ? e.precoCentavos : null])]`.
- **Anti-enumeração / privacidade:** quando `opcoes` vier vazio, `motivo` é mensagem neutra de negócio (ex.: *"Nenhum horário comporta todos os serviços neste dia. Tente outro dia ou remova um serviço."*), sem expor detalhes internos da agenda.

### 3.2 `POST /api/public/agendar/:slug` (retrocompatível — 1 serviço OU visita `etapas[]`)
- **Se vier `servicoId` (legado 1 serviço):** mantém exatamente o fluxo atual (`agendamento_publico_criar`, `027`).
- **Se vier `etapas` (array de 1..4 `{ servicoId, profissionalId, horario }` + `data`, `nome`, `whatsapp`, `consentimento`, `website`, `versaoOferta`):**
  1. Validação estrita de allowlist de campos (recusa `empresaId`, `clienteId`, `valorCentavos`, `duracaoMin`, `status`, `grupoId`).
  2. Recálculo completo no servidor via `AtendimentoEngine.validarEtapas` + overrides + `dispVersao` + recomputação do SHA-256 de `versaoOferta`.
  3. Se `versaoOferta` divergir → **`409 OFERTA_ALTERADA`** sem gravar nada.
  4. Checagem anti-abuso (ver §4) e chamada única à RPC **`agendamento_publico_atendimento_criar`** (migration `031`).
  5. Geração de **1 único token** em `agendamento_acessos` apontando para a **etapa 1 (`grupo_seq = 1`)** + retorno de `201` com `grupoId`, `etapas[]`, `prazoCancelamentoMin`, `link` e `calendario` (1 evento `.ics`/Google Agenda do início da etapa 1 ao fim da última etapa, com título `"Corte + Barba — Salão"`).

### 3.3 `POST /api/public/meu-agendamento*` (gestão do grupo inteiro)
- Ao resolver o token em `agendamento_acessos`:
  - Se `ag.grupo_id` for `null`: comportamento atual idêntico (1 agendamento).
  - Se `ag.grupo_id` existir: carrega todas as linhas `(empresa_id, grupo_id)` ordenadas por `grupo_seq`.
- **Leitura (`POST /api/public/meu-agendamento`):** devolve `agendamento` (resumo compatível: início da etapa 1, duração total, soma dos preços, nome concatenado `"Corte + Barba"`) **e** `etapas[]` com cada etapa individual.
- **`/confirmar`:** chama RPC `agendamento_grupo_atualizar_status` mudando todas as etapas `agendado` → `confirmado` atomicamente.
- **`/cancelar`:** valida prazo contra o início da etapa 1 e chama RPC `agendamento_grupo_atualizar_status` mudando todas as etapas ativas → `cancelado` atomicamente.
- **`/horarios`:** quando for visita multisserviço, usa `AtendimentoEngine.combinar` com `ignorarIds = etapasAtuais.map(e => e.id)` (o próprio grupo não bloqueia a si mesmo na remarcação!), devolvendo `opcoes[]` com `versaoOferta`.
- **`/remarcar`:** revalida `etapas[]` + `versaoOferta` + limite `MAX_REMARCACOES` e chama RPC `agendamento_grupo_remarcar` (trava todas as linhas do grupo antigo `FOR UPDATE`, marca todas como `reagendado`, cria o novo `grupo_id` com travas em ordem fixa, atualiza `agendamento_acessos.agendamento_id` para a nova etapa 1 e incrementa `remarcacoes` — **tudo na mesma transação**).

---

## 4. Regras de negócio, anti-abuso e efeitos colaterais

1. **Contagem de limites por VISITA, não por linha (`CRÍTICO`):**
   - `online_max_futuros` (padrão 2): contar `new Set(futuros.map(a => a.grupo_id || a.id)).size` — uma visita de 3 serviços conta como **1 visita futura**.
   - `PUBLIC_BOOKING_TETO_DIARIO` (padrão 50): como `agendamento_publico_atendimento_criar` grava **1 único evento `origem_link_publico`** na etapa 1 (com `etapas_count` no payload), `contarDesde('agendamento_eventos', ...)` já conta **1 visita por evento** naturalmente!
   - **Limite por visita pública:** `MAX_SERVICOS_PUBLICO = 4` (teto fixo no backend; evita DoS de agenda).
   - **Intervalo mínimo online (`violaIntervaloOnline`, D-049):** validar contra o histórico **para cada `servicoId` da visita**; se qualquer um violar, recusa neutra.
   - **Régua de faltas (`NoShowLadder`):** avaliada uma vez pelo histórico de visitas do número (como hoje); nível `exigir_sinal` bloqueia a visita inteira.
2. **Web Push (`020`, `ServicoLembretes.js`):**
   - Como `agendamento_acessos` aponta para a etapa 1 (`grupo_seq = 1`), `ServicoLembretes.js` já agenda **1 único lembrete por janela (24h / 2h)** sem duplicar notificações; apenas ajustar `montarMensagem` para, quando `ag.grupo_id` existir, compor o nome dos serviços da visita (`"Corte + Barba"`).
3. **Atendimento / Comanda no ERP (verificação operacional):**
   - Na agenda do ERP, as etapas já aparecem encadeadas visualmente (suporte da `019`).
   - Ao abrir o checkout a partir de uma etapa de grupo, a UI da comanda já permite incluir múltiplos serviços/profissionais (D-020). *Ponto de atenção registrado:* hoje o checkout conclui o `agendamento_id` único vinculado; concluir automaticamente as demais etapas do `grupo_id` quando todos os itens do grupo forem faturados pode ser avaliado depois sem bloquear esta onda.

---

## 5. SQL proposto (`DRAFT ONLY` — NÃO EXECUTAR SEM AUTORIZAÇÃO)

> **AVISO OBRIGATÓRIO (`AGENTS.md` / `CLAUDE.md`):** o SQL abaixo é **`DRAFT ONLY`**. Nunca executar em produção nem copiar para `supabase/migrations/031_*.sql` sem autorização explícita do Platform Owner registrada em `docs/DECISIONS.md`, linha em `supabase/migrations.lock`, gate `gate_031.sql`, teste de concorrência e rollback `031_down.sql`.
>
> **Vantagem de risco mínimo:** **zero tabela nova e zero alteração de coluna**. A migration `031` cria apenas 3 funções `SECURITY DEFINER` com `search_path = pg_catalog, public` e `grant execute` exclusivo para `service_role`.

### 5.1 Esboço de `031_agendamento_publico_multiservico.sql` (`DRAFT ONLY`)

```sql
-- DRAFT ONLY — NÃO EXECUTAR SEM AUTORIZAÇÃO DO PLATFORM OWNER
-- Migration 031 (proposta): funções RPC atômicas para visita multisserviço no link público
-- e gestão atômica de grupo (confirmar, cancelar, remarcar) no link pessoal.
-- Zero tabelas novas; reusa agendamentos.grupo_id/grupo_seq (001/019), chave_numero_br (027)
-- e empresas.disponibilidade_versao (026).

begin;

-- 1) agendamento_publico_atendimento_criar
-- Trava (empresa_id + numero) -> resolve/cria cliente -> confere disp_versao (026) ->
-- trava (empresa_id + profissional_id + data) em ordem fixa -> valida conflito com buffer
-- contra outros grupos e sem sobreposição no mesmo grupo -> insere etapas 1..4 com grupo_id ->
-- grava 1 evento origem_link_publico na etapa 1. Tudo ou nada.
create or replace function public.agendamento_publico_atendimento_criar(
  p_empresa_id uuid,
  p_numero text,
  p_cliente_id uuid,
  p_cliente_novo jsonb,
  p_data date,
  p_etapas jsonb,       -- [{servico_id, profissional_id, horario, duracao_min, valor_centavos}]
  p_disp_versao bigint, -- conferido contra empresas.disponibilidade_versao (026)
  p_evento jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_n int;
  v_cli uuid := p_cliente_id;
  v_criado boolean := false;
  v_concorrente boolean := false;
  v_nome text := btrim(coalesce(p_cliente_novo->>'nome', ''));
  v_disp_atual bigint;
  v_buffer int;
  v_grupo uuid := gen_random_uuid();
  v_chave text;
  v_e jsonb;
  v_i int := 0;
  v_prof uuid; v_serv uuid; v_hora time; v_dur int; v_ini int; v_fim int;
  v_row public.agendamentos%rowtype;
  v_primeiro_id uuid;
  v_out jsonb := '[]'::jsonb;
  v_payload jsonb := coalesce(p_evento->'payload', '{}'::jsonb);
begin
  if p_empresa_id is null or p_data is null then
    raise exception 'empresa_id e data obrigatorios' using errcode = 'P0001';
  end if;
  if p_numero is null or p_numero !~ '^55[0-9]{11}$' then
    raise exception 'numero invalido' using errcode = 'P0001';
  end if;
  if p_etapas is null or jsonb_typeof(p_etapas) <> 'array' then
    raise exception 'etapas invalidas' using errcode = 'P0001';
  end if;
  v_n := jsonb_array_length(p_etapas);
  if v_n < 1 or v_n > 4 then
    raise exception 'visita publica deve ter de 1 a 4 etapas' using errcode = 'P0001';
  end if;

  -- Trava por número (mesma chave da 027)
  perform pg_advisory_xact_lock(hashtextextended('cliente_numero:' || p_empresa_id::text || ':' || p_numero, 0));

  -- Confere versão da escala (026): se mudou após o cálculo, retorna HS412 (mapeado p/ 409)
  select coalesce(buffer_min, 0), disponibilidade_versao
    into v_buffer, v_disp_atual
    from public.empresas where id = p_empresa_id;
  if not found then raise exception 'empresa nao encontrada' using errcode = 'P0001'; end if;
  if p_disp_versao is not null and v_disp_atual is distinct from p_disp_versao then
    raise exception 'ESCALA_ALTERADA' using errcode = 'HS412';
  end if;

  -- Resolve ou cria cliente (mesma regra da 027)
  if v_cli is not null then
    if not exists (select 1 from public.clientes where id = v_cli and empresa_id = p_empresa_id and ativo) then
      raise exception 'cliente nao encontrado' using errcode = 'P0001';
    end if;
  else
    select id into v_cli from public.clientes
      where empresa_id = p_empresa_id and ativo and public.chave_numero_br(whatsapp) = p_numero
      order by created_at, id limit 1;
    if v_cli is not null then
      v_concorrente := true;
    else
      if length(v_nome) < 2 then raise exception 'nome obrigatorio' using errcode = 'P0001'; end if;
      insert into public.clientes (empresa_id, nome, whatsapp, ativo, observacoes, created_by)
        values (p_empresa_id, v_nome, p_numero, true, nullif(p_cliente_novo->>'observacoes', ''), null)
        returning id into v_cli;
      v_criado := true;
    end if;
  end if;

  -- Travas de agenda em ordem fixa (mesma chave da 007/019 — zero deadlock)
  for v_chave in
    select distinct 'agenda:' || p_empresa_id || ':' || (e->>'profissional_id') || ':' || p_data
      from jsonb_array_elements(p_etapas) as e order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_chave, 0));
  end loop;

  -- Validação + inserção de cada etapa
  for v_e in select e from jsonb_array_elements(p_etapas) as e loop
    v_i := v_i + 1;
    v_prof := (v_e->>'profissional_id')::uuid;
    v_serv := (v_e->>'servico_id')::uuid;
    v_hora := (v_e->>'horario')::time;
    v_dur := (v_e->>'duracao_min')::int;
    if v_dur <= 0 or v_dur > 600 then raise exception 'duracao invalida' using errcode = 'P0001'; end if;
    if not exists (select 1 from public.profissionais where id = v_prof and empresa_id = p_empresa_id and ativo) then
      raise exception 'profissional invalido' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.servicos where id = v_serv and empresa_id = p_empresa_id and ativo) then
      raise exception 'servico invalido' using errcode = 'P0001';
    end if;
    v_ini := extract(hour from v_hora)::int * 60 + extract(minute from v_hora)::int;
    v_fim := v_ini + v_dur;

    if exists (
      select 1 from public.agendamentos a
      where a.empresa_id = p_empresa_id
        and a.profissional_id = v_prof
        and a.data = p_data
        and a.status not in ('cancelado', 'no_show', 'reagendado')
        and (
          (a.grupo_id is distinct from v_grupo
            and (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int) < v_fim + v_buffer
            and v_ini < (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int + a.duracao_min + v_buffer))
          or (a.grupo_id = v_grupo
            and (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int) < v_fim
            and v_ini < (extract(hour from a.horario)::int * 60 + extract(minute from a.horario)::int + a.duracao_min))
        )
    ) then
      raise exception 'SCHEDULE_CONFLICT' using errcode = 'HS409';
    end if;

    insert into public.agendamentos (
      empresa_id, cliente_id, profissional_id, servico_id, data, horario, duracao_min,
      valor_centavos, status, grupo_id, grupo_seq, created_by
    ) values (
      p_empresa_id, v_cli, v_prof, v_serv, p_data, v_hora, v_dur,
      coalesce(nullif(v_e->>'valor_centavos', '')::int, 0), 'agendado', v_grupo, v_i, null
    ) returning * into v_row;

    if v_i = 1 then v_primeiro_id := v_row.id; end if;
    v_out := v_out || to_jsonb(v_row);
  end loop;

  if v_concorrente then v_payload := v_payload || jsonb_build_object('dedup', 'existente_concorrente'); end if;
  v_payload := v_payload || jsonb_build_object('grupo_id', v_grupo, 'etapas_count', v_n);

  insert into public.agendamento_eventos (empresa_id, agendamento_id, tipo, payload, created_at)
    values (p_empresa_id, v_primeiro_id, p_evento->>'tipo', v_payload,
            coalesce(nullif(p_evento->>'created_at', '')::timestamptz, now()));

  return jsonb_build_object(
    'grupo_id', v_grupo,
    'primeiro_agendamento_id', v_primeiro_id,
    'agendamentos', v_out,
    'cliente_id', v_cli,
    'cliente_criado', v_criado,
    'cliente_concorrente', v_concorrente
  );
end $$;

-- 2) agendamento_grupo_atualizar_status (confirmar ou cancelar todas as etapas do grupo)
-- Trava todas as linhas do grupo FOR UPDATE em ordem fixa de id; confere que TODAS estão em
-- p_de_status (senão HS410 AGENDAMENTO_MUDOU); atualiza todas para p_para_status.
-- (Implementação completa entraria aqui na 031 autorizada.)

-- 3) agendamento_grupo_remarcar (remarcar visita inteira atomicamente)
-- Trava linhas do grupo antigo FOR UPDATE + chaves de agenda novas em ordem fixa ->
-- confere disp_versao -> marca etapas antigas 'reagendado' -> cria novo grupo_id ->
-- atualiza agendamento_acessos.agendamento_id = nova etapa 1 e remarcacoes += 1.
-- (Implementação completa entraria aqui na 031 autorizada.)

revoke all on function public.agendamento_publico_atendimento_criar(uuid, text, uuid, jsonb, date, jsonb, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.agendamento_publico_atendimento_criar(uuid, text, uuid, jsonb, date, jsonb, bigint, jsonb) to service_role;

commit;
```

### 5.2 Esboço de rollback `031_down.sql` (`DRAFT ONLY`)
```sql
-- DRAFT ONLY — rollback sem perda de dados (apenas remove as 3 RPCs novas)
begin;
drop function if exists public.agendamento_publico_atendimento_criar(uuid, text, uuid, jsonb, date, jsonb, bigint, jsonb);
drop function if exists public.agendamento_grupo_atualizar_status(uuid, uuid, text[], text);
drop function if exists public.agendamento_grupo_remarcar(uuid, uuid, uuid, text[], date, jsonb, bigint);
commit;
```

---

## 6. Experiência no App Cliente (`apps/client/`, sobre o visual editorial D-114)

- **Passo 1 (`#secServico` — tela `03` adaptada sem mockado):**
  - Lista de serviços permite marcar **1 até 4 serviços** (toggle `aria-pressed`, preservando clique simples de 1 serviço + barra/resumo do carrinho no rodapé do card: `"2 serviços · 60 min · R$ 90,00"` + botão `"Continuar"`).
  - Quando o cliente escolhe só 1 serviço e clica em continuar (ou clica direto no fluxo rápido), o comportamento continua trivial.
- **Passo 2 (`#secProfissional` — tela `04`):**
  - Opção padrão **"Sem preferência (melhor encaixe)"** + profissionais habilitados para **todos** os serviços do carrinho (e, se ninguém fizer todos, o texto explica claramente: *"Estes serviços serão atendidos em sequência pela equipe disponível"* — vindo do servidor!).
- **Passo 3 (`#secDia`) e Passo 4 (`#secHorario`):**
  - Cada botão de horário continua exibindo o início (`HH:MM` ou `10:30–11:30` via `data-horario` preservado para E2E), e quando há troca de profissional entre etapas, mostra claramente quem faz cada etapa no resumo revisado (`#resumoEscolha`).
- **Passo 5 (`#secDados`) e Confirmação (`#secConfirmacao`) + `meu-horario.html`:**
  - Resumo revisado lista todas as etapas (serviço, primeiro nome do profissional, início–fim, preço total e prazo mais restritivo de cancelamento).
  - `meu-horario.html` exibe a lista de etapas da visita, com 1 botão **Confirmar**, 1 botão **Remarcar** e 1 botão **Cancelar** atuando sobre a visita inteira.
- **CSP e LGPD:** zero alteração necessária na CSP (`default-src 'none'`, zero fontes externas); o aviso de privacidade `2026-12-01` (D-113) já cobre o fluxo.

---

## 7. Matriz de Red Team e critérios de aceite obrigatórios

| Vetor / Cenário | Proteção exigida | Critério de aceite (teste) |
|---|---|---|
| **Corrida entre 2 clientes em 2 profissionais cruzados** (A: Prof1+Prof2 vs. B: Prof2+Prof1) | `pg_advisory_xact_lock` ordenado por chave (`ORDER BY 1`) | Teste SQL de concorrência (`concurrency_publico_multiservico.sh`): zero deadlock, 1 vence (`201`), 1 recebe `409`, nenhuma etapa órfã gravada |
| **Furar `maxFuturos` ou travar o dia inteiro via spam** | `MAX_SERVICOS_PUBLICO = 4` + contagem por visita distinta (`grupo_id`) + teto diário por evento | Gate offline: 1 visita de 3 serviços conta como 1; 5 serviços → `422`; visita acima de `maxFuturos` → recusa neutra |
| **Alteração de preço/duração/escala em 1 das etapas antes do POST** | `versaoOferta` cobre todas as etapas + `disp_versao` verificado na RPC (`HS412`) | E2E `agendar-multiservico`: mudar preço do 2º serviço → `409 OFERTA_ALTERADA`, 0 linhas gravadas, recarrega opções |
| **Tentativa de enviar etapa de outro salão, serviço inativo ou valor forjado** | Allowlist de campos + verificação `empresa_id` + recálculo total no backend + validação na RPC | Gate negativo: payload com `valorCentavos`/`empresaId`/serviço de outro tenant → `422`/`404` |
| **Cancelamento ou remarcação parcial acidental no `meu-horario.html`** | `agendamento_grupo_atualizar_status` e `agendamento_grupo_remarcar` sob `FOR UPDATE` | Gate SQL + E2E: se 1 etapa já foi iniciada (`em_atendimento`), cancelar/remarcar falha atomicamente (`409`) sem alterar as demais |
| **Amplificação de CPU em `/opcoes`** (DoS por combinação de serviços) | `MAX_SERVICOS_PUBLICO = 4`, `LIMITE_AVALIACOES` reduzido no público (ex.: 5.000), rate limit IPv4 `/24` e corpo ≤ 4 KB | Gate offline: payload com 4 serviços sem vínculo / 5 serviços / duplicado responde rápido sem travar o loop |
| **Vazamento de nome completo ou agenda de outro cliente** | `primeiroNome`, recusa neutra em intervalo mínimo e régua de faltas | Gate offline: resposta nunca contém sobrenome, e-mail, telefone ou data de reserva anterior |

---

## 8. Plano em Ondas e Decisões Abertas do Platform Owner

### Ondas sugeridas
- **Onda 1 (core multisserviço — depende de autorização da migration `031`):** RPCs da `031` + `POST /opcoes` + `POST /agendar/:slug` com `etapas[]` + gestão de grupo no `meu-horario.html` + carrinho em `apps/client/agendar.html` + gates SQL/offline/E2E + Red Team.
- **Onda 2 (opcional, sem migration):** permitir opções **fracionadas** (com espera entre etapas até `atendimento_espera_max_min`) se o piloto pedir; avaliação de fechamento em grupo no checkout do ERP.

### Decisões do Platform Owner (atualizado em 2026-12-01)
1. **Teto por visita pública:** **APROVADO — 4 serviços** (`MAX_SERVICOS_PUBLICO = 4`).
2. **Profissionais na Onda 1:** **APROVADO — 1 profissional + sequência sem espera entre profissionais** (usando `AtendimentoEngine`).
3. **Atendimento fracionado (com intervalo de espera entre etapas):** **APROVADO — desligado no link público na Onda 1** (`esperaMaxMin = 0`).
4. **Ordem na fila de migrations `031+`:** **em aberto** — avaliar contra o backlog completo de migrations `031+` (Múltiplos Serviços vs. Opt-out LGPD/Aniversário + P2 vs. Pagamentos B2C Asaas).
5. **Autorização formal:** pendente — registrar decisão `D-115` e autorizar explicitamente a criação física da migration `031` + linha em `supabase/migrations.lock`.

