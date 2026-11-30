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
