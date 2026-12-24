# Produção contínua por risco — DRAFT, modo SOMBRA (HOPE-CD-001)

**Situação em 2026-12-23, base `9251c38`:** proposta e classificador local. Nada ativo: sem workflow, sem merge automático, sem mudança de configuração, AGENTS.md intacto.
`PASS_CANDIDATE` quer dizer "nada encontrado contra". **Não autoriza merge nem release** (`autoriza_release` e `automacao_permitida` são sempre `false`).

## 1. O que o merge na `main` faz hoje

| Superfície | Efeito do merge | Como se sabe o que está no ar |
|---|---|---|
| PWA (GitHub Pages) | Publica a árvore inteira do repositório | REAL: `deployments` informa SHA e resultado |
| Banco (Supabase) | Aplica migration nova em produção (D-010) | PARCIAL: check `Supabase Preview` da `main` tem um `success` e dois `in_progress` que nunca fecharam |
| API (Render) | Publica o backend, conforme os documentos | DESCONHECIDO: nenhuma fonte lida informa o commit no ar |
| API (Cloud Run) | Nenhum: só `workflow_dispatch`, com aprovação do environment | D-139 DRAFT |

Banco e API partem do mesmo merge, sem ordem garantida (inferência, confiança média). Por isso toda migration precisa funcionar com a API anterior e com a nova.

**Autoridade (conferida em 2026-12-24):** a `main` exige de todos os cinco checks, com o app de origem: `Gates offline`, `E2E da PWA`, `Migrations + gates SQL`, `Integração Financeira` (GitHub Actions) e `CodeQL` (GitHub Advanced Security). Isso a API pública da branch confirma.
O Owner informou, pela tela do GitHub em 23/12 às 22:58 BRT: `strict` ligado, administradores sem bypass, PR obrigatório, force push e exclusão desligados. O gate **não** consegue ler esses campos: `branches/main/protection` responde 403 à identidade atual, e isso é HALT. Declaração não entra como evidência.

## 2. Matriz de risco e gates
Vale a maior classe entre todos os arquivos, inclusive o nome antigo de um renomeado. Caminho fora da matriz é ALTO. A fonte é `REGRAS` em [`scripts/cd-risk-gate.mjs`](../../scripts/cd-risk-gate.mjs).

| Classe | O que entra | Melhor resultado possível |
|---|---|---|
| BAIXO | Markdown comum | `PASS_CANDIDATE` |
| MEDIO | CSS, lista curta de telas sem dinheiro nem sessão, teste novo, troca só de `CACHE_NAME` | `PASS_CANDIDATE`, com E2E completo |
| ALTO | Banco, dinheiro, sessão/RBAC, backend, dependência, plataforma, workflow, teste existente, AGENTS, DECISIONS, evidência datada e o próprio gate | `REQUIRES_OWNER` nesta etapa; ver etapa 5 |
| IRREVERSIVEL | Migration destrutiva, com SQL dinâmico ou diff ilegível | `REQUIRES_OWNER`, com autorização específica, provas e risco residual escritos |

**Todos os PRs precisam de:**
- **Identidade:** commit de merge igual ao informado pelo PR, com árvore e exatamente dois pais (`main` atual e head atual); branch zero commits atrás; e o log de cada job traz o SHA completo desse merge no `fetch` do checkout. SHA igual garante a mesma árvore; mesmos pais com outro merge é HALT.
- **Gates:** última execução `success`, do app esperado. Erro, pendente, `skipped`, `neutral`, cancelado, ausente ou desconhecido é HALT.
- **Proteção:** a `main` exige de todos, com o app de origem, `Gates offline (sem Supabase)`, `Migrations + gates SQL (Postgres 16)`, `E2E da PWA (Playwright + CSP do render.yaml)`, `Integração Financeira (Postgres 17)` e `CodeQL` (o resultado, não o job `CodeQL (JavaScript)`). A proteção detalhada precisa trazer `strict` e administradores ligados, PR obrigatório, lista de bypass **informada e vazia**, force push e exclusão desligados. Campo ausente é HALT.
- **PR:** aberto, fora de rascunho, sem conflito, dependência, commit de outro PR aberto, conversa ou caixa `[ ]` pendente.
- **Segurança:** nenhum alerta aberto alto, crítico ou sem severidade no merge.
- **Produção:** Pages na `main` atual; monitor verde há no máximo 60 minutos, rodado na `main` atual depois da publicação dela. O commit da API não tem fonte, então `MONITOR_SEM_SHA_DE_PRODUCAO` é HALT fixo na CLI.
- **Base verde:** a `main` atual tem todos os gates verdes, inclusive o resultado `CodeQL`. É **pré-condição, não prova de recuperação**.
- **Resposta completa:** campo ausente, vazio ou malformado na API é HALT.
- **Gate:** o arquivo executado é igual ao da `main`.

**BAIXO e MEDIO** exigem ainda aprovação no head atual, de colaborador que não seja o autor do PR.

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

