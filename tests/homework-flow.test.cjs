const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const { IDBFactory } = require('fake-indexeddb');
const ext = path.resolve(__dirname, '../extension');
function fixture(options = {}) {
  let listener, alarm, nextId = 1;
  const local = {}, session = { xiaoyaDownloadsAlive: true }, calls = [], pages = new Map(), downloads = new Map(), renders = [], progress = [];
  const tasks = ['31', '32'].map((taskId, i) => ({ id: `11:${taskId}`, courseId: '11', nodeId: String(21 + i), taskId, courseName: '编译原理', name: `第${i + 1}章作业`, typeCode: 2, finished: i === 0, url: `https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/${21 + i}` }));
  const tree = [{ id: '20', parent_id: '1', name: '课后练习', type: 1 }, ...tasks.map(task => ({ id: task.nodeId, task_id: task.taskId, parent_id: '20', name: task.name, type: 7 }))];
  const ui = { id: 'pro', url: 'chrome-extension://pro/sidepanel.html' };
  function documentFor(task) {
    if (options.matching) return parseHTML(fs.readFileSync(path.join(__dirname, 'fixtures/homework-matching.html'), 'utf8').replaceAll('question_105', 'question_' + task.taskId).replace('id="105"', `id="${task.taskId}"`)).document;
    const doc = parseHTML(`<html><body><div class="survey_steps"><div class="ant-steps-item ant-steps-item-wait"><div class="ant-steps-item-title">公布结果</div></div></div><div id="survey_page"><div class="score_sub_title">共1题（3分）</div><div id="question_content"><div class="question"><div class="exam_question_stem"><span class="sequence">1.</span><div class="stem_title">${task.name}的题目</div><span class="score">[简答题 3分]</span></div><div id="question_${task.taskId}" class="question_subjective_subject"><textarea>自己的作答</textarea></div><div class="ext_question_operate"><div class="ext_operate_btn"><span class="item">笔记</span></div></div></div></div></div></body></html>`).document;
    if (options.pagination) {
      const total = doc.querySelector('.score_sub_title'); total.textContent = '共2题（6分）';
      doc.querySelector('#survey_page').insertAdjacentHTML('beforeend', '<ul class="ant-pagination"><li class="ant-pagination-next"><button>下一页</button></li></ul>');
      doc.querySelector('.ant-pagination-next button').addEventListener('click', () => {
        doc.getElementById('question_' + task.taskId).id += '00'; doc.querySelector('.sequence').textContent = '2.';
        doc.querySelector('.ant-pagination-next').classList.add('ant-pagination-disabled'); calls.push({ nextPage: task.id });
      });
    }
    if (options.expand) {
      const total = doc.querySelector('.score_sub_title'), text = total.textContent; total.textContent = '';
      doc.querySelector('#survey_page').insertAdjacentHTML('beforeend', '<div class="in_paper_content separator"><span title="展开">展开</span></div>');
      doc.querySelector('[title="展开"]').addEventListener('click', event => { total.textContent = text; event.target.remove(); calls.push({ expanded: task.id }); });
    }
    if (options.published) {
      doc.querySelector('.ant-steps-item').className = 'ant-steps-item ant-steps-item-finish';
      for (const label of ['展示答案', '展示答案解析']) {
        const item = doc.createElement('span'); item.className = 'item'; item.textContent = label;
        item.addEventListener('click', () => {
          item.classList.add('active'); calls.push({ revealed: label });
          if (label === '展示答案') doc.querySelector('.question').insertAdjacentHTML('beforeend', '<div class="correct_value">参考答案</div>');
          else doc.querySelector('.question').insertAdjacentHTML('beforeend', '<div data-editor="exam-right-answer-description-1">参考解析</div>');
        });
        doc.querySelector('.ext_operate_btn').append(item);
      }
    }
    return doc;
  }
  const chrome = { runtime: { id: 'pro', getURL: name => 'chrome-extension://pro/' + name, onMessage: { addListener(fn) { listener = fn; } }, getContexts: async () => [],
    async sendMessage(message) { calls.push(message); if (message.type === 'homework-render:build') {
      if (options.progress) await new Promise(resolve => listener({ type: 'homework-render:progress', key: message.key, renderId: message.renderId, progress: { stage: 'rendering' } }, { id: 'pro', url: 'chrome-extension://pro/resource-offscreen.html' }, resolve));
      const batch = await context.XiaoyaHomeworkDB.createDB().get(message.key);
      if (options.matching) renders.push(batch);
      const model = require('../extension/homework-document.js').compose(batch, message.options);
      return { ok: true, title: model.title, files: [{ format: 'docx', url: 'blob:docx' }] }; } return { ok: true }; } },
    storage: {}, alarms: { create() {}, onAlarm: { addListener(fn) { alarm = fn; } } }, sidePanel: { setPanelBehavior: async () => {} },
    offscreen: { async createDocument(data) { calls.push(data); } },
    tabs: { onCreated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
      async create(data) {
        const task = tasks.find(task => task.url === data.url) || tasks[0];
        const tab = { ...data, id: ++nextId, status: 'complete' };
        const page = vm.createContext({ document: documentFor(task), URL, setTimeout, clearTimeout, console });
        pages.set(tab.id, { tab, page }); calls.push({ created: tab.id, url: data.url }); return tab;
      }, async get(id) { if (id === 90) return { id: 90, url: tasks[0].url }; if (!pages.has(id)) throw Error('closed'); return pages.get(id).tab; }, async remove(id) { pages.delete(id); calls.push({ removed: id }); }, async query() { return []; },
      async update(id, data) {
        const entry = pages.get(id); if (!entry) throw Error('closed');
        const task = tasks.find(task => task.url === data.url) || tasks[0];
        entry.tab.url = data.url; entry.page = vm.createContext({ document: documentFor(task), URL, setTimeout, clearTimeout, console });
        calls.push({ updated: id, url: data.url }); return entry.tab;
      } },
    scripting: { async executeScript(value) {
      calls.push({ script: value.files || value.func.name, world: value.world });
      if (value.world === 'MAIN') return [{ result: { ok: true, rows: tree } }];
      const entry = pages.get(value.target.tabId); if (!entry) throw Error('closed');
      if (value.files) { for (const file of value.files.filter(file => file.startsWith('homework-'))) vm.runInContext(fs.readFileSync(path.join(ext, file), 'utf8'), entry.page, { filename: path.join(ext, file) }); return []; }
      entry.page.__args = value.args || [];
      return [{ result: await vm.runInContext(`(${value.func.toString()})(...__args)`, entry.page) }];
    } },
    downloads: { onChanged: { addListener() {} }, async download(data) { const id = downloads.size + 1; downloads.set(id, { id, ...data, state: 'complete', exists: true }); return id; }, async search(query) { return [downloads.get(query.id)].filter(Boolean); }, async cancel() {} }
  };
  for (const [key, data] of [['local', local], ['session', session]]) chrome.storage[key] = { get: async () => structuredClone(data), async set(value) { Object.assign(data, structuredClone(value)); if (value.xiaoyaHomeworkExport?.progress) progress.push(value.xiaoyaHomeworkExport.progress); }, async remove(key) { delete data[key]; } };
  const context = vm.createContext({ chrome, URL, Date, Intl, setTimeout, clearTimeout, AbortController, crypto: require('node:crypto').webcrypto, indexedDB: new IDBFactory() });
  context.XiaoyaTaskData = { createTaskStore: () => ({ currentAccount: async () => 'account', rememberCourses: async () => {}, loadCourse: async courseId => { assert.equal(courseId, '11'); calls.push({ scopedCourse: courseId }); return { status: 'ok', account: 'account', tasks, failures: [] }; } }) };
  context.XiaoyaAnswerBatch = { ...require('../extension/answer-batch.js'), createEngine: () => ({ busy: () => Boolean(options.answering), get: async () => null }) };
  context.XiaoyaAnswerDriver = { createDriver: () => ({}) };
  context.importScripts = (...names) => { for (const name of names.filter(name => /^(?:homework-|resource|resources)/.test(name))) vm.runInContext(fs.readFileSync(path.join(ext, name), 'utf8'), context, { filename: path.join(ext, name) }); };
  vm.runInContext(fs.readFileSync(path.join(ext, 'worker.js'), 'utf8'), context, { filename: path.join(ext, 'worker.js') });
  return { local, session, calls, pages, downloads, tasks, renders, progress,
    send(message, sender = ui) { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('worker reply timeout')), 2000); listener(message, sender, result => { clearTimeout(timer); resolve(result); }); }); },
    async settled() { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)); }, alarm: () => alarm({ name: 'xiaoya-tick' }) };
}

