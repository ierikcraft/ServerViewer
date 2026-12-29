'use strict';
const fs = require('fs');
const path = require('path');

// koffi solo instala el binario del sistema donde se compila; el de Windows se baja aparte
// con `npm run vendor` y tiene que ser de la misma versión.
const koffi = path.join(__dirname, 'vendor', 'node_modules', '@koromix', 'koffi-win32-x64');
if (process.argv.includes('--win')) {
  const want = require('./node_modules/koffi/package.json').version;
  const have = fs.existsSync(koffi) && JSON.parse(fs.readFileSync(path.join(koffi, 'package.json'))).version;
  if (have !== want) throw new Error(`Falta koffi-win32-x64 ${want}: ejecuta "npm run vendor"`);
}

// Una lista por plataforma que solo excluye equivale a «todo lo demás», así que cada una lo repite.
const ONLY = ['src/**', 'package.json'];

module.exports = {
  appId: 'com.serverviewer.app',
  productName: 'ServerViewer',
  electronLanguages: ['es', 'en', 'en-US'],
  afterPack: './build/after-pack.js',
  npmRebuild: false, // node-pty y koffi ya traen binarios compilados
  files: [...ONLY, '!**/*.{pdb,map}', '!node_modules/koffi/{doc,vendor}/**', '!node_modules/node-pty/{deps,src,third_party}/**'],
  mac: {
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }],
    category: 'public.app-category.utilities',
    identity: '-', // firma local: sin cuenta de pago de Apple
    hardenedRuntime: false,
    files: [...ONLY, '!node_modules/{node-pty,koffi,@koromix}/**'], // el visor no los usa
    artifactName: 'ServerViewer-Mac-${arch}.${ext}',
    extendInfo: { NSLocalNetworkUsageDescription: 'ServerViewer busca tu PC en esta red y se conecta a él.' },
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    asar: false, // la consola de Windows lanza procesos auxiliares desde archivos reales
    files: [...ONLY, '!node_modules/node-pty/prebuilds/{darwin-*,win32-arm64}/**', '!node_modules/@koromix/koffi-darwin-*/**',
      { from: 'vendor/node_modules/@koromix/koffi-win32-x64', to: 'node_modules/@koromix/koffi-win32-x64' }],
    artifactName: 'ServerViewer-Windows.${ext}',
  },
  nsis: {
    oneClick: true, perMachine: true, runAfterFinish: true, // el cortafuegos exige administrador
    include: 'build/installer.nsh', language: 3082, installerLanguages: ['es_ES'], differentialPackage: false,
  },
};
