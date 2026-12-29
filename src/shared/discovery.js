'use strict';
const dgram = require('dgram');
const os = require('os');

const UDP_PORT = 47820;
const TCP_PORT = 47821;
const QUERY = 'serverviewer:find:1';

/** El PC responde a quien pregunte en la red local. Solo da nombre, id y puerto. */
function startResponder(info, port = UDP_PORT) {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', (err) => console.error('[discovery]', err.message));
  socket.on('message', (msg, from) => {
    if (msg.toString() !== QUERY) return;
    socket.send(JSON.stringify({ sv: 1, ...info() }), from.port, from.address, () => {});
  });
  socket.bind(port);
  return () => { try { socket.close(); } catch {} };
}

function broadcastAddresses() {
  const out = new Set(['255.255.255.255', '127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const mask = i.netmask.split('.').map(Number);
      out.add(i.address.split('.').map((n, k) => (Number(n) | (~mask[k] & 255))).join('.'));
    }
  }
  return [...out];
}

/** Busca PCs. Termina antes si `until(host)` devuelve true. */
function findHosts({ timeout = 1800, until, port = UDP_PORT } = {}) {
  return new Promise((resolve) => {
    const hosts = new Map();
    const socket = dgram.createSocket('udp4');
    let timer, repeat;
    const finish = () => {
      clearTimeout(timer); clearInterval(repeat);
      try { socket.close(); } catch {}
      resolve([...hosts.values()]);
    };
    socket.on('error', finish);
    socket.on('message', (msg, from) => {
      let data;
      try { data = JSON.parse(msg); } catch { return; }
      if (data?.sv !== 1 || typeof data.id !== 'string' || !Number.isInteger(data.port)) return;
      if (hosts.has(data.id) || hosts.size > 50) return;
      const host = { id: data.id, name: String(data.name).slice(0, 64), address: from.address, port: data.port };
      hosts.set(host.id, host);
      if (until?.(host)) finish();
    });
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const ask = () => {
        for (const a of broadcastAddresses()) { try { socket.send(QUERY, port, a, () => {}); } catch {} }
      };
      ask();
      repeat = setInterval(ask, 500);
      timer = setTimeout(finish, timeout);
    });
  });
}

module.exports = { UDP_PORT, TCP_PORT, startResponder, findHosts };