test('offscreen progress bypasses the pending export command without deadlocking the worker', async () => {
  const f = fixture({ progress: true }); await f.send({ type: 'homework-export:scan', tabId: 90 });
  await f.send({ type: 'homework-export:start', ids: [f.tasks[0].id], options: {} });
  for (let i = 0; i < 100 && f.local.xiaoyaHomeworkExport.phase === 'reading'; i++) await f.settled();
  const result = await f.send({ type: 'homework-export:generate', options: {} });
  assert.equal(result.state.phase, 'done');
  assert.ok(f.progress.some(value => value.stage === 'rendering'));
});

test('consecutive exports from the same course use different assignment filenames', async () => {
  const f = fixture(); await f.send({ type: 'homework-export:scan', tabId: 90 });
  for (const task of f.tasks) {
    await f.send({ type: 'homework-export:download', ids: [task.id], options: {} });
    for (let i = 0; i < 100 && f.local.xiaoyaHomeworkExport.phase !== 'done'; i++) await f.settled();
    assert.equal(f.local.xiaoyaHomeworkExport.phase, 'done');
  }
  const filenames = [...f.downloads.values()].map(value => value.filename);
  assert.equal(filenames.length, 2);
  assert.ok(filenames.every(name => name.endsWith('.docx')));
  assert.match(filenames[0], /第1章作业/); assert.match(filenames[1], /第2章作业/);
  assert.notEqual(filenames[0], filenames[1]);
});

