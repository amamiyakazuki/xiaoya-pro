const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../extension/homework-worker.js');

test('download rereads old snapshots containing empty formula images instead of repeating generation failure', async () => {
  const f = fixture(); await f.manager.scan('11'); await f.manager.start(['11:1'], {}); await f.manager.drain();
  for (const image of [{ image: 'data:,', width: 1131, height: 23 }, { image: 'data:image/png;base64,AA==', width: 0, height: 23 }]) {
    const key = `${f.value().batchId}:11:1`;
    await f.db.put(key, { questionCount: 1, questions: [{ analysis: { content: [{ type: 'paragraph', runs: [image] }] } }] });
    const before = f.reads(); await f.manager.download(['11:1'], {}); await f.manager.drain();
    assert.equal(f.reads(), before + 1); assert.equal(f.value().phase, 'done');
  }
});

test('export progress follows real stages and rejects callbacks after stopping', async () => {
  let late, finish;
  const history = [];
  const f = fixture({ onSave: state => history.push(state),
    read: async (task, options, signal, progress) => {
      await progress({ stage: 'reading', current: 10, total: 10 });
      return { task, questions: [], questionCount: 10 };
    },
    generate: async (token, signal, progress) => {
      late = progress;
      await progress({ stage: 'rendering', format: 'pdf', current: 0, total: 1 });
      await progress({ stage: 'downloading', format: 'pdf', current: 50, total: 100 });
      await new Promise(resolve => { finish = resolve; }); return [];
    }
  });
  await f.manager.scan('11'); await f.manager.download(['11:1'], {});
  for (let i = 0; i < 50 && !finish; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.manager.get()).progress.stage, 'downloading');
  assert.ok(history.some(state => state.progress?.stage === 'reading' && state.progress.current === 10));
  await late({ stage: 'evil', current: Infinity, total: -1 });
  assert.equal((await f.manager.get()).progress.stage, 'downloading');
  await f.manager.stop();
  await late({ stage: 'downloading', current: 100, total: 100 }); finish(); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'paused'); assert.equal((await f.manager.get()).progress, undefined);
});
function fixture(overrides = {}) {
  let value, account = 'a', writes = 0, reading = 0;
  const stored = new Map();
  const db = { get: async key => stored.get(key), put: async (key, data) => stored.set(key, structuredClone(data)), delete: async key => stored.delete(key), clear: async () => stored.clear() };
  const tasks = ['1', '2'].map(id => ({ id: '11:' + id, taskId: id, nodeId: '2' + id, courseId: '11', courseName: '课程', name: '作业' + id, typeCode: 2 }));
  const manager = H.createManager({ storage: { get: async () => value, set: async state => { writes++; value = structuredClone(state); overrides.onSave?.(value); } }, db, now: () => 1000, uuid: () => 'batch', account: async () => account, idle: async () => {}, scan: async () => ({ tasks, courseName: '课程' }), read: async task => { reading++; return { task, questions: [], questionCount: 1 }; }, generate: async () => [{ downloadId: 4 }], ...overrides });
  return { manager, db, tasks, stored, setAccount: v => { account = v; }, value: () => value, reads: () => reading, writes: () => writes };
}
test('one download action reads only selected papers and saves files without panel polling', async () => {
  const rendered = [];
  const f = fixture({ generate: async token => { rendered.push(token); return [{ downloadId: 7 }]; } });
  await f.manager.scan('11'); await f.manager.download(['11:2'], { format: 'both', mine: true });
  await f.manager.drain();
  const state = await f.manager.get();
  assert.equal(state.phase, 'done'); assert.equal(f.reads(), 1);
  assert.deepEqual(state.items.map(item => item.id), ['11:2']);
  assert.deepEqual(state.downloads, [{ downloadId: 7 }]);
  assert.equal(rendered[0].options.format, 'both'); assert.equal(rendered[0].options.mine, true);
  await f.manager.download(['11:2'], { format: 'docx', mine: true }); await f.manager.drain();
  assert.equal(f.reads(), 1, 'completed snapshots are reused when selection and content switches match');
  assert.equal(rendered.length, 2); assert.equal(rendered[1].options.format, 'docx');
  await f.manager.download(['11:1'], {}); await f.manager.drain();
  assert.equal(f.reads(), 2, 'a different selection is read before downloading');
});

