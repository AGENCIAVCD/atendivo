'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

test('interface empacotada inclui QR, Radar e Conversas na mesma janela', () => {
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  assert.match(html, /id="qr-image"/);
  assert.match(html, /id="radar-view"/);
  assert.match(html, /id="conversations-view"/);
  assert.match(html, /QR no Radar/);
  assert.doesNotMatch(html, /https?:\/\//);
});

test('nenhum controle do cliente envia mensagens ou abre WhatsApp externo', () => {
  const main = fs.readFileSync(path.join(root, 'main.cjs'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  assert.doesNotMatch(main, /shell\.openExternal|openExternal\(/);
  assert.doesNotMatch(main, /\/api\/send|notifySelf|sendMessage/);
  assert.match(main, /\/api\/pair/);
  assert.match(html, /sem enviar mensagens/);
});

test('avisos nativos e retirada em lote ficam na janela, com prévia e confirmação explícita', () => {
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'main.cjs'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'preload.cjs'), 'utf8');
  const ui = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
  for (const id of ['alerts-button','staff-removal-dialog','staff-removal-phone','staff-removal-review','staff-removal-groups','staff-removal-last4','staff-removal-explicit-confirm','staff-removal-execute','staff-removal-results']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /Prévia sem alterações/);
  assert.match(html, /Nenhuma mensagem será enviada/);
  assert.match(main, /\/api\/alerts/);
  assert.match(main, /new Notification/);
  assert.match(main, /app:group-removal-preview/);
  assert.match(main, /app:group-removal-execute/);
  assert.match(preload, /groupRemovalPreview/);
  assert.match(preload, /groupRemovalExecute/);
  assert.match(preload, /groupRemovalStatus/);
  assert.match(ui, /last4 !== removalPreview\.phoneLast4/);
  assert.match(ui, /staff-removal-explicit-confirm/);
  assert.match(ui, /data\.state === 'running'/);
  assert.doesNotMatch(main, /sendMessage|notifySelf|\/api\/send/u);
});
