const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function fixture(options = {}) {
  let listener, nextURL = 0;
  const calls = [], released = [], progress = [];
  const context = vm.createContext({ Blob, Uint8Array, btoa, Promise, Error,
    setInterval: () => 1, clearInterval() {},
    URL: { createObjectURL: blob => { calls.push(blob); return 'blob:' + ++nextURL; }, revokeObjectURL: url => released.push(url) },
    document: { createElement: () => ({}), head: { append(script) { calls.push(script.src); if (options.scriptError) script.onerror(); else script.onload(); } } },
    fetch: async () => ({ ok: !options.fontError, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }),
    chrome: { runtime: { id: 'pro', getURL: name => 'chrome-extension://pro/' + name, sendMessage: async message => { progress.push(message); }, onMessage: { addListener(fn) { listener = fn; } } } },
    pdfMake: { addVirtualFileSystem(value) { calls.push(value); }, createPdf: () => ({ getBlob(fn) { fn(new Blob(['%PDF-test'])); } }) }, XiaoyaDocx: {},
    XiaoyaHomeworkDB: { createDB: () => ({ get: async () => options.missing ? null : {} }) },
    XiaoyaHomeworkDocument: { compose: () => ({ title: '课程－第二章作业－复习资料' }), pdfDefinition: () => ({}), pdfBlob: async () => { await options.pdfGate; return new Blob(['%PDF-test']); }, docxBlob: async () => new Blob(options.empty ? [] : ['PKtest']) }
  });
  const file = path.resolve(__dirname, '../extension/homework-offscreen.js'); vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const sender = { id: 'pro', url: 'chrome-extension://pro/worker.js' };
  return { calls, released, progress, ignored: (message, override) => listener(message, override, () => assert.fail('must not reply')), send: (message, override) => new Promise(resolve => listener(message, override || sender, resolve)) };
}

test('offscreen reports actual format stages with the render identity', async () => {
  const f = fixture(); await f.send({ type: 'homework-render:build', key: 'b1', renderId: 'r1', options: { format: 'both' } });
  assert.deepEqual(f.progress.map(message => message.progress.stage), ['loading', 'composing', 'rendering', 'rendering']);
  assert.deepEqual(f.progress.slice(2).map(message => [message.progress.format, message.progress.current, message.progress.total]), [['pdf', 0, 2], ['docx', 1, 2]]);
  assert.ok(f.progress.every(message => message.key === 'b1' && message.renderId === 'r1'));
});
test('offscreen shares local libraries, generates requested formats and releases every URL', async () => {
  const f = fixture();
  const result = await f.send({ type: 'homework-render:build', key: 'b1', options: { format: 'both' } });
  assert.equal(result.ok, true); assert.deepEqual(Array.from(result.files, file => file.format), ['pdf', 'docx']);
  assert.equal(result.title, '课程－第二章作业－复习资料');
  assert.equal(f.calls.filter(value => typeof value === 'string').every(src => src.startsWith('chrome-extension://pro/')), true);
  await f.send({ type: 'homework-render:release', key: 'b1' }); assert.equal(f.released.length, 2);
  await f.send({ type: 'homework-render:build', key: 'b2', options: { format: 'pdf' } });
  assert.equal(f.calls.filter(value => typeof value === 'string').length, 2, 'libraries load once');
});
test('stopping a pending render prevents further files and releases partial results', async () => {
  let finish;
  const f = fixture({ pdfGate: new Promise(resolve => { finish = resolve; }) });
  const pending = f.send({ type: 'homework-render:build', key: 'stopped', options: { format: 'both' } });
  await new Promise(resolve => setImmediate(resolve));
  await f.send({ type: 'homework-render:release', key: 'stopped' });
  finish();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.error, /停止/);
  assert.equal(f.calls.some(value => value instanceof Blob), false);
});
test('offscreen rejects untrusted senders and reports library/font/content failures', async () => {
  const f = fixture();
  f.ignored({ type: 'homework-render:build' }, { id: 'pro', tab: { id: 1 } });
  f.ignored({ type: 'homework-render:build' }, { id: 'other' });
  f.ignored({ type: 'other' }, {});
  for (const option of [{ scriptError: true }, { fontError: true }, { missing: true }, { empty: true }]) {
    const result = await fixture(option).send({ type: 'homework-render:build', key: 'b1', options: { format: 'both' } });
    assert.equal(result.ok, false); assert.ok(result.error);
  }
});
