---
name: intelligent-compact-ui-ux
description: Use para CRIAR ou MUDAR interface do HopeOs antes ou durante o código — tela nova, redesign, protótipo, componente, fluxo, layout, dashboard, "bento", "Material 3", "Apple HIG", "ocupar menos espaço", "menos toques", mostrar, esconder ou tirar dado ou campo da tela. Pedido misto em que layout ou fluxo vai mudar é desta. Não use para testar ou revisar tela pronta (usabilidade-pwa), grade e cards da agenda (agenda-cards), função que também precisa de rota ou gate no servidor (completar-lacuna) nem carrinho e reserva do App Cliente (app-cliente-multiservico).
---

# Criar tela — HopeOs

Função: transformar a intenção em tela. Quem revisa a tela pronta é a `usabilidade-pwa`, em outra tarefa. As regras ficam só em [references/spec.md](references/spec.md). Antes de desenhar, leia a parte comum, os tokens e o domínio da tela; o arquivo inteiro só em redesign que cruza domínios:

```bash
S=.claude/skills/intelligent-compact-ui-ux/references/spec.md
sed '/^## Padrões/,$d' $S; sed -n '/^## Tokens/,$p' $S
sed -n '/^### Checkout/,/^##/p' $S   # ou Microcard, Painel, Agenda, Formulário, Gestão
```
Microcard entra sempre que um dado de apoio aparece, some ou pode ser zero.

Conflito de regras: integridade/segurança > acessibilidade > clareza > menos esforço > menos espaço > estética.

**Ajuste pontual** (texto, cor, um controle): leia só a parte comum e a seção que ele toca (cor ou espaço: Tokens; controle: o domínio), entregue os estados afetados e dispense a contagem de toques.

## Passos
1. **Intenção:** escreva em uma frase o que a pessoa veio fazer, qual papel e em que momento. Separe fato de hipótese.
2. **Leia a tela atual** no código: componentes, permissões e motores que já existem. Reuse; não crie token, cor ou componente se houver um que sirva.
3. **Corte:** agrupe o que responde à mesma pergunta e elimine o repetido. O frequente fica a um toque; o ocasional, sob demanda. O que nunca se esconde está na spec.
4. **Desenhe** conforme "Hierarquia e interação" da spec.
5. **Preencha a matriz de estados** da spec, inclusive "depois de concluir". Estado que não se aplica recebe "não se aplica" e o motivo.
6. **Implemente** só se o pedido incluir código, sem mudar regra de negócio.

## Entrega
- Intenção e papel.
- Tela (protótipo ou código) e matriz de estados.
- Critérios de aceite que um E2E consiga provar, com viewport e papel.
- Toques e campos antes e depois, contados no mesmo cenário. Sem contagem, não alegue ganho.
- O que não foi verificado. Não dê nota à própria tela.
