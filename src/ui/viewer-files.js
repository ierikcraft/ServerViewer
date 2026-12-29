'use strict';
const files = (() => {
  let current = null, entries = [], selected = new Set(), anchor = null, history = [], position = -1, sort = { by: 'name', dir: 1 }, ticket = 0, last = [];
  const rows = $('rows'), listing = $('listing');
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const bytes = (n) => {
    if (n === null || n === undefined) return '';
    let i = 0;
    while (n >= 1000 && i < 4) { n /= 1000; i++; }
    return `${n.toLocaleString('es', { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
  };
  const when = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' });
  const byName = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

  async function show() {
    if (!app.connected()) return;
    if (current) return open(current.path, false);
    try {
      const { places, drives } = await sv.request('places');
      const fill = (id, list) => $(id).replaceChildren(...list.map((p) => {
        const li = el('li'), b = el('button', '', p.name);
        b.dataset.path = p.path;
        b.onclick = () => open(p.path);
        li.append(b);
        return li;
      }));
      fill('places', places);
      fill('drives', drives);
      const first = places[0] || drives[0];
      if (first) await open(first.path);
    } catch (err) { report(err); }
  }

  async function open(path, remember = true) {
    const mine = ++ticket;
    try {
      const result = await sv.request('list', { path });
      if (mine !== ticket) return;
      const same = current?.path === result.path;
      current = result;
      if (!same) { selected.clear(); anchor = null; listing.scrollTop = 0; }
      if (remember && history[position] !== result.path) { history = [...history.slice(0, position + 1), result.path]; position = history.length - 1; }
      render();
    } catch (err) { if (mine === ticket) { report(err); $('path').value = current?.path || ''; } }
  }

  function render() {
    if (!current) return;
    $('path').value = current.path;
    $('back').disabled = position <= 0;
    $('forward').disabled = position >= history.length - 1;
    $('up').disabled = !current.parent;
    for (const b of document.querySelectorAll('aside button')) b.classList.toggle('here', b.dataset.path === current.path);
    entries = current.entries.filter((e) => $('hidden-files').checked || !e.hidden).sort((a, b) =>
      (b.dir - a.dir) || (sort.by !== 'name' && ((a[sort.by] ?? -1) - (b[sort.by] ?? -1)) * sort.dir) || byName.compare(a.name, b.name) * (sort.by === 'name' ? sort.dir : 1));
    for (const th of document.querySelectorAll('th')) {
      const on = th.firstChild.dataset.sort === sort.by;
      if (on) th.setAttribute('aria-sort', sort.dir > 0 ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort');
    }
    rows.replaceChildren(...entries.map((e, i) => {
      const tr = el('tr', e.hidden ? 'faint' : '');
      tr.dataset.i = i;
      tr.setAttribute('role', 'option');
      const name = el('td');
      name.title = e.name;
      name.append(el('span', `icon ${e.dir ? 'folder' : 'file'}`), e.name);
      tr.append(name, el('td', '', e.modified ? when.format(e.modified) : ''), el('td', '', bytes(e.size)));
      return tr;
    }));
    const visible = new Set(entries.map((e) => e.path));
    selected = new Set([...selected].filter((p) => visible.has(p)));
    $('files-note').textContent = entries.length ? '' : 'Esta carpeta está vacía. Arrastra aquí archivos de tu Mac para copiarlos.';
    paint();
  }

  const chosen = () => entries.filter((e) => selected.has(e.path));
  function paint() {
    for (const tr of rows.children) {
      const on = selected.has(entries[tr.dataset.i].path);
      tr.classList.toggle('on', on);
      tr.setAttribute('aria-selected', on);
    }
    const list = chosen();
    $('download').disabled = $('trash').disabled = !list.length;
    $('rename').disabled = list.length !== 1;
    const size = list.reduce((n, e) => n + (e.size || 0), 0);
    $('selection').textContent = list.length ? `${list.length} ${list.length === 1 ? 'seleccionado' : 'seleccionados'}${size ? `, ${bytes(size)}` : ''}` : '';
  }
  function select(i, { toggle, range } = {}) {
    const e = entries[i];
    if (!e) return;
    if (range && anchor !== null) {
      selected = new Set(entries.slice(Math.min(anchor, i), Math.max(anchor, i) + 1).map((x) => x.path));
    } else {
      if (!toggle) selected.clear();
      if (toggle && selected.has(e.path)) selected.delete(e.path); else selected.add(e.path);
      anchor = i;
    }
    paint();
  }
  function activate(e) { if (e.dir) open(e.path); else download([e]); }
  function download(list) { if (list.length) sv.download(list.map(({ name, path, dir, size }) => ({ name, path, dir, size }))).catch(report); }
  const go = (step) => { if (history[position + step]) { position += step; open(history[position], false); } };

  rows.onclick = (e) => { const tr = e.target.closest('tr'); if (tr) select(+tr.dataset.i, { toggle: e.metaKey, range: e.shiftKey }); };
  rows.ondblclick = (e) => { const tr = e.target.closest('tr'); if (tr && !e.metaKey && !e.shiftKey) activate(entries[tr.dataset.i]); };
  let focusRow = 0;
  listing.onkeydown = (e) => {
    if (e.target !== listing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      if (e.metaKey) { if (!down) { if (current?.parent) open(current.parent); } else if (chosen().length === 1) activate(chosen()[0]); return; }
      const now = e.shiftKey ? focusRow : anchor;
      focusRow = now === null ? 0 : Math.max(0, Math.min(entries.length - 1, now + (down ? 1 : -1)));
      select(focusRow, { range: e.shiftKey });
      rows.children[focusRow]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && chosen().length === 1) activate(chosen()[0]);
    else if (e.key === 'Backspace' && !e.metaKey && current?.parent) open(current.parent);
    else if (e.key === 'a' && e.metaKey) { e.preventDefault(); selected = new Set(entries.map((x) => x.path)); paint(); }
  };
  for (const b of document.querySelectorAll('[data-sort]')) {
    b.onclick = () => { sort = { by: b.dataset.sort, dir: sort.by === b.dataset.sort ? -sort.dir : 1 }; render(); };
  }

  $('back').onclick = () => go(-1);
  $('forward').onclick = () => go(1);
  $('up').onclick = () => open(current.parent);
  $('path').onkeydown = (e) => { if (e.key === 'Enter') { open(e.target.value.trim()); listing.focus(); } if (e.key === 'Escape') { e.target.value = current?.path || ''; listing.focus(); } };
  $('hidden-files').onchange = render;
  $('download').onclick = () => download(chosen());
  $('upload').onclick = () => current && sv.pickUpload(current.path).catch(report);
  $('new-folder').onclick = async () => {
    if (!current) return;
    const dir = current.path, name = await ask({ title: 'Nueva carpeta', value: 'Nueva carpeta', ok: 'Crear' });
    if (name) sv.request('mkdir', { dir, name }).then((r) => { selected = new Set([r.path]); return open(dir, false); }).catch(report);
  };
  $('rename').onclick = async () => {
    const [entry] = chosen(), dir = current.path;
    const name = await ask({ title: 'Cambiar nombre', value: entry.name, ok: 'Cambiar nombre' });
    if (name) sv.request('rename', { path: entry.path, name }).then((r) => { selected = new Set([r.path]); return open(dir, false); }).catch(report);
  };
  $('trash').onclick = async () => {
    const list = chosen(), dir = current.path;
    const what = list.length === 1 ? `«${list[0].name}»` : `${list.length} elementos`;
    if (!await ask({ title: `¿Mover ${what} a la papelera?`, text: 'Podrás recuperarlo desde la papelera del PC.', ok: 'Mover a la papelera' })) return;
    try { for (const e of list) await sv.request('trash', { path: e.path }); } catch (err) { report(err); }
    open(dir, false);
  };

  // Arrastrar desde el Finder. En el resto de la ventana, soltar no hace nada.
  const dragging = (on) => listing.classList.toggle('drop', on);
  window.addEventListener('dragover', (e) => { e.preventDefault(); const ok = !!current && listing.contains(e.target); e.dataTransfer.dropEffect = ok ? 'copy' : 'none'; dragging(ok); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dragging(false); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragging(false);
    if (current && listing.contains(e.target) && e.dataTransfer.files.length) sv.upload(current.path, [...e.dataTransfer.files]).catch(report);
  });

  function transfers(list) {
    $('transfers').hidden = !list.length;
    $('transfer-list').replaceChildren(...list.map((t) => {
      const li = el('li'), bar = el('progress'), active = t.state === 'active' || t.state === 'waiting';
      if (t.state === 'done') { bar.max = 1; bar.value = 1; } else if (t.total) { bar.max = t.total; bar.value = t.done; } else if (!active) bar.value = 0;
      const text = { waiting: 'En espera', active: `${bytes(t.done)} de ${bytes(t.total)}`, done: t.way === 'down' ? 'En Descargas' : 'Copiado al PC', cancelled: 'Cancelado', failed: t.error }[t.state];
      const status = el('span', t.state === 'failed' ? 'bad' : 'soft', text);
      const b = el('button', 'plain', active ? 'Cancelar' : 'Mostrar en Finder');
      b.onclick = () => (active ? sv.cancel(t.id) : sv.reveal(t.id)).catch(report);
      if (!active && !(t.state === 'done' && t.way === 'down')) b.style.visibility = 'hidden';
      li.append(el('span', 'name', t.name), bar, status, b);
      return li;
    }));
    const finished = list.some((t) => t.way === 'up' && t.state === 'done' && last.find((o) => o.id === t.id)?.state === 'active');
    last = list;
    if (finished && current && app.tab === 'files') open(current.path, false);
  }
  $('clear').onclick = () => sv.clear();

  return {
    show, transfers,
    reset() { ticket++; current = null; entries = []; selected.clear(); history = []; position = -1; rows.replaceChildren(); },
  };
})();
