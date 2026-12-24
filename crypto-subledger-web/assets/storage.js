// Where the workspace is saved: the browser's database (IndexedDB), which holds far more than the 5 MB of
// localStorage. Data saved by older versions is moved over once, and only after the copy has been read back.
// No page code here, so it can be tested on its own.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.WorkspaceStore = factory(root);
})(typeof globalThis === 'object' ? globalThis : this, function (browser) {
  'use strict';

  const { indexedDB, localStorage } = browser;
  // OLD holds the data as it was in localStorage, as a safety copy. LATE holds what an old page saved after the move. COUNT goes up with every save.
  const KEY = 'cryptoSubLedger_v2', OLD = `${KEY}:old`, LATE = `${KEY}:late`, COUNT = `${KEY}:count`, MARK = 'cryptoSubLedger_store', TABLE = 'workspace';
  let inDatabase = false, connection = null, count = 0, saved = null, waiting = null, running = null;

  function open() {
    return new Promise((resolve, reject) => {
      if (!indexedDB) { reject(Error('This browser has no database.')); return; }
      const request = indexedDB.open('apna-subledger', 1);
      request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        connection = request.result;
        connection.onclose = () => { connection = null; };
        connection.onversionchange = () => { connection.close(); connection = null; };
        resolve();
      };
    });
  }
  function read(key) {
    return new Promise((resolve, reject) => {
      const request = connection.transaction(TABLE, 'readonly').objectStore(TABLE).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  // One transaction: everything is written or nothing is.
  function change(work) {
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction(TABLE, 'readwrite');
      let problem = null;
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(problem || transaction.error || Error('The browser stopped the save.'));
      work(transaction.objectStore(TABLE), error => { problem = error; transaction.abort(); });
    });
  }
  // Refuses to write over a save made by another tab since this page was opened.
  async function put(json) {
    await change((store, fail) => {
      const request = store.get(COUNT);
      request.onsuccess = () => {
        if ((request.result || 0) !== count) {
          fail(Object.assign(Error('The workspace was changed in another tab. Reload this page to continue with the latest data.'), { otherTab: true }));
          return;
        }
        store.put(json, KEY);
        store.put(count + 1, COUNT);
      };
    });
    count++;
  }
  async function write(json) {
    if (!inDatabase) { localStorage.setItem(KEY, json); return; }
    if (!connection) await open();
    await put(json);
  }

  // The saved workspace as text, or null when nothing was saved yet.
  async function load() {
    const moved = localStorage.getItem(MARK) !== null, older = localStorage.getItem(KEY);
    let stored;
    try {
      await open();
      count = await read(COUNT) || 0;
      stored = await read(KEY);
    } catch (error) {
      // Never start empty when the data is known to be in the database.
      if (moved) throw Error(`Your saved data could not be opened (${error.message}). Nothing was changed. Close other tabs of this app and reload the page.`);
      saved = older;
      return saved;
    }
    if (older !== null) {
      // Without the mark an earlier move did not finish, so localStorage has the newest data.
      const move = !moved || stored === undefined, copy = move ? OLD : LATE;
      try {
        await change(store => { store.put(older, copy); });
        if (move) await put(older);
        if (await read(copy) !== older || (move && await read(KEY) !== older)) throw Error('The copy is different.');
      } catch (error) {
        if (!move) throw error;
        saved = older;
        return saved;
      }
      if (move) stored = older;
      // Nearly full storage may have no room for the mark until the old copy is gone.
      try { localStorage.setItem(MARK, 'indexeddb'); } catch { /* set below */ }
      localStorage.removeItem(KEY);
    }
    localStorage.setItem(MARK, 'indexeddb');
    inDatabase = true;
    saved = stored === undefined ? null : stored;
    return saved;
  }

  // Saves the newest text. While one save is running, later ones wait and only the last of them is written.
  function save(json) {
    waiting = json;
    if (!running) running = (async () => {
      try {
        while (waiting !== null) {
          const next = waiting;
          waiting = null;
          await write(next);
          saved = next;
        }
      } finally { running = null; waiting = null; }
    })();
    return running;
  }

  return {
    load, save,
    lastSaved: () => saved,
    busy: () => running !== null,
    // Resolves when nothing is being saved, also after a failed save.
    idle: () => running ? running.catch(() => {}) : Promise.resolve(),
    large: () => inDatabase,
    // Used by Reset, so that deleted data does not live on in the safety copy.
    async forgetOld() { if (inDatabase && connection) await change(store => { store.delete(OLD); store.delete(LATE); }); }
  };
});
