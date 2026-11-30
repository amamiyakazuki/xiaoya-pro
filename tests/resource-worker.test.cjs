const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createManager } = require('../extension/resource-worker.js');
const R = require('../extension/resources.js');
function fixture(options = {}) {
  const local = {};
  const downloads = new Map();
  const requests = [];
  const cancelled = [];
  let clock = 100000;
  let sequence = 0;
  let resolveSource;
  const storage = { async get(key) { return { [key]: structuredClone(local[key]) }; }, async set(values) { Object.assign(local, structuredClone(values)); } };
  const chrome = { runtime: { id: 'extension' }, storage: { local: storage }, downloads: {
    async download(request) { requests.push(request); const id = ++sequence; downloads.set(id, { id, state: 'in_progress', filename: request.filename, bytesReceived: 0, totalBytes: 100, fileSize: 100, mime: 'application/vnd.ms-powerpoint', byExtensionId: 'extension' }); return id; },
    async search(query) { return query.id ? [...downloads.values()].filter(item => item.id === query.id) : [...downloads.values()]; },
    async cancel(id) { cancelled.push(id); if (downloads.has(id)) Object.assign(downloads.get(id), { state: 'interrupted', error: 'USER_CANCELED' }); }
  } };
  const env = { chrome, R, now: () => clock, uuid: () => String(++sequence), wake() {},
    async platform(action) {
      if (action === 'scan') return { ok: true, courseName: '课程', rows: [
        { id: '1', name: 'root', type: 1 },
        { id: '100000000000000001', parent_id: '1', type: 6, name: 'a.ppt' },
        { id: '100000000000000002', parent_id: '1', type: 6, name: 'b.ppt' }
      ] };
      if (options.pending) return new Promise(resolve => { resolveSource = resolve; });
      if (options.sourceError) return { ok: false, code: options.sourceError, error: '取址失败' };
      return { ok: true, url: 'https://oss.ai-augmented.com/a.ppt', size: 100 };
    },
    async probe() { if (options.probeError) throw Object.assign(new Error('临时失败'), { code: options.probeError }); return { expectedBytes: 100 }; },
    async createPdf() { return { url: 'blob:pdf', size: 100 }; }, async releasePdf() {},
    async assertIdle() { if (options.learning) throw new Error('学习队列正在运行'); },
    async tab() { return { url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/7056040204699702446/resource' }; }
  };
  let manager = createManager(env);
  return { options, local, downloads, requests, cancelled, env,
    get manager() { return manager; },
    restart() { manager = createManager(env); return manager; },
    advance(ms) { clock += ms; },
    releaseSource() { resolveSource({ ok: true, url: 'https://oss.ai-augmented.com/a.ppt' }); },
    async scan() { return manager.command({ type: 'resource-scan', tabId: 1 }); },
    async start(ids = ['100000000000000001', '100000000000000002']) { return manager.command({ type: 'resource-start', ids }); },
    async state() { return manager.command({ type: 'resource-get' }); }
  };
}
test('videos use probed bytes instead of metadata and still verify completed file size', async () => {
  const f = fixture(); await f.scan();
  Object.assign(f.local.xiaoyaDownloads.files[0], { kind: 'video', type: 9, name: 'class.mp4' });
  f.env.platform = async () => ({ ok: true, url: 'https://vod.ai-augmented.com/original/workflow/class.mp4', size: 999 });
  await f.start(['100000000000000001']); await f.manager.tick();
  assert.equal(f.requests.length, 1);
  assert.equal((await f.state()).state.items[0].expectedBytes, 100);
  Object.assign([...f.downloads.values()][0], { state: 'complete', fileSize: 90, bytesReceived: 90, mime: 'video/mp4' });
  await f.manager.tick();
  assert.equal((await f.state()).state.items[0].status, 'failed');
});

test('progress refresh samples browser bytes, speed and remaining time without download events', async () => {
  const f = fixture(); await f.scan(); await f.start(['100000000000000001']); await f.manager.tick();
  const download = [...f.downloads.values()][0];
  await f.manager.command({ type: 'resource-progress' });
  Object.assign(download, { bytesReceived: 25 }); f.advance(1000);
  const item = (await f.manager.command({ type: 'resource-progress' })).state.items[0];
  assert.equal(item.receivedBytes, 25);
  assert.equal(item.bytesPerSecond, 25);
  assert.equal(item.remainingSeconds, 3);
  assert.equal(f.requests.length, 1);
});

test('progress polling wakes the queue only after the active browser download ends', async () => {
  const f = fixture(); await f.scan(); await f.start(['100000000000000001']); await f.manager.tick();
  let wakes = 0; f.env.wake = () => wakes++;
  await f.manager.command({ type: 'resource-progress' });
  assert.equal(wakes, 0, 'polling must not immediately reconcile a second time and erase the speed sample');
  Object.assign([...f.downloads.values()][0], { state: 'complete', bytesReceived: 100 });
  await f.manager.command({ type: 'resource-progress' });
  assert.equal(wakes, 1);
});

test('scan starts unselected; only chosen resources download serially and completion is confirmed', async () => {
  const f = fixture(); await f.scan();
  assert.ok((await f.state()).state.files.every(file => !file.selected));
  await f.start(['100000000000000002']); await f.manager.tick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].filename, '小雅课程/课程/b.ppt');
  assert.equal((await f.state()).state.items[0].status, 'downloading');
  Object.assign([...f.downloads.values()][0], { state: 'complete', bytesReceived: 100 });
  await f.manager.tick();
  assert.equal((await f.state()).state.items[0].status, 'complete');
  assert.equal((await f.state()).state.phase, 'done');
});
test('explicitly starting a completed selection downloads a fresh copy with fresh progress', async () => {
  const f = fixture(); await f.scan(); await f.start(['100000000000000001']); await f.manager.tick();
  const original = [...f.downloads.values()][0];
  Object.assign(original, { state: 'complete', bytesReceived: 100 });
  await f.manager.tick();
  assert.equal((await f.state()).state.items[0].status, 'complete');
  const fresh = (await f.start(['100000000000000001'])).state.items[0];
  assert.equal(fresh.status, 'waiting');
  assert.equal(fresh.downloadId, undefined);
  assert.equal(fresh.receivedBytes, undefined);
  await f.manager.tick();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].conflictAction, 'uniquify');
  assert.equal((await f.state()).state.items[0].receivedBytes, 0);
  assert.equal(original.state, 'complete');
  assert.equal(f.cancelled.length, 0);
});

