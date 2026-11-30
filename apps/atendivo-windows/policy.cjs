'use strict';

function isProfessionalGroup(chat) {
  return !!chat && chat.kind === 'group' && /^VCD \+ \S/u.test(String(chat.name || '')) && /^[a-f0-9]{32}$/u.test(String(chat.id || ''));
}

function makeSnapshot(state, bridge) {
  const chats = (Array.isArray(state && state.chats) ? state.chats : []).filter(isProfessionalGroup);
  const byId = new Map(chats.map(chat => [chat.id, chat]));
  const items = (Array.isArray(state && state.items) ? state.items : []).filter(item => byId.has(item.chat)).map(item => {
    const chat = byId.get(item.chat);
    return Object.assign({}, item, {cliente: chat.name});
  });
  const connection = bridge && bridge.connection || {};
  return {
    status: 'ok',
    period: Number(state && state.period) || 180000,
    lastScan: Number(state && state.lastScan) || 0,
    serverTime: Number(state && state.serverTime) || (bridge && bridge.now) || Date.now(),
    chats,
    items,
    agent: {
      enabled: !!(state && state.monitoring && state.monitoring.enabled),
      state: connection.state || (bridge && bridge.qrState) || 'idle',
      groupSync: Number(connection.groupSync) || 0,
      history: connection.history || 'pending',
      groupCount: chats.length,
      qrImage: bridge && bridge.qrImage || '',
      ai: 'off'
    }
  };
}

module.exports = {isProfessionalGroup, makeSnapshot};
