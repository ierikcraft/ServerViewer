'use strict';
const https = require('https');
const { EventEmitter } = require('events');
const { WebSocketServer } = require('ws');
const secure = require('../shared/secure');
const files = require('./files');

const MAX_FAILS_PER_MINUTE = 10;
const HEARTBEAT = 8000;

/**
 * Servidor del PC. No depende de Electron: lo que toca el sistema
 * (pantalla, ratón, consola) llega en `deps`, para poder probarlo aparte.
 */
class HostServer extends EventEmitter {
  constructor({ identity, name, devices, saveDevices, deps }) {
    super();
    Object.assign(this, { identity, name, devices, saveDevices, deps });
    this.code = secure.newCode();
    this.fingerprint = secure.certFingerprint(identity.cert);
    this.sessions = new Set();
    this.fails = [];
  }

  async listen(port) {
    this.http = https.createServer({ key: this.identity.key, cert: this.identity.cert, minVersion: 'TLSv1.3' },
      (req, res) => this.onRequest(req, res));
    this.http.on('checkContinue', (req, res) => this.onRequest(req, res));
    this.http.requestTimeout = 0; // los archivos grandes tardan
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
    this.http.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    this.http.on('tlsClientError', () => {});
    for (let p = port; ; p++) {
      try {
        await new Promise((resolve, reject) => {
          this.http.once('error', reject);
          this.http.listen(p, () => { this.http.off('error', reject); resolve(); });
        });
        break;
      } catch (err) {
        if (err.code !== 'EADDRINUSE' || p >= port + 10) throw err;
      }
    }
    this.port = this.http.address().port;
    this.heartbeat = setInterval(() => {
      for (const s of this.sessions) {
        if (!s.alive) { s.ws.terminate(); continue; }
        s.alive = false;
        s.ws.ping();
      }
    }, HEARTBEAT);
    return this.port;
  }

  close() {
    clearInterval(this.heartbeat);
    for (const s of this.sessions) s.ws.terminate();
    this.http?.close();
    this.http?.closeAllConnections();
  }

  renewCode() { this.code = secure.newCode(); this.emit('change'); }

  revoke(deviceId) {
    this.devices = this.devices.filter((d) => d.id !== deviceId);
    this.saveDevices(this.devices);
    for (const s of this.sessions) if (s.device.id === deviceId) s.ws.close(4001, 'revoked');
    this.emit('change');
  }

