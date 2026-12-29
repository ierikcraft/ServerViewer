'use strict';
// macOS asocia el permiso de «Red local» al LC_UUID del ejecutable, y todas las apps
// hechas con la misma versión de Electron comparten el mismo. Cada ejecutable recibe
// uno propio y estable, antes de firmar.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MH_MAGIC_64 = 0xfeedfacf, LC_UUID = 0x1b;

function setUuid(file, seed) {
  const fd = fs.openSync(file, 'r+');
  try {
    const header = Buffer.alloc(32);
    fs.readSync(fd, header, 0, 32, 0);
    if (header.readUInt32LE(0) !== MH_MAGIC_64) throw new Error(`${file}: no es Mach-O de 64 bits`);
    const commands = Buffer.alloc(header.readUInt32LE(20));
    fs.readSync(fd, commands, 0, commands.length, 32);
    for (let i = 0, at = 0; i < header.readUInt32LE(16); i++) {
      if (commands.readUInt32LE(at) === LC_UUID) {
        const uuid = crypto.createHash('sha256').update(seed).digest().subarray(0, 16);
        uuid[6] = (uuid[6] & 0x0f) | 0x50; // forma de UUID v5
        uuid[8] = (uuid[8] & 0x3f) | 0x80;
        fs.writeSync(fd, uuid, 0, 16, 32 + at + 8);
        return;
      }
      at += commands.readUInt32LE(at + 4);
    }
    throw new Error(`${file}: sin LC_UUID`);
  } finally { fs.closeSync(fd); }
}

module.exports = async ({ appOutDir, arch, electronPlatformName, packager }) => {
  if (electronPlatformName !== 'darwin') return;
  const contents = path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents');
  const executables = [path.join(contents, 'MacOS', packager.appInfo.productFilename)];
  const frameworks = path.join(contents, 'Frameworks');
  for (const name of fs.readdirSync(frameworks)) {
    if (name.endsWith('.app')) executables.push(path.join(frameworks, name, 'Contents', 'MacOS', name.slice(0, -4)));
  }
  for (const file of executables) setUuid(file, `${packager.appInfo.id}:${arch}:${path.basename(file)}`);
};
