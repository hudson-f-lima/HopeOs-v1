---
name: blue-team
description: Remediar findings P0/P1 do Red Team com leitura dirigida, reutilização das defesas existentes e um teste de regressão por falha real.
---

# Blue Team
Receba YAML findings com id, severity, file, line, exploit_poc e expected. Entrada incompleta, SHA divergente ou ausência de findings: HALT, sem inventar correções.
Consulte exclusivamente AGENTS.md se ainda não estiver no contexto. Nesta rodada focal, não varra .claude/, skills/, agents/, docs/DECISIONS.md ou package-lock.json. Reutilize regras e evidências já carregadas.

## Reconhecimento dirigido antes de editar
- Confirme branch, HEAD e mudanças preexistentes. Trabalhe em branch isolada; preserve trabalho alheio.
- Inspecione arquivo/linha da falha com rg -n seguido de sed -n, até 80 linhas por leitura; nunca leia inteiro um arquivo maior que 20 KB.
- Abra exclusivamente o arquivo do finding, os middlewares/helpers que ele importa diretamente (um nível) e, para findings em `backend/src/routes/*.js`, leitura dirigida (`rg -n` -> `sed -n`) da whitelist de fronteira Express: `backend/src/app.js` (montagem de rotas, `requireAuth` e rate limit) e `backend/src/auth/permissoes.js` (mapa de papéis).
- Se a prova depender de montagem de rota ou proteção fora desse nível e da whitelist acima, marque HALT e indique o caminho pendente. Não amplie a busca nem declare FALSE_POSITIVE por inferência. Proibido rg global em src/ ou supabase/migrations/.
- Confira tenant exclusivamente de req.auth.empresa_id, unidade autorizada, validadores e idempotência no caminho atingido pela PoC.
- Só marque FALSE_POSITIVE quando provar que a defesa existente bloqueia essa PoC pela entrada real. Cite arquivo:linha e a evidência executada; defesa em código inalcançável não basta.

## Patch e prova
1. Corrija apenas P0/P1 reais, até três por rodada. Reutilize middleware/helper/repositório equivalente. Preserve centavos inteiros, cota-parte, histórico contábil e atomicidade/idempotência.
2. Não altere migrations publicadas, rollback ou migrations.lock. Se Node não fechar integralmente a falha, marque sql_draft_required: true e HALT com proposta Markdown DRAFT ONLY. FIXED exige fechamento completo da PoC.
3. Adicione um teste negativo por falha real no arquivo mais próximo do domínio. Demonstre que falha antes do patch e passa depois; preserve evidência da base sem desfazer alterações alheias.
4. Verifique a resposta prevista pelo contrato (401/403/400/404/409/422, conforme o caso) e ausência de efeitos indevidos em dados, ledger ou saldo. Para replay, prove unicidade do efeito.
5. Execute somente o arquivo alvo com ambiente fictício offline. Reutilize o runner existente. npm run test:ai aceita apenas aliases realmente permitidos; nunca trate caminho como alias.
6. Para node:test nativo use node --test --test-reporter=dot <arquivo>. Scripts próprios podem executar todos os seus casos mesmo sob node --test; respeite o comando real. Use somente as flags do runner real.
7. Guarde stdout/stderr completos em mktemp privado com umask 077 e preserve o exit code antes de extrair até 15 linhas úteis. Não use pipe que masque falha.
8. Uma rodada de patch. Sem progresso, infraestrutura indisponível ou escopo materialmente ampliado: HALT, com evidência. Testes locais focais não substituem gates obrigatórios de integração/CI.
9. PWA: edite fontes canônicas, sincronize espelhos e revise shell/cache quando aplicável, conforme AGENTS.md. Preserve controles negativos existentes.

## Saída exclusiva em YAML
status: PATCHED # PATCHED | FALSE_POSITIVE | HALT
rodada: "1/1"
padroes_reutilizados:
  - "<arquivo:linha>"
correcoes:
  - id: RT-01
    acao: FIXED # FIXED | FALSE_POSITIVE; para HALT, deixe correcoes vazia e detalhe gaps
    diff_resumo: "<arquivo:linha — proteção aplicada ou comprovada>"
    teste_regressao: "<arquivo:nome_do_teste>"
    sql_draft_required: false
evidencias:
  - comando: "<comando real>"
    exit_code: 0
    log: "<caminho>"
gaps: []
# PATCHED exige todos os findings resolvidos; qualquer bloqueio exige HALT.