## 5. Pilotos (somente leitura, 2026-12-23)
Retrato daquela data; a proteção mudou depois (seção 1). Todos com base `9251c38`. Todos também dão HALT por alertas ilegíveis (403), gate fora da `main` e proteção com 3 dos 5 gates.

| PR · head | Classe | O que mais impede | Observação |
|---|---|---|---|
| #232 · `0fabe3c` | ALTO, banco | Rascunho; pendências no corpo: prova da 046 com comanda real, pré-checagem e integrações externas | **CI todo verde e GitHub `clean`**: CI verde não basta |
| #238 · `9fedb66` | ALTO, dinheiro e sessão | Rascunho; depende do #236; contém #235 e #237; CodeQL reprovado; 3 conversas abertas; tetos a homologar | **Os 3 checks obrigatórios estão verdes.** O job `CodeQL (JavaScript)` passa mesmo com o resultado `CodeQL` reprovado |
| #234 · `b80e9df` | ALTO, dependência | E2E shard 3 cancelado e agregador vermelho na última execução; commit da API desconhecido | Há verdes antigos no mesmo SHA; o gate usa o mais recente. Falta homologar Auth/PostgREST |
| #233 · `099b8c1` | ALTO, gate | Só os bloqueios comuns | Com eles resolvidos, vira `REQUIRES_OWNER`: muda CI, CodeQL e a action de login do deploy, que o CI do PR não exercita |

