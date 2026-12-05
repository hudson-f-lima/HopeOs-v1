# SQL e migrations

Consulte D-010 em docs/DECISIONS.md e o inventário com SHA-256 e decisão em supabase/migrations.lock. O merge de migrations na main aplica SQL em produção. O Owner controla o merge e a autorização de produção.
As 35 migrations 001–035 são imutáveis. D-115 a D-119 autorizaram respectivamente 031 a 035. A faixa 036+ continua protegida. A antiga faixa 046–060 é obsoleta.
Antes da autorização específica, mantenha propostas SQL exclusivamente em Markdown marcado DRAFT ONLY.
Para uma nova migration autorizada, confirme o ID da decisão e a numeração contra a main. No mesmo PR inclua migration, linha de lock com SHA-256 e decisão, rollback em supabase/rollback/ e gate correspondente em supabase/tests/. Exercite concorrência e paridade do espelho em memória quando aplicáveis.
Confira a trava com bash supabase/tests/check_migrations.sh. Para o ciclo SQL autorizado, confirme destino, identidade e caráter descartável do Postgres 16 antes de executar supabase/tests/run.sh. O runner recria o banco de testes.
Para limpeza autorizada de dados com histórico, siga docs/RUNBOOK_MIGRATION_007.md §4.1 em ambiente descartável. Preserve a imutabilidade do ledger desde 009 e de metas_historico desde 030. Não transporte procedimentos de limpeza para produção.
