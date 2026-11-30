const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const extension = path.resolve(__dirname, '../extension');
const courseUrl = 'https://whut.ai-augmented.com/app/jx-web/mycourse/7056040204699702446/resource/_/1';
const ui = { id: 'test', url: 'chrome-extension://test/sidepanel.html' };

function fixture({ learning = false, answering = false, pending = false, active = false, originalGate, scanGate } = {}) {
  let listener, alarm, changed;
  const local = {}, session = { xiaoyaDownloadsAlive: true, xiaoyaRun: { enabled: learning }, xiaoyaPendingScan: pending ? {} : null };
  const requests = [], injected = [], created = [], updates = [], cancelled = [];
  const tabs = new Map([[1, { id: 1, url: courseUrl, lastAccessed: 10 }]]);
  const browserDownloads = new Map();
  const chrome = {
    runtime: { id: 'test', getURL: name => `chrome-extension://test/${name}`,
      onMessage: { addListener(fn) { listener = fn; } },
      async sendMessage(message) { if (message.type === 'resource-pdf-build') return { ok: true, url: 'blob:pdf', size: 100 }; return { ok: true }; },
      async getContexts() { return []; } },
    offscreen: { async createDocument(value) { created.push(value); } },
    storage: {},
    alarms: { create() {}, onAlarm: { addListener(fn) { alarm = fn; } } },
    tabs: { async get(id) { if (!tabs.has(id)) throw Error('missing tab'); return tabs.get(id); },
      async query(q) { return [...tabs.values()].filter(tab => q.url?.includes('downloads.html') ? tab.url.includes('downloads.html') : tab.url.startsWith('https://whut.ai-augmented.com/')); },
      async create(value) { created.push(value); tabs.set(8, { id: 8, ...value }); return tabs.get(8); },
      async update(id, value) { updates.push({ id, ...value }); Object.assign(tabs.get(id), value); },
      onUpdated: { addListener() {} }, onRemoved: { addListener() {} } },
    scripting: { async executeScript(value) {
      injected.push(value);
      if (value.args[0] !== 'scan') return [{ result: originalGate ? await originalGate : { ok: true, url: 'https://oss.ai-augmented.com/a.ppt', size: 100 } }];
      if (scanGate) await scanGate;
      return [{ result: { ok: true, courseName: '编译原理', rows: [
      { id: '1', type: 1, name: '章节' }, { id: '7000000000000000001', parent_id: '1', type: 6, name: '课件.ppt' }
    ] } }]; } },
    downloads: { onChanged: { addListener(fn) { changed = fn; } },
      async download(value) { requests.push(value); browserDownloads.set(1, { id: 1, filename: value.filename, state: 'in_progress', byExtensionId: 'test' }); return 1; },
      async search(q) { return [...browserDownloads.values()].filter(d => !q.id || q.id === d.id); },
      async cancel(id) { cancelled.push(id); Object.assign(browserDownloads.get(id), { state: 'interrupted', error: 'USER_CANCELED' }); } }
  };
  for (const [name, data] of [['local', local], ['session', session]]) chrome.storage[name] = {
    async get() { return structuredClone(data); }, async set(value) { Object.assign(data, structuredClone(value)); }, async remove(key) { delete data[key]; }
  };
  const context = vm.createContext({ chrome, URL, setTimeout, clearTimeout, structuredClone, crypto: require('node:crypto').webcrypto });
  context.XiaoyaAnswerBatch = { eligible: () => true };
  context.XiaoyaTaskData = { createTaskStore: () => ({ currentAccount: async () => 'a', load: async () => ({ status: 'ok', account: 'a', tasks: [{ id: '1' }] }) }) };
  context.XiaoyaAnswerDriver = { createDriver: () => ({}) };
  context.XiaoyaAnswerBatch.createEngine = () => ({ busy: () => answering, get: async () => null, start: async () => ({ ok: true }) });
  context.importScripts = (...names) => names.filter(name => name.startsWith('resource')).forEach(name => {
    vm.runInContext(fs.readFileSync(path.join(extension, name), 'utf8'), context, { filename: path.join(extension, name) });
    if (name === 'resource-worker.js') context.XiaoyaDownloadWorker.probeFile = async () => ({ expectedBytes: 100 });
  });
  vm.runInContext(fs.readFileSync(path.join(extension, 'worker.js'), 'utf8'), context, { filename: path.join(extension, 'worker.js') });
  if (active) local.xiaoyaDownloads = { phase: 'running', items: [{ id: '1', status: 'waiting', retryAt: Date.now() + 100000 }], files: [], generation: 1 };
  return { local, session, tabs, created, updates, injected, requests, cancelled, browserDownloads,
    send(message, sender = ui) { return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('后台未处理资源消息')), 1000);
      listener({ tabId: 1, ...message }, sender, value => { clearTimeout(timeout); resolve(value); });
    }); },
    async flush() { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); },
    tick: () => alarm({ name: 'xiaoya-download-retry' }), changed: () => changed() };
}
test('Pro manifest keeps side panel and packages the resource page with only the required file host', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
  assert.equal(manifest.name, '小雅助手 Pro');
  assert.equal(manifest.side_panel.default_path, 'sidepanel.html');
  assert.ok(manifest.permissions.includes('downloads'));
  assert.ok(manifest.permissions.includes('offscreen'));
  assert.ok(manifest.host_permissions.includes('https://oss.ai-augmented.com/*'));
  const html = fs.readFileSync(path.join(extension, 'downloads.html'), 'utf8');
  assert.match(html, /小雅助手 Pro/);
  assert.doesNotMatch(html, /小雅刷课助手/);
});
test('Pro side panel scans, selects and downloads through the real worker without opening a page', async () => {
  const f = fixture();
  const { window } = parseHTML(fs.readFileSync(path.join(extension, 'sidepanel.html'), 'utf8'));
  const button = window.document.getElementById('resourceDownload');
  assert.ok(button, '侧栏必须有资源下载入口');
  const sent = [];
  const context = vm.createContext({ document: window.document, setTimeout, clearTimeout,
    ResizeObserver: class { observe() {} },
    XiaoyaResources: require('../extension/resources.js'),
    chrome: { tabs: { query: async () => [{ id: 1 }] }, storage: { onChanged: { addListener() {} } },
      runtime: { async sendMessage(value) { sent.push(value); return f.send(value); } } } });
  vm.runInContext(fs.readFileSync(path.join(extension, 'panel-resources.js'), 'utf8'), context, { filename: path.join(extension, 'panel-resources.js') });
  button.click(); await f.flush();
  assert.deepEqual(sent.map(message => message.type), ['resource-get', 'resource-scan']);
  assert.equal(window.document.querySelectorAll('#resourceList .row').length, 1);
  assert.equal(f.created.length, 0);
  const input = window.document.querySelector('#resourceList .row input');
  input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true })); await f.flush();
  assert.equal(f.local.xiaoyaDownloads.files[0].selected, true);
  window.document.getElementById('resourceStart').click(); await f.flush();
  assert.equal(f.requests.length, 1);
  assert.equal(f.local.xiaoyaDownloads.items[0].status, 'downloading');
  button.click(); await f.flush();
  assert.equal(f.local.xiaoyaDownloads.phase, 'running', '返回任务列表不会停止下载');
  Object.assign(f.browserDownloads.get(1), { state: 'complete', fileSize: 100, bytesReceived: 100, mime: 'application/vnd.ms-powerpoint' });
  f.changed(); await f.flush();
  button.click(); await f.flush();
  assert.match(window.document.getElementById('resourceSummary').textContent, /已下载 1 \/ 1 个/);
  assert.equal(button.disabled, false);
  assert.equal(f.created.length, 0);
});
test('Pro opens one resource manager tab and reuses it on repeated clicks', async () => {
  const f = fixture();
  assert.equal((await f.send({ type: 'resource-open' })).ok, true);
  assert.match(f.created[0].url, /downloads.html\?tabId=1$/);
  assert.equal((await f.send({ type: 'resource-open' })).ok, true);
  assert.equal(f.created.length, 1); assert.equal(f.updates[0].id, 8);
});
test('resource commands reject course content scripts and other extension pages', async () => {
  const f = fixture();
  for (const sender of [{ id: 'test', tab: { id: 1 }, url: courseUrl }, { id: 'other', url: ui.url }, { id: 'test', url: 'chrome-extension://test/random.html' }]) {
    assert.match((await f.send({ type: 'resource-scan' }, sender)).error, /资源操作/);
  }
  assert.equal(f.injected.length, 0);
});
test('resource scan is blocked during Pro learning, pending login, and automatic answering', async () => {
  for (const options of [{ learning: true }, { pending: true }, { answering: true }]) {
    const f = fixture(options);
    assert.match((await f.send({ type: 'resource-scan' })).error, /停止/);
    assert.equal(f.injected.length, 0);
  }
});
test('Pro scan, video start and automatic answer start cannot overlap an active resource batch', async () => {
  const f = fixture({ active: true }); await f.flush();
  for (const message of [{ type: 'scan' }, { type: 'start' }, { type: 'start-selected' }, { type: 'auto:start', ids: ['1'], account: 'a' }]) {
    assert.match((await f.send(message)).error, /资源.*停止|停止.*资源/);
  }
});
test('Pro scan preserves string resource IDs and does not download unselected files', async () => {
  const f = fixture();
  const reply = await f.send({ type: 'resource-scan' });
  assert.equal(reply.ok, true); assert.equal(reply.state.files[0].id, '7000000000000000001');
  assert.equal(reply.state.files[0].selected, false); assert.equal(f.requests.length, 0);
  assert.equal(f.injected[0].world, 'MAIN');
});
test('Pro resource downloads reach completion only after the browser confirms file content length', async () => {
  const f = fixture(); await f.send({ type: 'resource-scan' });
  await f.send({ type: 'resource-start', ids: ['7000000000000000001'] }); await f.flush();
  assert.equal(f.requests.length, 1); assert.equal(f.local.xiaoyaDownloads.items[0].status, 'downloading');
  Object.assign(f.browserDownloads.get(1), { state: 'complete', fileSize: 100, bytesReceived: 100, mime: 'application/vnd.ms-powerpoint' });
  f.changed(); await f.flush();
  assert.equal(f.local.xiaoyaDownloads.items[0].status, 'complete');
  assert.equal(f.local.xiaoyaDownloads.phase, 'done');
});
test('Pro stop bypasses an unresolved scan and discards its late course results', async () => {
  let release;
  const f = fixture({ scanGate: new Promise(resolve => { release = resolve; }) });
  const scanning = f.send({ type: 'resource-scan' }); await f.flush();
  assert.equal(f.local.xiaoyaDownloads.phase, 'scanning');
  assert.equal((await f.send({ type: 'resource-stop' })).ok, true);
  release(); await scanning;
  assert.equal(f.local.xiaoyaDownloads.phase, 'paused'); assert.equal(f.local.xiaoyaDownloads.files.length, 0);
});
test('Pro stop ignores a late source response and resume obtains a fresh address', async () => {
  let release;
  const f = fixture({ originalGate: new Promise(resolve => { release = resolve; }) });
  await f.send({ type: 'resource-scan' }); await f.send({ type: 'resource-start', ids: ['7000000000000000001'] }); await f.flush();
  assert.equal((await f.send({ type: 'resource-stop' })).ok, true);
  release({ ok: true, url: 'https://oss.ai-augmented.com/a.ppt', size: 100 }); await f.flush();
  assert.equal(f.requests.length, 0);
  await f.send({ type: 'resource-resume' }); await f.flush(); assert.equal(f.requests.length, 1);
  assert.equal(f.injected.filter(row => row.args[0] === 'resolve').length, 2);
  await f.send({ type: 'resource-stop' }); assert.equal(f.cancelled.length, 1);
});
