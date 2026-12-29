'use strict';
const os = require('os');
const path = require('path');
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, clipboard, shell, powerMonitor, powerSaveBlocker, nativeImage } = require('electron');
const secure = require('../shared/secure');
const { Store, seal, unseal } = require('../shared/store');
const { TCP_PORT, startResponder } = require('../shared/discovery');
const { HostServer } = require('./server');
const { createScreen } = require('./screen');
const { InputThread } = require('./input');
const power = require('./power');

const UI = path.join(__dirname, '..', 'ui');
const WINDOWS = process.platform === 'win32';
let win, tray, server, store, blocker, lid = null, locked = false, quitting = false;

async function start() {
  app.setAppUserModelId('com.serverviewer.app');
  store = new Store('host.json', { identity: null, devices: [], autostart: true, keepAwake: false, lidBefore: null });

  let identity = null;
  if (store.data.identity) {
    try { identity = { ...store.data.identity, key: unseal(store.data.identity.key) }; } catch (err) { console.error(err); }
  }
  if (!identity) { // primera vez, o datos traídos de otro equipo: los Mac deben emparejarse de nuevo
    identity = await secure.createIdentity();
    store.set({ identity: { ...identity, key: seal(identity.key) }, devices: [] });
  }

  const input = new InputThread(WINDOWS ? 'windowsNative' : 'devNative');
  server = new HostServer({
    identity, name: os.hostname().replace(/\.local$/, ''), devices: store.data.devices,
    saveDevices: (devices) => store.set({ devices }),
    deps: {
      input, spawnShell, places,
      createScreen: (send, display) => createScreen(send, display, input),
      trash: (p) => shell.trashItem(p),
      clipboard: { read: () => clipboard.readText(), write: (t) => clipboard.writeText(t) },
      isLocked: () => locked,
    },
  });
  await server.listen(TCP_PORT);
  const stopResponder = startResponder(() => ({ id: identity.id, name: server.name, port: server.port }));

  server.on('change', refresh);
  server.on('session', (device) => {
    new Notification({ title: `${device.name} se ha conectado`, body: 'Puede ver y controlar este PC.', silent: true }).show();
  });
  powerMonitor.on('lock-screen', () => { locked = true; server.broadcast({ type: 'locked', locked }); });
  powerMonitor.on('unlock-screen', () => { locked = false; server.broadcast({ type: 'locked', locked }); });

  applyAutostart();
  applyAwake();
  lid = await power.getLid();

  ipcMain.handle('host:state', state);
  ipcMain.handle('host:copy', () => clipboard.writeText(secure.formatCode(server.code)));
  ipcMain.handle('host:renew', () => server.renewCode());
  ipcMain.handle('host:revoke', (_e, id) => server.revoke(id));
  ipcMain.handle('host:autostart', (_e, on) => { store.set({ autostart: !!on }); applyAutostart(); refresh(); });
  ipcMain.handle('host:awake', (_e, on) => setKeepAwake(!!on));

  createTray();
  app.on('second-instance', show);
  app.on('activate', show);
  app.on('window-all-closed', () => {}); // sigue en la bandeja
  app.on('before-quit', () => { quitting = true; stopResponder(); server.close(); });
  if (!process.argv.includes('--hidden')) show();
}

function applyAutostart() {
  if (!WINDOWS || !app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: store.data.autostart, name: 'ServerViewer', path: process.execPath, args: ['--hidden'] });
}

function applyAwake() {
  if (blocker !== undefined) powerSaveBlocker.stop(blocker);
  // Con la pantalla encendida Windows tampoco se bloquea por inactividad.
  blocker = powerSaveBlocker.start(store.data.keepAwake ? 'prevent-display-sleep' : 'prevent-app-suspension');
}

async function setKeepAwake(on) {
  try {
    const current = await power.getLid();
    if (current !== null) {
      if (on && current !== 0) { store.set({ lidBefore: current }); await power.setLid(0); }
      if (!on && store.data.lidBefore !== null) { await power.setLid(store.data.lidBefore); store.set({ lidBefore: null }); }
    }
    lid = await power.getLid();
    store.set({ keepAwake: on });
    applyAwake();
    return {};
  } catch (err) { return { error: `Windows no ha dejado cambiar la acción de la tapa: ${err.message}` }; } finally { refresh(); }
}

function places() {
  const list = [['Inicio', 'home'], ['Escritorio', 'desktop'], ['Descargas', 'downloads'], ['Documentos', 'documents'],
    ['Imágenes', 'pictures'], ['Vídeos', 'videos'], ['Música', 'music']];
  return list.flatMap(([name, key]) => { try { return [{ name, path: app.getPath(key) }]; } catch { return []; } });
}

function spawnShell(cols, rows) {
  const file = WINDOWS
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : process.env.SHELL || '/bin/sh';
  return require('node-pty').spawn(file, WINDOWS ? ['-NoLogo'] : [], { cols, rows, cwd: app.getPath('home'), env: process.env, name: 'xterm-256color' });
}

function state() {
  const connected = new Set([...server.sessions].map((s) => s.device.id));
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')).map((i) => i.address);
  return {
    name: server.name, code: secure.formatCode(server.code), addresses, port: server.port, defaultPort: TCP_PORT,
    devices: server.devices.map((d) => ({ id: d.id, name: d.name, added: d.added, connected: connected.has(d.id) })),
    autostart: store.data.autostart, keepAwake: store.data.keepAwake, hasLid: lid !== null, lidStaysOn: lid === 0,
  };
}

function refresh() {
  win?.webContents.send('host:state', state());
  const n = server.sessions.size;
  tray?.setToolTip(n ? `ServerViewer: ${[...server.sessions].map((s) => s.device.name).join(', ')} conectado` : 'ServerViewer: esperando conexión');
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(UI, 'tray.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir ServerViewer', click: show },
    { type: 'separator' },
    { label: 'Salir (el PC dejará de estar accesible)', click: () => app.quit() },
  ]));
  tray.on('click', show);
  refresh();
}

function show() {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
  win = new BrowserWindow({
    width: 460, height: 720, resizable: false, maximizable: false, fullscreenable: false, show: false,
    title: 'ServerViewer', autoHideMenuBar: true, icon: path.join(UI, 'tray.png'),
    webPreferences: { preload: path.join(UI, 'host-preload.js') },
  });
  win.removeMenu();
  win.loadFile(path.join(UI, 'host.html'));
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.on('closed', () => { win = null; });
}

module.exports = { start };
