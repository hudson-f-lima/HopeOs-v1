import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  adicionarNaAgenda, prefereGoogleAgenda, urlAgendar, whatsappDeContato
} from '../apps/client/js/calendario-cliente.js';

const loc = href => { const u = new URL(href); return { href: u.href, search: u.search, hostname: u.hostname }; };

test('agenda unificada escolhe Google Agenda no Android e .ics em iPhone/Mac/Windows', () => {
  assert.equal(prefereGoogleAgenda('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), true);
  assert.equal(prefereGoogleAgenda('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)'), false);
  assert.equal(prefereGoogleAgenda('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), false);
  assert.equal(prefereGoogleAgenda('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), false);

  const cal = {
    inicioIso: '2026-12-10T14:00:00.000Z',
    fimIso: '2026-12-10T14:45:00.000Z',
    titulo: 'Corte + Barba — Salão Alfa',
    local: 'Rua A, 1'
  };
  const abertos = [];
  const modoAndroid = adicionarNaAgenda(cal, 'https://example.test/meu-horario.html#t=' + 'a'.repeat(43), {
    ua: 'Mozilla/5.0 (Linux; Android 14; SM-S921B)',
    abrir: url => abertos.push(url)
  });
  assert.equal(modoAndroid, 'google');
  assert.equal(abertos.length, 1);
  assert.match(abertos[0], /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  assert.ok(abertos[0].includes('Corte+%2B+Barba'));
});

test('urlAgendar preserva apiBase apenas em host local e recusa slug inválido', () => {
  const local = urlAgendar('salao-alfa', loc('http://127.0.0.1:5599/meu-horario.html?apiBase=http://127.0.0.1:3399/api#t=abc'));
  const uLocal = new URL(local);
  assert.equal(uLocal.pathname, '/agendar.html');
  assert.equal(uLocal.searchParams.get('s'), 'salao-alfa');
  assert.equal(uLocal.searchParams.get('apiBase'), 'http://127.0.0.1:3399/api');

  const prod = urlAgendar('salao-alfa', loc('https://hudson-f-lima.github.io/HopeOs-v1/meu-horario.html?apiBase=https://evil.test#t=abc'));
  const uProd = new URL(prod);
  assert.equal(uProd.pathname, '/HopeOs-v1/agendar.html');
  assert.equal(uProd.searchParams.get('s'), 'salao-alfa');
  assert.equal(uProd.searchParams.get('apiBase'), null);

  assert.equal(urlAgendar('../evil', loc('https://example.test/meu-horario.html')), '');
  assert.equal(urlAgendar('', loc('https://example.test/meu-horario.html')), '');
});

test('whatsappDeContato normaliza telefones brasileiros e recusa e-mail/texto inválido', () => {
  assert.equal(whatsappDeContato('(11) 98888-7777'), 'https://wa.me/5511988887777');
  assert.equal(whatsappDeContato('+55 21 97777-6666'), 'https://wa.me/5521977776666');
  assert.equal(whatsappDeContato('privacidade@salao.com.br'), null);
  assert.equal(whatsappDeContato('12345'), null);
});

test('páginas do App Cliente têm agenda unificada, menu de rodapé real e zero style inline (CSP)', () => {
  for (const rel of ['apps/client/agendar.html', 'apps/client/meu-horario.html']) {
    const html = readFileSync(rel, 'utf8');
    assert.ok(html.includes('id="navRodape"'), `${rel} sem #navRodape`);
    assert.ok(html.includes('id="navAgendar"'), `${rel} sem #navAgendar`);
    assert.ok(html.includes('id="navMeuHorario"'), `${rel} sem #navMeuHorario`);
    assert.ok(html.includes('id="navSalao"'), `${rel} sem #navSalao`);
    assert.ok(html.includes('id="dlgSalao"'), `${rel} sem #dlgSalao`);
    assert.ok(html.includes('>Adicionar à agenda</button>'), `${rel} sem botão unificado Adicionar à agenda`);
    assert.ok(html.includes('id="linkGoogle"'), `${rel} sem #linkGoogle`);
    assert.ok(html.includes('id="btnIcsAlt"'), `${rel} sem #btnIcsAlt`);
    assert.ok(!/\sstyle=/.test(html), `${rel} não pode ter style= inline (CSP)`);
  }
  const agendar = readFileSync('apps/client/agendar.html', 'utf8');
  assert.equal(agendar.indexOf('<details'), agendar.indexOf('<details class="privacidade">'), 'privacidade deve ser o primeiro <details> (RT-11)');
});
