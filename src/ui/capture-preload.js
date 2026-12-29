const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('capture', {
  onStart: (fn) => ipcRenderer.on('capture:start', (_e, id) => fn(id)),
  onSignal: (fn) => ipcRenderer.on('capture:signal', (_e, data) => fn(data)),
  rtc: (data) => ipcRenderer.send('capture:rtc', data),
});
