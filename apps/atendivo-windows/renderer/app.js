'use strict';
const $ = selector => document.querySelector(selector);
let state = null;
let currentView = 'radar';
let selectedGroup = null;
let messageMarker = '';
let searchText = '';
let removalPreview = null;
let removalSelection = new Set();
let removalBusy = false;
let removalPoll = null;
const fmt = value => Number(value) > 0 ? new Intl.DateTimeFormat('pt-BR', {day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:'America/Sao_Paulo'}).format(new Date(Number(value))) : '';
const fmtTime = value => Number(value) > 0 ? new Intl.DateTimeFormat('pt-BR', {hour:'2-digit',minute:'2-digit',timeZone:'America/Sao_Paulo'}).format(new Date(Number(value))) : '';
const clean = value => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();
const make = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = String(text); return node; };
function toast(message) { $('#toast').textContent = message || ''; }
function setView(view) {
  currentView = view;
  $('#radar-view').hidden = view !== 'radar';
  $('#conversations-view').hidden = view !== 'conversations';
  $('#nav-radar').classList.toggle('active', view === 'radar');
  $('#nav-conversations').classList.toggle('active', view === 'conversations');
  $('#nav-radar').setAttribute('aria-current', view === 'radar' ? 'page' : 'false');
  $('#nav-conversations').setAttribute('aria-current', view === 'conversations' ? 'page' : 'false');
  $('#workspace-title');
  $('#topbar').hidden = view === 'conversations';
  if (view === 'conversations') renderGroups();
}
function statusCopy(agent) {
  const names = {online:'WhatsApp conectado', qr:'Escaneie o QR pelo celular', connecting:'Conectando ao WhatsApp…', reconnecting:'Reconectando automaticamente…', relink:'Conexão precisa ser refeita', mismatch:'Confirme a conta pareada', error:'Leitor local indisponível', idle:'Preparando leitor local'};
  return names[agent.state] || 'Leitura local em andamento';
}
function issueLabel(item) {
  if (item.type === 'reply') return 'Cliente sem resposta';
  if (item.type === 'promise') return Number(item.due) > 0 ? 'Entrega combinada' : 'Compromisso sem prazo';
  if (item.type === 'follow') return 'Retorno aguardado';
  return 'Conferir contexto';
}
function renderStatus() {
  const agent = state && state.agent || {};
  const online = agent.state === 'online';
  $('#connection-status').className = 'connection-pill ' + (online ? 'online' : agent.state === 'error' || agent.state === 'relink' ? 'error' : '');
  $('#connection-status').lastChild.textContent = statusCopy(agent);
  $('#status-summary').textContent = online ? 'Acompanhamento local ativo · grupos profissionais VCD +' : agent.state === 'qr' ? 'Escaneie o QR uma vez; o Atendivo retomará sozinho depois.' : statusCopy(agent);
  $('#last-scan').textContent = state && state.lastScan ? 'Última leitura ' + fmt(state.lastScan) : 'Ciclo automático de 3 minutos';
  $('#chat-count').textContent = String((state && state.chats || []).length);
  $('#alerts-button').setAttribute('aria-pressed', String(!!(state && state.alertsEnabled)));
  $('#alerts-button').title = state && state.alertsEnabled ? 'Avisos locais ativados' : 'Avisos locais desativados';
  $('#alerts-button').classList.toggle('alerts-on', !!(state && state.alertsEnabled));
  const needsQR = agent.state === 'qr' || agent.state === 'connecting' || agent.state === 'reconnecting' || agent.state === 'idle' || agent.state === 'error' || agent.state === 'relink' || agent.state === 'mismatch';
  $('#qr-area').hidden = !needsQR;
  $('#connected-state').hidden = !online;
  $('#pair-button').hidden = agent.state === 'qr' || agent.state === 'connecting' || agent.state === 'reconnecting';
  $('#pair-button').textContent = agent.state === 'online' ? 'Reconectar WhatsApp' : 'Gerar novo QR';
  $('#pairing-explainer').textContent = online ? 'Seu WhatsApp está vinculado. O Atendivo monitora os grupos VCD + neste computador, sem enviar mensagens.' : 'Escaneie o QR com seu WhatsApp para iniciar o acompanhamento local. Depois, o Atendivo retoma sozinho quando o computador ligar.';
  const image = $('#qr-image');
  const placeholder = $('#qr-placeholder');
  if (agent.qrImage && needsQR) { image.src = agent.qrImage; image.hidden = false; placeholder.hidden = true; $('#qr-caption').textContent = 'QR temporário · use o seu WhatsApp vinculado'; }
  else { image.removeAttribute('src'); image.hidden = true; placeholder.hidden = false; $('#qr-caption').textContent = agent.state === 'qr' ? 'Preparando QR seguro…' : 'Aguardando conexão local…'; }
}
function renderCases() {
  const list = $('#worklist');
  list.replaceChildren();
  const items = state && Array.isArray(state.items) ? state.items.filter(item => !item.decision || item.decision !== 'resolvido') : [];
  $('#attention-count').textContent = items.length + (items.length === 1 ? ' pendência' : ' pendências');
  if (!items.length) {
    const empty = make('div', 'empty-worklist');
    empty.append(make('b', '', '✓'));
    const copy = make('div'); copy.append(make('strong', '', state && state.chats.length ? 'Nenhuma pendência para revisar' : 'Tudo pronto para começar'), make('span', '', state && state.chats.length ? 'O Atendivo continua acompanhando os grupos da agência.' : 'Depois de escanear o QR, os grupos VCD + aparecerão aqui automaticamente.'));
    empty.append(copy); list.append(empty); return;
  }
  for (const item of items.slice(0, 16)) {
    const row = make('article', 'case-row');
    const symbol = make('span', 'case-symbol' + (item.type === 'promise' ? ' promise' : ''), item.type === 'reply' ? '!' : item.type === 'promise' ? '↗' : '◷');
    const copy = make('div', 'case-copy');
    copy.append(make('strong', '', clean(item.cliente || 'Grupo profissional')), make('small', '', issueLabel(item)));
    copy.append(make('span', '', clean(item.body || 'Confira o contexto recente antes de agir.')));
    if (Number(item.due) > 0) copy.append(make('small', '', 'Prazo identificado: ' + fmt(item.due)));
    const actions = make('div', 'case-actions');
    const resolve = make('button', '', 'Resolvido'); resolve.type = 'button'; resolve.addEventListener('click', async () => { try { state = await window.atendivo.resolve(item.id); render(); toast('Marcado como resolvido neste computador.'); } catch (error) { toast(error.message); } });
    const defer = make('button', '', 'Adiar 1 h'); defer.type = 'button'; defer.addEventListener('click', async () => { try { state = await window.atendivo.defer(item.id); render(); toast('Lembrete adiado por uma hora.'); } catch (error) { toast(error.message); } });
    actions.append(resolve, defer); row.append(symbol, copy, actions); list.append(row);
  }
}
function renderGroups() {
  const list = $('#group-list');
  list.replaceChildren();
  const groups = (state && Array.isArray(state.chats) ? state.chats : []).filter(group => /^VCD \+ \S/u.test(String(group.name || ''))).filter(group => String(group.name).toLocaleLowerCase('pt-BR').includes(searchText.toLocaleLowerCase('pt-BR')));
  if (!groups.some(group => group.id === selectedGroup)) { selectedGroup = groups[0] ? groups[0].id : null; messageMarker = ''; }
  if (!groups.length) {
    const empty = make('div', 'empty-state'); empty.append(make('strong', '', state && state.agent && state.agent.state === 'online' ? 'Nenhum grupo VCD + encontrado' : 'Aguardando pareamento'), make('span', '', state && state.agent && state.agent.state === 'online' ? 'Quando a lista do WhatsApp sincronizar, os grupos profissionais entram aqui.' : 'Escaneie o QR no Radar para sincronizar os grupos profissionais.')); list.append(empty);
    $('#thread-title').textContent = 'Selecione um grupo'; $('#thread-subtitle').textContent = 'Mensagens sincronizadas ficam aqui.'; renderMessages([]); return;
  }
  for (const group of groups) {
    const button = make('button', 'group-row' + (group.id === selectedGroup ? ' selected' : ''));
    button.type = 'button'; button.setAttribute('aria-pressed', String(group.id === selectedGroup));
    const avatar = make('span', 'group-avatar', '◌');
    const copy = make('span'); copy.append(make('strong', '', clean(group.name)), make('small', '', Number(group.last) > 0 ? 'Atividade ' + fmt(group.last) : 'Sincronizado localmente'));
    const time = make('time', '', fmtTime(group.last)); button.append(avatar, copy, time);
    button.addEventListener('click', () => { selectedGroup = group.id; messageMarker = ''; renderGroups(); loadMessages(true); }); list.append(button);
  }
  const selected = groups.find(group => group.id === selectedGroup);
  if (selected) { $('#thread-title').textContent = clean(selected.name); $('#thread-subtitle').textContent = 'Grupo profissional VCD + · somente leitura'; loadMessages(false); }
}
function renderMessages(messages, error) {
  const box = $('#thread-messages'); box.replaceChildren();
  if (error) { const empty = make('div', 'empty-state'); empty.append(make('strong', '', 'Mensagens indisponíveis'), make('span', '', error)); box.append(empty); return; }
  if (!messages.length) { const empty = make('div', 'empty-state'); empty.append(make('strong', '', 'Sem mensagens locais'), make('span', '', 'As mensagens aparecerão aqui depois da sincronização do grupo.')); box.append(empty); return; }
  for (const message of messages) {
    const bubble = make('article', 'message' + (message.mine ? ' mine' : ''));
    bubble.append(make('span', 'message-label', message.mine ? 'Você' : 'Grupo'), make('div', 'message-body', clean(message.body || 'Mensagem sem texto.')));
    const time = make('time', '', fmtTime(message.at)); bubble.append(time); box.append(bubble);
  }
  box.scrollTop = box.scrollHeight;
}
async function loadMessages(force) {
  if (!selectedGroup) return;
  const group = (state && state.chats || []).find(item => item.id === selectedGroup);
  const marker = selectedGroup + ':' + String(group && group.last || 0);
  if (!force && marker === messageMarker) return;
  messageMarker = marker; $('#thread-messages').replaceChildren(make('div', 'empty-state', 'Carregando mensagens locais…'));
  try { const result = await window.atendivo.getMessages(selectedGroup); renderMessages(result.messages || []); }
  catch (error) { renderMessages([], error.message); }
}
function setRemovalStatus(text) { $('#staff-removal-status').textContent = text || ''; }
function updateRemovalAction() {
  const last4 = $('#staff-removal-last4').value;
  const explicit = $('#staff-removal-explicit-confirm').checked;
  const unverified = !Number(removalPreview && removalPreview.unverified) || $('#staff-removal-unverified-confirm').checked;
  $('#staff-removal-execute').disabled = removalBusy || !removalPreview || !removalSelection.size || last4 !== removalPreview.phoneLast4 || !explicit || !unverified;
  $('#staff-removal-select-all').textContent = removalSelection.size ? 'Desmarcar todos' : 'Selecionar todos';
}
function renderRemovalPreview(data) {
  removalPreview = data;
  removalSelection = new Set((data.groups || []).map(group => group.id));
  $('#staff-removal-review').hidden = false;
  $('#staff-removal-last4-hint').textContent = data.phoneLast4;
  $('#staff-removal-count').textContent = `${data.matched} grupo(s) onde a conta é administradora.`;
  $('#staff-removal-excluded').textContent = `Fora da seleção: ${data.notAdmin} sem administração · ${data.notFound} sem participante · ${data.unverified} com identidade não confirmada.`;
  const list = $('#staff-removal-groups'); list.replaceChildren();
  if (!(data.groups || []).length) list.append(make('p', 'staff-removal-empty', 'Nenhum grupo elegível foi encontrado para este telefone.'));
  for (const group of data.groups || []) {
    const label = make('label', 'staff-removal-group');
    const input = document.createElement('input'); input.type = 'checkbox'; input.checked = true; input.value = group.id;
    input.addEventListener('change', () => { if (input.checked) removalSelection.add(input.value); else removalSelection.delete(input.value); updateRemovalAction(); });
    label.append(input, make('span', '', clean(group.name))); list.append(label);
  }
  const unverified = Number(data.unverified) > 0;
  $('#staff-removal-unverified-row').hidden = !unverified;
  $('#staff-removal-unverified').textContent = `${data.unverified} grupo(s) têm participantes com identidade não confirmada. Eles ficam fora da prévia de remoção.`;
  $('#staff-removal-results').hidden = true;
  setRemovalStatus('Prévia pronta. Nenhum participante foi removido.');
  updateRemovalAction();
}
function renderRemovalJob(data) {
  removalBusy = data.state === 'running';
  $('#staff-removal-execute').textContent = removalBusy ? 'Remoção em andamento…' : 'Remover dos grupos selecionados';
  setRemovalStatus(removalBusy ? `Removendo e conferindo grupos: ${data.done} de ${data.total}. Mantenha esta janela aberta.` : data.state === 'complete' ? 'Operação concluída. Confira o resultado de cada grupo.' : 'Operação parcial. Confira os grupos concluídos e os que precisam de revisão.');
  const results = $('#staff-removal-results'); results.hidden = false; results.replaceChildren();
  for (const row of data.results || []) {
    const item = make('div', 'staff-removal-result ' + (row.ok ? 'ok' : 'fail'));
    item.append(make('strong', '', clean(row.group)), make('span', '', clean(row.message))); results.append(item);
  }
  if (removalBusy && data.id) removalPoll = setTimeout(() => pollRemoval(data.id), 900);
  updateRemovalAction();
}
async function pollRemoval(id) {
  try { renderRemovalJob(await window.atendivo.groupRemovalStatus(id)); }
  catch (error) { removalBusy = false; setRemovalStatus(error.message || 'Não foi possível consultar a execução.'); updateRemovalAction(); }
}
function resetRemoval() {
  if (removalPoll) clearTimeout(removalPoll); removalPoll = null;
  removalPreview = null; removalSelection = new Set(); removalBusy = false;
  $('#staff-removal-form').reset(); $('#staff-removal-review').hidden = true; $('#staff-removal-results').hidden = true;
  $('#staff-removal-results').replaceChildren(); $('#staff-removal-groups').replaceChildren();
  $('#staff-removal-unverified-row').hidden = true; setRemovalStatus(''); updateRemovalAction();
}
function render() {
  if (!state) return;
  renderStatus(); renderCases();
  if (currentView === 'conversations') renderGroups();
}
async function refresh() {
  try { state = await window.atendivo.getSnapshot(); render(); }
  catch (error) { $('#status-summary').textContent = 'Leitura local iniciando…'; toast(error.message); }
}
$('#nav-radar').addEventListener('click', () => setView('radar'));
$('#nav-conversations').addEventListener('click', () => setView('conversations'));
$('#refresh-button').addEventListener('click', async () => { toast('Atualizando a leitura local…'); try { state = await window.atendivo.refresh(); render(); toast('Leitura local atualizada.'); } catch (error) { toast(error.message); } });
$('#pair-button').addEventListener('click', async () => { toast('Gerando QR temporário…'); try { state = await window.atendivo.pair(); render(); } catch (error) { toast(error.message); } });
$('#update-button').addEventListener('click', async () => { toast('Verificando atualizações…'); try { await window.atendivo.checkForUpdates(); toast('Verificação de atualização iniciada.'); } catch (error) { toast('A verificação de atualização será retomada automaticamente.'); } });
$('#alerts-button').addEventListener('click', async () => { try { const result = await window.atendivo.toggleAlerts(!(state && state.alertsEnabled)); state.alertsEnabled = result.enabled; renderStatus(); toast(result.enabled ? 'Avisos locais ativados.' : 'Avisos locais desativados.'); } catch (error) { toast(error.message); } });
$('#staff-removal-open').addEventListener('click', () => { resetRemoval(); $('#staff-removal-dialog').showModal(); $('#staff-removal-phone').focus(); });
$('#staff-removal-close').addEventListener('click', () => { if (!removalBusy) { resetRemoval(); $('#staff-removal-dialog').close(); } });
$('#staff-removal-dialog').addEventListener('cancel', event => { if (removalBusy) event.preventDefault(); else resetRemoval(); });
$('#staff-removal-form').addEventListener('submit', async event => {
  event.preventDefault(); const phone = $('#staff-removal-phone').value.trim(); if (!phone) return;
  removalPreview = null; removalSelection = new Set(); $('#staff-removal-preview').disabled = true; $('#staff-removal-review').hidden = true; $('#staff-removal-results').hidden = true;
  setRemovalStatus('Conferindo telefone, grupos e permissões de administradora…');
  try { const data = await window.atendivo.groupRemovalPreview(phone); if (!data || !data.planId || !Array.isArray(data.groups)) throw new Error('A conferência retornou dados incompletos; nenhuma alteração foi feita.'); renderRemovalPreview(data); }
  catch (error) { setRemovalStatus(error.message || 'Não foi possível conferir os grupos.'); }
  finally { $('#staff-removal-preview').disabled = false; }
});
$('#staff-removal-select-all').addEventListener('click', () => { if (!removalPreview) return; const all = removalSelection.size > 0; removalSelection = all ? new Set() : new Set((removalPreview.groups || []).map(group => group.id)); for (const input of $('#staff-removal-groups').querySelectorAll('input[type="checkbox"]')) input.checked = removalSelection.has(input.value); updateRemovalAction(); });
$('#staff-removal-last4').addEventListener('input', event => { event.target.value = event.target.value.replace(/\D/gu, '').slice(0, 4); updateRemovalAction(); });
$('#staff-removal-explicit-confirm').addEventListener('change', updateRemovalAction);
$('#staff-removal-unverified-confirm').addEventListener('change', updateRemovalAction);
$('#staff-removal-execute').addEventListener('click', async () => {
  if ($('#staff-removal-execute').disabled || !removalPreview) return;
  removalBusy = true; updateRemovalAction(); $('#staff-removal-results').hidden = false; $('#staff-removal-results').replaceChildren(); setRemovalStatus('Iniciando a remoção confirmada…');
  try { const job = await window.atendivo.groupRemovalExecute({planId: removalPreview.planId, groups: [...removalSelection], last4: $('#staff-removal-last4').value, acceptUnverified: $('#staff-removal-unverified-confirm').checked}); renderRemovalJob(job); }
  catch (error) { removalBusy = false; setRemovalStatus(error.message || 'Não foi possível iniciar a remoção.'); updateRemovalAction(); }
});
$('#group-search').addEventListener('input', event => { searchText = event.target.value; renderGroups(); });
window.atendivo.onUpdate(value => {
  const status = $('#update-status');
  status.dataset.state = value.status;
  const labels = {checking:'Verificando atualizações…',available:'Atualização ' + value.version + ' disponível · baixando…',downloading:'Baixando atualização · ' + (value.percent || 0) + '%',ready:'Atualização ' + value.version + ' pronta · será aplicada ao fechar',current:'Atendivo atualizado',unavailable:'Atualizações serão verificadas novamente'};
  status.textContent = labels[value.status] || 'Atualizações automáticas habilitadas';
});
refresh();
setInterval(refresh, 5000);
