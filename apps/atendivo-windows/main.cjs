'use strict';
const {app, BrowserWindow, ipcMain, Menu, Tray, Notification, nativeImage} = require('electron');
const {fork} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {existsSync, mkdirSync, writeFileSync, readFileSync, renameSync, appendFileSync} = require('node:fs');
const path = require('node:path');
const {autoUpdater} = require('electron-updater');
const {isProfessionalGroup, makeSnapshot} = require('./policy.cjs');
const {findLatestRelease, releaseFeedUrl, compareVersion} = require('./release-feed.cjs');
const {createAlertMonitor} = require('./alerts.cjs');

if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow = null;
let tray = null;
let agent = null;
let agentPort = 0;
let token = '';
let quitting = false;
let updateState = {status: 'checking', version: ''};
let alertsEnabled = true;
const alertMonitor = createAlertMonitor({notify: event => {
  if (!alertsEnabled || !Notification.isSupported()) return;
  const notice = new Notification({title: event.title, body: event.body, silent: false});
  notice.on('click', showWindow);
  notice.show();
}});
const safeId = id => /^[a-f0-9]{32}$/u.test(String(id || ''));

function emitUpdate(value) {
  updateState = value;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:update-state', value);
}

function log(message) {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    mkdirSync(dir, {recursive: true});
    appendFileSync(path.join(dir, 'atendivo.log'), new Date().toISOString() + ' ' + message + '\n', {mode: 0o600});
  } catch {}
}

function resourcePath(...parts) {
  return app.isPackaged ? path.join(process.resourcesPath, ...parts) : path.join(__dirname, ...parts);
}

function startAgent() {
  const userData = app.getPath('userData');
  const dataDir = path.join(userData, 'data');
  mkdirSync(dataDir, {recursive: true});
  const entry = resourcePath('agent', 'server', 'main.mjs');
  const nodeExe = app.isPackaged ? resourcePath('agent', 'node.exe') : (process.env.ATENDIVO_NODE_BIN || 'node');
  token = randomBytes(32).toString('hex');
  const env = {
    PATH: process.env.PATH || '',
    SYSTEMROOT: process.env.SYSTEMROOT || '',
    WINDIR: process.env.WINDIR || '',
    TEMP: process.env.TEMP || '',
    TMP: process.env.TMP || '',
    USERPROFILE: process.env.USERPROFILE || '',
    APPDATA: process.env.APPDATA || '',
    LOCALAPPDATA: process.env.LOCALAPPDATA || '',
    HOMEDRIVE: process.env.HOMEDRIVE || '',
    HOMEPATH: process.env.HOMEPATH || '',
    ATENDIVO_PROFILE: 'windows-local',
    ATENDIVO_DATA: dataDir,
    ATENDIVO_TOKEN: token,
    ATENDIVO_PORT: '0',
    AI_PROVIDER: 'off',
    AI_MODEL: '',
    ATENDIVO_VERSION: app.getVersion(),
    ATENDIVO_BUILD: app.getVersion()
  };
  const child = fork(entry, [], {execPath: nodeExe, execArgv: [], cwd: path.dirname(entry), env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true});
  agent = child;
  let buffer = '';
  let settled = false;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { if (!settled) { settled = true; reject(new Error('O serviço local demorou mais que o esperado.')); } }, 20000);
    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/u);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const match = /^READY (\d+)$/u.exec(line.trim());
        if (match && !settled) {
          settled = true;
          clearTimeout(timeout);
          agentPort = Number(match[1]);
          resolve(agentPort);
        }
      }
    });
    child.stderr.on('data', chunk => {
      const line = chunk.toString('utf8').trim();
      if (line) log('worker: ' + line.slice(0, 400));
    });
    child.once('error', error => {
      if (!settled) { settled = true; clearTimeout(timeout); reject(error); }
    });
    child.once('exit', code => {
      agentPort = 0;
      if (!settled) { settled = true; clearTimeout(timeout); reject(new Error('Serviço local encerrou durante a inicialização (' + code + ').')); }
      if (!quitting) log('worker encerrou: ' + String(code));
    });
  });
}

