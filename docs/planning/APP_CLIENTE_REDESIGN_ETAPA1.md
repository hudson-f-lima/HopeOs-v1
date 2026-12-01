# App Cliente — preparação do primeiro incremento de redesign

**Data:** 2026-12-01. **Base:** `9b8993aa07a7b410d08431041b8c75acdd0152f6` (`main`, PR #116).
**Situação:** preparação iniciada; referência visual pendente de escolha. Nenhum código de produto alterado.
**Autorização:** o Owner pediu iniciar o redesign do App Cliente. A arquitetura de referência é [APP_CLIENTE_ARQUITETURA.md](APP_CLIENTE_ARQUITETURA.md); o escopo operacional disponível continua limitado aos contratos atuais.

## Objetivo e recorte proposto

Redesenhar a jornada mobile de escolher um serviço, profissional e horário, revisar a oferta e acompanhar a reserva pelo link pessoal. As fontes são `apps/client/agendar.html`, `apps/client/meu-horario.html`, `apps/client/css/agendar.css` e seus módulos ESM. A API mantém autoridade sobre disponibilidade, preços, duração, prazos e permissões.

Esta etapa entrega uma interface utilizável para os recursos existentes. Conta Cliente, carteira, cashback, pagamentos, loja, avaliações, prontuário e visita pública com vários serviços seguem dependências próprias; não serão apresentados como recursos funcionais nem preenchidos com dados simulados.

## Referência visual: escolha pendente

O arquivo [KortexOS Cliente — Experiência de agendamento](https://www.figma.com/design/xTTfF97FNj6etwk0Dl6utT) foi localizado. A listagem retornou a página `0:1`; a leitura seguinte foi bloqueada pelo limite de chamadas do plano Starter. Não foi possível obter as telas, os assets ou conferir as alterações recentes. Nenhuma afirmação de fidelidade visual ao arquivo atual é permitida nesta preparação.

| Alternativa | Entrega e consequência |
|---|---|
| A — proposta visual própria sobre a arquitetura documentada (recomendada ao Owner) | Interface clara, espaçamento generoso, cards e composição Bento onde houver conteúdo real, tipografia do sistema e fluxo contínuo. Os tokens e layouts são uma proposta nova, não uma reprodução do Figma. |
| B — implementar com as telas atuais do Figma como referência | Aguarda acesso ao contexto visual e assets do arquivo. Permite conferir fidelidade às alterações recentes antes de codificar. |

A pergunta sobre A/B está pendente na conversa. Não iniciar implementação dependente dessa escolha nem considerar o silêncio como aceite.

## Jornada proposta para o primeiro incremento

1. **Descoberta:** identidade real do salão, catálogo e busca textual local pelo nome do serviço, com resultado vazio e ação para limpar. A busca não será anunciada como inteligência semântica.
2. **Composição da reserva:** um serviço por operação, duração e preço do servidor; “Sem preferência” destacado quando oferecido. Não inventar foto, nota, especialidade ou disponibilidade.
3. **Dia e horário:** seleção legível no celular, estado escolhido perceptível além da cor, carregamento, lista vazia e recuperação de erro. A grade será a retornada pela API.
4. **Revisão:** serviço, profissional efetivamente escolhido, início, fim, duração, preço quando público e prazo de cancelamento. Nome, WhatsApp e aviso de privacidade somente na etapa apropriada.
5. **Resultado e link pessoal:** confirmação, cópia do link e calendário; apresentação da visita com ações de confirmar, remarcar, cancelar, contato e notificações apenas quando permitidas pelo servidor/navegador.

## Contratos que devem permanecer

- `GET /api/public/agendar/:slug`, consulta de slots e `POST` de reserva conservam payloads e validação da oferta. Uma seleção não equivale a uma reserva.
- A mudança de serviço/profissional/data invalida as escolhas seguintes e descarta respostas antigas por sequência. Conflitos ou oferta alterada exigem nova seleção/revisão.
- Duplo envio continua bloqueado; escolhas ficam inertes durante a confirmação. Preço oculto nunca vira zero ou é reconstruído no frontend.
- Token pessoal permanece em `#t=` e nos corpos autorizados, sem query string, logs, analytics ou terceiro. O link pessoal não representa uma conta com histórico completo.
- Remarcação mantém a reserva original até o backend confirmar; cancelamento conserva confirmação explícita e prazo. A interface respeita `d.pode`.
- Aviso de privacidade, consentimento, honeypot, CSP, restrição de `apiBase` local e ausência de segredos/ERP no bundle permanecem.
- Nenhuma migration, engine, fórmula, flag de produção, fornecedor, origem pública ou escopo de service worker muda por este redesign.

## Arquivos e fronteiras da implementação futura

| Área | Arquivos | Responsabilidade |
|---|---|---|
| Layout e estilos | `apps/client/agendar.html`, `apps/client/meu-horario.html`, `apps/client/css/agendar.css` | Composição responsiva, tokens, hierarquia, foco e estados visuais |
| Comportamento de apresentação | `apps/client/js/agendar.js`, `apps/client/js/meu-horario.js` | Busca local, seleção, resumos e gerenciamento de foco; conservar chamadas e autoridade da API |
| Publicação | `scripts/public-assets.json` se houver novo asset/módulo; projeção gerada por `npm run compat:sync` | Artefato Cliente isolado e links legados preservados; nunca editar diretamente a projeção |
| Regressão | `backend/tests/e2e/agendar.e2e.js`, `agendar-oferta.e2e.js`, `link-pessoal.e2e.js`, `push-cliente.e2e.js`, `monorepo.e2e.js` | Contratos de reserva, oferta, link, push e isolamento |
| Novos critérios de UI | roteiro focado em `backend/tests/e2e/`, registrado em `run-all.js` | Busca, teclado, legibilidade, alvos de toque, viewport estreito e estados vazios |
| Continuidade | `docs/DECISIONS.md`, `docs/PROJECT_STATE.md`, `docs/INDEX.md`, `CHANGELOG.md` | Escopo, evidências e resultado datado; handoff só no estado canônico |

## Aceite e sequência verificável

- [x] Conferir base atual, PRs abertos e isolamento de trabalho: `9b8993a`, nenhum PR aberto, worktree `/workspace/HopeOs-client-redesign`.
- [x] Identificar a referência documentada e registrar o limite real do Figma.
- [x] Conferir CI da base: offline, SQL e E2E concluídos com sucesso no [run pós-merge](https://github.com/hudson-f-lima/HopeOs-v1/actions/runs/46759132748).
- [ ] Definir A/B com o Owner; registrar a origem dos tokens, componentes e assets utilizados.
- [ ] Fechar desenho concreto e plano de implementação a partir da referência escolhida.
- [ ] Implementar a jornada nas fontes Cliente, preservando os contratos acima.
- [ ] Conferir 320, 390 e 768 px: sem rolagem horizontal da página ou controles encobertos; listas horizontais de datas podem rolar dentro do próprio componente.
- [ ] Medir alvos interativos de pelo menos 44×44 px, foco visível, operação por teclado, rótulos acessíveis, mensagens anunciadas e preferência por movimento reduzido.
- [ ] Corrigir a semântica dos dias: o botão atual recebe `role="listitem"`, ocultando seu papel de botão; usar lista com itens contendo botões e preservar `aria-pressed`.
- [ ] Provar busca com acentos, nenhum resultado/limpar, texto longo, preço oculto, catálogo vazio, requisição de slots fora de ordem, oferta alterada, conflito e duplo envio.
- [ ] Executar gate raiz e E2E `agendar`, `agendar-oferta`, `grade-link`, `link-pessoal`, `push-cliente` e `monorepo` sob CSP; revisar capturas reais do build, incluindo link pessoal, reserva e remarcação.
- [ ] Revisão crítica, documentação, PR e CI. Publicação é etapa posterior à revisão do incremento.

## Limites da preparação

A verificação pública anterior confirmou catálogo, grade e resumo até antes do envio; nenhuma reserva foi criada. A PWA de um aparelho já instalado, entrega real de push e a revisão visual atual do Figma permanecem sem prova. Esta preparação não representa redesign implementado nem aprovação de produção.

**Revisão de contratos, 2026-12-01:** `architecture_review`, GPT-6.2 Astra / xhigh, conferiu as duas jornadas e os E2E por leitura. Considerou viável o recorte com dados reais e sem API/schema novos; destacou semântica dos dias, preço oculto, permissões do link pessoal e publicação dos assets. Nenhum código ou teste foi alterado pelo revisor. Parecer sobre o recorte, sem aprovação visual ou de produção.
