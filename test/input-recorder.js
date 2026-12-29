'use strict';
// Entrada simulada que avisa por memoria compartida cuando se pulsa y se suelta.
const { Input } = require('../src/host/input');
exports.recorder = () => {
  let flags;
  Input.prototype.use = (shared) => { flags = shared; };
  const raise = (i) => { Atomics.store(flags, i, 1); Atomics.notify(flags, i); };
  return {
    scan: () => 0, ownsFocus: () => false, desktop: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    send(buffer) {
      for (let o = 0; o < buffer.length; o += 40) {
        if (buffer.readUInt32LE(o)) continue;
        const f = buffer.readUInt32LE(o + 20);
        if (f & 0x2) raise(0);
        if (f & 0x4) raise(1);
      }
    },
  };
};
