const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const R = require('../extension/resources.js');

function fixture({ empty = false } = {}) {
  const { document, Event } = parseHTML(fs.readFileSync(require.resolve('../extension/sidepanel.html'), 'utf8'));
  const calls = [], navigation = [];
  let changed;
  const timers = new Map();
  const state = { batchId: 'one', phase: empty ? 'empty' : 'ready', courseName: '编译原理', reason: '请选择文件',
    files: empty ? [] : [
      { id: 'ppt', courseId: '11', name: '<img src=x>.pptx', kind: 'ppt', chapters: ['第一章', '课件'], chapterIds: ['1', '11'] },
      { id: 'video', courseId: '11', name: '视频.mp4', kind: 'video', chapters: ['第一章'], chapterIds: ['1'] },
      { id: 'pdf', courseId: '11', name: '复习.pdf', kind: 'pdf', chapters: ['第一章'], chapterIds: ['2'] }
    ], items: [] };
  const config = { tabs: [{ id: 9 }], error: null, missing: false, gate: null, omitState: false };
  const context = vm.createContext({ document, XiaoyaResources: R,
    ResizeObserver: class { observe() {} },
    setTimeout(fn) { timers.set(1, fn); return 1; }, clearTimeout(id) { timers.delete(id); },
    chrome: { tabs: { async query() { return config.tabs; }, async create(value) { if (config.navigationError) throw Error('页面打开失败'); navigation.push(value); } },
      storage: { session: { async get() { return {}; } }, onChanged: { addListener(fn) { changed = fn; } } },
      runtime: { async sendMessage(message) {
        calls.push(message);
        if (config.gate) await config.gate;
        if (config.error) return { ok: false, error: config.error };
        if (config.missing) return null;
        if (config.omitState) return { ok: true };
        if (message.type === 'resource-scan') { state.phase = 'ready'; state.reason = '扫描完成'; }
        if (message.type === 'resource-select') state.files.forEach(file => { file.selected = message.ids.includes(file.id); });
        if (message.type === 'resource-start') { state.phase = 'running'; state.items = message.ids.map(id => ({ id, status: 'downloading' })); }
        if (message.type === 'resource-stop') state.phase = 'paused';
        return { ok: true, state: structuredClone(state) };
      } }
    }
  });
  for (const name of ['task-data', 'panel-model', 'panel-items']) vm.runInContext(fs.readFileSync(require.resolve(`../extension/${name}.js`), 'utf8'), context);
  const script = require.resolve('../extension/panel-resources.js');
  vm.runInContext(fs.readFileSync(script, 'utf8'), context, { filename: script });
  async function settle() { for (let i = 0; i < 60; i++) await Promise.resolve(); }
  return { document, calls, navigation, config, state, settle,
    api: () => context.XiaoyaResourcePanel,
    async click(selector) {
      const api = context.XiaoyaResourcePanel;
      // 入口和手动扫描已移到顶栏“课程工具”，测试直接调用面板接口。
      if (selector === '#resourceDownload') { if (api.isOpen()) api.close(); else void api.open(); await settle(); return; }
      if (selector === '#resourceScan') { void api.rescan(); await settle(); return; }
      const node = document.querySelector(selector); assert.ok(node, selector); if (!node.disabled) node.dispatchEvent(new Event('click', { bubbles: true })); await settle();
    },
    async check(selector) { const node = document.querySelector(selector); node.checked = !node.checked; node.dispatchEvent(new Event('change', { bubbles: true })); await settle(); },
    timers,
    async fireTimers() { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); await settle(); },
    async update(area = 'local', value = structuredClone(state)) { changed({ xiaoyaDownloads: { newValue: value } }, area); const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); await settle(); }
  };
}

test('cached chapter cards render in natural order and retain it across filtering', async () => {
  const f = fixture();
  f.state.files = [5, 3, 2, 6, 7, 1, 4].map(n => ({ id: `f${n}`, courseId: '11', name: `${n}.ppt`, kind: 'ppt', chapters: [`第${n}章`], chapterIds: [`c${n}`] }));
  await f.click('#resourceDownload');
  const chapters = () => [...f.document.querySelectorAll('#resourceList .card > .resource-group-head strong')].map(node => node.textContent);
  assert.deepEqual(chapters(), [1, 2, 3, 4, 5, 6, 7].map(n => `第${n}章`));
  await f.click('#resourceFilters [data-kind="ppt"]');
  assert.deepEqual(chapters(), [1, 2, 3, 4, 5, 6, 7].map(n => `第${n}章`));
});

