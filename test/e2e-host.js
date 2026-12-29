'use strict';
// PC simulado para la prueba completa: pantalla sintética y entrada registrada.
const Module = require('module');
const fs = require('fs');
const path = require('path');
const electron = require('electron');
electron.app.commandLine.appendSwitch('use-mock-keychain');

const fake = new Proxy(electron, {
  get: (t, k) => (k === 'desktopCapturer' ? { getSources: async () => [{ id: electron.BrowserWindow.getAllWindows()[0].getMediaSourceId(), display_id: '' }] } : t[k]),
});
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'electron' ? fake : load.call(this, name, ...rest); };

const inputs = require('../src/host/input');
const log = path.join(process.env.SV_DATA, 'input.log');
const handle = inputs.InputThread.prototype.handle;
inputs.InputThread.prototype.handle = function (event, bounds) {
  fs.appendFileSync(log, JSON.stringify(event) + '\n');
  return handle.call(this, event, bounds);
};
electron.app.whenReady().then(() => {
  electron.session.defaultSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'e2e-fake-screen.js') });
});
require('../src/main');
