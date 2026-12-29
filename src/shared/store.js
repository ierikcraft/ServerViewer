'use strict';
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

/** Un JSON en la carpeta de datos, escrito de golpe para que un apagón no lo rompa. */
class Store {
  constructor(name, defaults) {
    this.file = path.join(app.getPath('userData'), name);
    this.data = { ...defaults };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('[store]', err.message);
        try { fs.copyFileSync(this.file, `${this.file}.bak`); } catch {}
      }
    }
  }
  set(values) {
    Object.assign(this.data, values);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }
}

// Secretos cifrados con la cuenta del usuario (DPAPI en Windows, Llavero en Mac).
const seal = (text) => safeStorage.encryptString(text).toString('base64');
const unseal = (text) => safeStorage.decryptString(Buffer.from(text, 'base64'));

module.exports = { Store, seal, unseal };
