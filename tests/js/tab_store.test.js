'use strict';
// Test cho khối TabStore trong static/app.js. Khối này được trích giữa hai dòng
// đánh dấu rồi chạy trong vm, vì app.js đụng DOM ngay khi nạp nên không require được.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../static/app.js'), 'utf8');
const start = source.indexOf('/* TAB_STORE_START */');
const end = source.indexOf('/* TAB_STORE_END */');
if (start < 0 || end < 0) throw new Error('Không tìm thấy khối TAB_STORE trong app.js');
const block = source.slice(start, end) + '\nglobalThis.TabStore = TabStore;';
const context = vm.createContext({});
vm.runInContext(block, context);
const TabStore = context.TabStore;

// Storage giả giống localStorage; failWrites mô phỏng chế độ riêng tư / đầy dung lượng.
const makeStorage = (initial = {}, { failWrites = false } = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (failWrites) throw new Error('QuotaExceeded');
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
};

const makeStore = (initial, opts) => {
  const storage = makeStorage(initial, opts);
  const store = TabStore.create(storage);
  store.load();
  return { storage, store };
};

test('first_load_creates_default_tab', () => {
  const { store } = makeStore();
  assert.deepEqual(JSON.parse(JSON.stringify(store.tabs())), [
    { id: 't1', name: 'Tab 1', queueLength: 0 },
  ]);
  assert.equal(store.activeId(), 't1');
});

test('legacy_data_becomes_first_tab', () => {
  const { storage, store } = makeStore({
    __queue_texts__: JSON.stringify(['a', 'b']),
    __base64_items__: JSON.stringify([{ text: 'a', base64: 'x', name: 'n' }]),
  });
  assert.deepEqual([...store.getQueue('t1')], ['a', 'b']);
  assert.equal(store.getItems('t1').length, 1);
  assert.equal(storage.map.has('__queue_texts__'), false);
  assert.equal(storage.map.has('__base64_items__'), false);
  assert.equal(storage.map.has('__tabs__'), true);
});

test('legacy_keys_survive_if_new_write_fails', () => {
  const { storage } = makeStore(
    { __queue_texts__: JSON.stringify(['a']), __base64_items__: '[]' },
    { failWrites: true }
  );
  assert.equal(storage.map.has('__queue_texts__'), true);
  assert.equal(storage.map.has('__base64_items__'), true);
});

test('corrupt_legacy_queue_starts_empty', () => {
  const { store } = makeStore({ __queue_texts__: 'not json' });
  assert.deepEqual([...store.getQueue('t1')], []);
});

test('corrupt_meta_is_repaired', () => {
  let r = makeStore({ __tabs__: '{{' });
  assert.equal(r.store.tabs().length, 1);

  r = makeStore({
    __tabs__: JSON.stringify({ order: ['t1', 't9'], active: 't7', seq: 3 }),
    __tab_t1__: JSON.stringify({ name: 'Tab 1', queue: ['q'] }),
  });
  assert.deepEqual(Array.from(r.store.tabs().map((t) => t.id)), ['t1']);
  assert.equal(r.store.activeId(), 't1');
});

test('storage_that_throws_does_not_break_store', () => {
  const { store } = makeStore({}, { failWrites: true });
  const id = store.create();
  assert.ok(id);
  store.setQueue(id, ['a']);
  assert.equal(store.rename(id, 'Name'), true);
  assert.deepEqual([...store.getQueue(id)], ['a']);
  assert.equal(store.tabs().find((t) => t.id === id).name, 'Name');
  store.setItems(id, [{ text: 'a', base64: 'x', name: 'n' }]);
  assert.equal(store.getItems(id).length, 1);
});

test('create_respects_max_tabs', () => {
  const { store } = makeStore();
  for (let i = 1; i < TabStore.MAX_TABS; i++) assert.ok(store.create());
  assert.equal(store.create(), null);
  assert.deepEqual(
    Array.from(store.tabs().map((t) => t.name)),
    Array.from({ length: TabStore.MAX_TABS }, (_, i) => 'Tab ' + (i + 1))
  );
});

test('ids_are_never_reused', () => {
  const { store } = makeStore();
  const second = store.create();
  store.close(second);
  assert.notEqual(store.create(), second);
});

test('default_name_takes_lowest_free_number', () => {
  const { store } = makeStore();
  const second = store.create();
  store.create();
  store.close(second);
  const reused = store.create();
  assert.equal(store.tabs().find((t) => t.id === reused).name, 'Tab 2');
});

test('default_name_restarts_after_closing_all_but_one', () => {
  const { store } = makeStore();
  const ids = [store.create(), store.create(), store.create()];
  ids.forEach((id) => store.close(id));
  const next = store.create();
  assert.equal(store.tabs().find((t) => t.id === next).name, 'Tab 2');
});

test('rename_trims_truncates_and_rejects_empty', () => {
  const { store } = makeStore();
  assert.equal(store.rename('t1', '  x  '), true);
  assert.equal(store.tabs()[0].name, 'x');
  assert.equal(store.rename('t1', 'a'.repeat(30)), true);
  assert.equal(store.tabs()[0].name.length, TabStore.MAX_NAME);
  assert.equal(store.rename('t1', '   '), false);
  assert.equal(store.tabs()[0].name.length, TabStore.MAX_NAME);
  assert.equal(store.rename('t1', '<b>hi</b>'), true);
  assert.equal(store.tabs()[0].name, '<b>hi</b>');
});

test('close_last_tab_is_refused', () => {
  const { store } = makeStore();
  assert.equal(store.close('t1').closed, false);
  assert.equal(store.tabs().length, 1);
});

test('close_unknown_id_is_refused', () => {
  const { store } = makeStore();
  store.create();
  assert.equal(store.close('nope').closed, false);
  assert.equal(store.tabs().length, 2);
});

test('close_active_prefers_left_neighbour', () => {
  const { storage, store } = makeStore();
  const t2 = store.create();
  const t3 = store.create();
  store.setActive(t2);
  let res = store.close(t2);
  assert.equal(res.closed, true);
  assert.equal(res.nextActive, 't1');
  assert.equal(storage.map.has('__tab_' + t2 + '__'), false);
  assert.equal(storage.map.has('__tab_items_' + t2 + '__'), false);

  store.setActive('t1');
  res = store.close('t1');
  assert.equal(res.nextActive, t3);

  const other = store.create();
  store.setActive(t3);
  res = store.close(other);
  assert.equal(res.closed, true);
  assert.equal(res.nextActive, null);
});

test('merge_unread_orders_items_then_loading_then_queue', () => {
  const items = [{ text: 'a' }, { text: 'b' }];
  const queue = ['d'];
  assert.deepEqual([...TabStore.mergeUnread(items, 'c', queue)], ['a', 'b', 'c', 'd']);
  assert.deepEqual([...TabStore.mergeUnread(items, null, queue)], ['a', 'b', 'd']);
  assert.equal(items.length, 2);
  assert.equal(queue.length, 1);
});

test('queue_length_reflects_stored_queue', () => {
  const { store } = makeStore();
  store.setQueue('t1', ['a', 'b']);
  assert.equal(store.tabs()[0].queueLength, 2);
});
