'use strict';
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { safeName, freePath } = require('../shared/names');

/** Cola de copias entre el Mac y el PC, de una en una. */
class Transfers {
  constructor(getConnection, onChange) {
    this.getConnection = getConnection;
    this.onChange = onChange;
    this.items = [];
    this.queue = Promise.resolve();
    this.nextId = 1;
  }

  view() { return this.items.map(({ id, name, way, done, total, state, error }) => ({ id, name, way, done, total, state, error })); }

  changed(now = true) {
    if (now) { clearTimeout(this.timer); this.timer = null; this.onChange(this.view()); return; }
    this.timer ??= setTimeout(() => this.changed(), 120);
  }

  add(name, way, work) {
    const item = { id: this.nextId++, name, way, done: 0, total: 0, state: 'waiting', abort: new AbortController() };
    this.items.unshift(item);
    this.changed();
    this.queue = this.queue.then(async () => {
      if (item.abort.signal.aborted) return;
      item.state = 'active';
      this.changed();
      try {
        const conn = this.getConnection();
        if (!conn) throw new Error('Sin conexión con el PC');
        await work(conn, item);
        item.state = 'done';
      } catch (err) {
        item.state = item.abort.signal.aborted ? 'cancelled' : 'failed';
        item.error = err.message;
      }
      this.changed();
    });
  }

  options(item) {
    return { signal: item.abort.signal, onProgress: (n) => { item.done += n; this.changed(false); } };
  }

  download(entries) {
    for (const entry of entries) {
      safeName(entry.name);
      this.add(entry.name, 'down', async (conn, item) => {
        const target = await freePath(app.getPath('downloads'), entry.name);
        item.path = target;
        if (!entry.dir) {
          item.total = entry.size || 0;
          return conn.download(entry.path, target, this.options(item));
        }
        const folders = [], files = [];
        const walk = async (remote, local) => {
          item.abort.signal.throwIfAborted();
          folders.push(local);
          for (const e of (await conn.request('list', { path: remote })).entries) {
            const to = path.join(local, safeName(e.name));
            if (e.dir) { if (!e.link) await walk(e.path, to); } // los enlaces pueden formar bucles
            else { files.push([e.path, to]); item.total += e.size || 0; }
          }
        };
        await walk(entry.path, target);
        for (const f of folders) await fs.promises.mkdir(f, { recursive: true });
        for (const [from, to] of files) await conn.download(from, to, this.options(item));
      });
    }
  }

  upload(dir, paths) {
    for (const local of paths) {
      const name = path.basename(local);
      this.add(name, 'up', async (conn, item) => {
        item.dir = dir;
        const plan = [];
        const walk = async (file, parents) => {
          item.abort.signal.throwIfAborted();
          const stat = await fs.promises.lstat(file);
          if (stat.isDirectory()) {
            plan.push({ folder: true, name: path.basename(file), parents });
            for (const child of await fs.promises.readdir(file)) {
              if (child !== '.DS_Store') await walk(path.join(file, child), [...parents, path.basename(file)]);
            }
          } else if (stat.isFile()) {
            plan.push({ file, name: path.basename(file), parents });
            item.total += stat.size;
          }
        };
        await walk(local, []);
        const remote = new Map([['[]', dir]]);
        for (const step of plan) {
          item.abort.signal.throwIfAborted();
          // macOS guarda los acentos descompuestos; Windows los espera compuestos.
          const target = step.name.normalize('NFC');
          const parent = remote.get(JSON.stringify(step.parents));
          if (step.folder) {
            const made = await conn.request('mkdir', { dir: parent, name: target, reuse: true });
            remote.set(JSON.stringify([...step.parents, step.name]), made.path);
          } else await conn.upload(step.file, parent, target, this.options(item));
        }
      });
    }
  }

  cancel(id) {
    const item = this.items.find((i) => i.id === id);
    if (!item || !['waiting', 'active'].includes(item.state)) return;
    item.abort.abort();
    if (item.state === 'waiting') item.state = 'cancelled';
    this.changed();
  }

  reveal(id, open) { const item = this.items.find((i) => i.id === id); if (item?.path) open(item.path); }
  clear() { this.items = this.items.filter((i) => ['waiting', 'active'].includes(i.state)); this.changed(); }
}

module.exports = { Transfers };
