const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (name) => async (...args) => {
  const { ok, error } = await ipcRenderer.invoke(name, ...args);
  if (error) throw new Error(error);
  return ok;
};
const listen = (name) => (fn) => ipcRenderer.on(name, (_e, data) => fn(data));
contextBridge.exposeInMainWorld('sv', {
  state: call('state'), pair: call('pair'), connect: call('connect'), disconnect: call('disconnect'),
  forget: call('forget'), nearby: call('nearby'), request: call('request'),
  send: (msg) => ipcRenderer.send('send', msg),
  download: call('download'), pickUpload: call('pick-upload'),
  upload: (dir, files) => call('upload')(dir, files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  cancel: call('transfer:cancel'), reveal: call('transfer:reveal'), clear: call('transfer:clear'),
  copy: call('copy'), paste: call('paste'),
  onLink: listen('link'), onMessage: listen('message'), onTransfers: listen('transfers'), onFullscreen: listen('fullscreen'),
});
