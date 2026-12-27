---
name: usabilidade-pwa
description: Use para TESTAR ou REVISAR tela do HopeOs que já existe — "usabilidade", "auditoria UX", "testar a tela", "revisar a tela", "polir o app" (inclui corrigir o que a medição achar), tela nova antes de integrar, erro 4xx/5xx silencioso, aba que o papel não pode usar, texto fora do português. Não use para desenhar ou redesenhar (intelligent-compact-ui-ux).
---

# Revisar tela — HopeOs

Função: provar que a tela pronta funciona para cada papel. Aplique AGENTS.md para Git, orçamento, QA e saída.

**Usabilidade aqui é medida, não opinada.** Cada achado vira uma checagem no E2E que falha antes da correção. Se foi você que criou a tela nesta sessão, chame o resultado de autoverificação, não de revisão.

Ferramenta: E2E de `backend/tests/e2e/` (Playwright, 390×844, CSP de produção). Modelo: `ganhos.e2e.js`. Mudança focal: valide as telas, os papéis, as larguras e os temas afetados. Auditoria completa: entre com `admin@dev.local`, `recepcao@dev.local` e `profissional@dev.local` (senha `dev12345`) e percorra Agenda, Checkout, Dashboard e Gestão. Os gates do CI permanecem.

## 1. Compare com a regra
Leia [a spec de tela](../intelligent-compact-ui-ux/references/spec.md) (é referência, não outra skill). Confira cada linha da matriz de estados, o toque, a cor e o padrão do domínio.

## 2. Meça

| Checagem | Como medir |
|---|---|
| Nenhuma resposta ≥ 400 ao abrir e navegar | `p.on('response', r => { if (r.status() >= 400) erros.push(...) })`; o runner reprova lista não vazia |
| Nenhum erro de página nem violação de CSP | `p.on('pageerror')`; roteiro `csp` |
| O papel só vê o que pode usar | Botão, aba e chamada condicionados por `sessionPode('<permissão>')` e, para dado de todos, `sessionPode('<permissão>', true)`; o papel sozinho não basta (D-032). O backend continua negando (403) |
| Estados da matriz | Force cada um: lista vazia, resposta 500, `setOffline(true)`, resposta lenta, toque duplo. Erro forçado entra na lista `esperados` do roteiro, como em `checkout-onda05.e2e.js` |
| Valor da tela = valor do banco | Compare `data-*` da tela com `GET /__db/<tabela>` do dev-memory-api |
| Toque e contraste | Largura e altura da área real; cor com a transparência já somada ao fundo. `checkout-onda05.e2e.js` é ponto de partida, mas só mede altura e trata fundo translúcido como opaco |
| Dinheiro | Exibe com `centsToBRL` (no Cliente, `formatarCentavosBRL`); entrada aceita "75,50" e "75.50" |

## 3. Procure onde costuma quebrar
- Chamada feita para todos os papéis no carregamento (`init*`, `renderList*`).
- Aba ou botão visível para quem recebe 403 ao usar.
- `catch` que engole o erro, ou `?? 0` que transforma falha em zero.
- Arquivo JS novo fora do `SHELL_ASSETS` do service worker: funciona no teste e quebra no aparelho instalado.
- Campo só com `placeholder`, que some ao digitar: use `<label>`.
- Texto livre em `innerHTML` sem `escapeHtml`.

## 4. Entregue
Achados por gravidade, cada um com arquivo, prova e correção. Falha de integridade, segurança, isolamento, permissão ou acessibilidade obrigatória reprova a tela. O que não foi medido sai como "não avaliado", e o resultado vira "aprovada só no que foi medido", com a lista do que falta. Em mudança focal, desvio antigo que ela não tocou vai em uma linha à parte e não reprova, salvo integridade, segurança ou permissão. Corrija só se o pedido incluir, com um teste vermelho por achado. Se a saída for redesenhar, registre e pare: é outra tarefa.

Diga que o E2E não vê: aparelho real (teclado sobre o campo, instalação, 4G), servidor do Render acordando, leitor de tela e o que o dono entende do texto. Isso só fecha com o dono usando no celular.

## 5. Limites
- Não mude regra de negócio para "melhorar a experiência": o backend é a fonte da verdade.
- Não acrescente biblioteca nem CDN: a CSP não permite e o app é JavaScript puro.