test('scan completion omits the redundant sentence while scan and failure messages remain visible', async () => {
  const f = fixture(); f.state.reason = '发现 3 个文件，请勾选要下载的内容。';
  await f.click('#resourceDownload');
  const reason = f.document.querySelector('#resourceReason');
  assert.equal(reason.hidden, true);
  assert.equal(reason.textContent, '');
  f.state.phase = 'scanning'; f.state.reason = '正在读取当前课程全部资源…'; await f.update();
  assert.equal(reason.hidden, false);
  assert.match(reason.textContent, /正在读取/);
  f.state.phase = 'paused'; f.state.reason = '登录已失效，请重新登录。'; await f.update();
  assert.equal(reason.hidden, false);
  assert.match(reason.textContent, /登录已失效/);
});

test('completed selections offer an explicit redownload action while mixed selections stay downloadable', async () => {
  const f = fixture();
  f.state.phase = 'done';
  f.state.files.find(file => file.id === 'video').selected = true;
  f.state.items = [{ id: 'video', status: 'complete', totalBytes: 100, receivedBytes: 100 }];
  await f.click('#resourceDownload');
  const start = f.document.querySelector('#resourceStart');
  assert.equal(start.textContent, '重新下载所选');
  assert.equal(start.disabled, false);
  await f.check('#resourceList .resource-chapter .row .resource-check');
  assert.equal(start.textContent, '下载所选');
  assert.match(start.title, /含已下载项/);
  await f.check('#resourceList .resource-chapter .row .resource-check');
  await f.click('#resourceStart');
  assert.equal(f.calls.at(-1).type, 'resource-start');
  assert.deepEqual(Array.from(f.calls.at(-1).ids), ['video']);
  assert.doesNotMatch(f.document.querySelector('#resourceSummary').textContent, /100%/);
});

test('a newly selected file never inherits the previous completed batch percentage', async () => {
  const f = fixture();
  f.state.phase = 'done'; f.state.reason = '下载队列结束，请查看每个文件的结果。';
  f.state.items = [{ id: 'ppt', status: 'complete', totalBytes: 4600000, receivedBytes: 4600000 }];
  f.state.files.find(file => file.id === 'video').selected = true;
  await f.click('#resourceDownload');
  assert.match(f.document.querySelector('#resourceSummary').textContent, /待下载 1 个/);
  assert.doesNotMatch(f.document.querySelector('#resourceSummary').textContent, /100%|4\.4 MB|已下载 1/);
  assert.match(f.document.querySelector('#resourceReason').textContent, /点击.*下载所选/);
  assert.equal(f.calls.some(call => call.type === 'resource-start'), false);
  await f.click('#resourceClear');
  assert.doesNotMatch(f.document.querySelector('#resourceSummary').textContent, /100%/);
  await f.check('#resourceList .resource-chapter .row .resource-check');
  assert.match(f.document.querySelector('#resourceSummary').textContent, /100%/);
});

test('progress updates keep stable metric lines and do not rewrite unchanged status text', async () => {
  const f = fixture(); await f.click('#resourceDownload');
  f.state.phase = 'running';
  f.state.items = [{ id: 'video', status: 'downloading', receivedBytes: 1024, totalBytes: 2048 }];
  await f.update();
  const row = f.document.querySelector('#resourceList .row');
  const label = row.querySelector('.resource-result > span');
  const labelText = label.firstChild;
  const transfer = row.querySelector('.resource-transfer');
  const rate = row.querySelector('.resource-rate');
  assert.ok(transfer, 'byte progress occupies its own fixed line');
  assert.ok(rate, 'speed and ETA occupy a separate fixed line');
  assert.match(rate.textContent, /计算速度/);
  for (const [speed, seconds] of [[512, 2], [0, null], [102400, 90], [1048576, 7200]]) {
    Object.assign(f.state.items[0], { bytesPerSecond: speed, remainingSeconds: seconds });
    await f.update();
    assert.equal(f.document.querySelector('#resourceList .row'), row);
    assert.equal(row.querySelector('.resource-transfer'), transfer);
    assert.equal(row.querySelector('.resource-rate'), rate);
    assert.equal(label.firstChild, labelText, 'unchanged labels must not replace text nodes every second');
  }
  assert.match(rate.textContent, /2 小时/);
  assert.ok(f.document.querySelector('#resourceSummary .resource-summary-count'));
  assert.ok(f.document.querySelector('#resourceSummary .resource-summary-detail'));
});