test('duplicate start is rejected and stopping ignores late source responses', async () => {
  const f = fixture({ pending: true }); await f.scan(); await f.start();
  const pending = f.manager.tick(); await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(f.start(), /正在/);
  await f.manager.command({ type: 'resource-stop' }); f.releaseSource(); await pending;
  assert.equal(f.requests.length, 0);
  assert.equal((await f.state()).state.phase, 'paused');
});
test('stop cancels current browser download and preserves complete files on resume', async () => {
  const f = fixture(); await f.scan(); await f.start(); await f.manager.tick();
  Object.assign([...f.downloads.values()][0], { state: 'complete', bytesReceived: 100 });
  await f.manager.tick();
  assert.equal(f.requests.length, 2);
  await f.manager.command({ type: 'resource-stop' });
  assert.equal(f.cancelled.length, 1);
  await f.manager.command({ type: 'resource-resume' }); await f.manager.tick();
  assert.equal(f.requests.length, 3);
  assert.equal((await f.state()).state.items.filter(item => item.status === 'complete').length, 1);
});
test('login failure pauses entire batch and source failures do not count as downloaded', async () => {
  const f = fixture({ sourceError: 'AUTH' }); await f.scan(); await f.start(); await f.manager.tick();
  assert.equal((await f.state()).state.phase, 'paused');
  assert.equal(f.requests.length, 0);
  assert.equal((await f.state()).state.items.filter(item => item.status === 'complete').length, 0);
});
test('network retry budget is two and a permanently failing file does not block the next', async () => {
  const f = fixture({ sourceError: 'NETWORK' }); await f.scan(); await f.start();
  for (let i = 0; i < 12; i++) { await f.manager.tick(); f.advance(10000); }
  const state = (await f.state()).state;
  assert.equal(state.phase, 'done');
  assert.ok(state.items.every(item => item.status === 'failed'));
  assert.equal(f.requests.length, 0);
});
test('service worker restart joins existing download instead of dispatching a second one', async () => {
  const f = fixture(); await f.scan(); await f.start(); await f.manager.tick();
  f.restart(); await f.manager.recover(false); await f.manager.tick();
  assert.equal(f.requests.length, 1);
  Object.assign([...f.downloads.values()][0], { state: 'complete', bytesReceived: 100 });
  await f.manager.tick(); assert.equal(f.requests.length, 2);
});
test('browser restart pauses unstarted work until the student explicitly continues', async () => {
  const f = fixture(); await f.scan(); await f.start();
  f.restart(); await f.manager.recover(true); await f.manager.tick();
  assert.equal(f.requests.length, 0);
  assert.equal((await f.state()).state.phase, 'paused');
});
test('wrong bytes and HTML completion fail, with independent remaining work', async () => {
  const f = fixture(); await f.scan(); await f.start(); await f.manager.tick();
  Object.assign([...f.downloads.values()][0], { state: 'complete', mime: 'text/html', bytesReceived: 100 });
  await f.manager.tick(); assert.notEqual((await f.state()).state.items[0].status, 'complete');
});
test('learning queue, unselected start and unrelated tab are rejected', async () => {
  const f = fixture({ learning: true }); await assert.rejects(f.scan(), /学习/);
  f.options.learning = false; await f.scan(); await assert.rejects(f.start([]), /选择/);
  f.env.tab = async () => ({ url: 'https://example.com/app/jx-web/mycourse/1/resource' });
  await assert.rejects(f.scan(), /课程/);
});
test('selection is persisted; empty retries and invalid commands fail without changing jobs', async () => {
  const f = fixture(); await f.scan();
  await f.manager.command({ type: 'resource-select', ids: ['100000000000000002'] });
  assert.equal((await f.state()).state.files[1].selected, true);
  await assert.rejects(f.manager.command({ type: 'resource-select' }), /格式/);
  await assert.rejects(f.manager.command({ type: 'resource-resume' }), /没有/);
  await assert.rejects(f.manager.command({ type: 'resource-retry' }), /没有/);
  await assert.rejects(f.manager.command({ type: 'invalid' }), /不支持/);
  await f.start(); await assert.rejects(f.scan(), /正在/);
  await assert.rejects(f.manager.command({ type: 'resource-select', ids: [] }), /正在/);
});
test('cancelled scans ignore both late success and late errors without replacing the previous course', async () => {
  for (const fails of [false, true]) {
    const f = fixture(); await f.scan();
    let finish;
    f.env.platform = () => new Promise((resolve, reject) => { finish = fails ? () => reject(new Error('timeout')) : () => resolve({ ok: true, courseName: '另一课程', rows: [] }); });
    const pending = f.scan(); await new Promise(resolve => setImmediate(resolve));
    await f.manager.command({ type: 'resource-stop' }); finish(); await pending;
    assert.equal((await f.state()).state.courseName, '课程');
    assert.equal((await f.state()).state.phase, 'paused');
  }
});
test('original source failure exports a complete preview locally; persisted state contains no file URLs', async () => {
  const f = fixture(); await f.scan();
  f.env.platform = async action => action === 'resolve' ? { ok: false, code: 'SOURCE', error: '没有原件' } : { ok: true, preview: true, pageCount: 1, images: ['https://oss.ai-augmented.com/1.png'] };
  await f.start(['100000000000000001']); await f.manager.tick(); await f.manager.tick();
  assert.equal(f.requests[0].url, 'blob:pdf'); assert.match(f.requests[0].filename, /预览版/);
  assert.ok(!JSON.stringify(f.local).includes('https://'));
  Object.assign([...f.downloads.values()][0], { state: 'complete', bytesReceived: 100, mime: 'application/pdf' });
  await f.manager.tick(); assert.equal((await f.state()).state.items[0].status, 'complete');
});
test('preview resolution cannot silently switch back to an original source and loop forever', async () => {
  const f = fixture(); await f.scan();
  f.env.chrome.downloads.download = async () => { throw new Error('无法保存文件'); };
  await f.start(['100000000000000001']);
  for (let i = 0; i < 5; i++) await f.manager.tick();
  assert.equal((await f.state()).state.phase, 'done');
});
test('expired signed URLs are resolved once more; stopped PDF assembly cannot dispatch late', async () => {
  const f = fixture(); await f.scan(); let probes = 0;
  f.env.probe = async () => { if (++probes === 1) throw Object.assign(new Error('expired'), { code: 'EXPIRED' }); return { expectedBytes: 100 }; };
  await f.start(['100000000000000001']); await f.manager.tick(); await f.manager.tick();
  assert.equal(probes, 2); assert.equal(f.requests.length, 1);
  const p = fixture(); await p.scan();
  p.env.platform = async action => action === 'resolve' ? { ok: false, code: 'SOURCE', error: '没有原件' } : { ok: true, preview: true, pageCount: 1, images: ['https://oss.ai-augmented.com/1.png'] };
  let finishPdf; const released = [];
  p.env.createPdf = () => new Promise(resolve => { finishPdf = resolve; }); p.env.releasePdf = async key => released.push(key);
  await p.start(['100000000000000001']); await p.manager.tick();
  const pending = p.manager.tick(); await new Promise(resolve => setImmediate(resolve));
  await p.manager.command({ type: 'resource-stop' }); finishPdf({ url: 'blob:pdf', size: 100 }); await pending;
  assert.equal(p.requests.length, 0); assert.ok(released.length > 0);
});
test('a crashed dispatch finds the existing browser record; ambiguous records pause instead of duplicating', async () => {
  for (const ambiguous of [false, true]) {
    const f = fixture(); await f.scan(); await f.start(['100000000000000001']); await f.manager.tick();
    const item = f.local.xiaoyaDownloads.items[0]; delete item.downloadId; item.status = 'dispatching';
    if (ambiguous) f.downloads.set(100, { ...[...f.downloads.values()][0], id: 100 });
    f.restart(); await f.manager.recover(false); await f.manager.tick();
    assert.equal(f.requests.length, 1);
    assert.equal((await f.state()).state.phase, ambiguous ? 'paused' : 'running');
  }
});
test('interrupted and missing browser downloads stay distinct from successful files', async () => {
  for (const reason of ['NETWORK_FAILED', 'SERVER_FORBIDDEN', 'FILE_ACCESS_DENIED', 'missing']) {
    const f = fixture(); await f.scan(); await f.start(); await f.manager.tick();
    if (reason === 'missing') f.downloads.clear();
    else Object.assign([...f.downloads.values()][0], { state: 'interrupted', error: reason });
    await f.manager.tick();
    assert.equal((await f.state()).state.items.filter(item => item.status === 'complete').length, 0);
  }
});
test('source errors are isolated and explicit retry skips already successful files', async () => {
  const f = fixture(); await f.scan(); await f.start(); await f.manager.tick();
  Object.assign([...f.downloads.values()][0], { state: 'complete', bytesReceived: 100 }); await f.manager.tick();
  f.downloads.clear(); await f.manager.tick();
  await f.manager.command({ type: 'resource-retry' }); await f.manager.tick();
  assert.equal(f.requests.length, 3);
  assert.equal((await f.state()).state.items[0].status, 'complete');
});
test('recovery abandons an interrupted PDF job and starts a new generation', async () => {
  const f = fixture(); await f.scan(); await f.start(['100000000000000001']);
  const state = f.local.xiaoyaDownloads;
  state.items[0].status = 'resolving'; state.items[0].pdfKey = 'orphan-pdf';
  const generation = state.generation; const released = [];
  f.env.releasePdf = async key => released.push(key);
  f.restart(); await f.manager.recover(true);
  assert.deepEqual(released, ['orphan-pdf']);
  assert.ok((await f.state()).state.generation > generation);
  assert.equal((await f.state()).state.items[0].status, 'waiting');
});
test('scan failures keep the previous list and never present a failed response as an empty course', async () => {
  const f = fixture(); await f.scan();
  f.env.platform = async () => ({ ok: false, code: 'NETWORK', error: '目录加载失败' });
  await assert.rejects(f.scan(), /目录加载失败/);
  assert.equal((await f.state()).state.files.length, 2);
  assert.equal((await f.state()).state.phase, 'paused');
});
test('size mismatches, incomplete previews and duplicate starts do not submit invalid files', async () => {
  const f = fixture(); await f.scan(); await f.start(['100000000000000001']);
  f.env.probe = async () => ({ expectedBytes: 90 });
  await f.manager.tick();
  f.env.platform = async () => ({ ok: true, preview: true, pageCount: 2, images: ['https://oss.ai-augmented.com/1.png'] });
  await f.manager.tick(); await f.manager.tick();
  assert.equal(f.requests.length, 0); assert.equal((await f.state()).state.items[0].status, 'failed');
  await f.start(['100000000000000001']);
  let finish;
  f.env.platform = () => new Promise(resolve => { finish = resolve; });
  const pending = f.manager.tick(); await new Promise(resolve => setImmediate(resolve));
  await f.manager.tick();
  await f.manager.command({ type: 'resource-stop' }); finish({ ok: true, url: 'https://oss.ai-augmented.com/a.ppt' }); await pending;
  assert.equal(f.requests.length, 0);
});
test('storage failure after browser dispatch pauses, then joins the original download without duplication', async () => {
  const f = fixture(); await f.scan(); await f.start(['100000000000000001']);
  const save = f.env.chrome.storage.local.set; let failed = false;
  f.env.chrome.storage.local.set = async values => {
    if (!failed && values.xiaoyaDownloads?.items[0]?.status === 'downloading') { failed = true; throw new Error('storage write failed'); }
    return save(values);
  };
  await f.manager.tick();
  assert.equal((await f.state()).state.phase, 'paused'); assert.equal(f.requests.length, 1);
  await f.manager.command({ type: 'resource-resume' }); await f.manager.tick();
  assert.equal(f.requests.length, 1);
});
test('a PDF completing during stop is retained and its temporary URL is released', async () => {
  const f = fixture(); await f.scan();
  const released = [];
  f.env.releasePdf = async key => released.push(key);
  f.env.platform = async action => action === 'resolve' ? { ok: false, code: 'SOURCE', error: '没有原件' } : { ok: true, preview: true, pageCount: 1, images: ['https://oss.ai-augmented.com/1.png'] };
  await f.start(['100000000000000001']); await f.manager.tick(); await f.manager.tick();
  Object.assign([...f.downloads.values()][0], { state: 'complete', bytesReceived: 100, mime: 'application/pdf' });
  f.env.chrome.downloads.cancel = async () => { throw new Error('already complete'); };
  await f.manager.command({ type: 'resource-stop' });
  assert.equal((await f.state()).state.items[0].status, 'complete');
  assert.equal(released.length, 1);
});
test('retry backoff waits for its deadline and context failures pause instead of consuming retries', async () => {
  const f = fixture({ sourceError: 'NETWORK' }); await f.scan(); await f.start(['100000000000000001']);
  await f.manager.tick(); assert.equal((await f.state()).state.items[0].retries, 1);
  await f.manager.tick(); assert.equal((await f.state()).state.items[0].retries, 1);
  f.advance(2000); await f.manager.tick(); assert.equal((await f.state()).state.items[0].retries, 2);
  f.advance(4999); await f.manager.tick(); assert.equal((await f.state()).state.items[0].status, 'waiting');
  f.advance(1); await f.manager.tick(); assert.equal((await f.state()).state.items[0].status, 'failed');
  const c = fixture({ sourceError: 'CONTEXT' }); await c.scan(); await c.start(); await c.manager.tick();
  assert.equal((await c.state()).state.phase, 'paused');
  assert.equal((await c.state()).state.items[0].retries, 0);
});
test('unknown file sizes rely on confirmed browser completion, and signed addresses never enter errors', async () => {
  const f = fixture(); await f.scan(); await f.start(['100000000000000001']);
  f.env.platform = async () => ({ ok: true, url: 'https://oss.ai-augmented.com/a.ppt' });
  f.env.probe = async () => ({});
  await f.manager.tick();
  Object.assign([...f.downloads.values()][0], { state: 'complete', totalBytes: -1, fileSize: -1, bytesReceived: 90 });
  await f.manager.tick(); assert.equal((await f.state()).state.items[0].status, 'complete');
  const error = fixture({ sourceError: 'SOURCE' }); await error.scan(); await error.start(['100000000000000001']);
  error.env.platform = async () => { throw new Error('下载失败 https://oss.ai-augmented.com/a?signature=secret'); };
  await error.manager.tick();
  assert.ok(!JSON.stringify(error.local).includes('signature=secret'));
});
test('failed preview assembly releases its job and is reported independently', async () => {
  const f = fixture(); await f.scan(); const released = [];
  f.env.platform = async action => action === 'resolve' ? { ok: false, code: 'SOURCE', error: '没有原件' } : { ok: true, preview: true, pageCount: 1, images: ['https://oss.ai-augmented.com/1.png'] };
  f.env.createPdf = async () => { throw new Error('预览图片缺页'); }; f.env.releasePdf = async key => released.push(key);
  await f.start(['100000000000000001']); await f.manager.tick(); await f.manager.tick(); await f.manager.tick();
  assert.equal((await f.state()).state.items[0].status, 'failed'); assert.ok(released.length > 0);
});
