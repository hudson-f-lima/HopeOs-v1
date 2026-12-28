---
name: usabilidade-pwa
description: Use para TESTAR ou REVISAR tela do HopeOs que já existe — "usabilidade", "auditoria UX", "testar a tela", "revisar a tela", "polir o app" (inclui corrigir o que a medição achar), tela nova antes de integrar, erro 4xx/5xx silencioso, aba que o papel não pode usar, texto fora do português. Não use para desenhar ou redesenhar (intelligent-compact-ui-ux).
---

# Revisar tela — HopeOs

**Usabilidade aqui é medida, não opinada.** Cada achado vira uma checagem no E2E que falha antes da correção. Se você criou a tela nesta sessão, chame o resultado de autoverificação.

## 1. Leia só a regra que a mudança toca
```bash
S=.claude/skills/intelligent-compact-ui-ux/references/spec.md
sed '/^## Padrões/,$d' $S            # parte comum, sempre
sed -n '/^### Checkout/,/^##/p' $S   # só o domínio da tela, se houver
```
Domínios: Checkout, Microcard, Painel, Agenda, Formulário, Gestão. Use Microcard se a tela mostra saldo, dívida ou pendência dentro de outra tarefa, e `sed -n '/^## Tokens/,/^##/p' $S` se o diff mexe em cor, espaço ou CSS.

Olhe o que a mudança **afeta**, não só a linha editada: total, permissão, erro e largura quebram longe dela. Auditoria completa ou alcance incerto: leia a spec inteira.

## 2. Meça
E2E de `backend/tests/e2e/`; modelo `ganhos.e2e.js`. Mudança focal: telas, papéis, larguras e temas afetados. Auditoria completa: `admin@dev.local`, `recepcao@dev.local` e `profissional@dev.local` (senha `dev12345`) em Agenda, Checkout, Dashboard e Gestão.

| Checagem | Como medir |
|---|---|
| Nenhuma resposta ≥ 400 ao abrir e navegar | `p.on('response', …)` junta em `erros`; o runner reprova lista não vazia |
| Nenhum erro de página nem de CSP | `p.on('pageerror')`; roteiro `csp` |
| O papel só vê e só chama o que pode | `sessionPode('<permissão>')` e, para dado de todos, `sessionPode('<permissão>', true)`; papel sozinho não basta (D-032). O backend continua negando (403) |
| **Cada linha** da matriz e o padrão do domínio | Force ao menos lista vazia, 500, `setOffline(true)`, resposta lenta, toque duplo. Erro forçado entra em `esperados`, como em `checkout-onda05.e2e.js` |
| Tela = banco | `data-*` contra `GET /__db/<tabela>` do dev-memory-api |
| Toque e contraste | Largura e altura reais; cor com a transparência somada ao fundo (`checkout-onda05.e2e.js` só mede altura e trata translúcido como opaco) |
| Dinheiro | `centsToBRL` (no Cliente, `formatarCentavosBRL`); entrada aceita "75,50" e "75.50" |

Costuma quebrar: chamada para todos os papéis no carregamento (`init*`, `renderList*`); `catch` que engole o erro ou `?? 0` que transforma falha em zero; JS novo fora do `SHELL_ASSETS`, que quebra só no app instalado; texto livre em `innerHTML` sem `escapeHtml`.

## 3. Entregue
- Achados por gravidade, com arquivo, prova e correção. Falha de integridade, segurança, isolamento, permissão ou acessibilidade obrigatória reprova a tela.
- O que não foi medido sai como "não avaliado", e o resultado vira "aprovada só no que foi medido". Diga quais seções da spec você leu.
- Em mudança focal, desvio antigo que ela não tocou vai em uma linha à parte e não reprova, salvo integridade, segurança ou permissão.
- Corrija só se o pedido incluir, com um teste vermelho por achado. Se a saída for redesenhar, registre e pare.
- O E2E não vê aparelho real (teclado, instalação, 4G), Render acordando, leitor de tela nem o que o dono entende do texto: diga isso.

Não mude regra de negócio para "melhorar a experiência" nem acrescente biblioteca ou CDN (a CSP não permite).