test('selection, folding, filtering and progress keep existing resource nodes and filter pill', async () => {
  const f = fixture(); await f.click('#resourceDownload');
  const row = f.document.querySelector('#resourceList .row');
  const card = f.document.querySelector('#resourceList .card');
  const chip = f.document.querySelector('#resourceFilters [data-kind="video"]');
  assert.ok(f.document.querySelector('#resourceFilters .chip-pill'));
  await f.check('#resourceList .row .resource-check');
  assert.equal(f.document.querySelector('#resourceList .row'), row);
  await f.click('#resourceList .chead');
  assert.equal(f.document.querySelector('#resourceList .card'), card);
  assert.equal(card.classList.contains('closed'), true);
  await f.click('#resourceFilters [data-kind="video"]');
  assert.equal(f.document.querySelector('#resourceFilters [data-kind="video"]'), chip);
  assert.equal(f.document.querySelector('#resourceList .row'), row);
  f.state.items = [{ id: 'video', status: 'downloading', receivedBytes: 1024, totalBytes: 2048, bytesPerSecond: 512, remainingSeconds: 2 }];
  await f.update();
  assert.equal(f.document.querySelector('#resourceList .row'), row);
  assert.match(row.textContent, /50%/);
  assert.match(row.textContent, /KB\/s/);
  assert.match(row.textContent, /剩余 2 秒/);
  assert.match(f.document.querySelector('#resourceSummary').textContent, /50%/);
});

test('sidebar polls active downloads and stops polling when returning to tasks', async () => {
  const f = fixture(); await f.click('#resourceDownload');
  f.state.phase = 'running'; f.state.items = [{ id: 'video', status: 'downloading' }];
  await f.update(); await f.fireTimers();
  assert.ok(f.calls.some(call => call.type === 'resource-progress'));
  await f.click('#resourceDownload');
  const count = f.calls.length; await f.fireTimers();
  assert.equal(f.calls.length, count);
  assert.equal(f.api().isOpen(), false);
});

