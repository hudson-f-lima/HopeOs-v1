# Caixa por período: abrir, conferir, fechar e reabrir

**Migration `049` preparada em 02/01/2027 (D-155), depois da `048`. Não aplicada.** O SQL numerado é igual aos blocos abaixo, e a prova confere. Nada aqui autoriza SQL em produção: o merge aplica (D-010) e pede sim próprio.

O Owner adotou o desenho em 28/12 ("Adotar, recepção também abre"). O sim vale para o rascunho; migration e merge pedem outro.

## 1. Problema (REAL, lido em `d03c067`)
- Não existe abertura. `POST /caixa/fechamentos` recebe `fundoTrocoCentavos` no próprio pedido de fechar, sem uma contagem anterior para comparar.
- `resumoDoDia` soma por `data`. Dois turnos no mesmo dia, ou um caixa de terça a sábado, não fecham certo.
- A comanda fecha sem ninguém ter aberto o caixa.
- `diaEscolhido()` (`js/ui/caixa.js`) calcula o dia no toque. Na virada da meia-noite, a tela mostra um dia e o pedido sai para outro (visto no CI).

## 2. Regras
| Regra | Origem |
|---|---|
| O caixa vale da abertura ao fechamento: turnos, um dia ou vários | Owner, 28/12 |
| Comanda só fecha com caixa aberto, em qualquer forma de pagamento | Owner, 28/12 |
| Recepção também abre, com o nome gravado | Owner, 28/12 |
| O fundo é o que foi contado na abertura; ninguém digita ao fechar | desenho adotado |
| Diferença na abertura pede motivo; no fechamento pede nova contagem e depois motivo | desenho adotado |
| Toda contagem fica gravada, também as que não bateram | desenho adotado |
| Reabrir só enquanto ninguém abriu o caixa seguinte; o fechamento anterior continua guardado | desenho adotado |
| Estorno, fiado recebido e crédito avulso também exigem caixa aberto e entram no de agora | desenho adotado |
| Relatório do dia continua por `data`; só a conferência segue o período | desenho adotado |
| Recepção não vê o esperado antes de fechar | D-099, continua |

## 3. Por que gravar o período em cada movimento
Somar por horário erra: `now()` é o início da transação, então uma venda que começou antes e gravou depois do fechamento cairia no período já conferido, sem ninguém contar. Aqui o banco escolhe o período aberto na mesma transação da venda, com `FOR SHARE`; o fechamento usa `FOR UPDATE` na mesma linha. Ou a venda entra antes e é contada, ou é recusada.

- **Todos os caminhos de escrita:** o carimbo é um gatilho, então as RPCs `checkout_close*` e `comanda_estornar` não mudam.
- **Reenvio:** a comanda já gravada responde antes de qualquer insert, mesmo com o caixa fechado.
- **Virada da meia-noite:** o fechamento leva o `id` do período que está na tela, nunca a data do toque.
- **Fechamento sem resposta:** o mesmo pedido devolve o mesmo resultado, mesmo após a janela de data ou outra abertura; pedido divergente com a mesma chave recebe `IDEMPOTENCY_MISMATCH` e um pedido novo para um caixa fechado recebe `CAIXA_JA_FECHADO`. A guarda por tentativa do #236 continua necessária para o fluxo legado; quando os dois rascunhos coexistem, a mesma chave não pode registrar cancelamento e fechamento/contagem. O período também funciona isoladamente. Em reversão, o período vazio deve sair antes da guarda; nenhum histórico pode ser removido para reverter.

## 4. Entrada em produção
O banco só passa a exigir caixa aberto **depois da primeira abertura da empresa**. Até lá, tudo segue como hoje, e a migration pode entrar antes da API e do app. A API segue o banco e não exige antes: entre a publicação da API e a do app, ninguém teria onde abrir o caixa. Quem pede a primeira abertura é o app, pela situação `nunca_aberto`.

1. Migration. 2. API, com `memoryBackend` igual. 3. App, com abrir caixa na mesma versão.

Depois da primeira abertura, o app antigo não fecha caixa: recebe `CAIXA_FECHAR_POR_PERIODO`. Fechamento legado em curso segura a mesma trava compartilhada da venda até terminar; abertura em curso segura a trava exclusiva e o fechamento legado que esperou é recusado após o commit.

