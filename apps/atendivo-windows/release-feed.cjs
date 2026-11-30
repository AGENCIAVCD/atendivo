'use strict';

function parseVersion(tag, prefix) {
  if (typeof tag !== 'string' || !tag.startsWith(prefix)) return null;
  const version = tag.slice(prefix.length);
  return /^\d+\.\d+\.\d+$/u.test(version) ? version : null;
}

function compareVersion(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) - (right[i] || 0);
  }
  return 0;
}

async function findLatestRelease(config, fetcher = fetch) {
  if (!config || !/^[A-Za-z0-9_.-]+$/u.test(config.owner) || !/^[A-Za-z0-9_.-]+$/u.test(config.repo)) throw new Error('Repositório de atualização inválido.');
  const url = 'https://api.github.com/repos/' + config.owner + '/' + config.repo + '/releases?per_page=100';
  const response = await fetcher(url, {headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'Atendivo-Windows'}});
  if (!response.ok) throw new Error('Feed GitHub indisponível (' + response.status + ').');
  const releases = await response.json();
  if (!Array.isArray(releases)) throw new Error('Resposta de releases inválida.');
  const candidates = releases.filter(release => {
    const names = new Set((release.assets || []).map(asset => asset.name));
    return !release.draft && !release.prerelease && parseVersion(release.tag_name, config.tagPrefix) && names.has('latest.yml') && names.has('Atendivo-Windows-Setup.exe');
  }).sort((a, b) => compareVersion(parseVersion(b.tag_name, config.tagPrefix), parseVersion(a.tag_name, config.tagPrefix)));
  const release = candidates[0];
  return release ? {tag: release.tag_name, version: parseVersion(release.tag_name, config.tagPrefix)} : null;
}

function releaseFeedUrl(config, tag) {
  if (!parseVersion(tag, config.tagPrefix)) throw new Error('Tag de atualização fora do canal Atendivo.');
  return 'https://github.com/' + config.owner + '/' + config.repo + '/releases/download/' + encodeURIComponent(tag) + '/';
}

module.exports = {parseVersion, compareVersion, findLatestRelease, releaseFeedUrl};
