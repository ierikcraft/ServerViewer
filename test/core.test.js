'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const secure = require('../src/shared/secure');
const { HostServer } = require('../src/host/server');
const { pair, Connection } = require('../src/client/connection');
const { startResponder, findHosts } = require('../src/shared/discovery');
const { Input, Guard, InputThread } = require('../src/host/input');
const { parseLid } = require('../src/host/power');

let server, pc, conn, dir;
const input = { handle() {}, releaseAll() {} };
const deps = {
  input, places: () => [], trash: async () => {}, clipboard: { read: () => 'hola', write() {} },
  createScreen: () => ({ stop() {}, signal() {}, bounds: () => ({}) }),
  spawnShell: (cols, rows) => require('node-pty').spawn('/bin/sh', [], { cols, rows }),
};
const at = () => ({ address: '127.0.0.1', port: server.port });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-'));
  server = new HostServer({ identity: await secure.createIdentity(), name: 'PC de prueba', devices: [], saveDevices() {}, deps });
  await server.listen(48900);
});
after(() => { conn?.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('un código equivocado no entra', async () => {
  await assert.rejects(pair(at(), 'AAAAA-AAAAA', 'Mac'), /no coincide/);
  assert.equal(server.devices.length, 0);
});

test('el código correcto empareja y sirve una sola vez', async () => {
  const code = server.code;
  pc = await pair(at(), secure.formatCode(code).toLowerCase(), 'Mac');
  assert.equal(pc.name, 'PC de prueba');
  assert.equal(pc.cert.replace(/\s/g, ''), server.identity.cert.replace(/\s/g, ''));
  assert.notEqual(server.code, code);
  await assert.rejects(pair(at(), code, 'Otro'), /no coincide/);
});

test('sin token, con token falso o desde una web se rechaza', async () => {
  await assert.rejects(new Connection({ ...pc, token: '0'.repeat(64) }).open(), (e) => e.revoked);
  await assert.rejects(new Connection({ ...pc, token: '0'.repeat(64) }).download('/etc/hosts', path.join(dir, 'x')), /No autorizado/);
  const web = new Connection(pc);
  web.options.headers.origin = 'https://malo.example';
  await assert.rejects(web.open());
});

test('un PC con otro certificado se rechaza', async () => {
  const other = await secure.createIdentity();
  let requests = 0;
  const count = () => { requests++; };
  server.http.on('upgrade', count).on('request', count);
  const wrong = new Connection({ ...pc, cert: other.cert });
  await assert.rejects(wrong.open(), /certificado/);
  await assert.rejects(wrong.download('/etc/hosts', path.join(dir, 'x')), /certificado/);
  server.http.off('upgrade', count).off('request', count);
  assert.equal(requests, 0); // el token no llegó a salir
});

test('conecta, lista, y copia archivos en los dos sentidos', async () => {
  conn = new Connection(pc);
  await conn.open();
  const data = crypto.randomBytes(5e6 + 7);
  const src = path.join(dir, 'origen ñ €.bin');
  fs.writeFileSync(src, data);
  let seen = 0;
  await conn.download(src, path.join(dir, 'bajado.bin'), { onProgress: (n) => { seen += n; } });
  assert.equal(seen, data.length);
  assert.ok(fs.readFileSync(path.join(dir, 'bajado.bin')).equals(data));
  const up = await conn.upload(src, dir, 'subido.bin');
  assert.ok(fs.readFileSync(up.path).equals(data));
  assert.match((await conn.upload(src, dir, 'subido.bin')).path, /subido \(2\)\.bin$/);
  fs.writeFileSync(path.join(dir, 'vacio'), '');
  await conn.download(path.join(dir, 'vacio'), path.join(dir, 'vacio2'));
  assert.equal(fs.statSync((await conn.upload(path.join(dir, 'vacio'), dir, 'vacio3')).path).size, 0);
  const { entries } = await conn.request('list', { path: dir });
  assert.equal(entries.find((e) => e.name === 'subido.bin').size, data.length);
  assert.ok(!entries.some((e) => e.name.endsWith('.svpart')));
});

test('errores de archivos claros y nombres peligrosos fuera', async () => {
  await assert.rejects(conn.request('list', { path: path.join(dir, 'nada') }), /Ya no existe/);
  await assert.rejects(conn.request('mkdir', { dir, name: '../fuera' }), /no es válido/);
  await assert.rejects(conn.upload(path.join(dir, 'bajado.bin'), dir, '../../fuera'), /no es válido/);
  await assert.rejects(conn.request('rename', { path: path.join(dir, 'vacio'), name: 'vacio2' }), /Ya existe/);
  await assert.rejects(conn.request('constructor', {}), /no sabe/);
});

test('la consola ejecuta comandos', { timeout: 8000 }, async () => {
  const output = new Promise((resolve) => {
    let text = '';
    conn.on('message', (m) => { if (m.type === 'term:data') { text += m.data; if (text.includes('=42=')) resolve(); } });
  });
  conn.send({ type: 'term:open', id: 't', cols: 90, rows: 20 });
  conn.send({ type: 'term:data', id: 't', data: 'echo "=$((40+2))="\n' });
  await output;
});

test('desvincular corta la sesión y anula el token', async () => {
  const closed = new Promise((r) => conn.on('close', r));
  server.revoke(server.devices[0].id);
  assert.equal(await closed, true);
  await assert.rejects(new Connection(pc).open(), (e) => e.revoked);
});

test('diez fallos en un minuto bloquean, también en paralelo', async () => {
  server.fails = [];
  const tries = await Promise.allSettled(Array.from({ length: 14 }, () => pair(at(), 'BBBBBBBBBB', 'x')));
  assert.equal(tries.filter((t) => t.reason.reason === 'bad-code').length, 10);
  assert.equal(tries.filter((t) => t.reason.reason === 'too-many').length, 4);
});

test('descubre el PC en la red', async () => {
  const stop = startResponder(() => ({ id: 'abc', name: 'PC', port: 1 }), 48950);
  const [host] = await findHosts({ port: 48950, until: () => true });
  stop();
  assert.equal(host.id, 'abc');
});

test('SendInput recibe estructuras INPUT correctas', () => {
  const sent = [];
  const i = new Input({ send: (b, n) => sent.push([b, n]), scan: () => 7, desktop: () => ({ x: -1920, y: 0, width: 3840, height: 1080 }) });
  i.handle({ kind: 'move', x: 0, y: 1 }, { x: 0, y: 0, width: 1920, height: 1080 });
  let [b, n] = sent.pop();
  assert.equal(b.length, 40 * n);
  assert.deepEqual([b.readUInt32LE(0), b.readInt32LE(8), b.readInt32LE(12), b.readUInt32LE(20)], [0, 32776, 65535, 0xc001]);
  i.handle({ kind: 'key', key: 'C', mods: ['ctrl'] }, {});
  [b, n] = sent.pop();
  assert.equal(n, 4);
  assert.deepEqual([0, 1, 2, 3].map((k) => [b.readUInt16LE(k * 40 + 8), b.readUInt32LE(k * 40 + 12)]), [[17, 0], [67, 0], [67, 2], [17, 2]]);
  i.handle({ kind: 'text', text: 'ñ' }, {});
  [b] = sent.pop();
  assert.deepEqual([b.readUInt16LE(10), b.readUInt32LE(12), b.readUInt32LE(52)], [0xf1, 4, 6]);
  i.handle({ kind: 'down', button: 0, x: 0, y: 0 }, { x: 0, y: 0, width: 10, height: 10 });
  i.releaseAll();
  assert.equal(sent.pop()[0].readUInt32LE(20), 4);
});

test('un PC bloqueado no deja al Mac esperando para siempre', { timeout: 9000 }, async () => {
  const frozen = require('net').createServer((s) => s.on('error', () => {}));
  await new Promise((r) => frozen.listen(0, '127.0.0.1', r));
  await assert.rejects(new Connection({ ...pc, address: '127.0.0.1', port: frozen.address().port }).open(), /no responde/);
  frozen.close();
});

test('el botón se suelta aunque el hilo principal esté parado', async () => {
  // Como al pulsar en la barra de título: el hilo principal no sigue hasta que se suelta.
  const flags = new Int32Array(new SharedArrayBuffer(8));
  const thread = new InputThread('recorder', path.join(__dirname, 'input-recorder.js'));
  thread.worker.postMessage(['use', flags]);
  const box = { x: 0, y: 0, width: 10, height: 10 };
  thread.handle({ kind: 'down', button: 0, x: 0, y: 0 }, box);
  assert.notEqual(Atomics.wait(flags, 0, 0, 5000), 'timed-out'); // pulsado
  assert.notEqual(Atomics.wait(flags, 1, 0, 3000), 'timed-out'); // soltado, sin volver al bucle
  thread.releaseAll();
  await thread.worker.terminate();
});

test('mantener pulsado no se corta y Esc solo va a un menú propio', () => {
  let now = 1000, own = false;
  const sent = [];
  const native = { send: (b) => sent.push(b), scan: () => 0, desktop: () => ({ x: 0, y: 0, width: 9, height: 9 }), ownsFocus: () => own };
  const i = new Input(native), g = new Guard(i, native, () => now);
  g.alive('handle'); i.handle({ kind: 'down', button: 0, x: 0, y: 0 }, { x: 0, y: 0, width: 9, height: 9 });
  for (let k = 0; k < 100; k++) { now += 100; g.alive('beat'); g.check(); }
  assert.equal(i.pressed.size, 1);
  now += 600; g.check();
  assert.equal(i.pressed.size, 0);
  sent.length = 0;
  g.alive('handle'); now += 600; g.check();
  assert.equal(sent.length, 0);
  own = true; g.check();
  assert.equal(sent.pop().readUInt16LE(8), 0x1b);
});

test('lee la acción de la tapa en cualquier idioma', () => {
  assert.equal(parseLid('  Índice de configuración de corriente alterna actual: 0x00000000\r\n  Índice de configuración de corriente continua actual: 0x00000001\r\n'), 0);
  assert.equal(parseLid('nada'), null);
});