test('matching papers pass injected reading, IndexedDB, document composition and download receipts', async () => {
  const f = fixture({ matching: true });
  await f.send({ type: 'homework-export:scan', tabId: 90 });
  const options = { answer: true, analysis: true, mine: true, layout: 'end' };
  await f.send({ type: 'homework-export:start', ids: [f.tasks[0].id], options });
  for (let i = 0; i < 100 && f.local.xiaoyaHomeworkExport.phase === 'reading'; i++) await new Promise(resolve => setTimeout(resolve, 5));
  const state = (await f.send({ type: 'homework-export:get' })).state;
  assert.equal(state.items[0].status, 'complete', JSON.stringify(state.items)); assert.equal(state.items[0].questionCount, 1);
  const generated = await f.send({ type: 'homework-export:generate', options, allowPartial: false });
  assert.equal(generated.state.phase, 'done'); assert.equal(generated.state.downloads.length, 1);
  assert.equal(f.renders[0].papers.length, 1, 'unselected paper must not be read');
  const model = require('../extension/homework-document.js').compose(f.renders[0], options);
  assert.match(JSON.stringify(model), /左侧匹配项/); assert.match(JSON.stringify(model), /A → b/);
  assert.equal(f.pages.size, 0);
});
test('one download message reads and downloads in the background without a follow-up UI message', async () => {
  const f = fixture(); await f.send({ type: 'homework-export:scan', tabId: 90 });
  const started = await f.send({ type: 'homework-export:download', ids: [f.tasks[0].id], options: { mine: true } });
  assert.equal(started.ok, true);
  for (let i = 0; i < 100 && f.local.xiaoyaHomeworkExport.phase !== 'done'; i++) await f.settled();
  assert.equal(f.local.xiaoyaHomeworkExport.phase, 'done');
  assert.equal(f.downloads.size, 1); assert.equal(f.pages.size, 0);
  assert.equal(f.local.xiaoyaHomeworkExport.items.length, 1);
  assert.equal(f.calls.some(call => call.type?.startsWith('ai:')), false);
});

