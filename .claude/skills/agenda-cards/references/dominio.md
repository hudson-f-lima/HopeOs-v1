# Especificação dos cards

Consultar ao alterar cores, ícones, densidade, colunas ou gestos. Preservar decisões do Owner; números de etapas e afirmações de disponibilidade são históricos e exigem confronto com a seção Estado atual antes de implementar.

## Pedidos do dono em 26/11 (etapa 4)
- **Cores das estrelas:** amarela = plano ativo e pago; vermelha = inadimplente (atrasada ou suspensa); laranja = plano de outra unidade (**BLOQUEADO**, D-073/V1.5). Pausada e cancelada não mostram estrela.
- **Pago no local:** "$" verde no lugar do texto "PAGO". O acinzentado do pago fica **no fundo** (menos saturação), nunca com `filter` no card inteiro, que apagaria o verde.
- **Pago online:** ícone reservado (cartão com raio, azul), **BLOQUEADO** até existir gateway.
- **Legenda:** ao tocar no card, uma dobra "Ícones deste card" (como o histórico) e o link "Ver todos os ícones".
- **Zonas do card:** topo 14 px redimensiona o início (o fim fica parado); base 14 px redimensiona o fim (o início fica parado); o meio arrasta. Card abaixo de 30 min: só a base redimensiona.
- **Etiqueta de horário** igual nos três gestos: "09:10–09:40 (30 min)", presa ao card que acompanha o dedo.
- **Passo:** o dono quer 10 min ou configurável. Proposta: padrão 10, escolha por aparelho (sem migration). Por salão exige coluna nova (028). A grade (`GRID_MIN`) acompanha o passo.
- **Remarcar com duração nova:** `novaDuracaoMin` no `PATCH /agenda/:id/status` (reagendado). A 027 já recebe a duração no `jsonb`: não precisa de migration.

## Colunas no celular (D-080)
- Com 3 ou mais profissionais: **2 por vez**, cada coluna com metade da largura útil; o resto ao **deslizar de lado**, com encaixe por coluna.
- **Sem barra ou indicador acima da grade** (o dono testou e recusou: polui). Os nomes no cabeçalho dizem quem está na tela.
- No arraste, a borda lateral rola de lado com a mesma espera de 0,4 s da vertical.

## Ícones fora da etapa 2 (não implementar)
| Ícone | Motivo |
|---|---|
| Aniversário | Data de nascimento = migration |
| Prefere não conversar | Campo novo na ficha = migration |
| Pacote, Cupom | Recurso inexistente |
| Pago online | Depende de fornecedor (skill `integracao-futura`) |
| Assinatura multi (rede) | D-073, bloqueado até V1.5 |

## Dados dos 7 ícones (D-077, confirmados)
O servidor calcula em `MarcadoresAgendaEngine`; a tela só desenha (`GET /agenda?data=…&marcadores=1`).

| Ícone | Fonte |
|---|---|
| Recorrente | `agendamentos.serie_id` (018) |
| Pelo link | evento `origem_link_publico` em `agendamento_eventos` |
| Lista de espera | evento `criado` com `espera_baixada` (D-060) |
| Faltas | `computeReguaFaltas` em alerta/exigir_sinal, só com o que veio antes do horário |
| Assinante / em atraso | `situacao()` de HOJE; só com `assinatura:ver` |
| Primeira visita | nenhum concluído/fechado nem comanda fechada em dia anterior |
| Pago (não é ícone) | `fechado`, ou `concluido` com evento de status `origem: 'checkout'` |

Regras:
- A trilha de eventos é best-effort: link, espera e pago podem faltar, nunca sobrar. Não "corrija" isso com valor fixo.
- Ícone novo só com fonte gravada, gate com controle negativo e linha nesta tabela.
- Leitura por lista de ids, em lotes de 100 (`clienteIds`, `agendamentoIds` no repositório). Nunca uma requisição por card.

## Densidade por altura (minutos)
- Sempre aparecem: horário, cliente, ícones e situação.
- Serviço: a partir de 30 min.
- Aviso: a partir de 45 min.
- O texto que não cabe é cortado com reticências, nunca some sem sinal. Tocar abre o modal de hoje.
- Todo texto do servidor passa por `escapeHtml`.

## Cor
- Hoje a cor é adivinhada pelo nome (`SERVICE_COLORS` em `apps/business/js/ui/agenda.js`). A etapa 2 pode trocar só a **forma**: suave = fundo claro, texto escuro, borda esquerda forte. Isso vale no claro e no escuro.
- Serviço sem palavra conhecida deve receber uma cor distinta e estável (hash do id). Isso não precisa de migration.
- Contraste mínimo AA do texto no fundo, nos dois temas. Meça; não estime.

## Arraste (etapa 3)
1. O card inteiro é a alça. No celular, segurar por 0,3 s; a rolagem da tela continua livre.
2. Contorno no destino com início, fim e nome do profissional, antes de soltar.
3. Conflito: contorno vermelho com o nome de quem ocupa. Soltar ali não muda nada.
4. Fora da escala: contorno âmbar. Soltar ali pede o encaixe, como no avulso, só com `agenda:encaixar` (D-076 vale para a série; no arraste, a mesma regra).
5. Depois de soltar aparece "Desfazer" por 8 s. Desfazer é outra chamada ao servidor, nunca só estado local.
6. Concluído e pago não se arrasta. Mudar o registro financeiro só pelo estorno.
7. Passo: `SNAP_MIN = 20`. `empresas.slot_padrao` existe, mas não chega à tela da agenda; trocar o passo exige trocar também a grade (`GRID_MIN`) e os testes de arraste, num PR próprio.
8. Teclado: setas movem um passo, ← → trocam de profissional; o foco segue o card novo. Rolagem automática só depois de 0,4 s parado na faixa de 32 px da borda: soltar no último horário visível não pode rolar.
9. Mudar situação só no toque, nunca no arraste.
