'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}
const report = (err) => toast(err.message.replace(/^Error invoking.*?Error: /, ''));

/** Pregunta con texto (value) o solo confirmación. Devuelve el texto, true o null. */
function ask({ title, text = '', value, ok }) {
  const dialog = $('ask'), input = $('ask-input');
  $('ask-title').textContent = title;
  $('ask-text').textContent = text;
  $('ask-text').hidden = !text;
  $('ask-ok').textContent = ok;
  input.hidden = value === undefined;
  input.value = value ?? '';
  dialog.returnValue = '';
  dialog.showModal();
  if (value !== undefined) {
    input.focus();
    const dot = value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : value.length);
  }
  // Intro acepta, aunque el primer botón del formulario sea Cancelar.
  dialog.onkeydown = (e) => { if (e.key === 'Enter' && e.target === input) { e.preventDefault(); dialog.close('ok'); } };
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue !== 'ok' ? null : value === undefined ? true : input.value.trim() || null);
    }, { once: true });
  });
}

const app = { link: { status: 'idle' }, tab: 'screen', connected: () => app.link.status === 'connected' };

// ---- Inicio ----
let known = [], nearby = new Set();

function renderHome() {
  $('known').hidden = known.length === 0;
  $('pair-title').textContent = known.length ? 'Añadir otro PC' : 'Conecta tu PC';
  const busy = app.link.status === 'connecting' ? app.link.id : null;
  $('pcs').replaceChildren(...known.map((pc) => {
    const li = el('li'), button = el('button', 'pc');
    const edge = el('span', 'edge');
    edge.append(
      el('span', `led${busy === pc.id ? ' busy' : nearby.has(pc.id) ? ' on' : ''}`),
      el('span', '', busy === pc.id ? 'Conectando…' : nearby.has(pc.id) ? 'Encendido' : 'No se ve en la red'),
    );
    button.append(el('span', 'lid', pc.name), edge);
    button.disabled = !!busy;
    button.onclick = () => { $('home-error').textContent = ''; sv.connect(pc.id).catch(report); };
    const forget = el('button', 'plain', 'Quitar de la lista');
    forget.onclick = async () => {
      if (await ask({ title: `¿Quitar ${pc.name}?`, text: 'Para volver a conectarte necesitarás un código nuevo del PC.', ok: 'Quitar' })) {
        known = await sv.forget(pc.id);
        renderHome();
      }
    };
    li.append(button, forget);
    return li;
  }));
}

async function lookAround() {
  if (!$('session').hidden || !known.length || document.hidden) return;
  try { nearby = new Set(await sv.nearby()); } catch { return; }
  if (app.link.status === 'idle') renderHome();
}
setInterval(lookAround, 6000);

$('code').oninput = (e) => {
  const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  if (e.target.selectionStart === e.target.value.length) e.target.value = raw.length > 5 ? `${raw.slice(0, 5)}-${raw.slice(5)}` : raw;
};
$('pair').onsubmit = async (e) => {
  e.preventDefault();
  $('pair-error').textContent = '';
  $('pair-button').disabled = true;
  $('pair-button').textContent = 'Buscando el PC…';
  try {
    known = await sv.pair($('code').value, $('address').value);
    $('code').value = $('address').value = '';
  } catch (err) { $('pair-error').textContent = err.message; }
  $('pair-button').disabled = false;
  $('pair-button').textContent = 'Conectar';
};

// ---- Sesión ----
function onLink(link) {
  const before = app.link.status;
  app.link = link;
  const open = link.status === 'connected' || link.status === 'reconnecting';
  const wasOpen = !$('session').hidden;
  $('home').hidden = open;
  $('session').hidden = !open;
  $('pc-name').textContent = link.name || '';
  $('pc-status').textContent = link.status === 'reconnecting' ? 'Reconectando…' : '';
  $('led').className = `led ${link.status === 'connected' ? 'on' : 'busy'}`;
  $('home-error').textContent = link.error || '';
  if (!open) renderHome();
  if (!open && wasOpen) { files.reset(); terminal.reset(); remote.stop(); lookAround(); }
  if (open && !wasOpen) selectTab('screen');
  else if (link.status === 'connected' && before === 'reconnecting') selectTab(app.tab);
  if (link.status === 'reconnecting' && before === 'connected') { remote.lost(); terminal.lost(); }
}

function selectTab(name) {
  app.tab = name;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', b.dataset.tab === name);
  for (const id of ['screen', 'files', 'terminal']) $(id).hidden = id !== name;
  // La pantalla solo se transmite mientras se mira.
  if (name === 'screen') remote.start(); else remote.stop();
  if (name === 'files') files.show();
  if (name === 'terminal') terminal.show();
}

for (const b of document.querySelectorAll('nav button')) b.onclick = () => selectTab(b.dataset.tab);
$('disconnect').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); sv.disconnect(); };
