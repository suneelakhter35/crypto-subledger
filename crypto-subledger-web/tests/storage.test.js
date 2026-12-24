const test = require('node:test');
const assert = require('node:assert');
const createStore = require('../assets/storage.js');
const KEY = 'cryptoSubLedger_v2';

// Just enough of a browser: localStorage with a size limit, and one IndexedDB table.
function browser({ local = {}, limit = Infinity, broken = false } = {}) {
  const items = new Map(Object.entries(local)), table = new Map(), state = { broken, failWrites: false };
  const size = () => [...items].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  const localStorage = {
    getItem: key => items.has(key) ? items.get(key) : null,
    removeItem: key => { items.delete(key); },
    setItem(key, value) { const before = items.get(key); items.set(key, value); if (size() > limit) { before === undefined ? items.delete(key) : items.set(key, before); throw Error('QuotaExceededError'); } }
  };
  const connection = {
    close() {},
    transaction() {
      const draft = new Map(table), transaction = { error: null }; let open = 0, aborted = false;
      const settle = () => setImmediate(() => {
        if (open || aborted || transaction.done) return;
        transaction.done = true;
        if (state.failWrites && transaction.wrote) { transaction.error = Error('Disk full'); transaction.onabort?.(); return; }
        if (transaction.wrote) { table.clear(); for (const [key, value] of draft) table.set(key, value); }
        transaction.oncomplete?.();
      });
      transaction.abort = () => { aborted = true; setImmediate(() => transaction.onabort?.()); };
      transaction.objectStore = () => ({
        get(key) { const request = {}; open++; setImmediate(() => { request.result = draft.get(key); request.onsuccess?.(); open--; settle(); }); return request; },
        put(value, key) { transaction.wrote = true; draft.set(key, value); settle(); },
        delete(key) { transaction.wrote = true; draft.delete(key); settle(); }
      });
      return transaction;
    }
  };
  const indexedDB = { open() { const request = {}; setImmediate(() => { if (state.broken) { request.error = Error('Blocked'); request.onerror(); } else { request.result = connection; request.onsuccess(); } }); return request; } };
  return { indexedDB, localStorage, items, table, state };
}

test('a new browser starts empty and keeps what is saved', async () => {
  const page = browser(), store = createStore(page);
  assert.equal(await store.load(), null);
  await store.save('{"a":1}');
  assert.equal(await createStore(page).load(), '{"a":1}');
  assert.equal(page.items.has(KEY), false);
});

test('data of an older version is moved, with a safety copy', async () => {
  const page = browser({ local: { [KEY]: 'old data' } }), store = createStore(page);
  assert.equal(await store.load(), 'old data');
  assert.equal(page.items.has(KEY), false);
  assert.equal(page.table.get(`${KEY}:old`), 'old data');
  await store.save('new data');
  assert.equal(await createStore(page).load(), 'new data');
  await store.forgetOld();
  assert.equal(page.table.has(`${KEY}:old`), false);
});

test('data saved by an old page after the move never replaces the safety copy', async () => {
  const page = browser({ local: { [KEY]: 'original' } });
  await createStore(page).load();
  page.localStorage.setItem(KEY, 'nearly empty');
  assert.equal(await createStore(page).load(), 'original');
  assert.equal(page.table.get(`${KEY}:old`), 'original');
  assert.equal(page.table.get(`${KEY}:late`), 'nearly empty');
});

test('a full localStorage can still be moved', async () => {
  const old = 'x'.repeat(1000), page = browser({ local: { [KEY]: old }, limit: 1000 + KEY.length });
  assert.equal(await createStore(page).load(), old);
  assert.equal(await createStore(page).load(), old);
});

test('a failed move leaves the old data in use, and the newest data wins later', async () => {
  const page = browser({ local: { [KEY]: 'one' } }), store = createStore(page);
  page.state.failWrites = true;
  assert.equal(await store.load(), 'one');
  await store.save('two');
  assert.equal(page.items.get(KEY), 'two');
  page.state.failWrites = false;
  page.table.set(KEY, 'one');
  assert.equal(await createStore(page).load(), 'two');
});

test('without a database localStorage is used, but moved data never looks empty', async () => {
  const page = browser({ local: { [KEY]: 'one' }, broken: true }), store = createStore(page);
  assert.equal(await store.load(), 'one');
  assert.equal(store.large(), false);
  page.state.broken = false;
  await createStore(page).load();
  page.state.broken = true;
  await assert.rejects(createStore(page).load(), /could not be opened/);
});

test('quick saves end with the last one', async () => {
  const page = browser(), store = createStore(page);
  await store.load();
  await Promise.all(['1', '2', '3', '4'].map(text => store.save(text)));
  assert.equal(page.table.get(KEY), '4');
  assert.equal(store.busy(), false);
});

test('a failed save is reported and keeps the last saved text', async () => {
  const page = browser(), store = createStore(page);
  await store.load();
  await store.save('good');
  page.state.failWrites = true;
  await assert.rejects(store.save('bad'), /Disk full/);
  assert.equal(store.lastSaved(), 'good');
  page.state.failWrites = false;
  await store.save('better');
  assert.equal(page.table.get(KEY), 'better');
});

test('a tab with old data cannot overwrite a newer save', async () => {
  const page = browser(), first = createStore(page), second = createStore(page);
  await first.load(); await second.load();
  await first.save('from first');
  await assert.rejects(second.save('from second'), error => error.otherTab === true);
  assert.equal(page.table.get(KEY), 'from first');
});
