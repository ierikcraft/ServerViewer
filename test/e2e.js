'use strict';
// Prueba completa: dos copias de la app, manejadas por el protocolo de depuración.
// Uso: node test/e2e.js [carpeta para las capturas]
const { spawn } = require('child_process');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const electron = require('electron');

const shots = process.argv[2];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-e2e-'));
const kids = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function launch(role, port) {
  const data = path.join(dir, role);
  fs.mkdirSync(data, { recursive: true });
  const kid = spawn(electron, [path.join(__dirname, `e2e-${role}.js`), `--remote-debugging-port=${port}`],
    { env: { ...process.env, SV_ROLE: role, SV_DATA: data }, stdio: ['ignore', 'inherit', 'inherit'] });
  kids.push(kid);
  return kid;
}

async function attach(port, page) {
  for (let i = 0; i < 100; i++) {
    try {
      const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.url.endsWith(page));
      if (target) {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((r) => ws.on('open', r));
        let id = 0;
        const calls = new Map(), errors = [];
        ws.on('message', (m) => {
          const d = JSON.parse(m);
          if (d.id) calls.get(d.id)(d);
          if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
          if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(d.params.entry.text);
        });
        const cdp = (method, params = {}) => new Promise((r) => { calls.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
        await cdp('Runtime.enable'); await cdp('Log.enable');
        const run = async (expression) => {
          const { result } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
          if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
          return result.result.value;
        };
        const until = async (expression, what = expression) => {
          for (let k = 0; k < 70; k++) { const v = await run(expression); if (v) return v; await sleep(100); }
          throw new Error(`No ocurre: ${what}\n${await run('document.body.innerText.slice(0, 600)')}\n${errors.join('\n')}`);
        };
        const shot = async (name) => {
          if (!shots) return;
          const { result } = await cdp('Page.captureScreenshot');
          fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(result.data, 'base64'));
        };
        return { cdp, run, until, shot, errors };
      }
    } catch {}
    await sleep(100);
  }
  throw new Error(`No arranca ${page}`);
}

