'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createAlertMonitor} = require('../alerts.cjs');

test('não reavisa pendências antigas, avisa item novo uma vez e não envia mensagens', () => {
  let now = 1_000_000; const events = [];
  const monitor = createAlertMonitor({now: () => now, notify: event => events.push(event)});
  const old = 'a'.repeat(32), fresh = 'b'.repeat(32);
  monitor.update({alertIds:[old], connectionState:'online'});
  assert.deepEqual(events, []);
  monitor.update({alertIds:[old,fresh], items:[{id:fresh,type:'reply',cliente:'VCD + Cliente'}], connectionState:'online'});
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'pending');
  assert.match(events[0].body, /VCD \+ Cliente/);
  monitor.update({alertIds:[old,fresh], connectionState:'online'});
  assert.equal(events.length, 1);
});

test('falha de conexão gera alerta local após 60 segundos, uma vez, e zera na recuperação', () => {
  let now = 1_000_000; const events = [];
  const monitor = createAlertMonitor({now: () => now, notify: event => events.push(event)});
  monitor.update({connectionState:'online'});
  monitor.update({connectionState:'reconnecting'});
  now += 59_999; monitor.update({connectionState:'reconnecting'});
  assert.equal(events.length, 0);
  now += 1; monitor.update({connectionState:'reconnecting'});
  assert.equal(events.length, 1); assert.equal(events[0].kind, 'outage');
  now += 60_000; monitor.update({connectionState:'reconnecting'});
  assert.equal(events.length, 1);
  monitor.update({connectionState:'online'});
  monitor.update({connectionState:'reconnecting'});
  now += 60_000; monitor.update({connectionState:'reconnecting'});
  assert.equal(events.length, 2);
});

test('preferência desligada silencia avisos sem perder a linha de base', () => {
  let now = 2_000_000; const events = [];
  const monitor = createAlertMonitor({now: () => now, notify: event => events.push(event)});
  const id = 'c'.repeat(32);
  monitor.update({alertIds:[], connectionState:'online'});
  monitor.update({alertIds:[id], items:[{id,type:'reply'}], connectionState:'online', enabled:false});
  assert.deepEqual(events, []);
  monitor.update({alertIds:[id], connectionState:'online', enabled:true});
  assert.deepEqual(events, []);
});