**047 (#232), PostgreSQL 16 descartável:** up, down e reaplicação com exit 0. Leitura direta por `authenticated`: 4 tabelas antes, 0 após o up, **4 de novo após o down**. Desfazer só um índice por SQL novo manteve 0. Conclusão: corrigir a 047 por roll-forward, não pelo down.
**Baixo risco:** o caso elegível é sintético, nos testes. Nenhum PR aberto é candidato.

## 6. O que falta para ativar

| # | Lacuna | Evidência | Quem resolve |
|---|---|---|---|
| 1 | Ler alertas do CodeQL | O Owner lê pela tela; a API responde 403 à identidade do gate | Owner: `security-events: read` para essa identidade |
| 2 | Ler a proteção detalhada | Os cinco checks já são exigidos (**resolvido em 23/12**). `strict`, administradores e bypass: API 403 | Owner: leitura de administração (`administration: read`) para a identidade do gate. Na primeira leitura real, conferir se a lista de bypass vem vazia ou ausente: ausente é HALT |
| 3 | Saber o commit da API no ar | `/api/health` devolve só `ok`, `app` e `time`. O monitor não lê versão, e o `head_sha` dele é o do workflow, não o da produção | PR próprio: expor o commit em `/api/health` e fazer o monitor conferi-lo. Só então retirar o HALT fixo |
| 4 | Monitor no ritmo previsto | Cron pede 48 execuções/dia; as 30 últimas cobrem 6,7 dias (cerca de 4,5/dia), com intervalo de até 10 h | Fonte externa; o UptimeRobot já é citado nas decisões |
| 5 | Revisor independente | PRs do agente saem na conta do Owner, e o GitHub não aceita aprovar o próprio PR | Identidade separada para o executor; sem ela, nem BAIXO passa |
| 6 | Reversão ensaiada, com registro verificável | Ensaio local só deste PR (seção 9); nenhuma API prova | Formato de registro verificável, em PR próprio |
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

## 8. Revisão independente RED-01 (2026-12-23)
Em `927d41a`, cinco evidências incompletas davam `PASS_CANDIDATE`: sem revisão em BAIXO, merge vazio, comparação vazia, proteção com 3 gates e merge sem árvore. As cinco agora dão HALT, com teste para cada uma.

**Próxima prioridade, fora deste PR:** corrida na troca de cliente da agenda. `sugerirClientes('')` espera `/api/lista-espera` (`apps/business/js/ui/agendaCard.js:196`) e, se a resposta chega depois da busca digitada, apaga o resultado. Para reproduzir: no E2E `card-agendamento`, atrasar essa rota em 1,5 s com `page.route` e esperar 2,5 s depois de digitar "Joana"; o clique falha na `main` `9251c38`. Descartar a resposta antiga corrigiu na cópia isolada.

**Situação em 2026-12-24:** corrigido na `main` pelo #242, que integrou o #240 e o #241.

## 9. Revisão independente RED-02 (2026-12-24)
Em `88196ac`, 27 cenários negativos novos não davam HALT: CodeQL da base ausente ou vermelho, proteção sem `strict` ou com bypass, CI de outro merge com os mesmos pais e monitor de outro SHA. Todos agora dão HALT. O bloqueio do monitor é fixo porque não há fonte; nenhum campo foi inventado.

**Limite do esquema:** os campos da proteção seguem a documentação do GitHub; o payload real ainda não foi lido (403).

**Ensaio de reversão, só local:** em worktree descartável, reverter todos os commits deste PR devolve a árvore exata da base, com `test:architecture` e `compat:check` verdes. Prova que o PR sai sem resto. Não prova reversão de publicação, de API nem de banco, e por isso `ROLLBACK_NAO_ENSAIADO` continua.

**Candidato de início em sombra (não ativado):**
1. Este PR **não pode ser aprovado pelo próprio gate**: ele altera o gate, é ALTO, e a versão executada ainda não está na `main`. Valem CI, revisão independente e decisão do Owner.
2. Se o Owner mesclar, rodar à mão o arquivo da `main` sobre **outro** PR, conferindo que `gate_blob` é o blob da `main`.
3. O resultado esperado é HALT em todos, até as lacunas 1, 2, 3 e 10 fecharem. Um `PASS_CANDIDATE` antes disso é defeito do gate.

## 10. Decisão do Owner e classe de UI estrita (2026-12-24)
Fonte: [comentário no #239](https://github.com/hudson-f-lima/HopeOs-v1/pull/239#issuecomment-8020721884), confirmado pelo Owner. **É política registrada, ainda não homologada nem ativa.** O gate, a sombra e os campos sempre `false` não mudam.

**Decisão:**
- **Laboratório:** o HopeOs é MVP, ainda fora da operação da empresa. Isso não prova que um deploy ou banco compartilhado seja descartável. Teste destrutivo (concorrência, up/down/reaplicação, estorno simulado, falha, restauração) só em ambiente com isolamento **comprovado antes**: dados sintéticos, credenciais próprias e nenhuma conexão com produção.
- **AppBarber:** somente leitura. Nenhuma escrita, lançamento ou configuração.
- **Autorização:** a que é válida vale para o seu escopo e não precisa ser repetida.
- **Incidente:** bloquear o que depende dele e seguir com o que é independente e seguro. Automático, só recuperação não destrutiva, já comprovada e autorizada. Uma correção focal, com evidência nova, e revalidar antes de retomar.
- **Nunca sem autorização específica:** restaurar dados reais, operação destrutiva, mudar regra fiscal ou financeira, mudar proteções. Migration aplicada é imutável; corrige-se com migration nova.

**Classe candidata "UI estrita":** correção reversível de interface, inclusive no checkout, sem mudar regra financeira, backend, dados ou permissões. Só pode ser automatizada depois de tudo isto: política homologada, revisão independente, regressão demonstrada, gates verdes no SHA final e recuperação testada.
- Mudança de regra financeira ou de cobertura **de negócio** exige sempre aprovação específica, mesmo que só toque a tela.
- Correção que altera o **valor exibido**, sem mudar a regra, é no máximo candidata após a homologação. Até lá, o Owner aprova cada uma.

**Caso de referência, #244** (`02efa06`, mesclado em `df4d4bb`): a tela perdia a cobertura do plano se o item fosse adicionado durante a consulta. A regra não mudou, mas o valor exibido sim (R$ 60,00 para R$ 36,00 ou R$ 0,00).

| Evidência | Resultado |
|---|---|
| Regressão e inversão | Falha sem a correção, passa com ela |
| Reversão local do commit | Árvore idêntica à base |
| `main` `df4d4bb` | CI `51510035324` e CodeQL `51510035418` verdes |
| Publicação | GET 200; blobs de `js/ui/checkout.js` (`a6776346`) e `service-worker.js` (`58cbe1db`) iguais aos da `main`; cache 162 com `reload` |

**Sombra seletiva** (API simulada; o diff do #244 é o real; um desvio por caso):

| Caso | Resultado |
|---|---|
| #244 com todas as evidências verdes | `REQUIRES_OWNER`, ALTO |
| #244 com CI de outro head, base antiga, gate diferente da `main`, E2E vermelho, proteção ou comparação incompleta | HALT nos seis |
| CSS mais backend, regra financeira ou permissão | HALT, ALTO |
| CSS mais service worker sem o `reload` | `REQUIRES_OWNER`, ALTO |
| CSS com patch ausente | HALT |
| CSS sozinho, tudo verde | `PASS_CANDIDATE`, automação `false` |
| Gate real, só leitura, sobre o #244 já mesclado | HALT, como esperado: PR fechado e fontes 403 |

**Lacunas novas, que impedem promover a classe** (somam-se às da seção 6):
1. **Valor exibido:** a matriz decide pelo nome do arquivo. `painelRitmo.js` e `graficoComposicao.js` mostram dinheiro e são MEDIO; mudar o valor neles pode dar `PASS_CANDIDATE`. Devem ir para ALTO, em PR próprio do gate.
2. **Cache:** mudar CSS ou tela sem trocar `CACHE_NAME` não é apontado pelo gate.
3. **Checkout:** continua ALTO por nome. O gate não distingue correção de tela de mudança de regra; a distinção exige revisão humana ou independente.
4. **Recuperação:** o #244 provou só a reversão local. Falta ensaiar a volta de uma publicação, com o service worker já instalado no aparelho.
5. **Revisão do #244:** o GitHub não tem nenhuma revisão registrada nele; ver lacuna 5 da seção 6.
