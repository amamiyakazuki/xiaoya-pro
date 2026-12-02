const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { orderedTasks } = require('../extension/homework-service.js');
const task = { id: '11:31', courseId: '11', nodeId: '21', taskId: '31', courseName: '课程', name: '作业', typeCode: 2, url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/21' };
const rows = [{ id: '20', parent_id: '1', name: '第二章' }, { id: '21', parent_id: '20', name: '章节作业', task_id: '31' }];

test('download filename uses the rendered assignment title and safely removes path characters', async () => {
  const f = fixture();
  f.chrome.runtime.sendMessage = async () => ({ ok: true, title: '信息安全－2 对称加密算法－作业/测练(2)－复习资料', files: [{ format: 'docx', url: 'blob:word' }] });
  await f.env.generate({ key: 'names', courseName: '信息安全', options: {} }, new AbortController().signal);
  const filenames = f.calls.filter(value => value.filename).map(value => value.filename);
  assert.equal(filenames.length, 1);
  for (const filename of filenames) {
    assert.match(filename, /信息安全－2 对称加密算法－作业_测练\(2\)－复习资料－\d{4}-\d{2}-\d{2}\.docx$/);
    assert.equal(filename.split('/').length, 4);
  }
});

test('missing rendered titles fail before downloading and still release generated files', async () => {
  for (const title of [undefined, '', 123]) {
    const f = fixture(), send = f.chrome.runtime.sendMessage;
    f.chrome.runtime.sendMessage = async message => message.type === 'homework-render:build' ? { ok: true, title, files: [{ format: 'docx', url: 'blob:file' }] } : send(message);
    await assert.rejects(f.env.generate({ key: 'invalid-title', courseName: '课程', options: {} }, new AbortController().signal), /资料标题缺失/);
    assert.equal(f.calls.some(value => value.filename), false);
    assert.equal(f.calls.at(-1).type, 'homework-render:release');
  }
});

test('render progress requires the current offscreen sender and render identity', async () => {
  const f = fixture(), updates = [];
  const sender = { id: 'pro', url: 'chrome-extension://pro/resource-offscreen.html' };
  const message = { type: 'homework-render:progress', key: 'b1', renderId: 'r1', progress: { stage: 'rendering' } };
  await f.service.progress(message, sender); assert.equal(updates.length, 0);
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async value => {
    if (value.type === 'homework-render:build') {
      for (const invalid of [{ ...sender, tab: { id: 2 } }, { ...sender, id: 'other' }, f.panel]) await f.service.progress(message, invalid);
      await f.service.progress({ ...message, renderId: 'old' }, sender);
      await f.service.progress({ ...message, key: 'old' }, sender);
      await f.service.progress({ ...message, progress: { stage: 'downloading' } }, sender);
      assert.equal(updates.length, 0);
      await f.service.progress(message, sender);
    }
    return send(value);
  };
  await f.env.generate({ key: 'b1', renderId: 'r1', courseName: '课程', options: {} }, new AbortController().signal, async progress => updates.push(progress));
  assert.deepEqual(updates.map(value => value.stage), ['rendering', 'downloading']);
  await f.service.progress(message, sender); assert.equal(updates.length, 2);
});

test('reader reports page counts and downloader reports actual received bytes', async () => {
  const f = fixture(), reading = [], downloading = [];
  await f.env.read(task, {}, new AbortController().signal, async value => reading.push(value));
  assert.deepEqual(reading.map(value => value.stage), ['opening', 'reading', 'reading']);
  assert.equal(reading.at(-1).current, 1); assert.equal(reading.at(-1).total, 1);
  let searched = 0;
  f.chrome.downloads.search = async () => ++searched === 1 ? [{ state: 'in_progress', bytesReceived: 25, totalBytes: 100 }] : [{ state: 'complete' }];
  await f.env.generate({ key: 'batch', courseName: '课程', options: {} }, new AbortController().signal, async value => downloading.push(value));
  assert.deepEqual(downloading.map(value => [value.stage, value.current, value.total]), [['downloading', undefined, undefined], ['downloading', 25, 100]]);
});
test('course ordering joins string IDs and rejects missing or ambiguous tasks', () => {
  assert.deepEqual(orderedTasks(rows, [task], '11')[0].chapters, ['第二章']);
  assert.throws(() => orderedTasks(rows, [task, task], '11'), /多份/);
  assert.throws(() => orderedTasks([], [task], '11'), /匹配/);
  assert.throws(() => orderedTasks([...rows, rows[0]], [task], '11'), /重复/);
  assert.throws(() => orderedTasks([{ ...rows[0], parent_id: '21' }, rows[1]], [task], '11'), /循环/);
  assert.throws(() => orderedTasks([rows[1]], [task], '11'), /不完整/);
  assert.deepEqual(orderedTasks(rows, [{ ...task, typeCode: 4 }], '11'), []);
});

test('homework scans resolve course only from the selected tab and use a scoped task query', async () => {
  const f = fixture();
  f.tabs.set(90, { id: 90, url: task.url });
  await f.service.handle({ type: 'homework-export:scan', tabId: 90, courseId: '99' }, f.panel);
  assert.equal(f.calls.find(call => call.command === 'scan').args[0], '11');
  f.store.load = async () => { throw Error('禁止扫描所有课程'); };
  f.store.loadCourse = async courseId => { assert.equal(courseId, '11'); return { status: 'ok', tasks: [task], failures: [] }; };
  assert.equal(f.calls.find(call => call.command === 'scan').args[1], 90, 'the scan runs in the tab the student has open');
  assert.equal((await f.env.scan('11')).tasks.length, 1);
  for (const url of ['https://example.com/app/jx-web/mycourse/11/resource', 'https://whut.ai-augmented.com/app/jx-web/mycourse', 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resourceevil']) {
    f.tabs.get(90).url = url;
    await assert.rejects(f.service.handle({ type: 'homework-export:scan', tabId: 90 }, f.panel), /课程/);
  }
  await assert.rejects(f.service.handle({ type: 'homework-export:scan', tabId: 999 }, f.panel), /课程/);
});
test('homework scans reject incomplete course data and support a course with no assignments', async () => {
  const f = fixture();
  for (const snapshot of [{ status: 'error', failures: [], tasks: [] }, { status: 'ok', failures: [{ stage: 'tasks' }], tasks: [] }]) {
    f.store.loadCourse = async () => snapshot;
    await assert.rejects(f.env.scan('11'), /不完整/);
    assert.equal(f.tabs.size, 0);
  }
  f.store.loadCourse = async () => ({ status: 'ok', tasks: [], failures: [] });
  await assert.rejects(f.env.scan('11'), /课程内容页/, 'without an open course page the scan asks for one instead of opening a tab');
  f.tabs.set(90, { id: 90, url: task.url });
  const result = await f.env.scan('11'); assert.equal(result.tasks.length, 0);
  assert.equal(result.courseName, '当前课程');
});

function fixture(options = {}) {
  let env, created = 0;
  const calls = [], tabs = new Map(), data = new Map(), state = { phase: 'listed', items: [], tasks: [task] };
  const chrome = {
    runtime: { id: 'pro', getURL: name => 'chrome-extension://pro/' + name, async sendMessage(message) { calls.push(message); return { ok: true, title: '课程－第二章作业－复习资料', files: options.files || [{ format: 'docx', url: 'blob:file' }] }; } },
    storage: { local: { async get() { return {}; }, async set() {} } },
    tabs: { onCreated: { addListener() {} }, async create(data) { const tab = { ...data, id: ++created, status: 'complete' }; tabs.set(tab.id, tab); return tab; }, async get(id) { const tab = tabs.get(id); if (!tab) throw Error('closed'); return tab; }, async remove(id) { calls.push({ removed: id }); tabs.delete(id); },
      async update(id, data) { const tab = tabs.get(id); if (!tab) throw Error('closed'); calls.push({ updated: id, ...data }); return Object.assign(tab, data, { status: 'complete' }); },
      async query({ url }) { return [...tabs.values()].filter(tab => tab.url?.startsWith(url.replace(/\*$/, ''))); } },
    scripting: { async executeScript(value) {
      calls.push(value);
      if (value.files) return [];
      const source = value.func.toString();
      if (value.world === 'MAIN') return [{ result: { ok: true, rows } }];
      if (source.includes('hasQuestions')) return [{ result: { hasQuestions: true, hasTotal: true, entry: false, ...options.status } }];
      if (source.includes('XiaoyaHomeworkPage.read')) return [{ result: options.readResult || { ok: true, paper: { task, questions: [{ id: 'question_1', parts: [] }], questionCount: 1 } } }];
      return [{ result: {} }];
    } },
    downloads: { async download(data) { calls.push(data); return 7; }, async search() { return [{ id: 7, state: options.downloadState || 'complete' }]; }, async cancel() {} }
  };
  const manager = { recover: async () => {}, isActive: async () => false, get: async () => state };
  for (const name of ['scan', 'start', 'download', 'resume', 'stop', 'generate', 'clear']) manager[name] = async (...args) => { calls.push({ command: name, args }); return state; };
  const store = { currentAccount: async () => 'account', loadCourse: async () => ({ status: 'ok', failures: [], tasks: [task] }) };
  const context = vm.createContext({ chrome, URL, Intl, Date, crypto: require('node:crypto').webcrypto, AbortController, setTimeout: fn => setTimeout(fn, 0), clearTimeout,
    XiaoyaHomeworkDB: { createDB: () => ({ get: async key => { if (options.dbError) throw Error('存储读取失败'); return data.get(key); }, put: async (key, value) => data.set(key, structuredClone(value)) }) }, XiaoyaHomeworkWorker: { createManager(value) { env = value; return manager; } },
    XiaoyaAnswerBatch: require('../extension/answer-batch.js'), XiaoyaHomeworkPage: require('../extension/homework-page.js'), XiaoyaResources: require('../extension/resources.js'), xiaoyaPlatformRequest() {} });
  const file = path.resolve(__dirname, '../extension/homework-service.js'); vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const service = context.XiaoyaHomeworkService.createService({ chrome, store, assertIdle: async () => {}, ensureOffscreen: async () => {} });
  return { env, calls, tabs, data, chrome, store, service, panel: { id: 'pro', url: chrome.runtime.getURL('sidepanel.html') } };
}
test('service validates panel senders and exposes current-course scans and batch commands', async () => {
  const f = fixture();
  await assert.rejects(f.service.handle({ type: 'homework-export:get' }, { ...f.panel, tab: { id: 1 } }), /侧栏/);
  f.tabs.set(90, { id: 90, url: task.url });
  for (const action of ['get', 'scan', 'start', 'download', 'resume', 'retry', 'stop', 'generate', 'clear']) assert.equal((await f.service.handle({ type: 'homework-export:' + action, tabId: 90 }, f.panel)).ok, true);
  await assert.rejects(f.service.handle({ type: 'homework-export:courses' }, f.panel), /未知/);
  await assert.rejects(f.service.handle({ type: 'homework-export:evil' }, f.panel), /未知/);
});
test('scans run in the open course page and one reading tab is reused for the whole batch', async () => {
  const f = fixture(), signal = new AbortController().signal;
  f.tabs.set(90, { id: 90, url: task.url });
  const found = await f.env.scan('11', signal, 90); assert.equal(found.tasks.length, 1);
  assert.equal(f.calls.find(call => call.world === 'MAIN').target.tabId, 90);
  assert.deepEqual([...f.tabs.keys()], [90], 'scanning opens no extra tab');
  assert.equal((await f.env.read(task, { answer: true }, signal)).questionCount, 1);
  const reader = [...f.tabs.keys()].find(id => id !== 90);
  assert.ok(reader, 'reading uses a background tab'); assert.equal(f.tabs.get(reader).active, false);
  await f.env.read(task, { answer: true }, signal);
  assert.equal(f.tabs.size, 2, 'the next assignment reuses the same reading tab');
  assert.ok(f.calls.some(call => call.updated === reader && call.url === task.url));
  await f.env.release();
  assert.deepEqual([...f.tabs.keys()], [90], 'only the reading tab is closed');
  assert.equal(f.calls.some(call => call.removed === 90 || call.updated === 90), false);
  assert.equal(f.calls.some(call => /submit|begin/.test(call.action || '')), false);
});
test('reader blocks manual-start tasks and propagates extraction failure', async () => {
  await assert.rejects(fixture({ status: { hasQuestions: false, begin: true } }).env.read(task, {}, new AbortController().signal), /手动进入/);
  await assert.rejects(fixture({ readResult: { ok: false, error: '题目身份重复' } }).env.read(task, {}, new AbortController().signal), /重复/);
});
test('generation waits for browser download completion and releases blob URLs', async () => {
  const f = fixture(); const result = await f.env.generate({ key: 'render', options: {}, courseName: '课程' }, new AbortController().signal);
  assert.equal(result[0].downloadId, 7);
  assert.match(f.calls.find(call => call.filename).filename, /小雅课程\/课程\/作业导出\/.*\.docx$/);
  assert.equal(f.calls.at(-1).type, 'homework-render:release');
  await f.env.generate({ key: 'render', options: {}, courseName: '课程' }, new AbortController().signal);
  assert.equal(f.calls.filter(call => call.url === 'blob:file').length, 1, 'a successful download receipt must be reused after retry');
  const broken = fixture({ downloadState: 'interrupted' });
  await assert.rejects(broken.env.generate({ key: 'render', options: {}, courseName: '课程' }, new AbortController().signal), /下载失败/);
});
test('download failures, cancellation and uncertain receipts always release generated URLs', async () => {
  const token = { key: 'render', courseName: '课程', options: {} };
  const broken = fixture({ dbError: true });
  await assert.rejects(broken.env.generate(token, new AbortController().signal), /存储/);
  assert.equal(broken.calls.at(-1).type, 'homework-render:release');
  const uncertain = fixture(); uncertain.data.set('render:downloads', { docx: { dispatching: true } });
  await assert.rejects(uncertain.env.generate(token, new AbortController().signal), /结果不明/);
  assert.equal(uncertain.calls.some(call => call.filename), false);
  const switched = fixture();
  await assert.rejects(switched.env.generate({ ...token, account: 'previous-account' }, new AbortController().signal), /账号/);
  const canceled = fixture(); let canceledId;
  const controller = new AbortController();
  canceled.chrome.downloads.download = async () => { controller.abort(); return 9; };
  canceled.chrome.downloads.cancel = async id => { canceledId = id; };
  await assert.rejects(canceled.env.generate(token, controller.signal), /停止下载/);
  assert.equal(canceledId, 9); assert.equal(canceled.calls.at(-1).type, 'homework-render:release');
});
test('retry after an interrupted download saves the Word file again and then reuses the completed receipt', async () => {
  const f = fixture({ files: [{ format: 'docx', url: 'blob:docx' }] });
  let nextId = 0;
  f.chrome.downloads.download = async data => { f.calls.push(data); return ++nextId; };
  f.chrome.downloads.search = async ({ id }) => [{ id, state: id === 1 ? 'interrupted' : 'complete', exists: true }];
  const token = { key: 'render', courseName: '课程', options: {} };
  await assert.rejects(f.env.generate(token, new AbortController().signal), /下载失败/);
  await f.env.generate(token, new AbortController().signal);
  assert.equal(f.calls.filter(call => call.url === 'blob:docx').length, 2);
  await f.env.generate(token, new AbortController().signal);
  assert.equal(f.calls.filter(call => call.url === 'blob:docx').length, 2);
});