test('one-click failures wait for explicit partial export, while retries finish the original download', async () => {
  let broken = true, generated = 0;
  const f = fixture({ read: async task => { if (broken && task.id === '11:2') throw Error('图片加载失败'); return { task, questions: [], questionCount: 1 }; }, generate: async () => { generated++; return []; } });
  await f.manager.scan('11'); await f.manager.download(['11:1', '11:2'], {}); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'ready'); assert.equal(generated, 0);
  broken = false; await f.manager.resume(true); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'done'); assert.equal(generated, 1);
});

test('automatic generation errors retain snapshots for retry and new content options trigger fresh reading', async () => {
  let broken = true;
  const f = fixture({ generate: async () => { if (broken) throw Error('文件保存失败'); return [{ downloadId: 8 }]; } });
  await f.manager.scan('11'); await f.manager.download(['11:1'], { answer: false, analysis: false, mine: false }); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'ready'); assert.match((await f.manager.get()).reason, /文件保存失败/);
  broken = false; await f.manager.download(['11:1'], { format: 'docx' }); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'done'); assert.equal(f.reads(), 1);
  await f.manager.download(['11:1'], { mine: true }); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'done'); assert.equal(f.reads(), 2);
  await assert.rejects(f.manager.download([], {}), /选择/);
});

test('automatic rendering can be stopped without saving late download results', async () => {
  let release;
  const f = fixture({ generate: async () => { await new Promise(resolve => { release = resolve; }); return [{ downloadId: 9 }]; } });
  await f.manager.scan('11'); await f.manager.download(['11:1'], {});
  for (let i = 0; i < 30 && !release; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.manager.get()).phase, 'generating');
  await f.manager.stop(); release(); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'paused'); assert.deepEqual((await f.manager.get()).downloads, []);
});

test('stop queued between reading and rendering prevents an automatic download', async () => {
  let stopped, generated = 0;
  const f = fixture({ onSave: state => { if (state.phase === 'ready') stopped ??= f.manager.stop(); }, generate: async () => { generated++; return []; } });
  await f.manager.scan('11'); await f.manager.download(['11:1'], {}); await f.manager.drain(); await stopped;
  assert.equal((await f.manager.get()).phase, 'paused'); assert.equal(generated, 0);
});

test('recovery requires an explicit resume before continuing an automatic download', async () => {
  let generated = 0;
  const f = fixture({ generate: async () => { generated++; return []; } });
  await f.manager.scan('11'); await f.manager.download(['11:1'], {}); await f.manager.drain();
  f.value().phase = 'generating'; await f.manager.recover();
  assert.equal((await f.manager.get()).phase, 'paused'); assert.equal(generated, 1);
  await f.manager.resume(); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'done'); assert.equal(generated, 2);
});

test('stopping one-click reading prevents a late automatic download and resume continues it', async () => {
  let release, generated = 0;
  const f = fixture({ read: async task => { await new Promise(resolve => { release = resolve; }); return { task, questions: [], questionCount: 1 }; }, generate: async () => { generated++; return []; } });
  await f.manager.scan('11'); await f.manager.download(['11:1'], {});
  for (let i = 0; i < 20 && !release; i++) await new Promise(resolve => setImmediate(resolve));
  await f.manager.stop(); release(); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'paused'); assert.equal(generated, 0);
  release = null; await f.manager.resume();
  for (let i = 0; i < 20 && !release; i++) await new Promise(resolve => setImmediate(resolve));
  release(); await f.manager.drain();
  assert.equal((await f.manager.get()).phase, 'done'); assert.equal(generated, 1);
});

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
