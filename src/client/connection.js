'use strict';
const https = require('https');
const tls = require('tls');
const crypto = require('crypto');
const fs = require('fs');
const { EventEmitter } = require('events');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const WebSocket = require('ws');
const secure = require('../shared/secure');

const PAIR_ERRORS = {
  'bad-code': 'El código no coincide. Míralo otra vez en el PC.',
  'too-many': 'Demasiados intentos. Espera un minuto y vuelve a probar.',
};

// macOS responde esto cuando la app no tiene (todavía) permiso de Red local.
const BLOCKED = 'macOS no deja que ServerViewer use la red local. Si ha salido un aviso, pulsa Permitir. Si no, actívalo en Ajustes del Sistema > Privacidad y seguridad > Red local. Después vuelve a intentarlo.';
function explainNetwork(err) {
  if (process.platform === 'darwin' && err.code === 'EHOSTUNREACH') return BLOCKED;
  if (err.code === 'ECONNREFUSED') return 'Ese equipo está en la red, pero ServerViewer no está abierto en él.';
  return `No se puede conectar con el PC (${err.code || err.message}).`;
}

/** Empareja con un PC y devuelve lo necesario para reconectar sin código. */
function pair({ address, port }, code, deviceName) {
  return new Promise((resolve, reject) => {
    // El certificado aún no se conoce: lo valida la prueba del código, que lo incluye.
    const ws = new WebSocket(`wss://${address}:${port}/pair`, { rejectUnauthorized: false, handshakeTimeout: 5000 });
    let der, facts, key, host;
    const fail = (message, reason) => { ws.terminate(); reject(Object.assign(new Error(message), { reason })); };
    const timer = setTimeout(() => fail('El PC no responde.'), 12000);
    ws.on('upgrade', (res) => { der = res.socket.getPeerCertificate().raw; });
    ws.on('error', (err) => fail(explainNetwork(err)));
    ws.on('close', () => { clearTimeout(timer); reject(new Error('El PC cerró la conexión.')); });
    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.error) return fail(PAIR_ERRORS[msg.error] || 'El PC rechazó la conexión.', msg.error);
        if (!facts) {
          host = { id: String(msg.hostId), name: String(msg.name).slice(0, 64) };
          facts = {
            serverNonce: String(msg.serverNonce), clientNonce: secure.randomHex(),
            fingerprint: secure.sha256(der), hostId: host.id,
          };
          key = await secure.codeKey(code, facts.serverNonce);
          ws.send(JSON.stringify({
            clientNonce: facts.clientNonce, name: deviceName, proof: secure.proof(key, 'client', facts),
          }));
          return;
        }
        if (!secure.sameText(msg.proof, secure.proof(key, 'server', facts))) {
          return fail('Ese equipo no ha demostrado ser tu PC.');
        }
        resolve({ ...host, address, port, cert: secure.derToPem(der), token: msg.token });
        ws.close();
      } catch (err) { fail(err.message); }
    });
  });
}

/**
 * Solo entrega el socket si el PC presenta exactamente el certificado guardado al
 * emparejar. Hasta entonces no sale nada por él, tampoco el token.
 * (No vale `ca:`: BoringSSL, el TLS de Electron, no admite un certificado hoja como raíz.)
 */
class PinnedAgent extends https.Agent {
  constructor(pem) {
    super({ keepAlive: false, maxCachedSessions: 0 });
    this.patience = 5000;
    this.expected = new crypto.X509Certificate(pem).raw;
  }
  createConnection(options, done) {
    const socket = tls.connect({ ...options, session: undefined, rejectUnauthorized: false });
    const failed = (err) => done(err);
    socket.once('error', failed);
    // Un PC bloqueado acepta la conexión pero nunca contesta: sin límite se esperaría para siempre.
    const timer = setTimeout(() => socket.destroy(new Error('El PC no responde.')), this.patience);
    socket.once('close', () => clearTimeout(timer));
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const raw = socket.getPeerCertificate().raw;
      if (!raw || !raw.equals(this.expected)) { socket.destroy(new Error('El certificado del PC no coincide')); return; }
      socket.off('error', failed);
      done(null, socket);
    });
  }
}

