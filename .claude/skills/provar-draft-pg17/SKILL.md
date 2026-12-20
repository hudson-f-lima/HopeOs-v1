---
name: provar-draft-pg17
description: Use para verificar propostas DRAFT ONLY do HopeOS em PostgreSQL 17 descartável quando a decisão do Owner ainda está pendente e é preciso comparar o contrato publicado com o proposto.
---

# Provar um rascunho em PostgreSQL 17

O resultado é evidência local para revisão do Owner. Mantenha todo o SQL proposto no Markdown de planejamento. Não promova migrations, altere o lock, ligue flags ou use dados reais.

1. Confira `git status -s`, a revisão base, `AGENTS.md`, a seção ativa de `TESTING.md` e o registro do rascunho em `docs/INDEX.md`. Use Node da `.node-version`. Verifique `bash supabase/tests/check_migrations.sh` e a versão de `postgres`, `initdb` e `pg_ctl`.
2. Confirme que o executor foi revisado e cria o próprio cluster privado, sem TCP, conexão externa ou URL herdada. Execute como usuário sem privilégios. Se não for possível garantir o isolamento, pare a parte de banco. Em ambiente novo, não reutilize diretório de dados anterior.
3. Estabeleça o comportamento antes do UP com dados sintéticos. Confirme que o controle negativo falha pelo motivo esperado. Diferencie mudanças necessárias na fixture de mudanças nas asserções. Registre os dois resultados.
4. Execute UP completo, cenário positivo, erro de domínio esperado e replay. Para concorrência, use duas sessões distintas e exija evidência do bloqueio antes de liberar a primeira. Prove commit e rollback, depois compare linhas, valores inteiros e efeitos de cada transação.
5. Reverta, compare a definição original, reaplique e confira os dados derivados. Encerre o cluster e verifique a limpeza. Registre versão, revisão, testes ignorados, incompatibilidades e decisões pendentes. Nunca interprete sucesso em memória, em shim ou em fixture adaptada como certificação da produção.

Para o checkout, use o executor da seção 5 da [SPEC do PR-4a](../../../docs/planning/CHECKOUT_046_UNICIDADE_ASSINATURA_DRAFT.md). Ele usa o módulo `pg` do backend. Antes de aceitar a saída, confira que os blocos nomeados foram lidos e que houve três esperas reais. Uma saída vazia não comprova execução.
