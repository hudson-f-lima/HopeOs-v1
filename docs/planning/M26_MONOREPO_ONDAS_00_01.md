# M26 — implementação incremental das Ondas 00 e 01

> Agentes executores devem ler este plano, AGENTS.md e a tarefa atribuída. Execução com `superpowers:subagent-driven-development`, integração e revisão central.

**Data:** 2026-12-01. **Base:** `51e6804199210da85f53d19ac97e022598a30d76`.
**Autorização:** instrução do Platform Owner nesta sessão para implementar as Ondas Zero e Um após o diagnóstico M26. O modo somente leitura da auditoria terminou com a entrega do relatório. As decisões de negócio pendentes continuam pendentes.
**Objetivo:** fundação reproduzível e separação funcional dos frontends existentes, preservando dados, regras e links.
**Arquitetura:** um repositório, API em `backend/`, frontends canônicos em `apps/business/` e `apps/client/`, utilitários públicos em `packages/shared/`, histórico SQL único em `supabase/migrations/`. Builds estáticos isolados e saída de compatibilidade para os endereços atuais.
**Stack:** Node 22, npm, Express/CommonJS no backend, JavaScript ESM/CSS/HTML nos apps. Sem framework novo.
**Especificação:** diagnóstico M26 entregue na conversa e instrução de execução do Owner, materializados neste documento; arquitetura B2C futura em [APP_CLIENTE_ARQUITETURA.md](APP_CLIENTE_ARQUITETURA.md) continua proposta.

## Limites globais

- Preservar todos os 52 arquivos de engines existentes, sem reconstrução ou mudança de fórmula.
- Preservar integralmente migrations 001–030, lock, schema PT-BR, D-013 e ledger imutável. Não criar SQL nem migration 031+.
- Não habilitar flags de auth, agendamento público, pagamentos, cashback ou provedores.
- Não declarar isolamento completo por unidade ou multi-tenant seguro.
- Tenant continua derivado da identidade pelo backend; nenhum segredo entra nos artefatos públicos.
- Cada app tem saída própria; o cliente não contém ERP, SDK de auth Business nem motores financeiros.
- Nenhuma configuração ou dado de produção será alterado nesta implementação.
- Handoff e estado canônico permanecem em `docs/PROJECT_STATE.md`. `HANDOFF.md` e `TASKS.md` serão pontos de entrada, sem diário concorrente.

## Interpretações e alternativas

As ondas M26 são diferentes da Onda A de assinaturas, da Onda 0 de bloqueios de profissional e do roadmap P0 do Painel, já entregues. Não existe plano M26 salvo anterior a este. A interpretação segura é executar a transição de pastas, contratos de publicação e testes descrita na auditoria, mantendo o produto existente como primeiro incremento funcional.

O Pages foi consultado em 01/12: `build_type=legacy`, fonte `main:/`, URL com prefixo `/HopeOs-v1/`. Mover os fontes sem ponte quebraria o site. Escolha de engenharia reversível: manter na raiz uma projeção **gerada**, versionada e conferida byte a byte, até autorização de corte da hospedagem. Alternativa de mudar imediatamente o modo Pages exige operação externa e validação de rollout; fica para depois. Render e E2E usam `dist/legacy`; `dist/business` e `dist/client` permitem publicação independente. A projeção não é uma segunda fonte autoral.

Backend conserva seu lock e contexto de deploy. Workspaces npm abrangem apps/shared. Incluir backend no workspace agora alteraria instalação, hoisting e deploy sem necessidade. A extração shared inicial limita-se a contratos públicos já utilizados e construção de links; E.164/CPF e tipos de dinheiro mais amplos precisam de equivalência específica antes da adoção.

## Lacunas registradas

