'use strict';
const { app } = require('electron');

// La misma app hace de PC en Windows y de visor en Mac.
const role = (!app.isPackaged && process.env.SV_ROLE) || (process.platform === 'win32' ? 'host' : 'viewer');
if (!app.isPackaged && process.env.SV_DATA) app.setPath('userData', process.env.SV_DATA);

// En la red local hacen falta las IP reales, no nombres .local que el otro equipo quizá no resuelva.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
  });
  app.whenReady().then(() => (role === 'host' ? require('./host/main') : require('./client/main')).start())
    .catch((err) => {
      console.error(err);
      require('electron').dialog.showErrorBox('ServerViewer no ha podido arrancar', err.message);
      app.exit(1);
    });
}