test('resource content opens the matching platform page while its checkbox only selects the file', async () => {
  const f = fixture(); await f.click('#resourceDownload');
  const row = f.document.querySelector('#resourceList .row');
  assert.ok(row.querySelector('button.open'), '资源内容使用独立的跳转按钮');
  assert.equal(row.querySelector('input').closest('label'), null);
  await f.click('#resourceList .row button.open');
  assert.equal(f.navigation.at(-1).url, 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/video');
  assert.equal(f.document.querySelector('#resourceSelected').textContent, '已选 0 个');
  await f.check('#resourceList .row .resource-check');
  assert.equal(f.navigation.length, 1);
  assert.equal(f.document.querySelector('#resourceSelected').textContent, '已选 1 个');
  await f.click('#resourceList .row .name');
  assert.equal(f.navigation.length, 2, '点击名称也跳转且保留勾选');
  assert.equal(f.document.querySelector('#resourceSelected').textContent, '已选 1 个');
  f.state.phase = 'running'; await f.update();
  assert.equal(f.document.querySelector('#resourceList .row input').disabled, true);
  await f.click('#resourceList .row button.open');
  assert.equal(f.navigation.length, 3);
  f.config.navigationError = true; await f.click('#resourceList .row button.open');
  assert.equal(f.document.querySelector('#resourceStatus').textContent, '页面打开失败');
});

test('each resource kind uses its own course and node URL without triggering downloads', async () => {
  const f = fixture();
  f.state.files = ['ppt', 'video', 'pdf', 'word', 'other'].map((kind, i) => ({ id: `700000000000000000${i}`, courseId: '8000000000000000001', name: kind, kind, chapters: [] }));
  await f.click('#resourceDownload');
  for (let i = 0; i < f.state.files.length; i++) {
    await f.click(`#resourceList .row:nth-child(${i + 1}) button.open`);
    assert.equal(f.navigation.at(-1).url, `https://whut.ai-augmented.com/app/jx-web/mycourse/8000000000000000001/resource/_/700000000000000000${i}`);
  }
  assert.equal(f.calls.some(call => call.type === 'resource-start'), false);
});

test('resource entry switches the existing side panel list without opening a resource tab', async () => {
  const f = fixture();
  assert.equal(f.document.querySelector('#resourceDownload'), null, 'the entry lives in the header course tools');
  assert.equal(f.document.querySelector('#resourceScan'), null, 'scanning is automatic; manual rescans use the header refresh');
  f.document.getElementById('list').innerHTML = '<article>原有任务</article>';
  await f.click('#resourceDownload');
  assert.equal(f.calls[0].type, 'resource-get');
  assert.equal(f.calls.some(call => call.type === 'resource-open'), false);
  assert.equal(f.document.querySelector('.panel').classList.contains('resource-mode'), true);
  assert.equal(f.api().isOpen(), true);
  assert.equal(f.document.querySelector('#resourceList').closest('.scroller').id, 'resourceScroller');
  assert.equal(f.document.querySelectorAll('#resourceList .card').length, 2);
  assert.equal(f.document.querySelector('#resourceCourse').textContent, '编译原理');
  await f.click('#resourceDownload');
  assert.equal(f.document.querySelector('.panel').classList.contains('resource-mode'), false);
  assert.equal(f.document.querySelector('#list').textContent, '原有任务');
  await f.click('#resourceDownload');
  assert.equal(f.document.querySelectorAll('#resourceList .row').length, 3);
});

test('sidebar resources preserve selections across type filters, nested chapters and folding', async () => {
  const f = fixture(); await f.click('#resourceDownload');
  assert.equal(f.document.querySelector('#resourceList img'), null);
  await f.check('#resourceList .resource-chapter .row .resource-check');
  await f.click('#resourceFilters [data-kind="video"]');
  assert.equal(f.document.querySelectorAll('#resourceList .row').length, 1);
  await f.click('#resourceSelectAll');
  assert.deepEqual(Array.from(f.calls.at(-1).ids).sort(), ['ppt', 'video']);
  assert.equal(f.document.querySelector('#resourceSelected').textContent, '已选 2 个');
  await f.click('#resourceSelectAll');
  assert.deepEqual(Array.from(f.calls.at(-1).ids), ['ppt']);
  await f.click('#resourceFilters [data-kind="all"]');
  await f.check('#resourceList .resource-group-check');
  assert.equal(f.document.querySelector('#resourceSelected').textContent, '已选 2 个');
  await f.click('#resourceFold');
  assert.equal(f.document.querySelectorAll('#resourceList .card.closed').length, 2);
  await f.click('#resourceFold');
  await f.click('#resourceList .chead');
  assert.equal(f.document.querySelectorAll('#resourceList .card.closed').length, 1);
  await f.click('#resourceClear');
  assert.equal(f.document.querySelector('#resourceSelected').textContent, '已选 0 个');
});

test('sidebar download controls show progress, errors and recovery while task view remains available', async () => {
  const f = fixture(); await f.click('#resourceDownload');
  await f.check('#resourceList .row .resource-check'); await f.click('#resourceStart');
  assert.equal(f.calls.at(-1).type, 'resource-start');
  assert.equal(f.document.querySelector('#resourceStart').hidden, true);
  const before = f.calls.length; await f.click('#resourceScan');
  assert.equal(f.calls.length, before, 'no rescans while downloading');
  f.state.items = [
    { id: 'ppt', status: 'downloading', totalBytes: 2097152, receivedBytes: 1048576, preview: true },
    { id: 'video', status: 'failed', error: '网络中断' }, { id: 'pdf', status: 'complete' }
  ];
  await f.update();
  assert.equal(f.document.querySelector('progress:not([hidden])').value, 1048576);
  assert.match(f.document.querySelector('#resourceList').textContent, /预览版 PDF/);
  assert.match(f.document.querySelector('#resourceList').textContent, /1.0 MB \/ 2.0 MB/);
  assert.match(f.document.querySelector('#resourceList').textContent, /网络中断/);
  assert.match(f.document.querySelector('#resourceSummary').textContent, /已下载 1 \/ 3 个，失败 1 个/);
  await f.click('#resourceStop'); await f.click('#resourceRetry');
  assert.equal(f.calls.at(-1).type, 'resource-retry');
  await f.click('#resourceResume'); assert.equal(f.calls.at(-1).type, 'resource-resume');
  f.state.items[0] = { id: 'ppt', status: 'downloading' }; await f.update();
  assert.match(f.document.querySelector('#resourceList').textContent, /正在接收文件/);
  await f.click('#resourceDownload');
  assert.equal(f.calls.filter(call => call.type === 'resource-stop').length, 1);
});

test('empty sidebar scans the active course, rescans the current tab and reports actionable failures', async () => {
  const f = fixture({ empty: true }); f.config.tabs = [{ id: 9, url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource' }]; await f.click('#resourceDownload');
  assert.equal(f.calls.at(-1).type, 'resource-scan'); assert.equal(f.calls.at(-1).tabId, 9);
  assert.match(f.document.querySelector('#resourceList').textContent, /没有对应的文件/);
  f.config.tabs = [{ id: 12 }]; await f.click('#resourceScan');
  assert.equal(f.calls.at(-1).tabId, 12);
  f.config.tabs = []; await f.click('#resourceScan');
  assert.match(f.document.querySelector('#resourceStatus').textContent, /先.*打开/);
  f.config.tabs = [{ id: 12 }]; f.config.error = '请先停止学习队列'; await f.click('#resourceScan');
  assert.equal(f.document.querySelector('#resourceStatus').textContent, f.config.error);
  f.config.error = null; f.config.missing = true; await f.click('#resourceScan');
  assert.match(f.document.querySelector('#resourceStatus').textContent, /后台未响应/);
  f.config.missing = false;
  await f.update('session'); await f.update('local', null);
  f.state.batchId = 'two'; f.state.phase = 'scanning'; await f.update();
  assert.equal(f.api().scanning(), true);
  f.state.phase = 'empty'; await f.update();
  assert.match(f.document.querySelector('#resourceList').textContent, /从一门课程开始/);
});

test('opening errors remain in the sidebar and a pending load never blocks returning to tasks', async () => {
  const f = fixture();
  f.config.error = '请先登录'; await f.click('#resourceDownload');
  assert.equal(f.document.querySelector('#resourceStatus').textContent, '请先登录');
  await f.click('#resourceDownload');
  f.config.error = null;
  let release;
  f.config.gate = new Promise(resolve => { release = resolve; });
  await f.click('#resourceDownload');
  assert.equal(f.api().scanning(), true);
  await f.click('#resourceDownload');
  assert.equal(f.document.querySelector('.panel').classList.contains('resource-mode'), false);
  await f.click('#resourceDownload');
  assert.equal(f.calls.length, 2, '返回后重新进入不会重复发起尚未结束的请求');
  release(); await f.settle();
  assert.equal(f.api().scanning(), false);
  f.config.gate = null; f.config.omitState = true;
  await f.click('#resourceScan');
  assert.equal(f.document.querySelector('#resourceStatus').hidden, true);
});

test('sidebar handles restored choices, plain resources, chapter fallback IDs and command errors', async () => {
  const f = fixture();
  f.state.files[0].selected = true;
  f.state.files.forEach(file => { delete file.chapterIds; });
  f.state.files[1].chapters = [];
  await f.click('#resourceDownload');
  assert.equal(f.document.querySelector('#resourceSelected').textContent, '已选 1 个');
  await f.click('#resourceFold'); await f.click('#resourceFold');
  await f.click('#resourceList .chead'); await f.click('#resourceList .chead');
  await f.check('#resourceList .resource-group-check'); await f.check('#resourceList .resource-group-check');
  await f.check('#resourceList .row .resource-check'); await f.check('#resourceList .row .resource-check');
  f.config.error = '选择保存失败'; await f.click('#resourceSelectAll');
  assert.equal(f.document.querySelector('#resourceStatus').textContent, '选择保存失败');
  f.config.error = null;
  f.state.items = [{ id: 'ppt', status: 'downloading', totalBytes: 2048 }];
  await f.update();
  assert.match(f.document.querySelector('#resourceList').textContent, /0 KB \/ 2 KB/);
});

test('opening course resources follows the active course and keeps unfinished downloads', async () => {
  const course = id => [{ id: 9, url: `https://whut.ai-augmented.com/app/jx-web/mycourse/${id}/resource` }];
  const scans = f => f.calls.filter(call => call.type === 'resource-scan').length;
  const f = fixture(); f.state.courseId = '11'; f.config.tabs = course('11');
  await f.click('#resourceDownload'); assert.equal(scans(f), 0, 'the listed course keeps its selection');
  f.config.tabs = course('12'); await f.api().autoScan(); await f.settle();
  assert.equal(scans(f), 1); assert.equal(f.calls.at(-1).tabId, 9);
  const pending = fixture(); pending.state.courseId = '11'; pending.state.items = [{ id: 'ppt', status: 'failed' }];
  pending.config.tabs = course('12'); await pending.click('#resourceDownload');
  assert.equal(scans(pending), 0, 'unfinished downloads are not replaced');
  const away = fixture({ empty: true }); away.config.tabs = [{ id: 9, url: 'https://whut.ai-augmented.com/app/jx-web/mycourse' }];
  await away.click('#resourceDownload'); assert.equal(scans(away), 0, 'pages outside a course do not scan');
});