async function requestAgent(route, options) {
  if (!agentPort || !token) throw new Error('Serviço local ainda está iniciando.');
  const response = await fetch('http://127.0.0.1:' + agentPort + route, {
    method: options && options.method ? options.method : 'GET',
    headers: Object.assign({Authorization: 'Bearer ' + token}, options && options.body ? {'Content-Type': 'application/json'} : {}),
    body: options && options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(8000),
    redirect: 'error'
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'O serviço local não respondeu.');
  return result;
}

async function bootstrapOnFirstRun() {
  const marker = path.join(app.getPath('userData'), 'setup-complete.json');
  if (existsSync(marker)) return;
  await requestAgent('/api/monitor', {method: 'POST', body: {enabled: true}});
  writeFileSync(marker, JSON.stringify({version: app.getVersion(), createdAt: new Date().toISOString()}), {mode: 0o600});
}

async function getSnapshot() {
  try {
    const state = await requestAgent('/api/state');
    const qrInfo = await requestAgent('/api/qr').catch(() => ({state: 'idle', qr: null}));
    const alerts = await requestAgent('/api/alerts').catch(() => ({ids: []}));
    const connection = state.connection || {};
    const qr = qrInfo.qr && qrInfo.qr.image ? qrInfo.qr.image : '';
    alertMonitor.update({alertIds: alerts.ids || [], items: state.items || [], connectionState: connection.state || 'idle', enabled: alertsEnabled});
    return Object.assign(makeSnapshot(state, {connection, qrState: qrInfo.state, qrImage: qr, now: Date.now()}), {alertsEnabled});
  } catch (error) {
    alertMonitor.update({connectionState: 'error', serviceUp: false, enabled: alertsEnabled});
    throw error;
  }
}

function trustedFrame(event) {
  return !!(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && event.senderFrame && event.senderFrame.url.startsWith('file://'));
}

function registerIPC() {
  const handle = (name, fn) => ipcMain.handle(name, (event, ...args) => {
    if (!trustedFrame(event)) throw new Error('Janela do Atendivo não reconhecida.');
    return fn(...args);
  });
  handle('app:get-snapshot', getSnapshot);
  handle('app:refresh', async () => { await requestAgent('/api/scan', {method: 'POST', body: {}}); return getSnapshot(); });
  handle('app:pair', async () => { await requestAgent('/api/pair', {method: 'POST', body: {renew: true}}); return getSnapshot(); });
  handle('app:get-messages', async id => {
    if (!safeId(id)) throw new Error('Grupo inválido.');
    const state = await requestAgent('/api/state');
    const allowed = (state.chats || []).some(chat => chat.id === id && isProfessionalGroup(chat));
    if (!allowed) throw new Error('Esse grupo não está no escopo VCD +.');
    return requestAgent('/api/chats/' + id);
  });
  handle('app:resolve', async id => {
    if (!safeId(id)) throw new Error('Pendência inválida.');
    await requestAgent('/api/cases/' + id + '/decision', {method: 'POST', body: {mode: 'resolvido'}});
    return getSnapshot();
  });
  handle('app:defer', async id => {
    if (!safeId(id)) throw new Error('Pendência inválida.');
    await requestAgent('/api/cases/' + id + '/decision', {method: 'POST', body: {mode: 'adiado'}});
    return getSnapshot();
  });
  handle('app:check-updates', checkForUpdates);
  handle('app:toggle-alerts', enabled => {
    if (typeof enabled !== 'boolean') throw new Error('Escolha de avisos inválida.');
    alertsEnabled = enabled;
    const file = path.join(app.getPath('userData'), 'alerts-enabled.json');
    const temp = file + '.tmp';
    writeFileSync(temp, JSON.stringify({enabled}), {mode: 0o600});
    renameSync(temp, file);
    return {enabled: alertsEnabled};
  });
  handle('app:group-removal-preview', async phone => {
    if (typeof phone !== 'string' || phone.length > 40) throw new Error('Informe um telefone internacional válido.');
    return requestAgent('/api/group-removal/preview', {method: 'POST', body: {phone}});
  });
  handle('app:group-removal-execute', async input => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Confirmação inválida.');
    return requestAgent('/api/group-removal/execute', {method: 'POST', body: input});
  });
  handle('app:group-removal-status', async id => {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id)) throw new Error('Execução inválida.');
    return requestAgent('/api/group-removal/jobs/' + id);
  });
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) return;
  const icon = nativeImage.createFromPath(resourcePath('icon.ico'));
  tray = new Tray(icon);
  tray.setToolTip('Atendivo · leitura local');
  tray.setContextMenu(Menu.buildFromTemplate([
    {label: 'Abrir Atendivo', click: showWindow},
    {type: 'separator'},
    {label: 'Sair', click: () => { quitting = true; app.quit(); }}
  ]));
  tray.on('click', showWindow);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 680,
    show: false,
    backgroundColor: '#f8faf7',
    title: 'Atendivo',
    icon: resourcePath('icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://') || !url.endsWith('/renderer/index.html')) event.preventDefault();
  });
  mainWindow.on('close', event => {
    if (!quitting) { event.preventDefault(); mainWindow.hide(); }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html')).then(() => {
    mainWindow.show();
    mainWindow.webContents.send('app:update-state', updateState);
  }).catch(error => log('falha ao abrir interface: ' + error.message));
}

