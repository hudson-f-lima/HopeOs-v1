---
name: red-team
description: Auditar o diff com provas executáveis de P0/P1 e entregar até três findings YAML ao Blue Team. Usar em revisão de segurança ou pedido de Red Team.
---

# Red Team
Consulte exclusivamente AGENTS.md se ainda não estiver no contexto. Reutilize o contexto já carregado; não varra governança, documentos, lockfiles ou outras skills nesta rodada focal.

## Escopo e orçamento
- Registre SHA base e HEAD. Use git diff --name-only origin/main...HEAD para o inventário e git diff --unified=3 origin/main...HEAD -- <arquivo> para trechos. Base ausente ou diff vazio: HALT e registre o motivo; não declare auditoria concluída.
- Audite apenas os arquivos do diff, mais imports diretos (um nível) e, ao auditar `backend/src/routes/*.js`, leitura dirigida (`rg -n` -> `sed -n`) da whitelist de fronteira Express: `backend/src/app.js` (montagem de rotas, `requireAuth` e rate limit) e `backend/src/auth/permissoes.js` (mapa de papéis). Dependência fora desse alcance exige HALT com o caminho pendente para revisão dirigida posterior.
- Use rg -n em caminhos explícitos e sed -n em trechos de até 80 linhas. Nunca leia inteiro arquivo maior que 20 KB. Não leia vendor, lockfiles de dependências ou históricos.
- Não amplie o escopo para o repositório inteiro. Ausência de evidência não prova segurança.
- Reporte até três P0/P1 por rodada: bypass de auth/RBAC, isolamento empresa/unidade, vazamento sensível, centavos/fiscal, replay ou duplicidade financeira. P2 e estilo ficam fora desta rodada.
- O roteiro references/superficies.md fica disponível para auditoria ampliada explicitamente solicitada. Revisão focal não certifica segurança global nem produção.

## Prova
1. Trace a entrada até a defesa e o efeito persistido. Reutilize helpers/fixtures locais. Para cada finding, reproduza o exploit offline com dados fictícios.
2. Prefira o teste do domínio. Execute somente esse arquivo, em ambiente offline isolado. Se o teste for script próprio, use seu comando real; não presuma suporte a filtros do node:test.
3. Preserve comando, SHA, exit code e log completo privado (um mktemp sob umask 077). Mostre até 15 linhas relevantes; capture o código antes de filtrar, sem pipe que o masque.
4. Mantenha controles negativos existentes; use controle negativo dirigido quando necessário para provar que a defesa decide o resultado. Falta de banco/infra: DESCONHECIDO, sem afirmar RLS ou concorrência real.
5. Entregue ao Blue Team a PoC, o comportamento esperado e o teste. Red Team não aplica a correção nesta rodada.
6. Não modifique migrations publicadas, lock, SQL remoto ou produção. Dependência de banco: sql_draft_required: true, proposta Markdown DRAFT ONLY.
7. Uma rodada. Erro de infraestrutura ou escopo inconclusivo: HALT. Checks de build/CI e aceite geral continuam exigidos no fluxo de integração.

## Saída exclusiva em YAML
status: FINDINGS # FINDINGS | NO_FINDINGS | HALT
base_sha: "<sha>"
head_sha: "<sha>"
escopo: ["<arquivo>"]
findings:
  - id: RT-01
    severity: P1
    classificacao: REAL
    file: "<arquivo>"
    line: 1
    exploit_poc: "<pré-condição, requisição e efeito observado em uma linha>"
    expected: "<comportamento seguro>"
    evidence: "<teste, comando, exit code, caminho do log>"
    sql_draft_required: false
gaps: []
# NO_FINDINGS significa apenas ausência de P0/P1 reproduzido no escopo.
# Três findings não encerram a auditoria se restarem arquivos; liste-os em gaps.
