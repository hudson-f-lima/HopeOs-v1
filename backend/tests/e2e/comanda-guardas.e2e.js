// Guardas da comanda em blocos (revisão de 27/12/2026): o que a tela não pode decidir sozinha.
//   1) valor recebido: se a comanda muda, alguém confirma o que entrou, também depois de recarregar;
//   2) comanda guardada com "trocar ou somar" em aberto: a pergunta volta, nada é somado;
//   3) trocar o cliente refaz os horários do dia, e a tela só oferece o horário que está fora da comanda;
//   4) o preço mostrado é o de quem fez; sem saber quem, "A confirmar";
//   5) dispensar o plano vale para o cliente que dispensou;
//   7) dinheiro informado não some quando o plano ou o crédito zera a conta.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { autorizacaoAdmin, conceder } = require('./sessao-fixture');
const { escolherCliente, adicionarItem, buscarEm, escolherPessoa, informarRecebido, esperarConferido, fecharComanda, itemN, removerItem } = require('./montar-comanda');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${process.env.E2E_WEB || 'http://127.0.0.1:5599'}/index.html?apiBase=${API}/api`;
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => assert.equal((await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) })).status, 200);
const pedir = async (method, rota, body) => {
  const r = await fetch(`${API}/api${rota}`, { method, headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, `${rota} ${r.status}`);
  return (await r.json()).data;
};

(async () => {
  await pedir('POST', '/formas-pagamento', { code: 'credito', label: 'Cartão de crédito', taxaPct: 5 });
  await pedir('POST', '/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  await pedir('POST', '/produtos', { nome: 'Pomada', custoCentavos: 1000, precoVendaCentavos: 3000, estoqueInicial: 20, comissaoPct: 10 });
  await conceder(API, 'recepcao', ['comanda:carteira']);
  const empresa = (await db('empresas'))[0].id;
  const corte = (await db('servicos')).find(s => s.nome === 'Corte');
  const equipe = await db('profissionais');
  const bruno = equipe.find(x => x.nome === 'Bruno'), ana = equipe.find(x => x.nome === 'Ana');
  // Sobrancelha: R$ 55 no catálogo e R$ 65 com o Bruno. Luzes: só a Ana faz.
  const sobrancelha = randomUUID(), luzes = randomUUID();
  await plantar('servicos', [{ ...corte, id: sobrancelha, nome: 'Sobrancelha', valor_centavos: 5500 }, { ...corte, id: luzes, nome: 'Luzes', valor_centavos: 9000 }]);
  await plantar('profissional_servicos', [[bruno, sobrancelha], [ana, sobrancelha], [ana, luzes]].map(([x, s]) => ({ empresa_id: empresa, profissional_id: x.id, servico_id: s })));
  await pedir('PATCH', `/profissionais/${bruno.id}/servicos/${sobrancelha}/override`, { valorCentavos: 6500 });
  const pessoa = {};
  for (const nome of ['Recebe Um', 'Recebe Dois', 'Dia Um', 'Dia Dois', 'Dia Nenhum', 'Plano Um', 'Plano Dois', 'Legado Trocar', 'Legado Somar', 'Legado Deixar', 'Legado Remover', 'Legado Ana', 'Agenda Um', 'Volta Um', 'Sem Limite', 'Limite Usado', 'Zera Plano', 'Zera Troca', 'Zera Nunca', 'Dupla Um', 'Dupla Dois', 'Dupla Fecha', 'Hora Só', 'Hora Fecha']) pessoa[nome] = randomUUID();
  await plantar('clientes', Object.entries(pessoa).map(([nome, id]) => ({ id, empresa_id: empresa, nome, ativo: true, credit_limit_cents: nome === 'Sem Limite' ? '0' : '15000', debt_balance_cents: nome === 'Limite Usado' ? '15000' : '0' })));
  const horario = (nome, hora) => ({ id: randomUUID(), empresa_id: empresa, profissional_id: bruno.id, servico_id: corte.id, cliente_id: pessoa[nome], data: HOJE, horario: hora + ':00', duracao_min: 15, status: 'agendado', valor_centavos: 6000 });
  const legados = Object.fromEntries(['Trocar', 'Somar', 'Deixar', 'Remover', 'Ana'].map((x, i) => [x, horario('Legado ' + x, `1${i}:45`)]));
  const daAgenda = horario('Agenda Um', '19:30');
  const comAna = { profissional_id: ana.id };
  const dupla = nome => [horario(nome, '18:00'), { ...horario(nome, '18:20'), ...comAna }];
  const duplaUm = dupla('Dupla Um'), duplaFecha = dupla('Dupla Fecha'), horaFecha = horario('Hora Fecha', '18:40');
  const iguais = [horario('Dupla Dois', '17:00'), horario('Dupla Dois', '17:20')];
  await plantar('agendamentos', [...duplaUm, ...duplaFecha, ...iguais, horaFecha, horario('Hora Só', '18:50'), horario('Dia Um', '20:00'), horario('Dia Um', '20:15'), horario('Dia Dois', '21:00'), horario('Dia Dois', '21:15'), horario('Volta Um', '22:00'), horario('Volta Um', '22:15'), daAgenda, ...Object.values(legados)]);
  const plano = await pedir('POST', '/assinaturas/planos', { nome: 'Clube', precoCentavos: 11500, comissao: { regra: 'rateio', percentual: 50 }, itens: [{ servicoId: corte.id, limitePorCiclo: 4 }] });
  for (const nome of ['Plano Um', 'Plano Dois', 'Zera Plano', 'Zera Troca', 'Zera Nunca']) await pedir('POST', '/assinaturas', { clienteId: pessoa[nome], planoId: plano.id, pagamento: { forma: 'dinheiro' } });

  const navegador = await chromium.launch();
  const falhas = [];
  // Um login só: o servidor limita tentativas seguidas.
  const porta = await navegador.newContext({ serviceWorkers: 'block' });
  const login = await porta.newPage();
  await login.goto(BASE);
  await login.fill('#loginEmail', 'recepcao@dev.local'); await login.fill('#loginSenha', 'dev12345'); await login.click('#btnLogin');
  await login.waitForSelector('#appRoot:not(.hidden)');
  const entrada = await porta.storageState();
  await porta.close();
  // Cada caso em um aparelho novo: a comanda guardada de um não entra no outro.
  const caso = async (nome, fn) => {
    const ctx = await navegador.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', storageState: entrada });
    const p = await ctx.newPage();
    p.setDefaultTimeout(6000);
    const erros = [];
    p.on('pageerror', e => erros.push(e.message));
    p.on('dialog', d => d.accept());
    const conferencias = [];
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/checkout/preview')) conferencias.push(r.postDataJSON()); });
    const t = {
      conferencias,
      texto: id => p.textContent(id),
      itens: () => p.locator('#coItensLista [data-item]').count(),
      abrir: async () => { await p.waitForSelector('#appRoot:not(.hidden)'); await p.click('#navCheckout'); await p.click('#btnNovaComanda'); },
      recarregar: async () => {
        await p.waitForFunction(() => /^Salvo/.test(document.getElementById('coRascunhoStatus').textContent));
        await p.reload();
        await p.waitForSelector('#appRoot:not(.hidden)');
        await p.click('#navCheckout');
        await p.waitForFunction(() => /Continuar/.test(document.getElementById('btnNovaComanda').textContent));
        await p.click('#btnNovaComanda');
      },
      // Espera além da conferência automática: nada foi conferido e "Fechar" não aparece.
      barrada: async motivo => {
        const antes = conferencias.length;
        await p.waitForTimeout(1300);
        assert.equal(await p.isVisible('#btnFechar'), false, 'fechar não pode ser oferecido');
        assert.equal(conferencias.length, antes, 'nada é conferido sozinho');
        assert.equal(await p.isVisible('#btnFalta'), true, 'a tela diz o que falta');
        assert.match(await p.textContent('#btnFalta'), motivo);
      }
    };
    try {
      await p.goto(BASE);
      await p.waitForSelector('#appRoot:not(.hidden)');
      await fn(p, t);
      assert.deepEqual(erros, []);
      console.log('OK', nome);
    } catch (e) { falhas.push(nome); console.log('FALHOU', nome, '|', String(e.message).split('\n').slice(0, 14).join(' ')); }
    await ctx.close();
  };

  await caso('1 valor recebido depois de mudar a comanda', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Recebe Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await informarRecebido(p, 5000); await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira.fiadoCentavos, 1000);
    await adicionarItem(p, 'Pomada');
    await t.barrada(/Confirme o valor recebido/);
    await t.recarregar();
    await t.barrada(/Confirme o valor recebido/);
    // Abrir e desistir não confirma.
    await p.click('#btnFalta'); await p.fill('#coValorRecebido', '1234'); await p.keyboard.press('Escape');
    await t.barrada(/Confirme o valor recebido/);
    // O valor exato também é uma confirmação, com um toque.
    await p.click('#btnFalta'); assert.match(await t.texto('#btnUsarRecebido'), /90,00/); await p.click('#btnUsarRecebido');
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira ?? null, null);
    assert.equal(t.conferencias.at(-1).payments[0].valorCentavos, 9000);
  });
  await caso('1 valor recebido confirmado sobrevive a recarregar e segue até o banco', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Recebe Dois'); await adicionarItem(p, 'Corte', 'Bruno');
    await informarRecebido(p, 5000); await esperarConferido(p);
    await t.recarregar();
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira.fiadoCentavos, 1000, 'sem mudança, nada é pedido de novo');
    await removerItem(p, 0); await adicionarItem(p, 'Pomada'); await adicionarItem(p, 'Corte', 'Bruno');
    await t.barrada(/Confirme o valor recebido/);
    await informarRecebido(p, 7000);
    await fecharComanda(p);
    const venda = (await db('comandos')).find(c => c.cliente_id === pessoa['Recebe Dois']);
    assert.equal(venda.total_recebido_centavos ?? venda.total_centavos, 9000);
    assert.deepEqual((await db('caixa_movimentos')).filter(m => m.comando_id === venda.id).map(m => [m.forma_code, m.valor_centavos]), [['credito', 7000], ['carteira_fiado', 2000]], 'o fiado fica marcado à parte do que entrou');
    assert.deepEqual((await db('comando_pagamentos')).filter(m => m.comando_id === venda.id && m.forma_code === 'credito').map(m => m.valor_centavos), [7000]);
  });
  await caso('1 valor recebido de um cliente não vira total cheio de outro', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Recebe Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await informarRecebido(p, 5000); await esperarConferido(p);
    await escolherCliente(p, 'Dia Nenhum');
    await t.barrada(/Confirme o valor recebido/);
  });

  await caso('1 valor igual ao total também vale só para aquele total', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Recebe Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await informarRecebido(p, 6000); await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira ?? null, null);
    await adicionarItem(p, 'Pomada');
    await t.barrada(/Confirme o valor recebido/);
    await t.recarregar();
    await t.barrada(/Confirme o valor recebido/);
    // Voltar para o total é dizer que não há valor informado: daí em diante acompanha a comanda.
    await informarRecebido(p, 5000); await esperarConferido(p);
    await p.click('#btnValorRecebido'); await p.click('#btnRecebidoExato');
    await esperarConferido(p);
    await removerItem(p, 1); await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).payments[0].valorCentavos, 6000);
  });
  await caso('1 recarregar no meio da digitação não guarda o que não foi confirmado', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Recebe Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await informarRecebido(p, 5000); await esperarConferido(p);
    for (const tecla of ['Backspace', '4']) {
      await p.click('#btnValorRecebido'); await p.keyboard.press(tecla);
      await p.waitForTimeout(400);
      await t.recarregar(); await esperarConferido(p);
      assert.equal(t.conferencias.at(-1).carteira?.fiadoCentavos, 1000, 'vale o que foi confirmado: R$ 50');
    }
  });
  await caso('1 campo apagado não vira valor', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Recebe Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await esperarConferido(p);
    await p.click('#btnValorRecebido'); await p.keyboard.press('Backspace');
    assert.equal(await p.isDisabled('#btnUsarRecebido'), true, 'mostra R$ 0,00 e ofereceria usar R$ 60,00');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('#dlgRecebido[open]').count(), 1);
    // Apagado dígito a dígito: tudo fiado é escolha de quem toca no botão, não de um Enter.
    await p.keyboard.press('End'); for (let i = 0; i < 6; i++) await p.keyboard.press('Backspace');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('#dlgRecebido[open]').count(), 1);
    await p.keyboard.type('5000'); await p.click('#btnUsarRecebido');
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira.fiadoCentavos, 1000);
  });
  await caso('1 total que muda com a janela aberta', async (p, t) => {
    await t.abrir();
    await p.route('**/api/assinaturas/cobertura*', async r => { await new Promise(x => setTimeout(x, 900)); await r.continue(); });
    await adicionarItem(p, 'Corte', 'Bruno'); await adicionarItem(p, 'Pomada');
    await escolherCliente(p, 'Plano Um');
    await p.click('#btnValorRecebido');
    await p.waitForFunction(() => /30,00/.test(document.getElementById('coSaldoResidual').textContent));
    await p.waitForFunction(() => /30,00/.test(document.getElementById('coValorRecebido').value));
    await p.click('#btnUsarRecebido');
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).payments[0].valorCentavos, 3000);
  });
  await caso('1 crédito maior que o total dá para desfazer', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Cliente Teste'); await adicionarItem(p, 'Corte', 'Bruno'); await adicionarItem(p, 'Pomada');
    await p.click('#btnLinhaContaUsar'); await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira.resgateCentavos, 4500);
    await removerItem(p, 0);
    await t.barrada(/crédito/);
    await p.click('#btnLinhaContaUsar');
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira ?? null, null);
  });

  await caso('1 cliente sem limite de fiado: a tela diz e não promete fiado', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Sem Limite'); await adicionarItem(p, 'Corte', 'Bruno'); await esperarConferido(p);
    await p.click('#btnValorRecebido'); await p.fill('#coValorRecebido', '5000');
    await p.waitForFunction(() => /não tem limite de fiado/.test(document.getElementById('coDeltaErro').textContent));
    assert.equal(await p.isDisabled('#btnUsarRecebido'), true);
    assert.doesNotMatch(await p.innerText('#dlgRecebido'), /vira fiado/);
    await p.keyboard.press('Escape');
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).payments[0].valorCentavos, 6000, 'desistir volta ao que valia');
    // Quem tem limite e já usou tudo é outro caso, e a tela diz qual.
    await escolherCliente(p, 'Limite Usado');
    await p.waitForFunction(() => /Deve R\$\s150,00/.test(document.getElementById('btnLinhaConta').textContent));
    await p.click('#btnValorRecebido'); await p.fill('#coValorRecebido', '5000');
    await p.waitForFunction(() => /limite de fiado deste cliente já foi usado/.test(document.getElementById('coDeltaErro').textContent));
    assert.equal(await p.isDisabled('#btnUsarRecebido'), true);
    await p.keyboard.press('Escape');
    // Sem cliente ou com outro cliente, o que faltar também não é prometido como fiado.
    await escolherCliente(p, 'Recebe Um'); await informarRecebido(p, 5000); await esperarConferido(p);
    await escolherCliente(p, 'Sem Limite');
    await t.barrada(/Confirme o valor recebido/);
  });

  // A versão anterior guardava assim: o item da agenda na lista e outro serviço no campo, sem decidir.
  const legado = async (p, t, qual, servico = sobrancelha, quem = null) => {
    await p.click('#navCheckout');
    await p.click(`[data-comandas-checkout="${legados[qual].id}"]`);
    await itemN(p, 0).waitFor();
    await p.evaluate(async ([id, pessoaDoCampo]) => {
      const { state } = await import('/js/state.js');
      const { onCheckoutFieldChanged } = await import('/js/ui/checkout.js');
      state.fuzzyServico.setValue(id);
      if (pessoaDoCampo) state.fuzzyProfissional.setValue(pessoaDoCampo);
      onCheckoutFieldChanged('servico');
    }, [servico, quem]);
    await p.waitForTimeout(400);
    await t.recarregar();
    assert.equal(await t.itens(), 1, 'o serviço em dúvida não entra sozinho');
    await t.barrada(servico === luzes ? /Luzes/ : /Sobrancelha/);
    await t.recarregar();
    assert.equal(await t.itens(), 1, 'recarregar de novo também não soma');
  };
  await caso('2 escolha pendente: trocar', async (p, t) => {
    await legado(p, t, 'Trocar');
    await p.click('#btnFalta'); assert.match(await p.innerText('[data-escolha="trocar"]'), /65,00/);
    await p.click('[data-escolha="trocar"]');
    await esperarConferido(p);
    assert.deepEqual(t.conferencias.at(-1).itens.map(i => i.servicoId), [sobrancelha]);
  });
  await caso('2 escolha pendente: somar', async (p, t) => {
    await legado(p, t, 'Somar');
    await p.click('#btnFalta'); await p.click('[data-escolha="somar"]');
    if (await p.locator('#dlgColaborador[open]').count()) await escolherPessoa(p, 'Bruno');
    await esperarConferido(p);
    assert.deepEqual(t.conferencias.at(-1).itens.map(i => i.servicoId), [corte.id, sobrancelha]);
  });
  await caso('2 escolha pendente: deixar como estava', async (p, t) => {
    await legado(p, t, 'Deixar');
    await p.click('#btnFalta'); await p.click('[data-escolha="deixar"]');
    await esperarConferido(p);
    assert.deepEqual(t.conferencias.at(-1).itens.map(i => i.servicoId), [corte.id]);
  });
  await caso('2 escolha pendente: deixar de fora leva junto quem faria', async (p, t) => {
    await legado(p, t, 'Ana', luzes, ana.id);
    await p.click('#btnFalta'); await p.click('[data-escolha="deixar"]');
    await esperarConferido(p);
    assert.deepEqual(t.conferencias.at(-1).itens.map(i => i.profissionalId), [bruno.id]);
  });
  await caso('2 escolha pendente: remover o item da agenda não soma o outro', async (p, t) => {
    await legado(p, t, 'Remover');
    await removerItem(p, 0); await adicionarItem(p, 'Pomada');
    await p.waitForFunction(() => /30,00/.test(document.getElementById('coTotalVivo').textContent));
    await t.barrada(/Sobrancelha/);
    await t.recarregar();
    assert.equal(await t.itens(), 1);
    await t.barrada(/Sobrancelha/);
  });

  const fora = '#coHorariosFora', incluir = '#coHorariosFora [data-incluir-horario]';
  const cobrar = async (p, ag) => {
    await p.waitForSelector('#appRoot:not(.hidden)'); await p.click('#navCheckout');
    await p.locator(`[data-comandas-checkout="${ag.id}"]`).first().click();
    await itemN(p, 0).waitFor();
  };
  await caso('3 horários do dia seguem o cliente', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Dia Um');
    assert.match(await p.innerText(fora), /20:00[\s\S]*20:15/);
    await adicionarItem(p, 'Pomada');
    await escolherCliente(p, 'Dia Dois');
    const horas = await p.innerText(fora);
    assert.doesNotMatch(horas, /20:/, 'horário do cliente anterior');
    assert.match(horas, /21:00[\s\S]*21:15/);
    await escolherCliente(p, 'Dia Nenhum');
    assert.equal(await p.isVisible(fora), false);
    assert.equal(await t.itens(), 1);
  });

  await caso('3 voltar ao primeiro cliente e incluir os horários não dobra os serviços', async (p, t) => {
    const incluirOsDois = async () => { for (const falta of [1, 0]) { await p.locator(incluir).first().click(); assert.equal(await p.locator(incluir).count(), falta); } };
    await t.abrir();
    await escolherCliente(p, 'Volta Um'); await incluirOsDois();
    assert.equal(await t.itens(), 2);
    await escolherCliente(p, 'Dia Nenhum'); await escolherCliente(p, 'Volta Um'); await incluirOsDois();
    assert.equal(await t.itens(), 2, 'o item que ficou volta a ser o do horário');
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).payments[0].valorCentavos, 12000);
    assert.equal(t.conferencias.at(-1).agendamentoIds.length, 2);
    // Remover tira o item e devolve só o horário dele.
    await removerItem(p, 0);
    assert.equal(await t.itens(), 1);
    assert.match(await p.innerText(fora), /22:00/); assert.doesNotMatch(await p.innerText(fora), /22:15/);
  });
  await caso('3 serviço lançado à mão antes do cliente não é cobrado duas vezes ao incluir o horário', async (p, t) => {
    await t.abrir();
    await adicionarItem(p, 'Corte', 'Bruno'); await escolherCliente(p, 'Hora Só');
    await p.click(incluir);
    assert.equal(await t.itens(), 1, 'o item que já estava é o do horário');
    assert.match(await t.texto('#coVinculo'), /18:50/);
    await esperarConferido(p);
    assert.deepEqual([t.conferencias.at(-1).payments[0].valorCentavos, Boolean(t.conferencias.at(-1).agendamentoId)], [6000, true]);
    // Quem fez mesmo dois lança o outro, que não tem horário.
    await adicionarItem(p, 'Corte', 'Bruno');
    assert.equal(await t.itens(), 2);
    assert.match(await itemN(p, 0).innerText(), /18:50/); assert.doesNotMatch(await itemN(p, 1).innerText(), /18:/);
    await removerItem(p, 1);
    assert.equal(await p.isVisible(fora), false, 'tirar o que não tem horário não solta o horário');
    await removerItem(p, 0);
    assert.match(await p.innerText(fora), /18:50/);
  });
  await caso('3 serviço ou pessoa diferente soma, e dois horários iguais não dividem o mesmo item', async (p, t) => {
    await t.abrir();
    await adicionarItem(p, 'Corte', 'Ana'); await escolherCliente(p, 'Volta Um');
    await p.locator(incluir).first().click();
    assert.equal(await t.itens(), 2, 'a Ana não é o Bruno');
    await p.locator(incluir).first().click();
    assert.equal(await t.itens(), 3);
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).agendamentoIds.length, 2);
  });
  await caso('3 horário que já está nos itens não se repete', async (p, t) => {
    await cobrar(p, duplaUm[0]);
    assert.equal(await t.itens(), 2);
    assert.equal(await p.getByText('Horários deste cliente').count(), 0);
    assert.equal(await p.isVisible(fora), false);
    assert.doesNotMatch(await p.innerText('#coItensLista'), /18:/, 'pessoas diferentes já distinguem os itens');
    await esperarConferido(p);
    // O principal sai: o outro assume, e recarregar mantém a escolha.
    await removerItem(p, 0);
    for (const vez of ['removido', 'recarregado']) {
      if (vez === 'recarregado') await t.recarregar();
      assert.match(await p.innerText(fora), /18:00[\s\S]*Bruno/, vez); assert.doesNotMatch(await p.innerText(fora), /18:20/, vez);
      assert.match(await t.texto('#coVinculo'), /18:20/, vez);
      await esperarConferido(p);
      assert.equal(t.conferencias.at(-1).agendamentoId, duplaUm[1].id, vez);
      assert.equal(t.conferencias.at(-1).agendamentoIds, undefined, vez);
    }
    await p.click(incluir);
    assert.equal(await p.isVisible(fora), false);
    await esperarConferido(p);
    assert.deepEqual([...t.conferencias.at(-1).agendamentoIds].sort(), duplaUm.map(a => a.id).sort());
    // O secundário sai: o principal continua.
    const daAna = await itemN(p, 0).innerText().then(x => (/Ana/.test(x) ? 0 : 1));
    await removerItem(p, daAna);
    await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).agendamentoId, duplaUm[0].id);
    // Sem nenhum item, os dois voltam a ser oferecidos e nada fica ligado à agenda.
    await removerItem(p, 0);
    assert.equal(await p.locator(incluir).count(), 2);
    assert.equal(await p.isVisible('#coVinculo'), false);
  });
  await caso('3 dois itens iguais mostram a hora', async (p) => {
    await cobrar(p, iguais[0]);
    assert.match(await itemN(p, 0).innerText(), /Bruno · 17:00/); assert.match(await itemN(p, 1).innerText(), /Bruno · 17:20/);
    await removerItem(p, 1);
    assert.doesNotMatch(await p.innerText('#coItensLista'), /17:/, 'sozinho, não precisa da hora');
    assert.match(await p.innerText(fora), /17:20/);
  });
  await caso('3 fechar conclui só o horário que ficou na comanda', async (p) => {
    await cobrar(p, duplaFecha[0]);
    await removerItem(p, 0); await fecharComanda(p);
    const situacao = Object.fromEntries((await db('agendamentos')).map(a => [a.id, a.status]));
    assert.deepEqual(duplaFecha.map(a => situacao[a.id]), ['agendado', 'concluido']);
  });
  await caso('3 comanda sem horário oferece o único horário aberto do cliente', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Hora Só');
    assert.match(await p.innerText(fora), /Horário aberto hoje, fora desta comanda[\s\S]*18:50/);
    await escolherCliente(p, 'Hora Fecha'); await adicionarItem(p, 'Pomada');
    assert.match(await t.texto('#coTileClienteInfo'), /Sem horário na comanda/);
    await p.click(incluir);
    assert.match(await t.texto('#coVinculo'), /18:40/);
    await fecharComanda(p);
    assert.equal((await db('agendamentos')).find(a => a.id === horaFecha.id).status, 'concluido');
  });

  await caso('4 atalho mostra o preço de quem vai fazer', async (p, t) => {
    await p.route('**/api/checkout/mais-vendidos', r => r.fulfill({ json: { ok: true, data: { servicos: [sobrancelha], produtos: [] } } }));
    await t.abrir();
    await escolherCliente(p, 'Volta Um');
    const atalho = p.locator('#coAtalhosLista [data-atalho]').filter({ hasText: 'Sobrancelha' });
    await atalho.waitFor();
    assert.match(await atalho.innerText(), /A confirmar/);
    await atalho.focus();
    await p.evaluate(() => document.querySelector('#coHorariosFora [data-incluir-horario]').click()); // os atalhos se redesenham sem perder o foco
    assert.equal(await p.evaluate(() => document.activeElement.dataset.atalho), 'servico');
    assert.match(await atalho.innerText(), /65,00/);
    await removerItem(p, 0);
    assert.match(await atalho.innerText(), /A confirmar/);
  });

  await caso('4 preço de quem fez', async (p, t) => {
    await t.abrir();
    await p.click('#btnOutroItem'); await buscarEm(p, '#coBuscaItem', 'Sobrancelha');
    await p.waitForSelector('#dlgColaborador[open]'); await p.keyboard.press('Escape');
    assert.match(await itemN(p, 0).innerText(), /A confirmar/);
    assert.equal(await t.texto('#coTotalVivo'), 'A confirmar');
    await p.click('#btnFalta'); await escolherPessoa(p, 'Bruno');
    assert.match(await itemN(p, 0).innerText(), /65,00/);
    // O próximo item é da Ana: a janela de troca do item do Bruno segue com o preço do Bruno.
    await adicionarItem(p, 'Luzes', 'Ana');
    await itemN(p, 0).click(); await p.click('#btnTrocarServico'); await p.fill('#coBuscaItem', 'Sobrancelha');
    assert.match(await p.innerText('#coBuscaItem-options'), /65,00/);
    // Serviço que o Bruno não faz: a tela pergunta, em vez de passar para a Ana.
    await buscarEm(p, '#coBuscaItem', 'Luzes');
    await p.waitForSelector('#dlgColaborador[open]');
    await p.keyboard.press('Escape');
    assert.match(await itemN(p, 0).innerText(), /Falta quem fez/);
  });

  await caso('5 escolher a mesma pessoa não derruba o plano', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Plano Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await p.waitForFunction(() => /coberto/.test(document.getElementById('coItensLista').textContent));
    await esperarConferido(p);
    await itemN(p, 0).click();
    await p.locator('#coItemCorpo [data-colaborador]').filter({ hasText: 'Bruno' }).click();
    await p.click('#coItemCorpo [data-co-fechar]');
    assert.match(await itemN(p, 0).innerText(), /coberto/);
    await esperarConferido(p);
    assert.match(await t.texto('#btnFechar'), /Fechar pelo plano/);
  });

  await caso('6 somar e desistir não trava o serviço da agenda', async (p, t) => {
    await p.click('#navCheckout');
    await p.click(`[data-comandas-checkout="${daAgenda.id}"]`);
    await esperarConferido(p);
    await adicionarItem(p, 'Luzes', 'Ana'); await esperarConferido(p);
    await removerItem(p, 1);
    await esperarConferido(p);
    assert.deepEqual(t.conferencias.at(-1).itens.map(i => i.profissionalId), [bruno.id]);
  });

  await caso('5 dispensa do plano fica com quem dispensou', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Plano Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await p.waitForFunction(() => /coberto/.test(document.getElementById('coItensLista').textContent));
    await itemN(p, 0).click(); await p.click('#coItemCorpo [data-sem-plano]');
    await p.waitForFunction(() => /60,00/.test(document.getElementById('coTotalVivo').textContent));
    await escolherCliente(p, 'Plano Dois');
    await p.waitForFunction(() => /coberto/.test(document.getElementById('coItensLista').textContent));
    await esperarConferido(p);
    assert.equal(await t.itens(), 1);
    assert.match(await t.texto('#btnFechar'), /Fechar pelo plano/);
    await fecharComanda(p);
    const venda = (await db('comandos')).find(c => c.cliente_id === pessoa['Plano Dois']);
    assert.deepEqual((await db('caixa_movimentos')).filter(m => m.comando_id === venda.id), []);
  });

  // 7) Dinheiro informado e, depois, nada a receber: só fecha quando alguém diz o que houve com ele.
  const doCliente = async nome => {
    const venda = (await db('comandos')).find(c => c.cliente_id === pessoa[nome]);
    return { venda, caixa: (await db('caixa_movimentos')).filter(m => m.comando_id === venda.id), entradas: (await db('caixa_recebimentos_carteira')).filter(m => m.comando_id === venda.id || m.order_id === venda.id || m.cliente_id === pessoa[nome]) };
  };
  await caso('7 o plano zera a conta depois do valor informado', async (p, t) => {
    let semPlano = true; // a consulta do plano falha primeiro e responde depois: a comanda é a mesma
    await p.route('**/api/assinaturas/cobertura*', r => (semPlano ? r.fulfill({ status: 503, json: { ok: false, error: { message: 'fora' } } }) : r.continue()));
    await t.abrir();
    await escolherCliente(p, 'Zera Plano'); await adicionarItem(p, 'Corte', 'Bruno');
    await informarRecebido(p, 5000);
    semPlano = false;
    await p.waitForFunction(() => { const b = document.getElementById('btnSimular'); if (!b.disabled) b.click(); return /coberto/.test(document.getElementById('coItensLista').textContent); });
    await t.barrada(/Confirme o valor recebido/);
    await t.recarregar();
    await t.barrada(/Confirme o valor recebido/);
    // Abrir e sair, ou um Enter, não responde.
    await p.click('#btnFalta'); await p.keyboard.press('Enter');
    assert.equal(await p.locator('#dlgRecebido[open]').count(), 1);
    assert.match(await t.texto('#btnRecebidoAntes'), /50,00/);
    await p.keyboard.press('Escape');
    await t.barrada(/Confirme o valor recebido/);
    await p.click('#btnFalta'); assert.equal(await t.texto('#btnUsarRecebido'), 'Não entrou nada'); await p.click('#btnUsarRecebido');
    await esperarConferido(p);
    assert.match(await t.texto('#btnFechar'), /Fechar pelo plano/);
    await fecharComanda(p);
    const { caixa, entradas } = await doCliente('Zera Plano');
    assert.deepEqual([caixa, entradas], [[], []]);
  });
  await caso('7 a troca do serviço zera a conta e o que entrou vira crédito', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Zera Troca'); await adicionarItem(p, 'Sobrancelha', 'Bruno');
    await informarRecebido(p, 5000); await esperarConferido(p);
    await itemN(p, 0).click(); await p.click('#btnTrocarServico'); await buscarEm(p, '#coBuscaItem', 'Corte');
    await p.waitForFunction(() => /coberto/.test(document.getElementById('coItensLista').textContent));
    await t.barrada(/Confirme o valor recebido/);
    await t.recarregar();
    await t.barrada(/Confirme o valor recebido/);
    await p.click('#btnFalta'); await p.click('#btnRecebidoAntes');
    assert.match(await t.texto('#coDeltaPreview'), /Sobram R\$\s50,00: vira crédito/);
    assert.match(await t.texto('#btnUsarRecebido'), /Usar R\$\s50,00/); await p.click('#btnUsarRecebido');
    await esperarConferido(p);
    assert.deepEqual([t.conferencias.at(-1).payments, t.conferencias.at(-1).carteira.trocoCentavos], [[], 5000]);
    assert.match(await t.texto('#btnFechar'), /Fechar R\$\s50,00 no crédito/);
    await fecharComanda(p);
    const { caixa, entradas } = await doCliente('Zera Troca');
    assert.deepEqual([caixa.length, entradas.map(m => Number(m.valor_centavos ?? m.amount_cents))], [0, [5000]]);
  });
  await caso('7 o crédito do cliente zera a conta depois do valor informado', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Cliente Teste'); await adicionarItem(p, 'Pomada');
    await informarRecebido(p, 4000); await esperarConferido(p);
    await p.click('#btnLinhaContaUsar');
    await p.waitForFunction(() => /Crédito usado/.test(document.getElementById('btnLinhaConta').textContent));
    await t.barrada(/Confirme o valor recebido/);
    await t.recarregar(); // o uso do crédito não fica guardado
    await t.barrada(/Confirme o valor recebido/);
    await p.click('#btnLinhaContaUsar');
    await t.barrada(/Confirme o valor recebido/);
    await p.click('#btnFalta'); await p.click('#btnRecebidoAntes'); await p.click('#btnUsarRecebido');
    await esperarConferido(p);
    const { resgateCentavos, trocoCentavos } = t.conferencias.at(-1).carteira;
    assert.deepEqual([resgateCentavos, trocoCentavos], [3000, 4000]);
  });
  await caso('7 quem nunca informou valor não vê pergunta', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Zera Nunca'); await adicionarItem(p, 'Sobrancelha', 'Bruno'); await esperarConferido(p);
    await itemN(p, 0).click(); await p.click('#btnTrocarServico'); await buscarEm(p, '#coBuscaItem', 'Corte');
    await p.waitForFunction(() => /coberto/.test(document.getElementById('coItensLista').textContent));
    await esperarConferido(p);
    assert.match(await t.texto('#btnFechar'), /Fechar pelo plano/);
    await t.recarregar(); await esperarConferido(p);
    // Com crédito usado, idem; recarregar perde o crédito, e a tela diz isso sem perguntar quanto entrou.
    await removerItem(p, 0); await adicionarItem(p, 'Pomada');
    await escolherCliente(p, 'Cliente Teste'); await esperarConferido(p);
    await p.click('#btnLinhaContaUsar'); await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira.resgateCentavos, 3000);
    await t.recarregar(); await esperarConferido(p);
    assert.equal(t.conferencias.at(-1).carteira ?? null, null);
    assert.match(await t.texto('#coRascunhoAviso'), /uso da carteira/);
    assert.doesNotMatch(await t.texto('#coRascunhoAviso'), /valor recebido/);
  });
  await caso('7 tirar o único item não apaga o valor informado', async (p, t) => {
    await t.abrir();
    await adicionarItem(p, 'Corte', 'Bruno'); await informarRecebido(p, 6000); await esperarConferido(p);
    await removerItem(p, 0);
    assert.match(await t.texto('#coTelaAviso'), /60,00/);
    await t.recarregar();
    assert.match(await t.texto('#coTelaAviso'), /60,00/);
    await adicionarItem(p, 'Pomada');
    await t.barrada(/Confirme o valor recebido/);
  });
  await caso('7 pagamento dividido e conta zerada: o crédito entra em uma forma só', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Zera Nunca'); await adicionarItem(p, 'Sobrancelha', 'Bruno');
    await p.click('#coTilePagamento'); await p.click('#splitToggle');
    await p.selectOption('[data-split-idx="0"].split-row-form', 'credito'); await p.fill('.split-row-input[data-split-idx="0"]', '3000');
    await p.selectOption('[data-split-idx="1"].split-row-form', 'dinheiro'); await p.click('#splitRowsContainer [data-co-fechar]');
    await informarRecebido(p, 6500); await esperarConferido(p);
    await itemN(p, 0).click(); await p.click('#btnTrocarServico'); await buscarEm(p, '#coBuscaItem', 'Corte');
    await p.waitForFunction(() => /coberto/.test(document.getElementById('coItensLista').textContent));
    await t.barrada(/Confirme o valor recebido/);
    await p.click('#btnFalta'); await p.click('#btnRecebidoAntes'); await p.click('#btnUsarRecebido');
    await t.barrada(/Escolha uma forma só/);
    assert.notEqual(await t.texto('#coTotalMeta'), 'Coberto pelo plano');
    await p.click('#btnFalta'); assert.match(await t.texto('#splitDica'), /uma forma só/);
    await p.click('#splitToggle'); await p.click('#coFormaChips [data-forma-chip="dinheiro"]');
    await esperarConferido(p);
    assert.deepEqual([t.conferencias.at(-1).payments, t.conferencias.at(-1).carteira.trocoCentavos, t.conferencias.at(-1).carteira.trocoFormaCode], [[], 6500, 'dinheiro']);
    assert.match(await t.texto('#btnFechar'), /Fechar R\$\s65,00 em dinheiro/);
  });
  await caso('7 perder a permissão no meio não transforma o valor informado no total', async (p, t) => {
    await t.abrir();
    await escolherCliente(p, 'Recebe Um'); await adicionarItem(p, 'Corte', 'Bruno');
    await informarRecebido(p, 5000); await esperarConferido(p);
    await conceder(API, 'recepcao', []);
    try {
      await t.recarregar();
      await t.barrada(/Confirme o valor recebido/);
      await p.click('#btnFalta');
      assert.match(await p.innerText('#dlgRecebido'), /50,00/);
      assert.equal(await p.isVisible('#coValorRecebido'), false);
      assert.match(await t.texto('#btnUsarRecebido'), /Entrou o total: R\$\s60,00/); await p.click('#btnUsarRecebido');
      await esperarConferido(p);
      assert.equal(t.conferencias.at(-1).payments[0].valorCentavos, 6000);
      // O total que entrou também vale só para aquele total, e recarregar não apaga a resposta.
      await t.recarregar(); await esperarConferido(p);
      await adicionarItem(p, 'Pomada');
      await t.barrada(/Confirme o valor recebido/);
      await p.click('#btnFalta'); assert.match(await p.innerText('#dlgRecebido'), /60,00[\s\S]*90,00/);
    } finally { await conceder(API, 'recepcao', ['comanda:carteira']); }
  });

  await navegador.close();
  assert.deepEqual(falhas, []);
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
