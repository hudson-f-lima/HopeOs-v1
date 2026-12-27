---
name: app-cliente-multiservico
description: Implementação, segurança e testes de ponta a ponta do App Cliente (apps/client/ + publicBooking.js + AtendimentoEngine) — carrinho de 1 a 4 serviços, oferta versionada da visita inteira, gestão atômica de grupo no meu-horario.html, preservação da identidade editorial D-114, CSP LGPD sem terceiros e compat:sync. Use ao evoluir apps/client/ ou implementar a Onda 031 do Grupo A.
---

# App Cliente & Múltiplos Serviços — HOPE OS / KortexOS

Aplique AGENTS.md para boot, Git, orçamento, QA e saída. Preserve abaixo as regras específicas desta skill.

Referências canônicas: `docs/planning/APP_CLIENTE_MULTISERVICO_DRAFT.md` (decisões 1–3 aprovadas), `docs/planning/APP_CLIENTE_ARQUITETURA.md` (D-111), `D-114` (identidade visual editorial).

## 1. Regras invioláveis da superfície pública (`apps/client/` + `/api/public/*`)
1. **Fonte única de cálculo:** toda disponibilidade, combinação de etapas, duração, preço (override > serviço) e validação sai de `backend/src/engines/AtendimentoEngine.js` (`combinar`, `validarEtapas`, `livresDoProfissional`). Proibido recalcular no front ou criar motor paralelo.
2. **Escopo aprovado da Onda 1 (`APP_CLIENTE_MULTISERVICO_DRAFT.md` §8):**
   - `MAX_SERVICOS_PUBLICO = 4` (teto fixo no backend);
   - modos habilitados: **1 profissional** + **sequência sem espera entre profissionais**;
   - fracionado (espera entre etapas) **desligado** no link público (`esperaMaxMin = 0`);
   - retrocompatibilidade 100% mantida para o fluxo de 1 serviço (`servicoId`).
3. **Tenant e privacidade:**
   - tenant vem somente do slug no servidor (`resolverSalao`), nunca do body/query;
   - expor apenas `primeiroNome` do profissional; nunca vazar sobrenome, e-mail, telefone ou datas de agendamentos existentes;
   - `versaoOferta` SHA-256 cobre **todas as etapas + `cancelamentoPrazoMin` + `mostrarPreco` + `dispVersao`** (`409 OFERTA_ALTERADA` se qualquer item mudar antes do POST).
4. **Anti-abuso por visita (não por linha):**
   - `online_max_futuros` conta visitas distintas (`COALESCE(grupo_id, id)`);
   - teto diário conta 1 evento `origem_link_publico` por visita;
   - `violaIntervaloOnline` conferido para **cada** `servicoId` do carrinho;
   - `POST /api/public/agendar/:slug/opcoes` usa rate limit `get` (IPv4 conforme contrato vigente de rate-limit (validar isolamento entre IPs vizinhos), IPv6 `/64`), corpo ≤ 4 KB e teto reduzido de avaliações no motor (anti-DoS de CPU).
5. **Link pessoal (`meu-horario.html#t=...`) e Web Push (`020`):**
   - token continua somente no fragmento `#t=` (nunca query/Referer) e aponta para a etapa 1 (`grupo_seq = 1`);
   - confirmar, cancelar e remarcar atuam sobre o **`grupo_id` inteiro atomicamente** (via RPCs da `031`);
   - prazo de cancelamento da visita = mais restritivo entre os serviços, contado do início da etapa 1;
   - remarcação ignora as próprias etapas (`ignorarIds`) e mantém o mesmo link `#t=`;
   - Web Push dispara **1 lembrete por visita** (`"Corte + Barba"`).

## 2. Armadilhas já pagas em `apps/client/` (nunca quebrar)
- **Publicação Cliente:** siga o fluxo de fontes e espelhos de AGENTS.md (D-112).
- **CSP e LGPD (`RT-11`):** manter `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; ...">` sem `unsafe-inline`, sem `unsafe-eval`, sem Google Fonts e sem `url(http...)` no CSS.
- **Termos obrigatórios do aviso curto (`RT-11` em `redteam-gate.test.js`):** o bloco `<details class="privacidade">` em `apps/client/agendar.html` deve conter literalmente os 7 termos: `controlador`, `finalidade`, `base legal`, `execução`, `guardados`, `direitos`, `operador`.
- **Seletores de E2E existentes:**
  - `.horario` deve manter `textContent` puro `HH:MM` (ex.: `10:00`, usado por `link-pessoal.e2e.js` e `agendar-oferta.e2e.js`) — colocar duração/fim/profissional em resumo ou atributo auxiliar fora do `textContent` do botão quando necessário;
  - manter todos os IDs existentes (`#fluxo`, `#listaServicos`, `#listaProfissionais`, `#listaDias`, `#listaHorarios`, `#resumoEscolha`, `#secDados`, `#secConfirmacao`, `#secHorario`, `#secRemarcar`, `#btnConfirmar`, `#btnRemarcar`, `#btnCancelar`, `#btnPush`);
  - `#secHorario .acoes button:not([hidden])` deve ser `0` quando o agendamento estiver cancelado;
  - zero `innerHTML` com dados da API (somente `textContent` / `document.createElement`).
- **Visual editorial (D-114):** estados e acesso seguem `../intelligent-compact-ui-ux/references/spec.md` (referência, não outra skill); usar apenas os tokens de `apps/client/css/agendar.css` (`--fundo`, `--cartao`, `--superficie`, `--primaria`, `--selecao`, `--texto`, `--texto-2`, `--borda`, dark mode automático), alvos de toque ≥ 44 px, foco visível e zero benefício/dado mockado (nada de cashback, pagamento aprovado ou check-in simulado).

## 3. Checklist obrigatório de validação antes do PR
1. **SQL (se RPC/schema/concorrência forem afetados):** `WITH_ROLLBACK=1 supabase/tests/run.sh` verde, incluindo `gate_031.sql` e `concurrency_publico_multiservico.sh` (corrida cruzada Prof1+Prof2 vs Prof2+Prof1 sem deadlock e sem órfão).
2. **Offline + Red Team:** gate dedicado + controles negativos (5 serviços → `422`, serviço duplicado → `422`, tenant cruzado → `404`/`422`, `OFERTA_ALTERADA` no 2º serviço, cancelamento parcial bloqueado quando 1 etapa está `em_atendimento`, anti-DoS em `/opcoes`) + `npm --prefix backend run test:redteam` + `npm run test:inventory` (0 órfãos).
3. **E2E sob CSP:** novo roteiro `backend/tests/e2e/agendar-multiservico.e2e.js` (fluxo de 2 serviços → revisão → confirmação → `meu-horario.html` → remarcar grupo → cancelar grupo) + roteiros afetados e smokes obrigatórios. Suíte completa conforme gatilhos do CI/TESTING.md; não executar todos localmente para mudança sem impacto correspondente.
4. **Projeção e build:** `npm run compat:sync && npm run compat:check && npm run build` verdes (confirmando `dist/client` sem nenhum arquivo de `apps/business/`).
5. **Produção:** lembrar que aparelho real (teclado, instalação PWA, 4G) e leitor de tela não são cobertos pelo E2E — registrar como limite explícito.
