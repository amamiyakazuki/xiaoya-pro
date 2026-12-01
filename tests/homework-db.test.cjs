const { test } = require('node:test');
const assert = require('node:assert/strict');
const { IDBFactory } = require('fake-indexeddb');
const { createDB } = require('../extension/homework-db.js');
test('IndexedDB persists export content across clients and supports deletion/cleanup', async () => {
  const indexedDB = new IDBFactory(), first = createDB(indexedDB), second = createDB(indexedDB);
  await first.put('batch:paper', { text: '题目', image: 'data:image/png;base64,AA==' });
  assert.equal((await second.get('batch:paper')).text, '题目');
  await second.delete('batch:paper'); assert.equal(await first.get('batch:paper'), undefined);
  await first.put('other', 1); await second.clear(); assert.equal(await first.get('other'), undefined);
});