## 5. Contrato da API (`routes/caixaPeriodo.js`)
| Rota | Permissão | Observação |
|---|---|---|
| `GET /caixa/atual` | `caixa:conferir` | retorna `periodoId` e `cicloId` vigentes; sem o esperado para quem não tem `painel:financeiro` |
| `POST /caixa/periodos` | `caixa:fechar` | abre |
| `POST /caixa/periodos/:id/contagens` | `caixa:fechar` | confere sem fechar |
| `POST /caixa/periodos/:id/fechamento` | `caixa:fechar` | exige `cicloId` capturado ao criar a intenção; `nao_bateu` e `precisa_motivo` saem sem valor para a recepção |
| `POST /caixa/periodos/:id/reabertura` | `caixa:fechar` e `painel:financeiro` | exceção da gestão ([contrato gerencial](AUTORIZACAO_GERENCIAL_DRAFT.md)), sem PIN; motivo obrigatório; retorna `cicloId` |
| `POST /caixa/ajustes/:id/desfazer` | `caixa:movimentar` | lançamento inverso, uma vez; sem `painel:financeiro`, só o próprio |

O pedido de fechar leva `data`, o dia que estava na tela. O servidor não recalcula: o reenvio depois da meia-noite precisa ser o mesmo pedido. Conferir sem fechar não diz à recepção se bateu, e depois de 3 tentativas cegas no ciclo só fecha com motivo (D-099).

O `cicloId` inicial é o ID do período; cada reabertura usa o ID de seu registro imutável, ordenado por sequência. O GET deriva o ciclo vigente da última reabertura ou do período inicial. A API/PWA preservam o identificador original no reenvio e nunca atribuem o ciclo atual a uma intenção antiga. Tentativa nova de ciclo anterior é recusada; replay registrado valida o pedido inteiro e devolve o desfecho existente. A API recusa pedido sem ciclo.

Nenhuma permissão nova: `caixa:fechar` já é de recepção e gestão.

## 6. SQL proposto

