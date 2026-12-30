# Produção contínua por risco — DRAFT, modo SOMBRA (HOPE-CD-001)

**Situação em 2026-12-24, base `783c806` (HOPE-CD-002):** proposta e classificador local, com três classes candidatas para homologação (seção 9). Nada ativo: sem workflow, sem merge automático, sem mudança de configuração, AGENTS.md intacto.
`PASS_CANDIDATE` quer dizer "nada encontrado contra". **Não autoriza merge nem release** (`autoriza_release` e `automacao_permitida` são sempre `false`). Este documento preserva a proposta histórica de 24/12; prazos e lacunas abaixo não são decisões atuais. Para o fluxo vigente, consulte [AGENTS.md](../../AGENTS.md#evidência-e-colaboração) e [estado atual](../PROJECT_STATE.md#estado-atual).

## 1. O que o merge na `main` fazia em 24/12

> Desde 27/12 (#280) a PWA só é publicada depois do CI verde, e só `dist/legacy`. O quadro vigente está em [Estado atual](../PROJECT_STATE.md#estado-atual).

| Superfície | Efeito do merge | Como se sabe o que está no ar |
|---|---|---|
| PWA (GitHub Pages) | Publica a árvore inteira do repositório | REAL: `deployments` informa SHA e resultado |
| Banco (Supabase) | Aplica migration nova em produção (D-010) | PARCIAL: check `Supabase Preview` da `main` tem um `success` e dois `in_progress` que nunca fecharam |
| API (Render) | Publica o backend, conforme os documentos | PARCIAL: o conector do Render informa o commit `live`; o gate pela linha de comando não o alcança (lacuna 3) |
| API (Cloud Run) | Nenhum: só `workflow_dispatch`, com aprovação do environment | D-139 DRAFT |

Banco e API partem do mesmo merge, sem ordem garantida (inferência, confiança média). Por isso toda migration precisa funcionar com a API anterior e com a nova.

**Autoridade (conferida em 2026-12-24):** a `main` exige de todos os cinco checks, com o app de origem: `Gates offline`, `E2E da PWA`, `Migrations + gates SQL`, `Integração Financeira` (GitHub Actions) e `CodeQL` (GitHub Advanced Security). Isso a API pública da branch confirma.
O Owner informou, pela tela do GitHub em 23/12 às 22:58 BRT: `strict` ligado, administradores sem bypass, PR obrigatório, force push e exclusão desligados. O gate **não** consegue ler esses campos: `branches/main/protection` responde 403 à identidade atual, e isso é HALT. Declaração não entra como evidência.

## 2. Matriz de risco e gates
Vale a maior classe entre todos os arquivos, inclusive o nome antigo de um renomeado. Caminho fora da matriz é ALTO. A fonte é `REGRAS` em [`scripts/cd-risk-gate.mjs`](../../scripts/cd-risk-gate.mjs).

| Classe | O que entra | Melhor resultado possível |
|---|---|---|
| BAIXO | Markdown comum | `PASS_CANDIDATE` |
| MEDIO | CSS, lista curta de telas sem dinheiro nem sessão (`painelRitmo` e `graficoComposicao` agora são ALTO), teste novo, troca só de `CACHE_NAME` | `PASS_CANDIDATE`, com E2E completo |
| ALTO | Banco, dinheiro, sessão/RBAC, backend, dependência, plataforma, workflow, teste existente, AGENTS, DECISIONS, evidência datada e o próprio gate | `REQUIRES_OWNER` nesta etapa; ver etapa 5 |
| IRREVERSIVEL | Migration destrutiva, com SQL dinâmico ou diff ilegível | `REQUIRES_OWNER`, com autorização específica, provas e risco residual escritos |

**Todos os PRs precisam de:**
- **Identidade:** commit de merge igual ao informado pelo PR, com árvore e exatamente dois pais (`main` atual e head atual); branch zero commits atrás; e o log de cada job traz o SHA completo desse merge no `fetch` do checkout. SHA igual garante a mesma árvore; mesmos pais com outro merge é HALT.
- **Gates:** última execução `success`, do app esperado. Erro, pendente, `skipped`, `neutral`, cancelado, ausente ou desconhecido é HALT.
- **Proteção:** a `main` exige de todos, com o app de origem, `Gates offline (sem Supabase)`, `Migrations + gates SQL (Postgres 16)`, `E2E da PWA (Playwright + CSP do render.yaml)`, `Integração Financeira (Postgres 17)` e `CodeQL` (o resultado, não o job `CodeQL (JavaScript)`). A proteção detalhada precisa trazer `strict` e administradores ligados, PR obrigatório, lista de bypass **informada e vazia**, force push e exclusão desligados. Campo ausente é HALT.
- **PR:** aberto, fora de rascunho, sem conflito, dependência, commit de outro PR aberto, conversa ou caixa `[ ]` pendente.
- **Segurança:** alerta que não existe na `main` é `ALERTA_NOVO`, HALT em qualquer severidade. Alerta legado alto, crítico ou sem severidade continua HALT (`ALERTA_ABERTO`); aceitá-lo exige decisão própria. Lista ilegível é HALT.
- **Produção:** Pages na `main` atual; monitor verde há no máximo 60 minutos, rodado na `main` atual depois da publicação dela. O commit da API não tem fonte, então `MONITOR_SEM_SHA_DE_PRODUCAO` é HALT fixo na CLI.
- **Base verde:** a `main` atual tem todos os gates verdes, inclusive o resultado `CodeQL`. É **pré-condição, não prova de recuperação**.
- **Resposta completa:** campo ausente, vazio ou malformado na API é HALT.
- **Gate:** o arquivo executado é igual ao da `main`.

**BAIXO e MEDIO** exigem ainda aprovação no head atual, de colaborador que não abriu o PR **nem escreveu ou coassinou commit nele**, e que não seja robô. Autoria desconhecida ou lista de commits cortada impede a prova.

**Reversão ensaiada:** nenhuma API prova isso. O resultado traz sempre `ROLLBACK_NAO_ENSAIADO` em `bloqueios_automacao`, e nenhum campo ou texto o remove. Sem ensaio registrado e verificável, a automação futura fica bloqueada, inclusive para BAIXO.

**Provas extras de ALTO**, a cargo do Owner:
- **Banco:** PG17 isolado com up/down/reaplicação, concorrência, `lock_timeout`, N/N-1, conciliação, pré-checagem em produção e backup recente restaurado.
- **Tela com dinheiro ou sessão:** Playwright com usuário fictício, RBAC e isolamento por empresa e unidade.
- O campo `provas_exigidas` lista as de cada domínio. O classificador **não** confere se foram feitas.

Texto, etiqueta ou campo do PR só restringe, nunca libera. Não existe opção de anexar atestado.

## 3. Uso e certificado

```bash
node scripts/cd-risk-gate.mjs --pr 232
```

Imediatamente antes do merge, repetir com os quatro SHAs do certificado lido; qualquer diferença é HALT `CERTIFICADO_VENCIDO`:

```bash
node scripts/cd-risk-gate.mjs --pr 232 --confirma <head>:<base>:<merge>:<árvore>
```

Exit: `0` PASS_CANDIDATE, `1` HALT, `2` uso inválido, `4` REQUIRES_OWNER. O cliente só faz GET, em lista fechada de caminhos deste repositório.
O certificado traz head, base, merge, árvore do merge, blob do gate, id e resultado de cada check e o SHA-256 da evidência. Vale só para esse trio de SHAs: qualquer push ou avanço da `main` o invalida. Não é assinado; quem decide deve gerar de novo, não aceitar cópia.

## 4. Backup, restauração e roll-forward
Procedimento de backup: [`RUNBOOK_BACKUP.md`](../RUNBOOK_BACKUP.md). O que muda para publicação contínua:

1. **Antes de migration:** backup do dia, restaurado em banco descartável com `restore-check.js`. O último registrado é de 13/12, anterior à 046, e não há rotina automática.
2. **Falha só no app:** PR de reversão para a última revisão verde, mantendo a proteção do service worker ([RUNBOOK](../../RUNBOOK.md)). O banco fica como está; por isso a API anterior precisa aceitar o schema novo.
3. **Falha no banco:** migration nova que corrige (roll-forward). Não editar a publicada nem rodar `NNN_down.sql` em produção por reflexo: o down pode reabrir acesso ou perder dado.
4. **Dado financeiro errado:** estorno ou lançamento compensatório (D-013).
5. **Perda total:** restauração é operação do Owner, em projeto novo ou vazio. Nunca automática. Logins (`auth`) não estão no backup.
6. **Depois de publicar:** conferir SHA no ar, `/api/health`, `/api/health/banco`, login e PWA; observar por 30 minutos (hipótese a calibrar). Vermelho interrompe a fila e chama o Owner.

## 5. Pilotos (somente leitura, 2026-12-23, base `9251c38`)
Quatro PRs, todos HALT. O detalhe está no histórico deste arquivo.
- **#232 (banco):** CI todo verde e GitHub `clean`, com pré-checagem de produção pendente. CI verde não basta. No PostgreSQL 16 descartável, o down da 047 **reabre** leitura direta de 4 tabelas: corrigir por migration nova, não pelo down.
- **#238 (dinheiro e sessão):** checks obrigatórios verdes com o resultado `CodeQL` reprovado; o job `CodeQL (JavaScript)` passa mesmo assim.
- **#234 (dependência):** verde antigo e vermelho recente no mesmo SHA; vale o mais recente.
- **#233 (workflow):** muda o login do deploy, que o CI do PR não exercita.

## 6. O que falta para ativar

| # | Lacuna | Evidência | Quem resolve |
|---|---|---|---|
| 1 | Ler alertas do CodeQL | O Owner lê pela tela; a API responde 403 à identidade do gate | Owner: `security-events: read` para essa identidade |
| 2 | Ler a proteção detalhada | Os cinco checks já são exigidos (**resolvido em 23/12**). `strict`, administradores e bypass: API 403 | Owner: leitura de administração (`administration: read`) para a identidade do gate. Na primeira leitura real, conferir se a lista de bypass vem vazia ou ausente: ausente é HALT |
| 3 | Saber o commit da API no ar | O gate já confere uma lista de deploys do Render (único `live`, mais recente, commit igual à base), mas a CLI não tem essa fonte. Os `deployments` do Render no GitHub são de **outro serviço** e pararam em 11/12: não usar. `/api/health` e monitor não trazem commit | Sem segredo novo: expor o commit em `/api/health`, em PR próprio. Só então retirar o HALT fixo |
| 4 | Monitor no ritmo previsto | Cron pede 48 execuções/dia; as 30 últimas cobrem 6,7 dias (cerca de 4,5/dia), com intervalo de até 10 h | Fonte externa; o UptimeRobot já é citado nas decisões |
| 5 | Revisor independente | PRs do agente saem na conta do Owner, e o GitHub não aceita aprovar o próprio PR | Identidade separada para o executor; sem ela, nem BAIXO passa |
| 6 | Reversão ensaiada, com registro verificável | Reversão de código provada nos três casos (seção 9); de publicação, só relatada; nenhuma API prova | Formato de registro verificável, em PR próprio |
| 7 | Backup recente e automático | Último em 13/12 | Owner (D-021) |
| 8 | Confirmação de SQL aplicado | Check do Supabase inconclusivo | Leitura autorizada do histórico de migrations |
| 9 | Conversas do PR fora deste ambiente | A rota `ccr/review_threads` só existe aqui | Trocar por GraphQL ao ativar |
| 10 | Resultado do CodeQL na base | Nos 8 últimos commits da `main` não há check `CodeQL` do app 57789, só o job `CodeQL (JavaScript)`; ele aparece nos PRs. `code-scanning/analyses` responde 403 | Definir com a lacuna 1 uma fonte legível para a `main`. Até lá, `BASE_NAO_VERDE` em todo PR |

**Etapas, cada uma com autorização do Owner:**
1. **Sombra manual** (este PR).
2. **Sombra automática:** workflow só de leitura, executando o gate da `main`. Sair após 20 PRs ou 14 dias, o que vier depois, sem nenhum falso `PASS_CANDIDATE` (hipótese).
3. **BAIXO automático**, com lacunas 1 a 6 fechadas, fila de um PR por vez, reavaliação imediatamente antes do merge e chave de desligar.
4. **MEDIO automático**, depois da etapa 3 sem incidente.
5. **ALTO reversível:** até a política ser testada e aprovada, o Owner aprova cada PR. Depois disso pode ser automatizado, nos domínios e provas que a política aprovada listar. **Irreversível exige sempre autorização específica.**

**Risco residual:** a busca por SQL destrutivo é heurística, então toda migration fica em ALTO. Um administrador mal-intencionado altera gate e proteção. O repositório é público, então nenhum log ou certificado pode conter dado pessoal.

## 7. Texto proposto para AGENTS.md (não aplicado)

> ## Publicação por risco
> - Classifique com o gate da `main`. HALT e REQUIRES_OWNER param; PASS_CANDIDATE não autoriza merge enquanto a etapa vigente em DECISIONS.md não o disser.
> - BAIXO e MEDIO seguem sem aprovação caso a caso somente na etapa ativada. ALTO reversível exige aprovação do Owner por PR até a política de promoção ser testada e aprovada; depois segue o que ela listar. Irreversível exige sempre autorização específica, provas e risco residual escritos.
> - BAIXO e MEDIO exigem revisão independente no head. Base verde é pré-condição, não prova de recuperação: sem reversão ensaiada, nada é automatizado.
> - Quem executa não aprova. Um agente capaz orquestra e verifica; tarefas mecânicas vão para o mais econômico. Uma revisão cruzada quando houver risco e no máximo uma correção focal, com evidência nova. Sem progresso, HALT.
> - Evidência vale para head, base e merge exatos. Fonte indisponível é HALT.
> - PR que altera o gate, testes ou workflows não pode ser liberado por si mesmo.

Ao aplicar, a regra de uma correção focal substitui "Máximo de duas tentativas de correção" do contrato atual.

## 8. Histórico das revisões e decisão do Owner
- **RED-01 (23/12, `927d41a`):** cinco evidências incompletas davam `PASS_CANDIDATE`; hoje são HALT, com teste.
- **RED-02 (24/12, `88196ac`):** 27 negativos novos (CodeQL da base, proteção, merge exato, monitor) viraram HALT. Os campos da proteção seguem a documentação do GitHub; o payload real ainda responde 403.
- **Corrida da agenda:** corrigida na `main` pelo #242.
- **#244, checkout:** muda o valor exibido (R$ 60,00 para R$ 36,00 ou R$ 0,00) sem mudar a regra. Tela de dinheiro **não** entra em nenhuma classe candidata: o Owner aprova cada uma.
- **Este PR não pode ser aprovado pelo próprio gate:** altera o gate, é ALTO e ainda não está na `main`.

**Decisão do Owner** ([24/12](https://github.com/hudson-f-lima/HopeOs-v1/pull/239#issuecomment-8020721884)), registrada e não ativa:
- **Laboratório:** o HopeOs é MVP, mas isso não prova que deploy ou banco compartilhado seja descartável. Teste destrutivo só com isolamento **comprovado antes**, dados sintéticos e nenhuma conexão com produção.
- **AppBarber:** somente leitura.
- **Autorização:** a que é válida vale para o seu escopo e não precisa ser repetida.
- **Incidente:** bloquear o que depende dele e seguir com o independente. Automático, só recuperação não destrutiva, já comprovada e autorizada. Uma correção focal, com evidência nova.
- **Nunca sem autorização específica:** restaurar dados reais, operação destrutiva, mudar regra fiscal, financeira ou de cobertura, mudar proteções. Migration aplicada é imutável.

## 9. Classes candidatas por efeito (HOPE-CD-002, 2026-12-24)
O gate lê o **diff** e responde no campo `candidata`. A classe continua ALTO e a decisão continua `REQUIRES_OWNER` ou HALT; `homologada` é sempre `false`. Um arquivo fora da lista reprova a classe inteira.

- `REPROVADA`: achou efeito proibido.
- `A_CONFERIR`: há linha que o gate não reconhece. `a_conferir` diz o arquivo e quantas; o revisor independente atesta cada uma.
- `COMPROVADA`: toda linha tem forma reconhecida como inofensiva. Na dúvida, `A_CONFERIR`.

| Classe | Só pode conter | Reprova |
|---|---|---|
| `UI_LEITURA` | Telas sem dinheiro no nome nem sessão, CSS, `index.html`, seus espelhos idênticos, E2E só com acréscimo, `CACHE_NAME` com número maior | Conta ou número exibido trocado, guarda de papel, consulta, escrita, armazenamento, HTML ativo, import externo, service worker além do cache |
| `MOTOR_PURO_NAO_EXPOSTO` | Motores em `engines/insights/` sem dinheiro no nome, teste novo com asserção e o registro dele em `test:*` | Quem chame o motor novo, relógio, rede, processo, `require` fora de `engines/`, conta alterada, opção nova que não nasça desligada |
| `SEGURANCA_RESTRITIVA` | `ProfissionalFotoStorage` e `EmpresaLogoStorage`, teste novo e registro. Sempre `A_CONFERIR`: contar guardas não prova que recusam o mesmo | Guarda, erro ou limite a menos ou comentado, OU virando E, scanner silenciado, mais escrita, erro engolido, dependência. RLS, RBAC, credencial e finanças ficam de fora |

`evidencias_ausentes` lista o que falta: fontes, PR estável, revisor independente, gates no merge exato, alertas, base verde e no ar, ensaio de volta (sempre consta, por não ter fonte). `revisor_atesta` lista o que o diff **não** prova.

**Casos reais** (diff real, demais evidências simuladas verdes; reversão em worktree descartável):

| PR · head · base · merge · árvore | Resultado | Reversão do código | Situação |
|---|---|---|---|
| #245 · `6b8375a3` · `4b6e12af` · `783c8069` · `37b7a9e0` | `UI_LEITURA`, `A_CONFERIR`: 103 linhas em 5 arquivos | Árvore igual à base `d244ea16` | Na `main`; Pages com cache 163; Render `live` em `783c806` |
| #246 · `f409adf8` · `783c8069` · `701764a8` · `3556a252` | `MOTOR_PURO_NAO_EXPOSTO`, `A_CONFERIR`: 7 linhas, todas no motor em uso | Árvore igual à base `37b7a9e0` | Mesclado pelo Owner em `701764a8` (mesma árvore) durante este trabalho; CI da `main` ainda não conferido |
| #248 · `187ed714` · `df4d4bba` · `4b6e12af` · `d244ea16` | `SEGURANCA_RESTRITIVA`, `A_CONFERIR`: 40 linhas | Árvore igual à base `ff356eec` | Na `main`; Render publicou `4b6e12a`, depois `783c806` |

- **Contraprova:** #230, #242 e #244 reprovam. O gate real, só leitura, dá HALT em #245, #246 e #248.
- **Declarado, não lido pelo gate:** ensaio do service worker 163 para 164 (corpo do #245), reversões 4/4 e 6/6, base 19/19 e fechamento dos dois alertas críticos do #248 (a API de alertas responde 403).
- **Revisor:** nenhum dos três tem revisão registrada no GitHub.
- **Revisão independente (uma rodada, agente separado):** 7 achados P1 e 3 P2. A primeira versão aprovava o que não reconhecia, por exemplo troca de líquido por bruto, guarda invertida e motor de comissão. Correção focal única: inverter a lógica. Reexecutados 121 casos do revisor, nenhum sai `COMPROVADA`.

**Limite:** é busca por padrão, não prova formal. Os três casos reais precisam de revisor; o ganho é trocar a aprovação do Owner a cada PR por uma conferência delimitada, depois da homologação.

**Homologação única por classe, a decidir pelo Owner:**
1. **Revisor:** qual identidade separada conta como independente.
2. **Recuperação:** proposta: em motor e segurança, base verde e já publicada; em UI, um ensaio com service worker instalado, válido enquanto só o `CACHE_NAME` mudar.
3. **Fontes:** fechar as lacunas 1, 2, 3 e 10. Sem elas, tudo segue HALT.

## 10. Subclasse candidata `UI_CONSULTA_EXISTENTE` (HOPE-CD-003, 2026-12-24, sombra)
Tela nova que só lê um endpoint que a base já serve. Entra quando o PR cria módulo em `js/ui/` que importa `api.js`. Classe ALTO, `homologada: false`, nenhuma liberação. O melhor resultado é `A_CONFERIR`: busca por texto não prova comportamento.

**Contrato (`CONSULTAS_APROVADAS`):** só `/insights/capacity-history` com `painel:financeiro`. O gate lê `backend/src/routes/index.js` **no SHA da base** e exige a linha `router.get` com esse `authorize`; sem a leitura, reprova. Endpoint novo no contrato é PR próprio do gate.

| Arquivo | Aceito |
|---|---|
| Módulo novo | Literais de caminho só do contrato, `sessionPode` só com a permissão dele, import relativo em uma linha; de `api.js`, só `api`, `onAuthContextChanged`, `StaleContextError` |
| `js/api.js` | Só a transformação exata do AbortSignal opt-in, em sequência. Base que já a tem não aceita outra mudança |
| `js/app.js`, `service-worker.js`, `public-assets.json` | Só inicializador; só `CACHE_NAME` maior e os módulos novos; só os módulos novos |
| CSS, `index.html` | Só acréscimo, sem recurso externo nem código ativo |
| Testes e runner | E2E novo obrigatório e registrado em `CASOS`; contagem de suites somada do mesmo número; teste existente não muda |

**Caso real (diff do #250, demais fontes vazias):** `A_CONFERIR`, zero reprovas. O SHA dele não está no código e não autoriza nada.

**Limites que o revisor cobre:** endereço montado em tempo de execução; escrita por função importada de outro módulo; posição do bloco dentro de `api.js`; CSS que esconde elemento; `<img>` de outro host; campo financeiro que a tela passe a exibir com nome fora da lista; rota dentro de comentário de bloco na base.

**Continua sem fonte:** proteção detalhada e alertas respondem 403, e não há revisor com identidade GitHub separada. Sem isso, o gate real segue em HALT.
