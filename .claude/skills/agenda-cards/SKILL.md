---
name: agenda-cards
description: Regras aprovadas pelo Platform Owner para a grade do dia, os cards e o arrastar e soltar da agenda do HOPE OS (projeto dos cards, etapas 1–3) — o que o card mostra por altura, ícones permitidos e de onde vêm os dados, cor do serviço, situação no canto, concluído e pago, arraste com prévia, conflito, desfazer e teclado. Use ao mexer em apps/business/js/ui/agenda.js, nos estilos .ag-block/.agx-*, no E2E da agenda ou quando o usuário falar em "cards", "card da agenda", "arrastar", "grade" ou "selo fora".
---

# Cards da agenda — HOPE OS

Aplique AGENTS.md para boot, Git, orçamento, QA e saída. Preserve abaixo as regras específicas desta skill.

Protótipo aprovado (25/11): artifact "Cards da Agenda" (claude.ai/artifact/2TnU3ipgUZu2UifBuQT4WE). Decisões: D-074 (grade, etapa 1) e D-076 (série com encaixe).

Abra [references/historico.md](references/historico.md) apenas ao rastrear etapas/decisões; confira a seção Estado atual de docs/PROJECT_STATE.md.

## Escolhas do Platform Owner (não reabrir sem ele)
- Intensidade **suave** é o padrão. A agenda **não** tem botão suave/marcante: a escolha seria por serviço, no cadastro (bloqueado). Enquanto isso, todos ficam suaves.
- Concluído e pago: **os dois**, acinzentado + chanfro. A cor do serviço continua.
- Situação (agendado, confirmado, chegou, atendendo, pago, faltou) é um **ícone no canto superior**. Nunca troca a cor do card.
- Selo da grade: texto curto **"N fora"** (`#agSeloFora`). Não usar faixa larga.
- Ícones: só os **7 que já têm dado**. São estes: assinante, assinatura em atraso, primeira visita, horário recorrente, agendou pelo link, veio da lista de espera e histórico de faltas.

Ao alterar ícones, cores, densidade, colunas ou gestos, leia a seção correspondente de [references/dominio.md](references/dominio.md) e preserve suas regras.

## Regras da grade (etapa 1, não quebrar)
- A janela é `8–20 ∪ escala do dia ∪ atendimentos`, arredondada para a hora. **Só cresce**, nunca encolhe.
- O E2E `agenda-grade-dinamica` precisa continuar verde.

## Testes obrigatórios por etapa
- Gate do servidor para cada marcador, com controle negativo: tire a fonte e veja o teste cair.
- E2E em 390×844 sob CSP, com marcadores plantados via `POST /__db/<tabela>`. Ele confere quais ícones aparecem e quais não aparecem, e que o card de 15 min não esconde horário nem cliente.
- Para cada papel (recepção, profissional), nenhuma resposta ≥ 400 nova.
- Não altere o `CACHE_NAME` do service worker: a publicação gera a versão pelo conteúdo.
- Screenshots para o dono: `deviceScaleFactor: 2`, claro e escuro.
