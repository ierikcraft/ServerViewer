'use strict';
const path = require('path');
const { Worker } = require('worker_threads');
// Ratón y teclado de Windows con SendInput. Cada evento es un INPUT de 40 bytes (x64).
const INPUT_SIZE = 40;
const MOUSE = { move: 0x1, wheel: 0x800, hwheel: 0x1000, virtualDesk: 0x4000, absolute: 0x8000 };
const BUTTONS = [ // [bajar, soltar] según MouseEvent.button
  [0x2, 0x4], [0x20, 0x40], [0x8, 0x10],
];
const STALLED = 500; // ms sin señales del hilo principal
const KEY = { extended: 0x1, up: 0x2, unicode: 0x4 };

const VK = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0d, Pause: 0x13, CapsLock: 0x14, Escape: 0x1b, Space: 0x20,
  PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24, ArrowLeft: 0x25, ArrowUp: 0x26,
  ArrowRight: 0x27, ArrowDown: 0x28, PrintScreen: 0x2c, Insert: 0x2d, Delete: 0x2e, Win: 0x5b,
  '+': 0xbb, '=': 0xbb, ',': 0xbc, '-': 0xbd, '.': 0xbe, '/': 0xbf,
};
for (let i = 1; i <= 24; i++) VK[`F${i}`] = 0x6f + i;
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') VK[c] = c.charCodeAt(0);
const EXTENDED = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2c, 0x2d, 0x2e, 0x5b]);
const MODS = { ctrl: 0x11, shift: 0x10, alt: 0x12, win: 0x5b };

function mouseInput(flags, dx = 0, dy = 0, data = 0) {
  const b = Buffer.alloc(INPUT_SIZE);
  b.writeInt32LE(dx, 8);
  b.writeInt32LE(dy, 12);
  b.writeInt32LE(data, 16);
  b.writeUInt32LE(flags, 20);
  return b;
}

function keyInput(vk, scan, flags) {
  const b = Buffer.alloc(INPUT_SIZE);
  b.writeUInt32LE(1, 0);
  b.writeUInt16LE(vk, 8);
  b.writeUInt16LE(scan, 10);
  b.writeUInt32LE(flags, 12);
  return b;
}

/** `native`: { send(buffer, n), scan(vk), desktop() -> {x,y,width,height} } en píxeles físicos. */
class Input {
  constructor(native) { this.native = native; this.pressed = new Set(); }

  emit(list) { if (list.length) this.native.send(Buffer.concat(list), list.length); }

  key(vk, up) {
    return keyInput(vk, this.native.scan(vk), (EXTENDED.has(vk) ? KEY.extended : 0) | (up ? KEY.up : 0));
  }

  mods(names, up) {
    const list = (Array.isArray(names) ? names : []).filter((m) => Object.hasOwn(MODS, m)).map((m) => this.key(MODS[m], up));
    return up ? list.reverse() : list;
  }

  moveTo(event, bounds) {
    const clamp = (n) => Math.min(1, Math.max(0, Number(n) || 0));
    const desk = this.native.desktop();
    const px = bounds.x + clamp(event.x) * (bounds.width - 1);
    const py = bounds.y + clamp(event.y) * (bounds.height - 1);
    return mouseInput(MOUSE.move | MOUSE.absolute | MOUSE.virtualDesk,
      Math.round(((px - desk.x) * 65535) / Math.max(1, desk.width - 1)),
      Math.round(((py - desk.y) * 65535) / Math.max(1, desk.height - 1)));
  }

