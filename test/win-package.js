'use strict';
// Comprueba desde el Mac que el paquete de Windows encuentra sus binarios:
// se finge la plataforma y se mira qué archivo intenta abrir cada módulo.
const path = require('path');
const fs = require('fs');
const modules = path.join(__dirname, '..', 'dist', 'win-unpacked', 'resources', 'app', 'node_modules');
Object.defineProperty(process, 'platform', { value: 'win32' });
Object.defineProperty(process, 'arch', { value: 'x64' });
const opened = [];
process.dlopen = (_module, file) => { opened.push(path.resolve(file)); throw new Error('simulado'); };
const attempt = (fn) => { try { fn(); } catch {} };
attempt(() => require(path.join(modules, 'koffi')));
attempt(() => require(path.join(modules, 'node-pty/lib/utils')).loadNativeModule('conpty'));
for (const want of ['koffi-win32-x64', path.join('win32-x64', 'conpty.node')]) {
  const hit = opened.find((f) => f.includes(want) && fs.existsSync(f));
  console.log(hit ? '✔' : '✖', want, hit ? path.relative(modules, hit) : 'no se encuentra');
  if (!hit) process.exitCode = 1;
}
