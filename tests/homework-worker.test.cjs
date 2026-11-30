const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../extension/homework-worker.js');
function fixture(overrides = {}) {
  let value, account = 'a', writes = 0, reading = 0;
  const stored = new Map();
  const db = { get: async key => stored.get(key), put: async (key, data) => stored.set(key, structuredClone(data)), delete: async key => stored.delete(key), clear: async () => stored.clear() };
  const tasks = ['1', '2'].map(id => ({ id: '11:' + id, taskId: id, nodeId: '2' + id, courseId: '11', courseName: '课程', name: '作业' + id, typeCode: 2 }));
  const manager = H.createManager({ storage: { get: async () => value, set: async state => { writes++; value = structuredClone(state); } }, db, now: () => 1000, uuid: () => 'batch', account: async () => account, idle: async () => {}, scan: async () => ({ tasks, courseName: '课程' }), read: async task => { reading++; return { task, questions: [], questionCount: 1 }; }, generate: async () => [{ downloadId: 4 }], ...overrides });
  return { manager, db, tasks, stored, setAccount: v => { account = v; }, value: () => value, reads: () => reading, writes: () => writes };
}
test('export selection contains only current-course homework and preserves source order', async () => {
  const f = fixture(); await f.manager.scan('11');
  await assert.rejects(f.manager.start(['evil'], {}), /选择|清单/);
  await f.manager.start(['11:2', '11:1'], {}); await f.manager.drain();
  const state = await f.manager.get();
  assert.equal(state.phase, 'ready'); assert.deepEqual(state.items.map(i => i.id), ['11:1', '11:2']);
  assert.equal(f.reads(), 2);
});
test('partial results require explicit confirmation and retries preserve successful papers', async () => {
  let broken = true;
  const f = fixture({ read: async task => { if (task.id === '11:2' && broken) throw Error('图片加载失败'); return { task, questions: [], questionCount: 1 }; } });
  await f.manager.scan('11'); await f.manager.start(['11:1', '11:2'], {}); await f.manager.drain();
  await assert.rejects(f.manager.generate({}, false), /失败|确认/);
  broken = false; await f.manager.resume(true); await f.manager.drain();
  assert.deepEqual((await f.manager.get()).items.map(i => i.status), ['complete', 'complete']);
  await f.manager.generate({}, false); assert.equal((await f.manager.get()).phase, 'done');
});
test('stop during reading invalidates late results and permits manual resume', async () => {
  let release;
  const f = fixture({ read: async task => { await new Promise(resolve => { release = resolve; }); return { task, questions: [], questionCount: 1 }; } });
  await f.manager.scan('11'); await f.manager.start(['11:1'], {});
  for (let i = 0; i < 20 && !release; i++) await new Promise(resolve => setImmediate(resolve));
  await f.manager.stop(); release(); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'paused');
  assert.equal((await f.manager.get()).items[0].status, 'waiting');
});
test('account changes hide content and prevent resume or generation', async () => {
  const f = fixture(); await f.manager.scan('11'); await f.manager.start(['11:1'], {}); await f.manager.drain();
  f.setAccount('b'); assert.equal((await f.manager.get()).phase, 'empty');
  await assert.rejects(f.manager.generate({}, false), /账号/);
  await assert.rejects(f.manager.resume(), /账号/);
});
test('recovery pauses interrupted work and expired data is cleared', async () => {
  const f = fixture(); await f.manager.scan('11'); await f.manager.start(['11:1'], {}); await f.manager.drain();
  const state = f.value(); state.phase = 'reading';
  await f.manager.recover(); assert.equal((await f.manager.get()).phase, 'paused');
  await f.manager.clear(); assert.equal((await f.manager.get()).phase, 'empty');
  assert.equal(f.stored.size, 0);
});
test('expired data is removed by the background sweep without opening the panel', async () => {
  let now = 1000;
  const f = fixture({ now: () => now }); await f.manager.scan('11'); await f.manager.start(['11:1'], {}); await f.manager.drain();
  now += H.TTL; await f.manager.expire(); assert.equal(f.stored.size, 0); assert.equal((await f.manager.get()).phase, 'empty');
});
test('scan failures, invalid courses and invalid server selections do not leave an active lock', async () => {
  const f = fixture({ scan: async () => { throw Error('网络中断'); } });
  await assert.rejects(f.manager.scan('invalid'), /有效课程/);
  await assert.rejects(f.manager.scan('11'), /网络中断/); assert.equal(await f.manager.isActive(), false);
  const bad = fixture({ scan: async () => ({ tasks: [{ courseId: '12', typeCode: 4 }], courseName: '课程' }) });
  await assert.rejects(bad.manager.scan('11'), /身份/);
});
test('generation rejects missing snapshots, unread content switches and invalid formats', async () => {
  const f = fixture(); await f.manager.scan('11');
  await assert.rejects(f.manager.generate({}, false), /没有可导出/);
  await f.manager.start(['11:1'], { answer: false, analysis: false, mine: false }); await f.manager.drain();
  await assert.rejects(f.manager.generate({ answer: true }, false), /尚未读取/);
  await assert.rejects(f.manager.generate({ format: 'html' }, false), /格式/);
  await f.db.clear(); await assert.rejects(f.manager.generate({}, false), /丢失/);
});
test('an account switch during reading pauses the batch and never saves late paper contents', async () => {
  let release;
  const f = fixture({ read: async task => { await new Promise(resolve => { release = resolve; }); return { task, questions: [], questionCount: 1 }; } });
  await f.manager.scan('11'); await f.manager.start(['11:1'], {});
  for (let i = 0; i < 20 && !release; i++) await new Promise(resolve => setImmediate(resolve));
  f.setAccount('b'); release(); await f.manager.drain(); assert.equal(f.stored.size, 0);
  f.setAccount('a'); assert.equal((await f.manager.get()).phase, 'paused');
});
test('stop while generating prevents late success and holds the lock until generation ends', async () => {
  let release;
  const f = fixture({ generate: async () => { await new Promise(resolve => { release = resolve; }); return [{ downloadId: 9 }]; } });
  await f.manager.scan('11'); await f.manager.start(['11:1'], {}); await f.manager.drain();
  const generation = f.manager.generate({}, false);
  for (let i = 0; i < 30 && !release; i++) await new Promise(resolve => setImmediate(resolve));
  await f.manager.stop(); assert.equal(await f.manager.isActive(), true);
  await assert.rejects(f.manager.start(['11:1'], {}), /运行或停止/);
  release(); await generation; assert.equal((await f.manager.get()).phase, 'paused'); assert.equal(await f.manager.isActive(), false);
});
test('generation failure returns to ready and retains completed paper snapshots', async () => {
  const f = fixture({ generate: async () => { throw Error('下载失败'); } });
  await f.manager.scan('11'); await f.manager.start(['11:1'], {}); await f.manager.drain();
  await assert.rejects(f.manager.generate({}, false), /下载失败/);
  assert.equal((await f.manager.get()).phase, 'ready'); assert.equal(f.stored.size, 1);
});