<!-- up -->
```sql
begin;
set local lock_timeout = '5s';

create table public.caixa_periodos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete restrict,
  unidade_id uuid not null,
  gaveta smallint not null default 1 check (gaveta > 0),
  ordem bigint generated always as identity,
  fundo_centavos integer not null check (fundo_centavos >= 0),
  sugerido_centavos integer null,
  motivo_abertura text null check (char_length(motivo_abertura) between 3 and 500),
  chave text not null check (char_length(chave) between 1 and 200),
  aberto_por uuid not null references public.app_users(id),
  aberto_em timestamptz not null default clock_timestamp(),
  fechado_em timestamptz null,
  unique (empresa_id, id),
  unique (empresa_id, chave),
  foreign key (empresa_id, unidade_id) references public.unidades (empresa_id, id),
  check (fundo_centavos = coalesce(sugerido_centavos, fundo_centavos) or motivo_abertura is not null)
);
create unique index ux_caixa_periodo_aberto on public.caixa_periodos (empresa_id, unidade_id, gaveta) where fechado_em is null;
create index ix_caixa_periodo_gaveta on public.caixa_periodos (empresa_id, unidade_id, gaveta, ordem desc);

-- Toda contagem: conferência no meio e tentativa de fechar. O esperado fica para a gestão.
create table public.caixa_contagens (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  periodo_id uuid not null,
  ordem bigint generated always as identity,
  tipo text not null check (tipo in ('conferencia', 'fechamento')),
  contado_centavos integer not null check (contado_centavos >= 0),
  esperado_centavos integer not null,
  chave text not null check (char_length(chave) between 1 and 200),
  -- Só nas tentativas de fechar: conserva o pedido e o desfecho, inclusive se não fechou.
  pedido_fechamento jsonb null,
  resultado_fechamento text null check (resultado_fechamento in ('nao_bateu', 'precisa_motivo', 'fechado')),
  actor_id uuid not null references public.app_users(id),
  created_at timestamptz not null default clock_timestamp(),
  unique (empresa_id, chave),
  foreign key (empresa_id, periodo_id) references public.caixa_periodos (empresa_id, id),
  check ((tipo = 'fechamento' and pedido_fechamento is not null and resultado_fechamento is not null)
      or (tipo = 'conferencia' and pedido_fechamento is null and resultado_fechamento is null))
);
create index ix_caixa_contagens_periodo on public.caixa_contagens (empresa_id, periodo_id, ordem);

alter table public.caixa_fechamentos
  add column caixa_periodo_id uuid null,
  add column primeira_contagem_centavos integer null check (primeira_contagem_centavos >= 0),
  add column fica_centavos integer null,
  add column destino text null check (destino in ('cofre', 'banco', 'dono')),
  add constraint caixa_fechamentos_empresa_id unique (empresa_id, id),
  add constraint caixa_fechamentos_periodo_fk foreign key (empresa_id, caixa_periodo_id) references public.caixa_periodos (empresa_id, id),
  add constraint caixa_fechamentos_periodo_check check (caixa_periodo_id is null
    or (fica_centavos is not null and fica_centavos between 0 and contado_dinheiro_centavos
        and (destino is not null) = (fica_centavos < contado_dinheiro_centavos)));
create index ix_caixa_fechamentos_periodo on public.caixa_fechamentos (empresa_id, caixa_periodo_id) where caixa_periodo_id is not null;

create table public.caixa_reaberturas (
  id uuid primary key default gen_random_uuid(),
  ordem bigint generated always as identity,
  empresa_id uuid not null,
  periodo_id uuid not null,
  fechamento_id uuid not null unique,
  motivo text not null check (char_length(btrim(motivo)) between 3 and 500),
  chave text not null check (char_length(chave) between 1 and 200),
  actor_id uuid not null references public.app_users(id),
  created_at timestamptz not null default clock_timestamp(),
  unique (empresa_id, chave),
  foreign key (empresa_id, periodo_id) references public.caixa_periodos (empresa_id, id),
  foreign key (empresa_id, fechamento_id) references public.caixa_fechamentos (empresa_id, id)
);
create index ix_caixa_reaberturas_periodo on public.caixa_reaberturas (empresa_id, periodo_id, ordem desc);

alter table public.comandos add column caixa_periodo_id uuid null,
  add constraint comandos_periodo_fk foreign key (empresa_id, caixa_periodo_id) references public.caixa_periodos (empresa_id, id);
alter table public.caixa_movimentos add column caixa_periodo_id uuid null,
  add constraint caixa_movimentos_periodo_fk foreign key (empresa_id, caixa_periodo_id) references public.caixa_periodos (empresa_id, id);
alter table public.caixa_recebimentos_carteira add column caixa_periodo_id uuid null,
  add constraint caixa_receb_periodo_fk foreign key (empresa_id, caixa_periodo_id) references public.caixa_periodos (empresa_id, id);
alter table public.caixa_ajustes add column caixa_periodo_id uuid null, add column desfaz_id uuid null unique,
  add constraint caixa_ajustes_empresa_id unique (empresa_id, id),
  add constraint caixa_ajustes_desfaz_fk foreign key (empresa_id, desfaz_id) references public.caixa_ajustes (empresa_id, id),
  add constraint caixa_ajustes_periodo_fk foreign key (empresa_id, caixa_periodo_id) references public.caixa_periodos (empresa_id, id);
create index ix_comandos_periodo on public.comandos (empresa_id, caixa_periodo_id) where caixa_periodo_id is not null;
create index ix_caixa_movimentos_periodo on public.caixa_movimentos (empresa_id, caixa_periodo_id) where caixa_periodo_id is not null;
create index ix_caixa_receb_periodo on public.caixa_recebimentos_carteira (empresa_id, caixa_periodo_id) where caixa_periodo_id is not null;
create index ix_caixa_ajustes_periodo on public.caixa_ajustes (empresa_id, caixa_periodo_id) where caixa_periodo_id is not null;

-- Período aberto agora, travado até o fim da transação. Nulo só para empresa que nunca abriu caixa.
create function public.caixa_periodo_travar(p_empresa uuid, p_unidade uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_ids uuid[];
begin
  -- Contra a primeira abertura: venda em andamento termina antes de a exigência começar.
  perform pg_advisory_xact_lock_shared(hashtextextended('caixa-inicio:' || p_empresa, 0));
  select array_agg(id) into v_ids from (
    select p.id from public.caixa_periodos p
     where p.empresa_id = p_empresa and p.fechado_em is null and (p_unidade is null or p.unidade_id = p_unidade)
     order by p.id for share) abertos;
  if cardinality(v_ids) = 1 then return v_ids[1]; end if;
  if v_ids is not null then
    raise exception 'CAIXA_UNIDADE_INDETERMINADA' using errcode = 'HS409', detail = 'mais de um caixa aberto; informe a unidade';
  end if;
  if exists (select 1 from public.caixa_periodos where empresa_id = p_empresa) then
    raise exception 'CAIXA_FECHADO' using errcode = 'HS409', detail = 'abra o caixa para continuar';
  end if;
  return null;
end $$;

create function public.caixa_periodo_carimbar() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_unidade uuid; v_periodo uuid; v_orig public.caixa_ajustes%rowtype;
begin
  -- Quem grava nunca escolhe o período.
  if new.caixa_periodo_id is not null then
    raise exception 'CAIXA_PERIODO_INFORMADO' using errcode = 'HS422', detail = 'o período é definido pelo banco';
  end if;
  if tg_table_name = 'comandos' then
    v_unidade := nullif(new.snapshot #>> '{request,raw,unidadeOrigemId}', '')::uuid;
  elsif tg_table_name = 'caixa_recebimentos_carteira' then
    v_unidade := new.unidade_id;
  elsif tg_table_name = 'caixa_movimentos' then
    select c.caixa_periodo_id, nullif(c.snapshot #>> '{request,raw,unidadeOrigemId}', '')::uuid
      into v_periodo, v_unidade from public.comandos c where c.id = new.comando_id and c.empresa_id = new.empresa_id;
    -- A entrada acompanha a comanda; o estorno sai do caixa aberto agora.
    if new.comando_id is not null and new.tipo = 'entrada_pagamento' then new.caixa_periodo_id := v_periodo; return new; end if;
  end if;
  new.caixa_periodo_id := public.caixa_periodo_travar(new.empresa_id, v_unidade);
  if tg_table_name = 'caixa_ajustes' then
    if new.desfaz_id is null then return new; end if;
    select * into v_orig from public.caixa_ajustes where id = new.desfaz_id and empresa_id = new.empresa_id;
    if not found or v_orig.desfaz_id is not null or v_orig.valor_centavos <> new.valor_centavos or v_orig.tipo = new.tipo
       or v_orig.caixa_periodo_id is distinct from new.caixa_periodo_id then
      raise exception 'CAIXA_DESFAZER_INVALIDO' using errcode = 'HS422', detail = 'só o inverso exato, uma vez, no mesmo caixa';
    end if;
  end if;
  return new;
end $$;
create trigger trg_caixa_periodo before insert on public.comandos for each row execute function public.caixa_periodo_carimbar();
create trigger trg_caixa_periodo before insert on public.caixa_movimentos for each row execute function public.caixa_periodo_carimbar();
create trigger trg_caixa_periodo before insert on public.caixa_ajustes for each row execute function public.caixa_periodo_carimbar();
create trigger trg_caixa_periodo before insert on public.caixa_recebimentos_carteira for each row execute function public.caixa_periodo_carimbar();

-- App antigo: depois da primeira abertura, fechar por data deixa de valer.
create function public.caixa_fechamento_exigir_periodo() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.caixa_periodo_id is null then
    -- Mesma trava compartilhada dos movimentos legados, contra a primeira abertura.
    perform pg_advisory_xact_lock_shared(hashtextextended('caixa-inicio:' || new.empresa_id, 0));
    if exists (select 1 from public.caixa_periodos where empresa_id = new.empresa_id) then
      raise exception 'CAIXA_FECHAR_POR_PERIODO' using errcode = 'HS409', detail = 'atualize o app para fechar o caixa';
    end if;
  end if;
  return new;
end $$;
create trigger trg_caixa_fechar_por_periodo before insert on public.caixa_fechamentos for each row execute function public.caixa_fechamento_exigir_periodo();

-- Dinheiro que deveria estar na gaveta. O que saiu em fechamento já reaberto continua fora.
create function public.caixa_periodo_esperado(p_empresa uuid, p_periodo uuid) returns integer
language sql volatile security definer set search_path = pg_catalog, public as $$
  select (p.fundo_centavos
    + coalesce((select sum(m.valor_centavos) from public.caixa_movimentos m where m.empresa_id = p.empresa_id and m.caixa_periodo_id = p.id and m.forma_code = 'dinheiro'), 0)
    + coalesce((select sum(case a.tipo when 'sangria' then -a.valor_centavos else a.valor_centavos end) from public.caixa_ajustes a where a.empresa_id = p.empresa_id and a.caixa_periodo_id = p.id), 0)
    + coalesce((select sum(r.amount_cents) from public.caixa_recebimentos_carteira r where r.empresa_id = p.empresa_id and r.caixa_periodo_id = p.id and r.forma_code = 'dinheiro'), 0)
    - coalesce((select sum(f.contado_dinheiro_centavos - f.fica_centavos) from public.caixa_fechamentos f
        join public.caixa_reaberturas x on x.empresa_id = f.empresa_id and x.fechamento_id = f.id
        where f.empresa_id = p.empresa_id and f.caixa_periodo_id = p.id), 0))::integer
  from public.caixa_periodos p where p.empresa_id = p_empresa and p.id = p_periodo
$$;

create function public.caixa_abrir(p_empresa uuid, p_unidade uuid, p_contado integer, p_motivo text, p_chave text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v public.caixa_periodos%rowtype; v_sugerido integer; v_motivo text := nullif(btrim(p_motivo), '');
begin
  if p_actor is null or p_contado is null or p_contado < 0 or nullif(btrim(p_chave), '') is null then
    raise exception 'CAIXA_PEDIDO_INVALIDO' using errcode = 'HS422';
  end if;
  perform public.app_set_autoria(p_actor, null, p_empresa);
  if not exists (select 1 from public.unidades where empresa_id = p_empresa and id = p_unidade) then
    raise exception 'CAIXA_UNIDADE_INVALIDA' using errcode = 'HS422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('caixa:' || p_empresa || ':' || p_unidade || ':1', 0));
  select * into v from public.caixa_periodos where empresa_id = p_empresa and chave = p_chave;
  if found then
    if v.unidade_id <> p_unidade or v.fundo_centavos <> p_contado or v.aberto_por <> p_actor or v.motivo_abertura is distinct from v_motivo then
      raise exception 'IDEMPOTENCY_MISMATCH' using errcode = 'HS409';
    end if;
    return jsonb_build_object('periodoId', v.id, 'cicloId', v.id, 'idempotent', true);
  end if;
  select * into v from public.caixa_periodos where empresa_id = p_empresa and unidade_id = p_unidade and gaveta = 1 order by ordem desc limit 1;
  if found then
    if v.fechado_em is null then
      raise exception 'CAIXA_JA_ABERTO' using errcode = 'HS409', detail = v.id::text;
    end if;
    select f.fica_centavos into strict v_sugerido from public.caixa_fechamentos f
     where f.empresa_id = p_empresa and f.caixa_periodo_id = v.id
       and not exists (select 1 from public.caixa_reaberturas x where x.empresa_id = f.empresa_id and x.fechamento_id = f.id);
    if v_sugerido <> p_contado and coalesce(char_length(v_motivo), 0) < 3 then
      raise exception 'CAIXA_MOTIVO_OBRIGATORIO' using errcode = 'HS422';
    end if;
  end if;
  if not exists (select 1 from public.caixa_periodos where empresa_id = p_empresa) then
    perform pg_advisory_xact_lock(hashtextextended('caixa-inicio:' || p_empresa, 0));
  end if;
  insert into public.caixa_periodos (empresa_id, unidade_id, fundo_centavos, sugerido_centavos, motivo_abertura, chave, aberto_por)
    values (p_empresa, p_unidade, p_contado, v_sugerido, v_motivo, p_chave, p_actor) returning * into v;
  return jsonb_build_object('periodoId', v.id, 'cicloId', v.id, 'idempotent', false);
end $$;

create function public.caixa_conferir(p_empresa uuid, p_periodo uuid, p_contado integer, p_chave text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v public.caixa_periodos%rowtype; c public.caixa_contagens%rowtype; v_repetido boolean := true;
begin
  if p_actor is null or p_contado is null or p_contado < 0 or nullif(btrim(p_chave), '') is null then
    raise exception 'CAIXA_PEDIDO_INVALIDO' using errcode = 'HS422';
  end if;
  perform public.app_set_autoria(p_actor, null, p_empresa);
  select * into v from public.caixa_periodos where empresa_id = p_empresa and id = p_periodo for update;
  if not found then raise exception 'CAIXA_NAO_ENCONTRADO' using errcode = 'HS404'; end if;
  select * into c from public.caixa_contagens where empresa_id = p_empresa and chave = p_chave;
  if found then
    if c.periodo_id <> p_periodo or c.contado_centavos <> p_contado or c.tipo <> 'conferencia' or c.actor_id <> p_actor then
      raise exception 'IDEMPOTENCY_MISMATCH' using errcode = 'HS409';
    end if;
  else
    if v.fechado_em is not null then raise exception 'CAIXA_JA_FECHADO' using errcode = 'HS409', detail = v.id::text; end if;
    insert into public.caixa_contagens (empresa_id, periodo_id, tipo, contado_centavos, esperado_centavos, chave, actor_id)
      values (p_empresa, p_periodo, 'conferencia', p_contado, public.caixa_periodo_esperado(p_empresa, p_periodo), p_chave, p_actor) returning * into c;
    v_repetido := false;
  end if;
  return jsonb_build_object('esperadoCentavos', c.esperado_centavos, 'diferencaCentavos', c.contado_centavos - c.esperado_centavos, 'idempotent', v_repetido);
end $$;

-- Não bateu: grava a contagem e devolve o resultado sem fechar. O valor esperado sai para a API, que o esconde da recepção.
create function public.caixa_fechar(p_empresa uuid, p_periodo uuid, p_contado integer, p_fica integer, p_destino text, p_motivo text, p_data date, p_chave text, p_actor uuid, p_ciclo uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v public.caixa_periodos%rowtype; f public.caixa_fechamentos%rowtype; c public.caixa_contagens%rowtype;
  v_motivo text := nullif(btrim(p_motivo), ''); v_esperado integer; v_antes integer; v_primeira integer; v_ciclo uuid; v_total bigint; v_pedido jsonb; v_resultado text;
begin
  if p_actor is null or p_contado is null or p_contado < 0 or p_fica is null or p_fica not between 0 and p_contado or p_ciclo is null
     or nullif(btrim(p_chave), '') is null or (p_destino is not null) <> (p_fica < p_contado)
     or p_destino not in ('cofre', 'banco', 'dono') or char_length(v_motivo) > 500 or p_data is null then
    raise exception 'CAIXA_PEDIDO_INVALIDO' using errcode = 'HS422';
  end if;
  perform public.app_set_autoria(p_actor, null, p_empresa);
  select * into v from public.caixa_periodos where empresa_id = p_empresa and id = p_periodo for update;
  if not found then raise exception 'CAIXA_NAO_ENCONTRADO' using errcode = 'HS404'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('caixa-intencao:' || p_empresa || ':' || p_chave, 0));
  if pg_catalog.to_regclass('public.caixa_intencoes') is not null then
    if exists (select 1 from public.caixa_intencoes i where i.empresa_id = p_empresa and i.operacao = 'fechamento' and i.chave = p_chave and i.estado = 'CANCELADA') then
      raise exception 'INTENCAO_CANCELADA' using errcode = 'P0001';
    end if;
  end if;

  v_pedido := jsonb_build_object('data', p_data, 'fica', p_fica, 'destino', p_destino, 'motivo', v_motivo, 'cicloId', p_ciclo);
  select * into f from public.caixa_fechamentos where empresa_id = p_empresa and idempotency_key = p_chave;
  if found then
    if f.caixa_periodo_id is distinct from p_periodo or f.contado_dinheiro_centavos <> p_contado or f.fica_centavos <> p_fica
       or f.destino is distinct from p_destino or f.observacao is distinct from v_motivo or f.actor_id <> p_actor or f.data <> p_data then
      raise exception 'IDEMPOTENCY_MISMATCH' using errcode = 'HS409';
    end if;
    select * into c from public.caixa_contagens where empresa_id = p_empresa and chave = p_chave;
    if not found or c.periodo_id <> p_periodo or c.contado_centavos <> p_contado or c.actor_id <> p_actor
       or c.tipo <> 'fechamento' or c.resultado_fechamento <> 'fechado' or (c.pedido_fechamento is distinct from v_pedido) then
      raise exception 'IDEMPOTENCY_MISMATCH' using errcode = 'HS409';
    end if;
    return jsonb_build_object('resultado', 'fechado', 'fechamentoId', f.id, 'esperadoCentavos', f.esperado_dinheiro_centavos, 'diferencaCentavos', f.diferenca_centavos, 'idempotent', true);
  end if;
  select * into c from public.caixa_contagens where empresa_id = p_empresa and chave = p_chave;
  if found then
    if c.periodo_id <> p_periodo or c.contado_centavos <> p_contado or c.tipo <> 'fechamento' or c.actor_id <> p_actor
       or c.pedido_fechamento is distinct from v_pedido then
      raise exception 'IDEMPOTENCY_MISMATCH' using errcode = 'HS409';
    end if;
    return jsonb_build_object('resultado', c.resultado_fechamento, 'esperadoCentavos', c.esperado_centavos, 'diferencaCentavos', c.contado_centavos - c.esperado_centavos, 'idempotent', true);
  end if;

  -- A janela limita somente pedidos novos; replay conserva o desfecho gravado.
  if abs(p_data - current_date) > 1 then raise exception 'CAIXA_PEDIDO_INVALIDO' using errcode = 'HS422'; end if;
  if v.fechado_em is not null then raise exception 'CAIXA_JA_FECHADO' using errcode = 'HS409', detail = v.id::text; end if;
  -- Só pedidos novos do ciclo vigente; replay histórico já foi resolvido acima.
  select id into v_ciclo from public.caixa_reaberturas where empresa_id = p_empresa and periodo_id = p_periodo order by ordem desc limit 1;
  v_ciclo := coalesce(v_ciclo, v.id);
  if p_ciclo is distinct from v_ciclo then raise exception 'CAIXA_CICLO_ALTERADO' using errcode = 'HS409'; end if;
  select count(*) into v_antes from public.caixa_contagens where empresa_id = p_empresa and periodo_id = p_periodo
    and tipo = 'fechamento' and pedido_fechamento->>'cicloId' = p_ciclo::text;
  v_esperado := public.caixa_periodo_esperado(p_empresa, p_periodo);
  v_resultado := case when p_contado <> v_esperado and (v_antes = 0 or coalesce(char_length(v_motivo), 0) < 3)
    then case when v_antes = 0 then 'nao_bateu' else 'precisa_motivo' end else 'fechado' end;
  insert into public.caixa_contagens (empresa_id, periodo_id, tipo, contado_centavos, esperado_centavos, chave, actor_id, pedido_fechamento, resultado_fechamento)
    values (p_empresa, p_periodo, 'fechamento', p_contado, v_esperado, p_chave, p_actor, v_pedido, v_resultado);
  if v_resultado <> 'fechado' then
    return jsonb_build_object('resultado', v_resultado, 'esperadoCentavos', v_esperado, 'diferencaCentavos', p_contado - v_esperado, 'idempotent', false);
  end if;

  select contado_centavos into strict v_primeira from public.caixa_contagens where empresa_id = p_empresa and periodo_id = p_periodo
    and tipo = 'fechamento' and pedido_fechamento->>'cicloId' = p_ciclo::text order by ordem limit 1;
  select coalesce(sum(valor_centavos), 0) into v_total from public.caixa_movimentos where empresa_id = p_empresa and caixa_periodo_id = p_periodo
    and tipo = 'entrada_pagamento' and forma_code not in ('carteira_credito', 'carteira_fiado');
  insert into public.caixa_fechamentos (empresa_id, data, fundo_troco_centavos, esperado_dinheiro_centavos, contado_dinheiro_centavos, diferenca_centavos,
      total_bruto_centavos, quantidade_comandas, observacao, idempotency_key, actor_id, caixa_periodo_id, primeira_contagem_centavos, fica_centavos, destino)
    values (p_empresa, p_data, v.fundo_centavos, v_esperado, p_contado, p_contado - v_esperado, v_total,
      (select count(*) from public.comandos where empresa_id = p_empresa and caixa_periodo_id = p_periodo), v_motivo, p_chave, p_actor, p_periodo, v_primeira, p_fica, p_destino)
    returning * into f;
  update public.caixa_periodos set fechado_em = clock_timestamp() where id = p_periodo;
  return jsonb_build_object('resultado', 'fechado', 'fechamentoId', f.id, 'esperadoCentavos', v_esperado, 'diferencaCentavos', f.diferenca_centavos, 'idempotent', false);
end $$;

create function public.caixa_reabrir(p_empresa uuid, p_periodo uuid, p_motivo text, p_chave text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v public.caixa_periodos%rowtype; x public.caixa_reaberturas%rowtype; v_fechamento uuid;
begin
  if p_actor is null or coalesce(char_length(btrim(p_motivo)), 0) not between 3 and 500 or nullif(btrim(p_chave), '') is null then
    raise exception 'CAIXA_PEDIDO_INVALIDO' using errcode = 'HS422';
  end if;
  perform public.app_set_autoria(p_actor, null, p_empresa);
  select * into v from public.caixa_periodos where empresa_id = p_empresa and id = p_periodo;
  if not found then raise exception 'CAIXA_NAO_ENCONTRADO' using errcode = 'HS404'; end if;
  -- Mesma trava da abertura: abrir o seguinte e reabrir o anterior nunca passam juntos.
  perform pg_advisory_xact_lock(hashtextextended('caixa:' || p_empresa || ':' || v.unidade_id || ':' || v.gaveta, 0));
  select * into v from public.caixa_periodos where empresa_id = p_empresa and id = p_periodo for update;
  select * into x from public.caixa_reaberturas where empresa_id = p_empresa and chave = p_chave;
  if found then
    if x.periodo_id <> p_periodo or x.motivo <> btrim(p_motivo) or x.actor_id <> p_actor then raise exception 'IDEMPOTENCY_MISMATCH' using errcode = 'HS409'; end if;
    return jsonb_build_object('periodoId', v.id, 'cicloId', x.id, 'idempotent', true);
  end if;
  if v.fechado_em is null then raise exception 'CAIXA_JA_ABERTO' using errcode = 'HS409', detail = v.id::text; end if;
  if exists (select 1 from public.caixa_periodos n where n.empresa_id = p_empresa and n.unidade_id = v.unidade_id and n.gaveta = v.gaveta and n.ordem > v.ordem) then
    raise exception 'CAIXA_SEGUINTE_JA_ABERTO' using errcode = 'HS409';
  end if;
  select f.id into strict v_fechamento from public.caixa_fechamentos f where f.empresa_id = p_empresa and f.caixa_periodo_id = p_periodo
    and not exists (select 1 from public.caixa_reaberturas r where r.empresa_id = f.empresa_id and r.fechamento_id = f.id);
  insert into public.caixa_reaberturas (empresa_id, periodo_id, fechamento_id, motivo, chave, actor_id)
    values (p_empresa, p_periodo, v_fechamento, btrim(p_motivo), p_chave, p_actor) returning * into x;
  update public.caixa_periodos set fechado_em = null where id = p_periodo;
  return jsonb_build_object('periodoId', v.id, 'cicloId', x.id, 'idempotent', false);
end $$;

-- Só a situação do período muda; o resto é histórico (D-013).
create function public.caixa_periodo_so_situacao() returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and (to_jsonb(new) - 'fechado_em') = (to_jsonb(old) - 'fechado_em') then return new; end if;
  raise exception 'período de caixa é imutável (D-013)' using errcode = '55000';
end $$;
create trigger trg_caixa_periodo_imutavel before update or delete on public.caixa_periodos for each row execute function public.caixa_periodo_so_situacao();
create trigger trg_caixa_periodo_truncate before truncate on public.caixa_periodos for each statement execute function public.ledger_imutavel();

do $$
declare t text; f regprocedure;
begin
  foreach t in array array['caixa_periodos', 'caixa_contagens', 'caixa_reaberturas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
    if t <> 'caixa_periodos' then
      execute format('create trigger trg_ledger_imutavel before update or delete or truncate on public.%I for each statement execute function public.ledger_imutavel()', t);
    end if;
  end loop;
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('caixa_periodo_travar', 'caixa_periodo_carimbar', 'caixa_fechamento_exigir_periodo', 'caixa_periodo_so_situacao',
      'caixa_periodo_esperado', 'caixa_abrir', 'caixa_conferir', 'caixa_fechar', 'caixa_reabrir') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;
grant execute on function public.caixa_periodo_esperado(uuid, uuid), public.caixa_abrir(uuid, uuid, integer, text, text, uuid),
  public.caixa_conferir(uuid, uuid, integer, text, uuid), public.caixa_fechar(uuid, uuid, integer, integer, text, text, date, text, uuid, uuid),
  public.caixa_reabrir(uuid, uuid, text, text, uuid) to service_role;
commit;
```

