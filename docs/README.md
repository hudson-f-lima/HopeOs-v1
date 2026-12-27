# HOPE OS / KortexOS — Documentação

Leia [INDEX.md](INDEX.md) para o mapa completo de autoridade e ordem de leitura. Agentes de IA: leiam `AGENTS.md` na raiz ANTES de qualquer tarefa. Estado atual: [PROJECT_STATE.md](PROJECT_STATE.md). Decisões: [DECISIONS.md](DECISIONS.md).

## Fatos de fundação (não negociáveis)

```text
- Status (uso real, publicação, PRs retidos, prioridade): só em PROJECT_STATE.md, seção Estado atual.
- Base física do banco: supabase/migrations/, com hashes e decisões em supabase/migrations.lock.
- Produção = ambiente publicado: projeto Supabase "hopeos-v1" (ID gsttjozcmdvgstcpadiq, sa-east-1).
  Os IDs qosioymzswhkqkziocas que aparecem em documentos antigos (docs/historico) não existem mais nesta organização.
- SQL novo: só com autorização registrada em DECISIONS.md.
- Os SQL drafts do KortexOS 5.1 em docs/historico/planning/ são DRAFT ONLY: não executar. A numeração 046–060 daquele plano é obsoleta e não tem relação com as migrations 046 e 047 deste repositório.
- Não criar documentos paralelos (*_REVISED, copy, final): correção é reescrita in-place.
- Não mexer em supabase/ sem autorização explícita do Platform Owner.
- Merge na main aplica as migrations em produção (D-010).
```

## Estrutura

```text
docs/
  INDEX.md        ← mapa de autoridade e ordem de leitura
  PROJECT_STATE.md← estado operacional (única fonte de estado)
  DECISIONS.md    ← decisões D-001 em diante, com autorização e evidência
  API_CONTRACT.md ← contrato das rotas da API
  ROTAS.md        ← todas as rotas da API com a permissão de cada uma (GERADO do código)
  audit/          ← auditorias e Red Team datados de novembro de 2026 (evidência)
  planning/       ← roteiros e análises de novembro (Blueprint v2, cadastros, agenda, assinaturas); SQL marcado DRAFT ONLY
  adr/            ← decisões de arquitetura (ADR-005: identidade, tenant, RBAC)
  historico/      ← HISTÓRICO de julho (41 arquivos, conteúdo preservado sem alteração): visão KortexOS 5.1, auditoria global, SMART_FLOW 4.0, V1.0–V1.4. NÃO representa o estado atual. Ver historico/README.md
  promo/          ← rascunho de material de marketing (fora do produto)
  *.md (nesta pasta) ← docs operacionais do produto V1.x ativo (contratos, specs, runbooks, handoffs)
```
