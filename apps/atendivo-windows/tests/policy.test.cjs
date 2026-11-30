'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {isProfessionalGroup, makeSnapshot} = require('../policy.cjs');

const valid = {id: 'a'.repeat(32), name: 'VCD + Cliente Alfa', kind: 'group', category: 'work', last: 10};

test('somente grupos VCD + entram na janela profissional', () => {
  assert.equal(isProfessionalGroup(valid), true);
  assert.equal(isProfessionalGroup({...valid, name: 'Família'}), false);
  assert.equal(isProfessionalGroup({...valid, kind: 'direct'}), false);
  assert.equal(isProfessionalGroup({...valid, id: '123'}), false);
});

test('snapshot tira conversas pessoais e casos de chats fora do escopo', () => {
  const personal = {...valid, id: 'b'.repeat(32), name: 'Família', kind: 'group'};
  const direct = {...valid, id: 'c'.repeat(32), name: 'Cliente no privado', kind: 'direct'};
  const state = {
    chats: [valid, personal, direct],
    items: [
      {id: 'd'.repeat(32), chat: valid.id, type: 'reply'},
      {id: 'e'.repeat(32), chat: personal.id, type: 'reply'},
      {id: 'f'.repeat(32), chat: direct.id, type: 'reply'}
    ],
    monitoring: {enabled: true}, connection: {state: 'online'}, period: 180000
  };
  const result = makeSnapshot(state, {connection: state.connection, qrState: 'idle', qrImage: 'data:image/png;base64,x', now: 100});
  assert.deepEqual(result.chats.map(chat => chat.id), [valid.id]);
  assert.deepEqual(result.items.map(item => item.id), ['d'.repeat(32)]);
  assert.equal(result.items[0].cliente, 'VCD + Cliente Alfa');
  assert.equal(result.agent.ai, 'off');
  assert.equal(result.agent.qrImage, 'data:image/png;base64,x');
});

test('shell do instalador mantém o bridge em processo isolado e sem navegação externa', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.cjs'), 'utf8');
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.match(main, /contextIsolation: true/);
  assert.match(main, /nodeIntegration: false/);
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{action: 'deny'\}\)\)/);
  assert.match(main, /ATENDIVO_PROFILE: 'windows-local'/);
  assert.equal(packageJson.build.nsis.runAfterFinish, true);
  assert.equal(packageJson.build.nsis.perMachine, false);
});
