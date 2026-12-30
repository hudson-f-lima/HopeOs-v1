---
name: deploy-producao
description: Publicar o HOPE OS (Supabase, Render, PWA) com segurança. Use para "publicar", "subir", "fazer o deploy", "reativar o Render", "criar o primeiro admin", rollback ou "conferir produção".
---

# Deploy em produção — HOPE OS

Aplique AGENTS.md para boot, Git, orçamento, QA e saída. Preserve abaixo as regras específicas desta skill.

Consulte [references/procedimento.md](references/procedimento.md) somente para este domínio/procedimento; suas regras continuam obrigatórias quando aplicáveis.

Cloud Run: [runbook D-139](../../../docs/RUNBOOK_CLOUD_RUN_DEPLOY.md) é a fonte do procedimento. Homologar por SHA da imagem, conferir custo/limites e só cortar após prova e autorização específica; nunca acionar deploy pago, Scheduler ou tráfego produtivo por inferência. Render permanece ativo até corte reversível.

Antes de executar produção, confirmar autorização, alvo e contrato vigente. Abrir o procedimento completo; interromper diante de divergência de versão. Nunca executar rollback histórico por número sem conferir dependências atuais.
