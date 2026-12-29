'use strict';
// Hilo del ratón y el teclado. Va aparte porque Windows detiene el hilo principal
// mientras hay un botón pulsado sobre el borde de una ventana de ServerViewer (o su
// menú abierto): si «soltar» dependiera de ese hilo, no llegaría nunca.
const { parentPort, workerData } = require('worker_threads');
const { Input, Guard } = require('./input');

const native = require(workerData.file)[workerData.name]();
const input = new Input(native);
const guard = new Guard(input, native);
parentPort.on('message', ([action, ...args]) => {
  guard.alive(action);
  if (action !== 'beat') input[action](...args);
});
setInterval(() => guard.check(), 100);
