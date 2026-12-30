// E2E manual: sugestão de horários no modal. E2E_DATE=YYYY-MM-DD (use amanhã: o expediente do seed é 09–13h).
const { chromium } = require('playwright');
const novo = require('./montar-agendamento');
(async()=>{
 const b=await chromium.launch(); const p=await b.newPage({viewport:{width:390,height:844}});
 const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>{if(m.type()==='error'&&!/40[13]|Failed to load/.test(m.text()))errs.push(m.text())});
 await p.goto('http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api');
 await p.waitForSelector('#loginScreen:not(.hidden)');
 await p.fill('#loginEmail','admin@dev.local'); await p.fill('#loginSenha','dev12345'); await p.click('#btnLogin');
 await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
 await novo.abrirPeloMais(p); await novo.semCliente(p); await novo.escolherServico(p,'Corte'); await novo.escolherProfissional(p,'Ana');
 await p.click('#anQuando'); await p.fill('#agData', process.env.E2E_DATE); await p.dispatchEvent('#agData','change'); await p.waitForTimeout(1200);
 console.log('SLOTS:', (await p.textContent('#agSlots')).replace(/\s+/g,' ').trim());
 console.log('PREVIEW:', await p.textContent('#agDuracaoPreview'));
 await p.screenshot({path: require('path').join(require('os').tmpdir(), 'hopeos-modal.png')});
 const t=p.locator('.ag-slots-toggle'); if(await t.count()){await t.click(); console.log('TODOS:', (await p.textContent('.ag-slots-list')).replace(/\s+/g,' ').trim());}
 await p.click('.ag-slot.recomendado >> nth=0'); console.log('HORARIO:', await p.inputValue('#agHorario'));
 await p.screenshot({path: require('path').join(require('os').tmpdir(), 'hopeos-modal2.png')});
 await novo.agendar(p); await p.waitForTimeout(1500);
 const db=await (await fetch('http://127.0.0.1:3399/__db/agendamentos')).json();
 console.log('DB:', JSON.stringify(db.map(a=>[a.horario,a.duracao_min,a.servico_id.slice(-1)])));
 console.log('ERRS:', JSON.stringify(errs)); if (errs.length) process.exitCode = 1; // erro de console/página reprova o E2E (CI)
 await b.close();})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