/** Una conexión viva con un PC ya emparejado. Solo acepta su certificado exacto. */
class Connection extends EventEmitter {
  constructor(pc) {
    super();
    this.pc = pc;
    this.calls = new Map();
    this.nextId = 1;
    this.options = {
      agent: new PinnedAgent(pc.cert),
      headers: { authorization: `Bearer ${pc.token}` },
    };
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = this.ws = new WebSocket(`wss://${this.pc.address}:${this.pc.port}/session`,
        { ...this.options, handshakeTimeout: 5000, maxPayload: 64 * 1024 * 1024 });
      const alive = () => {
        clearTimeout(this.watchdog);
        this.watchdog = setTimeout(() => ws.terminate(), 20000);
      };
      ws.on('open', () => { alive(); resolve(); });
      ws.on('ping', alive);
      ws.on('unexpected-response', (_req, res) => {
        ws.terminate();
        reject(Object.assign(new Error('Este PC ya no reconoce tu Mac.'), { revoked: res.statusCode === 401 }));
      });
      ws.on('error', reject);
      ws.on('message', (raw) => {
        alive();
        const msg = JSON.parse(raw);
        if (msg.type !== 'response') return this.emit('message', msg);
        const call = this.calls.get(msg.id);
        this.calls.delete(msg.id);
        if (msg.error) call?.reject(new Error(msg.error)); else call?.resolve(msg.result);
      });
      ws.on('close', (code) => {
        clearTimeout(this.watchdog);
        for (const c of this.calls.values()) c.reject(new Error('Se ha perdido la conexión'));
        this.calls.clear();
        reject(new Error('El PC cerró la conexión.'));
        this.emit('close', code === 4001);
      });
    });
  }

  close() { this.ws?.terminate(); }

  send(msg) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg)); }

  request(method, params) {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Sin conexión con el PC'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.calls.set(id, { resolve, reject });
      this.send({ type: 'request', id, method, params });
    });
  }

  http(method, headers, signal) {
    const encoded = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, encodeURIComponent(v)]));
    return https.request({
      host: this.pc.address, port: this.pc.port, path: '/file', method, signal,
      ...this.options, headers: { ...this.options.headers, ...encoded },
    });
  }

  async download(remotePath, target, { onProgress = () => {}, signal } = {}) {
    const req = this.http('GET', { 'x-path': remotePath }, signal);
    const res = await new Promise((resolve, reject) => { req.on('response', resolve); req.on('error', reject); req.end(); });
    if (res.statusCode !== 200) throw new Error((await readJson(res)).error || 'No se pudo descargar');
    const part = `${target}.svpart`;
    try {
      await pipeline(res, counter(onProgress), fs.createWriteStream(part));
      await fs.promises.rename(part, target);
    } catch (err) { await fs.promises.rm(part, { force: true }); throw err; }
  }

  async upload(localPath, dir, name, { onProgress = () => {}, signal } = {}) {
    const { size } = await fs.promises.stat(localPath);
    const req = this.http('PUT', { 'x-dir': dir, 'x-name': name }, signal);
    req.setHeader('content-length', size);
    req.setHeader('expect', '100-continue');
    const response = new Promise((resolve, reject) => { req.on('response', resolve); req.on('error', reject); });
    // Los datos salen cuando el PC acepta; si no acepta, responde con el motivo.
    const accepted = new Promise((resolve) => req.on('continue', () => resolve(true)));
    req.flushHeaders();
    if (await Promise.race([accepted, response.then(() => false)])) {
      if (size) await pipeline(fs.createReadStream(localPath, { end: size - 1, highWaterMark: 1 << 18 }), counter(onProgress), req);
      else req.end();
    }
    const res = await response;
    const body = await readJson(res);
    req.destroy();
    if (res.statusCode !== 200) throw new Error(body.error || 'No se pudo subir');
    return body;
  }
}

function counter(onProgress) {
  return new Transform({
    transform(chunk, _enc, done) { onProgress(chunk.length); done(null, chunk); },
  });
}

async function readJson(res) {
  let text = '';
  for await (const chunk of res) text += chunk;
  try { return JSON.parse(text); } catch { return {}; }
}

module.exports = { pair, Connection, explainNetwork };
