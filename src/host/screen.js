'use strict';
const path = require('path');
const { BrowserWindow, desktopCapturer, ipcMain, screen, powerSaveBlocker } = require('electron');

const UI = path.join(__dirname, '..', 'ui');

/** Captura una pantalla en una ventana oculta y la envía por WebRTC. */
function createScreen(send, wanted, input) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const display = displays.find((d) => d.id === wanted) || primary;
  const awake = powerSaveBlocker.start('prevent-display-sleep');
  let stopped = false;
  input.wake();

  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(UI, 'capture-preload.js'), backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.session.setPermissionRequestHandler((asker, permission, done) =>
    done(asker === wc && (permission === 'media' || permission === 'display-capture')));
  // Si cambia la resolución o se enchufa un monitor, el visor vuelve a pedir la pantalla.
  const restart = () => send({ type: 'screen:changed' });
  const events = ['display-added', 'display-removed', 'display-metrics-changed'];
  for (const e of events) screen.on(e, restart);

  const onRtc = (event, data) => {
    if (event.sender !== wc) return;
    if (data.error) send({ type: 'screen:error', message: data.error });
    else if (data.ended) restart();
    else send({ type: 'rtc', data });
  };
  ipcMain.on('capture:rtc', onRtc);

  (async () => {
    await win.loadFile(path.join(UI, 'capture.html'));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const source = sources.find((s) => s.display_id === String(display.id)) || sources[displays.indexOf(display)] || sources[0];
    if (stopped) return;
    if (!source) throw new Error('Windows no encuentra ninguna pantalla que mostrar');
    send({
      type: 'screen:displays', current: display.id,
      displays: displays.map((d, i) => ({ id: d.id, name: `Pantalla ${i + 1}${d.id === primary.id ? ' (principal)' : ''}` })),
    });
    wc.send('capture:start', source.id);
  })().catch((err) => { if (!stopped) send({ type: 'screen:error', message: err.message }); });

  return {
    signal: (data) => { if (!stopped) wc.send('capture:signal', data); },
    bounds: () => (process.platform === 'win32' ? screen.dipToScreenRect(null, display.bounds) : display.bounds),
    stop() {
      if (stopped) return;
      stopped = true;
      for (const e of events) screen.off(e, restart);
      ipcMain.off('capture:rtc', onRtc);
      powerSaveBlocker.stop(awake);
      win.destroy();
    },
  };
}

module.exports = { createScreen };