function configureUpdater() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.on('checking-for-update', () => emitUpdate({status: 'checking', version: ''}));
  autoUpdater.on('update-available', info => emitUpdate({status: 'available', version: info.version || ''}));
  autoUpdater.on('update-not-available', () => emitUpdate({status: 'current', version: ''}));
  autoUpdater.on('download-progress', progress => emitUpdate({status: 'downloading', percent: Math.round(progress.percent || 0)}));
  autoUpdater.on('update-downloaded', info => emitUpdate({status: 'ready', version: info.version || ''}));
  autoUpdater.on('error', error => {
    log('atualização: ' + String(error && error.message || 'indisponível').slice(0, 300));
    emitUpdate({status: 'unavailable', version: ''});
  });
  setTimeout(() => checkForUpdates().catch(() => {}), 12000).unref();
}

async function checkForUpdates() {
  if (!app.isPackaged) return {status: 'development', version: ''};
  emitUpdate({status: 'checking', version: ''});
  try {
    const release = await findLatestRelease(updaterConfigForRuntime());
    if (!release) { emitUpdate({status: 'current', version: ''}); return updateState; }
    if (compareVersion(release.version, app.getVersion()) <= 0) {
      emitUpdate({status: 'current', version: ''}); return updateState;
    }
    autoUpdater.setFeedURL({provider: 'generic', url: releaseFeedUrl(updaterConfigForRuntime(), release.tag)});
    await autoUpdater.checkForUpdates();
  } catch (error) {
    log('checagem de versão: ' + String(error && error.message || 'indisponível').slice(0, 300));
    emitUpdate({status: 'unavailable', version: ''});
  }
  return updateState;
}

function updaterConfigForRuntime() {
  return require('./update-config.cjs');
}

app.on('second-instance', showWindow);
app.whenReady().then(async () => {
  try { alertsEnabled = JSON.parse(readFileSync(path.join(app.getPath('userData'), 'alerts-enabled.json'), 'utf8')).enabled !== false; } catch { alertsEnabled = true; }
  registerIPC();
  createTray();
  try {
    await startAgent();
    await bootstrapOnFirstRun();
  } catch (error) {
    log('inicialização do leitor: ' + error.message);
  }
  createWindow();
  if (process.platform === 'win32') app.setLoginItemSettings({openAtLogin: true, openAsHidden: true});
  configureUpdater();
}).catch(error => { log('inicialização: ' + error.message); app.quit(); });

app.on('before-quit', () => {
  quitting = true;
  try { if (agent && agent.connected) agent.send('shutdown'); } catch {}
  setTimeout(() => { try { if (agent && !agent.killed) agent.kill(); } catch {} }, 1500).unref();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && quitting) app.quit();
});
