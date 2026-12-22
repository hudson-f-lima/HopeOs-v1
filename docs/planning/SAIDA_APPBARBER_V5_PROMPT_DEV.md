# PROMPT_DEV — Saída App Barber v5, fatia 0 sem migration

## Objetivo e autorização
Iniciar a implementação do blueprint consolidado por um verificador read-only de prontidão. Entregar código executável e provas locais, sem liberar pagamentos nem alterar ambientes de produção. A ordem operacional do Owner permanece E4 + preparação de 045, M16, AP, Pacotes e DRE; este PR não promove nenhuma dessas migrations.

Base reconhecida: `origin/main@6efb412c473f0694f5de1a1f00321f51d8aea7bb` (#200). Revalidar a ponta antes de iniciar. #199 segue draft com CI verde, fora da main nesse snapshot; não tratá-lo como integrado nem mesclá-lo por inferência.

## Coordenação
- PRD: `docs/planning/SAIDA_APPBARBER_V5_PRD.md`.
- Contrato técnico: `docs/planning/SAIDA_APPBARBER_V5_SPEC.md`.
- Habilidade contextual futura: `.claude/skills/hopeos-release-readiness/SKILL.md`. Não carregar outra skill por encadeamento se uma já estiver ativa na tarefa.
- Reutilizar o lock publicado e o gate D-137. Não duplicar cálculo financeiro, nem recalcular comissões.

## Escopo desta fatia
Criar `scripts/check-saida-readiness.mjs` e `tests/saida-readiness.test.mjs` usando Node 22 e bibliotecas nativas. O teste da raiz entra no agregado existente `tests/*.test.mjs`; confirmar inventário sem órfãos. Não alterar workflow para acomodar o teste.

A CLI deve reconhecer o repositório, ler a evidência versionada necessária e emitir relatório claro. Deve permitir JSON e, por opção explícita, executar o gate sintético D-137 no modo de paridade obrigatória. Preservar logs privados, apresentar apenas códigos e diagnósticos sanitizados. O contrato de argumentos/exit codes abaixo acompanha o código e a SPEC. `--json` explicita o formato JSON que a primeira versão já usa por padrão; `--help` mostra uso e termina em zero.

Interface proposta para a primeira execução:

```sh
node scripts/check-saida-readiness.mjs --json
node scripts/check-saida-readiness.mjs --json --check-parity
```

Contrato do relatório e dos exits:
- `escopo: M16_PREPARACAO_LOCAL`; `schema_045: AUSENTE | INVALIDO | VALIDADO`; `paridade_d137: PASS | FAIL | DESCONHECIDO`.
- `VALIDADO` comprova somente uma entrada de cinco colunas com arquivo UP `045_equipe_payout_ledger.sql`, etiqueta `D-140`, rollback `045_down.sql` e ambos SHA-256 conferidos. Não valida a decisão canônica, semântica SQL, autorização do Owner ou aplicação no banco.
- `status: BLOQUEADO` e exit **1** se schema não está validado ou paridade é FAIL. Um bloqueio conhecido permanece bloqueio mesmo com outra evidência desconhecida.
- Com schema validado e paridade desconhecida, `status: DESCONHECIDO`, exit **3**. Infraestrutura/leitura indisponível também resulta em 3 quando não há relatório de bloqueio conhecido disponível.
- Com schema validado e paridade alvo PASS, `status: PARCIAL`, exit **0**. Esse zero é conclusão local, não aprovação de produção.
- Opção inválida resulta em `USO_INVALIDO`, exit **2**. Nunca aceitar `--force`.
- Relatórios de prontidão, inclusive PARCIAL, mantêm `producao: NAO_VERIFICADA`, `liberacao_pagamentos: false`, `auto_executavel: false` e as pendências externas. O comando não altera essas pendências.

Requisitos observáveis:
1. Distinguir migration publicada no lock de migration aplicada em produção. Ausência de 045 bloqueia a prontidão para novo payout; presença no repositório jamais certifica o banco remoto.
2. Não executar gate de paridade sem pedido; informar DESCONHECIDO/não executado. Com `--check-parity`, usar `D137_ENFORCE_PARITY=1`, nunca interpretar o modo padrão verde como igualdade entre os quatro leitores.
3. Distinguir falha de asserção de paridade, processo ausente/timeout e erro de infraestrutura. Um exit code isolado não identifica a causa raiz. Estado desconhecido não vira aprovado.
4. Mesmo com todos os checks locais satisfatórios, declarar certificação de produção não verificada e manter pagamentos desabilitados. O relatório não deve poder ser usado como autorização automática de produção.
5. Não abrir conexão com Supabase, Render ou GCP; não carregar segredos para o verificador. A execução opcional do gate usa somente fixtures sintéticas, ambiente controlado e rede local do próprio teste.
6. Nenhum modo `--force`, bypass de gate, DDL, SQL remoto, backfill, saldo de abertura ou escrita em ledger nesta entrega.
7. Não salvar conteúdo de logs de teste/backup, payload financeiro ou credenciais no JSON público. Nunca transformar a fixture de R$ 48,00 × R$ 29,00 em medição de saldo real.

## Intocáveis
Não alterar `supabase/` (incluindo lock e rollback), `backend/src/`, `apps/`, `backend/package.json`, `.github/workflows/ci.yml`, `scripts/build-apps.mjs` ou `scripts/public-assets.json` nesta fatia. Os quatro motores financeiros intocáveis permanecem preservados. Não tocar em código da branch do #199.

Documentação permitida: os artefatos PRD/SPEC/PROMPT_DEV, skill contextual e os índices/estado canônico necessários. Estado e handoff ficam exclusivamente em `docs/PROJECT_STATE.md`.

## Provas exigidas
- Estados: schema de payout ausente, paridade não executada, divergência conhecida, execução indisponível e checks locais completos sem inferir produção.
- JSON válido e estável; entrada inválida recusada; execução vinculada a SHA e comando no PR/log, sem PII. Não afirmar que a CLI verifica origem Git se esse campo não for emitido por ela.
- Controle negativo dirigido: um verificador que use o sucesso do gate D-137 padrão como paridade deve ser reprovado pelo teste.
- Outro controle importante: schema no lock não pode produzir `ready_for_production=true`.
- Execução read-only: a árvore do repositório permanece sem diferenças provocadas pela execução da CLI. Fixtures de testes ficam em diretório temporário, sem dados reais.

Validar com Node 22:

```sh
node --test --test-reporter=dot tests/saida-readiness.test.mjs
npm run test:architecture
npm run test:inventory
npm run test:ai -- test:auth
node scripts/check-saida-readiness.mjs --json
node scripts/check-saida-readiness.mjs --json --check-parity
git diff --check
```

Capturar os exits esperados dos dois diagnósticos separadamente: bloqueio conhecido hoje deve resultar em diagnóstico bloqueado, não em falha do teste que comprova esse comportamento. Não enfraquecer o gate para fazer a CLI terminar em zero. O teste de arquitetura já cobre os testes da raiz, compatibilidade e lock; ampliar validação apenas por requisito ou evidência nova.

## Próximas fatias, ainda não implantadas
- **045 / D-140:** formalizar a decisão canônica e sua autorização específica de DDL; não renumerar ou reescrever 038–044. D-140 não existia no snapshot auditado. A nova decisão deve esclarecer tip_reversal frente à proposta anterior de tip_exempt negativo e impedir períodos sobrepostos sob concorrência, não somente duplicatas exatas.
- **M16:** pagamentos e estornos atômicos, assinatura no ledger, abertura `legado − ledger`, quatro leitores em paridade obrigatória, encerramento do POST legado e UI por intenção. Não liberar operação financeira antes do corte reconciliado.
- **046:** unidade alocadora versus pagadora para Geral, conta bancária por empresa/unidade e recorrência financeira sem alterar a série de agendamentos existente.
- **048:** snapshot de pacote, passivo, consumo e dívida coerente com a fonte global de fiado; decisões de expiração/equivalência permanecem nos portões definidos pelo Owner.
- **E4:** exige o escopo operacional expressamente autorizado, backup/restauração e Red Team. Não executar corte nem reativar Scheduler por este prompt. Autorizações já existentes devem ser aproveitadas sem pedir confirmação repetida.

## Entrega
Branch `feat/saida-barber-v5-readiness`, commit atômico com árvore limpa, push e PR `--draft` contra main. Incluir comandos e exits, controle negativo, limites e situação factual: **implantação inicial do diagnóstico, sem migration e sem certificação de produção**. Não afirmar que M16/M29/M30 ou a saída do App Barber foram concluídos.