<!-- down -->
```sql
begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from public.caixa_periodos) then
    raise exception 'rollback recusado: já existe caixa aberto ou fechado por período';
  end if;
end $$;
drop trigger trg_caixa_periodo on public.comandos;
drop trigger trg_caixa_periodo on public.caixa_movimentos;
drop trigger trg_caixa_periodo on public.caixa_ajustes;
drop trigger trg_caixa_periodo on public.caixa_recebimentos_carteira;
drop trigger trg_caixa_fechar_por_periodo on public.caixa_fechamentos;
drop function public.caixa_reabrir(uuid, uuid, text, text, uuid);
drop function public.caixa_fechar(uuid, uuid, integer, integer, text, text, date, text, uuid, uuid);
drop function public.caixa_conferir(uuid, uuid, integer, text, uuid);
drop function public.caixa_abrir(uuid, uuid, integer, text, text, uuid);
drop function public.caixa_periodo_esperado(uuid, uuid);
drop function public.caixa_fechamento_exigir_periodo();
drop function public.caixa_periodo_carimbar();
drop function public.caixa_periodo_travar(uuid, uuid);
drop table public.caixa_reaberturas;
alter table public.caixa_recebimentos_carteira drop column caixa_periodo_id;
alter table public.caixa_ajustes drop column desfaz_id, drop column caixa_periodo_id, drop constraint caixa_ajustes_empresa_id;
alter table public.caixa_movimentos drop column caixa_periodo_id;
alter table public.comandos drop column caixa_periodo_id;
alter table public.caixa_fechamentos drop constraint caixa_fechamentos_periodo_check, drop column caixa_periodo_id,
  drop column primeira_contagem_centavos, drop column fica_centavos, drop column destino, drop constraint caixa_fechamentos_empresa_id;
drop table public.caixa_contagens;
drop table public.caixa_periodos;
drop function public.caixa_periodo_so_situacao();
commit;
```

## 7. Limites
- Uma gaveta por unidade na tela; a coluna `gaveta` já existe para mais.
- Com duas unidades abertas, retirada e reforço pedem a unidade, que `caixa_ajustes` não tem. Resolver antes da 2ª unidade.
- Pagamento da equipe em dinheiro não baixa a gaveta. Até ligar os dois, a pessoa lança em Retirar.
- Movimentos antigos ficam sem período e continuam só no relatório por dia.
- O destino do dinheiro que sai é informado, não conferido.
- Telas em `ui/gaveta.js`, prova em `caixa-gaveta.e2e.js`. **Produção não verificada.**
- Diferença na abertura e na conferência fica no registro da gestão, sem alerta no Painel. Lista de caixas anteriores não foi feita.
- O recibo não grava o ciclo da venda; correção de comanda paga (#344) ainda precisa disso.

## 8. Prova
Servidor: `node --test backend/tests/caixa-por-periodo-049-gate.test.js`.

Banco: `TEST_DB=<banco com as migrations> node supabase/tests/prova_caixa_periodo_draft.mjs`: lê a `049`, confere que é igual a este documento, aplica em clones descartáveis e roda o caminho feliz, as recusas, as corridas entre venda e fechamento e os controles negativos.
