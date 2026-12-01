'use strict';

function createAlertMonitor({notify = () => {}, now = Date.now, outageAfterMs = 60000} = {}) {
  let previousIds = null;
  let lastConnection = '';
  let disconnectedAt = 0;
  let outageNotified = false;

  function update({alertIds = [], items = [], connectionState = 'idle', serviceUp = true, enabled = true} = {}) {
    const events = [];
    const current = new Set(alertIds.filter(id => /^[a-f0-9]{32}$/u.test(String(id))));
    const byId = new Map(items.map(item => [item.id, item]));
    if (previousIds !== null) {
      for (const id of current) {
        if (previousIds.has(id)) continue;
        const item = byId.get(id) || {};
        events.push({kind: 'pending', id, title: 'Atendivo · Agir agora', body: [item.cliente, item.type === 'promise' ? 'Compromisso para revisar' : item.type === 'blocker' ? 'Bloqueio operacional para revisar' : 'Cliente aguardando resposta'].filter(Boolean).join(' — ')});
      }
    }
    previousIds = current;

    if (serviceUp && connectionState === 'online') {
      disconnectedAt = 0;
      outageNotified = false;
    } else {
      if ((lastConnection === 'online' && connectionState !== 'online') || (!serviceUp && !disconnectedAt)) disconnectedAt = now();
      if (disconnectedAt && !outageNotified && now() - disconnectedAt >= outageAfterMs) {
        events.push({kind: 'outage', title: 'Atendivo · Leitura interrompida', body: 'Novas conversas não estão sendo verificadas. Abra o Atendivo e confira a conexão.'});
        outageNotified = true;
      }
    }
    lastConnection = serviceUp ? connectionState : 'error';
    if (enabled) for (const event of events) notify(event);
    return events;
  }

  return {update};
}

module.exports = {createAlertMonitor};
