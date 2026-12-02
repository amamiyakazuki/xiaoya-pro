const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
function fixture() {
  const dir = path.resolve(__dirname, '../extension'), { document, Event } = parseHTML(fs.readFileSync(path.join(dir, 'sidepanel.html'), 'utf8'));
  for (const select of document.querySelectorAll('select')) Object.defineProperty(select, 'value', { value: select.querySelector('option')?.getAttribute('value') || '', writable: true });
  for (const key of ['Answer', 'Analysis']) document.getElementById('homework' + key).checked = true;
  const view = document.getElementById('homeworkExportView');
  const navigation = [];
  const config = { tabs: [{ id: 9 }] };
  const calls = [], state = { phase: 'listed', batchId: 'b1', courseId: '11', tasks: [{ id: '11:1', name: '<img src=x onerror=alert(1)>', courseId: '11', url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/21', chapters: ['第二章'], finished: true }, { id: '11:2', name: '作业2', courseId: '11', url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/22', chapters: [] }], items: [] };
  let poll, lastPoll, fail = false, navigationError = false;
  const context = vm.createContext({ document, Date, URL, ResizeObserver: class { observe() {} }, setInterval(fn) { poll = lastPoll = fn; return 1; }, clearInterval() { poll = null; }, chrome: { runtime: { async sendMessage(message) {
    calls.push(message); if (fail) return fail === true ? null : { ok: false, error: fail };
    const action = message.type.split(':')[1];
    if (action === 'download') { state.phase = 'reading'; state.options = message.options; state.items = message.ids.map(id => ({ id, name: id, status: 'waiting' })); }
    if (action === 'stop') state.phase = 'paused';
    if (action === 'clear') { state.phase = 'empty'; state.tasks = []; state.items = []; delete state.batchId; }
    return { ok: true, state: structuredClone(state), courses: [{ id: '11', name: '编译原理' }] };
  } } } });
  for (const name of ['task-data', 'panel-model', 'panel-items', 'resources']) vm.runInContext(fs.readFileSync(path.join(dir, name + '.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(dir, 'homework-panel.js'), 'utf8'), context, { filename: path.join(dir, 'homework-panel.js') });
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  context.chrome.tabs = { async query() { return config.tabs; }, async create(value) { if (navigationError) throw Error('页面打开失败'); navigation.push(value); } };
  context.chrome.storage = { session: { async get() { return {}; } } };
  return { document, Event, state, calls, config, navigation, view, fail: (message = '请先登录') => { fail = message || true; }, failNavigation: () => { navigationError = true; }, flush, async poll() { await (poll || lastPoll)?.(); await flush(); }, async click(key) { const api = context.XiaoyaHomeworkPanel; if (key === 'ExportOpen') await (api.isOpen() ? api.close() : api.open()); else if (key === 'Scan') await api.rescan(); else document.getElementById('homework' + key).click(); await flush(); }, api: () => context.XiaoyaHomeworkPanel, async check(key, checked = true) { const input = document.getElementById('homework' + key); input.checked = checked; input.dispatchEvent(new Event('change')); await flush(); } };
}

test('compact dock shows stage, real counts and indeterminate rendering progress', async () => {
  const f = fixture(); await f.click('ExportOpen');
  const area = f.document.getElementById('homeworkProgress');
  assert.ok(area); assert.equal(area.hidden, true);
  f.state.phase = 'generating'; f.state.progress = { stage: 'rendering' };
  await f.poll(); assert.equal(area.hidden, false);
  assert.match(area.textContent, /生成 Word/);
  const bar = f.document.getElementById('homeworkProgressBar');
  assert.equal(bar.hasAttribute('value'), false);
  f.state.progress = { stage: 'downloading', current: 25, total: 100 };
  await f.poll(); assert.match(area.textContent, /保存 Word.*25%/); assert.equal(bar.getAttribute('value'), '25');
  f.state.phase = 'done'; await f.poll(); assert.equal(area.hidden, true);
  assert.equal(bar.hidden, true);
  f.state.phase = 'reading'; f.state.progress = { stage: 'reading', current: 10, total: 10 };
  f.state.items = [{ id: '11:1', status: 'failed' }, { id: '11:2', name: '作业2', status: 'reading' }];
  await f.poll(); assert.match(area.textContent, /已读取 10 \/ 10 题/);
  assert.match(area.textContent, /读取作业 2 \/ 2/);
  f.state.phase = 'generating'; f.state.progress = { stage: 'downloading', current: -1, total: 0 };
  await f.poll(); assert.equal(bar.hasAttribute('value'), false);
});

test('homework download is one action with no separate reading or generation button', async () => {
  const f = fixture(); await f.click('ExportOpen');
  assert.equal(Boolean(f.document.getElementById('homeworkRead')), false);
  assert.equal(Boolean(f.document.getElementById('homeworkGenerate')), false);
  const button = f.document.getElementById('homeworkDownload');
  assert.equal(button.textContent, '下载所选');
  assert.equal(button.disabled, true);
  await f.check('All'); await f.click('Download');
  assert.equal(f.calls.at(-1).type, 'homework-export:download');
  assert.deepEqual(Array.from(f.calls.at(-1).ids), ['11:1', '11:2']);
  assert.equal('format' in f.calls.at(-1).options, false);
  assert.equal(f.calls.some(call => call.type === 'homework-export:generate'), false);
});

test('homework scan uses the course opened by the student instead of loading all courses', async () => {
  const f = fixture();
  assert.equal(f.document.getElementById('homeworkExportOpen'), null, 'the entry lives in the header course tools');
  await f.click('ExportOpen');
  assert.equal(f.calls[0].type, 'homework-export:get');
  assert.equal(f.document.querySelector('select#homeworkCourse'), null);
  assert.equal(f.document.getElementById('homeworkScan'), null, 'scanning is automatic; manual rescans use the header refresh');
  assert.ok(f.document.getElementById('homeworkAll').closest('.resource-listbar'));
  assert.ok(f.document.getElementById('homeworkDownload').closest('.dock-main'));
  await f.click('Scan');
  assert.equal(f.calls.at(-1).type, 'homework-export:scan');
  assert.equal(f.calls.at(-1).tabId, 9);
  assert.equal(f.calls.at(-1).courseId, undefined);
  f.config.tabs = [{ id: 12 }]; await f.click('Scan');
  assert.equal(f.calls.at(-1).tabId, 12);
  await f.check('All');
  f.config.tabs = []; const count = f.calls.length; await f.click('Scan');
  assert.equal(f.calls.length, count);
  assert.match(f.document.getElementById('homeworkError').textContent, /打开.*课程/);
  assert.match(f.document.getElementById('homeworkCount').textContent, /已选 2/);
  assert.equal(f.calls.some(call => call.type === 'homework-export:courses'), false);
  await f.click('ExportOpen');
  assert.equal(f.api().isOpen(), false);
});

test('homework scan shows the selected course, scanning state and an empty-course explanation', async () => {
  const f = fixture(); f.state.courseName = '学生打开的课程'; await f.click('ExportOpen');
  assert.equal(f.document.getElementById('homeworkCourse').textContent, '学生打开的课程');
  f.state.phase = 'scanning'; await f.poll();
  assert.equal(f.api().scanning(), true);
  f.state.phase = 'listed'; f.state.tasks = []; await f.poll();
  assert.equal(f.document.getElementById('homeworkEmptyTitle').textContent, '这门课程暂无作业');
  assert.equal(f.document.getElementById('homeworkAll').disabled, true);
});

test('homework rows open their platform page independently from export selection, including while reading', async () => {
  const f = fixture(); await f.click('ExportOpen');
  const row = f.document.querySelector('.homework-task');
  const button = row.querySelector('button.open');
  assert.ok(button, '作业内容使用独立的跳转按钮');
  assert.equal(row.querySelector('input').closest('label'), null);
  button.click(); await f.flush();
  assert.equal(f.navigation.at(-1).url, f.state.tasks[0].url);
  assert.match(f.document.getElementById('homeworkCount').textContent, /已选 0/);
  const input = row.querySelector('input'); input.checked = true;
  input.dispatchEvent(new f.Event('change', { bubbles: true })); await f.flush();
  assert.equal(f.navigation.length, 1);
  assert.match(f.document.getElementById('homeworkCount').textContent, /已选 1/);
  f.state.phase = 'reading'; await f.poll();
  assert.equal(f.document.querySelector('.homework-task input').disabled, true);
  f.document.querySelector('.homework-task button.open').click(); await f.flush();
  assert.equal(f.navigation.length, 2);
  f.failNavigation(); f.document.querySelector('.homework-task button.open').click(); await f.flush();
  assert.equal(f.document.getElementById('homeworkError').textContent, '页面打开失败');
  f.state.phase = 'listed'; await f.poll();
  const checked = f.document.querySelector('.homework-task input'); checked.checked = false;
  checked.dispatchEvent(new f.Event('change')); await f.flush();
  assert.match(f.document.getElementById('homeworkCount').textContent, /已选 0/);
});

test('empty and incomplete restored snapshots render safely and missing background replies show an error', async () => {
  const f = fixture(); delete f.state.courseId; delete f.state.tasks; delete f.state.items;
  await f.click('ExportOpen');
  assert.match(f.document.getElementById('homeworkCount').textContent, /已选 0 \/ 0/);
  assert.equal(f.document.getElementById('homeworkEmpty').hidden, false);
  f.state.batchId = 'restored'; f.state.items = [{ id: '11:3', name: '已读取作业', status: 'complete' }];
  await f.poll();
  assert.equal(f.document.getElementById('homeworkAll').indeterminate, false);
  f.state.tasks = [{ id: '11:3', name: '未归类作业', url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/23' }];
  f.state.items = [{ id: '11:3', name: '作业3', status: 'unknown' }];
  await f.poll();
  assert.match(f.document.getElementById('homeworkList').textContent, /课程作业/);
  assert.match(f.document.getElementById('homeworkResults').textContent, /unknown/);
  f.fail(null); await f.poll();
  assert.equal(f.document.getElementById('homeworkError').textContent, '作业导出后台未响应。');
});

test('export settings collapse in the bottom action bar and their summary follows included content', async () => {
  const f = fixture(); await f.click('ExportOpen');
  const details = f.document.querySelector('.homework-export-settings');
  assert.equal(details.hasAttribute('open'), false);
  assert.equal(details.closest('#homeworkDock')?.id, 'homeworkDock');
  assert.equal(f.document.querySelector('#homeworkScroller .homework-export-settings'), null);
  assert.ok(details.querySelector('#homeworkOptions'));
  assert.equal(f.document.getElementById('homeworkFormat'), null); await f.check('Mine');
  assert.equal(f.document.getElementById('homeworkSettingsSummary').textContent, 'Word · 含答案、解析、我的作答');
  await f.check('Answer', false); await f.check('Analysis', false); await f.check('Mine', false);
  assert.equal(f.document.getElementById('homeworkSettingsSummary').textContent, 'Word · 仅题目与选项');
  assert.equal(f.document.getElementById('homeworkEmpty').hidden, true);
  await f.click('Clear');
  assert.equal(f.document.getElementById('homeworkEmpty').hidden, false);
});

test('listed homework hides the redundant scan notice while progress and errors remain visible', async () => {
  const f = fixture(); f.state.reason = '发现 10 份作业，请勾选。'; await f.click('ExportOpen');
  const status = f.document.getElementById('homeworkStatus');
  assert.equal(status.textContent, ''); assert.equal(status.hidden, true);
  f.state.phase = 'reading'; f.state.reason = '正在读取：作业1'; await f.poll();
  assert.match(status.textContent, /正在读取：作业1/); assert.equal(status.hidden, false);
  f.state.phase = 'paused'; f.state.reason = '读取中断，请重试'; await f.poll();
  assert.match(status.textContent, /读取中断/); assert.equal(status.hidden, false);
});

test('failed export reasons appear on the corresponding task row and clear when retry succeeds', async () => {
  const f = fixture();
  f.state.phase = 'ready'; f.state.items = [{ id: '11:1', name: '作业1', status: 'failed', error: '第 5 题的匹配项加载失败。' }];
  await f.click('ExportOpen');
  assert.match(f.document.querySelectorAll('.homework-task')[0].textContent, /读取失败：第 5 题的匹配项加载失败/);
  assert.doesNotMatch(f.document.querySelectorAll('.homework-task')[1].textContent, /读取失败/);
  delete f.state.items[0].error; await f.poll();
  assert.match(f.document.querySelector('.homework-task').textContent, /读取失败：请重试失败项/);
  f.state.items[0].status = 'reading'; delete f.state.items[0].error; await f.poll();
  assert.doesNotMatch(f.document.querySelector('.homework-task').textContent, /读取失败/);
});

test('restored exports preserve options and allow retry, resume and fresh scans', async () => {
  const f = fixture();
  f.state.options = { answer: false, analysis: true, mine: true, layout: 'inline' };
  f.state.phase = 'paused'; f.state.items = [{ id: '11:1', name: '作业1', status: 'failed', error: '网络中断' }];
  f.state.tasks[1].end = 1;
  await f.click('ExportOpen');
  assert.equal(f.document.getElementById('homeworkLayout').value, 'inline');
  assert.match(f.document.getElementById('homeworkSettingsSummary').textContent, /Word · 含解析、我的作答/);
  assert.match(f.document.getElementById('homeworkList').textContent, /已截止/);
  await f.click('Resume'); assert.equal(f.calls.at(-1).type, 'homework-export:resume');
  await f.click('Retry'); assert.equal(f.calls.at(-1).type, 'homework-export:retry');
  await f.check('All'); await f.check('All', false);
  await f.click('Scan'); assert.equal(f.calls.at(-1).type, 'homework-export:scan');
  f.fail(); await f.click('Scan');
  assert.equal(f.document.getElementById('homeworkError').textContent, '请先登录');
});
test('export panel keeps an independent selection and renders course/task names as text', async () => {
  const f = fixture(); await f.click('ExportOpen');
  assert.equal(f.view.hidden, false); assert.equal(f.document.querySelectorAll('#homeworkList img').length, 0);
  assert.match(f.document.getElementById('homeworkCount').textContent, /已选 0/);
  await f.check('All'); assert.match(f.document.getElementById('homeworkCount').textContent, /已选 2/);
  await f.click('Download'); assert.equal(f.calls.at(-1).type, 'homework-export:download'); assert.equal(f.calls.at(-1).options.mine, false);
  await f.click('Stop'); assert.equal(f.calls.at(-1).type, 'homework-export:stop');
  await f.click('ExportOpen'); assert.equal(f.view.hidden, true);
});
test('failed papers require the explicit partial-export action; success enables normal download', async () => {
  const f = fixture(); await f.click('ExportOpen');
  f.state.phase = 'ready'; f.state.items = [{ id: '11:1', name: '作业1', status: 'complete', questionCount: 6, missingSummary: '6 题无平台答案' }, { id: '11:2', name: '作业2', status: 'failed', error: '图片加载失败' }]; await f.poll();
  assert.equal(f.document.getElementById('homeworkPartial').hidden, false);
  assert.match(f.document.getElementById('homeworkResults').textContent, /图片加载失败/);
  await f.click('Partial'); assert.equal(f.calls.at(-1).allowPartial, true);
  f.state.items[1].status = 'complete'; await f.poll(); await f.check('All'); assert.equal(f.document.getElementById('homeworkDownload').disabled, false);
  await f.check('Answer', false); await f.check('Analysis', false); await f.check('Mine', false); assert.equal(f.document.getElementById('homeworkLayout').disabled, true);
  await f.click('Download'); assert.equal(f.calls.at(-1).type, 'homework-export:download');
  f.fail(); await f.poll(); assert.match(f.document.getElementById('homeworkError').textContent, /登录/);
});
test('export note stops after the unpublished-answer explanation', () => {
  const f = fixture();
  assert.equal(f.document.querySelector('.homework-note').textContent, '仅导出当前账号可查看的作业。未公布的答案会注明。');
});
test('export controls share the main panel theme without overriding primary button backgrounds', () => {
  const f = fixture(), css = require('cssom').parse(fs.readFileSync(path.resolve(__dirname, '../extension/homework-panel.css'), 'utf8'));
  for (const key of ['Download']) {
    const button = f.document.getElementById('homework' + key);
    assert.equal(button.classList.contains('dock-primary'), true, `${key} uses the main panel primary button`);
    assert.ok(button.textContent.trim());
    for (const rule of css.cssRules) {
      if (!rule.selectorText || rule.selectorText.includes('::') || !(rule.style.background || rule.style['background-color'])) continue;
      if (button.matches(rule.selectorText)) assert.fail(`${rule.selectorText} overrides the shared primary button background`);
    }
  }
  assert.equal(f.document.getElementById('homeworkClear').classList.contains('dock-soft'), true);
});
test('homework export switches the main sidebar view and preserves selection when returning', async () => {
  const f = fixture();
  const view = f.document.getElementById('homeworkExportView');
  assert.ok(view, 'export uses an inline section instead of a dialog');
  assert.equal(view.tagName, 'SECTION'); assert.equal(view.hidden, true);
  f.document.getElementById('list').textContent = '原有任务';
  await f.click('ExportOpen');
  assert.equal(view.hidden, false); assert.equal(f.document.querySelector('.panel').classList.contains('homework-mode'), true);
  assert.equal(f.api().isOpen(), true);
  await f.check('All');
  await f.click('ExportOpen');
  assert.equal(view.hidden, true); assert.equal(f.document.querySelector('.panel').classList.contains('homework-mode'), false);
  assert.equal(f.document.getElementById('list').textContent, '原有任务');
  assert.equal(f.calls.some(call => call.type === 'homework-export:stop'), false);
  await f.click('ExportOpen');
  assert.match(f.document.getElementById('homeworkCount').textContent, /已选 2/);
});
test('returning to tasks keeps background work running and preserves edited export settings', async () => {
  const f = fixture(); await f.click('ExportOpen'); await f.check('All'); await f.click('Download');
  await f.click('ExportOpen'); const count = f.calls.length;
  await f.poll(); assert.equal(f.calls.length, count, 'a hidden export view stops its UI polling');
  assert.equal(f.state.phase, 'reading'); assert.equal(f.calls.some(call => call.type === 'homework-export:stop'), false);
  const settings = fixture(); await settings.click('ExportOpen'); await settings.check('All'); await settings.click('Download');
  settings.state.phase = 'ready'; await settings.poll();
  await settings.check('Mine', true); await settings.click('ExportOpen'); await settings.click('ExportOpen');
  assert.equal(settings.document.getElementById('homeworkMine').checked, true);
});

test('opening the export view follows the course in the active tab and keeps unfinished batches', async () => {
  const course = id => [{ id: 9, url: `https://whut.ai-augmented.com/app/jx-web/mycourse/${id}/resource` }];
  const empty = fixture(); empty.state.phase = 'empty'; empty.state.tasks = []; delete empty.state.courseId; empty.config.tabs = course('11');
  await empty.click('ExportOpen');
  assert.deepEqual(empty.calls.map(call => call.type), ['homework-export:get', 'homework-export:scan']);
  assert.equal(empty.calls.at(-1).tabId, 9);
  const same = fixture(); same.config.tabs = course('11'); await same.click('ExportOpen');
  assert.equal(same.calls.some(call => call.type === 'homework-export:scan'), false, 'the listed course keeps its selection');
  await same.api().autoScan(); assert.equal(same.calls.some(call => call.type === 'homework-export:scan'), false);
  same.config.tabs = course('12'); await same.api().autoScan();
  assert.equal(same.calls.at(-1).type, 'homework-export:scan', 'switching to another course rescans');
  const pending = fixture(); pending.state.phase = 'paused'; pending.state.items = [{ id: '11:1', name: '作业1', status: 'failed' }];
  pending.config.tabs = course('12'); await pending.click('ExportOpen');
  assert.equal(pending.calls.some(call => call.type === 'homework-export:scan'), false, 'an unfinished batch is not replaced');
  const away = fixture(); away.state.phase = 'empty'; away.config.tabs = [{ id: 9, url: 'https://whut.ai-augmented.com/app/jx-web/mycourse' }];
  await away.click('ExportOpen');
  assert.equal(away.calls.some(call => call.type === 'homework-export:scan'), false, 'pages outside a course do not scan');
});
