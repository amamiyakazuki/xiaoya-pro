const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const R = require('../extension/resources.js');

function fixture({ empty = false } = {}) {
  const { document, Event } = parseHTML(fs.readFileSync(require.resolve('../extension/sidepanel.html'), 'utf8'));
  const calls = [];
  let changed;
  const timers = new Map();
  const state = { batchId: 'one', phase: empty ? 'empty' : 'ready', courseName: '编译原理', reason: '请选择文件',
    files: empty ? [] : [
      { id: 'ppt', name: '<img src=x>.pptx', kind: 'ppt', chapters: ['第一章', '课件'], chapterIds: ['1', '11'] },
      { id: 'video', name: '视频.mp4', kind: 'video', chapters: ['第一章'], chapterIds: ['1'] },
      { id: 'pdf', name: '复习.pdf', kind: 'pdf', chapters: ['第一章'], chapterIds: ['2'] }
    ], items: [] };
  const config = { tabs: [{ id: 9 }], error: null, missing: false, gate: null, omitState: false };
  const context = vm.createContext({ document, XiaoyaResources: R,
    ResizeObserver: class { observe() {} },
    setTimeout(fn) { timers.set(1, fn); return 1; }, clearTimeout(id) { timers.delete(id); },
    chrome: { tabs: { async query() { return config.tabs; } },
      storage: { onChanged: { addListener(fn) { changed = fn; } } },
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
  const script = require.resolve('../extension/panel-resources.js');
  vm.runInContext(fs.readFileSync(script, 'utf8'), context, { filename: script });
  async function settle() { for (let i = 0; i < 60; i++) await Promise.resolve(); }
  return { document, calls, config, state, settle,
    async click(selector) { const node = document.querySelector(selector); assert.ok(node, selector); if (!node.disabled) node.dispatchEvent(new Event('click', { bubbles: true })); await settle(); },
    async check(selector) { const node = document.querySelector(selector); node.checked = !node.checked; node.dispatchEvent(new Event('change', { bubbles: true })); await settle(); },
    async update(area = 'local', value = structuredClone(state)) { changed({ xiaoyaDownloads: { newValue: value } }, area); for (const [id, fn] of timers) { timers.delete(id); fn(); } await settle(); }
  };
}

test('resource entry switches the existing side panel list without opening a resource tab', async () => {
  const f = fixture();
  assert.equal(f.document.querySelector('#resourceEntryLabel').textContent, '课程资源');
  assert.equal(f.document.querySelector('#resourceEntryHint').textContent, '查看课件、文档和视频');
  f.document.getElementById('list').innerHTML = '<article>原有任务</article>';
  await f.click('#resourceDownload');
  assert.equal(f.calls[0].type, 'resource-get');
  assert.equal(f.calls.some(call => call.type === 'resource-open'), false);
  assert.equal(f.document.querySelector('.panel').classList.contains('resource-mode'), true);
  assert.equal(f.document.querySelector('#resourceDownload').getAttribute('aria-expanded'), 'true');
  assert.equal(f.document.querySelector('#resourceList').closest('.scroller').id, 'resourceScroller');
  assert.equal(f.document.querySelectorAll('#resourceList .card').length, 2);
  assert.equal(f.document.querySelector('#resourceCourse').textContent, '编译原理');
  await f.click('#resourceDownload');
  assert.equal(f.document.querySelector('.panel').classList.contains('resource-mode'), false);
  assert.equal(f.document.querySelector('#resourceEntryLabel').textContent, '课程资源');
  assert.equal(f.document.querySelector('#resourceEntryHint').textContent, '查看课件、文档和视频');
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
  assert.equal(f.document.querySelector('#resourceScan').disabled, true);
  f.state.items = [
    { id: 'ppt', status: 'downloading', totalBytes: 2097152, receivedBytes: 1048576, preview: true },
    { id: 'video', status: 'failed', error: '网络中断' }, { id: 'pdf', status: 'complete' }
  ];
  await f.update();
  assert.equal(f.document.querySelector('progress').value, 1048576);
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
  const f = fixture({ empty: true }); await f.click('#resourceDownload');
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
  assert.equal(f.document.querySelector('#resourceScan').textContent, '正在扫描…');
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
  assert.equal(f.document.querySelector('#resourceScan').disabled, true);
  await f.click('#resourceDownload');
  assert.equal(f.document.querySelector('.panel').classList.contains('resource-mode'), false);
  await f.click('#resourceDownload');
  assert.equal(f.calls.length, 2, '返回后重新进入不会重复发起尚未结束的请求');
  release(); await f.settle();
  assert.equal(f.document.querySelector('#resourceScan').disabled, false);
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