  handle(event, bounds) {
    if (!event || !bounds) return;
    switch (event.kind) {
      case 'move': return this.emit([this.moveTo(event, bounds)]);
      case 'down': case 'up': {
        const button = BUTTONS[event.button];
        if (!button) return;
        const up = event.kind === 'up';
        if (up && !this.pressed.has(event.button)) return;
        if (up) this.pressed.delete(event.button); else this.pressed.add(event.button);
        return this.emit([
          this.moveTo(event, bounds),
          ...(up ? [] : this.mods(event.mods, false)),
          mouseInput(button[up ? 1 : 0]),
          ...(up ? this.mods(event.mods, true) : []),
        ]);
      }
      case 'wheel': {
        const amount = (n) => Math.max(-2400, Math.min(2400, Math.round(Number(n) || 0)));
        const dx = amount(event.dx), dy = amount(event.dy);
        return this.emit([
          ...this.mods(event.mods, false),
          ...(dy ? [mouseInput(MOUSE.wheel, 0, 0, dy)] : []),
          ...(dx ? [mouseInput(MOUSE.hwheel, 0, 0, dx)] : []),
          ...this.mods(event.mods, true),
        ]);
      }
      case 'key': {
        if (!Object.hasOwn(VK, event.key)) return;
        const vk = VK[event.key];
        return this.emit([...this.mods(event.mods, false), this.key(vk, false), this.key(vk, true), ...this.mods(event.mods, true)]);
      }
      case 'text': {
        const list = [];
        const text = String(event.text).slice(0, 2000);
        for (let i = 0; i < text.length; i++) {
          const unit = text.charCodeAt(i);
          list.push(keyInput(0, unit, KEY.unicode), keyInput(0, unit, KEY.unicode | KEY.up));
        }
        return this.emit(list);
      }
    }
  }

  /** Nada se queda pulsado si se corta la conexión. */
  releaseAll() {
    if (!this.pressed.size) return;
    this.emit([
      ...[...this.pressed].map((b) => mouseInput(BUTTONS[b][1])),
      ...['ctrl', 'shift', 'alt'].map((m) => this.key(MODS[m], true)),
    ]);
    this.pressed.clear();
  }

  /** Un movimiento mínimo enciende la pantalla si estaba apagada. */
  wake() { this.emit([mouseInput(MOUSE.move, 1, 0), mouseInput(MOUSE.move, -1, 0)]); }
}

/** Si el hilo principal deja de dar señales, deshace lo que lo tiene parado. */
class Guard {
  constructor(input, native, now = Date.now) {
    Object.assign(this, { input, native, now, last: now(), touched: 0 });
  }

  alive(action) {
    this.last = this.now();
    if (action === 'handle') this.touched = this.last;
    if (action === 'releaseAll') this.touched = 0;
  }

  check() {
    const now = this.now();
    if (!this.touched || now - this.last < STALLED) return;
    if (this.input.pressed.size) return this.input.releaseAll();
    // Sin botones pulsados solo puede ser un menú propio: Esc lo cierra. Nunca se envía a otra app.
    if (now - this.touched < 5000 && this.native.ownsFocus()) this.input.handle({ kind: 'key', key: 'Escape' }, {});
  }
}

/** Lo que usa el servidor: misma interfaz que Input, pero el trabajo lo hace el otro hilo. */
class InputThread {
  constructor(name, file = __filename) {
    this.worker = new Worker(path.join(__dirname, 'input-thread.js'), { workerData: { name, file } });
    this.worker.on('error', (err) => console.error('[input]', err));
    this.worker.unref();
  }

  post(...message) { this.worker.postMessage(message); }

  beat() { this.timer ??= setInterval(() => this.post('beat'), 100); }

  handle(event, bounds) { this.beat(); this.post('handle', event, bounds); }

  wake() { this.post('wake'); }

  releaseAll() { clearInterval(this.timer); this.timer = undefined; this.post('releaseAll'); }
}

function windowsNative() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t n, void *inputs, int size)');
  const MapVirtualKeyW = user32.func('uint32_t __stdcall MapVirtualKeyW(uint32_t code, uint32_t type)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
  const GetForegroundWindow = user32.func('void * __stdcall GetForegroundWindow()');
  const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *window, _Out_ uint32_t *pid)');
  return {
    ownsFocus() {
      const window = GetForegroundWindow(), pid = [0];
      if (window) GetWindowThreadProcessId(window, pid);
      return pid[0] === process.pid;
    },
    send: (buffer, n) => SendInput(n, buffer, INPUT_SIZE),
    scan: (vk) => MapVirtualKeyW(vk, 0),
    desktop: () => ({
      x: GetSystemMetrics(76), y: GetSystemMetrics(77), width: GetSystemMetrics(78), height: GetSystemMetrics(79),
    }),
  };
}

// Fuera de Windows (solo al desarrollar) no se mueve nada.
const devNative = () => ({ send() {}, scan: () => 0, ownsFocus: () => false, desktop: () => ({ x: 0, y: 0, width: 1920, height: 1080 }) });

module.exports = { Input, Guard, InputThread, windowsNative, devNative };
