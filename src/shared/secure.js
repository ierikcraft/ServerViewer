'use strict';
// Emparejamiento: el código demuestra a cada lado que habla con el otro, atado
// al certificado TLS, así que nadie en medio de la red puede suplantarlos.
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sin 0/O, 1/I/L
const CODE_LENGTH = 10; // ~49 bits, y además scrypt por intento

function newCode() {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

const normalizeCode = (code) => String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
const formatCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;
const isCode = (code) => normalizeCode(code).length === CODE_LENGTH;

function codeKey(code, serverNonce) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(normalizeCode(code), `serverviewer-pair-v1:${serverNonce}`, 32,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function proof(key, role, { serverNonce, clientNonce, fingerprint, hostId }) {
  return crypto.createHmac('sha256', key)
    .update(JSON.stringify([role, serverNonce, clientNonce, fingerprint, hostId]))
    .digest('hex');
}

function sameText(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

const randomHex = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const certFingerprint = (pem) => sha256(new crypto.X509Certificate(pem).raw);
const derToPem = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

async function createIdentity() {
  const { generate } = require('selfsigned');
  const notAfterDate = new Date();
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 20);
  const notBeforeDate = new Date(Date.now() - 2 * 86400e3); // tolera relojes desajustados
  const pems = await generate([{ name: 'commonName', value: 'ServerViewer' }],
    { keyType: 'ec', curve: 'P-256', algorithm: 'sha256', notBeforeDate, notAfterDate });
  return { id: randomHex(8), key: pems.private, cert: pems.cert };
}

module.exports = {
  newCode, normalizeCode, formatCode, isCode, codeKey, proof, sameText,
  randomHex, sha256, certFingerprint, derToPem, createIdentity,
};
