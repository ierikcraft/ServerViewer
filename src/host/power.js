'use strict';
// Qué hace Windows al cerrar la tapa. Solo se toca "enchufado": con batería se
// sigue suspendiendo, para que no se caliente dentro de una mochila.
const { execFile } = require('child_process');
const path = require('path');

const BUTTONS = '4f971e89-eebd-4455-a8de-9e59040e7347';
const LID = '5ca83367-6e45-459f-a27b-476b1d01c936';
const EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'powercfg.exe');

const powercfg = (...args) => new Promise((resolve, reject) => {
  execFile(EXE, args, { windowsHide: true }, (err, stdout, stderr) =>
    (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout)));
});

/** La salida viene traducida, pero los dos últimos valores son siempre enchufado y batería. */
function parseLid(output) {
  const values = [...output.matchAll(/:\s*0x([0-9a-f]{8})\s*$/gim)].map((m) => parseInt(m[1], 16));
  return values.length >= 2 ? values[values.length - 2] : null;
}

async function getLid() {
  if (process.platform !== 'win32') return null;
  try { return parseLid(await powercfg('/qh', 'SCHEME_CURRENT', BUTTONS, LID)); } catch { return null; }
}

async function setLid(value) {
  await powercfg('/setacvalueindex', 'SCHEME_CURRENT', BUTTONS, LID, String(value));
  await powercfg('/setactive', 'SCHEME_CURRENT');
  if (await getLid() !== value) throw new Error('Windows no ha guardado el cambio');
}

module.exports = { getLid, setLid, parseLid };