test('sidepanel messages run real worker/service/page extraction and preserve all task states', async () => {
  const f = fixture(); assert.equal((await f.send({ type: 'homework-export:get' })).ok, true);
  const listing = await f.send({ type: 'homework-export:scan', tabId: 90 }); assert.equal(listing.state.tasks.length, 2); assert.equal(f.pages.size, 0);
  assert.deepEqual(f.calls.filter(call => call.scopedCourse), [{ scopedCourse: '11' }]);
  assert.equal((await f.send({ type: 'homework-export:start', ids: f.tasks.map(task => task.id), options: { answer: true, analysis: true, mine: true } })).ok, true);
  for (let i = 0; i < 20 && f.local.xiaoyaHomeworkExport.phase === 'reading'; i++) await f.settled();
  const state = await f.send({ type: 'homework-export:get' }); assert.equal(state.state.phase, 'ready'); assert.deepEqual(Array.from(state.state.items, item => item.questionCount), [1, 1]);
  assert.equal(f.pages.size, 0); assert.ok(state.state.items.every(item => item.missingSummary.includes('平台答案')));
  assert.equal(f.calls.filter(call => call.created).length, 1, 'two assignments share one reading tab');
  assert.equal(f.calls.filter(call => call.updated).length, 1);
  const generated = await f.send({ type: 'homework-export:generate', options: {}, allowPartial: false });
  assert.equal(generated.state.phase, 'done'); assert.equal(f.downloads.size, 1); assert.equal(f.calls.filter(call => call.url === 'resource-offscreen.html').length, 1);
  assert.equal(f.calls.some(call => call.type?.startsWith('ai:')), false);
});
test('export is blocked by existing learning/resource/answer work and rejects page senders', async () => {
  const f = fixture(); f.session.xiaoyaRun = { enabled: true };
  assert.match((await f.send({ type: 'homework-export:scan', tabId: 90 })).error, /学习队列/);
  f.session.xiaoyaRun.enabled = false; f.local.xiaoyaDownloads = { phase: 'running', items: [] };
  assert.match((await f.send({ type: 'homework-export:scan', tabId: 90 })).error, /资源下载/);
  const answering = fixture({ answering: true }); assert.match((await answering.send({ type: 'homework-export:scan', tabId: 90 })).error, /自动作答/);
  assert.match((await f.send({ type: 'homework-export:clear' }, { id: 'pro', tab: { id: 9 }, url: 'https://whut.ai-augmented.com/' })).error, /侧栏/);
});
test('actual injected callbacks expand counts, reveal platform fields and advance every page', async () => {
  const f = fixture({ expand: true, pagination: true, published: true });
  await f.send({ type: 'homework-export:scan', tabId: 90 });
  await f.send({ type: 'homework-export:start', ids: f.tasks.map(task => task.id), options: { answer: true, analysis: true } });
  for (let i = 0; i < 100 && f.local.xiaoyaHomeworkExport.phase === 'reading'; i++) await new Promise(resolve => setTimeout(resolve, 20));
  const state = (await f.send({ type: 'homework-export:get' })).state;
  assert.equal(state.phase, 'ready');
  assert.ok(state.items.every(item => item.status === 'complete' && item.questionCount === 2), JSON.stringify(state.items));
  assert.equal(f.calls.filter(call => call.nextPage).length, 2);
  assert.equal(f.calls.filter(call => call.expanded).length, 2);
  assert.equal(f.calls.filter(call => call.revealed).length, 4);
  assert.equal(f.pages.size, 0);
});
