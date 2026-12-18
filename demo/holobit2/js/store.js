'use strict';
/* Where models live between visits: IndexedDB in this browser (nothing leaves the machine).
   A file is { id, name, folder, created, updated, trashed, active, thumb, scenarios: [{ id, doc, chat }] }:
   like HoloBit, a file holds one or more scenarios, and each scenario is its own model document with its own
   conversation (chat: { messages, said, log, cost }). Folders are { id, name, created }. */
const Store = (() => {
  const DB = 'holobit2', VER = 1;
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((ok, bad) => {
      const r = indexedDB.open(DB, VER);
      r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' }); if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { keyPath: 'id' }); if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' }); };
      r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
    });
    return dbp;
  }
  const req = r => new Promise((ok, bad) => { r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
  async function tx(store, mode, fn) { const d = await open(); const t = d.transaction(store, mode); const out = fn(t.objectStore(store)); await new Promise((ok, bad) => { t.oncomplete = ok; t.onerror = () => bad(t.error); t.onabort = () => bad(t.error); }); return out instanceof IDBRequest ? out.result : out; }
  const all = async store => { const d = await open(); return req(d.transaction(store).objectStore(store).getAll()); };
  const one = async (store, id) => { const d = await open(); return req(d.transaction(store).objectStore(store).get(id)); };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  return {
    uid,
    files: () => all('files'),
    file: id => one('files', id),
    putFile: f => tx('files', 'readwrite', s => s.put(f)),
    delFile: id => tx('files', 'readwrite', s => s.delete(id)),
    folders: () => all('folders'),
    putFolder: f => tx('folders', 'readwrite', s => s.put(f)),
    delFolder: id => tx('folders', 'readwrite', s => s.delete(id)),
    meta: async k => { const r = await one('meta', k); return r ? r.v : undefined; },
    setMeta: (k, v) => tx('meta', 'readwrite', s => s.put({ k, v })),
  };
})();
