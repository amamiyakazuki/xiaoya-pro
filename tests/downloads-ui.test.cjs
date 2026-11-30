const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const R = require('../extension/resources.js');
function fixture() {
  const dir = path.resolve(__dirname, '../extension');
  const { document, Event } = parseHTML(fs.readFileSync(path.join(dir, 'downloads.html'), 'utf8'));
  const calls = [];
  const timers = new Map();
  let nextTimer = 0, storageChange;
  const state = { batchId: 'batch1', phase: 'ready', courseName: '编译原理', files: [
    { id: 'ppt', name: '<img src=x onerror=alert(1)>.pptx', chapters: ['第一章', '课件'], kind: 'ppt', public: 2 },
    { id: 'video', name: '视频.mp4', chapters: ['第一章', '视频'], kind: 'video', download: 2 },
    { id: 'pdf', name: '复习.pdf', chapters: ['第二章'], kind: 'pdf' }
  ], items: [], reason: '发现 3 个文件' };
  const context = vm.createContext({ document, location: { search: '?tabId=1' }, URLSearchParams, XiaoyaResources: R,
    setTimeout(fn) { const id = ++nextTimer; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    chrome: { storage: { onChanged: { addListener(fn) { storageChange = fn; } } }, tabs: { async update() { if (state.closed) throw new Error('closed'); } }, runtime: {
      async sendMessage(message) {
        calls.push(message);
        if (state.fail) return { error: '需要重新登录' };
        if (message.type === 'resource-select') state.files.forEach(file => { file.selected = message.ids.includes(file.id); });
        if (message.type === 'resource-stop') state.phase = 'paused';
        if (message.type === 'resource-start') state.phase = 'running';
        return { ok: true, state: structuredClone(state) };
      }
    } }
  });
  vm.runInContext(fs.readFileSync(path.join(dir, 'downloads.js'), 'utf8'), context, { filename: path.join(dir, 'downloads.js') });
  async function settle() { for (let i = 0; i < 30; i++) await Promise.resolve(); for (const [id, fn] of timers) { timers.delete(id); fn(); } }
  return { document, state, calls, settle, context,
    async click(selector) { document.querySelector(selector).dispatchEvent(new Event('click', { bubbles: true })); await settle(); },
    async check(selector) { const input = document.querySelector(selector); input.checked = !input.checked; input.dispatchEvent(new Event('change', { bubbles: true })); await settle(); },
    change() { storageChange({ xiaoyaDownloads: { newValue: structuredClone(state) } }, 'local'); },
    async update() { storageChange({ xiaoyaDownloads: { newValue: structuredClone(state) } }, 'local'); await settle(); }
  };
}
test('real selection UI filters by type, preserves hidden choices and renders names as text', async () => {
  const f = fixture(); await f.settle();
  assert.equal(f.document.querySelector('#selected').textContent, '已选 0 个');
  assert.equal(f.document.querySelectorAll('.file-name img').length, 0);
  await f.check('.file-row input');
  await f.click('#filters button:nth-child(3)');
  assert.equal(f.document.querySelectorAll('.file-row').length, 1);
  await f.click('#select-visible');
  assert.equal(f.document.querySelector('#selected').textContent, '已选 2 个');
  assert.deepEqual(Array.from(f.calls.at(-1).ids), ['ppt', 'video']);
  await f.click('#filters button:first-child');
  assert.equal(f.document.querySelectorAll('.file-row').length, 3);
  await f.click('#start'); assert.equal(f.calls.at(-1).type, 'resource-start');
  assert.equal(f.document.querySelector('#start').disabled, true);
  await f.click('#stop'); assert.equal(f.calls.at(-1).type, 'resource-stop');
  await f.click('#clear'); assert.equal(f.document.querySelector('#selected').textContent, '已选 0 个');
});
test('chapter checkbox includes nested sections; progress, failed count and preview format stay distinct', async () => {
  const f = fixture(); await f.settle();
  await f.check('summary input');
  assert.equal(f.document.querySelector('#selected').textContent, '已选 2 个');
  f.state.items = [{ id: 'ppt', status: 'complete', preview: true }, { id: 'video', status: 'downloading', receivedBytes: 1024, totalBytes: 2048 }, { id: 'pdf', status: 'failed', error: '预览缺页' }];
  f.state.phase = 'running'; await f.update();
  assert.match(f.document.querySelector('#summary').textContent, /已下载 1 \/ 3 个，失败 1 个/);
  assert.match(f.document.querySelector('#files').textContent, /预览版 PDF/);
  assert.equal(f.document.querySelector('progress').value, 1024);
  assert.equal(f.document.querySelector('#scan').disabled, true);
  f.state.phase = 'paused'; await f.update();
  assert.equal(f.document.querySelector('#retry').disabled, false);
  await f.click('#retry'); assert.equal(f.calls.at(-1).type, 'resource-retry');
  await f.click('#resume'); assert.equal(f.calls.at(-1).type, 'resource-resume');
});
test('empty type, storage resets, errors and a closed course tab give actionable states', async () => {
  const f = fixture(); await f.settle(); await f.click('#filters button:nth-child(4)');
  assert.match(f.document.querySelector('#files').textContent, /没有对应/);
  f.state.batchId = 'new-batch'; f.state.files = []; f.state.phase = 'scanning'; await f.update();
  assert.equal(f.document.querySelector('#scan').textContent, '正在扫描…');
  f.state.phase = 'ready'; f.state.fail = true; await f.click('#scan');
  assert.match(f.document.querySelector('#status').textContent, /重新登录/);
  assert.equal(f.document.querySelector('#status').classList.contains('error'), true);
  f.state.closed = true; await f.click('#back');
  assert.match(f.document.querySelector('#status').textContent, /标签页已关闭/);
});
test('same-name chapter identities stay separate; unknown progress and large files render correctly', async () => {
  const f = fixture(); await f.settle();
  f.state.files = f.state.files.slice(0, 2).map((file, i) => ({ ...file, chapters: ['教学课件'], chapterIds: [String(i)] }));
  f.state.items = [{ id: 'ppt', status: 'downloading', totalBytes: 2 * 1024 * 1024, receivedBytes: 1024 * 1024 }, { id: 'video', status: 'downloading' }];
  await f.update();
  assert.equal(f.document.querySelectorAll('#files > details').length, 2);
  assert.match(f.document.querySelector('#files').textContent, /1.0 MB \/ 2.0 MB/);
  assert.match(f.document.querySelector('#files').textContent, /正在接收文件/);
  await f.check('.file-row input'); await f.check('.file-row input');
  assert.equal(f.document.querySelector('#selected').textContent, '已选 0 个');
});
