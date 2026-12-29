const { contextBridge, ipcRenderer } = require('electron');
const call = (name) => (...args) => ipcRenderer.invoke(`host:${name}`, ...args);
contextBridge.exposeInMainWorld('host', {
  state: call('state'), copy: call('copy'), renew: call('renew'), revoke: call('revoke'),
  autostart: call('autostart'), awake: call('awake'),
  onState: (fn) => ipcRenderer.on('host:state', (_e, s) => fn(s)),
});
