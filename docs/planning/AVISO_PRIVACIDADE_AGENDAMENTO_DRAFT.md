# Aviso de privacidade do agendamento online — MODELO OPERACIONAL DE PILOTO (D-113)

> **Estado em 2026-12-01 (D-113):** aprovado pelo Platform Owner como **modelo operacional de piloto** (versão **`2026-12-01`**, risco aceito sem parecer jurídico formal, no mesmo critério da D-018 para a equipe). **Não é parecer jurídico.** Os dados do controlador (`razao_social`, `cnpj`, `privacidade_contato`) **não ficam no Git**: vêm dinamicamente do cadastro do salão no banco (migration `016`, D-037). A ativação do link público em produção continua condicionada à execução e registro do Red Team "Link Ligado" (`docs/audit/RED_TEAM_2026-11-16_PRODUCAO_C1.md` §4).
>
> Origem: `docs/audit/RED_TEAM_2026-11.md` (RT-11c) e pendência de D-014/D-037. A versão curta exibida em `apps/client/agendar.html` (bloco "Aviso de privacidade") segue este modelo; a versão vigente é gravada em cada agendamento online (`agendamento_eventos.payload.versao_aviso_privacidade`) a partir de `PUBLIC_BOOKING_AVISO_VERSAO` (padrão `2026-12-01`).

## 1. O que o sistema faz hoje (fatos para validação contínua)
| Item | Fato no código | Onde |
|---|---|---|
| Dados pedidos ao cliente | nome, WhatsApp, serviço, profissional, dia e horário | `apps/client/agendar.html`, `POST /api/public/agendar/:slug` |
| Dados gravados além do formulário | data/hora do aceite do aviso, versão do aviso, IP truncado (IPv4 /24, IPv6 /48), origem (`link_publico`), se o número já era cliente | `agendamento_eventos.payload` (`publicBooking.js`) |
| Lembrete por notificação (Web Push, opcional) | assinatura push do navegador, só se o cliente clicar em ativar no `meu-horario.html`, revogável no aparelho ou automaticamente em HTTP 404/410 | `apps/client/js/push-cliente.js`, `020_lembretes_push.sql` (D-041) |
| Dados **não** gravados | IP completo; dado de saúde (não há campo de observações no formulário público) | `publicBooking.js` |
| Uso em memória, não gravado | IP (agrupado) e número, para limite de tentativas; zera ao reiniciar o servidor | `security/rateLimit.js` |
| Quem acessa | equipe do salão pela PWA, conforme o papel (admin, gestor, recepção, profissional) | `auth/rbac.js` |
| Onde fica | banco Supabase (Postgres, `sa-east-1`, São Paulo) e API no Render (nuvem; pode envolver transferência internacional conforme região do serviço) | `render.yaml`, D-010, D-113 |
| Terceiros na página pública | nenhum (sem Google Fonts, sem analytics, CSP `default-src 'none'`) | `apps/client/agendar.html`, E2E `agendar` |
| Exclusão/anonimização pelo produto | **lacuna conhecida (manual no piloto):** hoje o salão desativa o cadastro via `PATCH /api/clientes/:id`; exclusão definitiva/anonimização com histórico financeiro respeita o ledger imutável (`009`) | `PATCH /api/clientes/:id`, `RUNBOOK_MIGRATION_007.md` §4.1 |
| Mensagens | lembrete manual por link `wa.me` + Web Push opcional (quando `VAPID_*` ativo); WhatsApp/SMS automáticos continuam desligados | `ReminderEngine.js`, `notifications/canais.js` |

## 2. Texto canônico (versão operacional `2026-12-01`)

*Os campos entre `{chaves}` são preenchidos dinamicamente no carregamento a partir do cadastro do salão (migration `016`, nunca versionados no repositório).*

**Aviso de privacidade — agendamento online de `{salao.nome}`** · versão **`2026-12-01`**

**1. Quem é o responsável pelos seus dados (controlador)**
`{controlador.nome}` (razão social cadastrada pelo salão), CNPJ `{controlador.cnpj}`, é quem decide como seus dados são usados neste agendamento. Contato para assuntos de privacidade: `{controlador.contato}`.

