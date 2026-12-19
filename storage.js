/*
 * DocNova web: the library, kept in this browser (IndexedDB).
 * Each document has its details (name, type, size, dates, favourite) and its file contents (a Blob).
 * Nothing is uploaded: files stay on this device, in this browser.
 */
(() => {
  const DB_NAME = 'docnova', STORE = 'documents';
  let dbPromise = null;

  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'uri' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  function run(mode, fn) {
    return db().then(d => new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const result = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage is full or not allowed'));
    }));
  }

  window.Store = {
    /** All documents, without their file contents (fast for lists). */
    async all() {
      const rows = await run('readonly', s => s.getAll());
      return (rows || []).map(({ blob, ...meta }) => meta);
    },
    /** One document's file contents. */
    async blob(uri) {
      const row = await run('readonly', s => s.get(uri));
      return row ? row.blob : null;
    },
    /** Adds a document (meta + Blob). */
    put(meta, blob) { return run('readwrite', s => s.put({ ...meta, blob })); },
    /** Changes details only (name, favourite, last opened). */
    async update(uri, changes) {
      const d = await db();
      return new Promise((resolve, reject) => {
        const tx = d.transaction(STORE, 'readwrite');
        const s = tx.objectStore(STORE);
        const get = s.get(uri);
        get.onsuccess = () => { if (get.result) s.put({ ...get.result, ...changes }); };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    remove(uri) { return run('readwrite', s => s.delete(uri)); },
    clear() { return run('readwrite', s => s.clear()); },
    /** How much space the browser lets this site use (where supported). */
    async usage() {
      try { return await navigator.storage.estimate(); } catch { return null; }
    },
  };
})();
