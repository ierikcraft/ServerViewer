'use strict';
const remote = (() => {
  const video = $('video'), keys = $('keys'), note = $('stage-note');
  let pc = null, waiting = [], display, locked = false, running = false, moving = null, wheel = { x: 0, y: 0 }, restartTimer;

  const input = (event) => { if (running) sv.send({ type: 'input', event }); };
  function say(text, over = false) { note.textContent = text; note.classList.toggle('over', over); }
  function refreshNote() {
    if (!running) return;
    if (locked) say('Windows está bloqueado y no deja ver ni controlar la pantalla desde otra app.\nDesbloquéalo en el propio PC. Archivos y Comandos siguen funcionando.', true);
    else if (keys.classList.contains('live')) say('');
    else say('Abriendo la pantalla del PC…');
  }
  function closePeer() {
    pc?.close(); pc = null; waiting = []; video.srcObject = null; keys.classList.remove('live');
  }
  function start() {
    if (!app.connected()) return;
    closePeer();
    running = true;
    refreshNote();
    sv.send({ type: 'screen:start', display });
    keys.focus();
  }
  function stop() {
    clearTimeout(restartTimer);
    if (running) sv.send({ type: 'screen:stop' });
    running = false;
    closePeer();
  }

  async function signal(data) {
    if (data.description) {
      pc?.close();
      const peer = pc = new RTCPeerConnection();
      peer.onicecandidate = (e) => { if (e.candidate) sv.send({ type: 'rtc', data: { candidate: e.candidate.toJSON() } }); };
      peer.ontrack = (e) => { e.receiver.jitterBufferTarget = 0; video.srcObject = new MediaStream([e.track]); };
      peer.onconnectionstatechange = () => { if (peer === pc && peer.connectionState === 'failed') restartSoon(); };
      await peer.setRemoteDescription(data.description);
      for (const c of waiting.splice(0)) await peer.addIceCandidate(c);
      await peer.setLocalDescription(await peer.createAnswer());
      sv.send({ type: 'rtc', data: { description: { type: 'answer', sdp: peer.localDescription.sdp } } });
    } else if (data.candidate) {
      if (pc?.remoteDescription) await pc.addIceCandidate(data.candidate); else waiting.push(data.candidate);
    }
  }
  const restartSoon = () => { clearTimeout(restartTimer); restartTimer = setTimeout(() => { if (running) start(); }, 700); };
  video.onplaying = () => { keys.classList.add('live'); refreshNote(); };

  function message(msg) {
    if (msg.type === 'hello' || msg.type === 'locked') {
      const unlocked = locked && !msg.locked;
      locked = msg.locked;
      if (unlocked && running) restartSoon(); else refreshNote();
    }
    if (!running) return;
    if (msg.type === 'rtc') signal(msg.data).catch(report);
    if (msg.type === 'screen:changed') restartSoon();
    if (msg.type === 'screen:error') say(msg.message);
    if (msg.type === 'screen:displays') {
      display = msg.current;
      $('displays').replaceChildren(...(msg.displays.length < 2 ? [] : msg.displays.map((d) => {
        const b = el('button', '', d.name);
        b.setAttribute('aria-pressed', d.id === display);
        b.onclick = () => { display = d.id; start(); };
        return b;
      })));
    }
  }

  // ---- Ratón ----
  /** Posición 0..1 dentro de la imagen, descontando las franjas negras. */
  function at(e) {
    const box = video.getBoundingClientRect();
    if (!video.videoWidth) return null;
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const w = video.videoWidth * scale, h = video.videoHeight * scale;
    const clamp = (n) => Math.min(1, Math.max(0, n));
    return { x: clamp((e.clientX - box.left - (box.width - w) / 2) / w), y: clamp((e.clientY - box.top - (box.height - h) / 2) / h) };
  }
  const mods = (e) => [(e.ctrlKey || e.metaKey) && 'ctrl', e.shiftKey && 'shift', e.altKey && 'alt'].filter(Boolean);
  function flushMove() { if (moving) { input({ kind: 'move', ...moving }); moving = null; } }

  keys.addEventListener('pointermove', (e) => {
    const p = at(e);
    if (!p) return;
    if (!moving) requestAnimationFrame(flushMove);
    moving = p;
  });
  const held = new Map(); // botón del Mac -> lo que se pulsó en el PC
  keys.addEventListener('mousedown', (e) => {
    e.preventDefault();
    keys.focus();
    const p = at(e);
    if (!p) return;
    flushMove();
    // Ctrl+clic en Mac es el clic derecho; Cmd+clic hace de Ctrl+clic.
    const right = e.button === 0 && e.ctrlKey;
    const sent = { button: right ? 2 : e.button, mods: right ? [] : mods(e) };
    held.set(e.button, sent);
    input({ kind: 'down', ...sent, ...p });
  });
  window.addEventListener('mouseup', (e) => {
    const sent = held.get(e.button);
    if (!sent) return;
    held.delete(e.button);
    flushMove();
    input({ kind: 'up', ...sent, ...(at(e) || { x: 0, y: 0 }) });
  });
  keys.addEventListener('contextmenu', (e) => e.preventDefault());
  keys.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!wheel.x && !wheel.y) requestAnimationFrame(() => {
      input({ kind: 'wheel', dx: wheel.x * 1.2, dy: -wheel.y * 1.2, mods: wheel.mods });
      wheel = { x: 0, y: 0 };
    });
    wheel.x += e.deltaX; wheel.y += e.deltaY; wheel.mods = mods(e);
  }, { passive: false });

  // ---- Teclado ----
  // Lo que escribe un carácter viaja como texto (así funcionan ñ, tildes, @ o
  // emojis con cualquier distribución); lo demás, como tecla con modificadores.
  const SPECIAL = /^(Backspace|Tab|Enter|Escape|PageUp|PageDown|End|Home|Arrow(Left|Up|Right|Down)|Insert|Delete|F\d{1,2})$/;
  keys.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const command = e.metaKey || e.ctrlKey;
    if (e.metaKey && !e.shiftKey && ['q', 'h', 'm'].includes(e.key.toLowerCase())) return; // siguen siendo del Mac
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Fn'].includes(e.key)) return;
    let key = null;
    if (SPECIAL.test(e.key)) key = e.key;
    else if (command) {
      if (e.code === 'Space') key = 'Space';
      else if (/^[a-z0-9+\-=,.\/]$/i.test(e.key)) key = e.key.toUpperCase();
      else key = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1] ?? null;
      e.preventDefault();
    }
    if (!key) return;
    e.preventDefault();
    keys.value = '';
    shortcut(key, mods(e));
  });
  async function shortcut(key, m) {
    const plain = m.length === 1 && m[0] === 'ctrl';
    if (plain && key === 'V') await sv.paste().catch(() => {});
    input({ kind: 'key', key, mods: m });
    if (plain && (key === 'C' || key === 'X')) setTimeout(() => sv.copy().catch(() => {}), 300);
  }
  const flushText = () => { if (keys.value) input({ kind: 'text', text: keys.value }); keys.value = ''; };
  keys.addEventListener('input', (e) => { if (!e.isComposing) flushText(); });
  keys.addEventListener('compositionend', () => setTimeout(flushText));

  for (const b of document.querySelectorAll('#screen .bar [data-key]')) {
    b.onclick = () => { input({ kind: 'key', key: b.dataset.key, mods: b.dataset.mods?.split(',') || [] }); keys.focus(); };
  }
  $('fullscreen').onclick = () => document.documentElement.requestFullscreen().catch(report);
  document.addEventListener('fullscreenchange', () => {
    const on = !!document.fullscreenElement;
    document.body.classList.toggle('full', on && app.tab === 'screen');
    // Con las teclas capturadas, Esc llega al PC; mantenerla pulsada sale.
    if (on) { navigator.keyboard?.lock?.(['Escape']).catch(() => {}); toast('Mantén pulsado Esc para salir de pantalla completa'); } else navigator.keyboard?.unlock?.();
    keys.focus();
  });

  return {
    start, stop, message,
    lost() { closePeer(); running = false; say('Se ha perdido la conexión. Reconectando…'); },
  };
})();
