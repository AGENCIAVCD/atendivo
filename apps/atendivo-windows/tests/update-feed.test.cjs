'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {parseVersion, compareVersion, findLatestRelease, releaseFeedUrl} = require('../release-feed.cjs');

const config = {owner: 'AGENCIAVCD', repo: 'atendivo', tagPrefix: 'atendivo-v'};

test('separa tags Atendivo e compara versões sem erro de ordem decimal', () => {
  assert.equal(parseVersion('atendivo-v1.4.10', 'atendivo-v'), '1.4.10');
  assert.equal(parseVersion('v1.4.10', 'atendivo-v'), null);
  assert.equal(compareVersion('1.4.10', '1.4.9'), 1);
  assert.equal(compareVersion('1.4.9', '1.5.0'), -1);
});

test('configura o publisher GitHub para publicar exatamente a família de tags do atualizador', () => {
  const publish = require('../package.json').build.publish[0];
  assert.equal(publish.provider, 'github');
  assert.equal(publish.owner, 'AGENCIAVCD');
  assert.equal(publish.repo, 'atendivo');
  assert.equal(publish.tagNamePrefix, 'atendivo-v');
});

test('workflow publica o instalador e o mapa diferencial na mesma release estável', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  let workspace = __dirname;
  while (workspace !== path.dirname(workspace) && !fs.existsSync(path.join(workspace, '.github', 'workflows', 'atendivo-windows.yml'))) workspace = path.dirname(workspace);
  const workflow = fs.readFileSync(path.join(workspace, '.github', 'workflows', 'atendivo-windows.yml'), 'utf8');
  assert.match(workflow, /tags:\s*\n\s*- atendivo-v\*/u);
  assert.match(workflow, /Atendivo-Windows-Setup\.exe\.blockmap/u);
  assert.match(workflow, /gh release upload/u);
});

test('seleciona somente release estável Atendivo com o instalador e latest.yml', async () => {
  const releases = [
    {tag_name: 'crm-v9.0.0', assets: [{name: 'latest.yml'}, {name: 'Atendivo-Windows-Setup.exe'}]},
    {tag_name: 'atendivo-v1.2.0', prerelease: true, assets: [{name: 'latest.yml'}, {name: 'Atendivo-Windows-Setup.exe'}]},
    {tag_name: 'atendivo-v1.1.0', assets: [{name: 'latest.yml'}]},
    {tag_name: 'atendivo-v1.0.2', assets: [{name: 'latest.yml'}, {name: 'Atendivo-Windows-Setup.exe'}]},
    {tag_name: 'atendivo-v1.0.10', assets: [{name: 'latest.yml'}, {name: 'Atendivo-Windows-Setup.exe'}]}
  ];
  const result = await findLatestRelease(config, async () => ({ok: true, json: async () => releases}));
  assert.deepEqual(result, {tag: 'atendivo-v1.0.10', version: '1.0.10'});
  assert.equal(releaseFeedUrl(config, result.tag), 'https://github.com/AGENCIAVCD/atendivo/releases/download/atendivo-v1.0.10/');
});

test('rejeita feed privado/inacessível em vez de usar uma release de outro produto', async () => {
  await assert.rejects(findLatestRelease(config, async () => ({ok: false, status: 404})), /Feed GitHub indisponível/);
  const result = await findLatestRelease(config, async () => ({ok: true, json: async () => [{tag_name: 'crm-v1.0.0', assets: []}]}));
  assert.equal(result, null);
});