**2. Quem guarda os dados em nome do salão (operador)**
O sistema de gestão HOPE OS armazena e processa os dados somente conforme as instruções do salão, em provedores de nuvem (banco de dados Supabase em São Paulo/BR e servidor de aplicação Render, podendo envolver transferência internacional de dados conforme a região de hospedagem da aplicação, nos termos da LGPD).

**3. Quais dados usamos**
- Os que você informa: nome, número de WhatsApp, serviço, profissional, dia e horário escolhidos.
- Os registrados automaticamente: data e hora em que você confirmou ter lido este aviso, a versão do aviso e parte do seu endereço de internet (IP), sem o número completo, para prevenir abuso.
- Opcionalmente, se você escolher ativar lembretes por notificação no navegador (`Meu horário`), o identificador técnico de notificação do seu aparelho (revogável a qualquer momento nas configurações do navegador).
- Não pedimos nem queremos dados de saúde neste formulário.

**4. Para que usamos (finalidade)**
- Registrar o seu agendamento na agenda do salão.
- Falar com você sobre ele: confirmação, lembrete (por WhatsApp ou notificação opcional), remarcação ou cancelamento.
- Evitar agendamentos falsos ou em excesso (limites de tentativas e histórico de comparecimento no salão).
Não usamos estes dados para propaganda. Se o salão quiser mandar promoções, pedirá a sua autorização separadamente.

**5. Base legal**
Execução de procedimentos preliminares relacionados ao serviço que você pediu (Lei 13.709/2018 — LGPD, art. 7º, V) e, para a prevenção de abuso, legítimo interesse do salão (art. 7º, IX). Para lembretes opcionais por notificação no navegador, consentimento expresso do titular (art. 7º, I), revogável a qualquer momento.

**6. Com quem compartilhamos**
Com o operador (HOPE OS) e os provedores de infraestrutura de nuvem estritamente necessários ao funcionamento do serviço. Não vendemos nem cedemos seus dados.

**7. Por quanto tempo guardamos**
Enquanto você for cliente do salão ou até pedir a exclusão, respeitados os prazos legais e fiscais aplicáveis ao salão. Cadastros sem atendimento nem novo agendamento podem ser desativados ou excluídos após **24 meses** sem movimento.

**8. Seus direitos e prazo de resposta**
Você pode, a qualquer momento: confirmar se tratamos seus dados; acessá-los; corrigi-los; pedir anonimização, bloqueio ou exclusão dos desnecessários; pedir informação sobre compartilhamento; e reclamar à Autoridade Nacional de Proteção de Dados (ANPD). Fale com o salão pelo contato informado no item 1 — prazo de resposta de **até 15 dias**.

**9. Segurança**
Acesso restrito à equipe do salão por login individual e papel, conexão criptografada (HTTPS) e registro de auditoria das alterações.

**10. Mudanças neste aviso**
Quando mudarmos este aviso, a versão e a data acima mudam. Cada agendamento guarda a versão que você leu.

## 3. Versão curta (na página `apps/client/agendar.html`)
Mantida em `apps/client/agendar.html`, bloco `<details class="privacidade">`: controlador (dinâmico do cadastro `016`), operador/nuvem, dados e finalidade (incluindo push opcional), base legal, retenção (24 meses sem movimento), direitos com prazo de até 15 dias e versão exibida a partir de `PUBLIC_BOOKING_AVISO_VERSAO` (`2026-12-01`).

## 4. Limites conhecidos e próximos passos (pós-piloto)
1. **Revisão jurídica formal:** recomendada antes da abertura comercial para múltiplos salões pagantes (no piloto, risco aceito pelo Platform Owner — D-113).
2. **Fluxo automático de exclusão/anonimização:** hoje o atendimento a pedidos de exclusão é manual; automação no produto exigirá desenho compatível com o ledger imutável (`009`) e eventual migration `031+`.
3. **Produção:** configurar `PUBLIC_BOOKING_AVISO_VERSAO=2026-12-01` (opcional, já é o padrão do código), preencher razão social/CNPJ/contato na tela *Gestão → Link online* e executar o Red Team "Link Ligado" (`RED_TEAM_2026-11-16_PRODUCAO_C1.md` §4) antes de divulgar o link.

