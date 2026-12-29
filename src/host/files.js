'use strict';
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { safeName, freePath } = require('../shared/names');
const { randomHex } = require('../shared/secure');

const HIDDEN = /^(\.|desktop\.ini$|thumbs\.db$|ntuser\.|\$recycle\.bin$|system volume information$|pagefile\.sys$|swapfile\.sys$|hiberfil\.sys$|dumpstack\.log)/i;

const REASONS = {
  ENOENT: 'Ya no existe',
  EACCES: 'Windows no da permiso para esto',
  EPERM: 'Windows no da permiso para esto',
  EBUSY: 'Otro programa lo está usando',
  ENOTDIR: 'No es una carpeta',
  EEXIST: 'Ya existe algo con ese nombre',
  ENOSPC: 'No queda espacio en el disco',
};
const explain = (err) => REASONS[err.code] || err.message;

function absolute(p) {
  const full = /^[a-z]:$/i.test(p) ? `${p}\\` : p; // "C:" a secas
  if (typeof full !== 'string' || !path.isAbsolute(full)) throw new Error('Escribe una ruta completa, como C:\\Users');
  return path.normalize(full);
}

async function list(params) {
  const dir = absolute(params.path);
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const items = await Promise.all(entries.map(async (entry) => {
    const full = path.join(dir, entry.name);
    const link = entry.isSymbolicLink();
    let stat = null;
    try { stat = await fs.promises.stat(full); } catch { if (link) return null; }
    return {
      name: entry.name,
      path: full,
      dir: stat ? stat.isDirectory() : entry.isDirectory(),
      link,
      hidden: HIDDEN.test(entry.name),
      size: stat && stat.isFile() ? stat.size : null,
      modified: stat ? stat.mtimeMs : null,
    };
  }));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, entries: items.filter(Boolean) };
}

async function drives() {
  if (process.platform !== 'win32') return [{ name: 'Disco', path: '/' }];
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const found = await Promise.all(letters.map((l) => Promise.race([
    fs.promises.access(`${l}:\\`).then(() => ({ name: `Disco ${l}:`, path: `${l}:\\` }), () => null),
    new Promise((r) => setTimeout(r, 1500, null)), // unidades de red caídas
  ])));
  return found.filter(Boolean);
}

async function mkdir(params) {
  const target = path.join(absolute(params.dir), safeName(params.name));
  // `reuse` sirve al subir carpetas: mezcla con la existente.
  try { await fs.promises.mkdir(target); } catch (err) {
    if (!(params.reuse && err.code === 'EEXIST' && (await fs.promises.stat(target)).isDirectory())) throw err;
  }
  return { path: target };
}

async function rename(params) {
  const from = absolute(params.path);
  const to = path.join(path.dirname(from), safeName(params.name));
  if (from === to) return { path: to };
  const onlyCase = from.toLowerCase() === to.toLowerCase();
  if (!onlyCase && await fs.promises.lstat(to).then(() => true, () => false)) {
    throw Object.assign(new Error(), { code: 'EEXIST' });
  }
  await fs.promises.rename(from, to);
  return { path: to };
}

async function send(filePath, res) {
  const handle = await fs.promises.open(absolute(filePath), 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('No es un archivo');
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': stat.size });
    if (stat.size === 0) { res.end(); return; }
    // `end` fija el tamaño aunque el archivo crezca mientras se envía.
    await pipeline(handle.createReadStream({ end: stat.size - 1, autoClose: false, highWaterMark: 1 << 18 }), res);
  } finally { await handle.close(); }
}

async function receive(dir, name, req, accept) {
  const folder = absolute(dir);
  safeName(name);
  const temp = path.join(folder, `.${randomHex(6)}.svpart`);
  const handle = await fs.promises.open(temp, 'wx');
  try {
    accept(); // la carpeta admite el archivo: que empiece a llegar
    await pipeline(req, handle.createWriteStream());
    const target = await freePath(folder, name);
    await fs.promises.rename(temp, target);
    return { path: target };
  } catch (err) {
    await handle.close().catch(() => {});
    await fs.promises.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
}

module.exports = { list, drives, mkdir, rename, send, receive, explain, absolute };
