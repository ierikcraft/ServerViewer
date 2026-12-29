'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, Menu, ipcMain, clipboard, shell, dialog, systemPreferences } = require('electron');
const { Store, seal, unseal } = require('../shared/store');
const { findHosts, TCP_PORT } = require('../shared/discovery');
const { isCode } = require('../shared/secure');
const { pair, Connection, explainNetwork } = require('./connection');
const { Transfers } = require('./transfers');

const UI = path.join(__dirname, '..', 'ui');
let win, store, conn = null, target = null, transfers;
let link = { status: 'idle' };

const emit = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
const setLink = (value) => { link = value; emit('link', link); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pcs = () => store.data.pcs.map(({ id, name, address }) => ({ id, name, address }));

async function start() {
  store = new Store('viewer.json', { pcs: [] });
  transfers = new Transfers(() => conn, (list) => emit('transfers', list));
  if (process.platform === 'darwin') {
    // Mantener una tecla la repite en el PC en vez de abrir el menú de acentos.
    systemPreferences.setUserDefault('ApplePressAndHoldEnabled', 'boolean', false);
  }
  createMenu();

  const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: await fn(...args) }; } catch (err) { return { error: err.message }; }
  });
  handle('state', () => ({ pcs: pcs(), link, transfers: transfers.view() }));
  handle('pair', addPc);
  handle('connect', connect);
  handle('disconnect', disconnect);
  handle('forget', (id) => { if (target === id) disconnect(); store.set({ pcs: store.data.pcs.filter((p) => p.id !== id) }); return pcs(); });
  handle('nearby', async () => (await findHosts({ timeout: 1500 })).map((h) => h.id));
  handle('request', (method, params) => {
    if (!conn) throw new Error('Sin conexión con el PC');
    return conn.request(method, params);
  });
  ipcMain.on('send', (_e, msg) => conn?.send(msg));
  handle('download', (entries) => transfers.download(entries));
  handle('upload', (dir, paths) => transfers.upload(dir, paths));
  handle('pick-upload', async (dir) => {
    const { filePaths } = await dialog.showOpenDialog(win, { buttonLabel: 'Subir', properties: ['openFile', 'openDirectory', 'multiSelections'] });
    if (filePaths.length) transfers.upload(dir, filePaths);
  });
  handle('transfer:cancel', (id) => transfers.cancel(id));
  handle('transfer:reveal', (id) => transfers.reveal(id, (p) => shell.showItemInFolder(p)));
  handle('transfer:clear', () => transfers.clear());
  handle('paste', async () => { const text = clipboard.readText(); if (text) await conn.request('clipboard:write', { text }); });
  handle('copy', async () => { const { text } = await conn.request('clipboard:read'); if (text) clipboard.writeText(text); });

  createWindow();
  app.on('second-instance', () => { if (win) win.show(); else createWindow(); });
  app.on('activate', () => { if (!win) createWindow(); });
  app.on('window-all-closed', () => { disconnect(); if (process.platform !== 'darwin') app.quit(); });
}

async function addPc(code, address) {
  if (!isCode(code)) throw new Error('El código tiene 10 letras y números, como ABCDE-23456.');
  let hosts;
  if (address?.trim()) {
    const [, ip, port] = /^([^\s:\/]+)(?::(\d{1,5}))?$/.exec(address.trim()) || [];
    if (!ip) throw new Error('Escribe la dirección como aparece en el PC, por ejemplo 192.168.1.20.');
    hosts = [{ address: ip, port: Number(port) || TCP_PORT }];
  } else {
    hosts = await findHosts({ timeout: 2500 });
    if (!hosts.length) {
      throw Object.assign(new Error('No aparece ningún PC. Comprueba que ServerViewer está abierto en Windows y que los dos usan la misma red, y que este Mac permite a ServerViewer usarla (Ajustes del Sistema > Privacidad y seguridad > Red local). También puedes escribir la dirección del PC.'));
    }
  }
  // El código solo encaja con un PC; los demás de la red lo rechazan.
  const tries = await Promise.allSettled(hosts.map((h) => pair(h, code, os.hostname().replace(/\.local$/, ''))));
  const found = tries.find((t) => t.status === 'fulfilled')?.value;
  if (!found) throw (tries.find((t) => t.reason.reason) || tries[0]).reason;
  store.set({ pcs: [...store.data.pcs.filter((p) => p.id !== found.id), { ...found, token: seal(found.token) }] });
  connect(found.id);
  return pcs();
}

