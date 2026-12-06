---
name: deploy-producao
description: Publicar o HOPE OS em produção com segurança (Supabase hopeos-v1 + backend Render + PWA) — ordem dos passos, lista exata de variáveis do Render, ferramentas doctor / bootstrap-admin / smoke, primeiro admin, rollback e o que nunca fazer. Use quando o usuário pedir para "publicar", "subir", "reativar o Render", "fazer o deploy", "criar o primeiro admin" ou "conferir produção".
---

# Deploy em produção — HOPE OS

Aplique AGENTS.md para boot, Git, orçamento, QA e saída. Preserve abaixo as regras específicas desta skill.

Consulte [references/procedimento.md](references/procedimento.md) somente para este domínio/procedimento; suas regras continuam obrigatórias quando aplicáveis.

Antes de executar produção, confirmar autorização, alvo e contrato vigente. Abrir o procedimento completo; interromper diante de divergência de versão. Nunca executar rollback histórico por número sem conferir dependências atuais.
