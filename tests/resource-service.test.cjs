const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const file = require.resolve('../extension/resource-service.js');
const course = '7056040204699702446';
const courseUrl = `https://whut.ai-augmented.com/app/jx-web/mycourse/${course}/resource/_/1`;
function fixture(options = {}) {
  let env, changed, alarm, listener;
  const calls = [], timers = new Map();
  const state = { alive: options.alive, active: options.active };
  const manager = { async command(message) { calls.push(['command', message.type]); return { ok: true }; },
    async recover(pause) { calls.push(['recover', pause]); }, async tick() { calls.push(['tick']); }, async isActive() { return state.active; } };
  const chrome = { runtime: { id: 'pro', getURL: name => `chrome-extension://pro/${name}`,
    async getContexts(value) { calls.push(['contexts', value]); return options.contexts || []; },
    async sendMessage(message) { calls.push(['message', message]); if (options.messageThrows) throw Error('closed'); return options.pdfReply === undefined ? { ok: true, url: 'blob:pdf', size: 100 } : options.pdfReply; } },
    storage: { session: { async get() { return { xiaoyaDownloadsAlive: state.alive }; }, async set(value) { calls.push(['session', value]); } } },
    tabs: { async get(id) { if (options.tabThrows) throw Error('closed'); return { id, url: options.url === undefined ? courseUrl : options.url }; },
      async query() { return options.tabs || []; }, async create(value) { calls.push(['create', value]); }, async update(id, value) { calls.push(['update', id, value]); } },
    scripting: { async executeScript(value) { calls.push(['inject', value]); if (options.timeout) return new Promise(() => {}); if (options.scriptThrows) throw Error('blocked'); return options.response === undefined ? [{ result: { ok: true } }] : options.response; } },
    downloads: { onChanged: { addListener(fn) { changed = fn; } } },
    offscreen: { async createDocument(value) { calls.push(['offscreen', value]); if (options.offscreenThrows) throw Error('create failed'); } },
    alarms: { create(name, value) { alarm = { name, value }; } }
  };
  const context = vm.createContext({ chrome, URL, Date, crypto: require('node:crypto').webcrypto,
    setTimeout(fn) { timers.set(1, fn); return 1; }, clearTimeout(id) { timers.delete(id); },
    XiaoyaDownloadWorker: { createManager(value) { env = value; return manager; }, probeFile() {} },
    XiaoyaResources: {}, xiaoyaPlatformRequest() {} });
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const service = context.XiaoyaResourceService.createService({ chrome, async assertIdle() { calls.push(['idle']); if (options.busy) throw Error('先停止'); } });
  return { service, env, calls, state, changed: () => changed(), get alarm() { return alarm; },
    fireTimeout() { timers.get(1)(); }, get timers() { return timers.size; },
    platform: () => env.platform('original', 1, course, { id: '7' }) };
}
test('service recovers the browser session, wakes serial work and registers download updates', async () => {
  const f = fixture({ active: true });
  assert.equal(await f.service.isActive(), true);
  assert.deepEqual(f.calls[0], ['recover', true]);
  await f.service.tick(); f.changed(); await new Promise(resolve => setImmediate(resolve));
  f.env.wake(Date.now() + 5000); assert.equal(f.alarm.name, 'xiaoya-download-retry');
  f.env.wake(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.filter(row => row[0] === 'tick').length, 3);
  const workerRestart = fixture({ alive: true }); await workerRestart.service.tick();
  assert.deepEqual(workerRestart.calls[0], ['recover', false]);
});
test('platform lookup rebinds only to the same course and uses the newest matching tab', async () => {
  const f = fixture({ tabThrows: true, tabs: [{ id: 8, url: courseUrl, lastAccessed: 1 }, { id: 9, url: courseUrl, lastAccessed: 3 }, { id: 10, url: 'https://example.com', lastAccessed: 9 }] });
  assert.equal((await f.platform()).ok, true);
  assert.equal(f.calls.find(row => row[0] === 'inject')[1].target.tabId, 9);
  assert.equal(f.timers, 0);
  const none = fixture({ url: 'invalid' });
  assert.equal((await none.platform()).code, 'CONTEXT');
  const other = fixture({ url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/1' });
  assert.equal((await other.platform()).code, 'CONTEXT');
  assert.equal(other.calls.some(row => row[0] === 'inject'), false);
});
test('platform bridge rejects missing results, injection errors and timeout and always clears timeout', async () => {
  for (const response of [[], [{}]]) {
    const f = fixture({ response }); assert.equal((await f.platform()).code, 'SOURCE'); assert.equal(f.timers, 0);
  }
  const f = fixture({ scriptThrows: true }); await assert.rejects(f.platform(), /blocked/); assert.equal(f.timers, 0);
  const timeout = fixture({ timeout: true }); const request = timeout.platform();
  await new Promise(resolve => setImmediate(resolve)); timeout.fireTimeout();
  await assert.rejects(request, error => error.code === 'NETWORK'); assert.equal(timeout.timers, 0);
});
test('PDF generation creates one offscreen document for concurrent callers and reuses an existing document', async () => {
  const f = fixture();
  const results = await Promise.all([f.env.createPdf(['1'], 1, 'a'), f.env.createPdf(['2'], 1, 'b')]);
  assert.equal(results[0].url, 'blob:pdf');
  assert.equal(f.calls.filter(row => row[0] === 'offscreen').length, 1);
  assert.equal(f.calls.filter(row => row[0] === 'message').length, 2);
  const reused = fixture({ contexts: [{}] }); await reused.env.createPdf([], 0, 'c');
  assert.equal(reused.calls.some(row => row[0] === 'offscreen'), false);
  await f.env.releasePdf(); await f.env.releasePdf('a');
  assert.equal(f.calls.at(-1)[1].type, 'resource-pdf-release');
  const closed = fixture({ messageThrows: true }); await closed.env.releasePdf('a');
});
test('PDF generation surfaces structured, missing and creation errors and permits a subsequent attempt', async () => {
  for (const pdfReply of [{ ok: false, error: '缺页' }, null]) {
    const f = fixture({ pdfReply }); await assert.rejects(f.env.createPdf([], 0, 'a'), /缺页|生成失败/);
  }
  const f = fixture({ offscreenThrows: true });
  await assert.rejects(f.env.createPdf([], 0, 'a'), /create failed/);
  await assert.rejects(f.env.createPdf([], 0, 'b'), /create failed/);
  assert.equal(f.calls.filter(row => row[0] === 'offscreen').length, 2);
});
test('resources page query strings are accepted, bad senders rejected and busy open is blocked', async () => {
  const f = fixture();
  assert.equal((await f.service.handle({ type: 'resource-get' }, { id: 'pro', url: 'chrome-extension://pro/downloads.html?tabId=1' })).ok, true);
  await assert.rejects(f.service.handle({ type: 'resource-get' }, { id: 'pro' }), /资源操作/);
  const busy = fixture({ busy: true }); await assert.rejects(busy.service.handle({ type: 'resource-open' }, { id: 'pro', url: 'chrome-extension://pro/sidepanel.html' }), /停止/);
});