  authenticate(req) {
    if (req.headers.origin) return null; // ninguna web puede hablar con el servidor
    const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '')?.[1];
    if (!token) return null;
    const hash = secure.sha256(token);
    return this.devices.find((d) => secure.sameText(d.tokenHash, hash)) || null;
  }

  onUpgrade(req, socket, head) {
    socket.on('error', () => {});
    const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    if (req.headers.origin) return refuse('403 Forbidden');
    if (req.url === '/pair') return this.wss.handleUpgrade(req, socket, head, (ws) => this.onPair(ws));
    if (req.url === '/session') {
      const device = this.authenticate(req);
      if (!device) return refuse('401 Unauthorized');
      return this.wss.handleUpgrade(req, socket, head, (ws) => this.onSession(ws, device));
    }
    refuse('404 Not Found');
  }

  // ---- Emparejar ----
  onPair(ws) {
    const serverNonce = secure.randomHex();
    const hostId = this.identity.id;
    const fail = (error) => { ws.send(JSON.stringify({ error })); ws.close(); };
    ws.on('error', () => {});
    const timer = setTimeout(() => ws.terminate(), 15000);
    ws.on('close', () => clearTimeout(timer));

    const now = Date.now();
    this.fails = this.fails.filter((t) => now - t < 60000);
    if (this.fails.length >= MAX_FAILS_PER_MINUTE) return fail('too-many');

    ws.once('message', async (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (!/^[0-9a-f]{64}$/.test(msg.clientNonce)) return fail('bad-request');
        // Cuenta como fallo hasta que se demuestre lo contrario: así los intentos
        // en paralelo tampoco se saltan el límite.
        if (this.fails.length >= MAX_FAILS_PER_MINUTE) return fail('too-many');
        const attempt = Date.now();
        this.fails.push(attempt);
        const code = this.code;
        const key = await secure.codeKey(code, serverNonce);
        const facts = { serverNonce, clientNonce: msg.clientNonce, fingerprint: this.fingerprint, hostId };
        if (code !== this.code || !secure.sameText(msg.proof, secure.proof(key, 'client', facts))) return fail('bad-code');
        this.fails.splice(this.fails.indexOf(attempt), 1);
        const token = secure.randomHex();
        const device = {
          id: secure.randomHex(8), name: String(msg.name || 'Mac').slice(0, 64),
          tokenHash: secure.sha256(token), added: Date.now(),
        };
        this.devices = [...this.devices, device];
        this.saveDevices(this.devices);
        ws.send(JSON.stringify({ proof: secure.proof(key, 'server', facts), token }));
        ws.close();
        this.renewCode(); // cada código sirve una sola vez
      } catch { ws.terminate(); }
    });
    ws.send(JSON.stringify({ hostId, name: this.name, serverNonce }));
  }

  // ---- Sesión ----
  onSession(ws, device) {
    const session = {
      ws, device, alive: true, terminals: new Map(), screen: null,
      send: (msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); },
    };
    this.sessions.add(session);
    ws.on('pong', () => { session.alive = true; });
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      session.alive = true;
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      try { this.onMessage(session, msg); } catch (err) { console.error('[session]', err); }
    });
    ws.on('close', () => {
      this.sessions.delete(session);
      session.screen?.stop();
      for (const t of session.terminals.values()) { try { t.kill(); } catch {} }
      this.deps.input.releaseAll();
      this.emit('change');
    });
    session.send({ type: 'hello', name: this.name, platform: process.platform, locked: !!this.deps.isLocked?.() });
    this.emit('session', device);
    this.emit('change');
  }

  broadcast(msg) { for (const s of this.sessions) s.send(msg); }

  onMessage(session, msg) {
    switch (msg.type) {
      case 'screen:start':
        session.screen?.stop();
        session.screen = this.deps.createScreen(session.send, msg.display);
        break;
      case 'screen:stop':
        session.screen?.stop();
        session.screen = null;
        this.deps.input.releaseAll();
        break;
      case 'rtc': session.screen?.signal(msg.data); break;
      case 'input': if (session.screen) this.deps.input.handle(msg.event, session.screen.bounds()); break;
      case 'term:open': this.openTerminal(session, msg); break;
      case 'term:data': session.terminals.get(msg.id)?.write(String(msg.data)); break;
      case 'term:resize': session.terminals.get(msg.id)?.resize(size(msg.cols, 80), size(msg.rows, 24)); break;
      case 'term:close': session.terminals.get(msg.id)?.kill(); break;
      case 'request': this.onCall(session, msg); break;
    }
  }

  openTerminal(session, msg) {
    const id = String(msg.id);
    if (session.terminals.has(id) || session.terminals.size >= 8) return;
    let term;
    try { term = this.deps.spawnShell(size(msg.cols, 80), size(msg.rows, 24)); } catch (err) {
      return session.send({ type: 'term:exit', id, error: err.message });
    }
    session.terminals.set(id, term);
    term.onData((data) => {
      session.send({ type: 'term:data', id, data });
      if (session.ws.bufferedAmount > 2e6 && !term.held) { // salida masiva: esperar a la red
        term.held = true;
        term.pause();
        const wait = setInterval(() => {
          if (session.ws.bufferedAmount > 2e5 && session.ws.readyState === session.ws.OPEN) return;
          clearInterval(wait);
          term.held = false;
          try { term.resume(); } catch {}
        }, 20);
      }
    });
    term.onExit(({ exitCode }) => {
      session.terminals.delete(id);
      session.send({ type: 'term:exit', id, code: exitCode });
    });
  }

  async onCall(session, { id, method, params = {} }) {
    const calls = {
      places: async () => ({ places: this.deps.places(), drives: await files.drives() }),
      list: files.list,
      mkdir: files.mkdir,
      rename: files.rename,
      trash: async (p) => { await this.deps.trash(files.absolute(p.path)); return {}; },
      'clipboard:read': async () => ({ text: this.deps.clipboard.read() }),
      'clipboard:write': async (p) => { this.deps.clipboard.write(String(p.text)); return {}; },
    };
    try {
      if (!Object.hasOwn(calls, method)) throw new Error('Esta versión de ServerViewer no sabe hacer eso');
      session.send({ type: 'response', id, result: await calls[method](params) });
    } catch (err) { session.send({ type: 'response', id, error: files.explain(err) }); }
  }

  // ---- Archivos (HTTPS, un archivo por petición) ----
  async onRequest(req, res) {
    const reply = (status, body) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      if (!this.authenticate(req)) return reply(401, { error: 'No autorizado' });
      const header = (h) => decodeURIComponent(req.headers[h] || '');
      if (req.method === 'GET' && req.url === '/file') return await files.send(header('x-path'), res);
      if (req.method === 'PUT' && req.url === '/file') {
        return reply(200, await files.receive(header('x-dir'), header('x-name'), req, () => res.writeContinue()));
      }
      reply(404, { error: 'No existe' });
    } catch (err) { reply(400, { error: files.explain(err) }); }
  }
}

const size = (n, fallback) => (Number.isInteger(n) && n > 0 && n < 1000 ? n : fallback);

module.exports = { HostServer };