function disconnect() {
  target = null;
  const old = conn;
  conn = null;
  old?.close();
  setLink({ status: 'idle' });
}

async function connect(id) {
  disconnect();
  target = id;
  const attempt = {}; // identifica este intento frente a otro posterior
  connect.current = attempt;
  const active = () => target === id && connect.current === attempt;
  let wasConnected = false;

  while (active()) {
    const pc = store.data.pcs.find((p) => p.id === id);
    if (!pc) return disconnect();
    const base = { id, name: pc.name };
    setLink({ ...base, status: wasConnected ? 'reconnecting' : 'connecting' });
    let next = null;
    try {
      // La IP puede haber cambiado: primero se busca por identidad.
      const seen = (await findHosts({ timeout: 1500, until: (h) => h.id === id })).find((h) => h.id === id);
      if (!active()) return;
      const where = seen || pc;
      next = new Connection({ ...pc, address: where.address, port: where.port, token: unseal(pc.token) });
      next.on('message', (msg) => emit('message', msg));
      const closed = new Promise((resolve) => next.on('close', resolve));
      await next.open();
      if (!active()) return next.close();
      if (seen && (seen.address !== pc.address || seen.port !== pc.port || seen.name !== pc.name)) {
        store.set({ pcs: store.data.pcs.map((p) => (p.id === id ? { ...p, address: seen.address, port: seen.port, name: seen.name } : p)) });
      }
      conn = next;
      wasConnected = true;
      setLink({ ...base, name: seen?.name || pc.name, status: 'connected' });
      const revoked = await closed;
      if (!active()) return;
      conn = null;
      if (revoked) throw Object.assign(new Error('revoked'), { revoked: true });
    } catch (err) {
      next?.close();
      if (!active()) return;
      if (err.revoked) {
        target = null;
        return setLink({ ...base, status: 'idle', error: `${pc.name} ya no reconoce este Mac. Quítalo de la lista y empareja otra vez con el código del PC.` });
      }
      if (!wasConnected) {
        target = null;
        if (err.code === 'EHOSTUNREACH') return setLink({ ...base, status: 'idle', error: explainNetwork(err) });
        return setLink({ ...base, status: 'idle', error: `No se encuentra ${pc.name}. Comprueba que está encendido, con la sesión de Windows iniciada y en la misma red.` });
      }
    }
    await sleep(2000);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 760, minHeight: 520, show: false, title: 'ServerViewer',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 },
    webPreferences: { preload: path.join(UI, 'viewer-preload.js') },
  });
  win.webContents.session.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'fullscreen' || permission === 'keyboardLock'));
  win.loadFile(path.join(UI, 'viewer.html'));
  win.once('ready-to-show', () => win.show());
  win.on('enter-full-screen', () => emit('fullscreen', true));
  win.on('leave-full-screen', () => emit('fullscreen', false));
  win.on('closed', () => { win = null; });
}

function createMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'Edición', submenu: [{ role: 'undo', label: 'Deshacer' }, { role: 'redo', label: 'Rehacer' }, { type: 'separator' },
      { role: 'cut', label: 'Cortar' }, { role: 'copy', label: 'Copiar' }, { role: 'paste', label: 'Pegar' }, { role: 'selectAll', label: 'Seleccionar todo' }] },
    { label: 'Ventana', submenu: [{ role: 'minimize', label: 'Minimizar' }, { role: 'togglefullscreen', label: 'Pantalla completa' }, { role: 'close', label: 'Cerrar' }] },
  ]));
}

module.exports = { start };