const inputs = () => { try { return fs.readFileSync(path.join(dir, 'host', 'input.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
const step = (text) => console.log('✔', text);

(async () => {
  const remoteDir = path.join(dir, 'PC');
  fs.mkdirSync(path.join(remoteDir, 'Fotos', 'Verano'), { recursive: true });
  fs.writeFileSync(path.join(remoteDir, 'informe.txt'), 'x'.repeat(200000));
  fs.writeFileSync(path.join(remoteDir, 'Fotos', 'Verano', 'playa.jpg'), 'playa');
  let hostKid = launch('host', 9401);
  launch('viewer', 9402);
  const host = await attach(9401, 'host.html');
  const v = await attach(9402, 'viewer.html');
  await host.until(`document.getElementById('code').textContent.length === 11`);
  await host.shot('host'); await v.shot('inicio');

  await v.run(`$('code').value = 'ZZZZZ-ZZZZZ'; $('pair').requestSubmit()`);
  await v.until(`$('pair-error').textContent.includes('no coincide')`);
  step('rechaza un código equivocado');

  const code = await host.run(`document.getElementById('code').textContent`);
  await v.run(`$('code').value = ${JSON.stringify(code)}; $('pair').requestSubmit()`);
  await v.until(`app.connected()`);
  await host.until(`document.getElementById('status').textContent.startsWith('Conectado')`);
  assert.notEqual(await host.run(`document.getElementById('code').textContent`), code);
  step('encuentra el PC en la red y empareja con el código');

  await v.until(`$('video').videoWidth === 1920 && $('keys').classList.contains('live')`, 'llega el vídeo');
  const pixel = await v.run(`(() => { const c = document.createElement('canvas'); c.width = 1920; c.height = 1080; const g = c.getContext('2d'); g.drawImage($('video'), 0, 0); return [...g.getImageData(80, 80, 1, 1).data]; })()`);
  assert.ok(pixel[0] > 180 && pixel[1] < 80, `píxel ${pixel}`);
  await v.shot('pantalla');
  step('se ve la pantalla');

  const box = await v.run(`(() => { const b = $('video').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await v.cdp('Input.dispatchMouseEvent', { type, ...box, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  }
  await v.cdp('Input.insertText', { text: 'ñá@' });
  await v.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await v.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 4 });
  await sleep(400);
  const got = inputs();
  const down = got.find((e) => e.kind === 'down');
  assert.ok(Math.abs(down.x - 0.5) < 0.01 && Math.abs(down.y - 0.5) < 0.01);
  assert.ok(got.some((e) => e.kind === 'up') && got.some((e) => e.kind === 'text' && e.text === 'ñá@') && got.some((e) => e.key === 'Enter'));
  assert.ok(got.some((e) => e.key === 'Z' && e.mods.join() === 'ctrl'));
  step('ratón, texto y atajos llegan al PC');

  await v.run(`selectTab('files')`);
  await v.until(`$('places').children.length > 0 && $('path').value`);
  await v.run(`$('path').value = ${JSON.stringify(remoteDir)}; $('path').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
  await v.until(`$('rows').textContent.includes('informe.txt')`);
  await v.run(`$('listing').focus(); $('listing').dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true })); $('download').click()`);
  await v.until(`$('transfer-list').querySelectorAll('li').length === 2 && [...$('transfer-list').children].every((l) => l.textContent.includes('En Descargas'))`);
  assert.equal(fs.readFileSync(path.join(dir, 'viewer', 'Fotos', 'Verano', 'playa.jpg'), 'utf8'), 'playa');
  assert.equal(fs.statSync(path.join(dir, 'viewer', 'informe.txt')).size, 200000);
  await v.shot('archivos');
  step('navega y descarga archivos y carpetas');

  const local = path.join(dir, 'viewer', 'Fotos');
  const { result: obj } = await v.cdp('Runtime.evaluate', { expression: `window.__i = Object.assign(document.createElement('input'), { type: 'file' })` });
  await v.cdp('DOM.setFileInputFiles', { objectId: obj.result.objectId, files: [path.join(dir, 'viewer', 'informe.txt')] });
  await v.run(`sv.upload(${JSON.stringify(path.join(remoteDir, 'Fotos'))}, [...__i.files])`);
  await v.until(`$('transfer-list').textContent.includes('Copiado al PC')`);
  assert.equal(fs.statSync(path.join(remoteDir, 'Fotos', 'informe.txt')).size, 200000);
  assert.ok(fs.existsSync(local));
  step('sube archivos al PC');

  await v.run(`selectTab('terminal')`);
  await sleep(1200);
  await v.run(`sv.send({ type: 'input', event: { kind: 'text', text: 'NO' } })`); // sin pantalla abierta se ignora
  await v.cdp('Input.insertText', { text: `echo "suma=$((40+2))" > ${path.join(remoteDir, 'salida')}; ls ${remoteDir}` });
  await v.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  for (let i = 0; i < 50 && !fs.existsSync(path.join(remoteDir, 'salida')); i++) await sleep(100);
  assert.equal(fs.readFileSync(path.join(remoteDir, 'salida'), 'utf8'), 'suma=42\n');
  await sleep(300);
  await v.shot('comandos');
  assert.ok(!inputs().some((e) => e.text === 'NO'));
  step('ejecuta comandos');

  hostKid.kill();
  await v.until(`app.link.status === 'reconnecting'`);
  hostKid = launch('host', 9403);
  await v.until(`app.connected()`, 'reconecta');
  await v.run(`selectTab('screen')`);
  await v.until(`$('keys').classList.contains('live')`, 'vuelve el vídeo');
  step('reconecta solo tras reiniciar el PC, sin código');

  hostKid.kill('SIGSTOP'); // el PC se queda bloqueado: acepta conexiones pero no contesta
  await v.run(`$('disconnect').click()`);
  await v.until(`app.link.status === 'idle'`);
  await v.run(`document.querySelector('.pc').click()`);
  await v.until(`app.link.status === 'connecting'`);
  await sleep(4000);
  await v.until(`app.link.status === 'idle' && !document.querySelector('.pc').disabled`, 'el Mac deja de esperar');
  hostKid.kill('SIGCONT');
  await v.run(`document.querySelector('.pc').click()`);
  await v.until(`app.connected() && $('keys').classList.contains('live')`, 'conecta tras el bloqueo');
  step('si el PC se bloquea, se puede volver a conectar sin quitarlo de la lista');

  const again = await attach(9403, 'host.html');
  await again.shot('host-conectado');
  await again.run(`document.querySelector('#devices button').click()`);
  await v.until(`$('home-error').textContent.includes('ya no reconoce')`);
  await v.shot('inicio-con-pc');
  step('quitar el acceso desde el PC corta la conexión');

  const errors = [...host.errors, ...v.errors, ...again.errors];
  assert.deepEqual(errors, []);
  step('sin errores en las ventanas');
})().catch((err) => { console.error('✖', err); process.exitCode = 1; }).finally(async () => {
  for (const k of kids) k.kill();
  await sleep(500);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit();
});
