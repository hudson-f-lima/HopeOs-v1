# Decisões arquiteturais — KortexOS

## D-001 — Backend como fonte de verdade
- Regras críticas de preço, comissão, estoque, agenda e financeiro permanecem no backend.

## D-002 — Fundação física
- As migrations físicas vigentes são 001–006. Migrations 007+ permanecem não autorizadas enquanto houver P0.

## D-003 — Perímetro de autenticação
- O perímetro atual usa Bearer `API_ACCESS_TOKEN`; não é autenticação final por usuário nem prova de multi-tenant seguro.

## D-004 — `req.auth` como seam para identidade futura
- `req.auth` (empresa_id/user_id/actor_id/role/unit_ids) é populado pelo backend em `requireAuth`, nunca a partir de claims do cliente. Hoje só `empresa_id` tem valor real (vindo de `DEFAULT_EMPRESA_ID`); os demais campos ficam `null`/`[]` para não simular identidade que não existe.
- `actor_id`, RBAC e `unit_id` permanecem BLOQUEADOS até haver migration 007 autorizada (nova coluna/tabela) e um mecanismo real de identidade (JWT/Supabase Auth). Não simular autoria com ator compartilhado.

## D-005 — Modelo canônico de identidade, tenant, RBAC e autoria (proposta)
- Arquitetura completa em [`docs/adr/ADR-005-identity-tenant-rbac-actor.md`](adr/ADR-005-identity-tenant-rbac-actor.md). Status: PROPOSTA, aguardando nova revisão e aprovação do Platform Owner — nenhum código ou migration foi alterado.
- Resumo da decisão: Supabase Auth com JWT para o principal `user`; membership mínimo (`app_users` → `empresa_memberships` → `membership_units`); RBAC por role fixa (enum), sem tabela de permissões genérica; `empresa_id`/`role`/`unit_ids` sempre resolvidos no banco a partir da membership, nunca por claim do JWT ou do cliente; `actor_id` referencia `app_users.id`; autoria modelada por tipo de tabela (evento vs. estado vs. derivada), não como coluna genérica em todas as tabelas; `API_ACCESS_TOKEN` mantido em paralelo até condição de remoção explícita.
- **Correção desta revisão (bloqueio do Red Team):** dois principals formalmente distintos e nunca intercambiáveis — `user` (humano, membership/role/actor_id) e `integration` (servidor-a-servidor, credencial própria em `integrations`/`integration_credentials`/`integration_scopes`/`integration_audit_events`, sem role humana, sem membership, sem `actor_id` de pessoa). Integração nunca reutiliza o `API_ACCESS_TOKEN` global como destino final nem escolhe seu próprio `empresa_id`.
- Migration 007 é apenas desenhada na ADR (tabelas de usuário e de integração, ordem, backfill, rollback) — segue não autorizada para execução.

## D-006 — Sugestão de horários (slots-âncora) sem migration
- Exceção ao bloqueio de "novas features" do `AGENTS.md`, autorizada pelo Platform Owner na sessão de 2026-10-16 ("descartar o que está errado, reaproveitar o que funciona e corrigir"; depois "autonomia máxima").
- Origem: proposta externa (Gemini "Onda 1 Smart Slots"). Aproveitada só a ideia de geometria de agenda; descartados schema paralelo, RPCs `SECURITY DEFINER` com tenant vindo do cliente, fechamento financeiro fora do backend e UI com dados mockados.
- Implementação: motor puro no backend (`SlotEngine`), `GET /agenda/slots` somente leitura, PWA só exibe. Duração efetiva única para sugerir e gravar.
- Não resolve a corrida de double-booking: a garantia definitiva é exclusion constraint no banco (migration 007+, não autorizada).

## D-007 — Migration 007 e implementação da ADR-005
- Autorizada pelo Platform Owner em 2026-10-16 (resposta explícita: "Criar, testar e aplicar em prod"). Fundação física passa a ser 001–007; 008+ segue não autorizada.
- Implementação: identidade (`app_users`), membership/RBAC por role fixa, unidades, principal de integração separado, autoria por categoria de tabela, agenda atômica e fechamento de `anon`/`authenticated` com RLS deny-all. Desvios e limites registrados no Status da ADR-005.
- Produção: aplicação PENDENTE — a sessão não tinha acesso ao projeto Supabase de produção e o backend no Render estava suspenso. Procedimento, verificação e rollback em `docs/RUNBOOK_MIGRATION_007.md`.
- `API_ACCESS_TOKEN` continua aceito (flag `LEGACY_TOKEN_AUTH_ENABLED`) até adoção medida de 100% e nova autorização.

## D-008 — Assistente de configuração (Onda A) sem migration
- Autorizado pelo Platform Owner em 2026-11-08 ("Autorizo a Onda A, pode implementar"), a partir da análise `docs/planning/ONBOARDING_SETUP_ANALISE.md`. Exceção ao bloqueio de "novas features", como D-006.
- Escopo: 6 fases (dados, horários, pagamentos, cardápio por nicho, equipe com ajustes, simulação) usando só tabelas existentes; `GET/PATCH /api/empresa` passa a existir.
- Progresso derivado dos dados (sem coluna de estado): retoma em qualquer aparelho e não diverge do cadastro. "Fazer depois" vale para a sessão do navegador.
- A simulação usa `/checkout/preview`: nunca grava no ledger.
- Fora do escopo (Ondas B/C, não autorizadas): CNPJ/salão-parceiro, buffer, cargos, comissão por categoria, régua de faltas, sinal, gateway, overtime.

## D-009 — Onda B e migration 008
- Autorizadas pelo Platform Owner em 2026-11-08 ("Autorizo a Onda B e a migration 008"). Fundação física passa a 001–008; 009+ segue não autorizada.
- Escopo: CNPJ (com dígito verificador), razão social, salão-parceiro; buffer de higienização (0/5/10/15) respeitado na sugestão de horários e no `agendamento_criar` (redefinido na 008); cargos e categorias; herança da comissão (ajuste do profissional → cargo ou categoria pelo `modelo_heranca` do serviço → comissão do serviço, que sempre existe); régua de faltas só como alerta; relatório de cota-parte do mês.
- Fora: coluna de estado do onboarding (o progresso continua derivado dos dados, D-008); cobrança de sinal, gateway, overtime e máquina própria (Onda C, não autorizada).
- `FIXED_SERVICE` é o padrão de `modelo_heranca`: serviços existentes mantêm exatamente a comissão atual.

## D-010 — Migrations em produção pela integração GitHub do Supabase
- Contexto (2026-11-08): o Platform Owner reativou o `hopeos-v1` e ligou a integração GitHub do Supabase ("Deploy to production" na `main`, working directory `.`). Só tinha acesso pelo celular, e lá o conector do Supabase não mostra a confirmação de SQL destrutivo. Por isso aplicar pelo SQL Editor ou pelo conector não funcionava. O Platform Owner pediu o merge do PR #16.
- Feito: o histórico `supabase_migrations.schema_migrations` foi alinhado aos nomes dos arquivos. Antes estava `20261016…`, gravado pelo conector. Depois ficou `001`…`005`. A mudança mexeu só no registro, não no schema, e foi validada antes com a Supabase CLI 2.122.1 num Postgres local no mesmo estado. Com o merge do #16 (`5cff579`), a integração aplicou 006, 007 e 008. A verificação do runbook deu 12/12 `true` e o advisor de segurança só traz INFO "RLS sem policy", que é o deny-all esperado.
- Consequência: **merge na `main` passa a executar SQL em produção.** A regra "não executar SQL sem autorização" agora inclui o merge de qualquer arquivo em `supabase/migrations/`.
- Trava: `supabase/migrations.lock` guarda o sha256 de cada migration autorizada e a decisão que a autorizou. `supabase/tests/check_migrations.sh` roda no CI e falha em migration nova sem linha no lock, em migration já aplicada que foi editada, em arquivo apagado e em nome fora do padrão `NNN_nome.sql`. Autorizar uma migration nova = adicionar a linha no lock no mesmo PR, citando o D-xxx.
- Limite: a trava só bloqueia o merge se o check estiver como obrigatório na proteção da `main` (GitHub → Settings → Branches). Isso é PENDENTE do Platform Owner. Sem essa proteção, o check só avisa.

## D-011 — Auditoria de estado, correções de segurança e lembretes de confirmação
- Pedido do Platform Owner em 2026-11-08: "Rodar uma auditoria de estado do software, desenvolva as habilidades necessárias e complete o software; faça um benchmark global e cross-indústria". Relatório: `docs/audit/AUDITORIA_E_BENCHMARK_2026-11.md`.
- Escopo executado (sem migration, sem fornecedor, sem Onda C):
  - dependências de produção sem vulnerabilidade (`express` 4.22.3, `morgan` 1.12.1; `xlsx` só em dev);
  - CORS por origem exata;
  - máquina de estados mínima da agenda: `concluido`/`fechado`/`reagendado` são finais;
  - lembretes de confirmação via wa.me (`GET /api/agenda/lembretes` + tela na Agenda).
- Por que lembrete manual e não automático: o envio automático exige fornecedor (WhatsApp Cloud API, custo por conversa, templates aprovados). No estudo citado no relatório, o lembrete feito pela equipe teve resultado igual ou melhor que o automático. É reversível e não custa nada.
- Fora (registrado como lacunas priorizadas no relatório): estorno de comanda e pagamento de comissão (exigem migration 009+); agendamento online pelo cliente; fechamento de caixa; sinal/clube/Pix (Onda C); NFS-e (fornecedor).

## D-012 — Blueprint Beauty & Wellness: análise, presença, fechamento de caixa e KPIs do piloto
- Pedido do Platform Owner em 2026-11-08, com dois blueprints externos: "Analise e desenvolva e2e, fix os pontos cegos". Análise em `docs/planning/BLUEPRINT_BEAUTY_WELLNESS_ANALISE.md`.
- Execução em agentes paralelos: A (caixa), B (KPIs), C (segurança + E2E no CI) e D (desenhos). O supervisor revisou, integrou e validou.
- Entrou (sem migration, sem fornecedor):
  - máquina de estados completa da agenda, com presença (check-in → na cadeira);
  - checkout recusa gorjeta negativa e desconto acima do total;
  - data/hora da comanda definidas pelo servidor no fuso da empresa (antes, UTC do Postgres ou data enviada pelo cliente);
  - `GET /api/caixa/fechamento` (só leitura);
  - `GET /api/relatorios/piloto` (falta, reagendamento no checkout, retorno do cliente novo e confirmação prévia, por salão e por profissional, sem bônus);
  - `tabular-nums`;
  - desenhos DRAFT de estorno (009) e de agendamento online.
- Rejeitado da spec: trava de agenda condicionada a sinal pago (não protege a maioria dos horários; enum inválido) e `process_checkout_atomic` (sem tenant, sem idempotência, `UPDATE` sobre o registro).
- Não fazer sem parecer trabalhista: gamificação com prêmio, metas e bônus, 360°/9-box, distribuição de clientes por desempenho (risco de descaracterizar a parceria da Lei 13.352/2016).

## D-013 — Migration 009: estorno de comanda e ledger imutável
- Autorizado pelo Platform Owner em 2026-11-09 (escolha "Estorno de comanda"), com merge autorizado "quando estiver verde". Fora: presença com horário, ficha técnica.
- Modelo: lançamentos inversos em 4 tabelas próprias (`comanda_estornos`, `_itens`, `_pagamentos`, `_gorjetas`), linha negativa `estorno_pagamento` em `caixa_movimentos` na data do estorno, tipo de estoque `devolucao`, RPC `comanda_estornar` (security definer, advisory lock por comanda, idempotência por chave + md5 do payload, papel conferido no banco).
- Padrões adotados (recomendados no desenho; revisáveis pelo Platform Owner):
  - só admin/gestor estornam (`checkout:estornar`, userOnly; token legado e integração não estornam);
  - comissão e cota-parte entram no mês do estorno;
  - prazo de 30 dias da data da comanda;
  - a agenda não muda;
  - o salão absorve a taxa da maquininha;
  - no parcial a gorjeta fica, no total é revertida;
  - comanda de dia anterior é estornada com lançamento hoje (`APP_TIMEZONE`).
- **Ledger imutável por trigger** (update/delete/truncate) em comandos, itens, pagamentos, gorjetas, caixa, estoque e tabelas de estorno. `service_role` perde update/delete nelas. Consequência intencional: `clear-test-data` e exclusão de empresa/produto/comanda com histórico exigem SQL autorizado (RUNBOOK §4.1).
- Relatórios descontam o estorno no dia/mês do estorno: financeiro, dashboard, insights de margem e fluxo de caixa, cota-parte, fechamento de caixa. Piloto e retenção não mudam (a visita aconteceu).

## D-014 — Trilha de status da agenda e agendamento online (sem migration)
- Pedido do Platform Owner em 2026-11-09: "Continue o desenvolvimento do software até o final".
- **Trilha:** criação, status, reagendamento, duração e conclusão pelo checkout gravam em `agendamento_eventos` (tabela da 001). A gravação é best-effort e não guarda PII. Rota `GET /api/agenda/:id/historico` e "Histórico" na PWA. O KPI de confirmação prévia passa a ser medido por período quando há trilha.
- **Agendamento online pelo link** (`agendar.html?s=<slug>`, `/api/public/agendar/:slug`):
  - o tenant vem só do mapa `PUBLIC_BOOKING_LINKS` no servidor (opção B do desenho);
  - **desligado por padrão**, e a variável não está no `render.yaml`;
  - tem revalidação de horário no backend, deduplicação sem revelar nome, limites por número, salão e IP, honeypot, recusa genérica para a régua `exigir_sinal` e evento de origem com IP truncado.
- **Para ligar em produção, faltam:**
  - aviso de privacidade aprovado;
  - Red Team;
  - decisão sobre spam sem verificação do número (PARCIAL);
  - decisão sobre o rate limit em memória por instância.

## D-015 — Backend oficial no Render, Red Team, ferramentas de operação e correções
- **Backend oficial (Platform Owner, 2026-11-09, revisado no mesmo dia):** a escolha inicial foi o serviço do Blueprint (`hopeos-v1-rvo9`), mas na operação o Platform Owner manteve **`HopeOs-v1` em `https://hopeos-v1.onrender.com`** (já conectado ao `hopeos-v1`, login validado: 401 para credencial inválida) e suspendeu o rvo9. Oficial = **`https://hopeos-v1.onrender.com`**. Consequência: esse serviço NÃO é gerenciado pelo `render.yaml` — variáveis, build command e headers do site estático são configurados no painel; o `render.yaml` serve de referência.
  - O serviço antigo `HopeOs-v1` (`https://hopeos-v1.onrender.com`, criado à mão) deve ser **suspenso**.
  - Motivo: variáveis, headers e a CSP do site estático passam a vir do `render.yaml` versionado.
  - `config.json`, a CSP do `render.yaml`, a CSP de `agendar.html`, as ferramentas `ops/`, o runbook e as skills apontam para o rvo9.
- **Red Team (Agente H):**
  - CRÍTICOS corrigidos: zeramento do rate limit por spray; XSS no FuzzyField; `?apiBase=` aceito em qualquer host.
  - REAIS corrigidos: IPv6 /64; 9º dígito no celular; cadastros duplicados; PII em log; escapes.
  - Relatório: `docs/audit/RED_TEAM_2026-11.md`. O agendamento online continua desligado até o aviso de privacidade aprovado (`docs/planning/AVISO_PRIVACIDADE_AGENDAMENTO_DRAFT.md`) e a decisão sobre spam e verificação do número.
- **Ferramentas (Agente I):** `backend/scripts/ops/doctor.js`, `bootstrap-admin.js` (simulação por padrão) e `smoke.js`. Recusam o projeto `kortex-os-v2-staging`. Procedimento na skill `deploy-producao`.
- **Correções (Agente J):**
  - checkout valida a máquina de estados da agenda antes de gravar;
  - fluxo de caixa projetado pela data da comanda (antes, todo o histórico caía em hoje);
  - ocupação com o expediente real;
  - insights e retenção no fuso da empresa;
  - memory backend com a idempotência do RPC.

## D-016 — Segunda auditoria + benchmark, ganhos do profissional, saída para o contador e encaminhamento das integrações
- **Pedido (Platform Owner, 2026-11-10):** benchmark global e cross-indústria; corrigir, criar e completar o que está ausente ou parcial; o que depender de integração futura fica encaminhado; verificar pontos cegos; criar as skills para completar o software.
- **Regra aplicada:** só entra o que não exige migration, fornecedor nem custo. O resto vira item de `docs/planning/INTEGRACOES_FUTURAS.md` com contrato, pré-requisitos e aceite.
- **Entregue (sem migration):**
  - `GET /api/relatorios/meus-ganhos` + aba Gestão > Ganhos. Ação RBAC nova `relatorios:proprio` (admin, gestor, profissional com escopo próprio). Fecha o limite "Relatórios do profissional" da ADR-005.
  - `GET /api/relatorios/servicos-prestados` + botão "Exportar para o contador (CSV)". Sem dado de cliente. É apoio à NFS-e, obrigatória para ME/EPP do Simples desde 2026-11-01; o sistema não emite nota.
  - `X-Request-Id` em toda resposta, no corpo do erro 5xx e no log. Erro inesperado (sem status da aplicação) responde `INTERNAL_ERROR` com texto genérico: a mensagem crua da exceção não vai mais ao cliente.
  - Correção: a PWA chamava `/lista-espera` para o profissional (403 a cada abertura) e mostrava a aba "Espera" a quem não pode usar.
- **Não feito, por regra:** pagamento de comissão e fechamento de caixa salvo (migration 010); sinal, Pix e clube (Onda C); emissão de NFS-e e WhatsApp automático (fornecedor); alertas (fornecedor ou tarefa agendada).
- **Skills novas:** `completar-lacuna`, `integracao-futura`, `usabilidade-pwa`.
- **Relatório:** `docs/audit/AUDITORIA_E_BENCHMARK_2026-11-10.md`. Recomendação: parar de construir e fazer o teste de ponta a ponta com dado real.

## D-017 — Migration 010: pagamento de comissão e fechamento de caixa salvo; monitor de produção
- **Autorização (Platform Owner, 2026-11-10):** "desbloquear e implementar todas as funcionalidades ausentes". Interpretação aplicada: autoriza a migration 010 para o que **não depende de fornecedor**. O merge do PR (que executa a 010 em produção, D-010) depende de confirmação explícita.
- **Migration 010** (`010_comissao_pagamentos_caixa_fechamento.sql`, rollback `010_down.sql`, gate `gate_010.sql`):
  - `comissao_pagamentos`: pagamento, vale e estorno. Estorno espelha o original (mesma empresa, profissional e valor), uma única vez, e não se estorna estorno.
  - `caixa_ajustes`: sangria e suprimento com motivo.
  - `caixa_fechamentos`: foto do dia (fundo, esperado, contado, diferença). Fechar de novo grava outra linha; vale a mais recente.
  - As três tabelas são imutáveis (reusam `ledger_imutavel` da 009), com RLS deny-all e `service_role` só com select e insert. Autor humano obrigatório.
- **API:** `GET/POST /api/comissoes/pagamentos`, `POST /api/comissoes/pagamentos/:id/estorno`, `POST /api/caixa/ajustes`, `POST /api/caixa/fechamentos`; `GET /api/caixa/fechamento` passa a considerar fundo e ajustes e a informar o último fechamento. Ações RBAC novas, ambas `userOnly`: `comissoes:pagar` (admin, gestor) e `caixa:operar` (admin, gestor, recepção).
- **Regras:** saldo = ganho acumulado − (pagamentos + vales − estornos). Pagamento não passa do saldo; vale pode (saldo fica negativo). O esperado do caixa é calculado pelo servidor na hora do fechamento; o cliente só informa contado e fundo.
- **Limites conhecidos:**
  - o teto do pagamento é conferido pela API, não pelo banco: duas requisições simultâneas podem passar do saldo (o lançamento fica registrado e pode ser estornado);
  - o dia fechado não é travado: comanda ou ajuste posterior marca o fechamento como "desatualizado" em vez de ser recusado;
  - sangria e suprimento só no dia corrente;
  - parecer trabalhista (piso, vínculo, metas) continua pendente e não é resolvido pelo registro do pagamento;
  - nenhuma das rotas novas rodou contra o Supabase real: os gates usam banco em memória e Postgres local.
- **Monitor:** `.github/workflows/monitor.yml`, a cada 30 minutos: API, login (detecta Supabase pausado) e PWA. Falha gera e-mail do GitHub ao dono.
- **Continua encaminhado (exige fornecedor, conta e chave):** gateway de pagamento/Pix/sinal/assinatura, emissão de NFS-e, WhatsApp automático. Também fora: agendamento online (aviso de privacidade + Red Team), gamificação (parecer trabalhista), multiunidade.
- **Regra de migrations:** passa a ser "não criar 011+, não tocar 001–010". Com autorização do Platform Owner (2026-11-10, "alterar as regras para resolver todo e qualquer conflito"), `CLAUDE.md`, `AGENTS.md` e as skills foram atualizados. Escopo aplicado, de propósito estreito: (1) a faixa de migrations; (2) em `AGENTS.md`, "não implementar novas features" passou a "…sem autorização registrada em `docs/DECISIONS.md`", porque a regra literal contradizia D-016 e D-017. Nenhuma regra de segurança, tenant, `service_role`, SQL ou produção foi afrouxada.
- **Melhores práticas globais:** pesquisa em `docs/audit/MELHORES_PRATICAS_GLOBAIS_2026-11-10.md`. Só diagnóstico; nada implementado a partir dela.

## D-018 — Aviso de privacidade aceito ao criar a conta e entrar; gamificação e metas aprovadas
- **Decisão (Platform Owner, 2026-11-10):** "aviso de privacidade é aprovado ao aceitar criar a conta e login"; "gamificação e metas aprovado".
- **Aviso de privacidade — implementado, sem migration:**
  - No primeiro acesso (logo depois de definir a senha pelo convite, ou no login), a PWA mostra o aviso e só segue com "Li e aceito". "Não aceito" encerra a sessão. A tela de login informa que entrar implica ter lido o aviso.
  - O aceite fica em `app_metadata.hopeos_privacy = {versao, aceito_em}` do usuário no Supabase Auth. `app_metadata` só é alterável pelo servidor (`user_metadata` o próprio usuário altera).
  - Versão em `PRIVACY_NOTICE_VERSION` (padrão `2026-11-10`). Trocar a versão faz todos aceitarem de novo.
  - API: `GET /api/me` devolve `privacidade {versaoAtual, versaoAceita, aceitoEm, pendente}`; `POST /api/auth/privacidade/aceite {versao}` só registra a versão vigente.
- **Limites:**
  - **O aceite cobre a equipe (quem tem conta). Não cobre o cliente do salão**, que agenda pelo link público sem criar conta. O agendamento online já registra o aceite do aviso próprio em cada agendamento (D-014) e continua desligado: faltam os dados do salão no texto (CNPJ, contato), o Red Team em produção e a variável `PUBLIC_BOOKING_LINKS`.
  - O bloqueio é da tela. A API não recusa requisições de quem ainda não aceitou: recusar poderia trancar para fora quem está com a versão antiga do app em cache. Avaliar depois que a versão nova estiver em todos os aparelhos.
  - O texto é um modelo aprovado pelo dono, não um parecer jurídico. O controlador é o salão.
  - Em produção, o admin atual verá o aviso no próximo acesso depois do deploy.
- **Gamificação e metas — aprovadas, não implementadas:** a aprovação remove o bloqueio "sem parecer trabalhista" de D-012 por decisão do dono (o risco de caracterizar subordinação no regime de salão-parceiro continua existindo e passa a ser risco aceito). Falta definir o escopo: metas individuais, ranking entre colegas, prêmio. Meta gravada exige migration 011, que precisa de autorização própria.

## D-019 — Migration 011: metas mensais e ranking; merge do PR #22 e 010 em produção
- **Autorização (Platform Owner, 2026-11-10):** "1. Ok" para o merge do PR #22; "2. Todos" para o escopo da gamificação (metas individuais, ranking da gestão e ranking visível à equipe), depois de informado que meta gravada exige a migration 011. O merge do PR com a 011 depende de confirmação explícita.
- **PR #22 mesclado** (`5592761`). **Migration 010 aplicada em produção** pela integração GitHub: três tabelas com RLS, `service_role` só com select e insert, sem update/delete, e dois triggers de imutabilidade em cada uma (conferido por SQL). Backend novo no ar (`X-Request-Id` presente).
- **Migration 011** (`011_metas_ranking.sql`, rollback `011_down.sql`, gate `gate_011.sql`): tabela `metas` (profissional, mês, tipo `faturamento`|`atendimentos`, alvo; uma por profissional/mês/tipo) e coluna `empresas.ranking_visivel_equipe` (padrão `false`). Meta é configuração: pode ser alterada e removida.
- **API:** `GET /api/metas?mes`, `PUT /api/metas`, `GET /api/gamificacao/ranking?mes`; `PATCH /api/empresa` aceita `rankingVisivelEquipe`. Ações RBAC: `metas:read`, `metas:write` (gestão, só usuário), `ranking:read`.
- **Regras:**
  - o progresso nunca é gravado; sai do checkout, menos os estornos do mês. Só serviço conta;
  - profissional vê só as próprias metas;
  - ranking: a gestão sempre vê, com valores. A equipe só vê se o salão ligar, e recebe posição, atendimentos e proporção do líder — **nunca o valor em reais de um colega**;
  - recepção não vê metas nem ranking;
  - sem prêmio em dinheiro e sem efeito em comissão, agenda ou distribuição de clientes.
- **Risco aceito pelo dono:** metas e ranking entre parceiros são indícios que pesam para caracterizar subordinação no regime de salão-parceiro (Lei 13.352/2016). Não houve parecer trabalhista. Mitigações embutidas: ranking para a equipe desligado por padrão, sem valores de colegas, sem prêmio, sem consequência automática.
- **Não feito:** prêmio, ligas, quiz, avaliação 360°, distribuição de clientes por desempenho, metas da equipe ou do salão.
- **Regra de migrations:** passa a "não criar 012+, não tocar 001–011" (`CLAUDE.md`, `AGENTS.md`, skills), dentro da autorização de 2026-11-10 para alinhar as regras ao que foi aprovado.

## D-020 — Comanda com vários itens e profissionais; produtos nas metas e no ranking
- **Relato do Platform Owner (2026-11-11), primeiro achado de uso real:** no checkout não havia como adicionar mais serviços nem mais produtos. Cenário real: o cliente agenda um serviço e, durante o atendimento, compra serviços extras de outros profissionais e vários produtos; tudo numa comanda só.
- **Diagnóstico:** o backend já aceitava vários itens, cada um com o seu profissional (`POST /checkout/close`, `itens[]`). **A tela é que limitava** a um serviço, um produto e um profissional. As abas "Serviços | Produtos" do checkout eram MOCKADAS: não faziam nada além de escrever no console.
- **Corrigido (sem migration, sem mudança de API):**
  - botão "+ Adicionar à comanda": cada toque inclui o serviço e/ou o produto escolhidos, com quantidade do produto e o profissional que atendeu ou vendeu. Lista de itens com subtotal e remoção. Limite de 50 itens na tela;
  - o fluxo simples (escolher um serviço e simular) continua igual;
  - abas falsas removidas;
  - campo de busca: apagar o texto à mão desfaz a escolha (antes a escolha ficava escondida e ia para a comanda); `setValue(null)` limpa o texto; a lista não fecha mais sozinha quando se volta ao campo em menos de 200 ms.
- **Metas e ranking com produtos (migration 011, ainda não aplicada em produção quando foi alterada):**
  - novo tipo de meta `produtos` (venda de produtos pelo profissional, em centavos);
  - ranking por critério: `servicos`, `produtos` ou `total`; a gestão vê também serviços, produtos e ticket médio de cada um;
  - cada item conta para o profissional gravado nele. Produto sem vendedor não conta para ninguém.
- **"Complementos":** serviço extra vendido durante o atendimento é gravado como serviço do profissional que o executou e já entra em serviços, atendimentos e ticket médio. **Não existe marcação de "extra × agendado"** nem de "quem vendeu" quando é diferente de quem executou. Isso exigiria coluna nova em `comando_itens` (tabela imutável) e, portanto, migration.
- **Limites:**
  - o subtotal da tela usa o preço de tabela do serviço; preço diferenciado por profissional só aparece no resumo vindo do servidor (já era assim);
  - o vínculo com a agenda continua sendo de um agendamento por comanda;
  - **fuso do aparelho:** a PWA calcula "hoje" pelo relógio do aparelho, e o servidor pelo fuso do salão. Aparelho em outro fuso (ou entre 21h e meia-noite de Brasília num aparelho em UTC) vê a agenda do dia errado. Não afeta quem usa o app no próprio salão. Apareceu porque três roteiros antigos falhavam nesse intervalo; o runner de E2E passou a rodar o navegador no fuso do salão. A correção de produto (a tela usar o fuso da empresa) fica em aberto;
  - a migration 011 foi editada depois do primeiro push do PR #23 (novo tipo de meta). É permitido porque ainda não tinha sido aplicada em produção; o hash no `migrations.lock` foi atualizado.

## D-021 — Caminho do produto (evoluir o HOPE OS) e backup diário com restauração testada
- **Contexto (2026-11-11):** o Platform Owner enviou uma especificação de SaaS multi-tenant com outra stack (Next.js, Prisma, NestJS/Fastify, Redis, monorepo). Não foi iniciada: reescreveria o que já está em produção e testado. Sem preferência do dono entre os caminhos, vale a recomendação: **evoluir o HOPE OS** na stack atual. A lista priorizada foi aprovada ("Aprovado").
- **Mapa da especificação × HOPE OS:** isolamento por salão, RBAC, agenda com trava, comissão, caixa, estorno, estoque, portal público (desligado), dashboard e agenda do profissional = REAL. Multiunidade, lembretes e recuperação de inativos = PARCIAL. Cliente com login, recorrência e assinatura, anamnese, pontos/cashback, gateway, sincronização de calendário, NFS-e, Redis e Docker = AUSENTE.
- **Ordem aprovada:** (1) backup com restauração testada; (2) ligar o agendamento público (depende de dados do salão, Red Team em produção e variável no Render); (3) anamnese; (4) gateway de pagamento (depende de fornecedor); (5) cliente com login e fidelidade.
- **Item 1 — PARCIAL:**
  - entregue: `backend/scripts/ops/backup.js` (exporta o schema `public` pelo PostgREST, só leitura), `restore-check.js` (carrega num Postgres limpo e confere contagem, ids e somas em centavos por tabela) e `supabase/tests/backup_restore.sh` no CI, com controles negativos; `docs/RUNBOOK_BACKUP.md`;
  - **não entregue: a rotina diária.** Foi escrita como workflow do GitHub Actions e barrada antes do commit: o repositório é público, o arquivo com dados pessoais dos clientes ficaria baixável por qualquer conta do GitHub (protegido só por frase-senha) e a chave secreta do Supabase teria de ir para o GitHub. Tratar isso como "limite aceitável" foi um erro de julgamento da sessão; é decisão do dono;
  - **decisão pendente do dono:** plano pago do Supabase com backup do provedor (recomendado), rotina no GitHub com repositório privado (exige migrar o site do Pages), ou rotina em repositório público (não recomendado).
- **Backup automático em produção continua AUSENTE.**
- **Adiado pelo Platform Owner (2026-11-11):** "por enquanto não fazer o backup, vamos deixar para outra etapa". O risco (perda total de dados sem cópia fora do Supabase) fica aceito até lá. As ferramentas e o teste de restauração ficam prontos para quando a etapa for retomada.
- **Item 3 (anamnese):** não iniciado. É dado de saúde (dado pessoal sensível na LGPD): exige migration 012 e definição de quem pode ler, antes de qualquer código.
- **Migration 011 conferida em produção** (2026-11-11): tabela `metas` com os três tipos, RLS ligado, sem acesso anônimo, coluna `ranking_visivel_equipe` criada.

## D-022 — Redesign de UI/UX: fase 1 (tokens, modo escuro e cartão "Agora" do profissional)
- **Pedido e aprovação (Platform Owner, 2026-11-11):** redesenhar a interface (moderna, baixa carga cognitiva, adaptada por papel, claro e escuro). A proposta em quatro telas foi aprovada ("Aprovado"); ordem acordada: celular primeiro, desktop depois.
- **Proposta de design:** canvas privado do Claude com quatro telas (recepção e gestor em desktop; barbeiro e comanda no celular). É referência visual, não código.
- **Fase 1 — entregue, sem migration e sem mudança de API:**
  - **Tokens de cor únicos** em `css/app.css`: as ~100 cores fixas do CSS e as do JS viraram variáveis. Primária `#6d28d9` (a anterior, `#7c6af7`, não atingia 4,5:1 como texto sobre branco).
  - **Modo escuro** por `prefers-color-scheme`: só os tokens mudam; nenhum componente tem regra própria.
  - **Tipografia Inter**, títulos em caixa normal, rótulos de campo sem maiúsculas.
  - **Alvos de toque** de pelo menos 44 px em botões, campos e menu inferior; botão principal com 52 px.
  - **Cartão "Agora"** (`js/ui/agora.js`) no topo da Agenda, só para o profissional: atendimento do momento, uma ação principal por estado (chegou → iniciar → concluir e abrir comanda) e os três próximos horários.
  - Correções achadas pelos prints: menu inferior e botões flutuantes com texto branco sobre fundo claro; dias da semana com fundo branco fixo no escuro; diálogo de confirmação com cores fixas; lupa em emoji nos campos de busca.
- **Verificação:** prints em 390×844 nos dois modos para recepção, profissional e admin (agenda, comanda, dashboard, gestão), olhados um a um; E2E `agora` confere fundo claro e escuro, altura do botão e a cor do menu.
- **Não feito nesta fase:** telas de desktop (recepção com grade e gaveta; gestor com indicadores), gaveta de adicionar item com atalhos, atalhos de teclado, esqueletos de carregamento, encurtar o Dashboard (hoje é uma página longa), redesenho de login, cadastros, caixa, estorno e assistente. Emojis ainda aparecem em alguns rótulos.
- **Limite:** os prints foram vistos por quem implementou, em navegador de teste. Aparelho real e leitor de tela não foram testados.
- **Fase 2 — Dashboard curto (2026-11-13, aprovada pelo Platform Owner), sem migration e sem mudança de API:**
  - **"Precisa de você" no topo:** só o que pede ação hoje, calculado do que a tela já carrega — caixa de hoje com comanda e sem fechamento (ou com movimento depois do fechamento), horários de hoje ainda sem confirmação e clientes para chamar de volta. Sem pendência, mostra "Nada pendente agora.".
  - **Resto recolhido** em quatro seções (`<details>`): Indicadores, Pagamentos e repasses, Fechamento de caixa e Comandas do dia. O painel recolhido passou a caber em cerca de uma tela e meia de celular.
  - **Não entrou:** comissão a pagar como pendência (exigiria uma chamada por profissional) e a lembrança de quais seções a pessoa deixou abertas.
  - **Verificação:** E2E `dashboard` (pendência do caixa aparece, o botão abre a seção, some depois do fechamento; seções começam recolhidas; abre por teclado; profissional não vê o painel) e 18/18 roteiros sob a CSP. Prints claro e escuro vistos em navegador de teste, não em aparelho real.


## D-023 — Desempenho e margem por forma de pagamento: adaptação da proposta externa (Onda 1)
- **Pedido (Platform Owner, 2026-11-13):** adaptar ao HOPE OS a proposta "Análise de Desempenho + Margem Variável (PIX vs Crédito)". Análise completa em [`planning/DESEMPENHO_MARGEM_ANALISE.md`](planning/DESEMPENHO_MARGEM_ANALISE.md).
- **Já existia (não refeito):** taxa por forma de pagamento gravada em cada pagamento e rateada por item; três modelos de comissão, um deles sobre o líquido; ocupação por profissional; metas e ranking.
- **Entregue, sem migration e sem mudança no ledger:**
  - **Sugestão de meta** (`GET /api/metas/sugestao`, só gestão): média dos 3 meses fechados anteriores + crescimento ajustável (padrão 5%). Só preenche o formulário; a gestão decide e salva. Sem movimento nos 3 meses, não sugere.
  - **Parcelado como forma de pagamento** (`credito_2x` … `credito_12x`) com **calculadora de taxa efetiva** (`GET /api/formas-pagamento/simular-taxa`): MDR + antecipação pro rata por juros simples, prazo médio de (n+1)/2 meses. É estimativa para preencher a taxa; vale o que for salvo na forma. Nenhuma taxa vem embutida no código.
  - **Painel:** margem por profissional mostra o que fica no salão; novo bloco "Líquido por forma de pagamento" com a taxa paga em cada forma.
  - **Dashboard atualiza ao abrir a aba** (antes só no início, no botão ou depois de uma comanda fechada no mesmo aparelho).
- **Não feito, por decisão pendente ou por risco:**
  - painel de desempenho individual com ocupação e faixas — depende de parecer trabalhista ou de aceite escrito do risco (vínculo em salão-parceiro, Lei 13.352/2016; LGPD art. 20);
  - rótulo "Risco de Desligamento" — não recomendado;
  - proficiência por tempo cronometrado — o dado é o toque no botão, manipulável;
  - comissão obrigatória sobre o líquido — continua escolha por regra de comissão;
  - tabela de MDR por parcelas e campo de parcelas na comanda — exigiria migration 012, não autorizada.
- **Limites:** a fórmula de antecipação é uma aproximação (adquirentes usam dias úteis, D+2 ou juros compostos); conferir com o extrato. Nomes e taxas das formas parceladas dependem de cadastro manual. Verificado em gate (`gamificacao-gate`, 19 testes) e E2E `metas`, com dados de teste.

## D-024 — Taxa da forma de pagamento visível antes de fechar a comanda
- **Decisão (Platform Owner, 2026-11-13):** aprovado o aviso da taxa no fechamento da comanda. Painel de desempenho individual continua fora: o dono não assume o risco trabalhista agora; a inteligência fica em dados financeiros e de volume do caixa.
- **Entregue, sem migration e sem mudança no fechamento:**
  - `POST /api/checkout/preview` passa a devolver `comparativoFormas`: a taxa de cada forma ativa sobre o total da comanda, pela mesma função do fechamento (`feeForPayment`), da mais barata para a mais cara. O fechamento não lê esse campo.
  - Na comanda, depois de "Simular", um aviso abaixo da forma de pagamento: quanto ela custa ao salão, quanto sobra, quanto a mais barata economizaria e um botão "Trocar para …" que troca a forma e simula de novo.
- **Desvio do plano proposto:** o cálculo não é feito no front-end. A tela só mostra o que o servidor calculou (regra: backend é a fonte de verdade do financeiro), e o aviso vale para qualquer forma com taxa, não só parcelado.
- **Quem vê:** todos os papéis que fecham comanda (admin, gestão, recepção e o profissional na própria comanda). Não é exposição nova: a taxa total já aparecia no resumo da comanda para esses papéis.
- **Limites:** com pagamento dividido o aviso não aparece (a taxa total continua no resumo). O aviso só aparece depois de simular, não no instante em que a forma é escolhida. A forma mais barata para o salão nem sempre é a que o cliente pode pagar; o aviso informa, não bloqueia.
- **Verificação:** `onda-b-gate` B90 (valores à mão, forma inativa fora, igualdade com a taxa do resumo) e E2E `comanda` (6x custa 19,64 em 205,00; "Trocar para Pix" zera a taxa; nada é gravado antes de fechar).

## D-025 — Atalhos "Mais vendidos" na comanda e cartão parcelado em lote
- **Pedido (Platform Owner, 2026-11-13):** (1) atalho para criar as formas de 2x a 12x; (2) "redesign da gaveta de adicionar item" com mais vendidos, busca e preservação de estado.
- **Mapeamento:** não existe gaveta de itens. A comanda monta os itens com campos na própria tela (serviço, produto, quantidade, profissional e "Adicionar à comanda"), populados pelo catálogo carregado no login (`state.catalog`, campos `FuzzyField`).
- **Entregue, sem migration e sem mudança no ledger:**
  - **Cartão parcelado em lote** (`POST /api/formas-pagamento/parcelados`, `cadastros:write`): taxas de 2–6x e 7–12x + antecipação → prévia; com `gravar: true` cria as formas que faltam e, nas que existem, muda só taxa e prazo (nome e situação ficam). Tela em Gestão > Pagamentos.
  - **Mais vendidos** (`GET /api/checkout/mais-vendidos`, `checkout:write`): 4 serviços e 2 produtos com mais unidades em comandas dos últimos 90 dias; devolve só ids. A tela mostra os atalhos no topo dos itens da comanda; sem histórico o bloco não aparece.
  - **Um toque:** produto entra direto (1 unidade). Serviço entra direto quando já há profissional escolhido no campo; sem profissional, o serviço fica escolhido e o foco vai para o campo do profissional.
- **Desvios do pedido, e por quê:**
  - Rota `/checkout/mais-vendidos` em vez de `/produtos-servicos/mais-vendidos`, e empresa vinda de `req.auth`, nunca de parâmetro (`tenant_id`).
  - Sem Shadcn/UI: a PWA é JS puro (D-021).
  - **Sem gaveta por enquanto.** Os atalhos ficam na tela, onde já estão os campos: nada se perde ao tocar fora (não há o que fechar) e adicionar um item não ganha um toque extra. A gaveta do desenho aprovado em D-022 continua possível; fica como decisão do dono.
  - "Injetar instantaneamente" não vale para serviço sem profissional: o banco exige profissional em todo serviço (comissão e ledger).
  - **Profissional antes dos atalhos:** o campo do profissional subiu para logo abaixo do cliente; com ele escolhido, cada atalho de serviço entra com um toque.
- **Limites:** a rota lê as comandas e os itens da empresa inteiros e conta em memória, como os demais relatórios; com histórico grande precisa de agregação no banco (migration). Estornos não são descontados da contagem. A busca dos campos não foi alterada.
- **Verificação:** `gamificacao-gate` T03/T04 (parcelados) e V01/V02 (mais vendidos, com controle negativo de janela e isolamento entre empresas); E2E `metas` (lote de parcelados) e `comanda` (atalhos).

## D-026 — Pagamento dividido: correção do fluxo na comanda
- **Relato (Platform Owner, 2026-11-13, teste em produção):** não conseguiu usar mais de uma forma de pagamento ao fechar a comanda.
- **Diagnóstico (reproduzido com a API em memória):** o servidor sempre aceitou vários pagamentos; o defeito era de tela. "Dividir pagamento" só respondia depois de escolher uma forma única **e** simular; antes disso o toque não mostrava nada além de um aviso passageiro. Ligado, abria com uma linha só. O valor era campo numérico que não aceitava vírgula em alguns teclados. Não havia nenhum roteiro E2E do pagamento dividido. Classificação: REAL (usabilidade), existente desde a V1.3; não foi causado pelas entregas recentes.
- **Correção, sem migration e sem mudança no backend:**
  - "Dividir pagamento" liga a qualquer momento, sem simulação prévia, e abre com duas linhas; a forma única já escolhida vira a primeira linha e o campo de forma única sai da tela enquanto a divisão está ligada.
  - O restante da última linha usa o subtotal da tela (itens + gorjeta) e acompanha itens, gorjeta e valores digitados; depois de simular, usa o total confirmado pelo servidor. Divergência é recusada pelo servidor (`PAYMENT_TOTAL_MISMATCH`), como antes.
  - Valor aceita "20", "20,50" e "20.50". Soma acima do total avisa na hora e não simula.
  - Botões com 44 px, rótulos para leitor de tela e `role="switch"` no interruptor.
- **Limites:** com pagamento dividido não há o aviso de taxa por forma (a taxa total aparece no resumo). Continua sendo preciso simular antes de fechar. Verificado em navegador de teste com dados de teste; o dono precisa repetir o teste em produção depois do deploy.
- **Verificação:** E2E novo `split` — ligar sem simular, três formas, vírgula, soma acima do total, fechamento com três pagamentos gravados (Pix 30,50 + Débito 20,00 + Dinheiro 49,50) e taxa só do débito.

## D-027 — Meta do salão: reconhecimento sem valor
- **Decisão (Platform Owner, 2026-11-13):** o aplicativo mostra só um reconhecimento quando o salão atinge a meta do mês. Sem valor em dinheiro, sem efeito em comissão, repasse ou pagamento. Qualquer gesto físico (um brinde, um momento da equipe) é decisão do salão e fica fora do sistema.
- **Ponto aberto que motivou a decisão:** o D-012 bloqueava "gamificação com prêmio, metas e bônus" sem parecer. O D-019 aprovou metas e ranking explicitamente sem prêmio. Esta entrega fica dentro do D-019; qualquer recompensa com valor exige nova decisão escrita, alterando D-012 e D-019.
- **Regra:** a meta do salão é a soma das metas de faturamento já definidas para o mês, pelos profissionais que têm meta. Quem não tem meta fica fora da soma e do realizado. Não há meta nova para guardar, então não há migration.
- **Quem vê:** admin, gestão e profissional (mesmo acesso de `metas:read`). A recepção não vê, como antes nas metas.
- **O que aparece:** "Meta do salão: X%" enquanto não bate, e "★ Meta do salão atingida neste mês" quando bate, com o faturamento de serviços do salão e a meta. Não aparece nome, nem valor por pessoa.
- **Limite:** como a meta do salão vem das metas individuais, quem define o alvo é a gestão. Metas baixas tornam o reconhecimento fácil de atingir; a gestão precisa cuidar disso.
- **Verificação:** `gamificacao-gate` R01 (soma, exclusão de quem não tem meta, reconhecimento só ao chegar) e R02 (acesso por papel, resposta sem nomes); E2E `metas` (bloco aparece para gestão e profissional, reconhecimento aparece depois que a meta é atingida, sem nomes para o profissional).

## D-028 — Indicadores de agenda e clientes: Fase 1 (visão do salão)
- **Pedido (Platform Owner, 2026-11-14):** ver os indicadores de metas e desempenho de forma global e, depois, por colaborador, para avaliação pontual caso a caso. A visão individual (Fase 2) só para gerente e proprietário; a recepção não tem acesso.
- **O que já existia (não refeito):** o motor do Piloto (`engines/insights/piloto.js`) já media faltas, reagendamento, retorno de clientes novos (janela de 60 dias) e confirmação prévia; ocupação, ticket médio, produtos e complementares já tinham painel. A rota `/relatorios/piloto` (`relatorios:full`, só admin e gestão) já devolve, por profissional, faltas e reagendamento; o painel não os mostra.
- **Entregue na Fase 1, sem migration:**
  - **Retorno de clientes novos em três categorias**, com as mesmas definições de "novo", "maduro" e janela de 60 dias: voltou com o mesmo profissional, voltou com outro, não voltou. Quando a primeira visita ou os retornos não têm profissional registrado, o cliente vai para uma quarta contagem, "sem profissional registrado". Voltar com o mesmo e com outro conta como mesmo.
  - **Fidelização:** clientes atendidos no período com 3 ou mais atendimentos (dias distintos) nos 365 dias até o fim do período, mais a média de visitas.
  - **Taxa de cancelamento:** cancelado / (atendidos + faltas + cancelado), em qualquer antecedência.
  - Painel renomeado de "Piloto — 4 números" para "Agenda e clientes". Só admin e gestão veem.
- **Janela de retorno variável (pedido do dono, 2026-11-14):** 60, 90 ou 120 dias, escolhida no painel (`?retornoDias=`); padrão 60, o valor que o Piloto já usava. Outros valores são recusados (422). A maturação acompanha a janela: com 120 dias, clientes que chegaram há menos de 120 dias ficam fora do denominador. A escolha fica lembrada só no aparelho.
- **Limites:** o cliente é opcional no fechamento da comanda; atendimentos sem cliente cadastrado não entram em retorno nem em fidelização. Cadastro duplicado da mesma pessoa tende a contar como "não voltou". Não há referência de mercado para fidelização e cancelamento: as fontes de fornecedores divergem, e o painel diz isso em vez de inventar uma faixa. O relatório lê as tabelas da empresa e calcula em memória, como os demais.
- **Fase 2 (indicadores por colaborador): NÃO implementada.** Regra de acesso decidida pelo dono: somente admin e gestão. Pendente: confirmação explícita de que o dono assume o risco trabalhista de exibir indicadores individuais à gestão (alteração do D-012), a ser registrada como decisão própria. Desenho proposto: gestão escolhe pessoa e período; componentes com tamanho de amostra; comparação com o histórico da própria pessoa e com a média do salão; sem ranking, rótulo ou nota; nada gravado; a própria pessoa vê os mesmos números sobre ela.
- **Verificação:** `piloto-gate` C01 (categorias, soma igual ao denominador e ao numerador), C02 (fidelização), C03 (cancelamento), C04 e C05 (janela 60/90/120, maturação, 422 para outros valores); E2E `dashboard` (admin vê os indicadores novos e troca a janela; recepção não vê o painel).

## D-029 — Indicadores por colaborador (Fase 2 do D-028)
- **Decisão (Platform Owner, 2026-11-14):** ver os indicadores por colaborador para avaliação pontual, caso a caso. Acesso só para gerente (gestor) e proprietário (admin); a recepção não tem acesso. O dono declarou que o parecer trabalhista não é necessário e confirmou a Fase 2 ("2", em resposta à lista em que o item 2 era a confirmação de assumir o risco trabalhista de exibir indicadores individuais à gestão). Esta decisão **altera o D-012** no ponto "indicadores individuais de desempenho"; o D-012 continua valendo para prêmio, bônus e efeito em comissão.
- **Recomendação registrada e não seguida:** parecer trabalhista antes de exibir indicadores individuais (risco de caracterizar subordinação no salão-parceiro, Lei 13.352/2016; LGPD art. 20). Classificação do risco: DESCONHECIDO, aceito pelo dono.
- **Entregue, sem migration:**
  - `GET /api/desempenho/profissional?mes=&profissionalId=&retornoDias=` (`desempenho:read`: admin e gestor qualquer pessoa da empresa; profissional só a si mesmo, a query é ignorada; recepção 403; token legado e integração 403 por `userOnly`).
  - Indicadores do mês: atendimentos, faturamento em serviços, produtos (valor e unidades), ticket médio, ocupação da agenda, faltas dos clientes, reagendamento no fechamento e clientes novos que voltaram (com as três categorias, vistas a partir de quem fez a primeira visita). Comparados com o mês anterior da própria pessoa e com a média do salão (valores por pessoa entre os profissionais com movimento; taxas pelo total do salão).
  - Na tela: aba Ganhos, seção "Desempenho do mês". A gestão escolhe o profissional no seletor que já existia; o profissional vê os próprios números.
- **Salvaguardas:** nada é gravado (calculado na hora, sem histórico de avaliação); sem ranking, posição, rótulo, cor de julgamento ou nota; taxas com menos de 5 casos aparecem como "amostra pequena"; o texto da tela diz que é apoio para conversa e que a decisão é de uma pessoa; o profissional vê o mesmo que a gestão vê sobre ele.
- **Limites:** o mês corrente é parcial (até hoje); ocupação depende do expediente cadastrado; os limites de cadastro de cliente do D-028 valem aqui. A navegação continua escondida (Gestão → Ganhos); o desenho de uma entrada própria "Metas e desempenho" está pendente.
- **Verificação:** `gamificacao-gate` D01 (cálculo, mês anterior, média do salão, amostra pequena, ausência de nota) e D02 (acesso por papel, profissional forçado a si mesmo, legado 403, outra empresa 404, entradas inválidas 422); `piloto-gate` C06 (retorno por profissional da primeira visita); E2E `metas` (gestão vê 8 indicadores da pessoa escolhida; profissional vê os seus, sem seletor).

## D-030 — Navegação: aba "Metas" para a gestão e "Meu mês" para o profissional
- **Problema (relato do dono, 2026-11-14):** metas, ranking e desempenho existiam, mas não eram achados: ficavam em Gestão → aba Ganhos (uma de nove abas) e o formulário de metas só aparecia depois de escolher um profissional num seletor. A navegação dessas funções nunca tinha sido desenhada.
- **Desenho aprovado pelo dono (canvas de redesign, fileira "Onde cada coisa fica"):** barra inferior por papel.
- **Implementado, sem migration e sem mudança de regra ou permissão:**
  - Barra inferior renomeada: Agenda · Comanda · Painel · **Metas** · Conta (antes Checkout, Dashboard e Gestão).
  - **Metas** (admin e gestor): meta do salão no topo e a lista da equipe com o progresso da meta de faturamento, à vista sem escolher ninguém; tocar numa pessoa abre, logo abaixo, os ganhos, as metas e o desempenho dela (o mesmo conteúdo da antiga aba Ganhos, movido com os mesmos identificadores).
  - **Meu mês** (profissional): a mesma aba, só com os próprios números; a Agenda aparece como **Hoje**.
  - **Recepção:** sem a aba.
  - A aba Ganhos saiu do painel de Conta.
- **Desvio do desenho:** o profissional continua com **Comanda** e **Conta** na barra (o desenho mostrava só Hoje e Meu mês), porque ele fecha a própria comanda e o cartão "Agora" abre a comanda; tirar seria perda de função. A aba "Clientes" do desenho não foi feita: os indicadores de agenda e clientes continuam no Painel.
- **Verificação:** E2E `metas` (lista da equipe à vista; tocar na pessoa escolhe o profissional; "Meu mês" e "Hoje" para o profissional; meta do salão no topo da equipe), `ganhos` (recepção sem a aba) e `finops` (pagamento de comissão pelo novo caminho).

## D-031 — Seletor de tema: Automático, Claro ou Escuro
- **Pedido (Platform Owner, 2026-11-14):** o modo escuro existia só automático (seguia o aparelho, D-022) e não havia como escolher.
- **Entregue:** em Conta, "Aparência" com Automático (padrão), Claro e Escuro. Guardado só no aparelho (`localStorage`), não vai ao servidor. Aplicado antes da primeira pintura por um script clássico no `<head>` (`js/tema-inicial.js`; a CSP proíbe script inline), para a tela não piscar. A barra do navegador acompanha a escolha. Só os tokens mudam: nenhum componente ganhou regra própria.
- **Verificação:** E2E `dashboard` (aparelho claro; "Escuro" muda o fundo na hora; a escolha sobrevive ao recarregar; "Automático" volta a seguir o aparelho; opções com 44 px) e `csp` sem violações.

## D-032 — Permissões finas por papel e permissões individuais (migration 012)
- **Decisão (Platform Owner, 2026-11-14):** opção A do desenho (`planning/PERMISSOES_POR_PAPEL.md`) aprovada ("Implemente a recomendação aprovada"), o que **autoriza a migration 012**. Recepção em celular, tablet ou computador. Gestor e proprietário concedem e revogam funções a uma pessoa, individualmente, sem tirar o que vem do papel.
- **Regras implementadas:**
  - Matriz por papel com ações específicas (34 permissões em 11 grupos; ex.: agenda ver, criar, encaixar, editar, atender, cancelar). Fonte única: `backend/src/auth/permissoes.js`; documento gerado: [`PERMISSOES.md`](PERMISSOES.md), conferido pelo gate.
  - Padrão mínimo e igual ao comportamento anterior (nenhum papel ganhou nem perdeu acesso padrão).
  - Permissão individual só acrescenta e dá alcance "todos".
  - Autoridade: só em papéis abaixo do próprio, nunca em si mesmo, só o que o ator tem por inteiro; permissões sensíveis e de administração só o proprietário concede (revisão de 2026-11-15 abaixo).
  - Servidor decide; o `/me` devolve as permissões efetivas e a tela se ajusta a elas. O vínculo é relido a cada requisição: revogação vale na próxima ação.
  - Trilha `membership_permissao_eventos` (quem, o quê, para quem, quando), imutável por gatilho; escrita só pela RPC `membership_permissoes_definir` (service_role); anon/authenticated sem acesso.
- **Revisão após o Red Team (Platform Owner, 2026-11-15):**
  - **Profissional só recebe o que não mexe em valores financeiros críticos:** a **agenda de todos** (as ações de agendar, encaixar, remarcar, atender e cancelar acompanham a visão; não se concedem sozinhas) e **fechar comanda de qualquer profissional**. Caixa, estorno, comissão, preços, estoque, painel financeiro, contato de clientes e números de colegas nunca são concedidos ao profissional, nem pelo proprietário. O pacote "Recepção" para profissional saiu: para cobrir o caixa, a pessoa precisa do papel Recepção.
  - **Três níveis de concessão:** operação (gerente ou proprietário), **sensível** (dinheiro ou dado pessoal; só o proprietário) e administração (só o proprietário). Fecha o achado MÉDIO do Red Team (gerente dando acesso a dinheiro ou a ganhos de colegas).
  - **Clientes:** todos veem o nome e cadastram cliente novo (`clientes:criar`, também pelo cadastro rápido no novo agendamento); WhatsApp e observações só com `clientes:contato` (recepção e gestão). Editar cliente existente continua `clientes:editar`. Antes, o profissional recebia o contato de todos os clientes em `/clientes` e `/catalog`.
  - **Lembretes:** por WhatsApp só com `agenda:lembretes` (recepção e gestão). O profissional vê, no app, os próprios horários a confirmar, sem contato. Notificação push no aparelho não existe hoje (exige infraestrutura de push e consentimento); fica encaminhada.
  - **Corrida (achado BAIXO 2):** a migration 012 foi ajustada antes do merge (autorizado pelo dono, "5. Sim"): a RPC recebe a lista lida (`p_esperado`) e recusa se ela mudou (409 `PERMISSIONS_CHANGED`); vínculo inativo só perde permissões.
  - **Troca de papel ou desativação (achado BAIXO 3):** as permissões individuais saem, com eventos de revogação na trilha.
  - **Segunda passada do Red Team (2026-11-15), sem achado crítico ou alto, quatro correções:** cadastro rápido de quem não edita clientes grava só nome e WhatsApp (cliente ativo, sem faltas) e recusa número já cadastrado (evita bloquear o agendamento online de um número); a RPC também confere o papel lido (`p_role_esperado`) e a troca de papel grava o papel novo antes de zerar as permissões, com releitura; extra antigo que o papel atual não recebe deixa de valer e sempre pode ser revogado pelo proprietário; observações dos horários de colegas não vão para o profissional com agenda de todos. A 012 remove versões anteriores da função.
- **Decisões do dono (2026-11-15):**
  - **Padrões do profissional mantidos:** ele continua agendando, encaixando, remarcando e cancelando os próprios horários sem permissão extra.
  - **"Ninguém mexe no próprio dinheiro", ligado e desligado pelo proprietário:** quem não é o proprietário e está vinculado a um cadastro de profissional (ex.: gerente que também atende) não paga nem estorna a própria comissão, não estorna comanda com atendimento ou venda própria, não muda o próprio cadastro (comissão), os próprios serviços e overrides, nem a própria meta (403 `OWN_MONEY_FORBIDDEN`). O proprietário libera por gerente com a permissão individual `financeiro:proprio` (só para o papel gerente, só o proprietário concede) e retira quando quiser; vale na próxima ação. **Padrão: regra ligada** (mínimo acesso). Sem migration: usa as permissões individuais da 012.
  - Limite: a comissão definida pelo cargo (vale para várias pessoas, inclusive o próprio gerente) não entra na regra.
- **Pendente:** a tela só reflete a mudança de permissão após novo login (o servidor já aplica na hora).
- **Verificação:** `gate_012.sql` (7 blocos, controles negativos, corrida de lista e de papel, ciclo de rollback); `permissoes-gate` G01–G22; `identity-gate` U10/U15 ajustados (profissional cadastra cliente novo, não edita); Red Team de inventário (C05); E2E `permissoes` (conceder agenda de todos e comanda, usar, lembretes sem WhatsApp, cadastro rápido de cliente, comanda de colega, revogar com sessão aberta → 403, histórico; recepção em 390, 820 e 1280 px).

## D-033 — Disponibilidade da unidade e escalas dos profissionais (migration 013)
- **Decisão (Platform Owner, 2026-11-15):** "Todas as recomendações aprovadas" sobre [`planning/DISPONIBILIDADE_ESCALAS.md`](planning/DISPONIBILIDADE_ESCALAS.md), o que **autoriza a migration 013**:
  - o profissional pode bloquear o próprio horário (só bloqueio e ausência);
  - agendar fora da disponibilidade só com `agenda:encaixar`, marcando "forçar", com registro;
  - o horário atual de cada profissional vira escala publicada; profissionais novos nascem indisponíveis até publicar.
- **Auditoria (antes):** não havia disponibilidade padrão do profissional. Ele herdava inteiro o horário da empresa (`empresas.horario_por_dia`, um período por dia), com um almoço global, e `profissionais.horario` não tinha tela. Não havia exceção por data. O agendamento pela equipe não conferia o expediente.
- **Fonte única:** `disponibilidade_semanal` (unidade e profissional, vários períodos, alternância de semanas) + `disponibilidade_excecoes` (unidade: horário excepcional e fechamento integral ou parcial; profissional: horário excepcional, ausência, bloqueio) + `profissionais.escala_publicada_em`.
  - Os jsonb antigos foram convertidos na migration e não são mais lidos pelo cálculo, salvo em banco ainda sem a 013.
  - O assistente de configuração converte o horário simples para a escala da unidade.
- **Precedência** (`DisponibilidadeEngine`):
  1. Fechamento integral da unidade.
  2. Horário excepcional da unidade.
  3. Semanal da unidade.
  4. Ausência do profissional.
  5. Horário excepcional do profissional.
  6. Semanal publicado do profissional.
  7. Bloqueios e fechamentos parciais retiram trechos.

  Efetivo = unidade ∩ profissional − bloqueios − atendimentos, com o serviço inteiro cabendo. Abrir a unidade num dia excepcional não libera ninguém. Sem regra, nada é oferecido.
- **Servidor:**
  - `GET /agenda/slots`, o agendamento online e a ocupação usam o mesmo cálculo.
  - `POST /agenda`, remarcação e aumento de duração recusam fora da disponibilidade (409 `FORA_DA_DISPONIBILIDADE`), salvo encaixe forçado, registrado no evento de criação.
  - Empresa sem nenhuma regra da unidade mantém o comportamento anterior.
- **Conflitos:** mudança que deixa agendamentos de fora devolve 409 `CONFLITOS_PENDENTES` com a lista. Só grava quando quem tem `escala:conflitos` decide "manter" cada um; a decisão vai para a trilha imutável `disponibilidade_eventos` (antes, depois, decisões). Nada é cancelado ou movido sozinho.
- **Permissões:**
  - `escala:ver`: o profissional vê a própria escala; segue a agenda de todos.
  - `escala:bloquear`: o profissional só bloqueia a própria escala.
  - `escala:conflitos`: recepção e gestão.
  - `escala:editar` e `unidade:horario`: gestão; nível sensível.
- **Tela:** Conta → Escalas, com semana padrão da unidade e de cada profissional, datas especiais, "Usar o horário da unidade", conflitos com "Manter e salvar". A agenda mostra a origem quando não há horário e oferece "agendar mesmo assim" a quem pode encaixar.
- **Red Team independente (2026-11-15), corrigido antes do merge:**
  - **ALTO:** `profissionalId` em formato de lista fazia profissional ou recepção fecharem a unidade. Agora formato inválido cai na permissão mais forte e é recusado (422).
  - **MÉDIO:** zerar o horário da unidade desligava a checagem do servidor. Agora só uma empresa sem nenhuma regra nem exceção mantém o comportamento anterior.
  - **MÉDIO:** a conversão tirava o horário de profissional em dia em que a empresa não abria. Agora a unidade abre nesse trecho e só quem tinha horário atende.
  - **MÉDIO:** salvar o assistente de configuração apagava a escala da unidade. Agora sincroniza só quando o horário muda de fato, exige `unidade:horario` e grava a escala antes do jsonb.
  - **BAIXO:**
    - o encaixe forçado na remarcação e na mudança de duração passou a ser registrado;
    - semanas alternadas podem repetir o horário.
  - **Riscos aceitos:**
    - corrida entre o cálculo de conflitos e a gravação: um agendamento criado nesse intervalo vira conflito listado depois;
    - divergências de borda entre a conversão SQL e o espelho JS em formatos antigos raros (`ativo` como texto, `24:00`).
- **Fora desta onda:** alteração em lote, modelos de escala, importação e exportação CSV, visual semana × profissional no computador, várias unidades (o salão tem uma). Notificação push não existe.
- **Verificação:**
  - `gate_013.sql` (6 blocos: conversão, formas, funções, trilha imutável, acesso; ciclo de rollback);
  - `disponibilidade-gate` D01–D14 (precedência; regressões do Red Team; cenário obrigatório do domingo com as 9 verificações; servidor; permissões; conflitos; novo e existente);
  - E2E `escalas` (data especial pela tela, efeito nos horários, conflito com "Manter e salvar", origem, recepção e profissional com o que podem).

## D-034 — search_path fixo nas funções auxiliares da 013 (migration 014)
- **Contexto:** depois da aplicação da 013 em produção (2026-11-15), o advisor de segurança do Supabase acusou `function_search_path_mutable` (WARN) em `disponibilidade_janela_legada` e `disponibilidade_hora`. As duas só servem à conversão dos horários antigos e não são executáveis por anon, authenticated nem service_role. O risco prático é baixo, mas o aviso é real.
- **Decisão (Platform Owner, 2026-11-15):** "1. Autorizado" (migration 014). A proteção contra senha vazada do Auth fica desligada por ora ("2. Ainda não").
- **Migration 014:** `alter function ... set search_path = pg_catalog, public` nas duas funções. Rollback `014_down.sql`. `gate_014.sql` (3 blocos: search_path fixo com controle negativo, resultado das funções inalterado, nenhuma função nova da 012/013 sem search_path).

## D-035 — Escalas: alteração em lote e modelos (migration 015)
- **Decisão (Platform Owner, 2026-11-15):**
  - "Escalar a onda 2". A migration 015 cria `escala_modelos`, já previsto no desenho aprovado da D-033.
  - Na mesma mensagem: deixar a importação do app Barber como está e fazer o desenho completo do clube de assinatura sem escolher fornecedor.
  - A troca do app Barber só quando o fluxo de agendamento estiver completo de ponta a ponta, inclusive o app do cliente.
- **Entregue:**
  - `POST /api/disponibilidade/lote` (`escala:lote`, gestão, sensível):
    - alvos: unidade e/ou profissionais;
    - o quê: ausência, bloqueio, horário excepcional, fechamento (só unidade), mesma semana padrão, modelo como semana padrão ou modelo num período (até 62 dias, horário excepcional só nos dias do modelo);
    - `simular: true` devolve a prévia (quem, o quê, agendamentos afetados, itens inválidos) sem gravar;
    - aplicar é tudo ou nada (`disponibilidade_lote`, pelas funções da 013, com a trilha);
    - inválido → 422;
    - conflitos → 409 até a decisão de quem tem `escala:conflitos`.
  - Modelos (`escala:modelos`, gestão, sensível): listar, criar, editar, duplicar, arquivar e reativar. O nome é único entre os ativos. Aplicar copia: mudar o modelo não altera o que já foi aplicado.
  - Tela Conta → Escalas:
    - "Alterar vários de uma vez", com "Ver prévia" obrigatória antes de "Aplicar"; qualquer mudança depois da prévia exige nova prévia;
    - lista de modelos com Editar, Duplicar e Arquivar.
- **Correção no executor de E2E:** `run-all.js` passou a consumir o corpo das respostas ao esperar os servidores. A resposta não lida derrubava o processo com um assert interno do `fetch` do Node 22 quando o `index.html` cresceu; o problema foi reproduzido isolado.
- **Verificação:**
  - `gate_015.sql` (5 blocos: lote com trilha, tudo ou nada, mais de 50 exceções, modelos, acesso);
  - `disponibilidade-gate` D15–D20 (prévia sem gravar, aplicação em lote, conflito no lote, ciclo de vida do modelo, modelo no período e como semana, permissões);
  - E2E `escalas` (modelo pela tela; lote com prévia e aplicação).

## D-036 — Clube de assinatura: regras definidas pelo dono (desenho, sem implementação)
- **Decisão (Platform Owner, 2026-11-15)** sobre [`planning/ASSINATURAS_DESENHO.md`](planning/ASSINATURAS_DESENHO.md):
  - comissão do serviço coberto em **múltipla escolha por plano**: valor de tabela, rateio da mensalidade pelos usos ou valor fixo por uso (padrão sugerido: fixo por uso);
  - **tolerância de inadimplência de 7 dias**;
  - cancelamento no fim do ciclo pago, sem reembolso proporcional;
  - usos não feitos não acumulam;
  - **Onda A** (planos, uso, limites, comissão e margem, com a cobrança ainda fora) **antes** de escolher o fornecedor.
- **Estado:** desenho. A Onda A exige migration nova, que depende de autorização. O fornecedor de pagamento ainda não foi escolhido.

## D-037 — Agendamento online configurado por salão (migration 016, C1)
- **Decisão (Platform Owner, 2026-11-15)** sobre [`planning/AGENDAMENTO_PONTA_A_PONTA_AUDITORIA.md`](planning/AGENDAMENTO_PONTA_A_PONTA_AUDITORIA.md):
  - os dados do salão no aviso de privacidade variam por salão (SaaS futuro);
  - prazo de cancelamento/remarcação, antecedência e máximo de horários futuros por número variam por salão;
  - a página do cliente mostra preço, duração e disponibilidade conforme o override do profissional;
  - ordem C1→C5 aprovada; o cliente não marca horário recorrente sozinho (risco de fraude);
  - migration 016 autorizada ("1. Autorizado").
- **Entregue:**
  - Migration 016: colunas em `empresas` — `online_slug` (único, formato fixo), `online_ativo` (nasce desligado), `online_antecedencia_min` (0–10080), `online_janela_dias` (1–180), `online_cancelamento_prazo_min` (0–10080), `online_max_futuros` (1–10), `online_mostrar_preco`, `privacidade_contato` (3–200). O banco recusa ligar sem slug, razão social e contato de privacidade. Rollback em `supabase/rollback/016_down.sql`.
  - Link público (`backend/src/routes/publicBooking.js`):
    - o salão vem do slug gravado no banco; o mapa `PUBLIC_BOOKING_LINKS` da env vale só para slug que não está no banco (e antes da 016). Slug no banco com o link desligado = 404, mesmo que esteja no mapa;
    - o corpo do POST só é lido depois de resolver um salão ligado (slug desconhecido nem chega ao parser);
    - consulta do slug com cache de 30 s por instância (inclusive "não existe", até 500 entradas); salvar a configuração limpa o cache da instância. Em mais de uma instância, desligar leva até 30 s para valer em todas;
    - antecedência, janela e limite de futuros vêm da linha do salão; a env é reserva;
    - preço e duração por profissional (override); no serviço, a faixa; `online_mostrar_preco = false` tira todos os preços da resposta;
    - o agendamento grava o preço de quem atende (antes gravava o do serviço);
    - "sem preferência" (`profissionalId = "qualquer"`): mostra os horários de qualquer profissional do serviço e grava com o de agenda mais leve no dia que tem o horário (empate: nome);
    - aviso de privacidade com razão social, CNPJ e contato do salão; o evento de origem guarda a versão, um hash curto do texto exibido, a fonte do link e se o profissional foi escolhido pelo cliente ou pelo sistema.
  - `GET/PATCH /api/empresa/agendamento-online` (`empresa:configurar`): faixas validadas, ligar sem requisitos → 422 com a lista do que falta, slug de outro salão (banco ou env) → 409, sem a 016 → 503.
  - Tela Conta → Link online e página `agendar.html` (faixa de preço e duração, "sem preferência", controlador no aviso, prazo de cancelamento na confirmação).
  - Smoke: liga/desliga agora é por salão (`--public-slug`); slug inexistente continua 404 no GET e no POST.
- **Verificação:** `gate_016.sql` (5 blocos); `agendamento-online-config-gate` 13/13 (3 controles negativos); `agendamento-publico-gate` 19/19; E2E `link-online` (admin liga, cliente agenda sem preferência, admin desliga).
- **Fora do escopo (próximas etapas):** C2 link pessoal do cliente (confirmar, cancelar, remarcar, .ics/Google Agenda), C3 aviso à recepção, C4 série recorrente só pela equipe, C5 push e WhatsApp pré-configurado. Ícone de instalação da página do cliente fica para a C2.

## D-038 — Plano autorizado (C2–C5, assinatura Onda A) e C2: link pessoal do agendamento (migration 017)
- **Decisão (Platform Owner, 2026-11-16):** "Autorizado plano de assinatura, C2, migrações, C3 C4 C5".
  - Autoriza a implementação de C2, C3, C4, C5 (auditoria do agendamento) e da Onda A do clube de assinatura (D-036), **com as migrations que cada uma precisar**.
  - Continua valendo: cada migration tem linha no `migrations.lock`, gate SQL, rollback e decisão registrada; o merge que aplica SQL em produção exige "ok merge" explícito.
  - Ordem de execução: C2 → C3 → C4 → C5 → Onda A (o critério do dono para sair do AppBarber é o agendamento de ponta a ponta).
  - Na mesma rodada (2026-11-16): aprovados o limite IPv4 por /24 no agendamento público (RTP-01), a fase "link ligado" do Red Team em produção (até 6 agendamentos de teste) e a limpeza depois.
- **C2 entregue:**
  - Migration 017: tabela `agendamento_acessos`:
    - só o SHA-256 do código (o banco recusa texto que não seja hash);
    - validade, revogação, contador de remarcações (0–20) e origem (`link_publico` ou `recepcao`);
    - trigger que impede acesso de uma empresa apontar para agendamento de outra;
    - RLS ligada, sem acesso de `anon`/`authenticated`, `service_role` sem `delete`;
    - rollback em `supabase/rollback/017_down.sql`.
  - O link: código aleatório de 32 bytes no fragmento da URL (`meu-horario.html#t=…`), que não vai ao servidor nem no Referer. A página manda o código no **corpo** de POSTs (a URL é registrada no log de acesso). Vale até 24 h depois do início do horário. No máximo 5 links ativos por agendamento (o mais antigo é revogado).
  - `POST /api/public/meu-agendamento` (ver), `/confirmar`, `/cancelar`, `/horarios`, `/remarcar`:
    - código ausente, malformado, desconhecido, revogado ou vencido → o mesmo 404;
    - cancelar e remarcar só até o prazo do salão (`online_cancelamento_prazo_min`), conferido no servidor;
    - remarcar: mesmo serviço e profissional, regras do link público do salão (antecedência, janela, disponibilidade), mesma duração e preço, no máximo 3 vezes por link, só com o link do salão ligado; o antigo vira `reagendado`, o link passa a mostrar o novo; se o original mudar no meio, o novo é desfeito (409);
    - confirmar e cancelar são atualizações condicionais;
    - trilha em `agendamento_eventos` com `origem: link_cliente` e `actor_type: cliente_link`;
    - limite de 30 pedidos por minuto por /24 (`PUBLIC_BOOKING_RATE_LINK_MAX`).
  - Confirmação do agendamento online: "Guarde seu link", copiar, e lembrete na agenda do celular (.ics com alarmes de 1 dia e 2 h, gerado no aparelho; link do Google Agenda).
  - Recepção: ao tocar em WhatsApp nos lembretes, `POST /api/agenda/:id/link-cliente` (`agenda:lembretes`) gera um link e ele vai no fim da mensagem. Remarcação pela recepção leva o link do cliente para o novo horário.
- **Riscos aceitos:** quem tiver o link (encaminhado, no histórico ou na agenda sincronizada na nuvem) pode confirmar, cancelar ou remarcar dentro das regras; a trilha registra que foi pelo link. O ícone de instalação da página do cliente fica para a C5 (push no iPhone exige o app instalado).
- **Verificação:** `gate_017.sql` (5 blocos); `meu-agendamento-gate` 11/11 (2 controles negativos); `agendamento-publico-gate` 19/19; E2E `link-pessoal`.
- **C3 entregue (sem migration):** aviso de agendamento online novo.
  - `GET /api/agenda/online-novos?desde=` (`agenda:ver`): devolve os agendamentos criados pelo link público desde o instante dado, no máximo 7 dias para trás e 50 itens, com o mesmo escopo da agenda.
  - Na agenda, o botão "N novos online" consulta o servidor a cada minuto, com o app aberto e visível, e abre a lista com "Marcar como vistos".
  - "Visto" fica guardado **no aparelho** (`localStorage`), não no banco. Cada aparelho da recepção tem o seu, e limpar o navegador traz de volta as últimas 24 h. Para valer entre aparelhos, precisaria de migration (não pedido agora).
  - Sem som: o aviso é visual.
  - Verificação: `meu-agendamento-gate` C301 e E2E `link-pessoal` (aviso aparece, lista, some depois de visto).

## D-039 — Recorrência só pela equipe (C4, migration 018)
- **Decisão (Platform Owner):** autorizada em D-038. Regras herdadas da auditoria (D-037): o cliente não cria série pelo link (risco de fraude); série semanal, quinzenal ou mensal; cancelar ou alterar "só este", "este e os próximos" ou "todos" pelo card; a série respeita escalas e conflitos.
- **Entregue:**
  - Migration 018:
    - tabela `agendamento_series` (frequência, horário, duração 5–600, início, 2–52 ocorrências, `ativa`/`encerrada`);
    - colunas `agendamentos.serie_id` e `serie_seq` (1–52, os dois juntos ou nenhum);
    - triggers que impedem série ou ocorrência de cruzar empresa;
    - RLS ligada, sem `delete`;
    - rollback em `supabase/rollback/018_down.sql`.
  - Permissão nova `agenda:recorrencia` (recepção, gerente e proprietário; o profissional não recebe por padrão).
  - Datas (`RecorrenciaEngine`): semanal +7 dias, quinzenal +14, mensal no mesmo dia do mês. Em mês sem esse dia, cai no último dia do mês, sem deslocar os seguintes.
  - Rotas:
    - `POST /api/agenda/series/previa`: diz, sem gravar, quais datas estão livres, em conflito, fora da escala ou no passado.
    - `POST /api/agenda/series`: grava a série e cada ocorrência livre pelo `agendamento_criar` de sempre. O que ficar indisponível até a gravação é pulado e informado; a série nunca encaixa à força.
    - `GET /api/agenda/series/:id`.
    - `POST /api/agenda/series/:id/cancelar` (`agenda:cancelar`).
    - `POST /api/agenda/series/:id/alterar` (`agenda:editar`): novo horário e/ou profissional, cada data no mesmo dia. A que não couber fica como estava. "Este e os próximos" e "todos" atualizam a regra da série. O link pessoal do cliente (C2) acompanha.
  - A remarcação avulsa de uma ocorrência mantém a marcação da série. Cancelar todas as futuras encerra a série.
  - Tela:
    - "Repetir" (toda semana, a cada 15 dias, todo mês; quantas vezes) no novo agendamento, com prévia e confirmação;
    - no card, "Cancelar na série…" e "Alterar na série…", com o escopo.
- **Fora do escopo:** alterar a data (dia da semana) da série; editar a série inteira de uma vez fora do card; séries sem fim.
- **Verificação:**
  - `gate_018.sql` (5 blocos). Pegou um furo real: `serie_seq` nulo passava o CHECK, corrigido antes do lock.
  - `series-gate` 9/9, com controle negativo.
  - E2E `series`: prévia, criação, alterar "este e os próximos", cancelar "todos", profissional sem "Repetir".

## D-040 — Agendamento inteligente: atendimento com vários serviços (migration 019)
- **Decisão (Platform Owner, 2026-11-16)** sobre [`planning/AGENDAMENTO_INTELIGENTE_ANALISE.md`](planning/AGENDAMENTO_INTELIGENTE_ANALISE.md):
  - migration 019 autorizada;
  - grade nova (passo igual à duração total, mais o início que termina no fim do espaço livre) nas combinações; "ver todos" do agendamento de um serviço continua com a grade de 30 min;
  - limite de espera padrão de 30 minutos, ajustável por unidade;
  - combo continua sendo um serviço único;
  - esta proposta vem antes da C5.
- **Onda 1 (sem migration):**
  - `AtendimentoEngine` (puro): duração e preço por profissional (override > serviço); grade de inícios; combinações em três tipos (tudo com um profissional; em sequência com profissionais diferentes, sem espera; fracionado, com espera até o limite); validação de uma escolha.
  - O profissional fixado pelo usuário nunca é trocado. O motor só lista opções; quem agenda escolhe.
  - Ordenação: sem espera primeiro (um profissional, depois sequência, por início); as demais pelo tempo total do cliente.
  - `POST /api/agenda/combinacoes` (`agenda:ver`, somente leitura): opções, totais por profissional e, se vier `escolha`, se ela ainda é válida.
- **Onda 2 (migration 019):**
  - `empresas.atendimento_espera_max_min` (0–240, padrão 30).
  - `atendimento_criar`: reserva todas as etapas ou nenhuma. Trava a agenda de cada profissional em ordem fixa, confere conflito com higienização contra outros atendimentos e só sobreposição entre etapas do mesmo atendimento. Etapas ligadas por `grupo_id`/`grupo_seq` (colunas da 001). Nunca encaixa à força.
  - `POST /api/agenda/atendimentos` (`agenda:criar`): o servidor recalcula duração e preço, confere habilitação, disponibilidade, ordem e limite de espera, e grava. Etapa que não cabe → 409 `ATENDIMENTO_INVALIDO` com os problemas; conflito na gravação → 409 `ATENDIMENTO_CONFLITO`, nada reservado.
  - `GET /api/agenda/atendimentos/:grupoId` e `POST …/cancelar` (`etapa` ou `todas`; `simular: true` devolve etapas afetadas e mantidas sem gravar).
  - Tela: "+ Adicionar serviço" no novo agendamento; lista de combinações com etapas, preço, espera e total; no card, "Ver etapas do atendimento" com cancelar só a etapa ou todas, mostrando o impacto antes. Limite de espera em Conta → Escalas.
- **Limitações (ficam para a Onda 3 ou decisão futura):**
  - remarcar o atendimento inteiro de uma vez (hoje: remarcar cada etapa, ou cancelar e agendar de novo);
  - remarcar uma etapa encostada em outra do mesmo profissional pode esbarrar no tempo de higienização;
  - vários serviços no link do cliente e na série recorrente;
  - combo que conhece os componentes; recursos (cadeira, sala);
  - checkout: cada etapa vai para a comanda como hoje (uma por vez).
- **Verificação:** `gate_019.sql` (5 blocos); `concurrency_atendimento.sh` (duas reservas simultâneas → uma inteira, a outra sem nenhuma etapa); `atendimento-gate` 16/16 (cenários de aceite 1 a 10); E2E `atendimento`.

## D-041 — C5: lembretes por push; WhatsApp e SMS pré-configurados e desligados (migration 020)
- **Decisão (Platform Owner, 2026-11-16):** "C5: autorizado", o que inclui a dependência `web-push` (3.6.7, `npm audit` sem achados) e a migration 020.
- **Entregue:**
  - Migration 020:
    - `agendamento_push`: assinatura do aparelho do cliente, presa ao link pessoal (017); o mesmo aparelho só entra uma vez; o banco recusa assinatura que não seja objeto ou passe de 4 KB;
    - `agendamento_lembretes`: um registro por (agendamento, tipo, canal), com UNIQUE. É a trava contra envio duplicado, inclusive com duas instâncias do servidor;
    - `empresas.lembretes_push_ativo` (padrão ligado);
    - triggers que impedem cruzar empresa; RLS ligada; sem `delete`; rollback em `supabase/rollback/020_down.sql`.
  - Lembretes: `d1` entre 24 h e 12 h antes do horário; `h2` entre 2 h e 30 min antes. Passou da janela, não sai. Só recebe quem ligou o push **antes** de a janela abrir.
  - O aviso diz serviço, salão, dia e hora; sem preço nem nome do cliente.
  - Agendador dentro do próprio servidor, uma rodada por minuto (`LEMBRETES_INTERVALO_MS`). Prefere perder um lembrete a mandar dois: se o envio falha, não há reenvio automático.
  - Assinatura morta (HTTP 404 ou 410) é revogada. Máximo de 5 aparelhos por link. Remarcar leva o push junto, porque ele está preso ao link.
  - Segurança: o endereço da assinatura vem do aparelho do cliente, então só servidores de push conhecidos (Google, Mozilla, Apple, Microsoft), em https, sem credenciais nem porta estranha, são aceitos. Sem isso, qualquer pessoa faria o servidor chamar um endereço interno (SSRF).
  - Canais: `push` ativo quando as três variáveis VAPID existem no servidor; `whatsapp` e `sms` com adaptador pronto e **desligados**, com duas travas: `WHATSAPP_ENABLED`/`SMS_ENABLED` mais um provedor registrado, e `podeContatar(cliente)`, que hoje devolve sempre falso porque o cadastro ainda não tem o "não quero receber mensagens" do cliente. Nenhuma mensagem sai por esses canais.
  - Cliente: botão "Receber lembrete por notificação" na página do horário; service worker próprio (`sw-cliente.js`, escopo `./cliente-push/`), que só recebe o push e abre a página. O código do link fica guardado no aparelho para o toque na notificação abrir o horário, e some ao desativar. Interruptor do salão em Conta → Link online.
- **Para ligar em produção (o dono, no Render):** gerar o par de chaves no próprio computador com `npx web-push generate-vapid-keys` (a chave privada não passa por chat nem repositório) e definir `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` (`mailto:` do salão). O `doctor.js` confere. Sem as três, o push fica desligado e nada mais muda.
- **Limitações e riscos:**
  - iPhone: o navegador só aceita push em página adicionada à Tela de Início (iOS 16.4 ou mais novo). A página explica o caminho.
  - Se o servidor dormir (Render gratuito sem ping do UptimeRobot), os lembretes esperam ele acordar. As janelas largas dão folga, mas uma parada longa perde o lembrete daquela janela.
  - O toque na notificação depende do código guardado no aparelho. Se o cliente limpar os dados do navegador, abre a tela neutra e ele usa o link original.
  - WhatsApp e SMS: abrir esses canais exige antes escolher o fornecedor e criar o campo de opt-out do cliente (migration e texto de consentimento).
- **Verificação:** `gate_020.sql` (5 blocos); `lembretes-push-gate` 18/18 (3 controles negativos); E2E `push-cliente`: página liga e desliga, toque sem `#t=`, e o service worker real mostra a notificação entregue pelo protocolo do Chromium.


## D-042 — Assinatura, Onda A, fase 1: planos e restrições (migration 021)
- **Decisão (Platform Owner, 2026-11-16):** "Onda a: autorizado" (D-038); "Aprovado o rateio por quantidade. Conforme recomendação"; "Pode começar a fazer um da onda a". Regras de uso fora do plano: comissão padrão do profissional, cliente avisado, estorno "o que for mais inteligente", padrão de plano novo = bloquear, regra de cada plano configurável pelo gestor.
- **Base:** leitura real do AppBarber ([`planning/APPBARBER_ASSINATURAS_PACOTES_LEITURA_2026-11-16.md`](planning/APPBARBER_ASSINATURAS_PACOTES_LEITURA_2026-11-16.md)): 9 planos com rateio de 50%, dias da semana por item, profissionais por plano.
- **Entregue:**
  - Migration 021: `assinatura_planos` (preço, periodicidade, vencimento, cobrança manual ou recorrente, tolerância, regra de comissão, política fora da regra com teto e aprovação, arquivamento), `assinatura_plano_itens` (desconto, limite por ciclo nulo = ilimitado, dias da semana, faixa de horário, intervalo mínimo) e `assinatura_plano_profissionais` (vazio = todos). Coerência no banco (cada escolha traz o seu número), nome único entre ativos, nada cruza empresa, RLS, sem `delete` de plano; itens e profissionais só pela função `assinatura_plano_salvar` (tudo ou nada). Rollback em `supabase/rollback/021_down.sql`.
  - Motor puro `AssinaturaRegrasEngine.avaliarUso`: serviço fora do plano e limite esgotado cobram cheio; restrição violada aplica a política do plano (bloquear, cobrar X% e gastar uso, cobrar X% sem gastar, cobertura total), com teto por ciclo; uma política por plano, sem somar.
  - Rotas `/api/assinaturas/planos` (listar, ver, criar, editar, arquivar, simular). Permissões novas: `assinatura:ver` (operação) e `planos:editar` (gestão, sensível).
  - PWA: Gestão → Planos, com simulador. Cache `v1-40-0-planos-assinatura`.
- **Fora desta fase:** assinantes, ciclos, usos na agenda e na comanda, estorno de uso (fase 2); cálculo da comissão e rateio, margem (fase 3); aviso ao cliente no link (fase 4); cobrança pelo fornecedor (Onda B); pacotes.
- **Verificação:** `gate_021.sql` (6 blocos, controle negativo conferido à mão: sem a checagem de empresa o gate reprova); `assinatura-planos-gate` 15/15 (com NC1); E2E `planos` (criar, simular sábado e quarta, editar, arquivar, nome repetido, recepção e profissional).

## D-043 — Assinatura, Onda A, fase 2: assinantes, cobranças manuais e uso na comanda (migration 022)
- **Decisão (Platform Owner, 2026-11-16):** "Após merge iniciar a fase 2, migração autorizada". Uma só migration para toda a fase 2; o código entra em PRs seguintes sem novas migrations.
- **Desenho:**
  - `assinaturas`: cliente + plano + estado base (ativa, pausada, cancelada) + início. O **ciclo** e a **situação de pagamento** (em dia, atrasada, suspensa pela tolerância de 7 dias) são **calculados** pelo backend do início, da periodicidade e das cobranças; nada disso é gravado como estado, então não há estado velho para corrigir. O mesmo cliente não assina o mesmo plano duas vezes ao mesmo tempo.
  - `assinatura_cobrancas`: uma por ciclo, vencimento, valor, estado (pendente, paga, cancelada). **Cobrança manual** na Onda A: a equipe marca "paga". Sem fornecedor.
  - `assinatura_usos` (livro-caixa, imutável por trigger como a 009): cada atendimento coberto ou fora da regra, preso ao **item da comanda**, com valor de tabela, valor cobrado, ação aplicada, motivos e quem aprovou.
  - `assinatura_usos_estornos` (imutável): o uso volta ao limite do ciclo quando o **item** é estornado. Um gatilho novo em `comanda_estorno_itens` faz isso; **a 009 não foi tocada**. Decisão do dono: o estorno reverte tudo.
  - `checkout_close_assinatura`: chama o `checkout_close_autoria` de sempre e grava os usos **na mesma transação**; se o uso não achar o item, a comanda inteira é desfeita. Fechamento repetido (idempotente) devolve o já gravado e não duplica uso. O item é achado por (serviço, profissional, preço cobrado); itens iguais são intercambiáveis.
  - O backend calcula o preço cobrado de cada item coberto (o cliente nunca informa valor). A comissão do item coberto a R$ 0 é zero no fechamento; o rateio do ciclo é a fase 3. Fora da regra: comissão normal do serviço sobre o valor cobrado, fora do rateio (decisão do dono).
- **Verificação:** `gate_022.sql` (8 blocos: duplicidade de plano, estado, tenant, cobrança, fechamento com uso, tudo ou nada, imutabilidade, estorno devolve o uso, grants); três controles negativos conferidos (sem o retorno idempotente, sem o casamento por preço, sem o gatilho de estorno o gate reprova); ciclo de rollback e reaplicação.
- **Aplicação (mesmo PR, sem nova migration):**
  - Motor `AssinaturaCicloEngine`: ciclo a partir do início (31/01 → 28/02 → 31/03; bissexto), vencimento (na contratação ou dia fixo), cobranças devidas **calculadas** (só pagas e dispensadas viram linha), situação em dia / atrasada (até a tolerância, ainda usa) / suspensa / pausada / cancelada / cancelamento agendado.
  - Rotas `/api/assinaturas`: listar, detalhe, vender (com ou sem o 1º ciclo pago; valor sempre o do plano), pagar ciclo (uma vez só), pausar, retomar (ciclos da pausa dispensados; o atual é devido), cancelar no fim do ciclo (padrão) ou agora, e `GET /assinaturas/cobertura` (nada gravado). Permissões novas: `assinatura:vender` (operação) e `assinatura:gerir` (gestão, sensível).
  - Comanda: o item de serviço pode trazer `assinaturaId`; o servidor aplica a mesma regra da cobertura, conta os usos da própria comanda, ajusta o preço (R$ 0 ou X%), exige a liberação da gestão quando o plano pede, e fecha com `checkout_close_assinatura`. Comanda toda coberta fecha sem pagamento; se sobrar valor, o pagamento continua obrigatório. A tela nunca informa preço.
  - PWA: Gestão → Assinantes; selo "★ Assinante · Plano X: coberto (2 de 4)" no card da agenda; na comanda, o plano aparece no item com "Não usar o plano", e o resumo mostra o que o plano cobriu. Cache `v1-41-0-assinantes`.
- **Limites conhecidos:**
  - Duas comandas do mesmo assinante fechadas **ao mesmo tempo** podem passar do limite do ciclo por um uso (a contagem é feita pela aplicação, sem trava no banco). Raro no balcão; registrado como risco.
  - Comissão do item coberto a R$ 0 é zero até a fase 3 (rateio do ciclo).
  - O profissional que fecha a própria comanda não aplica plano (não tem `assinatura:ver`); a recepção aplica.
  - Cancelar pela tela usa duas confirmações do navegador (fim do ciclo / agora); melhorar com diálogo próprio.
- **Verificação adicional:** `assinantes-gate` 16/16 (com NC1); E2E `assinantes` (vender, suspensa → pagar → em dia, pausar, retomar, cancelar, papéis) e `assinatura-comanda` (selo na agenda, comanda a R$ 0 sem pagamento, uso preso ao item, "Não usar o plano").

## D-044 — Assinatura, Onda A, fase 3: comissão dos atendimentos de plano e margem por plano (sem migration)
- **Decisão (Platform Owner, 2026-11-16):** "Aprovado o rateio por quantidade. Conforme recomendação" (D-042); "Após Merge ok, iniciar fase 3". Percentual da comissão configurável por plano.
- **Entregue (calculado, nada gravado: usa os usos e as cobranças da 022):**
  - `AssinaturaComissaoEngine`, por plano e por mês:
    - **rateio:** % do plano × cobranças **pagas no mês** (pela data do pagamento), dividido entre os profissionais pela **quantidade de atendimentos cobertos** do plano no mês (pela data da comanda), sem sobra de centavo. Mês sem atendimento: o valor não é distribuído (fica com o salão) e aparece no relatório.
    - **tabela:** % de comissão do serviço (gravada no item) × valor de tabela, por atendimento.
    - **fixo por uso:** o valor fixo do plano, por atendimento.
    - Ficam de fora: uso estornado e uso **fora da regra** (já teve comissão normal sobre o valor cobrado na comanda).
  - A comissão de assinatura entra em **"Meus ganhos"** (linha própria) e no **saldo a pagar** (pagamento de comissão da 010), sem mudar o que já existia para quem não tem plano.
  - `GET /api/assinaturas/relatorio?mes=AAAA-MM` (`painel:financeiro`): por plano, receita, comissão, margem, valor de tabela usado, atendimentos por profissional, valor não distribuído e assinantes que usaram mais do que pagam (sinal para rever o plano, nunca ação automática).
  - PWA: "Resumo do mês" em Gestão → Assinantes (só a gestão); linha "Comissão de assinaturas" em Ganhos.
- **Conferência com o AppBarber:** o exemplo lido (3 e 19 atendimentos) reparte 104,95 em 14,31 e 90,64 no gate. A conferência com dados reais fica para o primeiro mês com assinantes no HOPE OS: comparar o relatório com as "Comissões geradas" do AppBarber no mesmo período; se divergir de um jeito que aponte o tempo dos serviços, evoluir para rateio por minutos (o uso já guarda o necessário).
- **Limites:** é calculado na hora, então mudar a regra do plano ou pagar uma cobrança atrasada muda o mês em aberto (como o resto dos ganhos). Comissão já paga não é refeita: o saldo mostra a diferença.
- **Verificação:** `assinatura-comissao-gate` 9/9 (com NC1); E2E `assinantes` (resumo do mês da gestão; recepção sem o resumo), `ganhos`, `finops`, `metas` e `assinatura-comanda` verdes.

## D-045 — Comissão de assinatura liberada só depois do fim do ciclo pago (corrige o D-044)
- **Achado (2026-11-16, pergunta do dono):** o desenho e o plano previam o rateio "no fechamento do ciclo", mas o D-044 calculou por mês do calendário e na hora, com a comissão entrando no saldo a pagar antes de o ciclo terminar. Risco real: pagar no meio do mês e depois a parte do profissional cair (saldo negativo). O desvio não estava declarado no D-044. Classificação: PARCIAL → corrigido aqui.
- **Decisão (Platform Owner, 2026-11-16):** "1. A, 2. Sim conforme recomendação" — opção A (por assinante e por ciclo) e rateio sobre o valor líquido.
- **Regra implementada (sem migration):**
  - Unidade: cada **ciclo pago de cada assinante**. Valor líquido = mensalidade paga − taxa da forma de pagamento (`taxa_pct` e `taxa_fixa_centavos` da forma).
  - Rateio: % do plano × valor líquido, dividido entre os profissionais que atenderam **aquele assinante naquele ciclo**, pela quantidade de atendimentos cobertos. Tabela e fixo por uso: por atendimento do ciclo.
  - **Liberação:** no dia seguinte ao fim do ciclo **e** depois do prazo de recebimento da forma (`dias_recebimento`, contado do pagamento), o que vier por último. Antes: **prevista** (aparece em Ganhos e no resumo, fora do saldo). Ciclo não pago: atendimentos **aguardando pagamento**.
  - Ganhos e saldo a pagar contam **só a liberada**; o relatório do mês mostra os ciclos liberados no mês (bruto, taxa, líquido, comissão, margem) e o que está em aberto.
  - A forma da cobrança passa a ser uma forma **cadastrada e ativa**; a venda valida a forma **antes** de gravar (corrige um bug: com forma inválida, a assinatura ficava gravada sem o pagamento).
- **Diferença em relação ao AppBarber (aceita pelo dono):** o AppBarber junta o clube inteiro num período; aqui cada assinante fecha no seu ciclo. Os números não batem um a um com as "Comissões geradas" do AppBarber.
- **Verificação:** `assinatura-comissao-gate` 10/10 (Pix libera no dia seguinte ao fim do ciclo; crédito 3% D+30 libera depois do prazo, sobre o líquido; ciclo não pago aguarda; NC1 sem a regra de liberação reprova); `assinantes-gate` 16/16 (forma desconhecida, desativada ou ausente recusada, sem gravação parcial); E2E `assinantes`, `ganhos`, `finops`, `comanda`, `assinatura-comanda` verdes.

## D-046 — Bloqueio do profissional é dele: só ele remove; histórico imutável com cópia conferível (Onda 0, sem migration)
- **Pedido (Platform Owner, 2026-11-16):** log de bloqueio de horário pelo colaborador como prova de autonomia (contra vínculo CLT; parceria da Lei 13.352/2016), sempre auditado.
- **Decisões do dono (2026-11-16):** (1) o profissional **pode cancelar** o próprio bloqueio — a trilha imutável guarda o original; proibir cancelar seria restrição do salão sobre o tempo dele, o contrário da autonomia que se quer provar; (2) bloqueio ou ausência **marcado pelo próprio profissional só ele remove** (gestão, recepção e admin veem, mas recebem 403 `BLOQUEIO_DO_PROFISSIONAL`); (3) registrar o **aceite do profissional na escala semanal** (escala feita em comum acordo) — fica para a Onda 1, que exige migration.
- **Fato que mudou o desenho:** a trilha já existia desde a 013 (`disponibilidade_eventos`: quem, quando pela hora do servidor, antes e depois; UPDATE/DELETE barrados por trigger). Remover um bloqueio nunca apagou a prova.
- **Entregue (sem migration):**
  - Autor do bloqueio = `created_by` gravado pelo banco, comparado ao profissional vinculado ao login (nunca vem da tela). `GET /disponibilidade` devolve `marcadoPeloProfissional`.
  - `GET /disponibilidade/bloqueios/historico` (`escala:ver`; o profissional vê só o seu): cada bloqueio/ausência marcado e removido, quando, por quem e a origem (o próprio profissional ou a equipe). Vem com CSV e o **SHA-256** do CSV; fórmula de planilha neutralizada.
  - PWA (Escalas): selo "marcado pelo profissional", sem "Remover" para quem não é o dono; "Histórico de bloqueios" com "Baixar cópia (CSV)" e o código de conferência. Cache `v1-47-0`.
- **Limites (não esconder):** o SHA-256 prova que a cópia baixada não mudou depois de gerada, não que o banco não foi alterado antes; quem administra o banco ainda pode desligar o trigger. Bloqueio marcado pela equipe para o profissional continua removível pela equipe (e fica no histórico como "equipe"). Não é parecer jurídico: contrato homologado, CNPJ, sem exclusividade e sem jornada imposta seguem sendo o principal.
- **Onda 1 (migration 023, exige autorização):** aceite da escala pelo profissional; operação "encurtar" atômica ligada ao bloqueio original; origem gravada no evento; corrente de hash nos eventos com rotina de conferência. **Onda 2:** ancoragem diária fora do banco (OpenTimestamps ou carimbo do tempo ICP-Brasil, com custo).
- **Verificação:** `disponibilidade-gate` 22/22 — D21 (admin, gestor e recepção 403; o da gestão a gestão remove; o profissional remove o seu) e D22 (só o próprio, origem, ordem, SHA-256 confere, fórmula neutralizada, token legado 403); controle negativo sem a regra: D21 e D22 reprovam. E2E `escalas`: histórico, download com SHA-256 igual ao da tela, recepção e admin sem "Remover".

## D-047 — Prova de autonomia, Onda 1 (migration 023): trilha encadeada, encurtar, aceite da escala + Agendar ou Bloquear na agenda
- **Decisão (Platform Owner, 2026-11-16):** "2. aprovado" (migration 023 da Onda 1 do D-046) e "ao clicar em um [horário] duas opções (criar agendamento ou bloquear o horário), desenvolva as estratégias inteligentes".
- **Migration 023 (aplica no merge):**
  - `disponibilidade_eventos` ganha `seq`, `origem`, `hash_anterior`, `hash`. Gatilho antes de inserir: hora do servidor (`now()`, ignora a de quem chama), origem calculada pelos vínculos (o próprio profissional ou a equipe, ignora a de quem chama), `seq` por empresa e **SHA-256 encadeado** (cada evento leva o hash do anterior). Os eventos de antes da 023 **não são alterados**: o primeiro elo guarda o hash de todos eles. TRUNCATE barrado como UPDATE e DELETE.
  - `disponibilidade_cadeia_conferir`: confere a corrente inteira e diz onde quebrou (conteúdo alterado, evento apagado do meio, eventos antigos alterados).
  - `disponibilidade_excecao_encurtar`: bloqueio ou ausência do profissional fica menor (mesmo id; antes e depois na trilha); só dentro do original.
  - `disponibilidade_escala_aceitar`: só o próprio profissional, só a última escala definida para ele (se mudou, recusa), idempotente; o aceite guarda os períodos aceitos e o hash da definição.
  - Defesa também no banco: o que o profissional marcou só ele remove ou encurta (remover da 013 reescrito com a mesma assinatura).
- **Backend:** `POST /disponibilidade/excecoes/:id/encurtar`, `POST /disponibilidade/escala/aceitar`, `GET /disponibilidade/cadeia`; `GET /disponibilidade` traz o aceite de cada profissional (aceita, pendente, sem registro); o histórico passa a incluir encurtar, escala definida e escala aceita, com `seq` e `hash` por linha, e o CSV termina com o último elo da trilha.
- **Agenda (sem migration):** bloqueios e ausências aparecem na grade (hachurado) e o trecho deixa de ser oferecido. Tocar num horário livre oferece **Agendar cliente** ou **Bloquear horário** (quem não pode bloquear vai direto agendar). Fins sugeridos: 30 min, 1 hora, **até o próximo cliente** e **até o fim do expediente** (da disponibilidade do dia); motivos rápidos (Almoço, Pessoal, Médico, Curso). Tocar num bloqueio: encurtar ("Terminar o bloqueio aí" quando está em curso) ou remover; o que o profissional marcou aparece só leitura para a equipe.
- **Fora da escala na grade (pedido do dono, 2026-11-16):** onde o profissional não trabalha (dia inativo, folga, unidade fechada, fora do horário da escala) a grade fica em **cinza claro pontilhado**, com rótulo quando é o dia inteiro (Folga, Fechado, Escala não publicada). Vem de `GET /disponibilidade/grade?data=` (horário de trabalho de cada profissional visível, sem recortar os bloqueios, que são desenhados à parte). Hierarquia: livre (borda tracejada) < fora da escala (pontilhado, sem rótulo por trecho) < bloqueado (hachura diagonal com rótulo) < agendamento (cor cheia). Legenda acima da grade (padrão + rótulo, não só cor). Horário fora da escala não oferece "Bloquear" (não há o que bloquear); "Agendar" continua e o servidor pede confirmação para encaixar.
- **Escalas:** "Aceitar minha escala" para o profissional; "Aceita pelo profissional em …" / "Aguardando aceite" para a gestão; "Encurtar" nas datas especiais; a aba recarrega ao abrir; histórico com o estado da trilha.
- **Limites:** quem administra o banco ainda pode reescrever a corrente inteira; a prova contra isso é a cópia guardada fora do sistema (o CSV leva o último elo). Ancoragem externa automática (OpenTimestamps ou carimbo ICP-Brasil) segue para a Onda 2. Escala convertida em 2026-11-15 sem evento de definição aparece como "anterior ao registro": a gestão salva de novo para pedir o aceite.
- **Verificação:** `gate_023.sql` (encadeamento, hora e origem do servidor, adulteração de conteúdo, evento apagado e evento antigo detectados, truncate e update barrados, encurtar dentro do original e só pelo dono, aceite só do próprio e só da última, acesso); controle negativo: sem a defesa do remover e sem a checagem de conteúdo, o gate reprova. `disponibilidade-gate` 25/25 (D23 encurtar, D24 aceite, D25 corrente). E2E `agenda-bloqueio` (Ana bloqueia pelo horário livre com "até o próximo cliente", grade, encurta; recepção só lê o dela e agenda no Bruno; aceite pela tela; trilha íntegra) e `escalas`, `csp`, `slots`, `agora`, `series`, `atendimento` verdes.

## D-048 — Camadas na ordem de abertura, card do agendamento compacto e editável, padrão dos modais (sem migration)
- **Pedido (Platform Owner, 2026-11-16):** editar campos do card do agendamento, card menor, botões menores, redesign dos modais e "campos que eu clico e o modal abre por baixo"; scan minucioso.
- **Scan (evidência):** 18 overlays em `div` (16 modais e 2 folhas) com o mesmo `z-index: 300`: o de cima era o que vinha depois no HTML, não o último aberto. Teste de todos os pares (abre A, depois B): **171 de 342 (50%) abriam por baixo**. Casos reais: Conta → Cliente, Serviço, Profissional e Lista de espera; card → Reagendar e Novo agendamento. Os `<dialog>` nativos (lembretes, série, etapas, confirmações) já ficavam no topo e nenhum abre modal comum. Classificação: REAL, corrigido.
- **Correção:** pilha de camadas em `utils.js`: `openModal` e um observador de classe (cobre quem mostra o overlay sem `openModal`) dão a cada overlay aberto o z-index seguinte; Esc fecha só o de cima. Depois: **0 de 342** pelos dois caminhos.
- **Card do agendamento:** cabeçalho com cliente, situação, faixa de horário e confiabilidade numa linha; Serviço, Profissional, Quando e Duração em grade 2×2, tocáveis (✎) para quem tem `agenda:editar` (o profissional que só mexe no próprio não troca de profissional). O editor abre **dentro do card** (sem outro modal). Serviço, profissional e quando gravam pelo **reagendamento** (atômico, sem conflito, na trilha; fora da escala e horário ocupado pedem confirmação de quem pode encaixar); **trocar só serviço ou profissional no mesmo dia e hora mantém "Confirmado"** (mudança no servidor); mudar dia ou hora volta para "agendado" (o cliente reconfirma), com aviso. Quando sugere os horários livres do dia escolhido. Duração por `PATCH /agenda/:id/duracao` (−15/+15). Ações: "Fazer checkout" primeiro e largo; as outras em grade de 2 colunas com botões de 40 px; série e etapas compactas. "Reagendar" saiu do card (o Quando faz o mesmo, sem modal). Altura medida: 377 px num celular de 844 px.
- **Modais:** no celular viram folha que sobe de baixo; cabeçalho fixo com título e ✕ (44 px) montado no primeiro uso; altura até 88% da tela com rolagem interna; respeita a área segura do iPhone; botões de 44 px com menos preenchimento.
- **Limites:** editar no lugar (sem criar novo agendamento) com garantia de conflito no banco exigiria migration 024 (não autorizada): a edição usa o reagendamento, e o histórico do card mostra o "reagendado". Trocar o cliente de um agendamento não está no card. O botão "voltar" do Android ainda fecha a tela, não o modal de cima.
- **Verificação:** `series-gate` 18/18 com S17 (confirmação mantida no mesmo dia e hora; outra hora volta para agendado; controle negativo reprova); suíte offline verde; E2E `card-agendamento` (novo: card compacto e no tamanho, trocar serviço mantém confirmado, mudar dia com horários sugeridos, duração +15, Conta → Novo cliente por cima, ✕, Esc fecha só o de cima, profissional sem trocar profissional) e a **suíte E2E completa, 31/31**, verde (o E2E de permissões pegou o ✕ com 36 px; corrigido para 44 px).

## D-049 — Regras da agenda configuráveis: prazo único de cancelamento, janela, futuros, intervalo, atraso e regras por serviço (migration 024)
- **Pedido (Platform Owner, 2026-11-17):** "Desenvolver as regras de tempo de cancelamento tardio, cancelamento em tempo, agendamento futuro, número de agendamentos futuros permitidos. E outras regras inteligentes e configuráveis." Antes, sobre a troca de cliente: "O cliente desistiu com antecedência e foi trocado por outro não é falta".
- **Decisões do dono (2026-11-17):** autoriza a **migration 024**; na **recepção a regra avisa e deixa seguir**; **um prazo de cancelamento só**, configurável.
- **Achado (REAL):** o link do cliente deixava cancelar até 2 h antes (prazo do salão, 016), mas a confiabilidade contava como tardio todo cancelamento com menos de **24 h fixas no código**: quem cancelava dentro da regra oferecida perdia 8 pontos. E qualquer cancelamento, mesmo antecipado, **zerava a sequência de comparecimentos** (até +20).
- **Regras (024):** empresas `agenda_janela_dias_recepcao`, `agenda_max_futuros_recepcao`, `agenda_intervalo_min_dias` (mesmo cliente e mesmo serviço), `agenda_atraso_alerta_min`; serviços `cancelamento_prazo_min` e `antecedencia_min_online` (vazio = o do salão). Faixas no banco. Sem configuração, **nada muda** (todas nascem desligadas; o atraso só mostra no card).
- **Prazo único:** serviço > salão (`online_cancelamento_prazo_min`) > 120 min. Vale para o link do cliente (cancelar e remarcar), para o diálogo de cancelar na recepção ("Dentro do prazo: não conta contra o cliente" ou "Cancelamento tardio: faltam X e o prazo é Y. Conta na confiabilidade") e para a confiabilidade.
- **Confiabilidade:** tardio = cancelado a menos do prazo do horário; **cancelar em tempo não é falta e não zera a sequência**; o tardio conta (−8) e zera.
- **Recepção:** criar ou mudar o dia de um horário passa pelas regras; violou → 409 `REGRAS_DA_AGENDA` com os avisos e nada é gravado; a tela pergunta "Seguir mesmo assim?"; seguindo (`aceitarAvisos`), grava e o histórico do horário guarda `excecao_regras`. Mudar só a hora ou o serviço no mesmo dia não passa pelas regras. Vale no novo agendamento, no card, no modal de reagendar e no arrastar.
- **Link online:** antecedência própria do serviço (ex.: química só com 24 h); intervalo mínimo no mesmo serviço **bloqueia** sem revelar a data do outro horário (quem digita um número não descobre a agenda do dono dele). Janela, máximo de futuros e régua de faltas seguem como estavam.
- **Atraso:** passou do alerta e o cliente não chegou → o card mostra "⏱ atrasado N min" e destaca o no-show. Nada é marcado sozinho.
- **Tela:** Gestão → **Regras da agenda** (prazo, janela, futuros, intervalo, atraso, régua de faltas, num lugar só); Cadastros → Serviço com "Antecedência no link" e "Prazo de cancelamento" próprios.
- **Retirado na verificação:** um aviso fixo de "mesmo dia" (sempre ligado) mudava o comportamento de quem não configurou nada e quebrou a suíte (corte e barba marcados separados são legítimos). Regra desligada não muda nada.
- **Fica para a próxima:** troca de cliente no card ("Corrigir" e "Passar a vaga", vaga repassada neutra na confiabilidade, sugestões da lista de espera) — desenho em D-048/conversa de 2026-11-17, ainda não implementado. Séries (recorrência) não passam pelas regras de futuros (são explícitas).
- **Verificação:** `gate_024.sql` (padrões, faixas, acesso) e ciclo de rollback; `agenda-regras-gate` 8/8 (motor, confiabilidade com prazo e sequência, PATCH empresa e serviço, 409 e exceção no histórico, reagendar, confiabilidade pela rota com prazo do salão e do serviço); controles negativos (sem avisos: R02/R06/R07 reprovam; sem a correção da sequência: R03 reprova); `agendamento-online-config-gate` 14/14 (O11: antecedência do serviço e intervalo sem vazar a data); `piloto-gate` 16/16 (corrigida a chamada de `isLateCancel` que recebia o índice do `filter` como prazo); suíte offline verde; **E2E completo 32/32** com o novo `regras-agenda`.

## D-050 — Gestão de agenda e escalas: auditoria, calendário do mês, datas avulsas, conflitos visíveis, filtro de profissionais e Escalas em blocos (sem migration)
- **Pedido (Platform Owner, 2026-11-17):** gestão inteligente de agenda, disponibilidade e escalas (referências Booksy, Boulevard, Fresha, Deputy como hipóteses), preservando arquitetura; depois: "Verifique se não está sendo feito na tela errada… nessa tela [Gestão → Escalas] de forma otimizada & inteligente, com economia de espaço. Apple style bentogrid".
- **Auditoria (regra → estado atual, com evidência no código):**
  - Interseção unidade ∩ escala ∩ exceções − bloqueios − fechamento parcial; unidade fechada bloqueia; exceção do profissional não reabre a unidade (`DisponibilidadeEngine.disponibilidadeDoDia`): **REAL**.
  - Exceção por data prevalece sobre a semanal no mesmo escopo (horário excepcional substitui a semanal do dia): **REAL**.
  - Prévia antes de reduzir horário ou fechar, com os agendamentos afetados; nada é cancelado ou movido sozinho; "manter" fica registrado (`decisoesPara`, 409 `CONFLITOS_PENDENTES`, lote com `simular`): **REAL**.
  - Escalas em lote para um, vários ou todos, modelos e alternância de semanas (013/015): **REAL**. **Datas não consecutivas: AUSENTE → feito aqui.**
  - Recorrência com prévia por ocorrência (livre, ocupado, fora da escala, passado) e alteração "só esta / esta e as próximas / todas" (018): **REAL**.
  - Vários serviços em sequência com o mesmo ou outros profissionais e espera máxima (019, `AtendimentoEngine`): **REAL** na recepção; **AUSENTE** no link do cliente.
  - Encaixes que reduzem lacuna (`SlotEngine` "Encaixes ideais"): **PARCIAL** (heurística de desperdício, sem regra configurável de intervalo entre ofertas).
  - Recursos (cadeira, sala, equipamento) e tempo de processamento/finalização do serviço: **AUSENTE** no banco → exige **migration 025 (não autorizada)**.
  - Lista de espera: estados `aguardando`, `contatado`, `agendado`, `cancelado`; a tela só oferece contato por WhatsApp ("Avise quem preferir"): identificação e notificação **REAIS**; **reserva temporária AUSENTE** (não é comunicada como reserva).
  - Calendário mensal, filtro de vários profissionais e conflito visível na grade: **AUSENTES → feitos aqui.**
  - Fuso: `APP_TIMEZONE` no servidor; concorrência: conflito checado e gravado atomicamente no banco (`agendamento_criar`) e testes de concorrência SQL: **REAL**.
- **Feito (sem migration):**
  - `GET /disponibilidade/mes`: por dia, estado da unidade (aberta, fechada, especial, sem expediente) com motivo, agendamentos ativos, **conflitos** (agendamento fora da disponibilidade, inclusive sobre bloqueio) e ausências/bloqueios; respeita o escopo do profissional; filtro por profissionais.
  - Lote com `operacao.datas` (1 a 62 datas não consecutivas; uma exceção por data; prévia "em N data(s): …"); a função do banco (015) já aceitava até 2000 exceções.
  - Componente `calendarioMes.js` (símbolo + rótulo para leitor de tela, não só cor: ★ especial, ✕ fechado, – sem expediente, ⚠N conflito, nº de agendamentos).
  - **Agenda:** tocar na data do dia abre o mês para **navegar**; filtro de vários profissionais (chips); agendamento em conflito marcado na grade ("⚠ fora da escala" / "⚠ sobre bloqueio", contorno tracejado) até alguém resolver.
  - **Gestão → Escalas redesenhada em blocos (bento):** ações (Alterar vários, Nova data especial); **calendário de gestão** (tocar num dia abre "Nova data especial" já na data; "Escolher datas" marca datas avulsas e abre o lote com a prévia); semana padrão em **pontos por dia** + horas resumidas ("Ter–Sex 09:00–19:00 · Sáb 08:00–18:00"); números de pendências (aguardando aceite, datas especiais); datas especiais, histórico e modelos em blocos. 2 colunas no celular, 4 no desktop; alvos de toque de 44 px.
- **Correção de rota (pedido do dono):** a gestão de datas tinha ido para a agenda; ficou em Escalas. Na agenda o mês só navega.
- **Limites e riscos:** recursos e processamento exigem migration 025; sugestão de horários com intervalo configurável entre ofertas e alternativas automáticas no link público (vários serviços) não foram feitas; o profissional vê o pontilhado e o conflito só na própria coluna; o cálculo do mês percorre todos os agendamentos da empresa (aceitável no volume atual; paginar por mês se crescer).
- **Verificação:** `disponibilidade-gate` 28/28 (D27 mês: especial, fechada, conflito mantido, escopo do profissional; D28 datas avulsas e limites) com controle negativo (sem contagem de conflito e sem as datas avulsas: D27/D28 reprovam); suíte offline verde; E2E novo `agenda-mes` (estados acessíveis, tocar no dia leva a agenda, conflito na grade, filtro de profissionais, Escalas em blocos, tocar no dia abre a data especial, datas avulsas → lote → ausência só nelas) e **suíte E2E completa 33/33**.

## D-051 — Troca de cliente no card: "Corrigir" e "Passar a vaga" (sem migration)
- **Pedido (Platform Owner, 2026-11-17):** "Troca de cliente no card"; antes: "O cliente desistiu com antecedência e foi trocado por outro não é falta"; no AppBarber a troca só existe na comanda do checkout.
- **Duas intenções, registros diferentes** (`POST /agenda/:id/trocar-cliente`, `motivo`):
  - **correcao** (engano de cadastro): o original vira "reagendado" (neutro) e o histórico registra `cliente_corrigido`; nada conta contra quem estava.
  - **vaga_repassada** (o cliente desistiu e outro assume): o original vira "cancelado" e o histórico registra `vaga_repassada`; a **confiabilidade ignora** esse cancelamento (não é falta, não é tardio, não zera a sequência), porque o salão não perdeu o horário.
- **Regras:** mesmo horário, profissional, serviço, duração e valor, gravado pelo `agendamento_criar` (atômico); o novo nasce "agendado" (quem vem é que confirma); só horário futuro agendado ou confirmado; só quem edita a agenda de todos (o profissional não troca); o cliente novo passa pelas regras da agenda (avisos de D-049, com "seguir mesmo assim"); o link pessoal e a série do anterior não acompanham; se o novo estava na lista de espera do serviço, ela passa a "agendado".
- **Tela:** o nome do cliente no topo do card fica tocável (✎); o editor no próprio card pergunta o motivo (explica o efeito para quem sai) e sugere: lista de espera do serviço, mesma família (sobrenome ou telefone), recentes do profissional na semana, e busca pelo nome. O histórico do card mostra "Cliente corrigido" e "Vaga repassada a outro cliente (não conta como falta)".
- **Achado na verificação:** os tipos de evento da agenda são uma lista fechada (`AgendaEventosService.TIPOS`); um tipo novo era descartado em silêncio (o evento é best-effort). Os dois tipos novos entraram na lista; o teste pegou.
- **Limites:** não há cadastro rápido de cliente dentro do editor (cadastra em Clientes e volta); a troca não reaproveita a confirmação do anterior por desenho.
- **Verificação:** `agenda-regras-gate` 11/11 (R09 corrigir; R10 passar a vaga com a confiabilidade de quem desistiu intacta e **controle negativo** sem o evento = tardio; lista de espera vira agendado; R11 recusas: mesmo cliente, motivo, passado, cancelado, profissional); offline verde; E2E `card-agendamento` (passar a vaga pela busca; profissional sem o botão) e **suíte E2E completa 33/33**.

## D-052 — Checklist de lançamento (20 itens de segurança): auditoria com evidência e correções
- **Pedido (Platform Owner, 2026-11-17):** lista "20 coisas pra pedir pro seu Claude Code fazer antes de lançar o seu app".
- **Resultado por item (evidência no código, na configuração e em produção, só leitura):**
  1. Chaves de API escondidas — **REAL**: nenhuma chave no front; `service_role` só no backend (Render).
  2. Segredos fora do Git — **REAL**: varredura do histórico só achou placeholders (`COLE_AQUI…`) e uma chave falsa de teste. (A senha do AppBarber colada no chat nunca foi para o Git, mas **precisa ser trocada**.)
  3. Chave pública do banco — **N/A melhor**: o front não fala com o banco; tudo passa pelo backend.
  4. RLS — **REAL**: RLS ligada nas 50 tabelas, sem política (nega tudo a anon/authenticated); o aviso "sem políticas" do Supabase é INFO e é o desenho.
  5. Dados sensíveis criptografados — **PARCIAL**: links e credenciais guardados só como hash; disco criptografado pelo Supabase; telefone e nome em texto (necessário para operar).
  6. Autenticação no servidor — **REAL**: RBAC por ação e escopo em toda rota.
  7. Logs — **REAL**: tokens nunca em URL (morgan registra só a URL); erros 500 sem detalhe ao cliente, com requestId.
  8. Adulteração de campos — **REAL**: `empresa_id` só do login; corpos com lista de campos permitidos; campos perigosos recusados.
  9. Sessão — **PARCIAL**: token no `localStorage` (não em cookie), exposto a XSS; mitigado agora pela CSP no app (item 18). Cookie httpOnly exige mudança de arquitetura (front no GitHub Pages e API no Render = cookie entre sites + CSRF): **proposto**.
  10. Hash de senhas — **REAL**: Supabase Auth.
  11. Tentativas de login — **REAL** (em memória, por IP e e-mail; zera ao reiniciar o servidor: PARCIAL documentado).
  12. Proteção contra bots — **REAL** no link público (armadilha invisível, limite por IP e por número, teto diário).
  13. Queries parametrizadas — **REAL**: supabase-js e RPCs com parâmetros; nenhum SQL montado com texto.
  14. Validar entradas — **REAL**: validadores por rota.
  15. Escapar conteúdo — **REAL**: `escapeHtml`, varredura RT-13 contra interpolação de dados de cadastro, `encodeURIComponent`.
  16. Upload de arquivos — **N/A**: não há upload.
  17. Respostas enxutas — **REAL**: `publica()` na empresa, contato do cliente recortado para quem não pode ver.
  18. Headers de segurança — API **REAL** (nosniff, DENY, no-referrer, HSTS). **App principal: AUSENTE em produção (CRÍTICO de configuração)**: a CSP estava no `render.yaml`, mas a PWA é servida pelo GitHub Pages, que não envia esses headers; conferido em produção (`curl -I`: só HSTS). **Corrigido:** CSP no `<meta>` do `index.html` (mesma do render.yaml + API local de dev), `referrer` no-referrer, e anti-clickjacking em `js/app.js` (dentro de iframe o app fica oculto), porque `frame-ancestors`/X-Frame-Options não funcionam em `<meta>`.
  19. HTTPS — **REAL**: HSTS no Pages e no Render.
  20. Dependências — **REAL**: `npm audit` de produção com 0 vulnerabilidades; **adicionado ao CI** (`npm audit --omit=dev --audit-level=high` antes dos testes).
- **Fica com o dono:** ligar a **proteção contra senhas vazadas** no Supabase (Auth → senhas; aviso WARN do Supabase); trocar a senha do AppBarber.
- **Verificação:** E2E novo `seguranca-pwa` remove os headers da resposta (como o GitHub Pages) e prova: o app funciona com a CSP do `<meta>`; script inline injetado não roda; dentro de iframe o app fica oculto; **controle negativo** sem o `<meta>`, o mesmo script roda. Suíte offline verde; E2E completo verde (`regras-agenda` corrigido: a conferência de atraso só roda quando o horário cai na grade 08:00–20:00, antes falhava de madrugada).

## D-053 — Agenda inteligente: confiabilidade, clareza e cabeçalho compacto (sem migration)
- **Pedido (Platform Owner, 2026-11-17):** auditar e evoluir a agenda com prioridade confiabilidade → clareza → velocidade → inteligência, usando uma imagem de referência (data → profissionais → grade). Sem deploy nem mudança em produção.
- **Achados P0 (inspeção na PWA, 390×844, dev-memory-api):**
  1. **CRÍTICO — coluna do colega "livre" para o profissional.** `GET /agenda` devolve ao profissional (escopo próprio) só os horários dele, mas a grade mostrava as colunas de todos: a do colega aparecia vazia, com horários tocáveis, sem estar livre. Corrigido: com escopo próprio a grade mostra só a coluna dele e o seletor fica travado em "só você".
  2. **Contadores com escopo diferente da grade.** Total do dia, contagem nas pílulas da semana e total da semana contavam todos os profissionais, mesmo com o filtro mostrando só alguns. Corrigido: um único escopo (`profsNaGrade`) para grade, dia, semana e colunas; cada total diz o escopo ("no dia", "de 1 profissional"/"de todos os profissionais"); com falha de carga o total da semana avisa que pode estar incompleto.
  3. **Controles enganosos.** O botão com ícone de menu (☰) voltava uma semana e a pílula da data avançava uma semana; busca, filtro e sino eram ícones decorativos (`aria-hidden`) sem ação (MOCKADO). Corrigido: setas ‹ › rotuladas "Semana anterior/Próxima semana", data abre o calendário do mês, ícones viraram botões reais com rótulo.
  4. **Dois filtros de profissional ao mesmo tempo.** Tocar no cabeçalho da coluna esmaecia as outras (estado oculto que os totais não refletiam) além dos chips. Removido; fica só a seleção múltipla.
  5. **Número que não é dado.** Anel e rótulo de "ocupação" mostravam "—" fixo. Removidos (nada estimado na tela).
  6. **Cortes e sobreposição.** "08:00" cortado sob o cabeçalho; "Hoje"/"Lembretes" flutuantes e o "+" cobriam a grade; a data quebrava em duas linhas. Corrigido: 08:00 inteiro, Hoje no cabeçalho, Lembretes no sino, folga no fim da grade para o "+".
- **Desenho (P1):** uma linha com "Agenda" e ícones (buscar, mês, lembretes, informações); linha da data (‹ data ⌄ › Hoje); semana compacta (dia + número + ponto quando há agendamento, número exato no rótulo acessível); "Profissionais · Todos (N) ⌄" abre a seleção múltipla; total do dia ao lado; grade logo em seguida com cabeçalho do profissional em linha. Lista de espera, legenda e total da semana no painel de informações; painéis abrem um por vez (Esc fecha). Conta, versão e Sair saem do topo e vão para Conta; no celular a barra "HOPE OS" some. Busca procura cliente, telefone ou serviço **só na semana carregada** e diz isso; o resultado abre o card. Grade: topo de 556px → 231px e área visível de 288px → 533px em 390×844.
- **Inteligência (P2), auditoria sem código novo:** explicação de indisponibilidade **REAL** (o servidor diz a origem: unidade fechada, folga, fora da escala); sequência com o profissional escolhido, alternativas e fracionado **REAL** no atendimento com vários serviços (D-040, profissional fixado nunca é trocado); sugestão não reserva e o servidor revalida ao gravar **REAL**; política "compacta" **PARCIAL** (encaixe ideal = menor sobra, "ver todos" = flexível; sem escolha de política pela unidade — configurável exigiria campo novo, migration 025, não autorizada); compatibilidade da lista de espera com vaga aberta **AUSENTE** (hoje só acompanha a troca de cliente); recursos (cadeira/sala) e tempo de processamento **AUSENTE** (exige migration 025).
- **Verificação:** E2E novo `agenda-inteligente` (21 conferências: layout, rótulos, alvos ≥ 44px, mesmo escopo com e sem filtro e com cancelado, seleção múltipla, painéis, busca, mês, Hoje, horário livre com data e hora, profissional só com a própria coluna, desktop); E2E de login, convite e csp abrem Conta antes de Sair; `agenda-mes` abre o seletor antes dos chips. Cache do service worker `hope-os-shell-v1-56-0-agenda-inteligente`.

## D-054 — Migration 025: política de sugestão de horários e lista de espera compatível
- **Autorização (Platform Owner, 2026-11-17):** "Autorizo migração"; escopo escolhido: política de horários + lista de espera compatível com faixa. Recursos (cadeira/sala) e tempo de processamento ficaram de fora (seriam uma 026 à parte).
- **Migration 025** (aplica em produção no merge): `empresas.agenda_politica` (null, `flexivel`, `equilibrada` ou `compacta`, com check); `lista_espera.faixa_inicio`/`faixa_fim` (as duas ou nenhuma, início antes do fim). Rollback `025_down.sql`; gate `gate_025.sql` (padrões, valores recusados, tabelas não expostas a anon/authenticated); ciclo de rollback verde.
- **Política (SlotEngine.aplicarPolitica), regras explicáveis, nada reservado:**
  - null (padrão): como antes — a recepção vê primeiro os encaixes ideais; o link mostra todos os livres;
  - flexível: todo horário livre;
  - equilibrada: só horários que não deixam sobra menor que o menor serviço; se o dia ficar sem nenhum, os encaixes ideais;
  - compacta: só os encaixes ideais (colados no início, no fim ou em outro horário, com a menor sobra).
  - Na recepção o servidor marca `sugerido` e devolve todos os livres ("Ver todos" continua; quem agenda decide e o POST revalida conflito). No link, só o que a política oferece, e gravar fora dela é recusado (`HORARIO_INDISPONIVEL`).
  - Configuração em Gestão → Regras da agenda → "Sugestão de horários", com a regra explicada na tela.
- **Lista de espera compatível (ListaEsperaEngine, `GET /lista-espera/compativeis`, permissão `espera:ver`):** dada a vaga (dia, hora, profissional), mostra quem combina — ativo (aguardando/contatado), profissional pedido ou sem preferência, dia pedido ou qualquer, faixa que contém a hora, serviço que o profissional faz e que cabe no espaço livre — com o motivo de cada um. Ordem: quem pediu exatamente isto (dia, profissional, faixa), depois quem espera há mais tempo. **Não reserva, não muda status e não manda mensagem.**
  - Na agenda, tocar no horário livre mostra "Na lista de espera, combinam (N)"; escolher abre o agendar já preenchido; ao gravar, `listaEsperaId` vai junto e o servidor marca o item "agendado" (mesmo cliente e item ativo, senão `WAITLIST_MISMATCH` antes de gravar; exige `espera:gerir`).
  - Quem não pode bloquear e não tem ninguém compatível continua indo direto para o agendar.
- **Verificação:** gate offline `agenda-politica-gate` (9 testes; o PE04 tem controle negativo: o mesmo pedido no link dentro da política grava, provando que a recusa é da política); E2E `agenda-politica-espera` (política pela tela, faixa pela tela com recusa de só um lado, vaga mostra só quem combina, agendar marca "agendado", o outro item continua aguardando). Cache `hope-os-shell-v1-57-0-politica-espera`.

## D-055 — Agenda confiável: reauditoria do b00a904, correções P0 e proposta da 026 (sem migration)
- **Pedido (Platform Owner, 2026-11-17):** "AGENDA CONFIÁVEL E INTELIGENTE" — auditar a versão atual (b00a904) e corrigir na ordem confiabilidade → clareza → velocidade → inteligência. Sem migration nova, sem deploy, merge só por ordem.
- **Achados confirmados no b00a904 e corrigidos** (cada um reproduzido antes e depois, ver Verificação):
  1. **Semana com resposta antiga — REAL (CRÍTICO).** `loadWeekAgenda` não descartava respostas velhas: navegar rápido fazia a resposta da semana anterior chegar por último e sobrescrever a atual. A tela mostrava os dias certos, mas a grade e os contadores eram de outra semana: um agendamento sumiu e o contador mostrou 0. Correção: só o pedido mais recente vale (`seqSemana`); `semanaCarregada` diz de que semana são os dados; até chegar, a grade mostra "Carregando a semana…" e os contadores "…".
  2. **Arraste com horário errado — REAL.** A posição era medida a partir do topo do contêiner, que inclui o cabeçalho fixo dos profissionais, e não da coluna. Soltar com o topo do bloco na linha das 12:00 gravava 12:20. Correção: a conta parte da coluna e do ponto onde o bloco foi pego; a prévia mostra o horário e tem a altura da duração. Prévia, régua e gravação coincidem (12:00 / 12:00).
  3. **Vários serviços com falso negativo — REAL.** Os inícios só andavam pela duração total a partir do espaço do primeiro profissional, então a sequência sem espera alinhada ao espaço do segundo profissional sumia: com o B livre às 09:45, o primeiro início sem espera era 09:45 em vez de 09:15. Correção: a grade documentada (D-040) continua e ganha as âncoras das etapas feitas por outro profissional. A busca é limitada (20 000 montagens) e medida (`busca.avaliadas`, `truncada`).
  4. **Lista de espera usada duas vezes — REAL.** O pedido era conferido antes e baixado depois de gravar. Dois agendamentos ao mesmo tempo gravavam os dois (reproduzido: 201 e 201). Correção: baixa atômica (`atualizarStatusSe`, compare-and-set) **antes** de gravar; o segundo recebe 409 `WAITLIST_ALREADY_USED`. Se a gravação falhar, o pedido volta ao status anterior; se nem isso der, o erro diz `listaEspera: nao_devolvida` (nada silencioso). A baixa que falhava depois de gravar não existe mais.
  5. **Escala alterada durante a reserva — REAL (PARCIAL após a correção).** A disponibilidade é lida no Node antes de gravar, e o banco não tem trava comum entre escala e agendamento. Correção possível sem migration: depois de gravar, a disponibilidade é conferida de novo; se mudou (ex.: entrou um bloqueio), a reserva recém-criada é cancelada com o motivo `escala_mudou_durante_reserva` no histórico, e quem agendava recebe 409 `ESCALA_MUDOU`. Isso **reduz a janela, não a fecha**: existe um encaixe residual em que a escala lê a agenda antes da reserva entrar. A garantia completa precisa da 026 (abaixo).
  6. **Disponibilidade desconhecida parecendo livre — REAL (CRÍTICO).** Sem a escala do dia, sem os agendamentos do dia ou sem os bloqueios, os horários vazios apareciam como livres. Correção: ficam hachurados, com legenda "Não confirmado" e o motivo; o aviso traz "Tentar de novo" e diz de quando são os dados. Tocar ainda leva a agendar, e o servidor confere ao gravar.
- **Regras confirmadas (preservadas, sem decisão diferente):**
  - **Faixa da espera:** vale o **início** dentro da faixa (D-054).
  - **Profissional sem vínculos:** só é habilitado quando o salão não tem nenhum vínculo cadastrado (D-040). O link público e o motor de vários serviços já seguiam essa regra; a lista de espera (D-054) liberava tudo e foi alinhada.
  - **Troca de serviço com pedido da espera:** é regra nova (não havia decisão). O pedido **não** é baixado se o serviço (ou o cliente) mudou no formulário: o servidor recusa o vínculo (`WAITLIST_MISMATCH`), a tela grava sem ele e avisa que o pedido continua na espera. **Decisão a confirmar pelo Platform Owner.**
- **Clareza (P1):**
  - Colunas no celular se ajustam ao espaço (até 3 profissionais sem rolar de lado).
  - Profissional desativado sai da seleção do filtro (a grade nunca fica vazia por seleção antiga).
  - Linha de estado: carregando, falha e dados de quando.
  - Gestão de datas avulsas, consecutivas e da unidade, e a decisão explícita antes de fechar ou alterar escalas com agendamentos afetados, já existiam (D-033/D-035/D-050, `CONFLITOS_PENDENTES`): conferidas, **REAL**.
- **Inteligência (P2):**
  - **Ordenação escolhível nas combinações:** sem espera primeiro (padrão), profissional escolhido, menor espera, menor tempo total, melhor aproveitamento (sobra menor que o menor serviço) e mais cedo.
  - **Alternativas:** quando o escolhido não cabe, são oferecidas outras opções marcadas com quantas etapas mantêm a escolha. Nada é trocado sem a pessoa escolher.
  - **Explicações:** motivo quando nada cabe. Cada opção mostra tempo no salão, sobra e preferência.
  - Sugestão continua não sendo reserva; a gravação de vários serviços é tudo ou nada (019).
- **Proposta da migration 026 (NÃO criada; precisa de autorização). DRAFT ONLY:**
  ```sql
  -- DRAFT ONLY — não executar. Trava comum entre escala e reserva, por profissional e dia.
  -- Em agendamento_criar, atendimento_criar e nas funções de disponibilidade (semanal_definir,
  -- excecoes_criar, excecao_remover/encurtar, lote), antes de ler ou gravar:
  --   perform pg_advisory_xact_lock(hashtextextended(p_empresa_id::text || ':' || p_profissional_id::text || ':' || p_data::text, 0));
  -- e mover a conferência "cabe na disponibilidade" para dentro de agendamento_criar (hoje no Node).
  -- Mudanças da unidade inteira travam por empresa e dia. Com isso, escala e reserva do mesmo
  -- profissional e dia passam a acontecer uma de cada vez: some a corrida descrita no item 5.
  ```
- **Verificação:**
  - **Gate offline `agenda-confiavel` (9 testes):**
    - contra o código antigo (b00a904): 8 falham; o C06 passava porque a baixa antiga nem acontecia antes de gravar;
    - no código novo: 9/9;
    - inclui dupla confirmação simultânea da espera, falha ao gravar com devolução do pedido, troca de serviço, regra de vínculo e escala mudando entre a conferência e a gravação (com controle negativo).
  - **E2E `agenda-confiavel`:**
    - respostas fora de ordem: antes falhava (agendamento sumia, "0 agend."), agora passa;
    - escala sem resposta: antes 0 horários marcados e 72 parecendo livres, agora 72 marcados e "Tentar de novo";
    - também cobre dia sem resposta, filtro com profissional desativado e 3 colunas no celular.
  - **Arraste com a grade rolada:** roteiro antes/depois (12:20 → 12:00).
  - Cache `hope-os-shell-v1-58-0-agenda-confiavel`.


## D-056 — Correção de identidade, sessão e evolução do login (sem migration)
- **Autorização (Platform Owner, 2026-11-17):** “Plano aprovado aplicar. Autorizo desenvolver habilidades necessárias e criar múltiplos agentes, com as capacidades necessárias para efetuar cada tarefa, prioridade baixo consumo de token, máximo eficiência e desempenho”. Plano-base: `Plano_Correcao_KortexOS_Login_PWA_2026-11-17.md`, Library `libfile_8aa83bbb412881919ef199970b7c3ee8`.
- **Escopo:** F0/F1, código de Google/Apple/Magic Link/código e vinculação, segurança do callback/PWA, melhorias de inicialização e contexto local demonstráveis. Manter Supabase Auth e Express, autorização por identidade no backend e um único dono de sessão no navegador. Código e provas em branch isolado, sem publicar automaticamente.
- **Mudanças operacionais:** novos provedores e vinculação desligados por padrão até configurar credenciais públicas/privadas, SMTP, redirects e políticas do provedor e comprovar recuperação individual. O código/blueprint desliga legado por padrão em produção; isso não prova que o ambiente de produção foi alterado.
- **Limites:** nenhuma migration nova, edição de 001–025 ou mudança em dados/serviços de produção é autorizada por esta decisão. A corrida do último administrador e agenda x escala exigem solução transacional específica para reabilitar operações com garantia completa. A redução de admin ativo fica contida por recusa explícita enquanto não houver essa garantia.
- **Aceite:** testes reais por camada; doubles não aprovam fornecedor nem produção. E-mail exato, UUID, sessão/abas, callback, permissões e idempotência preservados. Limitação de credencial nativa do provedor deve constar no runbook antes de habilitar social.
- **Execução, evidências e pendências:** `planning/AUTH_PWA_IMPLEMENTACAO.md` e `PROJECT_STATE.md`. Não declarar multi-tenant ou produção aprovados por esta entrega.

## D-057 — Navegação por tarefas e integridade do checkout
O proprietário aprovou a direção Agenda, Comandas, Painel e Gestão, conta no avatar e tratamento distinto do comprador na venda interna, com execução em branch revisável. Base 7cfc5a1. Mantidos os limites para migrations e publicação. Nesta etapa, Comandas apresenta atendimentos reais e histórico autorizado. O contrato de abertura persistente e de comprador profissional está proposto no estado do projeto.

## D-058 — Migration 026: escala e reserva sem corrida
- **Autorização (Platform Owner, 2026-11-17):** "Migração aprovada, se tudo ok merge", sobre a proposta DRAFT do D-055 (item 5).
- **Problema (D-055, item 5):** a disponibilidade é conferida no backend antes de gravar, fora da transação. Uma mudança de escala entre a conferência e a gravação deixava a reserva em cima de um bloqueio. A conferência depois de gravar (D-055) só reduzia a janela.
- **Desenho (sem copiar regra de disponibilidade para o SQL):**
  - **Versão da escala** = maior `seq` da corrente de eventos de disponibilidade da empresa (023). Toda mudança de escala passa pelas funções que gravam evento (013/015/023), então a versão sobe sempre.
  - **Na reserva (026):**
    - o backend lê a versão **antes** de conferir e a manda junto (`disp_versao`);
    - `agendamento_criar` toma a mesma trava que o gatilho dos eventos já usa e compara a versão. Se mudou, recusa com `HS412 ESCALA_MUDOU` e **nada é gravado**;
    - sem `disp_versao` (encaixe forçado, chamadas antigas), segue como antes.
  - A 026 só redefine `agendamento_criar`, com a mesma assinatura e o mesmo corpo da 008, mais a conferência.
  - **Do lado da escala (Node):** se uma reserva gravou primeiro, entre a leitura dos afetados e a gravação da escala, a rota de escala confere de novo depois de gravar e devolve `afetadosDepois`. A tela avisa e a grade marca ⚠. Nada é mexido sozinho.
- **Residual (fechado em 2026-11-21, sem migration, por ordem do Platform Owner — "faça os itens 1 e 2"):**
  - **Remarcação, série (criar e alterar) e link público (agendar e remarcar pelo link pessoal)** mandam a versão lida antes da conferência. A série desfaz tudo e responde 409 `ESCALA_MUDOU` (não trata como conflito de uma data); alterar série deixa a ocorrência como está, com o motivo `escala_mudou`.
  - **Vários serviços (`atendimento_criar`, 019):** a função não confere versão e mudar isso seria migration. O backend lê a versão antes e confere depois de gravar; se mudou e alguma etapa não cabe mais, cancela todas as etapas (motivo no histórico) e responde 409. Se a mudança não pegou as etapas, mantém.
  - **Lote de escalas e remoção de data especial** devolvem `afetadosDepois`. A tela avisa em todo envio de escala.
  - **Verificação:** gate `agenda-confiavel` C12–C17. Com o backend anterior, os seis falham; com o novo, 17/17. O C15 tem controle negativo (mudança em outro horário grava).
- **Verificação:**
  - **gate SQL `gate_026`:** versão em dia grava; sem versão grava; versão velha recusa com HS412 sem gravar. Controle negativo: com a versão nova, o mesmo pedido grava. Conflito de horário continua HS409; função só para service_role; ciclo de rollback verde;
  - **gate offline `agenda-confiavel` (11 testes):**
    - C10: a escala muda por evento entre a conferência e a gravação → 409, nada gravado nem cancelado. Controle negativo: sem mandar a versão, o C10 falha;
    - C11: reserva entra durante a mudança de escala → `afetadosDepois`.

## D-059 — Saúde do banco para o monitor externo
- **Pedido (Platform Owner, 2026-11-21):** "Aprovado", sobre a proposta de perceber queda do banco no monitoramento (UptimeRobot conectado: "HOPE OS KeepAlive" na API e "HOPE OS App (PWA)" no GitHub Pages).
- **Problema:** `/api/health` só diz que o servidor Node está no ar; não consulta o banco. Com o Supabase fora, o monitor continuaria verde e a agenda parada.
- **Solução (sem migration):** `GET /api/health/banco`, público e sem dados.
  - Faz uma consulta mínima (`HEAD` com contagem em `empresas`), que não devolve linha nenhuma.
  - Tem limite de 5 s: banco lento conta como indisponível.
  - O resultado fica guardado 30 s, para que chamadas repetidas não virem carga.
  - Responde 200 `{ banco: 'ok' }` ou 503 `{ banco: 'indisponivel' }`, sem o detalhe do erro.
  - `/api/health` fica como estava (o KeepAlive continua leve e mantém o Render acordado).
- **Verificação:** gate `saude-banco` (5 testes): ok, falha sem vazar o erro do driver, lentidão, resultado guardado e `/api/health` intacto. A consulta real ao Supabase só é provada em produção, depois do deploy.
- **Depois do merge:** criar no UptimeRobot o monitor da rota nova, com alerta por e-mail.

## D-060 — Lista de espera: pedido de outro serviço ao agendar (opção C)
- **Decisão (Platform Owner, 2026-11-21):** "Merge do PR 56 e implemente a opção C", sobre a dúvida que ficou aberta no D-055 (troca de serviço com pedido da espera).
- **Regra:**
  - **Outro cliente no formulário:** o pedido **nunca** é baixado, nem com decisão (`WAITLIST_MISMATCH`). Quem esperava não foi agendado.
  - **Mesmo cliente e mesmo serviço:** baixa junto com o agendamento, de forma atômica (D-055).
  - **Mesmo cliente e outro serviço:** a recepção escolhe antes de gravar:
    - "Tirar da espera e agendar";
    - "Agendar e manter na espera";
    - "Voltar" (nada é gravado e o formulário continua aberto).
  - O servidor também exige a decisão: sem `baixarEsperaOutroServico`, um pedido de outro serviço volta 422 `WAITLIST_SERVICO_DIFERENTE`.
  - Se a recepção decidiu tirar da espera, o evento de criação do horário guarda `espera_baixada` (pedido, serviço pedido, serviço agendado e `outro_servico_por_decisao`).
- **Fechado junto:** abrir o agendamento a partir de um pedido cujo cliente este aparelho ainda não carregou não segue com o formulário sem cliente (gravaria o horário "sem cliente"); mostra o erro e fecha.
- **Verificação:**
  - Gate `agenda-confiavel`: C07 (sem decisão, recusa), C18 (com decisão, baixa e guarda no histórico) e C19 (outro cliente nunca baixa). Com o servidor anterior, C07 e C18 falham. O C19 já passava, porque a regra de outro cliente era a mesma, e fica como guarda de regressão.
  - E2E `agenda-politica-espera`: a tela pergunta com os nomes certos; "manter" agenda e o pedido continua aguardando; "voltar" não grava nada; "tirar da espera" agenda, dá baixa e guarda a decisão. Cache `v1-63-0`.
## D-061 — E2E: navegação comum (um lugar para mudar quando o menu mudar)
- **Pedido (Platform Owner, 2026-11-22):** "Aprovado corrigir", sobre a análise das falhas de CI dos últimos 7 dias. Seis das nove vieram de teste que esperava um botão ou formato que o PR tinha mudado (menu de Gestão no PR #52, logs no #51); mudar o menu obrigava a editar vários testes, cada um com o seu caminho.
- **Mudança (só testes, sem código de produto):** `backend/tests/e2e/navegacao.js` com `irParaGestao`, `irParaConta` e `sairDaConta`. 25 trechos repetidos em 18 testes passaram a usar o auxiliar. A saída com verificação extra (`sair` de login e convite) foi mantida.
- **Verificação:**
  - Controle negativo: com o seletor do menu errado só no auxiliar, `escalas` e `permissoes` falham juntos; restaurado, voltam.
  - Suíte completa de E2E verde.
- **Regra daqui para a frente:** teste novo que precise ir a Gestão ou à Conta usa o auxiliar. Uma mudança de menu ajusta `navegacao.js`.

## D-062 — Onda 1 do Blueprint v2 (sem migration): senha até 72 bytes, teto diário só do dia, aviso de nome parecido
- **Origem:** `docs/planning/BLUEPRINT_MASTER_V2_ANALISE.md`, Onda 1. O Platform Owner pediu `/completar-lacuna` depois da análise.
- **Senha (`POST /auth/password`):** acima de 72 bytes em UTF-8 volta 422 `PASSWORD_TOO_LONG`, e nada é gravado. O Supabase Auth guarda a senha com bcrypt, que ignora o que passa de 72 bytes, então duas senhas diferentes só depois disso entrariam como iguais. A tela de definir senha avisa antes de enviar.
- **Teto diário do link público:** conta os eventos desde a meia-noite do salão com uma contagem no banco (`contarDesde`, `count` sem trazer linhas). Antes, lia todos os eventos do salão e filtrava em memória, o que crescia com o histórico.
- **Nome parecido (recepção e Gestão):** antes de criar um cliente, procura um cliente ativo com o mesmo nome (ignorando acento, caixa e pontuação) ou com o mesmo primeiro e último nome.
  - No cadastro rápido do agendamento: **Usar** o existente, **Cadastrar novo mesmo assim** ou **Voltar**.
  - Em Gestão → Clientes: **Cadastrar novo mesmo assim** ou **Não cadastrar**.
  - Só avisa e não bloqueia. Telefone repetido continua barrado pelo servidor.
  - Sem pontuação inventada: os pesos e limiares do blueprint foram rejeitados (análise, §3.5).
- **Verificação:**
  - Gates: `identity` S04b (73 bytes, 37 "é" = 74 bytes, limite exato de 72) e `agendamento-publico` P14b (1.000 eventos de ontem e a borda 02:59Z/03:00Z; o teste falha se o teto listar os eventos).
  - Controles negativos: com o código anterior, S04b e P14b caem. Com a regra de nome desligada, o E2E `permissoes` cai.
  - E2E `permissoes`: aviso com o nome certo; Voltar não grava; Usar não cria cadastro; Cadastrar mesmo assim grava.
  - Suíte offline verde, E2E 41/41, migrations conferem. Sem migration.
- **Achado do E2E:** um segundo cadastro rápido com o mesmo telefone já é recusado pelo servidor. O teste limpa o telefone de propósito para exercitar só a regra do nome.

## D-063 — Migration 027: agendamento público e remarcação atômicos (Onda 2 do Blueprint v2)
- **Autorização (Platform Owner, 2026-11-22):** "Iniciar a próxima onda", sobre a Onda 2 de `docs/planning/BLUEPRINT_MASTER_V2_ANALISE.md` (migration 027). O merge, que aplica em produção, continua dependendo de ordem própria.
- **Mudança de desenho em relação à análise: sem índice único de telefone.**
  - Evidência: `POST /clientes` deixa quem tem `clientes:editar` cadastrar dois clientes no mesmo número (só o cadastro rápido de quem não edita é barrado). É o caso de mãe e filho no mesmo número; um `UNIQUE` quebraria esse uso.
  - A duplicata acidental vinha só da corrida do link público. Uma trava no banco por salão + número resolve a corrida sem tocar na recepção.
  - A pergunta "abortar ou mesclar duplicados" deixou de existir.
- **Migration 027 (aplica no merge):**
  - `chave_numero_br(text)`: mesma regra do backend (`chaveNumeroBr` = `normalizarWhatsapp` + 9 no celular antigo). Índice comum, não único, `(empresa_id, chave_numero_br(whatsapp))`.
  - `agendamento_publico_criar`: trava `cliente_numero:<empresa>:<número>`; acha o cliente ativo do número ou cria; chama `agendamento_criar` e grava o evento de origem, tudo na mesma transação. Se outro pedido criou o cliente depois da leitura do backend, usa esse cliente e marca `dedup: existente_concorrente`.
  - `agendamento_remarcar`: trava a linha do original (`FOR UPDATE`) e confere o status (HS410 `AGENDAMENTO_MUDOU`). Depois cria o novo por `agendamento_criar`, ignorando o original, e marca o original `reagendado`, na mesma transação.
  - Só `service_role` executa. Rollback `027_down.sql`.
- **Backend:**
  - O link público (agendar e remarcar) e a remarcação da recepção passam pelas RPCs.
  - Se a função não existir no banco (PGRST202/42883, na janela do deploy ou depois de um rollback), a rota usa o caminho anterior.
  - O espelho em memória reproduz o tudo ou nada.
- **Defeito de produção corrigido junto (introduzido na D-058):** `criarAgendamento` do repositório real não traduzia o HS412. Escala mudada durante a gravação dava 500 em vez de 409 `ESCALA_MUDOU` no `POST /agenda`, na remarcação e no link. Os testes não pegavam porque o espelho em memória traduzia. Agora há um tradutor único (`erroDaAgenda`: HS409, HS412, HS410).
- **Efeito para quem usa:**
  - Link público: um conflito de horário não deixa mais cadastro de cliente sem horário. Dois pedidos simultâneos do mesmo número criam um cliente só, mesmo com mais de uma instância do backend.
  - Recepção: se outra pessoa mudar o horário durante a remarcação, volta 409 `AGENDAMENTO_MUDOU` e nada é gravado. Antes ficavam dois horários ativos se a segunda gravação falhasse.
- **Verificação:**
  - `gate_027.sql` (10 blocos, verde antes e depois do ciclo de rollback): normalização, órfão, escala mudou, outra empresa, inativo, remarcar, status velho, conflito, acesso.
  - `concurrency_publico.sh`: duas sessões reais do mesmo número geram 1 cliente, 2 horários e 2 eventos. **Controle negativo:** sem a trava, 2 clientes (FALHA).
  - Gate `agendamento-atomico` (6 testes, novo em `test:offline` e `test:gate`): paridade com a tabela do SQL e tradução de erros. **Controle negativo:** com o `criarAgendamento` antigo, A04 (HS412) cai.
  - Gate `agendamento-publico` P13b/P13c: sem cliente órfão; caminho anterior quando a RPC falta. **Controle negativo:** pelo caminho anterior, P13b cai (órfão).
  - `meu-agendamento` M06 reescrito (com a 027, nada é criado) e M06b (caminho anterior).
  - Suíte offline verde; E2E 41/41; migrations conferem.
- **Fica de fora:**
  - As regras do link (limite de futuros, régua, intervalo) continuam conferidas no backend antes da RPC. A trava do banco cobre a criação do cliente e a gravação, não essas leituras. Com uma instância só no Render, a trava em memória continua cobrindo isso.
  - Mover o link pessoal na remarcação segue fora da transação (best-effort, como antes).

## D-064 — Cockpit do gestor orientado a decisão (sem migration)
- **Origem:** o Platform Owner definiu os três essenciais da troca (assinatura, automação e mensagens, gestão inteligente) e mandou os mockups "Cockpit do Gestor", "Automação & Mensageria" e "Cashback Dinâmico", com o pedido "Cockpit do gestor orientado a decisão". Esta entrega é o cockpit, o único dos três que não depende de fornecedor nem de migration.
- **`GET /api/cockpit`** (`painel:financeiro`, só leitura; tenant só do token). Motor puro em `engines/insights/cockpit.js`.
  - **Faturamento × meta:** itens líquidos do mês até hoje, menos estornos do mês. A meta é a soma das metas da equipe (011). A projeção usa o ritmo do mês, só a partir do dia 7. A comparação é com o mesmo período do mês anterior.
  - **Margem real:** receita do salão depois de comissão e taxas, mais a fatia de taxas no recebido, comparada com o mês anterior.
  - **Ocupação:** últimas 4 semanas, total e por dia da semana, com a tarde (13h–18h) separada. Dia sem expediente aparece como "fechado", nunca como 0%.
  - **Recorrência:** assinantes vigentes (pela mesma `situacao` do ciclo), receita mensal das assinaturas (MRR, com anual e trimestral convertidos para mês), atrasados ou suspensos com o valor em aberto, cancelamentos no mês e peso no faturamento.
  - **"Decidir agora":** alertas por regra, cada um com o porquê, a conta do impacto e a ação que abre uma tela que existe. Os alertas são:
    - gargalo: tarde (13h–18h) abaixo de 50%; se o dia não tem expediente à tarde, vale o dia inteiro (achado na captura: com o expediente só de manhã do banco de demonstração, o alerta sumia; teste K03b);
    - avulsos com 2+ comandas em 30 dias e sem assinatura, com o potencial no plano mais barato à venda;
    - assinantes atrasados;
    - profissional com 90%+ de ocupação e gente na espera por ele;
    - taxas que subiram 1 ponto ou mais;
    - 2+ faltas em 30 dias.
  - **Equipe:** ocupação e % da meta de cada profissional. Os serviços estornados no mês saem da meta.
  - **Simulador:** só multiplica as bases do servidor (avulsos × plano; horas livres × preço médio do minuto vendido; faltas × preço do minuto). A tela diz que é estimativa.
- **O que NÃO entrou dos mockups, e por quê:**
  - "IA" e "Aplicar recomendações": as regras são explicáveis, não há modelo, e o nome não promete o que não existe.
  - "Executar campanha automatizada": não há fornecedor de WhatsApp ainda. A ação leva à tela certa.
  - Números de exemplo dos mockups (fill rate, LTV, ROI de cashback): sem dado, o campo fica nulo e a tela diz o motivo.
  - Cashback: depende de contador (passivo do cliente).
- **Achado (HARDCODED, não corrigido aqui):** `GET /api/dashboard` devolve `scoreHope` (ocupação × 0,4 + 40) e completa `top3Actions` com "Operação estável". Nenhuma tela usa esses dois campos (`grep` em `js/`). Remover é mudança de contrato, fica para decidir.
- **Tela:** "Cockpit do gestor" no topo do Painel, só para quem tem `painel:financeiro`. A recepção nem faz a requisição.
- **Verificação:**
  - Gate `cockpit` (12 testes, números à mão): faturamento, margem, ocupação, recorrência, ordem e impacto dos alertas, equipe, simulador, saturação, "sem dados nada inventado", HTTP admin/gestor, isolamento com `empresa_id` da query ignorado, RBAC.
  - **Controles negativos:** estorno ignorado (6 caem), meta sem descontar estorno (K06), alerta de enchimento (K08), plano arquivado oferecido (K05, K06).
  - E2E `cockpit`: o admin vê tudo sem erro; o alerta de avulsos aparece com cliente e valor; a ação abre Gestão → Assinantes; não há rolagem horizontal em 390 px; a recepção não vê nem chama. **Controle negativo:** com a seção sempre escondida, o E2E cai.
  - Suíte offline verde; E2E 42/42; migrations conferem.

## D-065 — Sem número inventado nem referência não verificada no Painel
- **Pedido do Platform Owner (2026-11-22):** "Remover score inventado. Remover dados mocados."
- **Removido de `GET /api/dashboard`:**
  - `scoreHope`: fórmula sem base, ocupação × 0,4 + 40;
  - `top3Actions`: quando faltava alerta, era completado com "Operação estável";
  - a regra antiga que sugeria "sinal" a cada cancelamento.
  - Nenhuma tela usava esses campos; as decisões com o porquê estão no cockpit (D-064).
- **Renomeado:** `kpis.ocupacaoPct` → `kpis.realizadosPct`. Era a fração de agendamentos realizados, não ocupação. Sem agenda, o valor é `null`, não 0%. A ocupação de verdade, por minuto de cadeira, está no cockpit e em `/insights/occupancy`.
- **Removido do piloto (`/insights/piloto`, Painel → Indicadores):** as faixas "de mercado" (faltas 10–20%, reagendamento 40–52% e topo 70–80%, retorno de cliente novo 30–35% e topo 70%+). Vinham de materiais de fornecedores achados na web pela auditoria de 2026-11, nunca conferidos, e apareciam como referência. A tela agora diz "Compare com o histórico do salão (menor/maior é melhor)".
- **Mantido, com o motivo:**
  - **Taxas de exemplo do onboarding** (débito 1,99%, crédito 4,99%): aparecem rotuladas como exemplo e são confirmadas pelo dono antes de gravar. Trocar por 0% esconderia o custo.
  - **Banco de demonstração** (`backend/src/dev/`): só roda localmente e no E2E, nunca em produção.
  - Os textos "por exemplo, 150,00" são dicas de formato.
- **Não verificado:** se há registro de teste no banco de produção. A consulta só de contagens ficou sem aprovação e não foi executada.
- **Verificação:** `correcoes` J14 e J14b (sem score, sem enchimento, sem nome enganoso, sem agenda = `null`). **Controle negativo:** com o `DashboardService` antigo, J14 e J14b caem. `piloto` passa a exigir faixa nula. Suíte offline verde; E2E 42/42.

## D-066 — Segunda varredura semântica da documentação (sem código de produto, sem migration)
- **Pedido (Platform Owner, 2026-11-23):** "Faça uma segunda varredura semântica na documentação. Corrija qualquer divergência com o estado atual do projeto. Elimine o que é obsoleto." Motivo: há trabalho em paralelo com o GPT, e o outro agente precisa de documentação confiável.
- **Método:** inventário dos 109 arquivos `.md`, com última alteração, referências recebidas (código, testes, skills e outros documentos) e título. Cada afirmação sobre o estado foi conferida contra a fonte: `list_projects`, `list_migrations`, `list_deploys`, requisições de saúde, o código e os gates. Uma busca textual achou o óbvio; a leitura do **status** de cada documento de planejamento achou o resto.
- **Achado principal:** o `PROJECT_STATE.md`, declarado única fonte de estado, estava seriamente desatualizado: "migrations 001–011", "012+ não autorizada", "banco com 001–009", dezenas de "PENDENTE em produção", um "Trabalho atual" de ramo antigo, entradas fora de ordem e um handoff com "Não fazer: 010+" ao lado de decisões que fizeram exatamente isso. Reescrito (168 → 101 linhas), com tabela de produção conferida em 2026-11-23: **migrations 001–027 todas aplicadas**, Render no commit `3358bf8`, API, banco e app respondendo 200.
- **Reescritos:** `PROJECT_STATE.md`, `CODEX.md` (descrevia o `API_ACCESS_TOKEN` como autenticação, "82/82 verdes", porta 3000 em vez de 3333, "tarefas autorizadas" de julho e "migrations 007+ bloqueadas"), `docs/INDEX.md` (só listava parte dos documentos e rotulava como "não aprovada" análises já implementadas).
- **Corrigidos no lugar:**
  - `API_CONTRACT.md`: nomes de permissão do modelo anterior à D-032 (`cadastros:read`, `relatorios:full` e outros) trocados pelos que as rotas usam, e a seção do caixa (dizia "só leitura" e "sem sangria", mas a migration 010 existe); verificação cruzada: toda permissão citada existe em alguma rota.
  - Skills `steward`, `deploy-producao`, `integracao-futura`, `auditoria-estado`, `avaliar-proposta`: "migration 012+" e "001–011" viraram "028+" e "001–027"; o E2E oficial (`run-all.js`) entrou na `steward`; o CI tem três jobs, não dois.
  - Status parados em nove documentos de planejamento (`AGENDAMENTO_ONLINE_DRAFT`, `ASSINATURAS_DESENHO`, `ASSINATURAS_ONDA_A_PLANO`, `ESTORNO_COMANDA_DRAFT`, `INTEGRACOES_FUTURAS`, `ROADMAP_SUBSTITUIR_APPBARBER` com tabela de situação dos 9 itens, `DESEMPENHO_MARGEM_ANALISE`) e em `RUNBOOK_MIGRATION_007`, `SECURITY_PII_POLICY`, `DATA_CONTRACT`, os cinco READMEs e o parágrafo "Fundação" do `CLAUDE.md`.
  - O ID de projeto `qosioymzswhkqkziocas` não existe na organização (`list_projects`): a produção é o `hopeos-v1` (`gsttjozcmdvgstcpadiq`).
- **Novo:** `docs/ROTAS.md` (164 rotas, com a permissão de cada uma) gerado por `backend/scripts/docs/gerar-indice-rotas.js`, que percorre o Express como o RT-20. Antes, 93 das 151 rotas que uma busca por texto achou não apareciam no contrato. As 20 rotas sem permissão são exatamente as da lista de exceções do RT-20. **Não há gate que force regenerar**: de propósito, para não travar PRs de outros agentes; fica a regra no `CODEX.md`.
- **Removidos (`git rm`; recuperáveis pelo histórico):**
  - 12 arquivos, 2.781 linhas, todos de julho, sem referência de código, teste, skill ou documento ativo, e que **não** são auditoria, prompt histórico nem evidência do dono: plano, especificação e handoff das versões V1.2 a V1.4 (`HOPE_OS_V1_2_...BLUEPRINT`, `HOPE_OS_V1_3_...BLUEPRINT`, `SPEC_V1_3_...`, `PLAN_V1_3_TASKS`, `KORTEXOS_NOW_SCOPE_V1_4_*` ×3, `KORTEXOS_V1_4_SESSION_HANDOFF_COMPLETE`), `QA_V1_4_CHECKLIST`, `GATE_REAL_SUPABASE_CHECKLIST`, `planning/CADASTROS_DEEPENING_PLAN_V1_5` (substituído por `CADASTROS_PROFUNDIDADE_ANALISE`) e **`MANIFEST_SHA256.txt`**.
  - O manifesto de integridade tinha 260 entradas e **só 26 batiam** com os arquivos de hoje (100 mudaram, 134 não existem mais). Nenhuma verificação o usava, e ele passava a falsa impressão de integridade conferida.
- **Preservado por regra:** o `AGENTS.md` proíbe "comprimir ou sobrescrever auditorias, prompts históricos ou evidências do Owner". Por isso **não removi** 41 arquivos (cerca de 14.800 linhas): `audit_global` (14), `canon` (4), `architecture` (1), `redteam` (1), `prompts` (1), `legacy` (5), `archive` (9), `planning/KORTEXOS_5_1_*` (3) e `FRONTEND_V1_3_*` e `RENDER_DEPLOYMENT_VALIDATION` (3). Eles ficam rotulados no `INDEX.md` §7 como histórico de julho que **não representa o estado atual** (ex.: "base real 001–006", "faixa 007+ do KortexOS 5.1"). A remoção deles é decisão do Platform Owner.
- **Quase perdido, recuperado:** ao reescrever o `PROJECT_STATE.md` apaguei o contrato de comandas abertas persistentes para o qual a D-057 aponta ("proposto no estado do projeto") e os registros de evidência da D-057. Foram restaurados: o bloqueio no `PROJECT_STATE.md` §6 e os três parágrafos, **só acrescentados**, em `audit/COMANDAS_D057.md`. O fato de 2026-11-15 sobre a verificação das migrations 012 e 013 (que só existia no estado) foi levado para a §4.
- **Achados no código, não corrigidos aqui:** `doctor.js` só conhece as tabelas das migrations 001–009 (P2 em `PROJECT_STATE.md`); documentos históricos protegidos ainda citam por nome os removidos.
- **Verificação:** zero link relativo quebrado em todos os `.md`; todo documento alcançável pelo `INDEX.md`; toda permissão citada no contrato existe em rota; `docs/ROTAS.md` reprodutível (o gerador roda duas vezes com saída idêntica); nenhuma mudança em código de produto, testes ou migrations.

## D-067 — Documentos históricos movidos para `docs/historico`, PR #15 fechado e achado do trigger `auth.users` registrado
- **Pedido (Platform Owner, 2026-11-23):** "Mover para docs/historico, fechar o PR 15 e registrar o achado", em resposta à análise do risco de apagar os 41 arquivos protegidos da D-066.
- **Movimento:** os 41 arquivos (audit_global 14, canon 4, architecture 1, redteam 1, prompts 1, legacy 5, archive 9, `planning/KORTEXOS_5_1_*` 3, `FRONTEND_V1_3_*` e `RENDER_DEPLOYMENT_VALIDATION` 3) foram movidos com `git mv`, mantendo a estrutura de subpastas. O `git` os registra como **renomeação 100%**: nenhum byte mudou, então a regra do `AGENTS.md` (não sobrescrever evidência) foi respeitada. Nada foi apagado.
- **Por que mover e não apagar (evidência da análise):** nenhum teste, CI ou skill lê esses arquivos; não há dado pessoal nem segredo neles; mas o Master Briefing 5.1 registra a visão do dono de julho (Yield, Smart Gap, Reliability Score, no-show progressivo, Trust Pass), de vocabulário parecido com o M11 e o M12 do Blueprint v2, e as auditorias são o rastro de Red Team que o `AGENTS.md` exige. Mover tira o ruído do caminho sem perder o registro.
- **Pasta nova:** `docs/historico/README.md` explica o que é, o que **não** vale mais (base 001–006, faixa 007+ do 5.1, ID `qosioymzswhkqkziocas`, `API_ACCESS_TOKEN` como autenticação, contagens de teste), o que ainda pode ter valor e as limitações.
- **Referências atualizadas:** `INDEX.md` §7, `docs/README.md`, `CODEX.md`, `ADR-005` e `RUNBOOK_MIGRATION_007`. **Quatro links relativos dentro dos arquivos movidos ficaram quebrados** (apontam para `../PROJECT_STATE.md` e `../INDEX.md`); foram deixados assim de propósito para não alterar a evidência, e estão listados no README da pasta.
- **PR #15 fechado.** Era um rascunho de 2026-07-12 (branch `codex/fase1-identidade-minima`, 4 commits, 7 arquivos, +1.455 linhas, só documentação) com SQL de rascunho da migration 007 em fases. Está superado: a 007 real saiu como uma migration só (commit `b2b4473`, aplicada em 2026-11-08) e nenhum arquivo do PR existe na `main`. Não tinha revisão nem comentário. **A branch não foi apagada.**
- **Achado registrado:** o trigger `after insert or update of email on auth.users` da 007 real falha ao recriar uma conta com e-mail que já está em `app_users` (conta removida do Auth antes): `duplicate key ... ux_app_users_email`, e a conta nova não é criada. **REAL** no Postgres local com o shim do Auth; **DESCONHECIDO** no Supabase real. O gate da 007 só cobre o caminho feliz. Severidade P2. Evidência e passo a passo em `audit/TRIGGER_AUTH_USERS_2026-11-23.md`. **Correção não feita:** exige migration 028+, ainda sem autorização. Mitigação imediata: desativar usuários pelo app e não excluí-los no painel do Supabase Auth.
- **Verificação:** os 41 aparecem como `R100`; nenhum link quebrado em documento ativo; todo documento alcançável pelo índice; nenhuma mudança em código, testes ou migrations.

## D-068 — Agendamento pelo link: o cliente revisa a oferta antes de confirmar (sem migration)
- **Pedido (Platform Owner, 2026-11-23):** "Aprovo a entrega A em PR de rascunho, sobre a main atual, preservando a reserva atômica da 027. Inclua E2E do resumo, alteração da oferta antes de confirmar e toque duplo durante o envio. Verifique no banco de teste quantas reservas cada cenário gerou." Origem: a parte de "revisão da oferta" do PR #53 (`fix/grade-reserva-cliente`), portada sem a grade nova (que é a entrega B) e sem o intervalo mínimo na remarcação (fora do escopo aprovado).
- **Problema:** antes de confirmar, o cliente via só serviço, profissional, dia e início. Não via o fim, a duração, o preço nem o prazo para cancelar. E se o preço, a duração ou o profissional mudassem entre a lista e o envio, gravava nas condições novas sem que ele soubesse.
- **O que mudou:**
  - `GET /api/public/agendar/:slug/slots` devolve também `ofertas`: uma por horário, na mesma ordem de `slots`, com `horario`, `fim`, `profissional` (primeiro nome), `duracaoMin`, `precoCentavos` (ou `null` se o salão esconde o preço), `cancelamentoPrazoMin` e `versaoOferta`.
  - `versaoOferta` é o SHA-256 das condições: empresa, serviço, profissional, data, horário, duração, preço exibido e prazo de cancelamento. É uma impressão digital, **não** é segredo nem autorização: o servidor recalcula tudo no POST.
  - `POST /api/public/agendar/:slug` aceita `versaoOferta` (opcional; 64 caracteres hexadecimais minúsculos, senão 422 `DADOS_INVALIDOS`). Se vier e não bater com a oferta recalculada, responde **409 `OFERTA_ALTERADA`** antes de gravar: a revalidação de horário vem antes e a gravação (`comTrava` + RPC `agendamento_publico_criar` da 027) não é chamada. Sem `versaoOferta` (cliente antigo em cache), grava como antes.
  - A resposta 201 ganha `cancelamentoPrazoMin` (o do serviço, D-049, ou o do salão).
  - Página `agendar.html`: o resumo mostra "às 09:00 até 09:30 (30 min) · R$ 40,00. Cancelamento até 2 h antes." com os dados do servidor. Durante o envio, o fluxo fica `inert` (nenhum toque muda a escolha) e o botão desabilitado. Em `OFERTA_ALTERADA`, a página avisa e recarrega os horários, como já fazia em `HORARIO_INDISPONIVEL` e `HORARIO_OCUPADO`. A confirmação usa o prazo devolvido pelo servidor.
- **Efeito em "sem preferência":** o profissional entra na versão. Se outro agendamento mudar quem tem a agenda mais leve entre a lista e o envio, o cliente recebe `OFERTA_ALTERADA` e vê o nome novo antes de confirmar. É o comportamento pretendido.
- **Não muda:** a grade de horários, a recepção, a remarcação pelo link e a reserva atômica da 027.
- **Verificação:**
  - Gate `agendamento-publico` P13d: resumo exato da oferta; versão determinística; versões malformadas recusadas; preço alterado → 409 `OFERTA_ALTERADA` com **zero** chamadas à RPC e ao insert e nenhuma linha nova; oferta nova grava uma vez pela RPC. P13e: cliente sem versão continua gravando. **Controle negativo:** sem a comparação da versão, P13d cai (o POST grava com 201).
  - E2E `agendar-oferta` (Playwright, CSP de produção), com contagem no banco de teste (`/__db/agendamentos`) por cenário: resumo → **1** reserva; preço alterado antes de confirmar → **0** após a recusa e **1** após revisar, com o preço novo; toque duplo com o pedido segurado 1,5 s (mais um toque no botão, um `requestSubmit` e um toque em outro horário) → **1** POST e **1** reserva, no horário escolhido; dois POSTs simultâneos fora do navegador → um 201, um 422 `HORARIO_INDISPONIVEL`, **1** reserva. **Controle negativo:** sem o `inert`, caem "fluxo travado" e "escolha não muda com o pedido no ar".
- **Não verificado:** comportamento contra o Supabase real (o link público segue desligado em produção, sem `PUBLIC_BOOKING_LINKS`).

## D-069 — Link público: grade de horários pela duração do serviço, a partir de cada janela livre (sem migration)
- **Pedido (Platform Owner, 2026-11-23):** "Para a entrega B, a grade pública parte do início de cada janela livre e avança pela duração efetiva do serviço para o profissional. O encaixe no fim entra quando coincidir com a grade. A regra vale para flexível, equilibrada e compacta, na reserva e na remarcação. A recepção conserva sua grade atual." E: "Entregue B em PR separado, documente a interpretação da D-054 e inclua o exemplo 09h35 → 10h20 → 11h05 no teste de navegador." Origem: a parte de grade do PR #53 (`fix/grade-reserva-cliente`), portada sobre a `main` atual.
- **Problema:** o link usava a grade da recepção: passo do salão (`slot_padrao`) contado da abertura, mais as duas bordas de cada janela livre. Com um serviço de 45 min e passo de 30, um cliente que pega 10:00 depois de um atendimento que termina 09:35 deixa 25 min parados, e o link oferecia horários que se sobrepõem uns aos outros em sequência (10:00, 10:30, 11:00).
- **Regra (só no link):**
  - Em cada janela livre do profissional, o primeiro horário é o início da janela; os seguintes avançam pela **duração efetiva** do serviço para aquele profissional (a do vínculo, se houver; senão a do serviço). Na remarcação, a duração é a do próprio agendamento.
  - O último encaixe da janela (fim da janela menos a duração) **só entra se coincidir com essa grade**.
  - Com "agora" ou antecedência no meio da janela, o primeiro horário é o próximo ponto da grade dessa janela (a âncora continua sendo o início da janela).
  - Exemplo do dono: ocupado até 09:35, serviço de 45 min, expediente até 12:00 → **09:35, 10:20, 11:05**. A recepção, no mesmo dia, segue com 09:35, 10:00, 10:30, 11:00 e 11:15.
- **Interpretação da D-054 (política de sugestão) a partir daqui:** a política continua sendo aplicada depois do cálculo da grade, sem mudar suas regras. O que muda é o conjunto de partida no link:
  - **sem política (null):** "o link mostra todos os livres" passa a significar todos os pontos **da grade do link**, não todos os pontos da grade do salão mais as bordas;
  - **flexível:** todos os pontos da grade do link;
  - **equilibrada:** os pontos da grade do link que não deixam sobra menor que o menor serviço (se nenhum, os ideais), como antes;
  - **compacta:** os encaixes ideais **entre os pontos da grade do link**. "Colado no fim" só vale quando o fim coincide com a grade;
  - na recepção nada muda: grade do salão a partir da abertura, bordas, `sugerido` e "Ver todos";
  - a gravação pelo link continua recusando horário fora do que foi oferecido (`HORARIO_INDISPONIVEL`), agora contra a grade nova, na reserva e na remarcação.
- **Custo aceito (a decidir se incomodar na prática):** o link oferece menos horários (no exemplo, 3 em vez de 5) e não oferece o encaixe colado no fim da janela quando ele cai fora da grade (no E2E, 12:15). Esse encaixe continua disponível para a recepção.
- **Código:** `SlotEngine.computeSlots`/`buildSlotsDoDia` ganham `gradePorDuracao` (padrão `false`); só `publicBooking.slotsDoProfissional` passa `true`, e ele serve à lista, à gravação e à remarcação do link. `GET /api/agenda/slots` não passa a opção.
- **Fora do escopo:** o intervalo mínimo entre visitas na remarcação (M11 do PR #53) não entrou; é decisão separada do dono.
- **Verificação:**
  - `schedule-slots` 19 a 22: âncora com antecedência; o exemplo 09:35 → 10:20 → 11:05 contra a grade da recepção; borda final que coincide com a grade entra; `buildSlotsDoDia` com duração do vínculo.
  - `agenda-politica` PE04 (10:45 sai do link) e PE04b (sem política, flexível, equilibrada e compacta só oferecem pontos da grade; recepção mantém 09:45, 10:00 e 17:15). `meu-agendamento` M12: remarcação na grade de 45 a partir de 09:35; 10:00 recusado, 10:20 aceito. `agendamento-publico` P14 passou a usar 16:00 (16:30 deixou de ser ponto da grade no salão de teste).
  - **Controle negativo:** com `gradePorDuracao: false` na rota pública, caem PE04, PE04b e M12.
  - E2E `grade-link` (navegador, CSP de produção): o link mostra **09:35 → 10:20 → 11:05 → 11:50**; a recepção tem 10:00, 10:30 e 12:15; as três políticas só oferecem pontos da grade; reservar 10:20 gera **1** reserva de 45 min e a lista recomeça em 09:35, 11:05, 11:50.
- **Não verificado:** contra o Supabase real (o link público segue desligado em produção).

## D-070 — Desempenho do salão no Painel (2026-11-23)

O Platform Owner aprovou a análise de desempenho e o percurso Painel → Análises → Desempenho. A visualização usa a permissão `painel:financeiro` e um período comum para vendas, agenda e visitas. A parte do salão em serviços por hora considera todas as horas-profissional disponíveis e exclui vendas de produtos. Os valores são anteriores às despesas fixas.

Contar uma visita por cliente identificado por dia, reunindo atendimentos concluídos e comandas com serviço. Sinalizar registros sem cliente. Fidelização mede, entre os clientes com visita identificada no período, quantos acumularam três dias de visita nos últimos 365 dias até o fim do período. Ticket usa comandas, e ocupação reflete os minutos de agenda em relação à escala. Sem base para uma razão, mostrar indisponibilidade. A composição do faturamento distingue comissões, taxas sobre vendas, custo dos produtos e parte do salão. Divergências devem ficar explícitas. Nenhuma migration.

## D-071 — Painel: uma definição por métrica, no mesmo período (M13, etapa 1, sem migration)
- **Pedido (Platform Owner, 2026-11-24):** especificação M13 ("Correção do Painel, Desempenho e inteligência decisória"), etapa 1: unificar as métricas e a UX base em PR de rascunho. As etapas 2 (contagem só de leitura em produção) e 3 (período, comparação e visão por profissional) ficam para depois.
- **Problema (verificado em 2026-11-24):**
  - os cards "Receita empresa", "Comandas", "Comissões" e "Ticket médio" do Painel somavam **todo o histórico** (`FinanceReadModel`: "não há recorte de período"), com o rótulo "Fechadas no período", e apareciam também para a recepção (`/dashboard` exige só `painel:operacional`);
  - a "Ocupação da agenda" do Cockpit (últimas 4 semanas) e a do Desempenho (1º do mês até hoje) mostravam números diferentes para "ocupação" na mesma tela (0% e 0,8% no dado de teste);
  - o ticket do Desempenho dividia o faturamento de caixa (que desconta estornos de vendas de meses anteriores) pelas comandas do período: um estorno de outubro baixava o ticket de novembro;
  - o banco em memória dos testes ignorava a lista de colunas pedidas (`campos`), então um motor que lesse uma coluna esquecida no `select` passaria nos testes e erraria em produção.
- **O que mudou:**
  - `engines/insights/metricasPeriodo.js` é a fonte única de faturamento e parte do salão (`financeiroDoIntervalo`, agora só com comandas fechadas), ticket (`ticketDoPeriodo`) e ocupação (`ocupacaoDoPeriodo`). O Cockpit e o Desempenho usam essas funções.
  - **Ticket da coorte:** vendas do período e os estornos **delas**. Estornos de vendas de períodos anteriores ficam fora do ticket e aparecem à parte (`estornosVendasAnterioresCentavos`). O faturamento continua na visão de caixa (vendas do período menos estornos do período).
  - **Ocupação:** o card do Cockpit passa a mostrar o mês até hoje, com o período escrito ("01/11 a 22/11") e minutos de serviços realizados sobre a capacidade, igual ao Desempenho (`ocupacaoMes` na resposta). O gráfico por dia da semana e os alertas continuam com a janela de 4 semanas, com esse rótulo.
  - **Conciliação:** a diferença é separada em `taxaGorjetaEstornadaCentavos` (pela 009, o estorno tira da parte do salão "valor − comissão + taxa da gorjeta") e `outraDiferencaCentavos` (sem causa identificada). Correção de análise anterior: estorno **não** gera diferença por taxa e custo da venda; eles saem da parte do salão como perda.
  - **Painel:** saíram os quatro cards de histórico inteiro. O botão "Desempenho do salão" saiu da dobra fechada "Análises". Rodapé sem a versão parada "V1.3".
  - **Banco em memória:** `list` e `listDasComandas` devolvem só as colunas pedidas, como o PostgREST.
- **Itens do M13 que não se aplicam como escritos:** `VITE_APP_VERSION` (o app não tem build nem Vite); tabelas `orders`, `order_items`, `escalas_profissionais`, `transaction_margin_snapshots` e `ledger_reversals` (os nomes reais são `comandos`, `comando_itens`, a disponibilidade da empresa e `comanda_estornos`); `unidade_id` como escopo (as métricas são por `empresa_id`); cache com TTL infinito (etapa posterior, depois da medição). O alerta de "dia 0% ocupado" **já** ignorava dias sem expediente (`aberto: disponiveis > 0`); no dado de teste o domingo está aberto, por isso o alerta aparecia.
- **Verificação:**
  - `cockpit-gate` D02 com a conta à mão do ticket da coorte (3.500, antes 3.000); D04: Cockpit e Desempenho no mesmo período dão o mesmo faturamento (21.000) e a mesma ocupação (180 de 1.800 min, 10,0%); D05: estorno com gorjeta gera diferença de 50, toda na taxa da gorjeta.
  - **Controles negativos:** com o card do Cockpit de volta à janela de 4 semanas, D04 cai; tirando `tipo` dos estornos e `quantidade` dos itens do `select`, D02 cai (antes passaria); com o botão de volta dentro da dobra, o E2E `desempenho-salao` cai.
- **Não verificado:** contra o Supabase real; volume e tempo de resposta em produção (etapa 2, depende de autorização para leitura).
- **Revisão externa do PR #63 (2026-11-24), três achados confirmados no código e corrigidos no mesmo PR:**
  - **Permissões:** `/dashboard` exige só `painel:operacional` e devolvia o modelo financeiro inteiro (pagamentos por forma e repasses de todo o histórico), que a tela mostrava à recepção em "Pagamentos e repasses". Agora, sem `painel:financeiro`, a resposta é só `kpis.realizadosPct` e a dobra fica oculta. O fechamento de caixa usa outra rota e não muda. Gate `permissoes` G19b, com controle negativo.
  - **Ticket médio do quadro Margem:** usava o total recebido (com gorjeta) e todos os reembolsos do intervalo, inclusive de vendas anteriores. Agora usa `ticketDoPeriodo`, a mesma regra do Desempenho, e mostra o período ao lado. Gate `cockpit` D07: venda com gorjeta e estorno de venda de outubro dão 10.000 nos dois destinos (antes, 7.000 na Margem). O J15 (`correcoes`) ganhou o valor líquido dos itens no fixture.
  - **Ocupação realizada e preenchimento da grade (regra aprovada para a pré-produção):** dividir a soma das durações registradas dos serviços executados pela soma da capacidade dos profissionais no período. Dois serviços de 45 minutos para 60 de escala dão 150%. Quando os intervalos são 09h–09h45 e 09h30–10h15 em uma escala 09h–10h, o preenchimento da grade é 100%, há 15 minutos sobrepostos e 15 após o expediente. O caso do domingo com 30 minutos atendidos seguido de segunda-feira com 60 disponíveis dá 50% realizados e 0% preenchidos.
  - Cada minuto de relógio com duas ou mais execuções simultâneas do mesmo profissional conta uma vez em sobreposição. Recortar horários por dia local, descontar pausas e bloqueios unificados da escala e somar os denominadores dos profissionais. Um dia sem escala admite produção em minutos. A taxa exige capacidade positiva. A capacidade passada é reconstruída com o cadastro disponível.
  - **Qualidade dos dados:** na execução vinculada, a identidade vem do comprovante persistido ou da chave determinística da agenda. Combinar serviço e executor dentro do vínculo, preservando linhas distintas. Um serviço concluído usa a duração gravada no item ou, se ausente, a duração gravada na agenda. Esses valores são durações registradas. Uma comanda avulsa explícita pode somar produção mesmo sem hora inicial. Linhas antigas de identidade ambígua geram pendência; o sistema preserva a execução comprovada e evita duplicá-la. Produto, gorjeta e estorno financeiro não geram minutos.
  - Reservas futuras alimentam a previsão. Para orientar o gestor a abrir a agenda, o alerta deve encontrar janela reservável compatível com o intervalo analisado. O fechamento, a política da grade e as regras do link público continuam sob seus contratos de agendamento.
  - **Conciliação:** a taxa da gorjeta devolvida passou a vir do que o estorno registrou (bruta − líquida), não de uma conta por diferença. Se os totais não fecharem, o resto aparece como "diferença sem causa identificada" (D05b).
- **Eficiência:** para a recepção, `/dashboard` lê somente o status dos agendamentos da empresa autorizada. A PWA utiliza a projeção `visao=painel` para receber somente os agregados de pagamentos e repasses autorizados. O Cockpit gerencial ainda consulta histórico. O custo relativo em produção segue **DESCONHECIDO** até haver medição autorizada.

## D-072 — Inteligência do Painel e Desempenho, primeira entrega (2026-11-24)

Pedido do Platform Owner na missão Kortex Intelligence Dashboard. Implementação isolada sobre o PR #63. Registros e critérios em [Métricas do Dashboard](METRICAS_DASHBOARD.md).

- **Operação:** comparar produção e preenchimento realizado por dia da semana na mesma escala. O detalhe explica as bases e abre a Agenda apenas com data reservável entregue pelo servidor.
- **Gestão:** composição do faturamento em cascata com tabela dos valores registrados. Exibir o mês corrente ou o mês anterior completo por consulta explícita. Montar o gráfico somente ao abrir o resultado, com módulo disponível no cache do app.
- **Contrato:** preservar projeções autorizadas e restringir gasto, prioridade econômica e candidatos de assinatura na retenção. O Painel da recepção consulta os indicadores que exibe. O endpoint legado de resumo permanece disponível. As medianas de intervalo de retorno são reutilizadas por serviço dentro de cada requisição de retenção. Cenários do simulador são independentes.
- **Tecnologia:** componentes sem dependência gráfica e sem build. Testar ECharts com distribuição fixada e carregamento sob demanda quando houver séries densas, zoom ou filtros cruzados que justifiquem o custo de mantê-lo.
- **Liberação:** nenhuma migration. Publicação, validação com dispositivo instalado e medições reais exigem sua própria autorização e evidência.

## D-073 — Direção futura: uma rede, várias unidades, CNPJ por unidade (sem código, sem migration)
- **Decisão (Platform Owner, 2026-11-24):** "Futuramente vamos desenvolver isso. 1 tenant + múltiplas unidades. Mesmo com o CNPJ diferente." Contexto: a "assinatura multi" da legenda de referência é o plano que vale em qualquer unidade da rede.
- **Situação:** direção registrada, **BLOQUEADA** até a V1.5 (escala de rede; `CLAUDE.md`: não avançar para V1.5 com P0 aberto). Nenhum código, tela ou migration agora.
- **Modelo alvo:** o tenant continua sendo a empresa, que passa a representar a rede; cada unidade pode ter razão social e CNPJ próprios. O isolamento entre clientes do HOPE OS segue por empresa; a separação por unidade vale dentro da rede.
- **O que já existe (verificado em 2026-11-24):** tabela `unidades` da empresa (007), vínculos de acesso de usuário por unidade cadastráveis (`membership_units`) e `unidade_id` opcional nas escalas (013). **Nada disso isola por unidade hoje:** nenhuma consulta de dados filtra pelos vínculos, e a escala é lida pela empresa (`carregarDisponibilidade`). Não têm unidade: planos e assinaturas (021/022), agendamentos, comandas, caixa e estornos. Hoje todo plano vale para a empresa inteira, e a razão social e o CNPJ ficam na empresa.
- **O que muda quando a rede for construída:**
  - razão social, CNPJ e aviso de privacidade por unidade; quem responde pelos dados do cliente (controlador, LGPD) pode variar por unidade e **exige validação jurídica**;
  - agenda, comanda, caixa, comissão e estorno registram a unidade; o fechamento de caixa passa a ser por unidade;
  - nota fiscal (quando houver) emitida pelo CNPJ da unidade;
  - link público por unidade, ou escolha da unidade no link;
  - assinatura com escopo: uma unidade ou "multi" (qualquer unidade), com a unidade de cada uso registrada;
  - cadastro de clientes continua da rede;
  - Painel e Cockpit por unidade e consolidado da rede;
  - RLS e permissões testadas por unidade, com Red Team antes de declarar isolamento entre unidades.
- **Risco principal:** dinheiro atravessando CNPJs. Uma assinatura multi paga numa unidade e usada em outra gera receita num CNPJ e serviço prestado por outro. **Antes de implementar:** regra de repasse entre unidades definida com o contador.
- **Prática a seguir desde já (desenho, sem migration):** tabela nova de operação (agenda, comanda, caixa, assinatura e similares) deve prever `unidade_id`, mesmo vazio. Qualquer migration continua exigindo autorização do Platform Owner (028+).
- **Pré-requisitos para começar:** decisão contábil sobre repasse entre CNPJs; validação jurídica do aviso de privacidade por unidade; autorização das migrations; plano de Red Team do isolamento por unidade.

## D-075 — Cockpit: preenchimento da grade no cartão de ocupação realizada (sem migration)
- **Pedido (pendência do PR #64):** o cartão mensal mostrava a ocupação realizada (ex.: 150%) sem o preenchimento da grade ao lado; o preenchimento só aparecia no detalhe. Pedido para os dois aparecerem juntos.
- **Regra:** o cartão mensal ganha a linha "Preenchimento da grade: X%" logo abaixo da base em minutos. Nenhum cálculo novo: é o `preenchimentoGradePct` que o servidor já devolve em `ocupacaoMes`.
- **Verificação:** E2E `cockpit` lê o cartão "Ocupação realizada" e confere a linha de preenchimento (cenário local: 10,4% realizada e 2,8% preenchida).
- **Não muda:** cálculo, permissão, grade e demais cartões. Sem migration.

## D-074 — Agenda: grade do tamanho do dia e selo de fora da escala (cards, etapa 1; sem migration)
- **Pedido (Platform Owner, 2026-11-24/25):** um agendamento avulso encaixado às 07:00 "não ficou visível, pois a grade não se adapta". No retorno ao projeto dos cards, o dono escolheu a ordem grade → cards → arraste, com cada etapa num PR de rascunho. Decisões do projeto registradas para as próximas etapas: concluído e pago fica acinzentado e com chanfro; a intensidade padrão é suave; a primeira entrega de ícones usa só os 7 que já têm dado (assinante, assinatura em atraso, primeira visita, recorrente, agendou pelo link, lista de espera, faltas).
- **Problema (verificado no código):** `js/ui/agenda.js` fixava a grade em 08:00–20:00. Um atendimento fora disso era desenhado com posição negativa (acima da grade) ou além do fim, ficando invisível e impossível de tocar.
- **Regra:** a janela do dia é a união de 08:00–20:00 com a escala do dia e com os atendimentos dos profissionais na tela, arredondada para horas cheias. **Só cresce, nunca encolhe:** o trecho fora da escala dentro de 08:00–20:00 continua tocável para encaixe, como hoje. Quando a grade cresce para cima, a rolagem é ajustada para manter na tela o mesmo horário.
- **Selo:** ao lado do total do dia, "N fora da escala" conta os atendimentos ativos fora da escala (os mesmos que o card marca com ⚠). Tocar rola a grade até o primeiro e o destaca por um instante. Sem nenhum, o selo some. Substitui a ideia de uma faixa de aviso, que ocupava espaço na tela da agenda.
- **Não muda:** escala, servidor, regras de encaixe, card, arrastar. Nenhuma migration.
- **Verificação:** E2E `agenda-grade-dinamica` (CSP de produção, celular): encaixe às 07:00 e às 20:30 aparecem dentro da grade e tocáveis; régua de 07:00 a 21:00; selo "2 fora da escala" leva ao das 07:00 com destaque; num dia sem encaixe a grade continua 08:00–20:00 e o selo some. **Controle negativo:** com a janela fixa de antes, caem a régua, os dois atendimentos e o selo (o das 07:00 fica coberto pelo cabeçalho dos dias).
- **Achado sem mudança:** a barra de navegação fixa cobre o que estiver encostado no rodapé da tela; rolando, o horário fica tocável. Já era assim antes.
- **Pendente nesta frente:** série recorrente fora da escala: ver D-076.

## D-076 — Recorrência: encaixe fora da escala, como no avulso (substitui em parte a D-039; sem migration)
- **Pedido (Platform Owner, 2026-11-25):** uma série recorrente às 07:00, feita na simulação, foi bloqueada inteira sem o aviso de permissão de encaixe que o agendamento avulso já oferece. Pediu que a série ofereça o mesmo encaixe.
- **Regra anterior (D-039):** "a série nunca encaixa à força": datas fora da escala ficavam de fora e a tela não oferecia encaixe. Esta decisão substitui essa parte. O restante da D-039 continua valendo (sem encaixe pelo link público, cancelar e alterar por escopo, trilha, série respeita conflito).
- **Regra nova:**
  - Só datas **fora da escala** entram como encaixe. **Conflito com outro atendimento continua de fora**: encaixe nunca sobrepõe.
  - Quem pode: quem tem `agenda:encaixar`, além de `agenda:recorrencia`. O pedido é explícito: `foraDaDisponibilidade: true` no corpo de `POST /api/agenda/series`. Sem o pedido, a série se comporta como antes.
  - Pedido com o flag sem `agenda:encaixar` → 403 antes de ler a agenda; nada é gravado.
  - Cada data encaixada grava sem `disp_versao` (como o avulso forçado) e fica na trilha com `fora_da_disponibilidade: serie_encaixe`; a resposta marca essas datas com `encaixe: true`.
  - A tela pergunta, após a prévia, só para quem tem `agenda:encaixar` e só quando há datas fora da escala. Cancelar a pergunta cria só as livres.
- **Observação de permissão (verificada):** hoje nenhum papel tem `agenda:recorrencia` sem `agenda:encaixar`, e o profissional não recebe recorrência. Por isso o teste de negação por encaixe não tem usuário real hoje: a defesa existe no código, e o teste de navegação cobre que quem não pode criar série não grava nada.
- **Verificação:**
  - `series-gate` S18: recepção encaixa a data fora da escala; o conflito fica de fora; a trilha registra o encaixe. **Controle negativo:** com o encaixe desligado no servidor, S18 cai.
  - S19: pedido de encaixe sem permissão de recorrência → 403, nada gravado.
  - S20: flag que não é booleano → 422.
  - E2E `series` (prévia e criação normais) e `agenda-bloqueio`, `agenda-inteligente` passam.
  - **Não coberto por navegador:** a pergunta de encaixe na tela. A base de teste não tem data fora da escala no fluxo de "Repetir". Fica como pendência de teste.
- **Não muda:** escala, conflitos, link público, cancelar e alterar, permissões existentes. Sem migration.

## D-077 — Agenda: card novo com ícones de situação do cliente (cards etapa 2; sem migration)
- **Pedido (Platform Owner, 2026-11-25):** "Faz a etapa 2 dos cards", conforme o protótipo aprovado em 25/11 (skill `agenda-cards`). Escolhas do dono: suave por padrão, situação no canto, concluído e pago acinzentado + chanfro, só os 7 ícones que já têm dado.
- **Servidor:** `GET /api/agenda?data=AAAA-MM-DD&marcadores=1` devolve em cada agendamento `marcadores` (códigos dos ícones, na ordem do card) e `pago`. Sem `marcadores=1`, ou sem `data`, a resposta não muda. Motor puro `MarcadoresAgendaEngine`. As leituras são por lista de ids, em lotes de 100: nada de uma consulta por card.
- **Fonte de cada ícone (conferida no código e nas migrations):**
  | Ícone | Fonte |
  |---|---|
  | Assinante / assinatura em atraso | `situacao()` das assinaturas do cliente HOJE (em dia; atrasada ou suspensa). Só para quem tem `assinatura:ver`: o profissional não recebe |
  | Primeira visita | Nenhum atendimento concluído/fechado nem comanda fechada em **dia anterior** |
  | Recorrente | `agendamentos.serie_id` (018) |
  | Pelo link | Evento `origem_link_publico` na trilha `agendamento_eventos` |
  | Veio da espera | Evento `criado` com `espera_baixada` (D-060) |
  | Faltas | `computeReguaFaltas` em `alerta` ou `exigir_sinal`, só com o que veio **antes** do horário do card |
- **Pago:** status `fechado`, ou `concluido` com o evento de status do checkout (`origem: 'checkout'`). Concluído à mão não é pago.
- **Limite conhecido:** a trilha de eventos é best-effort (AgendaEventosService). "Pelo link", "veio da espera" e "pago" podem **faltar** se o evento não foi gravado, nunca sobrar.
- **Tela:** cor do serviço sempre suave. O matiz vem da categoria conhecida; sem categoria conhecida, o matiz é estável pelo id do serviço. Densidade pela duração:
  - sempre aparecem horário, cliente, ícones e situação;
  - o serviço aparece a partir de 30 min;
  - o aviso (observações) aparece a partir de 45 min.

  A falta tem contorno tracejado e nome riscado. O concluído e pago fica acinzentado, com chanfro, "PAGO" e sem alça de arraste. Contraste do texto medido nos 12 matizes: pior caso 5,54:1 (escuro) e 7,16:1 (claro); AA exige 4,5:1.
- **Verificação:**
  - `marcadores-gate` M01–M08: valores calculados à mão, papéis, isolamento entre empresas e pago.
  - Controles negativos:
    - eventos sem filtro de empresa → M01, M03 e M04 caem;
    - faltas sem o corte "antes do horário" → M06 cai;
    - assinatura para todos os papéis → M03 cai;
    - pago sem exigir o evento do caixa → M08 cai.
  - E2E `agenda-cards` (390×844, CSP, claro e escuro). Controle negativo: sem a marca de pago, o E2E cai.
  - `test:offline` verde; E2E 48/48.
- **Não muda:** arraste (etapa 3), cores por serviço no cadastro (migration 028+, não autorizada), permissões, rotas de escrita. O seed de desenvolvimento passa a declarar `agendamento_eventos` (para o E2E plantar eventos).

## D-078 — Agenda: arrastar e soltar com prévia, desfazer e teclado (cards etapa 3; sem migration)
- **Pedido (Platform Owner, 2026-11-25):** "Reiniciar etapa 3", com as regras do protótipo aprovado (skill `agenda-cards`).
- **O que muda na agenda:**
  - **O card inteiro é a alça.**
    - Mouse: o arraste começa quando o ponteiro anda mais de 6 px com o botão apertado. Sem andar, é clique e abre o card.
    - Toque: segurar 0,3 s pega o card. Mexer o dedo antes disso é rolagem.
    - O soltar de um arraste não abre o card.
  - **Prévia no destino, antes de soltar:** "início–fim · profissional".
    - Verde: livre.
    - Vermelho: "Ocupado: <cliente>". Soltar ali **não muda nada**, e a tela diz por quem está ocupado. Isto substitui o diálogo "Encaixar mesmo assim" no arraste. A remarcação pelo menu continua como estava.
    - Âmbar: "Fora da escala". Soltar pede o encaixe, como no avulso. O servidor decide, e só quem tem a permissão de encaixe pode.
  - **Desfazer por 8 s:** depois de soltar, um aviso traz "Desfazer". Desfazer é outra remarcação no servidor, de volta ao horário e ao profissional de antes, com as mesmas checagens. Se o horário antigo foi tomado nesse meio-tempo, o servidor recusa e a tela mostra o erro.
  - **Teclado:** o card recebe foco (Tab).
    - Enter ou espaço abrem o card.
    - ↑/↓ movem um passo; ←/→ trocam de profissional no mesmo horário.
    - Depois de mover, o foco fica no card novo, e redesenhar a grade não tira o foco.
  - **Rolagem automática:** começa quando o dedo fica 0,4 s numa faixa de 32 px na borda de cima ou de baixo da grade. Assim é possível soltar no último horário visível sem a grade rolar.
  - Concluído, falta e pago não se arrastam e não se movem pelo teclado.
- **Passo:** continua 20 min (`SNAP_MIN`). O passo do salão (`empresas.slot_padrao`) está gravado, mas não chega à tela da agenda. Fica como pendência, para não ter grade de 20 com arraste de 30.
- **Verificação:**
  - E2E `agenda-arraste` (390×844, CSP): clique abre o card; prévia livre; grava; desfazer pelo servidor; ocupado não muda nada e diz quem ocupa; fora da escala em âmbar; teclado com foco; pago não se arrasta; rolagem na borda.
  - Controles negativos: com "Desfazer" sem chamar o servidor, o E2E cai; com o card pago arrastável, o E2E cai.
  - `agenda-confiavel` passa a ler o início da prévia em `.dh-ini`. A medição mostrou que o teste soltava a 9 px da borda: com a rolagem imediata, o horário mudava. Daí a espera de 0,4 s.
  - `test:offline` verde; E2E 49/49.
- **Não coberto por navegador:** o toque com segurar 0,3 s. O Playwright não simula bem o gesto, e o mouse cobre a mesma lógica de destino.
- **Não muda:** servidor, permissões, regras de conflito e de escala, a remarcação pelo menu. Sem migration.
## D-079 — Lista de horários do app pela grade por duração, sem exceção (substitui em parte a D-069; sem migration)
- **Relato (Platform Owner, 2026-11-25, com print):** "a lista de horários disponíveis não segue a regra absoluta". No print (Sandrinho, Corte masculino de 30 min), a lista mostrava `… 13:00 13:10 | 14:20 14:30 15:00 …`.
- **Diagnóstico (fato):** não era defeito de código. A D-069 tinha decidido que "a recepção conserva sua grade atual": a grade do salão a partir da abertura mais as duas bordas de cada janela livre.
  - Reproduzi o print exatamente no motor: expediente 09:00–19:30, ocupado 13:40–14:20, serviço de 30.
  - Pela grade por duração (a do link), o mesmo dia dá `… 13:00 | 14:20 14:50 15:20 …`.
  - O problema da regra antiga é o mesmo que a D-069 corrigiu no link: horários em sequência que se sobrepõem (14:20 e 14:30) e deixam sobras inúteis de 10 min.
- **Decisão do dono (pergunta com 3 opções):** "Grade por duração, sem exceção".
- **Regra nova:**
  - `GET /api/agenda/slots` (recepção, profissional e edição do card) usa `gradePorDuracao: true`, igual ao link: de cada janela livre, em passos da duração efetiva. A borda final só entra se cair na grade. A grade do salão + bordas não aparece mais em nenhuma lista.
  - A política de sugestão (D-054) continua marcando `sugerido` dentro dessa grade. "Ver todos" mostra a grade inteira.
  - **Não muda:** o horário digitado à mão continua aceito no `POST /api/agenda`, que revalida conflito, escala e regras. O atendimento com vários serviços (`/agenda/combinacoes`) já seguia a duração total (D-040).
- **Correção junto:** a régua de faltas escrevia "1 faltas seguidas". Agora escreve "1 falta seguida" (servidor e tela).
- **Verificação:**
  - Gates reescritos para a regra nova, com valores calculados à mão:
    - `onda-b` B06: buffer de 10 → `09:00, 10:40, 11:10, 11:40, 12:10`; as bordas 09:20 e 12:30 saem.
    - `agenda-politica` PE02: a borda 10:45 sai, 11:00 fica.
    - `agenda-politica` PE04b: a recepção é igual à grade do link.
    - `disponibilidade` D23: o horário liberado volta a partir de 14:30.
    - B07b: concordância de "1 falta seguida".
  - E2E `grade-link`: a recepção recebe `09:35, 10:20, 11:05, 11:50`.
  - **Controle negativo:** com `gradePorDuracao: false` na rota, B06, PE02 e PE04b caem. O D23 passa nas duas regras, porque 14:30 também era borda na regra antiga.
  - `test:offline` verde; E2E 48/48.
- **Custo aceito:** menos horários na lista. No print, 13:10 some, e a tarde passa a andar de 14:20 em 30 em 30. Um encaixe fora da grade só é feito digitando o horário.

## D-080 — Legenda dos ícones no card, estrela amarela, "$" do pago e agenda com 2 profissionais por vez (cards 4a; sem migration)
- **Pedido (Platform Owner, 2026-11-26):**
  - Depois do protótipo da etapa 4: legenda dos ícones dentro do modal do card, "como o Histórico" (o dono confirmou: o mesmo modal, com um campo a mais).
  - Estrela amarela para plano ativo e pago; "$" verde para pago no local.
  - "A agenda está apresentando quatro profissionais mas ficou muito apertado… manter com a visibilidade de apenas dois".
- **Legenda:**
  - Campo "Ícones deste card (N)" no modal, fechado por padrão, igual ao Histórico. Só aparece quando o card tem ícone.
  - Cada linha tem o ícone, o nome e o motivo.
  - "Ver todos os ícones" troca para a legenda completa (os 8 que existem hoje).
- **Ícones:**
  - Assinante em dia: fundo amarelo com estrela escura.
  - Em atraso ou suspensa: vermelha, sem mudança.
  - "$" verde (pago no local) entra quando `pago` é verdadeiro (comanda fechada pelo caixa, D-077), logo depois das estrelas. O texto "PAGO" saiu.
  - O card pago perde cor **só no fundo** (saturação 12%). Antes era `filter` no card inteiro, que apagaria o verde. Continua com o chanfro.
- **Agenda no celular (até 767 px):**
  - Com 3 ou mais profissionais, cada coluna ocupa metade da largura útil (fora a régua de 44 px). As outras ficam ao lado, com encaixe por coluna ao deslizar.
  - **Sem barra extra acima da grade.** A primeira versão tinha um indicador "‹ Ana e Bruno · 1–2 de 4 ›"; o dono testou e pediu para tirar ("acaba poluindo… o movimento rolar de lado é mais inteligente"). Ficou só o deslizar, com encaixe por coluna; os nomes no cabeçalho dizem quem está na tela.
  - No arraste, segurar perto da borda esquerda (depois da régua) ou direita rola para o lado, com a mesma espera de 0,4 s da rolagem vertical.
  - Com 1 ou 2 profissionais e em telas largas, nada muda.
  - **Substitui** a regra da D-055 "no celular cabem até 3 profissionais sem rolar de lado".
- **Verificação:**
  - E2E `agenda-colunas`: com 4 profissionais, a coluna mede 149 px de 298 úteis e 2 cabem na tela; não há barra extra; a grade desliza de lado com encaixe até o card da Davi; filtrando 2, a grade não rola de lado. **Controle negativo:** sem a classe de 2 colunas, as colunas voltam a 96 px e o teste cai.
  - E2E `agenda-cards`: "$" verde primeiro, sem `filter`, com recorte do canto; legenda fechada por padrão com os 2 ícones do card; "Ver todos" mostra 8 e esconde os do card. **Controle negativo:** sem a regra que esconde a lista completa, o teste cai. Esse defeito apareceu na captura de tela e foi corrigido antes de entregar.
  - `agenda-confiavel`: a asserção da D-055 passou a conferir 2 por vez, com o terceiro ao deslizar.
  - `test:offline` verde; E2E 50/50.
- **Não muda:** servidor, permissões, ícones bloqueados (estrela laranja até a V1.5; pago online até haver fornecedor).

## D-081 — Alças de cima e de baixo do card, etiqueta de horário e passo de 10 min por aparelho (cards 4b; sem migration)
- **Pedido (Platform Owner, 2026-11-26):**
  - "Segurar no topo do card e redimensiona. Segurar na parte inferior do card e redimensiona. Segurar no meio do card arrastar."
  - O horário do encaixe aparece enquanto arrasta e enquanto redimensiona.
  - Passo de 10 min no aparelho (decidido em 26/11).
- **Zonas do card:**
  - Faixa de cima (14 px) muda o **início com o fim parado**.
  - Faixa de baixo muda o **fim com o início parado**.
  - O meio arrasta.
  - Card com menos de 30 min só tem a faixa de baixo, para sobrar meio para pegar.
  - A faixa de cima substitui a barrinha só visual que existia desde a D-078.
- **Etiqueta única "09:40–11:00 (80 min)"** nos três gestos. No arraste ela fica presa ao card que acompanha o dedo, com o profissional e "ocupado" ou "fora da escala" quando for o caso. Nas alças fica acima ou abaixo do card.
- **Limites:**
  - O passo conta a partir do início e da duração originais, não do ponto onde o dedo pegou.
  - A alça de cima para no fim do atendimento anterior do mesmo profissional; a de baixo para no início do seguinte.
  - Duração mínima de 10 min.
  - **Esc** cancela arraste e redimensionamento sem gravar.
- **Servidor:** `PATCH /api/agenda/:id/status` (reagendado) aceita `novaDuracaoMin` (inteiro de 10 a 480).
  - Puxar o topo é uma remarcação com duração nova numa operação só. A 027 grava a duração do `jsonb`: sem migration.
  - O conflito e a escala são conferidos com a duração nova.
  - "Desfazer" volta horário e duração.
  - Sem o campo, a remarcação mantém a duração, como antes.
- **Passo:** escolha por aparelho em Agenda › (i), com as opções 5, 10, 15, 20 e 30. O padrão é 10. Fica guardado no navegador; sem armazenamento, vale 10.
  - Vale para o arraste, as alças e as setas do teclado.
  - A grade de toque dos horários livres continua de 20 min, para o alvo de toque não ficar pequeno; o card pode parar entre as linhas.
- **Verificação:**
  - `historico-gate` H-DUR:
    - 10:00/30 puxado para 09:40 grava 09:40/50;
    - 10:30 com 60 min sobre um atendimento às 11:00 dá `SCHEDULE_CONFLICT`, e nada muda;
    - 5, 481, "50" e 12,5 dão 422;
    - sem o campo, a duração é mantida.
    - **Controle negativo:** com a rota ignorando o campo, o H-DUR cai.
  - E2E `agenda-alcas` (390×844, CSP). Cobre:
    - alça de cima "09:40–11:00 (80 min)" gravando 09:40/80, e Desfazer voltando a 10:00/60;
    - limite no vizinho "09:30–11:00 (90 min)", e Esc sem mudar nada;
    - alça de baixo "10:00–11:10 (70 min)";
    - card de 20 min sem alça de cima;
    - etiqueta do arraste "10:10–11:20 (70 min) · Ana", e Esc;
    - passo 30 lembrado depois de recarregar, com ↑ movendo 30 min.
    - **Controles negativos:** sem enviar a duração nova, o E2E cai (grava 09:40/60); sem o limite do vizinho, cai ("09:00–11:00 (120 min)").
  - Ajustes em testes antigos:
    - `agenda-confiavel` pega o card logo abaixo da alça de cima. Medido: o ponto de soltar antigo caía na borda de 1 px da grade.
    - `agenda-arraste`: ↓ anda 10 min (09:10).
  - `test:offline` verde; E2E 51/51.
- **Não coberto por navegador:** o toque com o dedo nas alças. O Playwright não simula bem; o mouse cobre a mesma conta.

## D-082 — Comandas: histórico por período, com atalhos e calendário de dois toques (sem migration)
- **Pedido (Platform Owner, 2026-11-26):** "o filtro que hoje é com data única… um calendário inteligente, aonde você clica na primeira data e na última… e também botões de toque: hoje, esta semana, este mês, mês anterior, e o calendário dentro do personalizado. Vi algo parecido no sistema bancário para consulta de extratos." Protótipo aprovado no mesmo dia.
- **Tela (Comandas › Histórico de comandas):**
  - Atalhos de um toque: Hoje, Ontem, Esta semana (a partir de domingo, como a agenda), Este mês, Mês anterior e Personalizado.
  - Personalizado abre um calendário: o primeiro toque marca o início e o segundo o fim. O primeiro toque sozinho não consulta nada. Datas futuras ficam desligadas; o limite é de 92 dias, contados inclusive. Tocar duas vezes no mesmo dia consulta esse dia.
  - No topo, o resumo vindo do servidor: "3 comandas · 24/11 a 25/11 · Recebido R$ 130,00" e, se houver, "Estornado R$ X". Com mais de um dia, a lista fica agrupada por dia.
  - No histórico, o campo de data some; na fila "Atendimentos da agenda", ele continua, com um dia só.
  - Voltar de uma comanda mantém o período, sem consultar de novo.
- **Servidor:** `GET /api/comandas?inicio=&fim=`, além do `?data=`, que continua.
  - Erros de período devolvem 422: `INVALID_RANGE` para intervalo invertido, `RANGE_TOO_LONG` acima de 92 dias e `INVALID_DATE` para data inválida ou só `fim`.
  - Mesmo cálculo de saldo e estorno de antes. Ordem: data e hora, mais recentes primeiro.
  - Novo campo `resumo {comandas, recebidoCentavos, estornadoCentavos}`. O recebido é a soma do recebido nas vendas; o estornado, a soma dos reembolsos dos estornos dessas comandas.
- **Verificação:**
  - Gate `comandas-periodo` CP01–CP04:
    - novembro tem 3 comandas, recebido 16000 e estornado 2000;
    - `data` continua valendo;
    - os 422, com 92 dias aceito e 93 recusado;
    - profissional recebe 403 e quem não tem token recebe 401.
    - **Controles negativos:** sem o limite, o CP03 cai; sem o filtro de empresa no período, o CP01 cai.
  - E2E `comandas-periodo`:
    - atalhos visíveis e campo de data escondido; "Hoje" consulta `?data=`;
    - o primeiro toque não consulta; o segundo consulta `?inicio=&fim=`;
    - 3 comandas e "Recebido R$ 130,00" em 2 dias;
    - voltar sem nova consulta;
    - na fila da agenda, a data volta.
    - **Controle negativo:** consultando já no primeiro toque, o E2E cai.
  - `comandas-list-gate` (7/7) passou a injetar o módulo `periodo.js`. O `comandas-navegacao` usa "Ontem" e "Hoje" no lugar de digitar a data no histórico.
  - `test:offline` verde; E2E 52/52.
- **Não muda:** estorno, prazos, permissões (`comanda:historico`) e a fila da agenda.

## D-083 — Gestão organizada por intenção e "Como a agenda aparece" (zoom e passo por aparelho; sem migration)
- **Pedido (Platform Owner, 2026-11-26):** as ideias da 4d "podem ser um campo de configuração (ativar desativar) na aba gestão. E também reorganizar/combinar ou agrupar todas as configurações de forma mais intuitiva por intenção". Escolhas no mesmo dia, depois do protótipo (claude.ai/artifact/7C9vndSEoHvmRSsjSYAJie):
  - opções da agenda **por aparelho, agora**;
  - novas opções **ligadas por padrão**;
  - "Cliente chegou" como opção **do salão (caminho B)**, que precisa da migration 028 e **não entra aqui**.
- **Gestão em 8 grupos, pelo que a pessoa quer fazer:**
  - Como o salão funciona: Horários e escalas, Regras da agenda.
  - Como a agenda aparece (novo): Zoom e passo do arraste.
  - Clientes que agendam sozinhos: Agendamento online, Lista de espera.
  - Equipe: Profissionais, Equipe e acessos.
  - O que o salão vende: Serviços, Produtos, Planos de assinatura.
  - Clientes: Clientes, Assinantes.
  - Dinheiro: Formas de pagamento, Regras de comissão, Caixa, Metas e ganhos.
  - Primeiros passos: Assistente de configuração.
- **Não muda:** os nomes dos atalhos, os ids, quem vê cada atalho (mesmas permissões) e o que cada tela faz.
- **Busca:** cada atalho carrega o nome do grupo antigo e palavras do que faz. Por isso "financeiro", "pessoas e acessos", "buffer", "tolerância" e "zoom" continuam achando.
- **Como a agenda aparece (só neste aparelho, guardado no navegador):**
  - **Zoom da grade:** compacto 2, normal 3 (como antes) ou largo 4 px por minuto. Chave `hopeos.agenda.zoom`.
  - **Passo do arraste:** sai do (i) da agenda e vem para cá (D-081, mesma chave `hopeos.agenda.passo`). O (i) ganha o botão "Zoom e passo do arraste", que abre esta tela.
  - Todo papel vê, inclusive o profissional: é escolha do aparelho, não regra do salão.
- **Ainda não entra, de propósito:** as chaves de espaço livre, visita ligada, destaque de atraso e lado a lado. Cada uma entra **no PR da própria função**, já ligada por padrão. Uma chave que ainda não faz nada seria enganosa.
- **Achado no caminho:**
  - O aviso de atraso já existe para o salão (D-049): tolerância em Regras da agenda, 0 desliga. Hoje ele aparece só no modal do card.
  - "Cliente chegou" é o status `aguardando`.
  - O servidor já aceita `agendado → em_atendimento` direto.
  - O destaque de atraso no card dependerá de o salão usar "Cliente chegou". Por isso o caminho B (opção do salão, migration 028) precisa vir antes ou junto do destaque.
- **Verificação:**
  - E2E novo `gestao-aparencia`:
    - admin vê os 8 grupos na ordem;
    - "financeiro", "buffer" e "zoom" acham os atalhos certos;
    - card de 30 min tem 90 px no normal e 60 px no compacto, e continua compacto depois de recarregar;
    - o (i) leva à tela;
    - o profissional vê o grupo;
    - sem CSP nem 5xx.
    - **Controle negativo:** com compacto = 3 px, o E2E cai (90 px).
  - `gestao-navegacao` passou a conferir os grupos novos pelo título.
  - `agenda-alcas` passou a escolher o passo pelo caminho novo.

## D-084 — "Cliente chegou" como opção do salão (migration 028)
- **Pedido (Platform Owner, 2026-11-26):** "Chegou pode ser uma função ligada e desligada". Entre as opções (A por aparelho, B do salão, C sem migration), o dono escolheu **B** e aprovou a migration ("Migração aprovada") depois da proposta `agenda_usa_chegada`.
- **Migration 028 `agenda_usa_chegada`:** `empresas.agenda_usa_chegada boolean not null default true`. O padrão `true` mantém tudo como antes. Rollback em `supabase/rollback/028_down.sql`.
  - Gate `gate_028`: padrão `true`, `null` recusado, `false` grava, tabela sem acesso de `anon`/`authenticated`.
  - Suíte SQL completa verde, com o ciclo de rollback.
  - **Controles negativos:** padrão `false` derruba o bloco 1; coluna aceitando `null` derruba o bloco 2.
- **Servidor:** `PATCH /empresa` aceita `agendaUsaChegada`, só booleano, e só quem tem `empresa:configurar`. `GET /empresa` devolve o campo.
  - O servidor não bloqueia nenhum status: `agendado → em_atendimento` já era permitido, e `aguardando` continua aceito.
  - É uma escolha de processo do salão, não uma regra de segurança.
- **Tela:**
  - Gestão › Regras da agenda › "Marcar 'Cliente chegou'" (Sim/Não), que vale para toda a equipe.
  - Com "Não":
    - o card de um horário agendado ou confirmado oferece "Iniciar atendimento" no lugar de "Cliente chegou";
    - a tela Agora do profissional faz o mesmo;
    - o aviso de atraso não aparece, porque sem a chegada marcada todo cliente pareceria atrasado.
  - A escolha chega a quem abrir ou recarregar o app depois de salva.
- **Bug corrigido no caminho (REAL, desde a D-049):** `carregarRegras()` roda ao abrir o app, antes do login.
  - A falha era guardada como `{}` e a busca nunca se repetia. Recepção e profissional nunca recebiam as regras do salão.
  - O aviso de atraso usava sempre 15 min, e o prazo de cancelamento do salão, no aviso ao cancelar, usava sempre 2 h, mesmo com outro valor configurado.
  - Agora só a resposta que deu certo é guardada, e a busca se repete quando a agenda carrega.
- **Segundo bug corrigido (REAL, desde a D-049; achado pelo CI):** abrir Regras da agenda buscava `GET /empresa` com o formulário antigo ainda na tela. Se a pessoa mudasse um campo antes da resposta chegar, o redesenho trazia o valor salvo de volta e "Salvar" gravava o valor antigo, sem aviso.
  - Agora a tela mostra "Carregando as regras…" até a resposta chegar.
  - Reproduzido com a resposta atrasada de propósito: o teste antigo cai igual ao CI; com a correção da tela, ele passa.
- **Numeração:** a 028 estava prevista para consentimento e aniversário. Esses itens passam para a 029, ainda não autorizada.
- **Verificação:**
  - Gate `agenda-regras` R04b: `false` grava e o profissional lê; `"sim"`, `1`, `0`, `null` e `"false"` dão 422; recepção recebe 403.
    - **Controle negativo:** sem a checagem de tipo, R04b cai.
  - E2E novo `chegada-salao`:
    - admin desliga pela tela;
    - a tela Agora do profissional mostra "Iniciar atendimento";
    - o card da recepção mostra "Iniciar atendimento", sem "Cliente chegou" e sem "atrasado";
    - tocar grava `em_atendimento`;
    - religado, "Cliente chegou" e "atrasado" voltam.
    - **Controles negativos:** com o cache antigo de `{}`, 3 conferências caem; com a opção ignorada, 3 caem.
  - `test:offline` verde.

## D-085 — Atendimentos ao mesmo tempo lado a lado na agenda (sem migration)
- **Pedido (Platform Owner, 2026-11-27):** teste em produção, "dois cards no mesmo tempo ficaram parcialmente sobrepostos. O melhor é que eles fiquem lado a lado". Aprovado sem chave: ligado sempre, porque ninguém quer um card escondendo outro. Isso é uma exceção à regra da D-083, de uma chave para cada função.
- **Antes:** cada card ocupava a largura inteira da coluna. Dois atendimentos ao mesmo tempo, como um encaixe forçado ou um horário marcado pelo link, ficavam um sobre o outro.
- **Agora:** é a lógica de uma agenda de calendário.
  - Os cards que se cruzam na mesma coluna formam um grupo. Cada card vai para a primeira faixa livre do grupo, e a largura é dividida pelo número de faixas.
  - Um card que não cruza com ninguém continua com a largura inteira.
  - O cruzamento usa o horário real: dois atendimentos seguidos, como 11:00–11:10 e 11:10, não ficam lado a lado.
  - **Card dividido:** o horário fica na primeira linha e o nome embaixo, em até 2 linhas.
  - **Com 3 ou mais ao mesmo tempo:** o card mostra o horário e as iniciais. O nome inteiro continua no rótulo de acessibilidade e aparece ao tocar.
- **Não muda:** arrastar, as alças de cima e de baixo, o teclado, o aviso ⚠ de conflito e as 2 colunas por vez no celular. O alvo do arraste é calculado pela coluna e pela altura, não pela largura do card.
- **Verificação:**
  - E2E novo `agenda-lado-a-lado`, em tela de 390×844:
    - um card sozinho fica com a largura inteira;
    - dois ao mesmo tempo ficam com metade cada, sem se cobrir;
    - um card das 10:40 reusa a faixa que ficou livre;
    - dois seguidos ficam com a largura inteira;
    - três ao mesmo tempo ficam com um terço cada e mostram as iniciais;
    - arrastar um card de metade grava o horário novo, e lá ele volta à largura inteira;
    - sem violação de CSP e sem 5xx.
  - **Controle negativo:** com todas as faixas iguais a 1, ou seja, como era antes, 6 conferências caem.

## D-086 — Segurar e arrastar no espaço vazio para escolher o trecho (sem migration)
- **Pedido (Platform Owner, 2026-11-27):** "ao clicar e segurar no espaço vazio e arrastar, escolhe o horário do agendamento de variável usando a mesma dinâmica inteligente do arrastar card". O dono aprovou as quatro recomendações:
  1. lado a lado sem chave (D-085);
  2. o agendamento usa a duração escolhida, com botão para trocar pela do serviço;
  3. o trecho para no próximo atendimento;
  4. o mesmo gesto também bloqueia.
- **Gesto:**
  - No celular, segurar 0,4 s no vazio. O card continua com 0,3 s, e mexer o dedo antes disso é rolagem.
  - No computador, apertar e mover mais de 6 px.
  - O toque curto continua igual: abre "Agendar ou Bloquear" naquele horário.
  - Só aparece para quem pode criar agendamento (`agenda:criar`).
- **Enquanto arrasta:**
  - o trecho cresce do passo tocado até o dedo, para baixo ou para cima, no passo do aparelho;
  - a etiqueta mostra "09:20–10:00 (40 min) · Ana", no mesmo formato da D-081;
  - o trecho fica na coluna onde começou;
  - para no próximo atendimento ou bloqueio e, para cima, no fim do anterior;
  - mínimo de um passo, máximo de 8 h;
  - fora da escala, a seleção fica laranja com "fora da escala", mas o gesto continua;
  - a rolagem automática na borda funciona igual (0,4 s na faixa);
  - Esc cancela.
- **Ao soltar:** abre a escolha de sempre, com o trecho no título.
  - **Agendar:** o formulário vem com profissional, dia e início. A prévia diz "Duração: 40 min, escolhida na agenda" e oferece o botão "Usar a do serviço (N min)". A gravação envia `duracaoMin`, que o servidor já aceitava (`resolveDuracaoMin`). Com vários serviços ou repetição, vale a duração de cada serviço, como antes.
  - **Bloquear:** a opção "O trecho escolhido (até HH:MM)" vem primeiro e já marcada.
- **Verificação:**
  - E2E novo `agenda-arrastar-vazio`, com mouse e tela de 390×844:
    - etiqueta "09:20–10:00 (40 min) · Ana", trecho no título da escolha e formulário com 09:20 e a duração escolhida;
    - agendamento gravado às 09:20 com 40 min, embora o serviço tenha 45;
    - parada no cliente das 11:00, e Esc cancela sem abrir nada;
    - para cima, parada no fim do horário anterior, e bloqueio gravado 10:00–10:50;
    - o toque curto continua sem trecho;
    - sem violação de CSP e sem 5xx.
  - **Controles negativos:**
    - sem o limite dos vizinhos, 4 verificações falham;
    - sem enviar `duracaoMin`, o agendamento grava 45 min e 3 verificações falham.
- **Não coberto por teste automático:** o toque segurado no celular, que usa o mesmo código com espera de 0,4 s. Como na D-078 e na D-081, a conferência é no aparelho.

## D-087 — A agenda pergunta antes de recusar: encaixe e fora do horário (sem migration)
- **Pedido (Platform Owner, 2026-11-27):** "Arrastei um card do Gustavo para a agenda do Alex e tentei sobrepor/encaixar, mas foi negado. Faltou a opção de perguntar. Verifique esta e outras negativas."
- **Causa (REAL):** ao soltar um card num horário ocupado, `moverCard` mostrava só "Horário ocupado por X. Nada mudou." e parava. O servidor já aceitava o encaixe na remarcação (`permitirConflito`, com a permissão `agenda:encaixar`); faltava a tela perguntar.
- **Varredura das negativas da agenda:**

| # | Onde | Antes | Agora |
|---|---|---|---|
| 1 | Arrastar ou mover pelo teclado para horário ocupado | Só avisava "Nada mudou" | Pergunta "Encaixar mesmo assim?". Quem não tem a permissão vê o motivo |
| 2 | Remarcação recusada pelo servidor por horário ocupado (tela desatualizada, outro aparelho marcou antes) | Erro | Pergunta e grava com `permitirConflito` |
| 3 | Agendamento novo recusado pelo servidor pelo mesmo motivo | Erro | Pergunta e grava com `permitirConflito` |
| 4 | Esticar o card pela alça de baixo além da escala | Erro, e o card voltava | Pergunta "Alterar mesmo assim?" e grava com `foraDaDisponibilidade` |
| 5 | Mudar a duração pelo modal do card além da escala | Erro | Pergunta, como a remarcação |
| 6 | Diálogo de conflito do formulário | Oferecia "Encaixar" a quem não tem a permissão (o servidor recusava com 403) | O botão só aparece para quem pode encaixar |

- **Já perguntavam (conferido no código):**
  - modal do card ao mudar dia, hora, profissional ou serviço (fora do horário, regras da agenda e horário ocupado);
  - formulário novo, nos casos de fora do horário e regras;
  - remarcação pelo arraste, nos casos de fora do horário e regras.
- **Recusas mantidas de propósito:**
  - o profissional sem a agenda de todos não move um card para outro profissional (`assertOwn`, 403);
  - não dá para bloquear por cima de um cliente: a tela diz qual horário está no caminho;
  - a seleção no vazio (D-086) e a alça de cima (D-081) param no vizinho, como aprovado;
  - a série recorrente pula os horários ocupados e lista quais foram pulados.
- **Não verificado nesta rodada:** a escolha de combinações do atendimento com vários serviços e a baixa da lista de espera.
- **Texto:** a pergunta usa o verbo de cada caso (Agendar, Remarcar, Alterar) e diz que os dois atendimentos ficam lado a lado (D-085) e que o encaixe fica no histórico.
- **Verificação:**
  - `agenda-arraste`, passo 3: soltar no ocupado pergunta e diz quem ocupa; Cancelar não muda nada; Encaixar grava ao lado; Desfazer volta ao horário anterior.
  - E2E novo `encaixe-perguntar`:
    - a tela desatualizada recebe a recusa do servidor, pergunta e grava (no arraste e ao criar);
    - esticar além da escala pergunta; Cancelar mantém 30 min; "Alterar mesmo assim" grava 60 min.
  - **Controle negativo:** com o comportamento antigo de volta, falham as duas suítes, `agenda-arraste` e `encaixe-perguntar`.
- **Teste do Painel corrigido no caminho (REAL, falhava também na `main`):** `ocupacao-realizada` procurava "Sem escala para calcular" em qualquer valor do widget. Numa sexta-feira, a "Ocupação prevista" (o resto da semana, com o sábado sem escala no seed) também mostra esse texto, e o teste achava dois. Agora ele confere a linha da "Ocupação realizada". O defeito era do teste, não da tela.

## D-088 — Um jeito só de escolher datas: seletor de período reutilizável; Estornos é o primeiro (sem migration)
- **Pedido (Platform Owner, 2026-11-27):** padronizar outros campos com o calendário da aba Comandas (D-082).
  - O dono aprovou 7 campos, o limite de 92 dias e o protótipo (claude.ai/artifact/DTwdv8wGzmVxuXFbaJ64gS).
  - Ordem aprovada:
    1. Componente e Estornos;
    2. Caixa;
    3. Escala em lote, folga/bloqueio e Lembretes;
    4. Ganhos e Assinantes, com escolha de mês.
- **Achados que mudaram a lista (REAL, no código):**
  - **Caixa:** o dia escolhido também é o dia que se fecha (`POST /caixa/fechamentos`). Um período só pode ser consulta.
  - **Ganhos:** o mês vai como `referenciaMes` no pagamento de comissão. Por isso Ganhos e Assinantes continuam por mês.
  - **"Início" de Assinantes:** é a data de uma assinatura nova, não um filtro. Saiu da lista.
- **Componente (`js/ui/periodo.js`):**
  - `criarSeletorPeriodo(raiz, { tipo, hoje, aoMudar })` monta os atalhos, o resumo ("25/11 a 26/11 · 2 dias") e o calendário de dois toques.
  - O primeiro toque espera o segundo e só então consulta.
  - Acima de 92 dias, o período é cortado em 92.
  - `tipo: 'passado'` usa os atalhos da D-082 e não aceita datas depois de hoje.
  - `tipo: 'futuro'`:
    - atalhos: Hoje, Amanhã, Esta semana (até sábado), Próxima semana (domingo a sábado), Resto do mês, Próximo mês;
    - aceita de hoje a 92 dias para frente;
    - é para a escala e a folga, nos próximos PRs.
  - `htmlCalendario` ganhou `min`/`max`. Sem eles, vale o de antes: nada depois de hoje.
  - A aba Comandas não mudou: continua com o código da D-082. Passar ela para o componente fica para depois, com teste próprio.
- **Estornos (Painel › "Comandas e estorno"):**
  - o campo de data saiu e o seletor de período entrou;
  - um dia consulta `?data=`, mais de um dia consulta `?inicio=&fim=`;
  - com vários dias, cada comanda mostra a data na frente;
  - o servidor não mudou, porque `GET /comandas` já aceita período desde a D-082;
  - o prazo de estorno, de 30 dias, continua no servidor: comandas mais antigas aparecem sem o botão "Estornar".
- **Verificação:**
  - Gate novo `periodo-seletor`, com 5 testes:
    - atalhos para trás iguais aos da D-082;
    - atalhos para frente, incluindo a virada de ano;
    - limites do calendário;
    - o seletor: começa sem consultar, o primeiro toque espera, a consulta sai em ordem e o período é cortado em 92 dias;
    - o seletor para frente desliga ontem.
  - E2E novo `estorno-periodo`:
    - mostra os atalhos e tira o campo antigo;
    - "Hoje" consulta `?data=`, e "Ontem" também;
    - o primeiro toque não consulta e o segundo consulta `?inicio=&fim=`;
    - aparecem 2 comandas, com a data na frente de cada uma, e o resumo "· 2 dias";
    - amanhã fica desligado.
  - O E2E `estorno` continua verde.
  - **Controle negativo:** se o primeiro toque consultar, o gate (P04) e o E2E caem.

### D-088, parte 2 — Caixa por período (consulta), fechamento continua de um dia
- **Tela (Painel › Fechamento de caixa):**
  - o campo "Dia" virou o seletor de período (passado);
  - **um dia:** tudo como antes. Mostra fundo de troco, dinheiro contado, "Conferir" e "Fechar caixa do dia", e consulta `GET /caixa/fechamento?data=`;
  - **mais de um dia:** só consulta. Aparece o aviso "Período de N dias: só consulta. Para conferir a gaveta e fechar o caixa, escolha um dia", e fundo, contado e "Fechar" somem;
  - no período aparecem:
    - os totais (comandas, bruto, taxas, líquido, estornos, saldo, sangrias e suprimentos);
    - o total por forma de pagamento;
    - o dia a dia, com a situação de cada dia: fechado e confere, fechado com diferença, fechado mas mudou depois, ou sem fechar;
    - o resumo de pendências ("1 dia com venda sem fechar").
  - a sangria e o suprimento continuam sendo de hoje.
- **Servidor:** rota nova `GET /caixa/periodo?inicio=&fim=`.
  - Permissão `caixa:conferir`. É só leitura e não grava nada.
  - Valida as datas como a D-082: `INVALID_DATE`, `INVALID_RANGE` e `RANGE_TOO_LONG`, com limite de 92 dias.
  - Busca o período de uma vez, em 6 consultas mais os pagamentos em lotes de 100. Antes, seriam cerca de 5 consultas por dia.
  - Calcula cada dia pela mesma conta do fechamento do dia, na função pura nova `resumoCaixaPeriodo` (`CaixaEngine`).
  - O fechamento vale pelo mais recente do dia. Ele fica "desatualizado" quando houve movimento depois, pela mesma regra de `GET /caixa/fechamento`.
  - Dias sem movimento não entram na lista.
  - `GET /caixa/fechamento` e `POST /caixa/fechamentos` não mudaram.
- **Verificação:**
  - Gate novo `caixa-periodo`, com 6 testes:
    - totais conferidos à mão: bruto 18000, taxa 300, estorno −2000, saldo 16000, por forma de pagamento; a outra empresa e os dias fora do período não entram;
    - dia a dia: fechado e confere, sem fechar, e dia sem movimento fora da lista;
    - cada dia bate com `GET /caixa/fechamento` do mesmo dia;
    - "desatualizado" no motor, e o refechamento limpa a marca;
    - as respostas 422;
    - recepção lê, profissional recebe 403, sem token recebe 401.
    - **Controles negativos:** sem o filtro de empresa, o CX01 e o CX03 caem; sem o limite de 92 dias, o CX05 cai.
  - E2E novo `caixa-periodo`, com o checkout real:
    - "Hoje" usa `?data=`, e não o período;
    - de ontem a hoje usa `/caixa/periodo`, mostra o aviso, esconde fundo, contado e "Fechar", mostra 2 comandas e R$ 120,00, com hoje "sem fechar";
    - voltando a "Hoje", "Fechar" grava o dia de hoje;
    - no período, hoje passa a aparecer "fechado".
    - **Controle negativo:** se "Fechar" não sumir no período, o E2E cai.
  - `caixa.e2e` passou a ler o dia pelo seletor (começa em Hoje).
- **Achado no caminho:** o checkout recusa preço enviado pela tela (`FRONTEND_FINANCIAL_INPUT_FORBIDDEN`). Isso confirma que o servidor é a fonte do preço; o E2E usa o preço do serviço.

### D-088, parte 3 — Escala em lote, data especial (folga e bloqueio) e Lembretes
- **Data especial e Escala em lote:** os campos De/Até deram lugar ao seletor para frente.
  - Atalhos: Hoje, Amanhã, Esta semana (até sábado), Próxima semana (domingo a sábado), Resto do mês, Próximo mês e Personalizado.
  - Aceita de hoje a 92 dias para frente; ontem fica desligado.
  - O seletor preenche campos ocultos, que o envio já usava. Por isso o envio ao servidor não mudou.
  - Tocar num dia do calendário do mês continua abrindo a data especial naquele dia (`definirPeriodo`).
  - No lote, mudar o período invalida a prévia: o botão "Aplicar" desliga e a prévia some, como acontece ao mudar qualquer outro campo.
- **Lembretes:** um dia só (`tipo: 'dia'`), com Hoje, Amanhã e Personalizado. No Personalizado, um toque já escolhe o dia, num intervalo de 30 dias para trás e 30 para frente. Abre em Amanhã, como antes.
- **Componente:** `criarSeletorPeriodo` ganhou:
  - `tipo: 'dia'`;
  - `inicial`, para começar num atalho escolhido;
  - `definirPeriodo`, que marca o atalho com o mesmo intervalo ou o Personalizado, sem consultar.
  - `htmlCalendario` ganhou `umDia`, que mostra a dica "Toque no dia.".
- **Verificação:**
  - Gate `periodo-seletor` subiu para 7 testes:
    - P06: modo dia, começando em Amanhã; um toque escolhe; 28/10 aceito e 27/10 desligado;
    - P07: `definirPeriodo` marca Amanhã ou o Personalizado, sem chamar `aoMudar`.
  - E2E novo `periodo-escala`:
    - atalhos para frente, ontem desligado, e "Próxima semana" preenche domingo a sábado;
    - no lote, a prévia habilita "Aplicar", e mudar o período desliga o botão e limpa a prévia;
    - Lembretes abre em Amanhã, e um toque consulta aquele dia.
  - **Controle negativo:** sem invalidar a prévia, o E2E cai.
  - `escalas.e2e` e `lembretes.e2e` passaram a escolher as datas pelo seletor; `agenda-mes` e `agenda-bloqueio` continuam verdes.
- **Achado no caminho:** um objeto com uma vírgula faltando passou no `node --check` e só quebrou ao carregar o app (o E2E pegou). A checagem de sintaxe passou a importar o módulo.

### D-088, parte 4 — Ganhos e Assinantes: escolha de mês (fecha a padronização de datas)
- **Por que mês, e não período:** a meta é mensal. Além disso, o mês de Ganhos vai como `referenciaMes` no pagamento de comissão.
- **Componente:** `criarSeletorMes(raiz, { hoje, aoMudar, inicial })` em `periodo.js`.
  - Atalhos: "Este mês", "Mês anterior" e "Escolher mês". Este último abre a grade do ano, com navegação entre anos; um toque escolhe e a grade fecha.
  - Meses depois do atual ficam desligados.
  - Um mês fora dos atalhos marca "Escolher mês".
  - `definirMes` muda o mês sem consultar.
- **Ganhos (Metas e ganhos):**
  - o campo de mês do navegador foi trocado pelo seletor;
  - o mês vai para o campo oculto `ganhosMes`, que a consulta, o ranking, o desempenho e o pagamento de comissão já usavam, e dispara o mesmo `change`;
  - o servidor não mudou.
- **Assinantes, "Resumo do mês":** usa o mesmo seletor. A tela é redesenhada por inteiro, então o seletor é montado de novo a cada desenho, já no mês escolhido.
- **Com isto, os 7 campos aprovados estão no mesmo componente:** Estornos, Caixa, Escala em lote, Data especial, Lembretes, Ganhos e Assinantes.
- **Verificação:**
  - Gate `periodo-seletor`, P08:
    - atalhos, grade, mês futuro desligado e navegação de ano;
    - mês fora dos atalhos e grade que fecha;
    - `definirMes` sem consulta, e `inicial`.
  - E2E novo `periodo-mes`:
    - Ganhos abre no mês atual;
    - "Mês anterior" muda o campo do pagamento e a consulta;
    - na grade, o mês seguinte fica desligado, e tocar num mês consulta aquele mês;
    - em Assinantes, "Mês anterior" consulta `/assinaturas/relatorio?mes=` e continua marcado depois de redesenhar.
  - **Controle negativo:** sem `inicial`, Assinantes volta para "Este mês" ao redesenhar, e o E2E cai.
  - `metas`, `ganhos`, `assinantes` e `finops` continuam verdes.

## D-090 — "Precisa de você" único e Oportunidades de hoje, parte 1: motor e rota (sem migration)
- **Origem:** plano do Painel por intenção, aprovado pelo Platform Owner em 29/11 ("Aprovado todas as recomendações"). Esta parte é só o servidor; **a unificação do "Precisa de você" na tela vem depois da D-089** (esqueleto bento), e a tela de Oportunidades também.
- **Motor puro** `backend/src/engines/insights/oportunidades.js`, `computeOportunidadesHoje`. Duas listas:
  - **(a) `recompra`:** cliente com agendamento hoje (fora cancelado, falta e reagendado; com vários, vale o mais cedo) cujo produto comprado antes está vencido.
    - Compra = item de produto de comanda fechada. Várias compras no mesmo dia valem uma. **Item estornado por inteiro não conta** (estorno parcial deixa a compra de pé).
    - Intervalo: mediana dos intervalos de compra do próprio cliente (precisa de 2 compras). Senão, o do salão: mediana, entre os clientes com 2 ou mais compras do produto, do intervalo de cada um (um voto por cliente), com pelo menos 3 clientes. Sem nenhum dos dois, o produto não entra ("sem base, sem número").
    - Vencido quando os dias desde a última compra são maiores ou iguais ao intervalo (já arredondado, o mesmo número da tela). Produto inativo ou fora do catálogo não entra.
    - Cada entrada: cliente, horário de hoje, profissional, produto, dias desde a última compra, intervalo e `origemIntervalo` (`cliente` ou `salao`). Ordem: horário de hoje.
  - **(b) `semHorario`:** os atrasados de `quemChamar` que não têm agendamento de hoje em diante (cancelado, falta e reagendado não valem como horário; um atendimento de hoje já concluído vale, porque o cliente acabou de vir). Mantém a ordem atual de `quemChamar`, no máximo 20. O cálculo é o de `loadRetentionInsights`, que ganhou o parâmetro `limiteQuemChamar` (padrão 20, então a rota de retenção não muda); a rota pede 100 e corta em 20 depois de tirar quem já tem horário.
- **Rota** `GET /api/insights/oportunidades`, `painel:operacional` (a mesma de quem vê "Precisa de você", inclusive a recepção). `empresa_id` só de `req.auth`.
  - **Valores só com `painel:financeiro`:** preço atual do produto (`precoAtualCentavos`), `somaEstimadaCentavos` com `estimativa: true`, e `valor180dCentavos`/`prioridade` do cliente. Sem a permissão, o servidor nem lê a coluna de preço.
  - **WhatsApp só com `clientes:contato`**, para a tela montar o link `wa.me`. Sem a permissão, nem a coluna é lida.
- **Leitura:** comandas dos últimos **365 dias** (documentado em `JANELA_OPORTUNIDADES_DIAS`), itens só de produto e as colunas do cruzamento nos estornos. Compra mais antiga que a janela não entra no intervalo.
- **Gate** `backend/tests/oportunidades-gate.test.js` (9 testes; em `test:offline` e `test:gate`), números calculados à mão no cabeçalho:
  - cliente sem agendamento hoje, compra recente, agendamento cancelado e compra estornada não entram em (a); estorno parcial mantém a compra; estorno total tira a base do intervalo próprio;
  - o intervalo do salão vale para quem tem 1 compra; com 2 clientes na base, não vale; sem base o produto não entra; produto inativo não entra;
  - (b) exclui quem tem horário futuro e quem tem horário hoje; cancelado não conta como horário;
  - sem `financeiro` não há preço, soma, valor nem prioridade; sem `contato` não há WhatsApp;
  - rota: recepção 200 sem valores e com WhatsApp, admin e gestor com valores, sem token 401, profissional 403, `empresa_id` da query ignorado e outro salão não aparece.
  - **Controles negativos** (cada um revertido depois): sem a exclusão de estornos, 4 testes caem (O01 a O04); sem a exclusão de quem tem horário, caem O05 e O07; sem o filtro de status do agendamento de hoje, caem O01 e O04.
- **Limites:** não há papel que tenha `painel:operacional` e não tenha `clientes:contato` hoje (permissão individual só acrescenta); o caso "sem contato" fica provado no motor, não na rota. Produção tem 1 empresa e 8 clientes: a lista pode vir vazia, e isso é a resposta certa (D-065).
## D-091 — Gráficos nos cards, parte 1: composição da receita e alvo do ticket
- **Origem:** painel por intenção aprovado pelo Platform Owner em 29/11 ("Aprovado todas as recomendações"). Esta é a parte de dados da D-091; **a tela (barra segmentada e lista ticket × alvo) vem depois da D-089** (esqueleto bento). Sem migration, sem SQL, sem mudança de tela.
- **Rota nova:** `GET /api/cockpit/composicao?mes=AAAA-MM` (`painel:financeiro`; padrão: mês atual em São Paulo; mês inválido ou futuro = 422 `INVALID_MONTH`). Só leitura. O tenant vem de `req.auth`; `empresa_id` de query é ignorado. Lê só as colunas que o motor usa, dos dois meses (o do pedido e o anterior).
- **Motor puro:** `backend/src/engines/insights/composicaoReceita.js` (`computeComposicaoReceita`). Reaproveita `computeDesempenho` (gamificacao.js), `unidadesDeComissao` (AssinaturaComissaoEngine) e `financeiroDoIntervalo` (metricasPeriodo, D-071). Não existe segunda definição de receita.
- **Definições (em centavos):**
  - `assinatura`: líquido das **cobranças de assinatura pagas no mês** (`pago_em` dentro do mês), a mensalidade menos a taxa da forma de pagamento. É a unidade e o líquido da comissão de assinatura (D-044/D-045). Conta **por cobrança paga, não por competência**: um plano anual pago em março entra todo em março.
  - `avulso`: serviços das comandas fechadas do mês menos os estornos do mês (estorno no mês DO estorno, D-013). Inclui o que foi cobrado fora da regra do plano; uso coberto sai com valor 0.
  - `produtos`: idem, para os itens de produto.
  - `total` = assinatura + avulso + produtos.
- **Bate com a receita do Cockpit? Não por construção, e a diferença é explicada, não escondida.** A receita do Cockpit é só de comandas. A assinatura entra aqui pela cobrança, nunca pela comanda. Logo `total = receita do Cockpit + assinatura + diferença`, e a diferença (avulso + produtos somados dos itens contra o cabeçalho da comanda) é zero num banco íntegro. O campo `salao.conciliacaoCockpit` devolve os dois lados e a diferença. Ressalva: o líquido da assinatura desconta a taxa da forma de pagamento; avulso e produtos são o valor do item (a taxa da maquininha da comanda não é descontada, como no Cockpit). `assinaturaBrutaCentavos` e `assinaturaTaxaCentavos` mostram a conta.
- **Por profissional:** `assinaturaAtribuida` é o líquido de cada ciclo pago no mês dividido pelos usos cobertos não estornados de cada profissional no ciclo (mesma divisão da comissão, sem sobra de centavo). Ciclo pago sem uso: ninguém recebe, e a parte fica no salão (`salao.naoAtribuidoCentavos`, que também inclui produto sem vendedor e profissional inativo). `avulso`, `produtos`, `comandas` e `ticketMedio` são os do ranking (`gamificacao.js`); o ticket **não** inclui a assinatura. `total` = assinatura atribuída + avulso + produtos. Enquanto o ciclo está aberto, a divisão do mês corrente é provisória (novos usos mudam a parte de cada um).
- **Alvo do ticket:** média do `ticketMedio` dos 5 profissionais de maior `total` no **mês anterior**, só entre quem teve pelo menos 1 comanda. Com menos de 5, usa todos que tiveram; com menos de 2, `alvo.centavos` é `null` e `alvo.motivo` explica ("sem base suficiente", D-065). `alvo.baseMes` e `alvo.n` sempre vêm. Faixas por profissional: `abaixo` (< 85% do alvo), `perto` (85% a < 100%), `no_alvo` (>= 100%), `sem_dado` (sem comanda no mês, ou sem alvo). As comparações são em inteiros, sem arredondar antes. A lista ordenada com a linha do alvo substitui o radar polar (Red Team do plano).
- **Limites conhecidos:** a rota lê todos os usos cobertos e as cobranças pagas da empresa (colunas mínimas), porque o uso de um ciclo anual pode ser de meses antes; com a escala de hoje (1 empresa) é barato, e a D-093 mede.
- **Verificação:** gate `composicao-receita` (16 testes, em `test:offline` e `test:gate`), números calculados à mão no cabeçalho do arquivo. Controle negativo: com o alvo calculado sobre o mês atual, 7 testes caem (R07 a R13); com o limite de 85% deslocado, R10 cai; com o estorno de produto indo para o avulso, R01 e R02 caem.
## D-094 — Ritmo do dia (pace), parte 1: motor e rota
**Data:** 2026-11-29 · **Autorização:** Platform Owner ("Aprovado todas as recomendações", plano D-089 a D-095). **Sem migration, sem SQL, sem tela.** A tela (cards Dinheiro e Caixa) vem depois da D-089.

- **O que entrega:** `computeRitmoDia` (`backend/src/engines/insights/ritmoDia.js`, função pura) e `GET /api/cockpit/ritmo?data=AAAA-MM-DD` (`authorize('painel:financeiro')`; padrão: hoje no fuso do salão; `data` inválida = 422 `INVALID_DATE`; tenant só de `req.auth`). Só leitura.
- **Meta do dia derivada.** Meta do mês = soma das metas `faturamento` + `produtos` do mês, a mesma definição do Cockpit (sem segunda verdade, D-071). `metaDia = ceil(máx(0, meta − realizado até ontem) ÷ diasRestantes)`.
- **Realizado = comandas fechadas menos estornos** (estorno no dia do estorno, D-013). Salão: `financeiroDoIntervalo` (a mesma conta do Cockpit). Profissional: itens (serviço e produto) das comandas fechadas menos os itens estornados dele; a soma dos profissionais fecha com o salão (R03). Venda sem profissional só entra no salão.
- **Dias de trabalho restantes (hoje incluído).** Profissional: a escala dele (`periodosDoDia`: semanal, folga, ausência, fechamento da unidade). Salão: o dia em que ao menos um profissional ativo trabalha. Sem escala própria (não publicada, ou sem horário no cadastro), vale o expediente da unidade e a `nota` diz isso (`fonteDias: 'expediente'`). Hoje conta se for dia de trabalho ou se já houver venda ou agenda hoje. Sem dia restante: meta do dia 0 e nota.
- **"Já na agenda".** Preço dos agendamentos de hoje com status agendado, confirmado, aguardando ou em atendimento, que ainda não começaram (horário ≥ agora) ou cujo cliente já está aqui (aguardando, em atendimento), e sem comanda fechada vinculada (vínculo do recibo ou id estável do checkout): o dinheiro dela já está em "feito hoje". Cancelado, falta, reagendado, concluído, fechado e horário que passou ficam de fora; comanda aberta não retira o agendamento. Preço: catálogo resolvido como no checkout (override do profissional > serviço); sem serviço, o valor gravado no agendamento. Dia passado: nada na agenda; dia futuro: tudo o que não foi cancelado.
- **Falta** = máx(0, metaDia − feitoHoje − jaNaAgenda). **Clientes restantes** = clientes distintos dos agendamentos contados. **Falta por cliente** = ceil(falta ÷ clientes); `null` sem cliente restante. Tudo com `estimativa: true`.
- **Sem meta:** `salao.meta: null`, `motivo: 'Cadastre a meta do mês'`, nenhum número de meta; profissional sem meta fica fora de `profissionais`. Último dia do mês e mês já batido: falta 0, sem divisão por zero.
- **Resposta:** `{ data, mes, estimativa: true, salao: { meta: {metaMesCentavos, realizadoAteOntemCentavos, diasRestantes, metaDiaCentavos, feitoHojeCentavos, jaNaAgendaCentavos, faltaCentavos, clientesRestantesHoje, faltaPorClienteCentavos|null, estimativa} | null, motivo, nota, fonteDias }, profissionais: [{ profissionalId, nome, meta, motivo, nota, fonteDias }] }`.
- **Leitura enxuta:** só o mês até a data (colunas pedidas), a agenda do dia, as metas do mês e, só se houver profissional com meta, os itens das comandas do mês. Métrica registrada em `docs/METRICAS_DASHBOARD.md`.
- **Verificação:** gate `ritmo-dia` (`npm run test:ritmo-dia`, em `test:offline` e `test:gate`), 14 testes com números calculados à mão: meta e realizado, arredondamento para cima, cancelado e falta fora da agenda, comanda fechada não conta duas vezes, estorno reduz o realizado, sem meta, fim do mês, mês batido, profissional sem meta fora da lista, escala × expediente, RBAC (recepção e profissional 403, sem token 401), tenant e `data` inválida.
  - **Controle negativo:** com cancelado e falta incluídos na agenda, R01, R02 e R04 caem; sem a exclusão por vínculo do recibo, R01, R02 e R05 caem; sem a exclusão por id estável, R05 cai; sem o estorno do profissional, R02, R03 e R06 caem; com `floor` no lugar de `ceil`, R02 cai.
- **Fica de fora:** tela (D-089), seletor de período (D-092), meta do dia por turno, e "pedir por cliente" como meta contratada (é estimativa).

## D-095 — Ganhos do profissional por linha, com variação e evolução (sem migration)
- **Pedido (Platform Owner, 2026-11-29, "Aprovado todas as recomendações"; plano em D-089 a D-095):** a tela Ganhos mostra o total do mês e cada linha com variação contra o mês anterior, os últimos 3 meses e as etapas "Em aberto → Pago".
- **Achados (REAL, no código):**
  - `computeGanhos` já separava assinatura liberada e prevista, gorjeta e estorno, mas somava serviço e produto numa comissão só. A comissão de produto **é separável**: `comando_itens.tipo = 'produto'` (migration 001). `computeGanhos` ganhou `comissaoServicosCentavos` e `comissaoProdutosCentavos`; os campos antigos não mudaram.
  - Vale e pagamento já existem em `comissao_pagamentos` (010). O saldo a pagar já existe em `computeSaldoComissao`; foi reutilizado, não duplicado.
- **Backend (`backend/src/engines/insights/ganhosLinhas.js`, funções puras, centavos inteiros):**
  - `GET /relatorios/meus-ganhos?mes=` (mesma rota, mesma permissão `ganhos:ver`, profissional só vê os próprios) mantém tudo o que já devolvia e acrescenta:
    - `linhas[]` `{ codigo, rotulo, grupo, valorCentavos, anteriorCentavos, variacao }`:
      - grupo `ganho` (somam `totalCentavos`): `servicos`, `produtos`, `assinatura` (liberada), `gorjetas`, `estornos` (negativo);
      - grupo `recebido` (saem do que falta receber): `vales` e `pagamentos` do mês (negativos) e `estornoPagamentos`;
      - `servicos` sempre aparece; as demais só se houver valor no mês ou no anterior;
    - `liquidoCentavos`: total do mês − vales − pagamentos + estornos de pagamento;
    - `aLiberar`: assinatura prevista e atendimentos aguardando pagamento. Fica à parte e **não entra em total nenhum**;
    - `anterior`: `{ mes, temDados, totalCentavos, linhas }` do mês anterior;
    - `variacaoTotal` e `linhas[].variacao`: `{ deltaCentavos, percentual, sentido }`, calculados sobre o valor assinado. Sem mês anterior com dados: `null` (a tela não mostra seta). Anterior zerado: `percentual: null` (só a diferença em R$);
    - `evolucao`: total dos 3 meses fechados antes do escolhido, do mais antigo ao mais recente, cruzando a virada de ano;
    - `saldo` `{ ganhoCentavos, recebidoCentavos, saldoCentavos }` (histórico inteiro, igual a `/comissoes/pagamentos`) e `etapas` (`aberto` = saldo a pagar, nunca negativo; `pago` = pagamentos + vales − estornos de pagamento do mês).
  - **Consultas:** uma só por coleção (acrescentou-se `comissao_pagamentos` do profissional). O mês, o anterior e os 3 da evolução são filtrados em memória, chamando `computeGanhos` por mês.
- **Tela (`js/ui/ganhosLinhas.js`, usada por `js/ui/ganhos.js`):**
  - total do mês em destaque (cartão grande com a cor primária) e, ao lado, a variação em ▲/▼ com %;
  - lista "Por linha" com valor e variação; seta sempre com texto, nunca só cor;
  - "A liberar" em linha à parte; mini barras dos 3 meses; etapas "Em aberto → Pago";
  - todo texto do servidor passa por `escapeHtml`; os ids `ganhosTotal` e `ganhosAtendimentos` foram mantidos.
- **Fora do escopo (decisão do plano):** nota fiscal do parceiro e Pix (fornecedor e migration). Etapas como "Recebido" e "Nota" não existem aqui.
- **Verificação:**
  - Gate novo `ganhos-linhas` (11 testes, dados sintéticos com contas à mão):
    - as linhas somam o total; vale e estorno reduzem exatamente o valor deles;
    - variação em R$ e %, e anterior zerado só em R$;
    - mês sem dado dá zero; sem mês anterior não há variação;
    - evolução cruza a virada de ano (jan/2026 → out, nov, dez/2025);
    - **controle negativo:** item, gorjeta e pagamento de outro profissional não entram; sem o filtro por profissional, 5 dos 11 testes caem (e 8 caem sem o filtro de itens);
    - tela: seta e texto, escape de texto malicioso, barras proporcionais.
  - `ganhos-gate` (HTTP) conferiu os campos novos na rota.
  - E2E `ganhos` atualizado para a lista por linha (soma = total, gorjeta, 3 meses, etapas sem Nota/Pix, sem seta quando não há mês anterior). **Não executado nesta sessão** (portas fixas em uso por outro trabalho): fica para o CI.
- **Limites (DESCONHECIDO até uso real):** o desempenho de `computeGanhos` ×5 meses com a assinatura calculada a cada chamada não foi medido com volume de produção (1 empresa e 8 clientes hoje).
## D-089 — Painel em grade bento por intenção: cartões que abrem folhas (só tela, sem migration)
- **Pedido (Platform Owner, 2026-11-29):** reorganizar o Painel por intenção, em cartões clicáveis no estilo Bento + Material 3 Expressive. O dono aprovou o plano D-089 a D-095 ("Aprovado todas as recomendações", 29/11). Esta é a primeira etapa: só o esqueleto da tela. Nenhum cálculo novo.
- **Antes (REAL, no código):** o Painel era uma coluna com a faixa "Precisa de você", o atalho do Desempenho, a dobra "Análises" (agenda, dinheiro, margem, cota-parte, indicadores de clientes, pessoas), o Cockpit inteiro, a dobra "Pagamentos e repasses", as dobras do caixa e das comandas e o botão "Atualizar dashboard".
- **Decisão (tela):**
  - O Painel vira uma grade de 8 cartões, nesta ordem: **Precisa de você** (largura total, roxo), **Dinheiro** (herói, verde), **Caixa de hoje** (âmbar), **Agenda** (azul), **Clientes** (rosa), **Equipe**, **Comandas e estornos** e **Simulador** (borda tracejada, marcado "estimativa").
  - Celular: 2 colunas, Precisa de você e Dinheiro na largura toda. A partir de 768 px: 4 colunas, Dinheiro ocupa 2×2.
  - Containers tonais (fundo claro da cor e texto escuro da mesma cor; no tema escuro, o inverso), raio de 28 px e número grande.
  - Contraste conferido nos dois temas: o texto fica entre 6,6:1 e 15,7:1 (AA pede 4,5:1).
- **Face do cartão (só o que a tela já carregava):**

| Cartão | Número | Linha | De onde vem |
|---|---|---|---|
| Precisa de você | itens da faixa + alertas do Cockpit | o primeiro item e quantos são urgentes | `pendencias()` do Painel e `GET /cockpit` (`alertas`) |
| Dinheiro | faturamento do mês | % da soma das metas, com barra; ou "Sem meta cadastrada" | `GET /cockpit` (`faturamento`) |
| Caixa de hoje | total bruto recebido hoje | comandas e situação (aberto, fechado, mudou depois) | `GET /caixa/fechamento` (o evento `caixa:status` passou a levar o `totalBrutoCentavos` que já vinha) |
| Agenda | ocupação realizada | período e ocupação prevista; 7 barras por dia da semana só quando o Cockpit veio | `GET /insights/occupancy` e `GET /cockpit` (`ocupacao.porDia`) |
| Clientes | clientes para chamar de volta | taxa de rebooking | `GET /insights/retention` |
| Equipe | profissionais ativos | quantos têm meta | `GET /cockpit` (`equipe`) |
| Comandas e estornos | comandas fechadas hoje | prazo de 30 dias do estorno | o mesmo `caixa:status` |
| Simulador | — | o que os 3 cenários fazem | nada a mostrar sem a pessoa escolher |

  - Sem dado, o cartão diz por quê ("Carregando…", "Dados de ocupação em atualização.", "Não foi possível calcular agora.", "Nada pendente agora.").
  - Texto vindo do servidor entra só por `textContent`.
- **Folhas:** tocar num cartão abre uma folha de baixo para cima (o mesmo `.sheet-backdrop`/`.sheet-box` das outras folhas do app). Os blocos de antes foram **movidos** para dentro, com os mesmos ids:

| Folha | Blocos |
|---|---|
| Precisa de você | `dashboardActionStrip` e "Decidir agora" (`ckAlertas`) — a D-090 junta os dois |
| Dinheiro | atalho `btnAbrirDesempenho`, `#cockpit` com `ckCards`, `dbMoneyWidget`, `dbMarginWidget`, `dbCotaPartePanel` com `btnExportarContador`, `dobraRepasses` (`dbPagamentos`, `dbRepasses`) |
| Caixa de hoje | `cardCaixa` |
| Agenda | `dbOccupancyWidget` e `ckDias` |
| Clientes | `dbPilotoPanel` e `dbPeopleWidget` |
| Equipe | `ckEquipe` e atalho para Metas e ganhos (`btnEquipeMetas`) |
| Comandas e estornos | `cardComandasEstorno` |
| Simulador | o simulador do Cockpit |

  - As dobras `dobraIndicadores`, `dobraCaixa` e `dobraComandas` deixaram de existir. `dobraRepasses` ficou como seção (sem dobra) e mantém o id.
  - As partes do Cockpit espalhadas pelas folhas levam `[data-ck-parte]` e aparecem e somem juntas com o `#cockpit`.
  - Trocar de folha por dentro (por exemplo, "Fechar caixa" em Precisa de você) fecha a de baixo; o foco volta, no fim, ao cartão que começou.
  - Abrir a folha Comandas consulta as comandas (antes: abrir a dobra).
  - O atalho "Caixa" da Gestão abre o Painel já com a folha do caixa.
  - Desempenho do salão: o atalho fica no topo da folha Dinheiro; abrir fecha a folha, e "‹ Voltar para Dinheiro" reabre a folha com o foco no atalho.
- **Botão "Atualizar dashboard":** saiu. O Painel já atualizava ao abrir a aba (`showTab`) e depois de fechar comanda ou estornar; isso continua.
- **Permissão (a mesma regra de antes):**
  - Dinheiro, Equipe e Simulador só com `painel:financeiro`.
  - Caixa só quando o bloco do caixa aparece (`caixa:conferir`).
  - Comandas e estornos só quando o bloco do estorno aparece (admin e gestão).
  - A recepção vê Precisa de você, Caixa de hoje, Agenda e Clientes. Cartão escondido não abre a folha nem por script.
  - O backend continua negando (403) o que o papel não pode.
- **Acessibilidade:**
  - cada cartão é um `<button aria-haspopup="dialog">`;
  - a folha é `role="dialog" aria-modal="true"`, com o título como nome; o resto do app fica `inert` enquanto ela está aberta;
  - o foco vai para o título da folha ao abrir e volta ao cartão ao fechar; Tab e Shift+Tab ficam dentro da folha;
  - Esc fecha (o mesmo atalho das outras folhas, só a camada de cima), assim como o ✕ de 44 px e o toque fora;
  - a animação de subida respeita `prefers-reduced-motion`.
- **Arquivos:** `index.html` (Painel e folhas), `js/ui/painelBento.js` (novo), `js/ui/dashboard.js`, `js/ui/cockpit.js`, `js/ui/desempenhoSalao.js`, `js/ui/caixa.js` (um campo a mais no evento), `js/app.js`, `css/app.css`, `service-worker.js` (`hope-os-shell-v1-91-painel-bento`, com o módulo novo no cache).
- **Fica para as próximas decisões:** lista única ordenada (D-090), barras e ticket × alvo (D-091), período único no topo (D-092), carregar cada folha só ao abrir e medir (D-093), ritmo do dia (D-094), ganhos por linha (D-095).
- **Verificação:**
  - E2E novo `painel-bento`:
    - o gestor vê os 8 cartões, na ordem, todos `<button aria-haspopup="dialog">`;
    - o botão de atualizar e as dobras antigas saíram;
    - a face do Dinheiro é o faturamento do `/cockpit`; a do Caixa, o total de hoje e "1 comanda · caixa aberto";
    - tocar em Dinheiro abre a folha com o foco dentro, `dbMoneyWidget`, o Cockpit, a margem, os repasses e o atalho do Desempenho, e o resto do app inerte;
    - Esc fecha e o foco volta ao cartão; Enter em Agenda abre e o ✕ fecha com o foco de volta;
    - cada folha mostra os blocos do mapeamento; abrir Comandas consulta as comandas;
    - a recepção não vê Dinheiro, Equipe nem Simulador, vê os outros 4, e o cartão escondido não abre por script;
    - o atalho Metas e ganhos da folha Equipe abre a tela com o foco no título, e "Voltar" devolve o foco ao cartão Equipe;
    - nenhum erro de página nem resposta ≥ 400, sem rolagem lateral em 390 px.
    - **Controle negativo:** com o cartão apontando para uma folha que não existe, a mesma checagem ("a folha abriu com o foco dentro") reprova e o `dbMoneyWidget` segue escondido.
  - E2E ajustados para abrir o cartão antes (helpers `abrirFolha` e `fecharFolhas` em `navegacao.js`), sem tirar asserção: `dashboard`, `cockpit`, `desempenho-salao`, `ocupacao-realizada`, `caixa`, `caixa-periodo`, `estorno`, `estorno-periodo`, `finops`, `ganhos`, `metas`, `onda-b`, `login` e `gestao-navegacao`.
    - `cockpit`: a altura dos botões de "Decidir agora" passou a exigir pelo menos um botão visível (antes, lista vazia passava).
    - `login`: a recepção não abre a folha Dinheiro; a mensagem "Disponível para administração e gestão." continua conferida no bloco, e o cartão Dinheiro tem de estar escondido.
    - `dashboard`: o seletor de 44 px na folha vem como 43,99998 px (posição fracionária da folha); a conta arredonda em centésimos.
  - **Resultados (29/11):** gates offline 688/688 (44 suítes, inclusive a varredura RT-13 de `innerHTML` sem `escapeHtml`); E2E da PWA 62/62 (61 de antes + `painel-bento`); os 12 roteiros do Painel rodados de novo depois do último ajuste, 12/12.
  - Checagem de sintaxe importando cada módulo alterado: sem `SyntaxError`.
- **Não muda:** backend, rotas, cálculos, permissões do servidor. Sem migration e sem SQL.
- **O E2E não vê:** aparelho real, leitor de tela e o que o dono entende dos cartões.

### D-091, parte 2 — tela: barra segmentada e ranking da equipe (sem migration)
- **Origem:** plano D-089 a D-095, aprovado pelo Platform Owner em 29/11 ("Aprovado todas as recomendações"). Só tela: usa `GET /cockpit/composicao?mes=` (parte 1) sem mudar nenhum cálculo, rota ou permissão. Sem migration e sem SQL.
- **Módulo:** `js/ui/painelComposicao.js` (novo), `css/painel-composicao.css` (novo, ligado depois de `app.css`). Mudanças fora dele: só os containers em `index.html`, 2 linhas em `app.js` (`initPainelComposicao`), `service-worker.js` (`CACHE_NAME` `hope-os-shell-v1-93-composicao` e os 2 arquivos novos) e `run-all.js`. `painelBento.js`, `dashboard.js` e `cockpit.js` não mudaram: o módulo acompanha o evento `cockpit:dados` que o Painel já emite ao atualizar o Cockpit.
- **Permissão:** a rota exige `painel:financeiro`. O módulo só consulta quando o Cockpit chegou (o Cockpit só roda para quem tem a permissão) e confere `sessionPode('painel:financeiro')` de novo antes de chamar e ao receber a resposta. A recepção não faz a requisição (o E2E confere pelas requisições da página). O mês pedido é o do próprio Cockpit (`ocupacaoMes.ate`), para não divergir do servidor na virada do mês.
- **Cartão Dinheiro:** barra fina de 3 partes abaixo do valor e a legenda "Assinatura · Avulso · Produtos". Total zero: "Sem receita no mês ainda." e nenhuma barra.
- **Folha Dinheiro, "De onde veio o dinheiro":** total, barra, 3 linhas com R$ e %, a frase "A assinatura entra pela cobrança paga, já sem a taxa, e por isso não soma com a receita do Cockpit, que vem só das comandas." e, se `salao.naoAtribuidoCentavos` > 0, uma linha explicando (ciclo pago sem atendimento, produto sem vendedor ou profissional inativo). A `conciliacaoCockpit.nota` do servidor, com a receita do Cockpit, avulso + produtos e a diferença, fica em "Como a conta fecha".
- **Folha Equipe, ranking (lista, não radar):** uma linha por profissional, ordenada por total, com nome (`escapeHtml`), total, barra segmentada na escala do maior total, ticket médio e selo de texto da faixa (`abaixo`, `perto`, `no_alvo`, `sem_dado`, cada um com símbolo e texto). Topo: "Alvo do ticket: R$ X (média dos N que mais faturaram em <mês anterior>)"; sem alvo, o `motivo` da rota. Profissional com atendimento mas sem alvo para comparar diz "sem alvo para comparar" (a rota também devolve `sem_dado` nesse caso, e "sem atendimento no mês" seria falso). Cartão Equipe: "N no alvo de M · ticket médio", só se o alvo existir (M = quem teve atendimento).
- **Largura = valor:** cada parte usa `flex-grow` igual ao valor em centavos (a divisória é sombra interna, que não muda a largura). Parte negativa (estorno maior que a venda) não desenha barra; o valor em R$ continua na lista.
- **Cores e contraste (AA):** os tokens `--primary`, `--accent-coral` e `--accent-teal`. Contra o fundo do cartão Dinheiro e da folha: 4,4 a 7,1 no claro e 4,8 a 12,3 no escuro (gráfico pede 3). Entre partes vizinhas o contraste de luminância é baixo (coral × teal ≈ 1,03 no claro): a distinção vem da cor, da divisória e da legenda em texto com R$ e %, nunca só da cor. Selos: par fundo/texto dos tokens semânticos, 4,8 a 11 nos dois temas.
- **Falha da rota:** a face fica sem barra e a folha diz "Não foi possível carregar a composição da receita agora.", sem número.
- **Verificação:** E2E novo `painel-composicao` (62 checagens, sob CSP): dados reais do dev (3 checkouts com `Bearer dev`, assinatura paga pela API e 2 comandas do mês anterior para o alvo de R$ 80,00), proporção das larguras contra a rota, ranking e faixas, e a mesma rota com números controlados para as 4 faixas, alvo sem base, total zero, nome com HTML (não executa) e rota com erro 500. Recepção: nenhuma requisição a `/cockpit/composicao`. **Controle negativo:** o conferidor de proporção reprova com valores trocados, com uma parte a mais e sem barra no seletor.
- **O E2E não vê:** aparelho real, leitor de tela e daltonismo (cobertos só pela legenda em texto).
## D-090, parte 2 — tela: "Precisa de você" único e Oportunidades de hoje
- **Origem:** plano do Painel por intenção (aprovado em 29/11). Só tela, sem migration, sem SQL e sem mudança de cálculo; usa `GET /api/insights/oportunidades` (D-090, parte 1). Módulo `js/ui/painelPrecisa.js`, estilo `css/painel-precisa.css`, E2E `painel-precisa`.
- **Lista única** na folha `#folhaPrecisa`, no container novo `#precisaLista`. Ela lê os dados dos eventos (`painel:pendencias`, do `dashboard.js`, e `cockpit:dados`, do `cockpit.js`), não o DOM. `#dashboardActionStrip` e `#ckAlertas` continuam no DOM, escondidos, como fonte.
  - Cada item: nível (urgente, importante, para saber), impacto em R$ quando o Cockpit manda, título, motivo, clientes (alertas) e o botão da ação que já existia (`abrirFolha`/troca de aba nas ações do Painel; `executar` do Cockpit, exportado como `executarAcaoCockpit`).
  - Ordem: nível; depois impacto (maior primeiro; sem impacto vale 0); depois a ordem de chegada (ações do Painel antes dos alertas). Níveis das ações do Painel (o `dashboard.js` não tinha): caixa e confirmação = importante; clientes para chamar = para saber.
  - **Regra de deduplicação (um item por tema):** (1) tema da ação do Painel = o id (`caixa`, `confirmar`, `chamar`); tema do alerta do Cockpit = tabela `TEMA_DO_ALERTA` (id desconhecido vira tema próprio e nunca some; ids que começam com `caixa` ou `confirm` caem nos temas do Painel). (2) Mesmo tema nos dois lados vira um item: fica o de nível mais alto (empate: o do Painel) e herda o impacto se faltar. (3) `chamar` sai da lista quando as Oportunidades já carregaram com clientes "sem horário": os mesmos clientes aparecem lá, com WhatsApp, e a face do cartão não conta duas vezes; sem as Oportunidades (carregando ou com erro) o item fica.
  - **REAL hoje:** o Cockpit não tem alerta de caixa nem de confirmação, então a regra (2) ainda não age sobre dado real; está provada no E2E com a função pura (`unificar`).
  - A recepção não recebe o Cockpit (`painel:financeiro`) e continua vendo só as ações do Painel.
- **Oportunidades de hoje** (mesma folha, `painel:operacional`; a recepção vê). Carrega quando o Painel atualiza (`atualizarDashboard` chama `atualizarOportunidades`); a D-093 mexe nisso depois.
  - **(a) Recompra:** horário, cliente, produto, "há N dias · costuma voltar em M dias · intervalo do cliente/do salão". Preço por linha só se `precoAtualCentavos` vier; a soma só se `somaEstimadaCentavos` vier, com o selo "estimativa".
  - **(b) Sem horário marcado:** cliente, dias desde a última visita e intervalo habitual. Botão "WhatsApp" só quando `whatsapp` vem no JSON (pelo menos 8 dígitos): `waLink` de `utils.js` (o mesmo do "Quem chamar"; `wa.me/<dígitos, com 55>?text=...`), `target="_blank"` e `rel="noopener noreferrer"`.
  - **CSP:** `index.html` e `render.yaml` não têm `navigate-to` (e `form-action 'self'` só vale para formulários); navegar para `wa.me` é permitido. O E2E clica no botão e confere a aba e a ausência de violação.
  - Lista vazia: "Nenhuma oportunidade hoje." (sem tom de erro). Erro da rota: a mensagem do servidor, em texto simples.
- **Face do cartão `#bentoPrecisa`:** o número é o total da lista única; a linha resume ("1 urgente · 4 oportunidades hoje"; sem urgente, "nenhum urgente"). Sem itens: "Tudo em dia". A face passou a vir do módulo novo (`definirResumoPrecisa` em `painelBento.js`).
- **E2E `painel-precisa`:** gestor com lista única sem tema repetido, ordenada, com motivo e botão de 44 px; estado vazio antes de plantar; recompra plantada pelo `/__db/` (Rita: pomada pelo intervalo do cliente, shampoo pelo do salão; Beto com compra vencida sem horário hoje e Dani com compra recente ficam de fora), sem horário (Marcos com WhatsApp, Nina sem), soma e preço só para o gestor; recepção sem preço, soma nem alertas de gestão. Controles negativos: Beto, Dani, Nina sem botão, detector de preço, temas diferentes não juntados, detector de repetição. Mutação: com a deduplicação desligada, 2 checagens caem. Os E2E `dashboard`, `cockpit` e `painel-bento` tiveram só o escopo dos seletores trocado de `#dashboardActionStrip`/`#ckAlertas` para `#precisaLista`; nenhuma asserção foi apagada.
- **O E2E não vê:** aparelho real, leitor de tela, o que o dono entende dos textos e o WhatsApp de verdade (a aba de `wa.me` é interceptada).
### D-094, parte 2 — tela: "Ritmo de hoje" nas folhas Dinheiro e Caixa (só tela, sem migration)
- **Pedido:** a tela da D-094 (plano de 29/11, aprovado pelo Platform Owner). O servidor já calcula (`GET /api/cockpit/ritmo`); a tela só mostra.
- **Onde:** módulo novo `js/ui/painelRitmo.js` e `css/painel-ritmo.css`. O mesmo bloco ("Ritmo de hoje", marcado "estimativa") aparece no topo da folha Dinheiro (`#ritmoDinheiro`, abaixo do atalho de Desempenho) e no topo da folha Caixa (`#ritmoCaixa`). A face do cartão Caixa ganha uma linha: "Falta R$ W para a meta de hoje" (ou "Meta de hoje alcançada"), só quando há meta.
- **O bloco:** barra do dia com duas partes (feito cheio, na agenda listrado; legenda e rótulo acessível); linhas Meta de hoje, Feito, Já na agenda, Falta (grande) e "Por cliente que ainda vem + R$ V (estimativa)"; nota "Meta do mês R$ M − realizado até ontem R$ R, dividido por N dias de trabalho restantes" seguida da `nota` do servidor; lista recolhível "Por profissional" (nome, meta de hoje, feito + agenda, falta).
- **Casos:** sem meta, mostra o `motivo` do servidor ("Cadastre a meta do mês") e um botão que abre Metas (o foco volta ao cartão que abriu a folha); nenhum número. Falta 0: "Meta de hoje alcançada" e a linha "por cliente" some (seria "+ R$ 0,00"). Meta do dia 0 sem dia de trabalho restante: "Sem dia de trabalho restante neste mês" (não é meta alcançada) e a face não mostra a linha.
- **Permissão:** a rota exige `painel:financeiro`; sem a permissão ela nem é chamada (como o Cockpit) e os blocos ficam vazios e escondidos. A recepção não vê nada do ritmo. Chamada ao abrir o Painel, junto com o Cockpit.
- **Segurança de tela:** nome de profissional, motivo e nota passam por `escapeHtml`; o scan RT-13 segue verde.
- **Verificação:** E2E novo `painel-ritmo` (registrado no `run-all`): sem meta (motivo, nenhum R$, botão para Metas, face inalterada); com meta (números das folhas Dinheiro e Caixa e da face iguais aos da resposta da rota capturada no teste, barra com 2 partes proporcionais, estimativa marcada, por profissional com nome em HTML escrito como texto); meta batida; recepção (a rota não é chamada, nada visível); controles negativos (a conferência com um número adulterado reprova; sem o "por cliente" da rota a tela que o mostra reprova; o contador de requisições enxerga a chamada do gestor). Horário: o agendamento semeado está "aguardando" (conta a qualquer hora do dia) e os números esperados vêm da rota.
- **Fica de fora:** seletor de período (D-092) e carregar a folha só ao abrir (D-093); a meta do dia por turno.

## D-092 — Período único no topo do Painel (sem migration)
- **Pedido:** plano do Painel por intenção (aprovado pelo Platform Owner em 29/11): um seletor de período no topo controla todos os cartões; o que só existe por mês mostra o mês do fim do período e diz isso; o que é de hoje continua de hoje.
- **Como era (conferido no código em 29/11):** não havia um período. Cockpit, composição, cota-parte e o CSV do contador: mês atual até hoje. Ocupação (cartão Agenda) e Margem: a **semana da agenda** (`state.currentWeekStart`, domingo a sábado). Indicadores de Agenda e clientes (piloto): últimos 30 dias. Pagamentos e repasses: todo o histórico. O resto (caixa, ritmo, oportunidades, retenção, recebíveis): hoje.
- **Padrão escolhido:** "Este mês" (1º do mês até hoje). Os números de maior peso (cartões Dinheiro e Equipe, folha Dinheiro, composição e cota-parte) ficam iguais aos de antes. **Mudam:** a ocupação do cartão Agenda e a Margem passam da semana da agenda para o mês até hoje, e o piloto passa dos últimos 30 dias para o mês até hoje. Com isso, a ocupação do cartão Agenda e a do Cockpit ("Ocupação realizada" do mês) passam a usar o mesmo período (D-071).
- **Tela:** módulo novo `js/ui/painelPeriodo.js` e `css/painel-periodo.css`. Usa `criarSeletorPeriodo` (D-088, tipo `passado`, até 92 dias, atalhos Hoje, Ontem, Esta semana, Este mês, Mês anterior e Personalizado). Abaixo do seletor, uma nota diz o que segue o período. Cada cartão ganha um selo de escopo: "hoje" (Precisa de você, Clientes, Comandas) ou "<mês>/<ano> · mensal" (Dinheiro, Equipe). Caixa e Agenda já dizem o período no próprio texto.
  - Trocar o período avisa `painel:periodo` e recarrega só o que depende dele, sem recarregar a página. Uma resposta de um período que já foi trocado é descartada.
  - As contas mensais só são consultadas de novo quando o **mês do fim** muda. Por exemplo, ir de "Este mês" para "Esta semana" no mesmo mês não chama de novo o Cockpit, a composição nem a cota-parte.
  - O período volta ao padrão quando outra pessoa entra no mesmo aparelho.
- **Inventário (rota × período):**

  | Rota | Onde aparece | Aceitava | Agora usa |
  |---|---|---|---|
  | `GET /insights/occupancy?from&to` | cartão Agenda, folha Agenda | início e fim | o período |
  | `GET /insights/margin?from&to` | folha Dinheiro (Margem) | início e fim | o período (selo com as datas) |
  | `GET /relatorios/piloto?de&ate&retornoDias` | folha Clientes | início e fim (padrão 30 dias) | o período |
  | `GET /cockpit` | cartões Dinheiro, Equipe e Agenda (barras), folhas Dinheiro, Agenda, Equipe e Simulador, alertas | nada (mês atual) | **`?mes=` novo:** mês do fim, com aviso |
  | `GET /cockpit/composicao?mes` | cartão Dinheiro (barra), folhas Dinheiro e Equipe | mês | mês do fim, com aviso |
  | `GET /relatorios/cota-parte?mes` e `/relatorios/servicos-prestados?mes` (CSV) | folha Dinheiro | mês | mês do fim, com aviso |
  | `GET /cockpit/ritmo?data` | folhas Dinheiro e Caixa, cartão Caixa | um dia | **hoje** ("Ritmo de hoje") |
  | `GET /insights/oportunidades` | Precisa de você | nada | **hoje** |
  | `GET /insights/retention` | cartão Clientes, Precisa, folha Clientes (Pessoas) | nada | **até hoje** (a folha diz "Não segue o período") |
  | `GET /insights/cashflow?days` | folha Dinheiro (Recebíveis) | dias para frente | **a partir de hoje** (a folha diz) |
  | `GET /caixa/fechamento?data` | cartões Caixa e Comandas, Precisa | um dia | **hoje** |
  | `GET /dashboard?visao=painel` | folha Dinheiro (Pagamentos e repasses) | nada | **todo o histórico** (a folha diz; ver abaixo) |
  | `GET /insights/attach` | nenhum bloco do Painel (cache do checkout) | nada | não se aplica |
  | `GET /caixa/periodo`, `GET /comandas` (estorno) | folhas Caixa e Comandas | início e fim | seletor próprio (D-082/D-088), não muda |
  | `GET /cockpit/desempenho` | Desempenho do salão | início e fim | seletor próprio (mês atual ou anterior), não muda |

- **Backend: `GET /cockpit?mes=AAAA-MM`.** Mudança pequena, permitida pela tarefa: o mesmo motor `computeCockpit`, com `hoje` = último dia do mês pedido e minuto 1440 (o dia já acabou). Não há regra nova nem segunda definição de métrica (D-071). Sem `mes`, ou com o mês atual, a resposta é a de antes. Mês futuro ou inválido recebe 422 `INVALID_MONTH`. A permissão (`painel:financeiro`) e o tenant (só do token) não mudam.
  - **Mês passado na tela:** os números do mês (faturamento, margem, ocupação do mês, recorrência, dias da semana e equipe) vêm de `?mes=`. A saúde, o "Decidir agora", o simulador e a coluna "Na espera" continuam do Cockpit de hoje: uma segunda chamada `/cockpit`, só quando o mês do fim não é o atual. A saúde aparece como "Hoje: …", e o cartão de faturamento diz "Mês encerrado: sem estimativa até o fim do mês".
  - **Gate:** `cockpit` K12. Outubro inteiro (29.999 centavos, com a k5 de 25/10 que fica fora de "1–22") é igual ao do motor. Mês atual é igual ao padrão. Os meses `2026-12`, `2026-13`, `11-2026` e `abc` recebem 422. A recepção recebe 403. A empresa B não vê A. **Controle negativo:** com a rota ignorando `mes`, o K12 cai (24/25).
- **Permissões:** as mesmas. A recepção vê o seletor porque o cartão Agenda dela depende do período. A nota dela fala só da Agenda. Trocar o período não chama nenhuma rota de gestão.
- **Não mudou (documentado):**
  - **Pagamentos e repasses** seguem com todo o histórico. Recortar por período exige filtrar pagamentos e repasses pela data da comanda dentro do read model (`FinanceReadModel`), o que não é barato. A Margem já traz o líquido por forma no período.
  - O **Desempenho do salão** mantém o seletor próprio, porque o E2E `desempenho-salao` e a D-072 dependem dele.
  - O **caixa** e as **comandas** mantêm os seletores próprios (ferramentas de operação; o estorno vale até 30 dias).
- **Verificação:**
  - E2E novo `painel-periodo` (36 checagens, sob CSP, 390px). Padrão "Este mês", com a ocupação de 1º até hoje e a face Dinheiro igual a `/cockpit`.
  - "Mês anterior": a face Dinheiro muda e é igual a `/cockpit?mes=` consultado no teste. A face Agenda mostra o início e o fim que a API devolveu. Todas as rotas de período recebem o mesmo início e fim, e nada que é de hoje é consultado de novo (ritmo, oportunidades, retenção, recebíveis, caixa, `/dashboard`).
  - O ritmo fica igual e com "Ritmo de hoje". O aviso de mês aparece nas folhas Dinheiro, composição e Equipe. O cartão encerrado não tem estimativa, a página não recarrega e a volta a "Este mês" devolve o número.
  - "Esta semana" no mesmo mês não consulta as contas mensais. A recepção vê o seletor e a Agenda confere com a API. Nenhuma rota de gestão é chamada, os atalhos têm 44px e não há rolagem horizontal.
  - **Controles negativos:** o conferidor "face = API" reprova contra a API do outro mês, e o do aviso reprova com o mês atual.
  - E2E existentes verdes: `painel-bento`, `dashboard`, `cockpit`, `painel-composicao`, `painel-ritmo`, `painel-precisa`, `desempenho-salao`, `ocupacao-realizada` e `permissoes`.
- **O E2E não vê:** aparelho real, leitor de tela, o que o dono entende dos selos e virada de dia com o app aberto. O "Este mês" escolhido fica com as datas do momento da escolha; o padrão, sem escolha, acompanha o dia.

## D-093 — Painel: carregar sob demanda e medir (sem migration)
- **Pedido:** plano do Painel por intenção (aprovado pelo Platform Owner em 29/11). Na abertura, o resumo; cada folha consulta ao abrir. Medir antes e depois com o mesmo método da D-071.
- **O que mudou:**
  - **Abertura:** busca só o que as faces dos cartões mostram:
    - `/insights/occupancy` (Agenda);
    - `/insights/retention` (Clientes e Precisa de você);
    - `/insights/oportunidades` (Precisa de você);
    - `/cockpit` (Dinheiro, Equipe, barras da Agenda e alertas);
    - `/cockpit/composicao` (barra do Dinheiro e alvo da Equipe);
    - `/cockpit/ritmo` (linha do Caixa);
    - `/caixa/fechamento` (Caixa, Comandas e Precisa de você).
  - **Saíram da abertura**, porque são detalhe de folha:
    - folha Dinheiro: `/insights/margin`, `/insights/cashflow`, `/relatorios/cota-parte` e `/dashboard?visao=painel`;
    - folha Clientes: `/relatorios/piloto`.
    - `/insights/attach` também saiu. Nenhum bloco do Painel o mostra; o checkout já buscava sozinho quando faltava (`ensureAttachLoaded`).
  - **Módulo novo `js/ui/painelSobDemanda.js`:** cada detalhe se registra com as folhas onde aparece e uma chave.
    - Chave: período para Margem e indicadores, mês para a cota-parte, nenhuma para Recebíveis e Pagamentos, que são de hoje.
    - Abrir a folha (evento `painel:folha`) busca o que não está guardado ou cuja chave mudou.
    - O guardado vale até o período mudar (só o que depende dele), o Painel recarregar (abrir a aba, fechar comanda, estornar) ou outra pessoa entrar. A folha aberta durante uma recarga busca de novo na hora.
    - Erro não fica guardado. A folha mostra "Não foi possível carregar …: <motivo>. Feche e abra a folha para tentar de novo.", e reabrir tenta outra vez.
    - Carregando: o esqueleto de sempre, também na cota-parte, nos indicadores e em Pagamentos e repasses. Antes, a cota-parte e os indicadores ficavam escondidos até chegar a resposta e sumiam no erro; Pagamentos e repasses davam um aviso no topo.
    - Trocar a janela de retorno (60, 90 ou 120 dias) busca os indicadores de novo.
  - A troca de período (D-092) passa a recarregar só a ocupação, o Cockpit e a composição, que estão nas faces. O resto espera a folha abrir.
  - **Não quebrou:**
    - o atalho do caixa vindo da Gestão (o caixa continua na abertura, porque a face precisa dele);
    - o Desempenho do salão (rota própria; voltar dele reabre Dinheiro sem buscar de novo);
    - os E2E. O `ocupacao-realizada` foi ajustado: antes ele esperava `/dashboard?visao=painel` na abertura. Agora confere que a abertura não o chama (0 leituras) e que abrir a folha Dinheiro o chama uma vez. Nenhuma asserção saiu.
- **Medição (antes = D-092; depois = D-093):** script novo `backend/scripts/medir-painel.js`. O script da D-071 não foi versionado; este segue o procedimento descrito lá.
  - Volume e ambiente: API em memória com 5.600 agendamentos, 4.200 comandas (item e pagamento), 800 clientes e 140 dias até hoje; servidor estático com a CSP de produção; Chromium do Playwright a 390px.
  - Por papel: 3 aquecimentos e 12 rodadas de "Agenda → Painel".
  - Em cada rodada: requisições à API, soma dos bytes dos corpos das respostas e tempo do toque em Painel até ficar pronto (faces sem "…" e nenhuma requisição pendente). A tabela traz a mediana, com p25–p75 do tempo.

  | Papel | Requisições | Bytes dos corpos | Tempo até pronto, mediana (p25–p75) |
  |---|---|---|---|
  | Gestor (admin), antes | 13 | 22.173 | 2.019 ms (1.973–2.072) |
  | Gestor (admin), depois | 7 | 14.048 | 1.873 ms (1.814–1.966) |
  | Recepção, antes | 5 | 4.551 | 1.732 ms (1.700–1.780) |
  | Recepção, depois | 4 | 4.498 | 1.856 ms (1.731–1.941) |

  - **Leitura:**
    - Gestor: −6 requisições, −37% de bytes e −146 ms na mediana (≈ 7%).
    - Recepção: sai só o `attach` (53 bytes). A diferença de tempo fica dentro da variação entre rodadas; não é melhora nem piora medida.
    - O tempo é dominado por `/insights/retention` e `/insights/oportunidades` (≈ 0,6 a 0,7 s cada no banco em memória, servidas em fila por um único processo Node). As duas são necessárias às faces.
  - **Limitações:**
    - ambiente local, banco em memória e sem rede real: não é produção, e o custo físico do Postgres segue **DESCONHECIDO**;
    - os bytes são menores que os da D-071 (49.563) porque o gerador de dados é outro; só a comparação antes e depois, no mesmo script e nos mesmos dados, vale;
    - o tempo de abrir cada folha não foi medido; ele passa a ser pago na primeira abertura.
- **Oportunidades registradas (sem rota nova agora):**
  - a face Clientes usa só a contagem de `quemChamar` e a taxa de rebooking, mas pede `/insights/retention` inteira, a mais lenta: candidata a uma rota de resumo;
  - a face Dinheiro usa só `faturamento` do `/cockpit`, que lê 13 tabelas de todo o histórico. Os alertas do "Precisa de você" também vêm dele, então um resumo só ajudaria junto com os alertas;
  - Recebíveis e Pagamentos poderiam vir numa resposta só.
- **Verificação:**
  - E2E novo `painel-sob-demanda` (26 checagens, sob CSP). Abrir o Painel não chama as 6 rotas de detalhe, e a abertura chama as 7 rotas das faces (controle). Abrir Dinheiro mostra "carregando" com a cota-parte segurada e chama cada rota uma vez. Reabrir não chama.
  - Clientes: chama uma vez e não repete; a janela de retorno busca de novo.
  - Desempenho do salão e a volta funcionam. Trocar o período não busca detalhe de folha fechada; depois dele, a margem, a cota-parte e os indicadores são buscados de novo, e Recebíveis e Pagamentos não.
  - Erro 500 simulado mostra a mensagem na folha, e reabrir tenta de novo. O atalho do caixa da Gestão funciona. A recepção não chama rota de detalhe nem de gestão.
  - **Controle negativo:** com o Painel recarregado, o mesmo contador que provou "não chama de novo" vê as 4 rotas de Dinheiro serem buscadas de novo.
  - O selo de período da Margem passa a mostrar o período pedido mesmo quando a resposta falha. Antes, ficava o período anterior, o que a captura de tela pegou. Há checagem no E2E.
  - `painel-periodo` (D-092) ajustado: a troca de período confere as rotas das faces, e a margem, a cota-parte e os indicadores são conferidos ao abrir as folhas, com o mesmo início e fim. Agora são 38 checagens.
  - **Suíte E2E inteira:** 66 de 67 na primeira rodada. Só o `painel-periodo` caiu, porque ainda esperava a margem na troca de período. Depois do ajuste, `painel-periodo` e `painel-sob-demanda` passaram, e os 8 E2E do Painel, rodados de novo, também (`painel-bento`, `dashboard`, `cockpit`, `ocupacao-realizada`, `ganhos`, `onda-b`, `desempenho-salao` e `painel-composicao`).
  - **Offline:** 641/641 nas suítes e 130 em `node:test`.
- **Fica de fora:** rota de resumo, cache no servidor e o tempo até a primeira pintura.

## D-096 — Desempenho máximo na abertura do Painel (sem migration)
- **Pedido:** Platform Owner, "eficiência e desempenho máximo" na abertura do Painel, partindo da medição da D-093.
- **Causa raiz, medida antes de mudar:**
  - **Tempo de cada rota no servidor.** O modo novo `medir-painel.js rotas` chama uma rota de cada vez, no mesmo volume da D-093, com 12 rodadas e 3 aquecimentos. Antes: `/insights/retention` 899 ms (gestor) e 773 ms (recepção); `/insights/oportunidades` 926 ms e 818 ms; `/insights/occupancy` 288 ms; `/cockpit` 42 ms; `/cockpit/composicao` 21 ms; `/cockpit/ritmo` 8 ms; `/caixa/fechamento` 4 ms.
  - **Perfil de CPU** (`node --cpu-prof` na API, 24 cálculos da retenção):
    - `loadRetentionInsights` somou 17,4 s, cerca de 725 ms por cálculo;
    - **`computeRebookingRate` sozinha deu 15,6 s (90%)**;
    - a leitura (banco em memória) deu cerca de 16 ms por cálculo. O tempo era cálculo, não leitura.
  - **Defeito 1, algoritmo quadrático (REAL, existe em produção).** O rebooking varria todos os agendamentos para cada comanda: 4.200 × 5.600 = 23,5 milhões de comparações. Ainda calculava o instante da comanda duas vezes.
  - **Defeito 2, formatador recriado (REAL).** `offsetMinutos` criava um `Intl.DateTimeFormat` novo a cada chamada: 13,6 s dos 15,6 s.
    - O caminho só roda para comanda sem `created_at`. As comandas semeadas pela medição não têm a coluna; em produção ela é `not null default now()` (001).
    - Por isso o peso deste defeito no perfil local é maior que em produção.
    - Com `created_at` preenchido, como em produção, o laço antigo leva 101 ms e o novo 5,7 ms (micro-medição com 4.200 comandas e 5.600 agendamentos, mediana de 7).
  - **Defeito 3, ranking RFM quadrático (REAL).** `assignScores` refiltrava e recontava a lista inteira para cada cliente, nas três notas: cerca de 24 ms por cálculo com 800 clientes, crescendo com o quadrado do número de clientes.
  - **Defeito 4, conta repetida (REAL).** `/insights/oportunidades` chamava `loadRetentionInsights` de novo. Cada abertura calculava a retenção duas vezes e lia `clientes` e `comandos` duas vezes.
- **O que mudou no motor (sem mudar resultado):**
  - **Rebooking:** os instantes de criação dos agendamentos ficam por cliente, em ordem. Cada comanda procura por busca binária o primeiro instante maior ou igual ao dela. O instante da comanda é calculado uma vez.
  - **`offsetMinutos`:** um formatador por fuso, guardado. Sem fuso informado, nada fica guardado, porque o padrão do processo pode mudar.
  - **Ranking RFM:** os valores ficam em ordem e a contagem sai por busca binária. Um valor que não é número finito segue pela conta original.
  - **`RetentionService`:**
    - leitura separada do cálculo (`lerBaseRetencao` e `calcularRetencao`; `lerBaseOportunidades` e `calcularOportunidades`);
    - `loadClientesDoPainel` lê e calcula a retenção uma vez e a reaproveita nas Oportunidades, junto com `clientes` e com as comandas da janela de 365 dias (o mesmo filtro `data >= início`);
    - as leituras próprias das Oportunidades correm em paralelo com as da retenção.
  - As rotas antigas continuam iguais, com os mesmos motores (regra D-071: nenhuma segunda conta para a mesma métrica).
- **Rota nova `GET /api/painel/resumo`** (`painel:operacional`):
  - Devolve `{ retencao, oportunidades }`. Cada parte vem como `{ ok: true, data }`, e `data` é o mesmo JSON de `/insights/retention` e de `/insights/oportunidades`, com as mesmas permissões:
    - preço, soma, valor, prioridade e segmentos só com `painel:financeiro`;
    - WhatsApp só com `clientes:contato`;
    - tenant só de `req.auth`.
  - Uma parte que falha vem como `{ ok: false, error }` e não derruba a outra. Erro 5xx sai com texto genérico e `requestId`, como nas rotas.
  - Falha na leitura da retenção marca as duas partes, porque ela é a base das duas.
  - **Sem parâmetro de período:** as duas partes são "de hoje" (D-092).
  - **Ficaram fora do resumo, de propósito:**
    - a ocupação, que depende do período e é recarregada sozinha quando ele muda, e não repete conta com a retenção;
    - o Cockpit, a composição, o ritmo e o caixa: outra permissão, 4 a 43 ms cada, e as folhas usam o objeto inteiro. Juntar só pouparia a autenticação de cada requisição.
- **Tela:**
  - módulo novo `js/ui/painelResumo.js`;
  - `dashboard.js` e `painelPrecisa.js` só recebem a fonte nova, e as funções de tela são as mesmas;
  - quem não tem `painel:operacional` não pede o resumo;
  - as folhas seguem sob demanda (D-093);
  - **defeito de tela corrigido:** com a retenção em erro, a face Clientes ficava em "Carregando…", ou com o número da abertura anterior. Agora diz "Não foi possível carregar os clientes: <motivo>", no mesmo padrão da face Agenda;
  - `CACHE_NAME` = `hope-os-shell-v1-98-resumo`.
- **Medição antes e depois:** mesmo script, mesmo volume, mesma máquina e mesma sessão. "Antes" é o código da D-093 (commit `ecc8477`). "Só motor" é o backend novo com a tela antiga, para separar o ganho do passo 2 do ganho da rota.

  | Papel | Versão | Requisições | Bytes dos corpos | Tempo até pronto, mediana (p25–p75) |
  |---|---|---|---|---|
  | Gestor (admin) | antes (D-093) | 7 | 14.048 | 1.954 ms (1.897–2.088) |
  | Gestor (admin) | só motor | 7 | 14.048 | 829 ms (749–881) |
  | Gestor (admin) | depois (D-096) | 6 | 14.097 | 560 ms (508–632) |
  | Recepção | antes (D-093) | 4 | 4.498 | 2.119 ms (2.055–2.186) |
  | Recepção | só motor | 4 | 4.498 | 651 ms (616–706) |
  | Recepção | depois (D-096) | 3 | 4.547 | 531 ms (439–590) |

  Tempo de cada rota no servidor, uma de cada vez (mediana de 12, gestor / recepção):

  | Rota | Antes | Depois |
  |---|---|---|
  | `/insights/retention` | 899 / 773 ms | 77 / 82 ms |
  | `/insights/oportunidades` | 926 / 818 ms | 81 / 86 ms |
  | `/painel/resumo` (substitui as duas na abertura) | — | 101 / 68 ms |
  | `/insights/occupancy` | 288 / 290 ms | 320 / 264 ms (sem mudança) |
  | `/cockpit`, `/cockpit/composicao`, `/cockpit/ritmo`, `/caixa/fechamento` | 42, 21, 8, 4 ms | 43, 19, 6, 4 ms (sem mudança) |

  - **Leitura:**
    - Gestor: −71% (1.954 → 560 ms). Recepção: −75% (2.119 → 531 ms).
    - O passo 2 sozinho deu −58% e −69%. O resumo tirou mais 269 ms do gestor e 120 ms da recepção. Duas razões prováveis: uma conta de retenção a menos no único processo Node e uma requisição a menos disputando as 6 conexões do navegador. A segunda não foi medida em separado.
    - A D-093 registrou 1.873 ms para o mesmo código do gestor; hoje deu 1.954 ms. É variação entre sessões, e só vale comparar dentro da mesma sessão.
  - **O que não melhorou, e por quê:**
    - **Ocupação:** 264 a 320 ms, hoje a maior rota da abertura. No banco em memória, quase todo o tempo é a simulação do filtro `vinculosAgenda` (recibos fora do período) em `porLotes`. No Postgres é pior (abaixo). Não foi mexida, porque a correção pede índice ou RPC.
    - **Bytes:** +49, do envelope `{ ok, data }` de cada parte.
    - **Cockpit, composição, ritmo e caixa:** já estavam entre 4 e 43 ms.
    - **Não medidos:** o tempo até a primeira pintura e o tempo de abrir cada folha.
    - **Não é "máximo":** o próximo limite conhecido é a ocupação.
- **Postgres local** (não produção): cluster 16 do ambiente, banco `hopeos_d096_medicao` com shim e migrations 001–028, o mesmo volume e as consultas como o repositório as faz (página de 1.000, ordem por `id`, empacotadas em JSON como no PostgREST; mediana de 7 execuções; sem rede, PostgREST nem autenticação):
  - leituras da retenção: `clientes` 2,0 ms, `comandos` 28,3 ms (5 páginas), `comando_itens` 17,0 ms (5 páginas), `agendamentos` 20,4 ms (6 páginas). Antes da D-096, a abertura fazia essas leituras duas vezes, mais as comandas de 365 dias das Oportunidades (17,4 ms, 5 páginas). Agora faz uma vez: cerca de 86 ms a menos de banco e 23 páginas a menos por abertura do gestor;
  - **achado CRÍTICO de desempenho em produção (não corrigido):** a ocupação procura os recibos fora do período em lotes de 40 vínculos. Com 1.200 vínculos no mês são 30 consultas em sequência, cada uma com 40 `ilike` sobre o JSON do snapshot e sem índice. Média de 114 ms por lote, **3,4 s de banco por abertura**, mais 30 idas e voltas ao PostgREST. A medição em memória não mostra esse custo;
  - ler de uma vez as 3.000 comandas fora do período (só `id`, `data` e o `agendamentoId` do snapshot) leva 10,3 ms.
- **Proposta (DRAFT ONLY, não implementada; precisa de migration 029 e de autorização):**
  - **Índice de expressão** `(empresa_id, lower(btrim(snapshot->'request'->'raw'->>'agendamentoId')))` e uma RPC `comandas_por_agendamentos(empresa, ids uuid[])` que devolve os recibos numa chamada só, por igualdade.
  - O motor já confere a identidade exata com `trim` e `lower` (`idAgendaDoRecibo`). Antes de trocar o `ilike` de substring pela igualdade, é preciso um gate de equivalência sobre recibos antigos.
  - **Alternativa sem migration, que também pede decisão porque muda a forma de leitura de uma regra da D-071:** ler as comandas fora do período uma vez só, com essas três colunas, e casar no motor, com a mesma regra de substring e a mesma ordem de chegada dos lotes. O custo passa a crescer com o histórico transferido.
- **Verificação:**
  - **Gate novo `painel-desempenho`** (11 testes, `node:test`), com uma fixture determinística (`tests/painel-desempenho-fixture.js`, semente 96): 1.200 clientes, 6.000 comandas, 8.000 agendamentos, comandas sem `created_at`, `created_at` inválido, bordas de −1 ms, 0, 24 h e 24 h + 1 ms, cliente nulo e outra empresa.
    - D01: retenção e oportunidades dão o mesmo sha256 de JSON que o código anterior à D-096 (impressões gravadas rodando `ecc8477` sobre a mesma fixture), nas 4 combinações de permissão. Na fixture, o código anterior levava de 1,3 a 1,6 s por chamada; o novo leva de 0,19 a 0,30 s.
    - D02: controle negativo. Tirar um agendamento da janela de 24 h muda o rebooking (100 → 0), e mudar a fixture muda a impressão.
    - D03: rebooking, versão nova contra a anterior (copiada no teste), na fixture e em 10 casos de borda.
    - D04: o formatador guardado dá o mesmo instante que um formatador novo, em 5 fusos (horário de verão e fuso inválido incluídos) × 8 datas × 6 horas.
    - D05: as notas R, F e M batem com o `scoreRank` anterior, com empates.
    - R01–R06 (rota): 401 sem token; 403 para o profissional; cada parte igual à rota de detalhe para admin, gestor, recepção e recepção com financeiro extra; a recepção sem campo financeiro, com o gestor de controle; `empresa_id` da query ignorado e nada da outra empresa; `clientes` e `comandos` lidos 1 vez no resumo contra 3 nas duas rotas; parte que falha não derruba a outra, e erro interno não vaza detalhe do banco.
  - **Gates existentes:** retenção (`retencao-painel`), oportunidades, cockpit, composição, ritmo, desempenho e os demais seguem verdes **sem nenhuma asserção alterada**.
  - **Offline:** 641/641 em 43 suítes e 141 em `node:test` (130 de antes + 11 novos).
  - **E2E novo `painel-resumo`** (28 checagens, sob CSP):
    - a abertura chama `/painel/resumo` uma vez e não chama `/insights/retention` nem `/insights/oportunidades`;
    - o resumo é igual às rotas de detalhe, para o gestor e para a recepção;
    - os números das faces Clientes e "Precisa de você" batem com as folhas;
    - a recepção não recebe campo financeiro, e o mesmo detector acha os 7 campos no resumo do gestor;
    - controles negativos: o mesmo contador vê o resumo de novo quando o Painel reabre; com a parte da retenção em erro, a face e a folha dizem o motivo, as oportunidades seguem e a tela não cai para as rotas antigas.
  - **E2E ajustados, sem tirar checagem:**
    - `painel-sob-demanda`: a lista das rotas das faces troca as duas rotas pelo resumo;
    - `painel-precisa`: o contador de respostas das oportunidades passa a ler a parte `oportunidades` do resumo;
    - `painel-periodo`: o resumo entra na lista do que é de hoje e não pode ser buscado de novo ao trocar o período.
  - **Suíte E2E inteira, com a trava:** 68/68 verdes.
- **Limitações:** ambiente local, com banco em memória para o tempo de tela e Postgres local só para o custo das consultas. Não é produção: rede, PostgREST e tamanho do plano do Supabase seguem **DESCONHECIDOS**. Sem cache no servidor, sem migration, sem índice e sem SQL em produção.

## D-097 — A ocupação lê as comandas fora do período uma vez só (sem migration)
- **Pedido:** Platform Owner aprovou a opção A da D-096: ler as comandas fora do período uma vez só e resolver o vínculo em memória. A regra de vínculo da D-071 (recibo, PK estável, heurística) não muda. Muda só a forma de leitura.
- **O que cada `ilike` fazia (código até 3285f06, `producaoPeriodo.js` + `SupabaseRepository.list`):**
  - Quem chama: a ocupação (`InsightsService.loadOccupancyInsights`) e o Desempenho do salão (`GET /cockpit/desempenho`), por `carregarVinculosDeProducao`. O `/cockpit` não passa por aqui: ele lê as tabelas inteiras.
  - Os vínculos são as agendas concluídas ou fechadas da janela, as longas da véspera e as que algum recibo da janela cita. Cada vínculo tem o id da agenda e a PK estável do checkout (`comandoIdDoAgendamento`, UUIDv8).
  - Em lotes de 40 vínculos, em sequência, uma consulta a `comandos` com:
    - `snapshot->request->raw->>agendamentoId ilike '%<id da agenda>%'` para cada vínculo (40 termos). É substring sem diferença de caixa, porque recibos antigos guardaram o id com espaços e maiúsculas;
    - `OR id in (<as 40 PKs estáveis>)`;
    - **janela:** `data < início OR data > fim` do período carregado, ou seja, **todo o histórico fora do período**, sem limite de data;
    - ordem por `id`. Quem chama guarda a primeira cópia de cada comanda, então a ordem dos lotes decide a ordem final.
  - Atalho: com mais de 40 vínculos, uma leitura de 50 comandas fora do período. Se vinham menos de 50, o casamento era em memória, por identidade exata (`idAgendaDoRecibo`), sem lotes.
  - O motor (`eventosDeProducao`) confere a identidade exata depois. O `ilike` só trazia candidatas.
  - O outro `ilike` do repositório (`temComandaDoAgendamento`, uma linha com `limit 1`, usado no checkout) não é da ocupação e não mudou.
- **Como ficou (`recibosForaDoPeriodo`):**
  - **Uma leitura** de `comandos` com a mesma janela (`foraPeriodo`), a mesma ordem por `id` e só duas colunas: `id` e a projeção do vínculo (`agendamento_checkout:snapshot->request->raw->agendamentoId::text`). São cerca de 110 bytes por linha.
  - **Resolução em memória com `Map`:** o texto que o `->>` devolveria é refeito a partir da projeção. Para cada comanda, cada trecho do texto (em minúsculas) do tamanho de um id pedido é procurado num `Map` id → lotes, e a PK é procurada num `Map` PK → lotes. É a mesma substring sem caixa do `ilike`: os ids são UUID do banco, só hexadecimal e hífen, sem curinga `%` ou `_`. JSON null e campo ausente não casam, como no SQL.
  - A comanda entra em cada lote que a teria devolvido, na ordem da leitura. Os lotes são concatenados na ordem de antes.
  - O atalho de menos de 50 comandas com mais de 40 vínculos continua com identidade exata, como antes.
  - As colunas completas (`CAMPOS_COMANDA_PRODUCAO`) só das comandas escolhidas, pela PK, em lotes de 40 (`ids`). Normalmente são poucas ou nenhuma.
  - Sem vínculo nenhum, nenhuma leitura, como antes.
  - **Teto:** 20.000 linhas, ou 20 páginas de 1.000 (cerca de 2,2 MB). Acima disso, volta para a leitura em lotes de antes, com o mesmo resultado e o custo antigo. Assim, o volume lido pela leitura única nunca passa do teto.
  - **Pior caso:**
    - até o teto: 20 páginas sequenciais, cerca de 2,2 MB, mais as PKs escolhidas;
    - acima do teto: as 20 páginas descartadas **mais** os lotes antigos. Medido abaixo: +10% sobre o custo de antes. Para esses salões, a correção real continua sendo o índice de expressão da proposta DRAFT da D-096 (migration 029, não autorizada).
  - `memoryBackend` (só dev e testes): o filtro `vinculosAgenda` passa a imitar o `ilike` de substring, em vez da igualdade exata. Fica fiel ao Postgres no caminho de reserva.
  - Sem migration, índice, RPC, SQL em produção ou cache no servidor. `SupabaseRepository` não mudou. Nenhum arquivo da PWA mudou e o `CACHE_NAME` também não.
- **Equivalência (gate novo `ocupacao-leitura`, 5 testes `node:test`):**
  - **Fixture** `tests/ocupacao-leitura-fixture.js`, com sementes 97 e 98: 4.981 agendamentos e 4.165 comandas em 400 dias, mais uma "loja nova" com 33 dias. Inclui:
    - recibo com `agendamentoId` exato, com maiúsculas e espaços, com texto em volta (`ag:<id>`, que o `ilike` traz e o motor não une), com número, com JSON null (avulsa) e sem o campo (legado, heurística);
    - PK estável com e sem `agendamentoId`;
    - fechamento antes e depois do período ligado a agenda dentro dele, e dois recibos para a mesma agenda;
    - estorno total e parcial, comanda aberta ou cancelada, agendamento cancelado e no-show com recibo;
    - atendimento longo da véspera e outra empresa com os mesmos ids no snapshot.
  - **`list` fiel ao PostgREST** no banco em memória: ordem por `id`, `ilike` de substring, `limite` e projeção.
  - **L01:** ocupação (5 períodos) e Desempenho do salão (3 períodos), nas duas fixtures, dão o **mesmo sha256** que o código anterior. As impressões foram gravadas rodando o commit 3285f06 sobre a mesma fixture. Vale com o teto normal e com teto 10, que força o caminho de reserva.
  - **L02:** `carregarVinculosDeProducao` dá as mesmas agendas e comandas, **na mesma ordem**, que a versão anterior copiada no teste. São 42 comparações: 2 fixtures × 7 períodos × tetos 20.000, 200 e 0. Nada de outra empresa.
  - **L03:** a fixture traz de fato, de fora do período, recibo exato, com caixa e espaços, com substring, PK estável sem snapshot, depois e antes do período, comanda não fechada e comanda estornada.
  - **L04 (leituras):**
    - antes, o mês fazia vários lotes com `ilike`; agora faz uma leitura e nenhum filtro no snapshot;
    - com teto 10, faz os mesmos lotes de antes;
    - a loja nova usa o atalho;
    - um período sem atendimento concluído não lê comandas.
  - **L05, controles negativos:**
    - a leitura em ordem invertida dá as mesmas comandas em outra ordem, e a impressão muda;
    - tirar da leitura um recibo de fora do período muda a ocupação de outubro;
    - mudar esse recibo na fixture também muda.
  - Medição de equivalência também no Postgres local: o sha256 da resposta da ocupação é igual antes e depois nas três empresas medidas.
- **Medição antes e depois.** "Antes" é o commit 3285f06 (D-096); "depois" é este código. Mesma máquina e mesma sessão.
  - **Postgres local** (`hopeos_d096_medicao`, cluster 16, migrations 001–028; não é produção):
    - O código real da rota (`loadOccupancyInsights`, mês de 01/11 a 29/11) roda com um cliente falso do supabase-js que traduz as chamadas do PostgREST para SQL (`pg`, pool de 12 conexões).
    - "Banco" é a soma do tempo de cada consulta; "total" é o tempo da rota.
    - Sem rede, PostgREST nem autenticação.
    - Além do volume da D-096, duas empresas novas de medição, com 40 atendimentos por dia em 520 e em 700 dias.

    | Empresa (comandas fora do período) | Versão | Consultas (com `ilike`) | Fora do período: consultas / ms / bytes | Banco | Total da rota | Mediana de |
    |---|---|---|---|---|---|---|
    | D-096 (3.000) | antes | 52 (30) | 31 / 3.025 ms / 12,8 KB | 3.085 ms | 3.093 ms | 7 |
    | D-096 (3.000) | depois | 25 (0) | 4 / 14,1 ms / 333 KB | 75 ms | 83 ms | 7 |
    | D-097 nº 1 (19.600) | antes | 52 (30) | 31 / 10.510 ms / 12,8 KB | 10.823 ms | 10.815 ms | 3 |
    | D-097 nº 1 (19.600) | depois | 41 (0) | 20 / 323 ms / 2,18 MB | 685 ms | 682 ms | 3 |
    | D-097 nº 2 (26.800, acima do teto) | antes | 52 (30) | 31 / 13.119 ms / 12,8 KB | 13.471 ms | 13.455 ms | 3 |
    | D-097 nº 2 (26.800, acima do teto) | depois | 72 (30) | 51 / 14.455 ms / 2,22 MB | 14.821 ms | 14.791 ms | 3 |

    - **Leitura:**
      - no volume da D-096, o banco da ocupação cai de 3,1 s para 75 ms (−98%), e as consultas de 52 para 25;
      - com 19.600 comandas fora do período, cai de 10,8 s para 0,69 s;
      - acima do teto, fica 10% pior, pelas 20 páginas lidas e descartadas.
    - **Custo novo:** bytes. A leitura traz cerca de 110 bytes por comanda fora do período, contra quase nada antes. No volume da D-096 são +320 KB por abertura, entre o banco e a API, e não para o navegador.
  - **Em memória** (`backend/scripts/medir-painel.js`, volume da D-071, 12 rodadas e 3 aquecimentos):
    - modo `rotas`, `/insights/occupancy`, mediana (p25–p75): admin de 227 ms (196–244) para **31 ms** (27–33); recepção de 214 ms (209–223) para **25 ms** (24–26). A resposta tem os mesmos 3.114 bytes;
    - as outras rotas ficaram iguais, dentro da variação;
    - modo navegador, tempo do toque em "Painel" até ficar pronto, mediana (p25–p75): gestor (admin) de 412 ms (365–443) para **191 ms** (180–203); recepção de 366 ms (341–414) para **135 ms** (124–158). As requisições (6 e 3) e os bytes (13.639 e 4.251) são os mesmos;
    - a ocupação era a maior rota da abertura (D-096). Agora a maior é `/painel/resumo`, com cerca de 63 ms.
- **Testes:**
  - **Offline:** 734/734 em 46 suítes e 146 em `node:test`: os 141 de antes, mais os 5 novos, com 1 ignorado como antes. Nenhuma asserção existente foi alterada. Também seguem verdes `eventos-producao`, `ocupacao-realizada`, `cockpit` e `painel-desempenho`.
  - **E2E inteiro, com a trava:** 68/68 verdes, depois do merge do ajuste do E2E `dashboard` da base.
  - **Gate SQL:** não rodado. Nada de SQL, migration ou RPC foi tocado.
- **Riscos e limites:**
  - Produção não medida: rede, PostgREST e plano do Supabase seguem **DESCONHECIDOS**. As 20 páginas sequenciais custam 20 idas e voltas ao PostgREST, que o Postgres local não mostra.
  - O volume transferido entre o banco e a API cresce com o histórico fora do período até o teto: cerca de 2,2 MB no limite. Acima dele, o custo é o de antes mais as páginas descartadas.
  - A equivalência supõe ids de agenda em UUID canônico (coluna `uuid`). Um id com `%` ou `_` seria curinga no `ilike` e texto comum aqui. Isso não ocorre no banco.
  - **Achado (PARCIAL, já existia e foi mantido de propósito):** o atalho de menos de 50 comandas fora do período usa identidade exata, e os lotes usam substring. Só muda a busca de candidatas, porque o motor confere a identidade exata depois. Não foi uniformizado aqui, para não mudar resultado.

## D-098 — A regra de comissão e a taxa da assinatura ficam gravadas na cobrança paga (migration 029)
- **Autorização:** Platform Owner, 2026-11-29: "Migração aprovada" (migration 029). **Regra de negócio do dono:** "alterar comissões ou preços não altera o passado, só o futuro".
- **Problema (E06 da P0, REAL):** a comanda já grava preço, comissão e taxa no item. A assinatura não: `AssinaturaComissaoEngine` relia `comissao_regra`, `comissao_percentual` e `comissao_fixa_centavos` do plano atual, e a composição relia `taxa_pct`/`taxa_fixa_centavos` da forma atual. Editar o cadastro reescrevia ciclos passados, inclusive os liberados, e subia o saldo a pagar (F21, F21b; Red Team R-03).
- **Migration 029 (`029_assinatura_cobranca_regra.sql`):**
  - colunas nulas em `assinatura_cobrancas`: `comissao_regra`, `comissao_percentual`, `comissao_fixa_centavos` (tipos e checks do plano, 021), `taxa_pct`, `taxa_fixa_centavos` (tipos da forma, 001), `regra_gravada_em timestamptz`, `regra_origem` (`pagamento` | `migracao_029`); check `assinatura_cobrancas_regra` para a coerência (regra só em cobrança paga, combinação igual à do plano);
  - **onde a regra é gravada:** o pagamento não tem RPC; o backend insere a cobrança já "paga" (`routes/assinantes.js`, `registrarPagamento`). O gatilho `trg_assinatura_cobranca_regra` (before insert or update) grava a regra do plano e a taxa da forma lidas **no banco, na mesma transação**, quando a cobrança vira paga, e ignora o que vier nesses campos. O backend também manda os mesmos campos (para o banco em memória do dev, que espelha o gatilho);
  - **imutável:** depois de paga, regra, taxa, origem, `estado` e `forma` não mudam (erro `55000`, como o ledger da 009). Observação continua editável;
  - **backfill:** as cobranças já pagas recebem o cadastro **atual**, com `regra_origem = 'migracao_029'`. Forma que não está mais cadastrada: regra gravada, taxa nula.
- **Motores:** `unidadesDeComissao` usa a regra e a taxa da cobrança. Sem regra gravada (ciclo ainda não pago) ou sem taxa gravada (forma sem cadastro no pagamento), usa o cadastro atual e marca a unidade `regraProvisoria: true`; `relatorioPorPlano` conta `ciclosRegraProvisoria` e a composição devolve `cobrancasRegraProvisoria` e `regraProvisoria`. Ganhos, saldo e composição herdam isso (todos passam por `unidadesDeComissao`). `GET /cockpit/composicao` passa a ler as colunas novas.
- **Testes:** `gate_029.sql` (8 blocos: grava no pagamento e ignora o cliente; editar plano e forma depois não muda a paga; a paga depois usa o novo; imutável; pendente sem regra e pendente → paga grava; forma sem cadastro; check; controle negativo sem o gatilho; acesso). `backfill_029.sh` aplica 001–028, grava cobranças como a 022 e depois a 029. F21 e F21b invertidos (sem `[INCONSISTENTE]`, com controle negativo das cobranças sem regra), F21c novo (paga antes da edição: 40%; depois: 50%). A03b no gate de assinantes.
- **Limitações (PARCIAL):**
  - o backfill usa o cadastro do dia da migração: se o plano ou a forma foram editados antes da 029, o valor original se perdeu e não há como reconstruí-lo;
  - `dias_recebimento` (data de liberação) ainda vem da forma atual: editar o prazo da forma muda a data de liberação de ciclo pago ainda não liberado;
  - a tela ainda não mostra o aviso de `regraProvisoria` (o dado está nas respostas).
- **Rollback:** `supabase/rollback/029_down.sql` tira o gatilho, a função, o check e as colunas; os valores gravados se perdem e os motores voltam a ler o cadastro atual (tudo `regraProvisoria: true`). Testado no ciclo do `run.sh` e à mão (029 → rollback → 029).
- **Produção:** a 029 só é aplicada no merge na `main` (D-010). Nada foi aplicado em produção.

## D-099 — Contagem cega do caixa para a recepção (sem migration)
- **Autorização:** Platform Owner, 2026-11-29 (aprovou a contagem cega do caixa para a recepção). Substitui, para o esperado antes do fechamento e para o caixa por período, a exceção do E10 registrada no mesmo dia (P0_INVENTARIO, decisão 4: "a recepção vê os valores do caixa").
- **Prática de mercado (blind close):** contar primeiro e ver a diferença depois. É opção de fechamento de caixa em POS de varejo e restaurante (Shopify POS, Lightspeed, Toast, RMH POS) e aplica a segregação de funções: quem conta o dinheiro não é quem vê o esperado nem quem confere a diferença. A redação exata de cada fornecedor não foi conferida nesta sessão (DESCONHECIDO); a decisão do dono não depende dela.
- **Regra de permissão:** a gestão do caixa é **`painel:financeiro`** (admin e gestor; atribuível individualmente pelo proprietário, como hoje). Não foi criada permissão nova: quem tem `painel:financeiro` já vê a receita do dia por forma (`/insights/cashflow`, `/financeiro/resumo`, Cockpit), de onde o esperado se deduz; uma permissão separada daria uma granularidade falsa. Também não muda o catálogo, a tela de permissões nem o `PERMISSOES.md`. O `/caixa/periodo` mostra o saldo de cada dia, inclusive o de hoje, por isso segue a mesma permissão.
- **Servidor (fonte de verdade):**
  - `GET /caixa/fechamento` sem `painel:financeiro` responde `contagemCega: true` com só `data`, `fechado`/`persistido`, `fundoTrocoCentavos` (o que a pessoa digitou), `ajustes.itens` lançados pela própria pessoa, `quantidadeComandas`, `quantidadeFechamentos` e `ultimoFechamento`. O `contadoDinheiroCentavos` da consulta é ignorado. Antes de fechar, `ultimoFechamento` é `null`: sem esperado, diferença, totais por forma, líquido, taxa, gorjeta, estorno nem saldo. Depois de fechar, `ultimoFechamento` traz o **resultado gravado** (esperado, contado, diferença, justificativa, `desatualizado`), nunca o esperado de agora.
  - `POST /caixa/fechamentos` sem `painel:financeiro` responde o fechamento sem `totalBrutoCentavos` (esperado, contado e diferença, sim).
  - `GET /caixa/periodo` passa a exigir `painel:financeiro` (403 para a recepção).
  - Com diferença ≠ 0, `observacao` (já existente em `caixa_fechamentos`, até 500 caracteres pela 010) é obrigatória, com 5 caracteres no mínimo: senão 422 `JUSTIFICATIVA_OBRIGATORIA`, sem o valor. Vale para todos os papéis. Sem diferença, é dispensada.
  - Para a recusa não servir de teste para achar o esperado, depois de 3 recusas da mesma pessoa no mesmo dia a justificativa passa a ser exigida sempre (PARCIAL: contagem em memória, zera no restart e não é compartilhada entre instâncias).
  - Gestor e admin continuam vendo tudo, sempre. Token legado e integração seguem a ação ampla (`relatorios:full`).
- **Precisa de você:** o Cockpit (`painel:financeiro`) ganha o alerta `diferenca_caixa:<data>` para o fechamento mais recente de cada um dos últimos 7 dias com diferença ≠ 0: quem fechou (nome em `app_users`), o valor, o contado, o esperado e a justificativa. Fechar de novo o dia sem diferença tira o alerta. A recepção não recebe o Cockpit.
- **Tela:** a recepção não vê o seletor de período; conta, digita e fecha; depois vê "Conferido: diferença R$ X". Campo "Justificativa" no formulário (vai para `observacao`). O cartão Caixa mostra "Aberto"/"Fechado" sem valor. `CACHE_NAME` `hope-os-shell-v1-99-caixa-cego`.
- **Testes:** `caixa-cego-gate.test.js` (9, com mutação: liberar o esperado e tirar a justificativa derruba 6), M10 do `p0-acesso-matriz` reescrito (sem `[INCONSISTENTE]`, com controle negativo por `recepcaoFin` e gestor), H03, K03, K06, CX06 e U11 ajustados; E2E `caixa-cego` novo; `caixa`, `caixa-periodo` e `finops` passam a usar o admin.
- **Fora (exige migration ou decisão):** tolerância de diferença por salão (sem coluna para guardar o limite); registro durável das tentativas recusadas; impedir que a recepção feche de novo um dia já fechado (hoje fecha, e o novo vale; o alerta mostra o último).

## D-100 — P0.1: correções pequenas e seguras (sem migration)
- **Autorização:** Platform Owner aprovou o roadmap da P0 (P0_INVENTARIO §4, ordem 1). Esta entrega é só a parte que não exige decisão nova nem migration. A trava do percentual do plano com ciclo pago (R-03) foi resolvida pela D-098.
- **PII no log do erro 500 (M13, U17; MÉDIO → resolvido):**
  - `errors.js` ganha `resumoErroParaLog(err)`: devolve só `code=… name=… stack=<frames>`. A mensagem, `detail`, `details`, `hint` e a primeira linha da pilha (que é "Nome: mensagem") ficam de fora; `code` e `name` só passam se forem curtos e sem espaço.
  - `app.js` (handler de erro) e `routes/index.js` (parte do `/painel/resumo` que falha) logam `[status] req=<id> <método> <rota> code=… name=… stack=…`. Nenhum `console.error` recebe mais o objeto de erro inteiro nesses dois pontos.
  - `23505` e `23514` sem tratamento da rota (erro sem status de aplicação) deixam de ser 500: viram **409 `REGISTRO_DUPLICADO`** e **422 `DADO_INVALIDO`**, com texto genérico e `details: null`; a resposta nunca leva o texto do banco. O aviso do 4xx ganha o código do Postgres (`(pg 23505)`) para diagnóstico. As rotas que já tratam o caso (`createAppError`, p. ex. `PLANO_NOME_DUPLICADO`) não mudam. Outros códigos (23503, 22P02 …) continuam 500 genérico.
  - Mudança de contrato visível: um erro de unicidade que antes aparecia como 500 `INTERNAL_ERROR` agora é 409. O RT-10 do agendamento público não muda (a rota tem tratamento próprio).
- **Limite de 92 dias em `/insights/occupancy` e `/insights/margin`:** eram 366. Mesma regra e mesmo erro das Comandas e do caixa por período: **422 `RANGE_TOO_LONG`** (`details.maxDias: 92`). Antes era 400 `INVALID_DATES`; datas inválidas ou invertidas continuam 400 `INVALID_DATES`. Consumidores conferidos: a PWA (`dashboard.js`, seletor de período limitado a 92), `medir-painel.js` (mês até hoje), os E2E (período do Painel) e os testes (no máximo 31 dias). Nenhum pede mais de 92 dias. `/insights/cashflow` (`days`, máx. 90) e as demais rotas `/insights/*` não aceitam período. O motor `occupancy.datasDoPeriodo` mantém o teto próprio de 366 (chamada interna).
- **RT-13 (U16):** `CAMPO_LIVRE` do `redteam-gate` agora reconhece `titulo`, `porque`, `botao`, `quem`, `rotulo`, `detalhe` e `erro` (com limite de palavra, para não acusar `var(--md-error)`). A varredura ampliada achou 17 interpolações e **nenhuma sem escape**: todas são constante, número, literal ou valor já passado por `escapeHtml` na linha de origem. Cada uma entrou em `EXCECOES` com a justificativa. Nenhum template foi alterado.
- **Doc de contrato (C07):** `METRICAS_DASHBOARD.md` explica os três significados de `ocupacaoPct` (realizado, grade com reservas, média do salão), por objeto, e qual campo usar em cada uso. Valores e nomes da API não mudaram; a renomeação fica para a P4.
- **Testes:** M13 reescrito (sem `[INCONSISTENTE]`: WhatsApp, `detail`, `hint` e mensagem do banco ausentes do log; linha com req id, método, rota, `code` e `name`; 23505 → 409; controle negativo com o formato antigo), U16 e U17 ajustados, teste 19 do `cadastros-reais-gate` (23505/23514 → 409/422, 23503 e erro de aplicação intactos), J07b do `correcoes-gate` (92 aceito, 93 e 366 → 422, mesmo erro das Comandas), controle negativo do RT-13.
- **Fora:** `API_ACCESS_TOKEN` (M12), ordem de "quem chamar" por papel e `aria-live` (BAIXO, P5/P6) e a renomeação de `ocupacaoPct` (P4).
## D-101 — Meta única do salão e parte do salão pelos itens (sem migration)
- **Autorização:** Platform Owner, 2026-11-29 (P0_INVENTARIO §3, decisões 1 e 3, com as ressalvas R-07, R-08 e N-02 do Red Team).
- **Decisão 1, meta do salão única:**
  - **função única:** `metaDoSalao` em `backend/src/engines/insights/metricasPeriodo.js`. Meta = soma das metas `faturamento` + `produtos` de **todos** os profissionais do mês, inativos incluídos (como o Cockpit já fazia). Realizado = receita do mês (serviços + produtos) até hoje, por `financeiroDoIntervalo` (D-071). Percentual com uma casa; sem bater a meta, no máximo 99,9;
  - **quem usa:** `/gamificacao/meta-salao` (`computeMetaSalao` passou a delegar), `/cockpit` (`faturamento.metaCentavos` e `metaPct`) e `/cockpit/ritmo` (`salao.meta.metaMesCentavos` e o campo novo `salao.percentualMes`);
  - **metas individuais não mudam (N-02):** `faturamento` mede serviços e `produtos` mede produtos (`computeMetas`, ranking, equipe do Cockpit). O produto não conta duas vezes;
  - **fixture P0 (G01):** antes 30% (meta-salao), 56,3% (Cockpit) e "90.000 de 160.000" no ritmo; agora 56,3% nas três rotas (meta 160.000, realizado 90.000);
  - **ressalva R-07:** o percentual exibido de **meses passados muda**: o realizado passa a somar produtos e a venda de quem não tem meta, e a meta passa a somar produtos e a meta de inativos. É informação gerencial, não ledger. A tela de metas (gestão e profissional) mostra a nota "Desde a D-101 (29/11) entram os produtos: o percentual de meses passados pode ter mudado" e passa a dizer "em serviços e produtos".
- **Decisão 3, parte do salão única:**
  - **função única:** `parteSalaoEstornadaDosItens` (mesmo arquivo): o estorno sai da parte do salão pela receita dos **itens estornados** ("valor − comissão"). Usada por `financeiroDoIntervalo.receitaEmpresa` (Desempenho e margem do Cockpit), `FinanceReadModel` (resumo do Painel) e `cotaParte` (contador). Do lado da venda, o cabeçalho da comanda é a soma dos itens por construção (`FinanceEngine`);
  - sem `estornoItens` na entrada, `receitaEmpresa` é null (D-065), nunca a conta antiga do cabeçalho;
  - **fixture P0 (F09):** antes Painel 4.241 e contador 4.256; agora 4.256 nos dois (e na margem do Cockpit). O resumo histórico (`FinanceReadModel`) passa de 9.041 para 9.056;
  - **ressalva R-08:** os 15 da taxa da gorjeta devolvida continuam na ponte (`taxaGorjetaEstornadaCentavos`), como linha explicada **fora** da parte do salão: não são descontados nem somados à diferença. Com o ledger íntegro, a ponte fecha em zero (`diferencaConciliacaoCentavos` = `outraDiferencaCentavos`). Na tela do Desempenho, a linha vem depois de "Parte do salão", com "(fora da parte do salão)"; o gráfico de composição não a desenha.
- **Testes trocados no mesmo PR:** G01, G02 e H01 (sem `[INCONSISTENTE]`; as três rotas dão o mesmo percentual; controles negativos: a conta antiga dá 30% e tirar a meta do inativo move as três rotas juntas para 75%) e F09 (sem `[INCONSISTENTE]`; Painel, Cockpit e contador dão 4.256 e a ponte mostra os 15; controles negativos: a conta pelo cabeçalho dá 4.241 e, sem itens estornados, o motor devolve null).
- **Efeitos legítimos em outros testes (investigados e documentados):**
  - F02, F04, F05, F11, F18 (P0 financeira) e H06 (rotas): os números da parte do salão, da margem e da ponte são a consequência direta da decisão 3 (4.241 → 4.256; diferença 15 → 0; dedução dupla −2.503 → −2.488);
  - Cockpit D05 e D05b: a ponte não usa mais o cabeçalho do estorno. D05 vira parte −300, diferença 0 e taxa da gorjeta 50 à parte; D05b passa a provar que estorno sem itens gravados aparece como diferença sem causa (−6.000), nunca como taxa de gorjeta;
  - Cockpit K02: a fixture tinha o item estornado sem `receita_empresa_centavos` (a 009 exige o campo). O item ganhou os 1.200 do cabeçalho; a asserção não mudou;
  - `ocupacao-leitura-gate` L01: as três impressões do Desempenho por fixture foram regravadas. A fixture grava o item estornado sem `comando_id` (a 009 exige), a rota não o carrega e a falta aparece como diferença sem causa. Conferido que repor só `parteSalao`, `diferencaConciliacao` e `outraDiferenca` pela conta antiga devolve o sha256 anterior;
  - gamificação R01: reescrito para a definição nova (entrada por comandas e estornos, produtos e inativo somam, teto 99,9);
  - gráfico de composição (`dashboard-composicao-gate`): a taxa da gorjeta deixou de ser parcela da ponte; quatro casos ajustados ao contrato novo;
  - E2E `metas`: a meta do salão agora soma toda a venda do salão; o roteiro dá ao colega uma meta de produtos temporária para provar "ainda não batida" e a retira antes de provar "batida". As asserções não mudaram.
- **Não verificável daqui:** `test:finance` e `test:product` (exigem `data/*.json`, PII não versionado) e o gate integrado: DESCONHECIDO.
- `CACHE_NAME` `hope-os-shell-v1-101-meta-parte-salao`.

## D-102 — P1 Dinheiro: realizado acumulado × meta acumulada pela escala (sem migration)
- **Autorização:** Platform Owner, 2026-11-30 ("Ok" para iniciar a P1, item 2 do roadmap da P0, P0_INVENTARIO §4).
- **Rota nova:** `GET /api/cockpit/dinheiro?mes=AAAA-MM` (`painel:financeiro`). Mesmo seletor de mês do Cockpit (D-092): mês corrente até hoje; mês passado até o último dia; mês futuro ou inválido, 422 `INVALID_MONTH`. Tenant só do token. Devolve `geradoEm` (hora da leitura, §29).
- **Motor puro:** `backend/src/engines/insights/dinheiroMes.js` (`computeDinheiroMes`).
  - **Série diária:** um ponto por dia do mês com `realizadoDiaCentavos`, `realizadoAcumCentavos` (null depois de hoje) e `metaAcumCentavos`. O realizado é a base única de `financeiroDoIntervalo` (D-071, D-101): itens líquidos das comandas fechadas menos os itens dos estornos, venda no dia da comanda e estorno no dia do estorno (D-013). O acumulado cai no dia de um estorno. O último ponto é igual à receita do mês (o gate prova).
  - **Meta acumulada ponderada pela escala (E04):** meta do mês = `metaDoSalao` (D-101). Distribuída pelos **minutos** de trabalho de cada dia: soma, entre os profissionais ativos, dos minutos da escala dele (`periodosDoDia`); sem escala própria, os minutos de expediente da unidade. Sem profissional ativo, o expediente da unidade uma vez. Sem nenhum minuto no mês, dias corridos (a `nota` diz). `metaAcum(d) = round(meta × pesoAté(d) ÷ pesoTotal)`; o último dia fecha exatamente na meta.
  - **Limite declarado (I-10):** a linha usa a escala e as metas cadastradas hoje; num mês passado, mudar a escala muda a linha. A `nota` diz. Sempre `estimativa: true`. Inativo não pesa nos minutos, mas a meta dele continua somando (D-101).
  - **Categorias que somam o realizado:** serviços (avulso), produtos e estornos (negativo), pelos itens. `conciliacao.diferencaCentavos` mostra quando os itens não fecham com o cabeçalho das comandas (num banco íntegro, zero).
  - **Ao lado, não somam:** assinatura recebida (cobranças pagas no mês, líquidas da taxa, `assinaturaDoMes` da D-091); MRR como fotografia de hoje, só no mês corrente (mês passado: null com motivo); pacotes e taxa cobrada do cliente: `indisponível` com motivo (sem fonte no schema 001–029, X10/X11).
- **Tela:** bloco "Realizado × meta acumulada" na folha Dinheiro (`js/ui/painelDinheiro.js`). Número grande do realizado; "de R$ X esperado até hoje · %"; diferença acima/abaixo; gráfico SVG de duas linhas (realizado cheia, meta tracejada: a forma do traço separa, não só a cor), com `aria-label`; categorias; "Ao lado (não somam)"; "Ver dia a dia" em tabela; "Atualizado às HH:MM". Carrega **só quando a folha abre** (D-093), guardado por mês. A recepção não chama a rota.
- **Testes:** `dinheiro-mes-gate` D01–D13 (números à mão; controles negativos: mudar a escala muda a meta até hoje, cabeçalho torto aparece na conciliação; RBAC 403/401; isolamento de tenant; mês inválido, futuro e passado). E2E `painel-dinheiro` (dados reais do dev, rota controlada para sem meta, conciliação torta e HTML escapado, controle negativo do conferidor, recepção). `painel-sob-demanda`: `/cockpit/dinheiro` entrou na lista de rotas que não podem sair na abertura do Painel.
- **Fora:** projeção do fim do mês (segue a do Cockpit, I-11), meta acumulada por profissional, snapshot da escala histórica (exige migration). `CACHE_NAME` `hope-os-shell-v1-102-dinheiro-mes`.

## D-103 — Meta de mês fechado não muda (sem migration)
- **Autorização:** Platform Owner, 2026-11-30 ("Etapa 1 aprovada"), depois da análise de boas práticas do histórico de metas.
- **Regra:** mês fechado = todo mês anterior ao mês atual no fuso do salão (`APP_TIMEZONE`). `PUT /api/metas` recusa criar, alterar ou remover meta de mês fechado com 422 `MES_FECHADO`, sem gravar nada. Mês atual e futuros continuam editáveis. Sem prazo de tolerância depois da virada do mês.
- **Tela:** `GET /api/metas` devolve `mesFechado`; a tela de metas mostra "Mês fechado: as metas deste mês não podem mais ser alteradas." e desliga os campos, "Sugerir" e "Salvar". O servidor é quem garante.
- **Testes:** gamificação M09b (criar, alterar, remover e ano anterior recusados; controle negativo: mês atual e futuro aceitam; 23:59 de 30/06 em São Paulo ainda é junho). Caracterização P0 H02 trocada no mesmo PR (antes: "mês passado é editável, sem trava"). E2E `metas`: mês fechado só leitura e recusa do servidor; mês atual volta a editar. M05–M09 e M14 fixam o relógio em junho, o mês da fixture.
- **Limite:** dentro do mês, a alteração ainda sobrescreve sem histórico; o histórico, a meta original e o motivo vêm na D-104 (migration 030).
- `CACHE_NAME` `hope-os-shell-v1-103-metas-mes-fechado`.

## D-104 — Histórico das metas, motivo depois do dia de corte e meta original (migration 030)
- **Autorização:** Platform Owner, 2026-11-30 ("etapa 2 migração aprovada; dia do corte aprovado (configurável)"). Etapa 2 da análise de boas práticas do histórico de metas; a etapa 1 é a D-103.
- **Migration 030** (`supabase/migrations/030_metas_historico.sql`, rollback `supabase/rollback/030_down.sql`):
  - `metas_historico`: um registro por mudança (`criacao`, `alteracao`, `remocao`, `migracao_030`), com valor anterior e novo, motivo (até 500), `actor_id`, `pelo_app` e `created_at` (`clock_timestamp()`). **Só inclusão:** update, delete e truncate falham (mesmo padrão do ledger da 009); o `service_role` só tem select e insert. RLS ligada, sem acesso de `anon` e `authenticated`.
  - **Gatilho `trg_metas_historico` em `metas`:** registra toda mudança, venha do app ou de SQL direto. Mudança para o mesmo valor não gera registro. Por SQL direto, o registro fica com `actor_id` null e `pelo_app` false.
  - **RPC `meta_definir`** (security definer, só `service_role`): confere o vínculo ativo do autor com a empresa e o profissional da empresa, trava a chave (advisory lock) e grava a meta com o motivo e o autor numa transação só (passados ao gatilho por `set_config` local, limpos no fim).
  - `empresas.metas_dia_corte` (1–28, padrão 10).
  - **Backfill:** cada meta existente ganha um registro `migracao_030` com o valor de hoje. As alterações anteriores à 030 não foram registradas e não podem ser reconstruídas.
- **Regras do backend:**
  - meta original de (profissional, mês, tipo) = o valor do primeiro registro; retirar e recriar no mesmo mês não muda a original. `GET /api/metas` devolve `alvoOriginal`, `revisada`, `diaCorte` e `exigeMotivo`;
  - depois do dia de corte (no fuso do salão), mudar a meta do **mês atual** exige motivo: 422 `MOTIVO_OBRIGATORIO`, sem gravar. Mês futuro não exige. Pedido que não muda nada (mesmo valor, remover o que não existe) não grava nem pede motivo;
  - `GET /api/metas/historico?mes=&profissionalId=` (`metas:ver`): linha do tempo com autor (nome, sem e-mail), motivo e `reducaoTardia` (redução ou remoção dentro do mês depois do corte cadastrado hoje). O profissional vê só o dele;
  - `PATCH /api/empresa` aceita `metasDiaCorte` (1–28; `empresa:configurar`).
- **Tela:** campo "Motivo da mudança (obrigatório depois do dia X)" quando o servidor exige; "Meta revisada no mês · original R$ X"; "Histórico das alterações" (carrega ao abrir); "Dia de corte" para quem configura a empresa.
- **Testes:** `gate_030.sql` (7 blocos: corte 1–28; criar/alterar/mesmo valor/remover pela RPC com autor e motivo; SQL direto registrado sem autor e sem vazar o motivo; imutável; RPC recusa autor de outra empresa, profissional de outra empresa e motivo longo; permissões; controle negativo com o gatilho desligado). `backfill_030.sh` (base `migracao_030`, sem duplicar ao reaplicar, alteração seguinte a partir da base). `metas-historico-gate` H01–H11 (motivo antes e depois do corte, mês futuro, remover e recriar, linha do tempo, permissões e tenant, tamanho do motivo, corte configurável com controle negativo, mês fechado). E2E `metas`: corte em 1 pela tela, recusa sem motivo, revisada com a original, histórico com autor, motivo e redução tardia. Testes e E2E que gravam meta do mês atual passaram a mandar motivo (o E2E roda na data real).
- **Limites:** a marcação de redução tardia usa o corte cadastrado hoje; durante o deploy (migration e API sobem juntas), a leitura do histórico tolera a tabela ausente e devolve vazio.
- `CACHE_NAME` `hope-os-shell-v1-104-metas-historico`. CLAUDE.md e AGENTS.md: 001–030, 031+ não autorizada.

## D-105 — P2 Saúde financeira: do faturamento à contribuição antes de despesas (sem migration)
- **Autorização:** Platform Owner, 2026-11-30 ("Continuar", depois do merge da P1 e das D-103/D-104; item 3 do roadmap da P0, P0_INVENTARIO §4). Regras da P0: financeiro §7 item 5 e decisões 3 e 6 do dono.
- **Fonte única:** `cascataFinanceira` (`metricasPeriodo.js`) passa a ser a conta do faturamento à parte do salão; `computeDesempenhoSalao.resultadoFinanceiro` delega a ela (saída idêntica: os sha256 do `ocupacao-leitura` não mudaram).
- **Rota nova:** `GET /api/cockpit/saude?mes=AAAA-MM` (`painel:financeiro`; mesmo seletor de mês do Cockpit; tenant do token). Motor `saudeFinanceira.js`:
  - cascata: faturamento → comissões → taxas das maquininhas pagas pelo salão → custo dos produtos → (diferença a conferir, só se houver) → **parte do salão** → assinaturas recebidas (cobrança paga no mês, líquida da taxa) → comissão das assinaturas → **contribuição antes de despesas**;
  - **sem dedução dupla (E05):** a parte do salão já é líquida de comissão, taxa e custo; nada é deduzido de novo. O gate prova que a parte do salão é a mesma do Desempenho;
  - assinatura com taxa e comissão próprias (`unidadesDeComissao`, regra gravada da D-098); a regra "tabela" lê o % do item do uso; rateio sem atendimento fica com o salão; ciclo aberto = `provisorio`; cobrança sem regra gravada = `regraProvisoria`;
  - despesas, tributos e resultado (lucro): `indisponivel` com motivo (sem cadastro de despesas; tributos dependem do contador, decisão 6);
  - taxas por pagador: salão (itens + assinaturas) × profissional (gorjetas); taxa da gorjeta devolvida à parte (R-08);
  - recebido nas comandas à parte, com "Não é lucro".
- **Tela:** bloco "Saúde financeira do mês" na folha Dinheiro (`js/ui/painelSaude.js`), carregado só ao abrir a folha (D-093). Recepção não chama.
- **Testes:** `saude-financeira-gate` S01–S11 sobre a fixture da P0 (ledger dos motores reais; números à mão; controles negativos: dedução dupla daria outro número, sem o item do uso a comissão "tabela" some, cabeçalho torto vira "Diferença a conferir", ciclo encerrado deixa de ser provisório; RBAC, tenant, mês). E2E `painel-saude`; `painel-sob-demanda` vigia `/cockpit/saude`.
- **Limites:** custo de produto devolvido ao estoque continua deduzido (F07, nota na linha); a assinatura usa a base de caixa (cobrança paga), não competência. `CACHE_NAME` `hope-os-shell-v1-105-saude-financeira`.

## D-106 — P3 Extratos unificados: analítico = sintético, mês de referência e id do profissional (sem migration)
- **Autorização:** Platform Owner, 2026-11-30 ("Implementar o próximo item"; item 4 do roadmap da P0, P0_INVENTARIO §4: E06 e X02, X03, X05).
- **Extrato analítico do profissional** (`extratoDoProfissional`, `ganhos.js`): uma linha por lançamento que compõe o ganho do mês, com `profissionalId`: comissão de cada item vendido (+) e estornado (−), gorjeta líquida de cada comanda (+) e estornada (−), comissão de assinatura liberada no mês por ciclo (+). A soma é o total de `computeGanhos`; `/relatorios/meus-ganhos` devolve `extrato` com `confereComTotal`. Tela de Ganhos: "Ver extrato do mês".
- **Estorno separado (X02):** a linha `estornos` dos ganhos passa a ser só a comissão estornada; a gorjeta estornada vai para a linha nova `estornosGorjeta` ("Gorjetas estornadas"). O total não muda.
- **Mês de referência (X05):** vales, pagamentos e estornos de pagamento entram no mês do `referencia_mes` gravado (010); sem ele, no mês da data. O estorno de pagamento segue o mês do pagamento que desfaz. O saldo histórico (`computeSaldoComissao`) não muda. Rótulos: "Pagamentos deste mês" e "pagos e vales deste mês (pelo mês de referência)".
- **Id do profissional (X03):** o analítico do contador (`listServicosPrestados`) traz `profissionalId` em cada linha; o CSV ganhou a coluna "ID do profissional" (no fim, sem mudar a ordem das demais).
- **Testes trocados no mesmo PR:** P0 X02, X03, X04 e X05 (sem `[INCONSISTENTE]`; controles negativos: sem a gorjeta estornada os dois lados mudam juntos; pelo nome os homônimos continuam fundidos; sem `referencia_mes` o pagamento volta ao mês da data); X02b novo (assinatura liberada no analítico = total). Ganhos G05: estorno separado e extrato com o mesmo total e o id. E2E `ganhos`: extrato soma o total e traz a gorjeta.
- **Fora:** vínculo do pagamento a um extrato específico (exige migration); gorjeta e assinatura no arquivo do contador (o relatório é de serviços prestados/cota-parte). `CACHE_NAME` `hope-os-shell-v1-106-extratos`.

## D-107 — P4 Capacidade: escala da época pela trilha e contribuição por hora disponível (sem migration)
- **Autorização:** Platform Owner, 2026-11-30 ("Iniciar P4"; item 5 do roadmap da P0, P0_INVENTARIO §4; capacidade I-04, I-06, C08).
- **Escala histórica** (`backend/src/engines/escalaHistorica.js`): a escala semanal de uma data passada é reconstruída a partir da de hoje, desfazendo, do mais novo para o mais antigo, cada `semanal_definir` da trilha imutável `disponibilidade_eventos` (013/023) feito depois da data (dia local; a troca vale a partir do dia em que foi feita). Vale para profissional e unidade. Exceções (folga, bloqueio, ausência, horário do dia) continuam as gravadas hoje.
  - Usada por `/insights/occupancy` (só quando o período inclui dias passados; a previsão segue a escala de hoje), `/cockpit` e `/cockpit/desempenho` (`SupabaseRepository.anexarEscalaHistorica`).
  - **Cobertura:** cada profissional×dia traz `fonteEscala` (`reconstruida` quando a data é igual ou posterior ao evento mais antigo da trilha; senão `estimada`, com a escala mais antiga conhecida). A soma traz `coberturaEscala` (dias com capacidade, reconstruídos, estimados) e `capacidadeHistoricaEstimada` passa a ser verdadeiro só quando algum dia com capacidade foi estimado (era sempre `true`). Texto da tela: "Parte das datas é anterior ao histórico de escalas: usamos a escala mais antiga conhecida."
- **Contribuição por hora disponível** (experimental, `contribuicaoPorHoraDisponivel` no Desempenho): parte do salão (serviços e produtos, pelos itens com estornos) só de quem teve capacidade no período ÷ horas disponíveis; a parte de quem não tinha escala aparece à parte (`parteSalaoForaDoEscopoCentavos`) — mesmo escopo nos dois lados (I-06). Sem horas: `null` com motivo. A tela mostra a linha como "Experimental".
- **Testes:** `escala-historica-gate` H01–H08 (dia antes e depois da troca; controle negativo sem a trilha; duas trocas em cadeia; dia local do evento; cobertura antes e depois do início da trilha; unidade; contribuição por hora com escopo e controle negativo; HTTP `/insights/occupancy`). Caracterizações P0 trocadas: C03c (cobertura real), C05 (com a trilha, a escala da época), C08 (o indicador existe). `ocupacao-leitura` L01: as 16 impressões foram regravadas; conferido que, tirando só `coberturaEscala`, `fonteEscala` e `contribuicaoPorHoraDisponivel`, todas voltam às anteriores (nenhum número mudou). E2E `ocupacao-realizada`: texto novo do aviso.
- **Fica para depois:** renomear `ocupacaoPct` por objeto (I-03, documentado na D-100), recortar o dia corrente pelo relógio (I-05), simulador por hora disponível (I-07), vigência de exceções. `CACHE_NAME` `hope-os-shell-v1-107-escala-historica`.

## D-108 — P5 Contrato único de insight no servidor (sem migration)
- **Autorização:** Platform Owner, 2026-12-01 ("Iniciar P5"; item 6 do roadmap da P0, P0_INVENTARIO §4; acesso-ux-insights §2, E08).
- **Adaptador comum** (`backend/src/engines/insights/contratoInsight.js`) sobre os motores que já existem — nenhum motor novo, nenhuma conta nova. Cada insight tem os 11 campos da P0, em chaves estruturadas:
  - `id` da ocorrência (`tipo:o-que-identifica@dia`); `evidencia` [{ rotulo, numero, unidade }] (`numero`, não `valor`: a matriz M07/M08 trata "valor" como dinheiro); `recorte` { de, ate, escopo };
  - `impacto` { centavos, base, estimativa } ou { centavos: null, motivo }; **sem `painel:financeiro`, nenhuma chave de valor** (só o motivo);
  - `urgencia` { nivel, ordem }; `confianca` { nivel, motivo } declarada pela regra de cada motor (ex.: intervalo do próprio cliente = alta, do salão = baixa);
  - `acao` { rotulo, tipo: navegar | contato, destino }; `autorizacao` { permissao, executaSozinho: false, exigeConfirmacao: true };
  - `validade` { ate } (o dia; diferença de caixa vale 7 dias); `deduplicacao` { tema, chave }; `metricaSucesso` { descricao, indicador }.
- **Onde:** `GET /api/cockpit` devolve `insights` (alertas, deduplicados) e cada alerta ganha `tema`, `evidencia` e `impactoBase`; as Oportunidades (`/insights/oportunidades` e `/painel/resumo`) devolvem `insights` (recompra e sem horário). Os campos antigos continuam (tela e E2E os leem).
- **Deduplicação no servidor** (`deduplicar`): mesmo tema vira um; fica a maior urgência (empate: o primeiro) e herda o impacto; ordem por urgência, impacto e chegada. O mapa de temas passou para o servidor; a tela usa `a.tema` e mantém o mapa local só de reserva.
- **Testes:** `contrato-insight-gate` C01–C05 (11 campos, nada executa sozinho, id por ocorrência, deduplicação com controle negativo, sem valor sem financeiro, confiança). Caracterizações P0 trocadas: U10, U12, U13. Matriz M08: os três caminhos de impacto entram na lista do financeiro. `painel-desempenho` D01: a impressão das Oportunidades é conferida sem `insights` (o resto segue idêntico ao código anterior à D-096). Oportunidades O06/O07.
- **Fica de fora:** registro de execução e medição real da métrica de sucesso (exigem tabela, 031+ não autorizada); as pendências do Painel (caixa, confirmar, chamar) continuam montadas no cliente a partir de dados que ele já tem. `CACHE_NAME` `hope-os-shell-v1-108-contrato-insight`.

## D-109 — P6 Preferências do Painel por intenção, no aparelho (sem migration)
- **Autorização:** Platform Owner, 2026-12-01 ("Iniciar P6 opção A"): preferência guardada no aparelho (`localStorage`), sem migration. A opção B (no servidor, migration 031) fica para quando houver demanda de levar a preferência entre aparelhos.
- **O que faz** (`js/ui/painelPreferencias.js`, chamado por `painelBento.atualizarCartoes`): "Personalizar o Painel" abaixo da grade, com "Mostrar" e "Fixar no topo" por cartão e "Voltar ao padrão".
  - Chave `hopeos.painel.preferencias.v1:<empresa>:<usuário>`: outra pessoa no mesmo aparelho começa do padrão; trocar de salão também.
  - "Precisa de você" é sempre o primeiro e não pode ser escondido (os alertas urgentes moram nele). Fixados vêm logo depois, na ordem padrão; o resto segue a ordem padrão.
  - A preferência só esconde a mais: um cartão que o papel não vê continua escondido pela regra de acesso, e a lista de ajuste só mostra os cartões que o papel vê. Esconder não tira acesso: atalhos continuam abrindo a folha.
  - Sem armazenamento (navegação privada, cota): vale só na tela aberta, sem erro.
- **Testes:** E2E `painel-preferencias` (Precisa de você travado, esconder e fixar, chave por pessoa, atalho para folha escondida, persistência ao recarregar, outra pessoa no mesmo aparelho não herda, "Voltar ao padrão" devolve a ordem — controle negativo do conferidor de ordem —, 390 px, 44 px). Caracterização P0 U08 trocada (era `[AUSENTE]`). E2E `painel-bento`, `painel-sob-demanda`, `dashboard` verdes.
- **Roadmap da P0:** com a D-109, os itens 0 a 7 do P0_INVENTARIO §4 estão entregues (D-100 a D-109). `CACHE_NAME` `hope-os-shell-v1-109-preferencias-painel`.

## D-110 — Revisão da documentação após o roadmap da P0 (sem migration, sem código)
- **Autorização:** Platform Owner, 2026-12-01 ("Atualizar documentação, seguindo as melhores práticas e de forma mais inteligente").
- **Problema:** depois das D-098 a D-109, `PROJECT_STATE.md`, `INDEX.md`, os READMEs, `CODEX.md` e as skills ainda diziam "001–027" e "028+ não autorizada", `ROTAS.md` não listava três rotas novas e o estado de produção tinha parado em 2026-11-23.
- **Feito:** estado de produção conferido só por leitura em 2026-12-01 (`list_migrations` 001–030; saúde da API, do banco e da PWA 200); faixa trocada para 001–030 e "031+ não autorizada" em todos os documentos que a repetem; `ROTAS.md` ganhou `/cockpit/dinheiro`, `/cockpit/saude` e `/metas/historico` (173 rotas, mantidas as notas manuais da D-099); `API_CONTRACT.md` documenta as rotas novas, `MES_FECHADO`, `MOTIVO_OBRIGATORIO`, `metasDiaCorte` e o contrato único de insight; `PROJECT_STATE.md`: cabeçalho, tabela de produção, linha do Painel por intenção, rótulos das entregas (PR mesclado, não "branch"), PRs abertos, contagem de roteiros E2E (72), pendências e handoff.
- **Não reconferido:** o commit em produção da API no Render (workspace não selecionado nesta sessão); o dado de teste em produção; o status de checks obrigatórios na `main`. Ficam marcados como não verificados.
- **Princípio:** `PROJECT_STATE.md` segue como única fonte de estado; os demais arquivos só repetem o que precisa (faixa de migrations) e apontam para ele.

## D-111 — Encerrar proposta substituída e integrar a arquitetura do App Cliente (só documentação)
- **Autorização:** Platform Owner, 2026-12-01: fechar #53 com comentário, preservar a branch, mesclar #115 primeiro e atualizar #67 por merge da `main`, sem reescrever histórico; mesclar quando o CI estiver verde.
- **REAL:** #53 fechado com referência a #60 (D-068) e #61 (D-069); branch preservada. #115 mesclado em `af01c52`, com CI verde no commit `064db7e`: offline, SQL e 72/72 E2E na segunda execução. A primeira execução falhou na medição de 44 px do gráfico do Cockpit; a repetição passou sem mudança de código. A causa da intermitência não foi comprovada.
- **Integração do #67:** `docs/INDEX.md` preserva as entradas da `main` pós-#115 e acrescenta a arquitetura. Revisão do texto completo contra o código público e os contratos atuais: link reserva um `servicoId`; atendimento interno multisserviço não comprova visita pública encadeada; usos de assinatura não são saldo monetário; identidade de usuário não equivale à conta do cliente. O registro dos protótipos de 25/11 é preservado, sem nova validação externa.
- **BLOQUEADO:** pagamentos online, carteira/cashback, fornecedores, autenticação ainda não validada, rede V1.5 e ativação do link continuam sujeitos às decisões e provas próprias. A proposta não os implementa nem autoriza. Nenhum código, migration, configuração ou dado de produção é alterado por esta entrega.
- **Verificação:** diff restrito a documentação em relação à `main`, links relativos, ausência de marcadores de conflito e lock de migrations conferidos localmente. CI da integração é condição para o merge, sem declarar antecipadamente seu resultado. Esta revisão não é aprovação de produção nem Red Team do produto.

## D-112 — M26, fundação reproduzível e transição modular dos apps (sem migration)

- **Autorização:** Platform Owner, 2026-12-01, solicitou implementar Ondas Zero e Um, delegar tarefas com revisão central, testar e salvar documentação para continuidade por outros agentes. Escopo materializado em [M26_MONOREPO_ONDAS_00_01.md](planning/M26_MONOREPO_ONDAS_00_01.md). Nenhuma autorização de nova regra financeira, SQL ou mudança externa de produção decorre desta decisão.
- **Arquitetura:** fontes Business e Cliente separadas em `apps/`; módulos públicos em `packages/shared/`; backend e Supabase permanecem nos caminhos atuais, com os 52 engines e as migrations 001–030 preservados. Backend mantém lock/contexto de deploy; npm workspaces abrangem apps/shared.
- **Compatibilidade:** Pages confirmado em modo `legacy`, fonte `main:/`. A raiz mantém projeção gerada e versionada dos assets públicos, conferida por conjunto e bytes no CI. Fontes autorais são exclusivamente `apps/` e `packages/shared/`. Builds independentes `dist/business` e `dist/client`; união compatível `dist/legacy`. Render publica apenas a união permitida. Retirar a ponte exige corte da hospedagem e validação próprios.
- **Alternativas:** migração completa com troca imediata do Pages aumentaria o risco operacional; duplicar fontes autorais geraria divergência. A ponte gerada preserva os links e tem condição explícita de remoção. Adicionar framework, bundler ou reconstruir motores está fora do objetivo.
- **Gates:** raiz agrega arquitetura, suite offline e finance/product com catálogo sintético versionado. O comando antigo `backend test:gate` continua identificado como integração histórica; tenant real exige banco descartável e autorização explícita de escrita nesse ambiente. Nenhuma fixture local prova RLS em produção.
- **Limites:** pagamentos externos entram futuramente por orquestrador e adapters, nunca direto nas rotas. Identidade de telefone familiar, rate-limit distribuído, isolamento operacional por unidade, outbox e fornecedores são pendências registradas. Estado e handoff canônicos em `PROJECT_STATE.md`; os novos documentos de entrada apontam para ele.
- **Revisão arquitetural:** GPT-6.2 Astra, esforço xhigh, revisão somente leitura da proposta e dos pontos de integração. Favorável à ponte com gates de bytes/conjunto, links entre origens, proteção de caches vizinhos e exclusão do ERP no artefato cliente. Validação da implementação será registrada após execução.

- **Evidência de implementação D-112:** gate raiz exit 0, fixtures Finance 12/12 e Product 8/8, inventário 8/8, build 9/9, links 4/4, ambiente/guard 2/2 e SW 10/10. SQL completo em Postgres16 descartável verde, audit de produção 0. E2E local 67/73 inicial por ambiente/rede, seis afetados e smoke revisado 7/7 após correção; CI executa os 73 juntos. Duas revisões Astra xhigh favoráveis após correções, sem aprovação de produção. Detalhes e limites no handoff M26 do estado canônico.

## D-113 — Aviso de privacidade operacional do agendamento online (`2026-12-01`) e plano desacoplado de integrações futuras (sem migration)

- **Autorização:** Platform Owner, 2026-12-01 ("Tudo aprovado conforme recomendações" e direção prévia de 2026-11-30 para iniciar pagamentos B2C pelo Asaas com camada desacoplada e deixar planejados WhatsApp, SMS e demais integrações). Nenhuma migration `031+`, código stub, fornecedor pago ou ativação automática em produção decorre desta decisão.
- **Aviso de privacidade do cliente (`apps/client/agendar.html`, `backend/src/config/env.js`, `docs/planning/AVISO_PRIVACIDADE_AGENDAMENTO_DRAFT.md`):**
  - aprovado como **modelo operacional de piloto** na versão **`2026-12-01`** (risco aceito sem parecer jurídico formal, no mesmo critério da D-018 para a equipe);
  - parâmetros aprovados: retenção de **24 meses** sem movimento para cadastros sem atendimento, prazo de resposta ao titular de **até 15 dias**, transparência de nuvem (Supabase `sa-east-1` / Render) e inclusão do **Web Push opcional** (D-041), revogável no navegador;
  - dados reais do controlador (`razao_social`, `cnpj`, `privacidade_contato`) continuam vindo exclusivamente do banco (migration `016`, nunca versionados no Git).
- **Integrações futuras encaminhadas (`docs/planning/INTEGRACOES_FUTURAS.md`):** atualizado in-place sob arquitetura comum de Portas & Adaptadores (sem código morto/stubs), com **Asaas** como 1º adaptador planejado de `PagamentoB2CPort` (incluindo notas técnicas verificadas da API v3 — autenticação, `asaas-access-token`, fila pausada após 15 falhas e Jornada 4 de Pix Automático), **WhatsApp Cloud API + SMS** sobre `notifications/canais.js`, **NFS-e** (`FiscalPort`), **E-mail/OTP** (`EmailPort`), **SaaS B2B** (`BillingB2BPort`, bloqueado até Red Team multi-tenant), **Outbox** (`integracao_entregas`) e **Calendário/ERP**.
- **Limites e bloqueios mantidos:** a liberação comercial do link público em produção continua **BLOQUEADA** até o preenchimento dos dados reais do salão na tela *Gestão → Link online* e a execução/registro do Red Team "Link Ligado" (`RED_TEAM_2026-11-16_PRODUCAO_C1.md` §4). Exclusão/anonimização automática de clientes segue como lacuna manual no piloto. Migrations `031+` seguem não autorizadas.

## D-114 — Identidade visual editorial do App Cliente (`apps/client/`, Bloco 1B, sem migration)

- **Autorização:** Platform Owner, 2026-12-01 (escolha da opção 2 / Bloco 1B com as 15 telas de referência do Figma `KortexOS Cliente · Experiência de agendamento`).
- **Escopo aplicado (`apps/client/css/agendar.css`, `apps/client/agendar.html`, `apps/client/meu-horario.html`, `apps/client/manifest-cliente.json` + projeção legada sincronizada via `npm run compat:sync`):**
  - paleta editorial orgânica das telas `04`, `08` e `12` (`#f6f7f1` fundo, `#ffffff` cartões, `#dcebc6` seleção sálvia, `#174536` verde floresta nos CTAs/dia ativo, modo escuro via `prefers-color-scheme`), substituindo o roxo legado `#7c6af7`;
  - tipografia serifada editorial do sistema nos títulos principais e `tabular-nums` em preços/datas/horários, mantendo **zero requisições externas** (CSP `default-src 'none'` e LGPD preservados);
  - alvos de toque ≥ 44 px (inclusive `<summary>` do aviso de privacidade), foco visível (`:focus-visible`), `prefers-reduced-motion`, selo/card de confirmação (tela `08`), nota de revalidação do horário (fato real da D-068/027) e cabeçalho/hierarquia de ações no `meu-horario.html` (tela `12`, botão cancelar destacado com `.btn-perigo`).
- **Explicitamente fora (sem dado mockado nem mudança de regra):** nenhuma alteração em `backend/src/`, `supabase/migrations/` ou contratos de API; não entram cashback, pagamento online, check-in público, login OTP, carrinho multi-serviço, histórico, clube nem Home Care (permanecem nas ondas futuras).
- **Limites:** validação em aparelho real (teclado, instalação na tela inicial, rede móvel) e leitor de tela continuam pendentes do piloto.

## D-115 — Migration 031: Múltiplos Serviços no App Cliente (Onda 1 do Grupo A)

- **Autorização:** Platform Owner, 2026-12-01 ("Migração 031 aprovada formalmente", sobre o desenho técnico [`docs/planning/APP_CLIENTE_MULTISERVICO_DRAFT.md`](planning/APP_CLIENTE_MULTISERVICO_DRAFT.md) cujas decisões 1–3 já haviam sido aprovadas na mesma data).
- **Escopo autorizado da migration `031_agendamento_publico_multiservico.sql` (zero tabela nova, zero alteração de coluna):**
  - cria exclusivamente 3 funções `SECURITY DEFINER` (`search_path = pg_catalog, public`, `grant execute` restrito a `service_role`):
    1. `public.agendamento_publico_atendimento_criar`: trava `(empresa_id, numero)` + `agenda:<empresa>:<prof>:<data>` em ordem determinística (`ORDER BY 1`) + `disponibilidade_eventos:<empresa>` (`026`, `HS412`), cria ou reaproveita cliente, grava 1 a 4 etapas sob o mesmo `grupo_id` (`grupo_seq = 1..N`) e registra 1 evento `origem_link_publico` na etapa 1 na mesma transação;
    2. `public.agendamento_grupo_atualizar_status`: trava todas as etapas do grupo em ordem fixa (`FOR UPDATE`), valida que todas estão nos status esperados (senão `HS410 AGENDAMENTO_MUDOU`) e atualiza todas atomicamente (`confirmado` ou `cancelado`);
    3. `public.agendamento_grupo_remarcar`: trava o grupo original `FOR UPDATE` + travas de agenda em ordem fixa + `disponibilidade_eventos` (`026`), valida status (`HS410`) e conflitos ignorando o próprio grupo (`HS409`), cria novo `grupo_id`, marca o grupo antigo como `reagendado` e move os acessos ativos (`agendamento_acessos`) da etapa 1 antiga para a nova etapa 1 incrementando `remarcacoes` na mesma transação;
  - rollback obrigatório em `supabase/rollback/031_down.sql` (`DROP FUNCTION`), gate SQL `supabase/tests/gate_031.sql`, teste de concorrência cruzada `supabase/tests/concurrency_publico_multiservico.sh` e linha em `supabase/migrations.lock`.
- **Escopo da API e do App Cliente (`backend/src/routes/publicBooking.js`, `apps/client/` + projeção sincronizada via `npm run compat:sync`):**
  - teto público `MAX_SERVICOS_PUBLICO = 4`;
  - modos habilitados: **1 profissional** + **sequência sem espera entre profissionais** (`esperaMaxMin = 0`; fracionado com espera desligado no público na Onda 1);
  - novo endpoint `POST /api/public/agendar/:slug/opcoes` (somente leitura, rate limit `get`, corpo ≤ 4 KB, limite de avaliações reduzido no motor, reuso integral de `AtendimentoEngine`);
  - `POST /api/public/agendar/:slug` retrocompatível (1 serviço via `servicoId` ou visita multisserviço via `etapas[]`), com `versaoOferta` cobrindo todas as etapas + `dispVersao` + prazo mais restritivo (`Math.max`), `online_max_futuros` contando visitas distintas (`COALESCE(grupo_id, id)`), `violaIntervaloOnline` validado para cada serviço e 1 lembrete Web Push por visita (`"Corte + Barba"`);
  - gestão atômica do grupo inteiro em `meu-horario.html` (`/confirmar`, `/cancelar`, `/horarios`, `/remarcar`).
- **Explicitamente fora:** serviços em paralelo, pagamento online/sinal (Onda Asaas), fracionado com espera, cancelamento parcial de 1 etapa pelo cliente, conta B2C e migrations `032+` (seguem bloqueadas sem autorização).

## D-116 — Migration 032: Cadastros Profundos (Clientes LGPD + Colaboradores), Foto via Storage e Fix Trigger `auth.users` (Onda 2 do Grupo A)

- **Autorização:** Platform Owner, 2026-12-02 ("Aprovado executar a etapa 3 + migrações", sobre o desenho técnico [`docs/planning/GRUPO_A_ONDAS_2_E_3_DRAFT.md`](planning/GRUPO_A_ONDAS_2_E_3_DRAFT.md) consolidando as decisões Q4–Q7 do `/grill-me`).
- **Escopo autorizado da migration `032_cadastros_profundos_lgpd_auth_trigger.sql`:**
  - **`public.clientes` (Q4/Q5):** colunas `aceita_mensagens boolean not null default false` (fail-closed LGPD), `opt_out_em timestamptz null`, `opt_out_origem text null` (`cliente|recepcao|gestao|sistema`, gerenciados exclusivamente pelo servidor), `aniversario date null`, `apelido text null`, `email text null`, `cpf text null` (`^[0-9]{11}$`, opcional para futura NFS-e), mais índices `ix_clientes_empresa_aniversario` e `ix_clientes_empresa_cpf`. Excluídos explicitamente: `como_conheceu`, `alerta_equipe`, `endereco`; saúde/alergias permanecem **`BLOQUEADO`** (LGPD art. 11).
  - **`public.profissionais` (Q6 #2/#3/#4, Q7):** perfil operacional/online (`apelido`, `cor_agenda` `#RRGGBB`, `bio`, `ordem_agenda` default `100`, `aceita_online` default `true`, `foto_path`) e dados gerenciais Salão-Parceiro (`email`, `cpf_cnpj` 11/14 dígitos, `chave_pix`, `tipo_vinculo` `clt|parceiro|autonomo|socio`, `data_nascimento`, `data_admissao`, `observacoes`).
  - **Fix Trigger `auth.users → app_users`:** `public.app_users_on_auth_delete()` (`SECURITY DEFINER`, `service_role`-only) + `trg_app_users_on_auth_delete after delete on auth.users` marcando `app_users.ativo = false, email = null` (preserva histórico em ledgers imutáveis da `009`/`030` e libera o índice parcial `ux_app_users_email` da `007` sem alterar `007`).
  - **Rollback obrigatório** em `supabase/rollback/032_down.sql`, gate SQL `supabase/tests/gate_032.sql` e linha em `supabase/migrations.lock`.
- **Escopo de backend, Storage, CSP, UI e ops:**
  - RBAC Q5 em clientes (`admin`/`gestor`: completo + financeiro; `recepcao`: contato sem financeiro; `profissional`: sem contato/e-mail/CPF/ano/financeiro, mantendo `aniversarioDiaMes` `DD/MM`);
  - RBAC Q7 em colaboradores (`admin`/`gestor`: todos os campos; `recepcao`: apenas perfil operacional; `profissional`: operacional + própria `chave_pix` somente leitura; App Cliente: apenas `aceita_online = true` ordenado por `ordem_agenda` com `apelido/nome`, `bio`, `cor_agenda`, `temFoto`);
  - Proxy seguro de foto em bucket privado `profissionais-fotos` (`POST/DELETE/GET /api/profissionais/:id/foto` + `GET /api/public/saloes/:slug/profissionais/:id/foto`), validação por magic bytes (JPEG/PNG/WebP ≤ 2 MB, recusando SVG/HTML), `Cross-Origin-Resource-Policy: cross-origin` apenas nas fotos e `img-src` em `render.yaml` restrito a `'self' https://hopeos-v1.onrender.com blob:`;
  - `backend/src/notifications/canais.js`: `podeContatar(cliente)` verifica `ativo !== false && aceita_mensagens === true && !opt_out_em` (mantendo WhatsApp/SMS desligados até contratação de provedor);
  - `backend/scripts/ops/doctor.js`: atualizado para cobrir tabelas e RPCs de `001–032`.
- **Próximo passo autorizado:** Migration `033` (D-117 — D-096 + índices de FKs operacionais quentes) em PR sequencial separado.

## D-117 — Migration 033: Desempenho da Ocupação (D-096) e 18 Índices Seletivos de FKs Operacionais Quentes (Onda 3 do Grupo A)

- **Autorização:** Platform Owner, 2026-12-02 ("Aprovado executar a etapa 3 + migrações", sobre o desenho técnico [`docs/planning/GRUPO_A_ONDAS_2_E_3_DRAFT.md`](planning/GRUPO_A_ONDAS_2_E_3_DRAFT.md) §4).
- **Escopo autorizado da migration `033_desempenho_ocupacao_indices_fk.sql` (zero tabelas ou colunas novas):**
  - **D-096 — Vínculo `comandos ↔ agendamentos` sem `ilike`:**
    1. `ix_comandos_empresa_agendamento_checkout` em `public.comandos (empresa_id, lower(btrim(snapshot->'request'->'raw'->>'agendamentoId'))) where snapshot->'request'->'raw'->>'agendamentoId' is not null`;
    2. `ix_comandos_empresa_agendamentos_grupo` parcial em `public.comandos (empresa_id) where jsonb_typeof(snapshot->'request'->'raw'->'agendamentoIds') = 'array'` (cobre fechamento agrupado da Etapa 1A sem varrer comandas legadas);
    3. RPC read-only `public.comandas_por_agendamentos(p_empresa_id uuid, p_agendamento_ids text[], p_comanda_ids uuid[], p_inicio date, p_fim date)` (`SECURITY DEFINER`, `set search_path = pg_catalog, public`, `grant execute` restrito a `service_role`).
  - **18 índices seletivos de FKs operacionais quentes** (verificados contra `001–032` para zero redundância com `UNIQUE`/PK existentes — `agendamento_lembretes`, `assinatura_cobrancas` e `assinatura_usos.comando_item_id` já eram cobertos por índices únicos, sendo substituídos por índices faltantes quentes em `agendamentos(empresa_id, profissional_id, data)`, `assinatura_usos(empresa_id, servico_id)` e `profissional_servicos(empresa_id, servico_id)`).
  - **Rollback obrigatório** em `supabase/rollback/033_down.sql`, gate SQL `supabase/tests/gate_033.sql` (20 índices, permissões `service_role`-only, equivalência funcional + isolamento cross-tenant + `EXPLAIN`) e linha em `supabase/migrations.lock`.
- **Integração no backend (`SupabaseRepository.js`, `producaoPeriodo.js`, `doctor.js`):**
  - Acima do teto de varredura única da D-097 (`LIMITES.teto = 20000`), `recibosForaDoPeriodo` consulta a RPC `comandas_por_agendamentos` (indexada) com fallback automático para `porLotesDeVinculo` caso a `033` ainda não esteja aplicada no banco.
  - Gate `ocupacao-leitura-gate` (`L06`) prova o **mesmo sha256** das 16 impressões (`ocupacao` e `desempenho`) via RPC `033` com zero chamadas `ilike` (`vinculosAgenda`), além de validar recibos agrupados (`agendamentoIds[]`).
  - `doctor.js` (`RPCS`) atualizado para exigir `comandas_por_agendamentos` (`001–033`).

## D-118 — Missão Kortex Client App: Identidade Passwordless do Cliente, Recuperação Integral de Reservas, Migration 034 e UX Bento 2.0 / Material 3 Expressive

- **Autorização:** Platform Owner, 2026-12-02 ("MISSÃO — KORTEX CLIENT APP": reproduzir e corrigir P0 de identidade/recuperação integral de reservas múltiplas e futuras, implementar Guest-first + Passwordless sobre Supabase Auth, evoluir UX/UI do PWA Cliente com Bento 2.0 + Material 3 Expressive guiado pelo protótipo anexo sem mockar dados, criar migração somente quando justificada, validar via E2E completo e Red Team/Blue Team).
- **Causa raiz comprovada do P0 (`CRÍTICO` / `REAL`):**
  1. **Ausência de identidade cliente e vínculo de reservas no banco (`001–033`):** `agendamento_acessos` (`017`) vinculava apenas 1 token bearer a 1 agendamento (`agendamento_id`/`grupo_id`) válido até `inicio + 24h`, e `POST /api/public/meu-agendamento` devolvia somente aquela visita; não existia tabela para vincular reservas independentes/futuras/recorrentes a um `auth.users(id)` do cliente;
  2. **Perda de reservas no mesmo aparelho:** `sessionStorage['hopeos.cliente.ultimoToken']` e `localStorage['hopeos.meuHorario.token']` eram strings escalares — uma 2ª reserva sobrescrevia a 1ª, fechar a aba perdia tokens de visitante e `linkInvalido()` apagava o token armazenado colateralmente;
  3. **Telefones familiares (`027`):** `clientes` permite múltiplos registros com o mesmo WhatsApp na mesma empresa; auto-vincular reservas por telefone não verificado causaria ATO e vazamento de dados de familiares. O vínculo exige identidade verificada (sessão ativa ao agendar) ou prova criptográfica de posse do token (`token_hash` não revogado e não expirado).
- **Escopo autorizado da migration `034_cliente_identidade_reservas.sql`:**
  - `public.cliente_contas` (`user_id uuid primary key references auth.users(id) on delete cascade`, `email`, `nome`, `whatsapp`, `lembretes_ativos`, `privacidade_versao`, `privacidade_aceito_em`, `ativo`, RLS `deny-all` + trigger `trg_cliente_contas_on_auth_delete` em `auth.users` marcando `ativo = false, email = null`);
  - `public.cliente_reservas_vinculos` (`empresa_id`, `unidade_id` conforme D-073, `user_id -> cliente_contas`, `cliente_id -> clientes on delete cascade`, `agendamento_id unique -> agendamentos on delete cascade`, `grupo_id`, `origem` in `('sessao_autenticada','claim_token','recorrencia')`, RLS `deny-all`, trigger anti-cross-tenant `trg_cliente_reservas_vinculos_mesma_empresa`);
  - RPC `public.cliente_vincular_acesso_por_token(p_user_id uuid, p_token_hash text)` (`SECURITY DEFINER`, `search_path = pg_catalog, public`, `grant execute` exclusivo a `service_role`): exige acesso não revogado e `expira_em > now()`, aplica `pg_advisory_xact_lock` de 64 bits (`hashtextextended`) sobre `coalesce(grupo_id, serie_id, id)`, vincula todas as etapas de `grupo_id` (em ordem determinística `grupo_seq`) e ocorrências futuras da `serie_id` do mesmo `cliente_id`, e lança `HS409` (`TOKEN_JA_VINCULADO`) se qualquer reserva já pertencer a outra conta;
  - Rollback em `supabase/rollback/034_down.sql`, gate SQL `supabase/tests/gate_034.sql`, linha em `supabase/migrations.lock`, paridade no `memoryBackend.js` e verificação no `doctor.js` (`001–034`).
- **Backend isolado (`/api/cliente/*` + `/api/public/meu-agendamento/lote`):**
  - Router dedicado `backend/src/routes/clientePortal.js` montado em `app.js` ANTES do `requireAuth` B2B; middleware `requireClienteAuth` nunca popula `req.auth` nem consulta `empresa_memberships` (conta cliente recebe `403 NO_ACTIVE_MEMBERSHIP` em qualquer rota B2B);
  - Auth passwordless flag-gated (`AUTH_GOOGLE_ENABLED`, `AUTH_APPLE_ENABLED`, `AUTH_MAGIC_LINK_ENABLED`, `AUTH_OTP_ENABLED`): `GET /auth/config`, `POST /auth/magic-link`, `POST /auth/verificar`, `POST /auth/trocar-codigo` (PKCE), `POST /auth/refresh`, `POST /auth/logout`;
  - Gestão autenticada reutilizando 100% as regras de `publicBooking.js` (`contextoDoAgendamento`, `visao`, `executarConfirmacao`, `executarCancelamento`, `slotsDaRemarcacao`, `executarRemarcacao`, `executarPushAcesso`): `/perfil` (`GET/PATCH`), `/reservas/vincular`, `/reservas` (`?slug=` opcional, separando `proximos` e `historico` e ocultando registros `reagendado` substituídos), `/reservas/:id/{confirmar,cancelar,horarios,remarcar,push}`;
  - Propagação automática de vínculo após remarcação pelo cliente, pela recepção (`routes/index.js`) e por alteração de série recorrente (`routes/series.js`), preservando também o teto `MAX_REMARCACOES = 3` mesmo sem `agendamento_acessos` prévio;
  - Recuperação em lote para visitante sem login (`POST /api/public/meu-agendamento/lote`) mantendo 100% de compatibilidade com links legados `#t=`.
- **Frontend App Cliente (`apps/client/` + projeção sincronizada via `npm run compat:sync`):**
  - `apps/client/js/cliente-carteira.js`: carteira persistente multi-reserva (`localStorage['hopeos.cliente.reservas.v1']`) com remoção seletiva de tokens inválidos;
  - `apps/client/js/cliente-auth.js`: Guest-first + Passwordless + PKCE nativo via Web Crypto API (zero SDK Supabase de 206 KB no `dist/client`), proteção CSRF `auth_state` para OAuth e Magic Link (recusando `#access_token=` não solicitado) e `<dialog id="dlgConta">` compartilhado;
  - Bento 2.0 + Material 3 Expressive (`apps/client/css/agendar.css`, `agendar.html`, `meu-horario.html`, `agendar.js`, `meu-horario.js`): barra de 4 abas (`Agendar · Horários · Salão · Conta`), hero Bento da próxima visita e atalho de rebooking, lista Próximos / Histórico, badge de recorrência, banner offline, zero `innerHTML`, zero `.style.*` (avatar colorido via SVG `createElementNS` para CSP estrita `style-src 'self'`);
  - Cache `no-cache` para `/sw-cliente.js` e `/manifest-cliente.json` no `render.yaml` e bypass no `apps/business/service-worker.js`.
- **Revisão Red Team / Blue Team registrada (11 achados, todos críticos/altos/médios remediados antes do PR):**
  - RT-20 atualizado para inventariar `clientePortalRouter` e exigir `requireClienteAuth` em todas as rotas protegidas `/api/cliente/*`;
  - Corrigido `resolverEmpresaPorSlug` (evitando HTTP 500 em `GET /api/cliente/reservas?slug=`);
  - Fechado Login CSRF / wallet takeover em `#access_token=` e PKCE via `auth_state` em `sessionStorage`;
  - Fechado bypass de `MAX_REMARCACOES = 3` em grupos e recorrências e propagação de vínculo nas remarcações da recepção/série;
  - Corrigida expiração de token (`expira_em > now()`), advisory lock 64-bit com `serie_id`, `ROW_COUNT` `HS409`, `onConflict: 'user_id'`, `cliente_id on delete cascade` e trigger `auth.users` na `034`;
  - Corrigida violação CSP `style-src-attr` no avatar colorido do profissional (`cor_agenda`) usando SVG presentation attributes;
  - Endurecidos rate limits (`chaveIpPublico`, limite global por e-mail e limites nas rotas autenticadas), flags no `/auth/trocar-codigo`, `redirectPermitido` e pré-validação em `/push`.
- **Explicitamente fora (sem mock em produção):** pagamento online/Pix/sinal, cashback/fidelidade, avaliações escritas, vitrine multi-salão de marketplace e ativação de credenciais OAuth Google/Apple/SMTP no Supabase real (ficam desligados via flags `AUTH_*_ENABLED` até configuração e validação externa pelo Platform Owner).

## D-121 — Identidade familiar e mescla de clientes

- **Autorização do Platform Owner, 2026-12-05** — promover a migration 037 com rollback, gate PostgreSQL e SHA-256 no lock. D-120 segue reservado ao PR #134.
- **Cadastro** — `shared_phone_family`, `merged_into_client_id`, `name_phonetic_key` e GIN por trigramas no campo físico `clientes.nome`. O telefone normalizado usa `chave_numero_br(whatsapp)`. A unicidade parcial cobre titulares ativos, independentes e sem telefone compartilhado. Excluir inativos preserva a criação de titular ativo pelas RPCs 027/031.
- **Reserva e mescla** — os adaptadores passam o ID explícito às RPCs 027/031 sob a mesma trava. A mescla registra o ponteiro e o evento em `client_merge_audit`, com RLS por empresa e reversão antes de 24 horas. Comandas históricas, preço cheio e centavos inteiros seguem D-013 e a Lei do Salão-Parceiro.

## D-119 — Sistema de Design Multi-Tenant e White-Label (Regra 80-15-5, Extração Inteligente, CSP Estrita e Migration 035)

- **Autorização:** Platform Owner, 2026-12-03 ("Aprovar todas conforme recomendado" sobre o plano técnico):
  1. Autoriza **Migration `035`** (`035_empresa_identidade_visual.sql` + rollback `035_down.sql` + `gate_035.sql` + lock);
  2. **Escopo (Opção A):** colunas de identidade visual em `empresas` (padrão da rede) + colunas idênticas `NULLABLE` em `unidades` (`NULL` = herda da empresa);
  3. **Storage (Opção A):** bucket privado dedicado `empresas-logos` (`EmpresaLogoStorage.js`, magic bytes JPEG/PNG/WebP ≤ 2 MB, **SVG bloqueado** contra XSS);
  4. **Atmosfera (Opção A):** `theme_mode` do estabelecimento governa o App Cliente White-Label e serve de padrão inicial na PWA Business preservando o override individual em *Minha Conta → Aparência* (`D-031`);
  5. **Paleta base 80-15-5 (Opção A):** superfícies neutras `#FAFAFA` / `#FFFFFF` / `#E4E4E7` (claro) e `#09090B` / `#18181B` / `#27272A` (escuro), tokens semânticos operacionais travados (`--status-confirmed` / `--status-paid: #10B981`, `--status-in-service: #3B82F6`, `--status-pending: #F59E0B`, `--status-danger: #EF4444`, `--action-secondary: transparent`), mantendo cor primária default equilibrada quando a empresa ainda não personalizou.
- **Motor puro sem dependências (`packages/shared/src/brand-theme.js` + `backend/src/services/BrandThemeService.js`):**
  - Extração client-side via `<canvas>` (Canvas 2D, < 6 KB, zero dependência externa): ignora `alpha < 128` e branco quase puro (`> #F4F4F5`); detecta logos monocromáticos de barbearias (`#18181B` no claro → `#FFFFFF` no escuro + sugestão de atmosfera escura); ajusta tons metálicos lavados (dourado/cobre/rosê) por croma sRGB preservando legibilidade; sugere 3 amostras + atmosfera.
  - **Backend como fonte única da verdade:** `validarECalcularIdentidade()` recalcula e valida todos os tokens derivados (WCAG AA ≥ 4,5:1, `--brand-hover` ±8% L, `--brand-subtle` `rgba(...,0.12)` e variantes escuras) recusando campos adulterados (`422 FORBIDDEN_FIELD`) e hexes inválidos.
- **CSP estrita sem `unsafe-inline` no App Cliente:**
  - `GET /api/public/agendar/:slug/tema.css` devolve CSS determinístico (`Content-Type: text/css; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Cache-Control: public, max-age=300`) gerado exclusivamente a partir de hexes validados por regex `^#[0-9A-Fa-f]{6}$`; `agendar.html`, `meu-horario.html` e `render.yaml` liberam apenas a origem da API em `style-src` / `style-src-elem`, mantendo zero `unsafe-inline` (`RT-11` preservado).
  - `GET /api/public/agendar/:slug/logo` serve o logotipo binário via proxy seguro com `nosniff`.
- **Isolamento por interface (4 portais):**
  - **Super Admin (Portal 1):** fora de escopo (V1.5 bloqueada); tema escopado em `:root[data-brand-scope="tenant"]` garante isolamento estrutural futuro;
  - **Gestor / Recepção (Portal 2) e Profissional (Portal 3):** mesma PWA (`apps/business/`) com `data-role="<role>"` no `<html>` (visão limpa do profissional) e novo estúdio **Gestão → Identidade da marca** (`empresa:configurar`) com extração automática, 3 amostras, color picker, badge WCAG AA e pré-visualização instantânea lado a lado (Agenda + App do Cliente);
  - **App Cliente (Portal 4):** White-Label completo em `agendar.html` e `meu-horario.html` (logotipo, atmosfera e cor da marca no botão primário e hero Bento, sem mockar compra de pacotes/clube).
- **Verificação:** `tests/brand-theme.test.mjs`, `supabase/tests/gate_035.sql` + rollback `035_down.sql`, `backend/tests/identidade-marca-gate.test.js`, `redteam-gate.test.js` (`RT-11`, `RT-13`, `RT-20`), `backend/tests/e2e/identidade-marca.e2e.js` sob CSP real do `render.yaml`.
- **Pendência operacional pós-merge em produção:** criar bucket privado `empresas-logos` no Supabase Storage antes de enviar logotipos em produção; multi-tenant seguro permanece `BLOQUEADO` (sem Red Team multi-empresa em produção).

## D-120 — Hardening AppSec: Node.js `22.23.5`, remoção de `xlsx@0.18.5`, CORS produção, `Cache-Control: no-store` e Web Push SSRF (sem migration)

- **Autorização:** Platform Owner, 2026-12-03 ("Aprovado. Fix") após auditoria AppSec do `HopeOs-v1` + pesquisa web de advisories de 2026.
- **Achados remediados (`REAL`):**
  1. **Runtime Node.js (`CRÍTICO`):** `.node-version`, `render.yaml` (`NODE_VERSION` em backend e frontend) e `CLAUDE.md` estavam fixados em `22.22.0` (Jan/2026), vulnerável a **Node2Shell (`CVE-2026-111497`, CVSS 9.8, CISA KEV)** e aos Security Releases de Out/2026 (`CVE-2026-105482`, `CVE-2026-106069`, CA eMudhra) e Nov/2026 (`CVE-2026-123864`, `CVE-2026-123865`, `CVE-2026-123877`, `CVE-2026-123871`). Atualizado para **`22.23.5`** com `engines.node: ">=22.23.5 <23.0.0"` em `package.json`, `backend/package.json` e lockfiles, checagem `runtime.node` no `backend/scripts/ops/doctor.js` e gate explícito no `.github/workflows/ci.yml`.
  2. **Dependência `xlsx@0.18.5` (`High` em dev/CLI — `CVE-2023-30533` Prototype Pollution e `CVE-2024-22363` ReDoS):** removida de `backend/package.json` e `backend/package-lock.json` (junto com 8 subdependências exclusivas de dev) e substituída pelo leitor puro Node `backend/scripts/lib/xlsx-reader.js` (`node:zlib` + proteção contra `__proto__`/`constructor`/`prototype` e teto anti-zip-bomb de 50 MB/entrada e 100 MB total). CI passa a executar também `npm --prefix backend audit --audit-level=high` (produção + dev com 0 vulnerabilidades).
  3. **CORS em produção (`backend/src/app.js`):** `Origin: null` (`<iframe sandbox>`/`data:`), `LOCAL_ORIGIN` e `LAN_ORIGIN` passam a ser recusados quando `NODE_ENV === 'production'`; `GITHUB_PAGES_ORIGIN` e `env.CORS_ORIGIN` permanecem liberados por comparação exata.
  4. **`Cache-Control: no-store` (`backend/src/middleware/securityHeaders.js`):** aplicado por padrão a todas as rotas `/api/*` (protegendo PII/financeiro contra cache compartilhado), preservando overrides explícitos de assets cacheáveis (logo, foto, `tema.css`).
  5. **Web Push SSRF (`backend/src/notifications/lembretes.js`):** `endpointPermitido()` endurecido contra trailing dot (`fcm.googleapis.com.`), double dot (`..`) e caracteres fora de `[a-z0-9.-]`.
- **Verificação:** `tests/appsec-hardening.test.mjs`, `backend/tests/security-headers-gate.test.js` (08–09), `backend/tests/lembretes-push-gate.test.js` (L04), e CI 3/3 (incluindo `npm audit` produção + dev).
- **Acompanhamento:** monitorar o Node.js Security Release previsto para **09/12/2026** (linha `22.x`). Multi-tenant seguro segue `BLOQUEADO` (exige Red Team multi-empresa em produção).







## D-122 — Fundação financeira e entrega de eventos

- **Autorização do Platform Owner, 2026-12-05** — promover a 038 com rollback, hashes SHA-256 e gate em PostgreSQL 16.
- **Persistência** — `payment_intents` guarda a cobrança e seu último timestamp aplicado. `webhook_inbox_events` reserva a entrega pela PK `event_id` e ignora eventos fora de ordem. `domain_events` fornece a outbox transacional com lease, retry e dead letter.
- **Ledgers** — `tenant_credit_ledger`, `client_wallet_ledger`, `professional_wallet_ledger`, `cash_flow_ledger` e `reconciliation_ledger` são append-only, inclusive para correções e estornos conforme D-013. A migration habilita RLS por empresa e unidade e preserva o cálculo de `cotaParte.js` e os snapshots financeiros. [Migration 038](../supabase/migrations/038_flow_outbox_foundation.sql) · [Rollback](../supabase/rollback/038_down.sql)

- **Roteamento** — Stripe Billing usa o cliente da empresa. Stripe Connect e a interface PIX usam a conta configurada da unidade. O transporte Stripe, o PSP PIX e os mapeamentos de eventos exigem configuração e homologação antes da ativação.
- **Processamento** — o webhook verifica assinaturas sobre os bytes originais. A inbox identifica a entrega por provedor, conta e evento. A alteração do pagamento, o lançamento de liquidação e o evento de outbox compartilham uma transação. O destino do outbox deve deduplicar pela chave estável, inclusive após falha de confirmação.
- **Contabilidade** — a projeção da cota-parte lê itens do checkout fechado e exige atribuição comprovada à unidade. Os ledgers usam `bigint` em centavos e a carteira consome primeiro os lotes de cashback ainda válidos, em ordem de entrada, antes do crédito livre.

## D-123 — Monetização SaaS B2B

- **Autorização do Platform Owner, 2026-12-06** — promover a 039 com rollback, hashes SHA-256 e gate em PostgreSQL 16.
- **Catálogo e acesso** — `saas_plans`, `tenant_subscriptions` e `tenant_feature_flags` mantêm entitlements comerciais distintos de RBAC. A vigência do ciclo preserva os benefícios do plano antes de um downgrade. A RLS isola os dados do assinante por `empresa_id`.
- **Faturamento e carteira** — Stripe Billing usa a conta da empresa. A cobrança e o pró-rata usam centavos inteiros. `tenant_wallets` separa saldo disponível de reservas, com efetivação em `tenant_credit_ledger` somente no commit da reserva. Falhas e expiração liberam o saldo reservado. A liquidação da recarga exige evento autenticado e idempotente.
- **Inadimplência e observabilidade** — `saas_dunning_events` registra as transições e a outbox entrega os avisos. Leitura, exportação fiscal, regularização e operações financeiras em andamento continuam disponíveis durante a suspensão. O read model por `empresa_id` acompanha a inbox, a outbox e a conciliação. A configuração e homologação do provedor antecedem a ativação. [Migration 039](../supabase/migrations/039_saas_b2b_monetizacao.sql) · [Rollback](../supabase/rollback/039_down.sql)

## D-124 — Governança anti no-show e sinais B2C

- **Autorização do Platform Owner, 2026-12-06** — promover a 040 com rollback, hashes SHA-256 e gate em PostgreSQL 16. [Migration 040](../supabase/migrations/040_b2c_noshow_deposits.sql) · [Rollback](../supabase/rollback/040_down.sql)
- **Governança** — Trust Score N0–N3 em `clientes`, histórico por empresa e política em `no_show_governance_policies`. A unidade herda a política da empresa e pode sobrescrevê-la. A política cobre janela móvel, confirmação dupla, congelamento de cashback e reabilitação. Uma assinatura ativa em `client_b2c_subscriptions` concede anistia de sinal e aplica a política configurada de prioridade em pico ou consumo de crédito.
- **Agenda e recebimento** — a integração opcional cria a reserva simples com a RPC de identidade e registra o sinal pendente na mesma transação. O recebimento usa Connect da filial ou a conta PIX local. A inbox autenticada confirma a vaga antes do vencimento. Os campos de sinal e canal em `agendamentos` acompanham a reserva, e `appointment_deposits_ledger` registra os lançamentos append-only em centavos inteiros. O pagamento tardio vira `free_credit_non_expiring` na carteira da filial e a vaga continua liberada. O cancelamento no prazo devolve o sinal como crédito livre. Lembretes, expiração, reabilitação e aviso de crédito passam pela outbox.
- **Fiscal** — o sinal aplicado é meio de pagamento com o preço cheio na base de cota-parte. A retenção por falta registra indenização em ledger separado, com classificação `indemnity_no_show` e sem emissão de NFS-e de serviço. D-013 e os snapshots históricos seguem como fonte de auditoria.
- **Aceite da ativação** — as quatro tabelas novas usam RLS por empresa e unidade. O rollback interrompe a reversão se houver dados operacionais da 040. Antes de ativar o fluxo, homologar o PSP, a tela PIX, a conciliação no PDV e os consumidores de agendamento/assinatura. O checkout com sinal exige reserva individual, preço cheio e autorização da filial. Aprovar separadamente o tratamento de visitas multisserviço, que seguem a régua pública vigente. Validar o alcance de cancelamento/reagendamento com sinal e a regra contratual de rateio antes da operação.

## D-125 — Hardening de borda de escalas e disponibilidade (Onda 2, sem migration)

- **Autorização do Platform Owner, 2026-12-06** — Onda 2 da auditoria de horários e escalas: só backend, sem migration, sem UI.
- **Link público falha fechado** — `carregarCatalogo` (`PublicBookingService.js`): erro ao ler a versão da escala (`disp_versao`, 026) devolve 503 `DISPONIBILIDADE_INDISPONIVEL` em catálogo, grade, opções, reserva e remarcação. Nunca 200 vazio nem reserva sem versão. Banco sem a 013/023 continua sem versão (`null`), como antes. A recepção autenticada segue tolerante.
- **Semanas alternadas desligadas na API** — `aCadaSemanas`/`a_cada_semanas` > 1 recebe 400 `SEMANAS_ALTERNADAS_DESABILITADAS` em semanal da unidade, do profissional, lote e modelos. Banco e motor seguem com o suporte; religar exige tela, teste e regra da âncora.
- **Passado imutável** — exceção que cobre dia anterior a hoje (`APP_TIMEZONE`; o schema não tem fuso por unidade) não é removida (409 `EXCECAO_PASSADA`). Encurtar uma em curso só pode mudar de hoje em diante: início igual, fim ≥ ontem, horário do bloqueio igual. Preserva o denominador de horas disponíveis do BI. Exceção em curso da unidade (fechamento ou horário) não tem encurtar: fica até passar.
- **Prova** — `disponibilidade-gate` D29–D32 e `agendamento-publico-gate` P19; controle negativo: sem a correção, D29, D30 e P19 falham.

## D-126 — Escalas por intenção e proteção de receita (Onda 1, sem migration)

- **Autorização do Platform Owner, 2026-12-06** — Onda 1 da auditoria de horários e escalas: UX da data especial, sem migration e sem tocar nos motores.
- **Modal por intenção** — "Nova data especial" começa por 4 escolhas: fechar o salão (`fechamento` da unidade), abrir em dia especial ou estender (`horario` da unidade + equipe), folga ou férias (`ausencia`) e bloqueio rápido (`bloqueio`). Cada intenção só aparece para quem tem a permissão (recepção e profissional veem folga e bloqueio). "Prioridade" e semanas alternadas não aparecem na tela (D-125 já recusa `aCadaSemanas` > 1).
- **Prévia de quem atende** — `GET /disponibilidade/previa?data=&periodos=` (`escala:ver`, escopo próprio para o profissional) usa `disponibilidadeDoDia` sem gravar e diz, em texto, "DD/MM é <dia> e nenhum profissional trabalha. Quem vai atender?". Salvar sem ninguém atendendo pede confirmação no rótulo do botão e avisa no fim.
- **Abrir com a equipe numa vez** — `POST /disponibilidade/dia-especial` (`unidade:horario`; equipe exige também `escala:editar`) grava o horário da unidade e o de cada profissional escolhido no mesmo lote atômico (`aplicarLoteDisponibilidade`), com conflito de agenda por decisão. Data passada: 422. Profissional de outra empresa ou inativo: 404. Profissional com folga/férias na data: 409 `PROFISSIONAL_AUSENTE` (a ausência é preservada, nunca sobrescrita). "Copiar escala de sábado" só preenche a tela e pula quem está ausente.
- **Aviso no caminho antigo** — `POST /disponibilidade/excecoes` com `horario` da unidade devolve `avisos: [{ codigo: 'NINGUEM_ATENDE', datas }]` quando a unidade abre e ninguém trabalha.
- **Lista limpa** — exceções iguais (datas, tipo, horário, motivo) para várias pessoas viram uma linha expansível; dia já passado aparece como "Em curso · dias passados protegidos" e sem "Remover" (D-125). Profissional sem login ativo (`temLogin: false` em `GET /disponibilidade`) mostra "Ativo — gerido pela recepção (sem acesso ao app)" em vez de "Aguardando aceite" para sempre, e não conta como pendente.
- **Isolamento** — tudo por `empresa_id` (`req.auth`) e escopo próprio do profissional. Lacuna: profissionais e tabelas de disponibilidade não têm `unidade_id` efetivo (coluna anulável e sem uso); isolamento por unidade exige migration autorizada.
- **Prova** — `disponibilidade-gate` D33–D35 (controle negativo: sem a checagem de ausência e sem `temLogin`, D34 e D35 falham); E2E `escalas` (4 intenções, prévia, cópia de sábado preservando folga, grupo expansível, status neutro, alvos ≥ 44 px) e `periodo-escala`.

## D-127 — HopeDateCalendar e interruptores liga/desliga em Escalas (fase 1, sem migration)

- **Autorização do Platform Owner, 2026-12-06** — plano em duas fases (opção C): fase 1 em Escalas inteira; fase 2 leva a agenda e as outras telas ao mesmo componente e remove `calendarioMes.js`/`periodo.js` e o CSS antigo. Abrir e fechar continuam como 4 cartões de intenção, com interruptor dentro do formulário; folga e bloqueio ficam só na faixa do dia (sem ponto próprio); testes no `periodo-seletor-gate`, que já está no agregado (`backend/package.json` intocado).
- **Motor puro compartilhado** — `packages/shared/src/calendarGrid.js` (servido como `js/calendar-grid.js` pelo mapa `shared` de `scripts/public-assets.json`, sem mudar o build): `buildMonthGrid` (6 semanas dom–sáb), `normalizeSelection` (`single`, `range` em ordem com teto de dias, `multi`), `isDateDisabled`, `resolvePresetRange` (mesma semântica dos atalhos para frente da D-088, provada por paridade), `pickDot`. Sem DOM: pronto para o App Cliente.
- **Componente** — `createHopeDateCalendar` (`apps/business/js/ui/components/dateCalendar.js` + `css/date-calendar.css`, com `.update({ dayMeta, selection })`): célula com número tabular e no máximo 1 ponto de 6 px (conflito > fechado > especial > com agendamentos); sem hachura, sem ✕/★/⚠, sem número sobreposto; o estado vai no `aria-label` e na legenda. Atalhos opcionais; `onSelect` só com a seleção completa; eventos delegados (CSP). Toque ≥ 44 px.
- **Escalas** — o calendário principal usa o componente com o `/disponibilidade/mes` de sempre (backend intocado); tocar no dia mostra a faixa de resumo (estado da unidade, agendamentos, conflitos, folgas e bloqueios) e "Alterar este dia" (dia passado: protegido). "Escolher datas" liga o modo de várias datas, a partir de hoje, e abre o lote. Data especial (período e dia do "abrir") e lote usam a mesma instância com atalhos e `minDate` = hoje.
- **Interruptores** — `css/hope-switch.css`: checkbox nativo com `role="switch"` (teclado e leitor de tela), linha de 48 px, texto do estado ao lado. "Salão abre neste dia" troca entre abrir e fechar sem voltar e sem gravar; "Fechar o dia inteiro" esconde o trecho; na equipe, "Horário especial neste dia" mostra as horas só ligado, e desligado a pessoa não vai no envio (folga/férias: travado e preservado). Alvos do lote também viram interruptores.
- **Lacunas registradas** — **F4:** "hoje" usa o fuso do app (`APP_TIMEZONE`, `todayStr()`); o schema não tem fuso por unidade nem `unidade_id` efetivo nas tabelas de disponibilidade, e o isolamento segue por `empresa_id` (fechar exige migration autorizada). **F6:** folga e bloqueio não têm ponto na célula; aparecem só na faixa de resumo do dia e no `aria-label`. **F11:** o `dia-especial` só cria horário, não tira ninguém da escala; por isso o rótulo da equipe diz "Horário especial neste dia", não "atende" (tirar alguém do dia é pela folga). Sem impacto em `cotaParte.js` nem na Lei do Salão-Parceiro.
- **Prova** — `periodo-seletor-gate` P09–P14 (controle negativo: sem ordenar o período e sem a prioridade do conflito, P10 e P13 falham); E2E `escalas` (mesmo componente nas três raízes, pontos `special`/`conflict`/`closed`, faixa do dia, interruptores com teclado, dia inteiro, passado desligado), `agenda-mes` e `periodo-escala` ajustados. Evidência visual antes/depois em 390×844: `docs/evidencias/d127/`. Commits separados: motor+componente, calendário de Escalas, interruptores (CACHE_NAME v1-119 e v1-120).
- **Fase 2 (PR2, fechamento, sem migration, backend intocado)** — motor ganhou os atalhos para trás `yesterday`, `week_to_date` (domingo até hoje), `month_to_date` (dia 1 até hoje), `last_month` e o de mês `this_month`, com a semântica da D-082/D-088; `MAX_RANGE_DAYS = 92`, `formatRange`, `buildYearMonths` e o modo `month` (grade do ano, `data-mes`). Componente: `PAST_PRESETS`, `DAY_PRESETS`, `MONTH_PRESETS`, `presetLabels`. Migrados: Agenda (mês de navegação com um ponto por dia via `pickDot` e legenda; detalhe no `aria-label`; filtro de profissionais mantido), Comandas, Caixa, Estorno e Painel (período para trás, até hoje, teto 92), Lembretes (um dia, ±30) e Ganhos/Assinantes (mês). Removidos `js/ui/calendarioMes.js`, `js/ui/periodo.js` e o CSS `.agm-*`, `.per-*`, `.comandas-atalho*`; `public-assets.json`, `SHELL_ASSETS` e `CACHE_NAME` v1-121. Chaves dos atalhos passam às canônicas em inglês (`data-atalho="today"`, `custom`…); E2E atualizados. **Mudança de comportamento registrada:** em Comandas, um período acima de 92 dias agora é cortado em 92 (como já era em Caixa e Estorno), em vez de recusar com "Escolha até 92 dias". Prova: `periodo-seletor-gate` P01–P14 reescrito sobre o motor (controle negativo: `week_to_date` começando hoje derruba P01 e P12), `comandas-list-gate`, `p0-acesso-ux-insights`, `redteam-gate`, `service-worker-gate` e os E2E afetados.

## D-128 — Ecossistema financeiro Onda 05 e promoção da migration 041

- **Autorização do Platform Owner, 2026-12-06** — promover a `041_ecossistema_financeiro_contas.sql` com rollback `041_down.sql`, gate `gate_041.sql` e hashes SHA-256 em `supabase/migrations.lock` sobre a entrega da Onda 05 (PR #156, `3e718ef`). [Migration 041](../supabase/migrations/041_ecossistema_financeiro_contas.sql) · [Rollback](../supabase/rollback/041_down.sql)
- **Cashback Off-Peak e Yield (M11)** — `dynamic_pricing_rules` parametriza regras `off_peak_cashback` por `empresa_id` (e `unidade_id` opcional) com escopos `off_peak_service`, `upsell_addon` e `retail_product_vip`, piso de margem `min_margin_floor_bps` (`0..10000`) e `expiration_fallback_days` (`30` por padrão; `avg_return_cycle_days + 10d` quando há ciclo médio). Crédito somente após comanda paga, preservando preço cheio de tabela na base fiscal e de `cotaParte.js`; assinantes ativos ficam bloqueados em `off_peak_service`.
- **PDV Multi-Profissional e Gorjetas (M14)** — `comandos` recebe `tips_total_cents`, `received_amount_cents`, `balance_delta_cents` e `cashback_generated_cents` em centavos inteiros (`bigint`). `order_tips` registra gorjetas separadas por profissional com `tax_classification = 'tip_exempt'` (100% isentas da receita do salão) e trigger append-only `order_tips_imutavel_041` sobre `flow_ledger_imutavel_038()` (D-013).
- **Contas Correntes de Cliente e Colaborador (M15 e M16)** — `clientes` recebe `wallet_balance_cents`, `debt_balance_cents`, `credit_limit_cents` e `avg_return_cycle_days`, operando sobre `client_wallet_ledger` (`038`) com resgate FIFO por menor `expires_at` antes de `free_credit_non_expiring`, crédito livre em pagamento excedente e fiado (`debt_ledger`) limitado a `credit_limit_cents` com subsídio/risco assumido 100% pela `unidade_id` (preservando 100% da comissão do profissional). `professional_wallet_accounts`, `professional_advances` (teto `max_advance_pct` padrão `80`, `0..100`) e `professional_settlement_batches` operam sobre `professional_wallet_ledger` (`038`), confrontando garantia mínima pró-rata exclusivamente contra comissão pura (`partner_quota`) e vinculando `nfse_reference`.
- **Segurança, RLS e Homologação Piloto UI/UX** — as cinco novas tabelas habilitam RLS com policy `escopo_de_leitura` (`flow_escopo_permitido_038(empresa_id, unidade_id)`), revogam privilégios públicos/`anon`/`authenticated` e restringem `UPDATE` do `service_role` às colunas mutáveis de estado/saldo. O rollback `041_down.sql` aborta se houver dados operacionais. A homologação piloto em modo `DEEP` da skill `intelligent-compact-ui-ux` em Checkout/Comanda foi aprovada com nota ponderada `8,70/10` (menor dimensão `8,0 >= 7,0`).

## D-129 — Capacidade M21 e promoção da migration 042

- **Autorização do Platform Owner, 2026-12-06** — promover a `042_capacity_waitlist_resources.sql`, seu rollback `042_down.sql`, gate SQL e provas de concorrência em PostgreSQL 16 descartável. A autorização cobre o registro dos hashes SHA-256 finais de upgrade e rollback em `supabase/migrations.lock`, preservando integralmente as migrations 001–041 e seus hashes. [Migration 042](../supabase/migrations/042_capacity_waitlist_resources.sql) · [Rollback](../supabase/rollback/042_down.sql)
- **Persistência de capacidade** — serviços recebem `has_interleave_pause=false` e offsets opcionais validados. Agendamentos recebem `is_flexible_pro=false` e `resource_id=NULL`. `unit_resources`, `waitlist_entries` e `gap_fill_offers` registram capacidade e ofertas com escopo composto por empresa/unidade. A oferta exige token único, expiração e estado. As FKs e a RLS devem comprovar o escopo e impedir referências cruzadas.
- **Arbitragem no banco** — a RPC `gap_fill_offer_claim` vincula token e slot, consome a oferta e atende a espera na transação da reserva. O trigger de capacidade protege inserções e alterações de agendamentos, e a exclusão GiST protege sobreposição de recurso físico. O guard adquire primeiro uma trava por empresa, antes das travas de profissional e recurso, para evitar inversão entre visitas multisserviço. Esse desenho serializa as escritas de capacidade da mesma empresa e reduz seu paralelismo. O encaixe forçado legado e a remarcação de grupo preservam as exceções autorizadas por contexto confiável. O fuso efetivo é o global `America/Sao_Paulo`, conforme o contrato atual da aplicação.
- **Confirmação atômica** — os gates devem disputar a mesma vaga entre duas ofertas de lista de espera, entre lista de espera e link público comum e entre profissionais diferentes usando o mesmo recurso físico. Cada cenário exige conexões simultâneas independentes, exatamente um vencedor e perdedores com `Horário não está mais disponível`. O gate inclui adicionalmente disputas contra a RPC de reserva legada e um `INSERT` direto. Token, estado da espera e agendamento devem confirmar ou reverter juntos. A integração dos consumidores da aplicação exige preservar essa mesma arbitragem.
- **Ativação** — Split-Time, interleaving e geração/envio automático de ofertas de espera continuam desligados na aplicação. A promoção do schema prepara a persistência e as provas locais de integridade. A habilitação desses fluxos requer integração e validação dos respectivos consumidores.
- **Validação e reversão** — [gate 042](../supabase/tests/gate_042.sql) e [concorrência 042](../supabase/tests/concorrencia_042.sh) compõem o ciclo 001–042 em PostgreSQL 16 descartável, gates de defaults/constraints/FKs/RLS, controles negativos, concorrência e rollback/reaplicação. O rollback deve recusar dados operacionais e flags utilizadas antes de remover schema. Resultados pertencem ao log da revisão validada, com SHA e exit code.
- **Produção e PR** — abrir PR em modo rascunho. Pela D-010, o merge futuro na `main` aplica a 042 em produção e depende da autorização específica para essa integração. A execução local dos gates e a abertura do PR não aplicam a migration em produção.
- **Hashes SHA-256 finais** — upgrade `c1a9ae4842df9e3014ee4ba26fde566c478e2786aa57db4e2d57c7f39e01fd2c` e rollback `d153082e45fad9914c3afd43726b7fcd5e2174e9c21f01d193c925348dc5107a`, registrados na linha 042 de `supabase/migrations.lock`.

## D-130 — Substituição atômica do dia de escala (migration 043, desenho aprovado em 2026-12-08)

- **Autorização do Platform Owner, 2026-12-07** — na auditoria do fluxo de Horários e escalas, o Owner escolheu autorizar a migration 043 antes do redesenho da folha única liga/desliga (opção 3), em vez de remover e recriar exceções em chamadas separadas ou bloquear a edição de dias que já têm exceção.
- **Escopo** — uma RPC `disponibilidade_dias_substituir` que, numa transação, tira de 1–92 datas as exceções gerenciadas pela folha (unidade: horário/fechamento; profissional: horário/ausência), fatia intervalos que atravessam a data e grava o novo estado. Sem tabela, coluna ou constraint nova; funções 013/015/023 intactas; `bloqueio` fora. Desenho: [ESCALAS_043_SUBSTITUIR_DIA_DRAFT.md](planning/ESCALAS_043_SUBSTITUIR_DIA_DRAFT.md).
- **Revisão do desenho, 2026-12-08** — o Owner aprovou as 4 decisões: lista vazia volta à escala padrão; intervalos que atravessam a data são fatiados com a autoria preservada; ausência marcada pelo próprio profissional (D-046) recusa a chamada inteira; `bloqueio` fica fora da folha.
- **Entrega** — [migration 043](../supabase/migrations/043_escala_dias_substituir.sql), [rollback](../supabase/rollback/043_down.sql), [gate 043](../supabase/tests/gate_043.sql) (caminho feliz, fatia, volta ao padrão, sem evento quando nada muda, D-046, atomicidade, cadeia 023 e 16 recusas de entrada) e [concorrência 043](../supabase/tests/concorrencia_043.sh) (duas sessões no mesmo dia serializam; versão antiga na reserva → `HS412`). Rota `PUT /api/disponibilidade/dias` com permissão pelo que muda, inclusive o que sai (unidade → `unidade:horario`; horário de profissional → `escala:editar`; folga/ausência → `escala:bloquear`), conflitos com `409 CONFLITOS_PENDENTES`, `SupabaseRepository.substituirDiasDisponibilidade`, espelho em `memoryBackend` e `disponibilidade-gate` D43. Controles negativos: sem a trava de passado e sem a defesa D-046 no banco o gate SQL reprova; sem a defesa D-046 na rota o D43 reprova.
- **Hashes SHA-256** — upgrade `76b24b422ecd4e45d978ece97999d9b95aa3ae010388becff95765648c603e42` e rollback `dc0bbb89790b462b09291bd3cbb0e66de33193d96bfa405536faf464582da704`, registrados em `supabase/migrations.lock`.
- **Recepção na folha (Owner, 2026-12-08)** — a recepção usa a folha única no que já pode hoje (dar e tirar folga, `escala:bloquear`), sem ganhar `escala:editar`: horário da unidade e horário de profissional continuam com a gestão. Ampliar a matriz de permissões é decisão separada.
- **Produção** — pela D-010, o merge na `main` aplica a 043 em produção e depende de autorização específica do Owner para essa integração. A tela (folha única) vem em PRs seguintes e usa a rota nova.

## D-131 — Auditoria da carteira e recebimentos avulsos no caixa (migration 044)

- **Origem, 2026-12-09** — na auditoria do PR 4a (Onda 07A), o Owner aprovou a opção A (consolidado da equipe e simulação sem trava, #175) e moveu para esta decisão o que não cabe no schema 001–043: o ajuste compensatório com autor e motivo, o crédito avulso pago e a quitação de fiado no caixa por unidade e forma.
- **Escopo** — (A) `client_wallet_ledger` ganha `created_by_user_id` e `reason`, obrigatórios só para `manual_adjust`, `manual_credit_deposit` e `debt_settled_manual`; os lançamentos automáticos não mudam e o trigger append-only da 038 fica intacto. (B) Tabela append-only `caixa_recebimentos_carteira` por `(empresa_id, unidade_id)`, com `forma_code` em FK no cadastro `formas_pagamento`, `data` do caixa, compensação cruzada (`debt_settled_cents + credit_added_cents = amount_cents`; o fiado é abatido primeiro e o excedente vira crédito livre), autor, motivo e `idempotency_key` única. `client_wallet_ledger.cash_receipt_id` liga os lançamentos ao recebimento do mesmo cliente, unidade e empresa (FK composta). RLS e privilégios no padrão 038/041. Desenho e SQL: [CARTEIRA_044_AUDITORIA_E_CAIXA_DRAFT.md](planning/CARTEIRA_044_AUDITORIA_E_CAIXA_DRAFT.md).
- **Rejeitado** — `caixa_ajustes` como `suprimento` (mistura reforço de troco com recebimento, sem forma nem unidade); comanda vazia (o crédito, que é passivo, contaria como venda e inflaria M13); `domain_events` (fila de saída mutável, com despacho externo) e `integration_audit_events` (exige integração) como trilha de auditoria.
- **Invariantes** — nenhuma linha em `comandos`/`comando_itens`: zero impacto em `cotaParte.js` (Lei do Salão-Parceiro) e nas métricas de receita; recebimento de carteira é passivo ou baixa de fiado, nunca venda. D-013: tudo append-only, correção por lançamento novo.
- **Aprovação do Platform Owner, 2026-12-09** — as 4 recomendações do desenho: (1) formas por FK em `formas_pagamento`, sem lista fixa; (2) uma tabela para crédito avulso e quitação, com compensação cruzada; (3) a recepção recebe crédito avulso e quita fiado (`comanda:fechar`), e o ajuste compensatório fica só com a gestão (`comissoes:pagar`); (4) o fechamento de caixa passa a somar esta tabela filtrando pela unidade em uso, sem mudar o resto do caixa neste passo. Profissional comum: 403.
- **Entrega** — [migration 044](../supabase/migrations/044_carteira_auditoria_e_caixa.sql), [rollback](../supabase/rollback/044_down.sql) (recusa se já houver dado da 044) e [gate 044](../supabase/tests/gate_044.sql): 15 recusas (constraints, FKs compostas de tenant, forma fora do cadastro, idempotência, append-only no recebimento e no ledger), RLS ligada com leitura por escopo e `service_role` só com `select`/`insert`, e a recepção da unidade A sem ler o recebimento da unidade B. Ciclo `WITH_ROLLBACK=1 supabase/tests/run.sh` verde em PostgreSQL 16 local (up → gates → rollback → reaplicação 007–044 → gates). Controle negativo: sem o `CHECK` de auditoria o gate reprova. Sem RPC nesta migration, portanto sem espelho em memória; a escrita (serviços, rotas, `CaixaEngine` e o espelho no `MemoryFlowStore`) vem no PR de execução. `doctor` passa a conferir as tabelas de 038, 041, 042 e 044.
- **Hashes SHA-256** — upgrade `592a293223c412190b5c90242de4db0435ceb11124024d8731ce4b812f2acfbc` e rollback `7d1b1b2e427635a64c30ed277d7e3f146dabc11ea03c3573f82c14a5a6148881`, na linha 044 de `supabase/migrations.lock`.
- **Produção** — pela D-010, o merge na `main` aplica a 044 em produção e depende de autorização específica do Owner para essa integração. As colunas novas são nulas e a tabela nasce vazia: nada muda para quem usa o app até o PR de execução.
- **Execução (PR 4b, 2026-12-09, sem migration)** — `POST /api/contas/cliente/:id/ajustes` (`comissoes:pagar`; crédito cria lote, débito consome FIFO o balde escolhido ou só o lote informado; recusa débito que deixe a carteira negativa; não mexe no caixa), `POST …/creditos` e `POST …/quitar-fiado` (`comanda:fechar` com alcance total: recepção e gestão; profissional 403). Transação com `lockScope` → `FOR UPDATE` no cliente → ledger, a mesma ordem do resgate. Idempotência pela chave (replay devolve o original; outra intenção é 409). Quitação: `min(fiado, valor)` abate o fiado e o resto vira crédito livre; sem fiado é 409. O caixa (`GET /caixa/fechamento`, `/caixa/periodo` e o fechamento) soma `caixa_recebimentos_carteira` da unidade em uso (sem unidade em uso, de todas, como o resto do caixa) numa seção própria por forma; o dinheiro entra no esperado da gaveta e nada entra em vendas, comandas ou cota-parte. Ficha do Cliente: "+ Crédito avulso", "Quitar fiado" (com fiado) e "Ajuste / Estorno" (gestão), com prévia da compensação, aviso de caixa e motivo no extrato. Concorrência provada em PostgreSQL 16 local (mesma chave em paralelo grava uma vez; chaves diferentes nunca quitam além do fiado).


## D-132 — Boot enxuto da PWA Business, Onda 1 de desempenho (sem migration)

- **Origem, 2026-12-10** — auditoria externa de cold start (verificada no código em `87692ae`) e linha de base medida com `backend/scripts/medir-boot.js` (API em memória, CSP de produção, 390×844; perfil `4g` = 150 ms RTT, 1,6 Mbps, CPU 4×). Não é produção: serve para comparar antes e depois.
- **Escopo** — (1) um leitor único de `GET /empresa` por sessão (`lerEmpresa`/`salvarEmpresa` em `state.js`), com pedidos simultâneos compartilhados, cache preso ao `empresa_id` da sessão e limpo na troca de contexto; todo `PATCH /empresa` passa por `salvarEmpresa`. (2) `/admin/memberships`, `/admin/unidades`, `/equipe/permissoes` e `/lista-espera` só carregam ao abrir a tela que os mostra; `/saas/dunning`, `/empresa/identidade` e `/agenda/online-novos` ficam no boot porque aparecem na primeira tela. (3) Sem `cloneNode(true)` no boot: na troca de conta ou empresa, as telas operacionais são esvaziadas e escondidas antes da pintura e a página recarrega. (4) `Access-Control-Max-Age: 7200` no CORS. (5) `preconnect` para a API de produção nos 3 HTMLs. Cache `v1-136`.
- **Rejeitado nesta onda** — adiar os `init*()` de abas ocultas (registram ouvintes e estado usados por outras telas; não é trivialmente seguro); Cache-First/`immutable` para JS e CSS (sem hash no nome dos arquivos reintroduz o HTML novo com JS velho de 2026-11-16).
- **Medição (mediana de 5)** — requests de API no boot 51 → 39 (GET 26 → 20, OPTIONS 25 → 19); `GET /empresa` 3 → 1; perfil `rapido` 465 → 383 ms; perfil `4g` 9.456 → 9.358 ms (−1%). O tempo em 4G é dominado pelos 1,47 MB de estáticos sem compressão no servidor local; o cache de preflight não aparece no boot frio porque o Chromium guarda o preflight por URL completa (cada `/agenda?data=` é outra URL) e o contexto é novo a cada rodada.
- **Testes** — asserção "boot do admin faz um único GET /api/empresa" em `regras-agenda.e2e.js` (controle negativo: leitura direta volta a 3 e reprova); teste 10 de `security-headers-gate` (Max-Age na origem permitida, nenhuma liberação para origem recusada, GET sem o cabeçalho; controle negativo sem `maxAge` reprova).
- **Próxima onda** — o ganho em rede lenta depende de bytes: divisão do código por aba (`import()`), versionamento por hash antes de qualquer cache imutável e agenda semanal em uma rota. Conferir a compressão do Render em produção antes de priorizar.


## D-133 — Onda 2 de desempenho do boot: agenda semanal e telas sob demanda (sem migration)

- **Origem, 2026-12-10** — continuação da D-132. A medição mostrou que, em rede lenta, o boot é dominado pelos bytes estáticos, e não pelas chamadas à API.
- **Escopo** — (1) `GET /api/agenda/semana?de=&ate=&marcadores=1` (`agenda:ver`, no máximo 7 dias, 400 para data ou período inválido): uma leitura do período e os ícones calculados de uma vez. Por dia, devolve exatamente o mesmo que `GET /agenda?data=D&marcadores=1`; as duas rotas compartilham `agendaVisivel` (empresa do login, profissional só os próprios, observações de colegas ocultas sem `clientes:contato`). `loadWeekAgenda` faz um pedido só; com backend antigo (404), volta aos 7 pedidos por dia. (2) Escalas e Fichas carregam com `import()` na primeira abertura (com "Carregando…" e "Tentar de novo"), e `escalas-intencoes.css` sai do `<head>`. Os módulos continuam no precache do SW. (3) `medir-boot.js` passa a informar bytes gzip/brotli e os 10 maiores arquivos estáticos; o servidor local não comprime. Cache `v1-137`.
- **Ficaram estáticos, com evidência** — checkout/contasOnda05/comandas (busca do checkout ligada no boot), dashboard/painel/cockpit (eventos `caixa:status` e funções usadas pelo `app.js`), cadastros (lista de espera e `catalog:updated` no boot) e onboarding (roda em todo boot de admin).
- **Medição (mediana de 5, `medir-boot.js 5 1`, contra a D-132)** — requests de API no boot 39 → 21 (GET 20 → 11, OPTIONS 19 → 10); estáticos 1.469 → 1.308 KB sem compressão (gzip 381 → 340 KB); boot `rapido` 383 → 329 ms; boot `4g` 9.358 → 8.381 ms (−10%); Long Tasks 4g 246 → 167 ms.
- **Testes** — `marcadores-gate` M09–M12 (paridade semana × dia para recepção, admin e profissional; isolamento de empresa e unidade; período e data inválidos), com 4 controles negativos; asserção em `agenda-confiavel` (boot com 1 pedido semanal e nenhum por dia); asserção em `escalas` (boot sem `escalas.js`, `fichas.js` e o CSS; abrir a tela os pede), com controle negativo; E2E completo 83/83.
- **Aberto** — nenhuma das duas rotas de agenda filtra por unidade (comportamento anterior mantido; isolamento entre unidades da mesma empresa sem prova). O tempo absoluto em 4G depende de compressão em produção, que não foi verificada.
- **Próxima onda** — versionamento por hash antes de qualquer cache imutável (decisão de build); dividir checkout e painel exige desacoplar ouvintes do boot.


## D-134 — Isolamento obrigatório por unidade na agenda (Red Team P1, sem migration)

- **Origem, 2026-12-10** — Red Team só leitura sobre `main@54e40c2`: a recepção vinculada só à unidade A lia (`/agenda`, `/agenda/semana`, `/agenda/lembretes`, `/agenda/online-novos`, histórico) e alterava (duração, troca de cliente, link do cliente, status de legado) agendamentos da unidade B; `POST /agenda` aceitava profissional de outra unidade e gravava `unidade_id` nulo.
- **Escopo** — `security/agendaUnidade.js` como defesa única: escopo a partir de `req.auth.unit_ids` e do seletor `X-Unidade-Id`; leituras recortadas no `list()` (Supabase e memória, com paridade); rotas por id, séries e atendimentos com 403 `UNIT_NOT_AUTHORIZED`; criação grava a unidade resolvida no servidor (recurso, profissional, seleção ou a única) e recusa profissional fora do escopo. `req.auth.unit_total` diz quantas unidades ativas a empresa tem.
- **Legado sem unidade** — visível e alterável só por quem cobre todas as unidades ativas (sem seletor) ou na empresa com até uma unidade ativa. Nenhum registro antigo é alterado (D-013).
- **Aberto** — `atendimento_criar` (019) não grava `unidade_id`: gravar exige migration autorizada, pré-requisito para liberar multiunidade (hoje sem tela para criar a 2ª unidade). Integrações seguem sem recorte de unidade.
- **Entrega** — PR #182 (`7772501`). Gate `agenda-unidade-isolation` (7 casos; sem o patch 2/7; regra do legado desligada 4/7).

## D-135 — Lentes do Painel (M28) e acessibilidade (M14), onda P1 do PRD (sem migration)

- **Escopo** — lentes Hoje (Precisa, Dinheiro, Caixa, Agenda, Comandas), Financeiro (Precisa, Dinheiro, Caixa, Equipe, Simulador e o cartão M24; só com `painel:financeiro`) e Equipe & Clientes (Precisa, Clientes, Equipe, Agenda) sobre o Bento existente, com tablist/tab/tabpanel e roving tabindex. Filtro por classe própria (`fora-da-lente`), separado da regra de acesso (`hidden`) e das preferências D-109 (`bento-oculto`); "Precisa de você" em todas. Nenhuma métrica recalculada. Lente guardada no aparelho; sem permissão, volta para Hoje.
- **Medição** — CLS 0 (boot e troca); contraste ≥ 4,5:1 calculado nas lentes e cartões em claro, escuro e white-label `#F59E0B`; lentes com 48 px de altura; sem rolagem horizontal em 390 px.
- **Fora** — hero 2x2 novo (a lente Financeiro reusa o cartão M24), contraste do App Cliente.
- **Entrega** — PR #186 (`6fe39ce`). Gate `painel-lentes-m28` + E2E `painel-lentes`; E2E completo 84/84.

## D-136 — Hardening de backend, onda P2a do PRD (sem migration)

- **Escopo** — (1) `getSupabase()` reaproveita um cliente por configuração (cache por SHA-256 de URL, chave e opções; nunca a chave em texto). Os clientes de `auth/provider.js` continuam efêmeros: `signIn`, `refreshSession` e `verifyOtp` guardam sessão em memória e não podem ser compartilhados. (2) `PostgresFlowStore.transaction` e `readOnly` fazem `SET LOCAL statement_timeout` e `lock_timeout` logo após abrir a transação (padrões 10 s e 3 s; `PG_STATEMENT_TIMEOUT_MS` e `PG_LOCK_TIMEOUT_MS`, inteiro positivo, inválido volta ao padrão). `SET LOCAL` termina com a transação, por isso funciona no Transaction Pooler. Pool com `connectionTimeoutMillis` 5 s (`PG_CONNECTION_TIMEOUT_MS`) e `query_timeout` = statement + 5 s (limite do cliente; não cancela no servidor). (3) Tratador global e routers do agendar e do portal do cliente delegam a `next(err)` quando `res.headersSent`. (4) `/api/health/banco` consulta `select('id').limit(1)` sem `count: 'exact'`; resposta `{ ok, banco, time }` igual.
- **Verificado** — gate `p2a-backend-hardening` (9 casos; sem o patch 8 falham), `onda05-boot-producao` atualizado para 5 s.
- **Não verificado** — lock real com `FOR UPDATE` e cancelamento em PostgreSQL 16 (o gate usa pool simulado); impacto de latência medido em produção.

## D-137 — Ledger M16 como fonte única do saldo da equipe (registro em 2026-12-12; sem migration neste PR)

- **Decisão** — `professional_wallet_ledger` (Onda 05, migration 038) passa a ser a fonte única de "quanto o salão deve a cada profissional". `comissao_pagamentos` vira histórico somente leitura; o POST `/comissoes/pagamentos` passa a responder `410` no PR 5. Autorização do Platform Owner em 2026-12-12 (plano de saída do App Barber, PRs 1–5).
- **Estado medido (Gate 0, produção, somente leitura, `origin/main@a1fafc9`)** — 4 de 4 profissionais ativos divergem; maior diferença ledger − legado = −30901 centavos (piso, sem a comissão de assinatura). Causa: até o Hotfix H, o ledger só recebia lançamentos pela 2ª chamada `/contas/checkout/ecossistema`, que depende de condição; nunca houve backfill.
- **Hotfix H (PR #193, `04ebd5f`)** — o fechamento grava `partner_quota` e `tip_exempt` (`order_tips`) na mesma transação da RPC. A gravação em `comando_gorjetas` continua (dual-write aprovado até o PR 5): saldo legado, relatórios, painel e a FK do estorno ainda leem essa tabela; nenhum leitor soma as duas fontes.
- **Leitores hoje** — legado: `/relatorios/meus-ganhos` e `computeGanhosLinhas` (`computeSaldoComissao`). Ledger: `/metas/visao` (`getTeamSummary`) e `alertasFinanceiros` (`passivo_repasse`). Teste `d137-paridade-saldo-equipe`: no modo padrão prova a divergência (4800 × 2900, à mão); com `D137_ENFORCE_PARITY=1` falha até o PR 5 tornar esse modo o padrão.
- **Travas para os próximos PRs**
  - **PR 2 (migration 045)** — acrescentar `payout`, `payout_reversal` e `opening_balance` ao `CHECK` de `tax_classification`. Lote estornado fica no estado terminal `reversed` e um novo lote faz o re-pagamento; assim se preservam `uq_payout_per_batch` e a imutabilidade (D-013).
  - **PR 4** — `opening_balance = legado − ledger`, calculado por profissional no instante do corte, para não duplicar as vendas que entraram nas duas fontes depois do `#193`.
  - **PR 5** — criar o estorno de gorjeta no ledger (lançamento compensatório `tip_exempt` negativo com `reference_ledger_id`, a confirmar em gate contra Postgres) ANTES de parar de gravar em `comando_gorjetas`. Sem isso, quebra a FK `comanda_estorno_gorjetas.comando_gorjeta_id` (009). Parar a gravação legada, migrar os leitores e devolver `410` no mesmo PR.
- **Numeração** — o PR #192 (rascunho de documentação) propôs D-137 para a migração Cloudflare "a confirmar contra a `main` na promoção"; com este registro na `main`, aquela proposta passa a usar o próximo ID livre.
- **Não verificado** — saldo por profissional em produção depois do deploy do `#193`; constraint de sinal em `net_cents` fora das migrations 038–044.


## D-140 — Preparação da 045: ledger de pagamento da equipe (M16)

- **Autoridade e limite** — Platform Owner autorizou expressamente a opção 2 nesta tarefa: preparar migration, rollback e testes em **PR draft**, sem merge nem aplicação em produção. A autorização não libera pagamentos, backfill, novos serviços ou corte do App Barber. Pela **D-010**, um merge futuro pode aplicar automaticamente a 045 em produção; exige liberação própria e preflight remoto antes desse ato.
- **Schema** — `045_equipe_payout_ledger.sql` amplia `tax_classification` com `payout` (negativo), `payout_reversal` (positivo), `opening_balance` (assinado) e `tip_reversal` (negativo). O contrato `tip_reversal` sucede a proposta ainda não implementada de D-137 de usar `tip_exempt` negativo para estorno. As cinco classificações anteriores e o ledger append-only continuam válidos; a FK legada 009 não é alterada.
- **Auditoria e escopo** — `settlement_batch_id` é FK estruturada empresa/unidade/profissional; `source_id` textual não oferece esse vínculo. Lotes recebem `paid_at`, `paid_by_user_id` (membership da empresa) e `cash_flow_entry_id` (empresa/unidade, único). Metadados completos são obrigatórios em `paid`/`reversed` e ausentes em `draft`/`approved`. `paid` congela todo snapshot. Exceção aprovada pelo Owner em 2026-12-14: `nfse_reference` aceita **preenchimento único** (`NULL` → valor não vazio) depois de `paid`, porque a NFSe da cota-parte (Lei 13.352/2016) costuma sair após o pagamento; sobrescrever, limpar ou gravar vazio é recusado, e correção fiscal posterior precisa de trilha própria, nunca reescrita. `reversed` é terminal e conserva a saída original de caixa.
- **Abertura única** — `uq_opening_balance_per_account` permite um único `opening_balance` por conta empresa/unidade/profissional (fotografia única do corte, SPEC §4.3). Correção de abertura errada é lançamento compensatório de outra classe em fatia futura, nunca segunda abertura nem reescrita.
- **Concorrência** — `uq_payout_per_batch` impede payout duplicado; `uq_payout_reversal_per_entry` impede duplicar estorno de payout. `uq_active_settlement_batch_period` impede repetição exata, complementado por `EXCLUDE USING gist` de períodos inclusivos por empresa/unidade/profissional. Lote estornado libera o período para um novo lote. RLS/policies existentes são preservadas, sem novo acesso de anon/authenticated; service_role ganha apenas UPDATE dos três campos de auditoria.
- **Limites estruturais** — CHECK/FK não provam pagamento. O serviço futuro deve, na mesma transação e sob locks determinísticos, conferir saldo, origem/classe/lote/valor de cada compensação e direção/valor da contrapartida de caixa. Nenhuma RPC ou rota de liquidação é ativada nesta fatia. `opening_balance` futuro exige atribuição comprovada do legado à unidade; não duplicar saldo empresarial em filiais. Paridade D-137 alvo continua bloqueada.
- **Paridade em memória** — por decisão do Owner (2026-12-14), a #202 permanece só SQL/governança; `MemoryFlowStore` reproduz estas garantias na PR 3, junto do serviço e das rotas de pagamento.
- **Merge × liberação** — a paridade D-137 alvo bloqueia apenas a liberação de pagamentos (PR 6), não o merge da 045, da qual os PRs 3–6 dependem.
- **Preflight obrigatório** — a 045 recusa qualquer lote `paid` legado sem auditoria e quaisquer lotes ativos sobrepostos, inclusive rascunhos. Não inventa autor/caixa nem remove/reescreve dados para caber nas constraints. Antes de promover remotamente, levantar contagens somente leitura e definir reconciliação autorizada para todo conflito; contagem local zero não certifica produção. O rollback recusa dados/classificações/metadados operacionais novos, preservando integralmente o histórico.
- **Provas exigidas** — runner oficial com `WITH_ROLLBACK=1` em PostgreSQL 16 e compatibilidade PostgreSQL 17; três disputas reais (períodos cruzados, período exato, payout duplicado) com lock observado e exatamente um vencedor; gate RLS/FKs/sinais/estados; controles negativos removendo exclusão, abertura única e o preenchimento único da NFSe; rollback recusado com dados; preflight recusado com legado sintético incompatível. Resultados e SHA testado ficam em PROJECT_STATE e no PR, sem inferir aplicação remota.
- **Imutabilidade** — migrations/rollbacks/hashes 001–044 não foram alterados. Hash SHA-256 UP: `f8392f38d3814e9a0458cb894ef41ba365838dfe23f3e0ee1bac893bc86d0a1f`. DOWN: `98b7d1f2ede80c0223fb6fb0f5945c0fb6dfceaeb54ae7fb111a033cb7f38ab9` (`045_down.sql`).

## D-141 — 046: vínculo permanente comanda↔agendamento e consumo de assinatura (BUG-01, BUG-14, BUG-25)

- **Status** — APROVADA pelo Platform Owner em 2026-12-20 (proposta no PR #214, squash `97f3b4f`; aprovação registrada neste PR). Autoriza **somente** abrir o PR-4b (migration 046, rollback, lock, gates SQL, backend e memoryBackend juntos). Não autoriza merge, aplicação remota, nem virada de `EQUIPE_PAGAMENTOS_LIBERADOS`. Pela **D-010**, o merge do PR-4b aplica a 046 em produção e exige liberação própria.
- **Fonte técnica** — `docs/planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md` em `7f5b2e9`. SHA-256 dos blocos (conteúdo entre as cercas, sem LF final): `vinculo-up` `da9265856bf1d6594138875bdb72a50027428ce65bf21a97c929fdb27bc9fdd1`; `assinatura-up` `f69705c12397f6d005dba398a7ee1033127039f18cd9f1ee8dd99cc3f5025308`; `assinatura-down` `d5d4795b9b58508970f53512e0369dd84a16e07fe62e4fec3772c4a43dae6899`; `vinculo-down` `babf660e5ffe80a32f33d279f6acf1e70bf47035f2315ec5f3906a6eb1d984ff`. Divergência no PR-4b exige nova revisão.
- **BUG-01 · vínculo** — cada par `(empresa_id, agendamento_id)` pertence a no máximo uma comanda, **para sempre**: estorno, inclusive integral, compensa valores (D-013) e não libera a agenda. Venda avulsa continua sem vínculo. Até 20 agendas por comanda; grupo com duas unidades conhecidas diferentes é recusado mesmo para operador com acesso a ambas.
- **Legado** — vínculo só por `snapshot.request.raw` (`agendamentoId`, `agendamentoIds`) ou, para comanda UUIDv8 sem declaração, por correspondência única de `comandoIdDoAgendamento`. Nada inferido de nome, horário, cliente ou status. Agenda com `unidade_id` NULL permanece NULL. Qualquer órfão, ambiguidade, UUID inválido, origem inválida ou duplicidade aborta a carga inteira; correção nunca por edição de recibo ou ledger.
- **BUG-14 · cota** — fechamentos concorrentes da mesma assinatura serializam por lock em ordem de UUID e recontam usos válidos (descontando estornos), inclusive itens da própria venda. Cota esgotada → `ASSINATURA_REGRA_ALTERADA`. Requer READ COMMITTED.
- **BUG-25 · competência** — a venda usa a data financeira de São Paulo; o uso do plano usa o dia civil do atendimento (ou da venda, se avulsa); ciclo ancorado no início da assinatura. Passado não é recalculado.
- **Critérios BUG-14/25** — [x] Owner confirma que a interpretação acima corresponde ao inventário original da auditoria (confirmado em 2026-12-20). Sem essa marca, a D-141 não vigora.
- **Conflitos HTTP (PR-4b)** — `AGENDAMENTO_COMANDA_JA_FECHADA`, `AGENDAMENTO_ESCOPO_INVALIDO` (origem alterada) e `ASSINATURA_REGRA_ALTERADA` → 409; autorização prévia segue 403; replay da mesma intenção devolve o resultado original; intenção diferente com mesma chave → 409. Paridade nas duas vias de `SupabaseRepository` e no `memoryBackend`.
- **Janela operacional** — aplicar com checkout drenado, `lock_timeout` curto, transação única e aborto integral; medir a carga em cópia representativa antes do merge. DOWN (assinatura, depois vínculo) só com checkout suspenso; mantém usos registrados e remove a garantia nova. Não reabrir vendas com versões mistas.
- **Inventário de produção** — REAL em 2026-12-20 11:45:46 UTC (PG 17.11, `rolbypassrls=t`, `BEGIN READ ONLY`/`ROLLBACK`, exit 0, bloco `inventario` de `7f5b2e9`): 52 comandas, 44 com vínculo, zero em todas as categorias bloqueantes. Fotografia de um instante: a carga continua validando na própria transação; repetir o inventário imediatamente antes do merge do PR-4b.
- **Provas exigidas no PR-4b** — runner oficial com `WITH_ROLLBACK=1` (PG16) e job PG17; disputas reais de agenda e de cota com exatamente um vencedor; controles negativos removendo a PK do vínculo e a recontagem; rollback e reaplicação; lock e hashes atualizados; Red Team antes do merge.
- **Flag** — `EQUIPE_PAGAMENTOS_LIBERADOS=false` até merge, deploy e confirmação da 046 em produção.
- **Imutabilidade** — migrations, rollbacks e hashes 001–045 inalterados.
Implementação: PR #223

## D-142 — Compensação da carteira do cliente e conciliação de ciclos absorvidos

**APROVADA pelo Platform Owner em 2026-12-20 (PR #216).** A implementação depende do merge do PR-4b e, se o schema vigente não comportar a fila de conciliação do item 5, de decisão e migration separadas. Não autoriza alteração de saldo em produção, backfill de estornos anteriores nem virada de `EQUIPE_PAGAMENTOS_LIBERADOS`.

Pela D-013, o estorno preserva todos os lançamentos originais. Cada compensação automática registra um novo lançamento vinculado à origem, em centavos inteiros. Repetir o mesmo estorno deve produzir um único efeito no saldo.

| Situação | Tratamento proposto |
|---|---|
| Resgate de carteira na venda estornada | Devolver ao cliente o crédito resgatado correspondente à parcela estornada. |
| Cashback gerado na venda e ainda não gasto | Registrar lançamento negativo de mesmo valor para compensar o crédito. |
| Cashback gerado na venda e já gasto | Encaminhar a parcela consumida para conciliação, preservando os lançamentos originais, sem débito automático nem geração de fiado. |
| Fiado da venda estornada | Compensar a dívida correspondente com lançamento de mesmo valor e sinal oposto. |
| Ciclo de assinatura absorvido no saldo de abertura sem evidência individual suficiente | Encaminhar para conciliação e preservar o histórico do ledger profissional (D-137), sem ajuste automático. |

**Aplicação por parcela e por origem**

1. Para estornos parciais, usar a base financeira atribuível ao componente na venda original. O alvo acumulado em centavos é o valor original do componente multiplicado pela fração acumulada estornada, arredondado ao centavo mais próximo (meio centavo para cima, sobre o valor absoluto). Aplicar somente a diferença para o alvo anterior, incluindo parcelas já conciliadas ou pendentes na apuração anterior. O último estorno integral absorve o resíduo. Usar aritmética inteira. Origem ou base de rateio indeterminada segue para conciliação.
2. Apurar o cashback lote a lote, sob trava, no instante do estorno. Da parcela atribuída ao lote, compensar até o limite do saldo ainda disponível. Encaminhar para conciliação somente a parte efetivamente consumida que cabe na parcela, descontando o que já foi encaminhado em estornos anteriores. Um consumo parcial não torna o lote inteiro ambíguo.
3. No fiado, cancelar a parte da dívida original ainda em aberto, limitada à parcela estornada. Para a diferença já paga com vínculo comprovado à dívida, gerar crédito livre na carteira do cliente, uma única vez e pelo valor correspondente. Isso vale para quitação parcial ou total. Se o recebimento não puder ser individualizado, encaminhar a diferença para conciliação sem lançamento automático.
4. Cashback que expirou sem uso já perdeu seu valor disponível. Registrar a apuração dessa parcela, sem novo débito, crédito ou pendência de conciliação. Em lote com consumo anterior à expiração, separar a parte consumida da parte expirada.
5. O destino da conciliação é uma fila persistente da operação financeira, segregada por empresa e unidade, com responsável financeiro autorizado, referência à origem e ao estorno, motivo, valor, estado e trilha da resolução. Persistir a pendência na mesma transação da apuração. Se o schema vigente não comportar esse registro durável, bloquear a implementação até decisão e migration separadas.
6. Usar o ID persistido do estorno como identidade da operação. Individualizar cada efeito pelo estorno, lançamento ou lote de origem e tipo de compensação. A mesma unicidade vale para pendências. Reentrega ou repetição concorrente deve recuperar a apuração original, inclusive quando o saldo ou a validade do lote já tiver mudado.

- **Escolhas confirmadas pelo Owner (2026-12-20)** — fiado já pago com vínculo comprovado vira crédito livre do cliente (item 3); cashback consumido, valor inconclusivo e ciclo absorvido sem evidência seguem para a fila de conciliação, sem débito automático e sem geração de fiado. Estornos anteriores à implementação não são reprocessados automaticamente; levantamento e eventual compensação exigem inventário somente leitura e autorização própria.

## D-143 — 047: fim da leitura direta das tabelas da 040 e índices de agenda e caixa

- **Status** — PR rascunho autorizado pelo Platform Owner em 2026-12-23 ("abra a 047 em PR rascunho"). **Merge e SQL remoto não autorizados** naquela data.
- **Atualização de 2026-12-26** — Mesclada no PR #232 (`1f766e7`) com liberação do Platform Owner e aplicada em produção, depois da prova da 046 com comanda sintética e da pré-checagem somente leitura registradas no PR. `047` conferida em `list_migrations` em 2026-12-27.
- **Decisão** — Revogar `SELECT` de `authenticated` em `no_show_governance_policies`, `appointment_deposits_ledger`, `client_b2c_subscriptions` e `no_show_attendance_events`. A API passa a ser a única via de leitura, com o RBAC do backend. Policies e grants de `service_role` permanecem.
- **Índices** — Criar `agendamento_eventos (empresa_id, tipo, created_at desc)` e `caixa_movimentos (empresa_id, data)`, sem `CONCURRENTLY`, na mesma transação e com `lock_timeout` de 5 s.
- **Motivo** — O grant da 040 permite que qualquer vínculo ativo na filial, inclusive `profissional`, leia assinaturas e sinais de clientes sem verificação da ação.
- **Produção** — Pela D-010, o merge na `main` aplica a 047. Exige liberação própria, prova da 046 com comanda real e pré-checagem somente leitura. Red Team local sem P0/P1 em 2026-12-23.
- **Rollback** — `047_down.sql` remove os índices e restaura o grant da 040, reabrindo a leitura direta. Exige autorização.
- **Fonte técnica** — `docs/planning/LEITURA_DIRETA_E_INDICES_047_DRAFT.md`, com os hashes dos blocos. Divergência exige nova revisão.
- **Imutabilidade** — Migrations e rollbacks 001–046 permanecem inalterados.
- **Relação com a D-144** — Exceção à regra de não criar migration por enquanto, restrita à preparação deste PR.

## D-144 — Asaas como fornecedor de cobrança, limite de uso desligado e SQL reunido em campanha futura

**Decidido pelo Platform Owner em 2026-12-23.** Sem migration, ativação ou contratação. A 047 (D-143) é a única exceção, em PR rascunho naquela data e aplicada em 26/12.

- **Cobrança** — Asaas é o fornecedor. Encerra a comparação aberta com GalaxPay e outros; confirma a direção de 2026-11-30 (D-113). O banco só aceita `stripe_b2b`, `stripe_connect` e `pix_psp` como provedor, então a ativação depende de migration. Não registrar cobrança do Asaas sob um provedor Stripe para contornar a restrição. Webhook, billing e outbox seguem bloqueados até sandbox, migration e Red Team próprios; a cobrança dos salões mantém os pré-requisitos de `INTEGRACOES_FUTURAS.md` §8.
- **Limite de uso** — `API_RATE_LIMIT_MAX=0` em produção até haver medição do pico por usuário.
- **E-mail transacional e entrada do salão** — aguardar; na retomada, escolher pelo melhor custo-benefício. Até lá, a entrada do salão continua assistida.
- **Migrations** — nenhuma nova por enquanto. As pendências serão tratadas numa campanha futura, inventariada em `docs/planning/MIGRACOES_PENDENTES.md`. Cada arquivo continua exigindo autorização específica; esta decisão não autoriza SQL.

## D-145 — Guarda do fechamento de caixa: só a preparação em PR rascunho

- **Autorização do Platform Owner, 2026-12-23** — exceção à D-144 somente para preparar o SQL da guarda (efetivar ou cancelar uma tentativa de fechamento), com rollback, gates e validação isolada, em PR rascunho separado.
- **Não autorizado** — merge, número de migration, lock, SQL remoto, aplicação em produção e liberação do #235. A promoção exige nova decisão.
- **Fonte técnica** — `docs/planning/CAIXA_GUARDA_FECHAMENTO_DRAFT.md`.
- **Inalterado** — D-013, D-099, limite de uso da D-144 e migrations 001–046.

## D-146 — Crédito, fiado e troco dentro do fechamento da comanda; vendido separado de recebido

**Desenho aprovado pelo Platform Owner em 2026-12-27 ("Todos, e instale"; "Tudo aprovado").** Sem migration. Merge, concessão da permissão à equipe e qualquer mudança no banco têm autorização própria. A numeração pula a D-145, usada pelo rascunho do PR #236.

- **Um pedido só** — `POST /checkout/close` aceita `carteira { resgateCentavos, fiadoCentavos, trocoCentavos, trocoFormaCode }`. `payments` leva só dinheiro que entrou; a soma com crédito e fiado fecha o total. Saldo e limite são conferidos sob trava e os lançamentos saem na mesma transação da comanda: recusou, nada é gravado. `/contas/checkout/ecossistema` fica com cashback e comissões.
- **Vendido × recebido** — as formas internas `carteira_credito` e `carteira_fiado` são reservadas ao servidor e não aparecem no cadastro nem somam em caixa, período, resumo, fluxo e cockpit. Troco guardado e quitação entram no dia em que o dinheiro entra (`caixa_recebimentos_carteira`).
- **Permissão** — `comanda:carteira` ("Lançar fiado, crédito e troco"), sensível, começa só com a gestão e pode ser concedida pelo proprietário a qualquer papel. Isso substitui, só para esta ação, a regra de 2026-11-15 de que o profissional não recebe permissão ligada a dinheiro. Comanda de colega continua exigindo `comanda:fechar` por inteiro, e o limite de fiado de cada cliente continua valendo. Crédito avulso, quitação e ajuste mantêm as regras da D-131.
- **Estorno (D-142)** — reparte dinheiro, crédito e fiado pela fração acumulada; o último absorve o resíduo; repetir tem um efeito. Fiado em aberto é cancelado; fiado comprovadamente pago volta como crédito. Crédito devolvido volta com o tipo e a validade do lote de onde saiu; se venceu, volta como crédito livre.
- **Limites frente à D-142, item 5** — o schema não tem fila de conciliação com estado e responsável. Cashback já gasto fica (até a D-148, que passa a descontar do crédito restante) no evento `carteira.estorno_comanda_lancado`, na mesma transação, e no aviso da tela. Fiado cuja quitação não dá para individualizar é recusado com 409, sem efeito. A fila continua em `planning/MIGRACOES_PENDENTES.md`.
- **Limite conhecido** — cashback gasto numa comanda e devolvido pelo estorno dela volta num lançamento novo. Se a venda que o gerou também for estornada depois, ele aparece como já usado, sem cancelamento automático. Resolvido na D-148.
- **Comandas anteriores** — não são reprocessadas. Comanda com carteira lançada à parte não estorna por aqui (`ESTORNO_CARTEIRA_SEPARADA`).
- **App em cache** — a versão anterior recebe 409 `APP_DESATUALIZADO` antes de gravar, quando a comanda tem cliente.
- **Gorjeta** — a do profissional é a que entrou no pagamento, repartida no fechamento. Não pode ficar fiada (`GORJETA_FIADA`). A caixa "Gorjeta separada por profissional" saiu da tela; a divisão por pessoa é decisão à parte.
- **Fora** — teto para o troco guardado e desligar a carteira por empresa ficam para depois.

## D-147 — Fiado com vários lançamentos e teto do troco guardado

**Regras aprovadas pelo Platform Owner em 2026-12-27 ("Seguir as 3 no #295").** Sem migration. O merge tem autorização própria. Os dois primeiros itens fecham limites registrados na D-146.

- **Estorno com vários fiados** — a quitação abate a dívida do cliente como um saldo só e não diz qual comanda pagou. O estorno abate primeiro o que ainda está em aberto e só o que passar disso volta como crédito livre. Na empresa, crédito menos dívida dá o mesmo resultado em qualquer divisão, então nenhum valor é presumido. Com mais de uma unidade, o crédito nasce na unidade da comanda estornada. Substitui, só para o fiado, a parte final do item 3 da D-142 (encaminhar para conciliação quando o recebimento não puder ser individualizado). Dívida que não bate com os lançamentos continua recusada com 409 `ESTORNO_FIADO_INDETERMINADO`.
- **Teto do troco** — até R$ 200,00 por comanda (`TROCO_MAX_CENTAVOS` em `flow/CarteiraNoFechamento.js`), igual para todos. Acima disso, 422 `TROCO_ACIMA_DO_TETO` na prévia e no fechamento, sem nada gravado. Valor maior entra pelo Crédito avulso da ficha (recepção e gestão, com motivo). Teto por empresa depende de coluna nova e fica para depois.
- **Quem recebe o fiado** — nada muda: só recepção e gestão (D-131). `comanda:carteira` deixa o profissional lançar fiado, não receber o pagamento dele.
- **Fora** — cashback já gasto segue a D-142 (informado, sem débito automático) até decisão do Owner.

## D-148 — Cashback já gasto sai do crédito restante no estorno

**Escolha do Platform Owner em 2026-12-27 ("Preparar o desconto").** Sem migration. O merge tem autorização própria. Muda a linha "Cashback gerado na venda e já gasto" da D-142 e a parte correspondente dos itens 2 e 5.

- **Regra** — no estorno, a parte já gasta do cashback que a comanda gerou é descontada do crédito que o cliente ainda tiver na unidade, no mesmo ato e por lançamento novo (`estorno_cashback_gasto`). Sai primeiro o crédito que vence, depois o crédito livre, que pode ser troco guardado ou crédito avulso pago pelo cliente. Entra na conta o crédito devolvido pelo próprio estorno.
- **Limite** — nunca passa do crédito existente, nunca gera fiado e não mexe no caixa. O que faltar fica no aviso da tela e no evento `carteira.estorno_comanda_lancado`; não é cobrado depois, nem quando a comanda que gastou o cashback é estornada em seguida e o devolve.
- **Uma vez só** — estorno repetido ou em partes não conta de novo o mesmo gasto, inclusive com o cashback vencido. Cashback que a gestão já tirou por ajuste, que venceu ou que voltou por outro estorno não conta como gasto. Somando cancelamento, ajuste e desconto, nunca sai do cliente mais do que a comanda gerou.
- **Estornos anteriores** — não são reprocessados.

## D-149 — Comandas em linha do tempo

**Desenho aprovado pelo Platform Owner em 2026-12-27 ("Adotar", "Aprovado").** Só tela: sem migration e sem rota nova. O merge tem autorização própria. A tela Agenda não muda.

- **Uma lista só** — as duas visões de Comandas (atendimentos da agenda e histórico) viram uma linha do tempo aberta em hoje: faixa de dias com o passado à esquerda e o futuro à direita, e período pelo calendário (D-127). Substitui, em Comandas, a troca de modo, o campo de data e o botão Atualizar da D-082. O período do histórico continua limitado a 92 dias.
- **Sem cobrança no topo** — atendimento aberto cujo término já passou, de hoje e dos 6 dias antes. Quem está em atendimento hoje não conta. "Cliente faltou" pede confirmação e usa a rota de status da agenda.
- **Dia futuro** — a lista não oferece Cobrar, porque a venda entra no caixa de hoje. "Cobrar adiantado" fica no detalhe, com esse aviso.
- **Quem vê o quê** — a tela usa as permissões que já existem. Sem `comanda:historico`, nenhum valor e nenhuma comanda recebida. Estornar abre o mesmo formulário do Painel, para quem já podia.
- **Busca** — responde última e próxima vez de um cliente com a ficha (`GET /clientes/:id/ficha`). Quem não voltou por serviço depende de consulta nova no servidor e fica fora.
- **Leitura** — hoje e os 6 dias antes vêm num pedido só de `/agenda/semana`. Em período com mais de 35 dias, o cartão A cobrar e a lista vazia dizem o trecho conferido e não afirmam zero. Com a tela aberta, o que vence sobe pelo relógio do aparelho no fuso do salão, sem consulta; na virada do dia, lê uma vez.

## D-150 — Preço combinado e cortesia por serviço

**Regras ditas pelo Platform Owner em 2026-12-27:** preço zero no serviço entra como cortesia; na cortesia o colaborador "Não recebe" comissão; a comissão segue o preço combinado; muda preço ou dá cortesia "Só quem eu liberar", com registro; pode liberar "Profissional também". Sem migration. O merge e a liberação para cada pessoa têm autorização própria.

- **Pedido** — `itens[].ajustePreco`: `{ tipo: 'combinado', valorCentavos }` ou `{ tipo: 'cortesia' }`; sem ele, vale a tabela. A tela transforma o zero digitado em cortesia escolhida; o servidor recusa combinado com zero. Preço solto no item continua proibido.
- **Conta** — o servidor resolve o preço de tabela (ou o do profissional), troca pelo ajuste e segue a conta de sempre: comissão, taxa e rateio da gorjeta saem do valor efetivo. Comanda só de cortesia fecha com total zero, sem pagamento fictício.
- **Permissão** — `comanda:preco`, sensível, só do proprietário por padrão; ele libera por pessoa: gerente, recepção ou profissional. Substitui, só para esta ação, a regra da D-032 de que o profissional não recebe permissão de preço; a tabela de preços continua fora do alcance dele. O profissional liberado muda só as próprias comandas; a do colega continua exigindo `comanda:fechar` por inteiro. O desconto no total pede a mesma permissão.
- **Registro** — a comanda guarda o preço de tabela, o ajuste e o autor do fechamento no recibo imutável. Preço, cortesia e desconto exigem pessoa identificada; integração não muda preço. Ajuste igual à tabela não conta como mudança, e por isso o histórico sabe qual linha mudou. Corrigir depois é estornar e refazer (D-013).
- **Estorno** — devolve o que entrou. Cortesia não devolve dinheiro.
- **Não mistura** — o mesmo item não usa plano e ajuste; item ajustado igual a um uso do plano na mesma comanda é recusado; comanda com sinal pago não aceita ajuste.
- **Risco aceito** — quem fecha a própria comanda pode receber em dinheiro e lançar cortesia. O recibo guarda quem deu cada cortesia, o detalhe da comanda mostra o nome, e o proprietário retira a permissão quando quiser.
- **Tela** — tocar no serviço abre o campo do preço combinado; o botão diz "Usar R$ 45,00" ou "Dar cortesia", e a cortesia só sai pelo botão. Quem não foi liberado vê o preço e o motivo, sem campo. Trocar o serviço, ou o cliente por outro, volta à tabela.
- **Fora** — produto (o custo mínimo continua valendo) e motivo escrito.

## D-151 — Limite de fiado definido na ficha do cliente

**Pedido do Platform Owner em 2026-12-27 ("Preparar o limite").** Sem migration: usa `clientes.credit_limit_cents` (041, padrão zero). O merge tem autorização própria. Até aqui nenhuma tela ou rota gravava o limite, e todo fiado era recusado com `CREDIT_LIMIT_EXCEEDED`.

- **Quem** — só a gestão (`comissoes:pagar`, a mesma do ajuste da D-131). Recepção e profissional recebem 403. O cadastro e a edição comum do cliente ignoram o campo.
- **O que vale** — um limite por cliente, para a empresa inteira. Zero, o padrão, é "sem fiado". O fechamento continua conferindo sob trava (D-146).
- **Baixar o limite** — não mexe na dívida nem impede de quitar; só impede fiado novo.
- **Um pedido vale uma vez** — o pedido leva a versão do limite que a tela leu: quantas mudanças ele já teve. Se outra mudança entrou antes, 409 `LIMITE_JA_MUDOU` e a ficha recarrega. A versão só cresce, então um pedido antigo que chega de novo nunca reativa um limite revogado, nem quando o valor volta ao que ele viu. Confirmar o valor que já vale também conta como mudança e derruba pedido anterior ainda a caminho; só a repetição de um pedido já gravado não grava de novo.
- **Registro** — evento `carteira.limite_fiado_alterado` na mesma transação, com autor, valor anterior e novo. É o mesmo lugar do evento do estorno (D-146). A versão é a contagem desses eventos: eles não podem ser apagados sem outra forma de versão. A trilha própria e a tela de histórico dependem de migration e ficam para depois.

## D-152 — Comanda só fecha horário de hoje ou de dia passado

**Pedido do Platform Owner em 2026-12-28 ("Impossível fechar comanda futura. Apenas do dia ou passada.").** Sem migration. O merge tem autorização própria. Substitui o "Cobrar adiantado" do item Dia futuro da D-149.

- **Regra** — comanda ligada a um horário só é conferida ou fechada se o dia dele, no fuso da empresa, for hoje ou já passou. Hoje mais tarde fecha; amanhã não. Vale para todos os horários da comanda. Recusa: 409 `AGENDAMENTO_FUTURO`, sem gravar nada.
- **Repetição** — reenviar uma comanda já gravada devolve o mesmo comprovante, mesmo que o horário dela seja futuro. A reconciliação da agenda de comanda já gravada também continua.
- **Dia da venda** — não muda: comanda de dia passado entra no caixa de hoje (D-012).
- **Tela** — horário futuro não oferece fechar e diz o motivo. Quem veio antes tem o horário mudado para hoje na agenda, com as regras e o registro de sempre; o botão "Trazer para hoje" faz isso num toque, com Desfazer, menos em atendimento com vários serviços e em horário com sinal.
- **Fora** — comanda sem horário vinculado e a trava de caixa aberto.

## D-153 — Fiado só depois do crédito, e o que entrou em toda tela

**Escolha do Platform Owner em 2026-12-28 ("Preparar os 4"), depois do teste dele no celular.** Sem migration. O merge tem autorização própria. Completa a D-146 e a D-151.

- **Crédito antes do fiado** — enquanto o cliente tiver crédito na unidade da comanda, cashback no prazo incluído, a comanda não aceita fiado: 422 `CREDITO_DISPONIVEL`, na prévia e de novo no fechamento, sob a trava do cliente. Crédito vencido ou de outra unidade não conta. A tela não usa o crédito sozinha: oferece, e a pessoa toca. Se o servidor recusa pelo saldo ou pelo limite, a tela relê a conta.
- **Limite** — vale para o que sobra depois do crédito. Cliente sem limite de fiado pode completar com o crédito que tem.
- **Rótulo** — o número grande da barra é o que entra agora; se for diferente do total, o rótulo diz "Recebe agora" e o total. Na comanda fechada, o número grande é o total, e a linha de baixo diz quanto entrou.
- **Taxa** — o recebimento de carteira não grava taxa. O caixa do dia calcula com a taxa atual do cadastro e diz isso; mudar a taxa muda o que aparece em dia passado. É informativa: não entra em Taxas de pagamento, no bruto nem na gaveta. O troco não paga de novo a taxa fixa da comanda; se só o troco passou no cartão (comanda coberta por plano ou crédito), a taxa fixa dele não aparece. O caixa por período ainda não mostra.
- **Troco guardado** — aparece no recibo, fora do valor da venda, e no estorno, que não o desfaz: ele já é crédito do cliente (D-146).

## D-154 — Preparação da migration 048: guarda do fechamento de caixa

**Owner, 30/12/2026, 05h18 BRT: “Migração aprovada”; 05h19: “Autorizo todas essas migrações”.** O primeiro passo é transformar o contrato D-145 homologado no #236 em SQL numerado, com UP/DOWN idênticos aos blocos aprovados. A aprovação cobre a preparação das migrations da guarda, caixa por período, pacotes flexíveis, contas a pagar, conciliação de estornos e integração Asaas, em PRs separados. Este PR limita-se à 048 e seu lock; a promoção exige gates na base final, auditoria cruzada, recuperação e pré-checagem do ambiente. Nenhuma alteração financeira, dado real ou concessão a usuários.

- Próximo número livre: 048, guarda. As reservas anteriores de pacotes e contas a pagar são substituídas por numeração na efetiva preparação, após o caixa por período; não aplicar migrações fora de ordem.
- A guarda registra intenção terminal, não lançamento financeiro. Backfill sob trava transacional; referências, RLS, acesso exclusivo ao papel de serviço e imutabilidade preservados.
- DOWN somente se não houver cancelamentos e o caixa por período não estiver aplicado; após uso, fix-forward. Nunca apagar histórico para liberar rollback.
- Produção ainda não aplicada neste PR de preparação. #238 só fica apto após presença da 048, paridade e teste de recuperação.

## D-155 — Preparação da migration 049: caixa por período

**Owner, 28/12/2026:** adotou o desenho às 6h15 ("Adotar, recepção também abre") e às 7h44 autorizou "Criar em rascunho após o Kata": migration, servidor e telas em rascunho, depois do PASS no #312. O PASS saiu em 30/12 e o #312 entrou na `main` só com documento e prova. A D-154 também cobre a preparação desta migration. **Não autoriza aplicar:** o merge aplica SQL em produção (D-010) e pede sim próprio, depois da `048` confirmada.

- **Caixa** — vale da abertura ao fechamento, não mais um dia. O fundo é o contado na abertura. Cada comanda, movimento, retirada e recebimento de carteira grava em qual caixa entrou. Substitui, para a conferência, o "fechar é de um dia" da D-088 depois da primeira abertura; os relatórios continuam por data.
- **Trava** — com o caixa fechado, comanda, estorno com devolução, retirada, reforço e recebimento de carteira são recusados. Só vale depois da primeira abertura da empresa.
- **Quem** — recepção e gestão abrem, conferem e fecham (`caixa:fechar`). Reabrir é só da gestão, com motivo, até a próxima abertura: o desenho adotado deixava a recepção reabrir, e o contrato gerencial de 30/12 trata reabertura como exceção. Ficou o mais restrito, sem PIN, até o Owner decidir.
- **Contagem cega (D-099)** — continua: antes de fechar, a recepção só sabe que não bateu.
- **Restauração de backup** — `ordem` é identity. `restore-check.js` passou a restaurar colunas identity e a continuar a sequência. Sem isso, a restauração falhava em qualquer tabela com identity que tivesse linhas, inclusive o extrato de carteira (`lot_sequence`, 038).
- **Telas** — em PR próprio, empilhado neste: `ui/gaveta.js`. Antes da primeira abertura, a tela de um dia continua inteira; depois, ela vira relatório por dia da gestão.
- **Falta** — auditoria de outra família, teste no aparelho, backup real restaurado e a `048` ativa.
