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

**Autoridade:** checks obrigatórios da `main` são três (`Gates offline`, `E2E da PWA`, `Migrations + gates SQL`), exigidos de todos. CodeQL e Integração Financeira **não** são obrigatórios, e o gate dá HALT enquanto não forem. `strict` e `enforce_admins` foram conferidos em 02/12; hoje a API responde 403.

## 2. Matriz de risco e gates
Vale a maior classe entre todos os arquivos, inclusive o nome antigo de um renomeado. Caminho fora da matriz é ALTO. A fonte é `REGRAS` em [`scripts/cd-risk-gate.mjs`](../../scripts/cd-risk-gate.mjs).

| Classe | O que entra | Melhor resultado possível |
|---|---|---|
| BAIXO | Markdown comum | `PASS_CANDIDATE` |
| MEDIO | CSS, lista curta de telas sem dinheiro nem sessão, teste novo, troca só de `CACHE_NAME` | `PASS_CANDIDATE`, com E2E completo |
| ALTO | Banco, dinheiro, sessão/RBAC, backend, dependência, plataforma, workflow, teste existente, AGENTS, DECISIONS, evidência datada e o próprio gate | `REQUIRES_OWNER` nesta etapa; ver etapa 5 |
| IRREVERSIVEL | Migration destrutiva, com SQL dinâmico ou diff ilegível | `REQUIRES_OWNER`, com autorização específica, provas e risco residual escritos |

**Todos os PRs precisam de:**
- **Identidade:** commit de merge igual ao informado pelo PR, com árvore e exatamente dois pais (`main` atual e head atual); branch zero commits atrás; e o log de cada job prova que testou esse par.
- **Gates:** última execução `success`, do app esperado. Erro, pendente, `skipped`, `neutral`, cancelado, ausente ou desconhecido é HALT.
- **Proteção:** a `main` exige de todos, com o app de origem, `Gates offline (sem Supabase)`, `Migrations + gates SQL (Postgres 16)`, `E2E da PWA (Playwright + CSP do render.yaml)`, `Integração Financeira (Postgres 17)` e `CodeQL` (o resultado, não o job `CodeQL (JavaScript)`).
- **PR:** aberto, fora de rascunho, sem conflito, dependência, commit de outro PR aberto, conversa ou caixa `[ ]` pendente.
- **Segurança:** nenhum alerta aberto alto, crítico ou sem severidade no merge.
- **Produção:** Pages na `main` atual e monitor verde há no máximo 60 minutos.
- **Base verde:** a `main` atual tem todos os gates verdes. É **pré-condição, não prova de recuperação**.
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
Todos com base `9251c38`. Todos também dão HALT por alertas ilegíveis (403), gate fora da `main` e proteção com 3 dos 5 gates.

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
| 1 | Ler alertas do CodeQL | API 403 | Owner: `security-events: read` para a identidade do gate |
| 2 | Exigir CodeQL e Integração Financeira na `main` | #238 | Owner, na proteção |
| 3 | Saber o commit da API no ar | Nenhuma fonte | PR próprio: expor o commit em `/api/health` |
| 4 | Monitor no ritmo previsto | Cron pede 48 execuções/dia; as 30 últimas cobrem 6,7 dias (cerca de 4,5/dia), com intervalo de até 10 h | Fonte externa; o UptimeRobot já é citado nas decisões |
| 5 | Revisor independente | PRs do agente saem na conta do Owner, e o GitHub não aceita aprovar o próprio PR | Identidade separada para o executor; sem ela, nem BAIXO passa |
| 6 | Reversão ensaiada, com registro verificável | Nenhuma API prova | Ensaio isolado e formato de registro, em PR próprio |
| 7 | Backup recente e automático | Último em 13/12 | Owner (D-021) |
| 8 | Confirmação de SQL aplicado | Check do Supabase inconclusivo | Leitura autorizada do histórico de migrations |
| 9 | Conversas do PR fora deste ambiente | A rota `ccr/review_threads` só existe aqui | Trocar por GraphQL ao ativar |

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