| Classe | Lacuna | Tratamento nesta entrega |
|---|---|---|
| PARCIAL | Família compartilhando telefone na RPC 027 | Preservar comportamento; decidir identidade antes de carteira/histórico B2C |
| PARCIAL | Travas e rate limit locais, pré-checagens fora da transação | Registrar risco multi-instância; não escalar workers/replicas |
| PARCIAL | `unidade_id` sem cobertura operacional completa | Não prometer unidade isolada |
| BLOQUEADO | Gateway, outbox, webhook, faturamento automático | Contratos de fronteira documentados; implementação depende de fornecedor e decisão própria |
| DESCONHECIDO | Gate tenant no Supabase isolado e comportamento financeiro em produção | Não executar contra produção; separar do gate local |
| PARCIAL | Pages legacy publica a raiz inteira | Ponte temporária; remoção depende do corte para publicação de artefato |

## Foco de revisão

1. Clone limpo executa o gate local sem `data/*.json`, segredos ou Supabase.
2. Artefato cliente nunca contém nem requisita módulos ERP, backend ou dados privados.
3. Links com prefixo, query e fragmento sobrevivem; configurações de cliente não aceitam esquema executável.
4. Atualização de PWA mantém escopos, sessão e checkout pendente; cache Business não apaga caches de outros apps.
5. Fontes e projeção divergem ou sobram arquivos gerenciados: gate reprova; build não remove arquivos fora do conjunto público.

## Plano verificável

### Tarefa 1 — Onda 00, gates e fixtures

Arquivos: `backend/tests/fixtures/finance-catalog.js`, os dois gates financeiros, `scripts/check-test-inventory.mjs`, testes próprios do inventário e configuração raiz pelo integrador.
Interface: finance/product importam catálogo sintético local; script de inventário classifica todos os `*.test.js` como local ou integração, falhando em órfãos. Backend `test:gate` legado continua explícito; root `test:gate` é o novo agregado local.

- [x] Reproduzir falha de finance/product por dados ausentes.
- [x] Criar fixture sintética mínima e preservar todas as asserções financeiras.
- [x] Provar inventário com controle negativo de teste órfão e script faltante.
- [x] Rodar gates financeiros e suíte offline em Node 22.

### Tarefa 2 — Onda 01, fronteiras e build

Arquivos: `apps/`, `packages/shared/`, `scripts/build-apps.mjs`, contrato/manifesto de artefatos, testes de build. Root npm workspaces e configuração de deploy pelo integrador.
Interface: `node scripts/build-apps.mjs [business|client|legacy|all] [--compat-sync|--compat-check]`, padrão `all`; saídas determinísticas em `dist/<alvo>`. Alias público `js/api-base.js` materializado a partir de shared. Fontes ESM diretamente importáveis. `legacy` une as saídas sem colisão divergente.

- [x] Escrever teste que falha sem saídas separadas e proíbe ERP no cliente.
- [x] Mover fontes autorais para apps; preservar na raiz somente projeção gerada do contrato público.
- [x] Construir os três alvos com allowlist, configuração/ícone públicos compartilhados e hashes determinísticos.
- [x] Conferir conjunto e bytes da projeção, sobra de arquivos e colisões divergentes.

### Tarefa 3 — Integração, publicação e continuidade

Arquivos: Node/workspace/CI, `render.yaml`, E2E runner, Business SW e links, documentação de entrada.
Interface: raiz `npm ci`, `npm run setup`, `npm run build`, `npm test`; suites existentes continuam acessíveis no backend. Configuração confiável opcional da URL base cliente, sem query override em produção.

- [x] Fixar runtime Node 22 e garantir locks/instalação reproduzíveis.
- [x] Testar fronteira de links em origens/prefixos distintos e preservação do token no fragmento.
- [x] Testar atualização de SW, cache próprio e storage inalterado.
- [x] Servir artefato `legacy` nos E2E e artefatos isolados em smoke de navegador.
- [x] Executar gate local, build, verificação da projeção, 72 E2E existentes e lock SQL. SQL completo somente em banco local descartável.
- [x] Revisão crítica independente, corrigir achados e registrar evidências, riscos e próxima ação no handoff canônico.

## Critério de encerramento

Ondas implementadas no repositório quando gates e revisão dos artefatos passam, docs de continuidade estão ligadas ao estado canônico e nenhuma alteração de engine/schema ocorre. Publicação independente real e remoção da ponte são etapas operacionais posteriores. Não afirmar teste em produção a partir de E2E de memória.
