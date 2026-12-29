'use strict';
const fs = require('fs');
const path = require('path');

/** Un nombre que llega por la red nunca puede salirse de su carpeta. */
function safeName(name) {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' || /[\/\\\0]/.test(name)) {
    throw new Error('Ese nombre no es válido');
  }
  if (process.platform === 'win32' && /[<>:"|?*\x00-\x1f]/.test(name)) {
    throw new Error('Windows no permite < > : " | ? * en los nombres');
  }
  return name;
}

/** "foto.png" -> "foto (2).png" si ya existe; nunca sobrescribe. */
async function freePath(dir, name) {
  const { name: base, ext } = path.parse(safeName(name));
  for (let n = 1; ; n++) {
    const candidate = path.join(dir, n === 1 ? name : `${base} (${n})${ext}`);
    try { await fs.promises.lstat(candidate); } catch (err) {
      if (err.code === 'ENOENT') return candidate;
      throw err;
    }
  }
}

module.exports = { safeName, freePath };
