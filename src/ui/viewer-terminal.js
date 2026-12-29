'use strict';
const terminal = (() => {
  let term = null, fit = null, id = null, count = 0;

  function create() {
    term = new Terminal({
      fontFamily: 'Menlo, monospace', fontSize: 13, cursorBlink: true, scrollback: 8000, macOptionIsMeta: false,
      theme: { background: '#10191d', foreground: '#dbe6e9', cursor: '#6fc3cd', selectionBackground: '#2f5d66' },
    });
    fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open($('term'));
    term.onData((data) => {
      if (id) sv.send({ type: 'term:data', id, data });
      else if (data === '\r' && app.connected()) launch();
    });
    term.onResize(({ cols, rows }) => { if (id) sv.send({ type: 'term:resize', id, cols, rows }); });
    new ResizeObserver(() => { if (!$('terminal').hidden) fit.fit(); }).observe($('term'));
  }
  function launch() {
    id = `t${Date.now()}-${++count}`;
    term.reset();
    fit.fit();
    sv.send({ type: 'term:open', id, cols: term.cols, rows: term.rows });
  }
  function ended(text) { id = null; term?.write(`\r\n\x1b[33m${text}\x1b[0m\r\n`); }

  return {
    show() {
      if (!app.connected()) return;
      if (!term) create();
      if (!id) launch();
      fit.fit();
      term.focus();
    },
    message(msg) {
      if (msg.id !== id) return;
      if (msg.type === 'term:data') term.write(msg.data);
      if (msg.type === 'term:exit') ended(msg.error ? `No se ha podido abrir la consola: ${msg.error}` : 'La consola se ha cerrado. Pulsa Intro para abrir otra.');
    },
    lost() { if (id) ended('Se ha perdido la conexión. Al volver se abrirá una consola nueva.'); },
    reset() { id = null; term?.reset(); },
  };
})();
