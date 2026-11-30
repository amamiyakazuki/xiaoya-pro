const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const url = 'https://whut.ai-augmented.com/app/jx-web/mycourse/11/resource/_/21';

function fixture({ tab = { id: 7, url }, run, answering = false, video = false, missingPanels = false, fail = false } = {}) {
  const { document } = parseHTML('<html><body></body></html>'), calls = [];
  const context = vm.createContext({ document, chrome: {
    tabs: { async query() { return tab ? [tab] : []; }, async update(id, value) { calls.push({ action: 'update', id, ...value }); }, async create(value) { if (fail) throw Error('页面打开失败'); calls.push({ action: 'create', ...value }); } },
    storage: { session: { async get() { return { xiaoyaRun: run }; } } }
  } });
  for (const name of ['task-data', 'panel-model', 'panel-items']) {
    const filename = require.resolve(`../extension/${name}.js`);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }
  if (!missingPanels) {
    context.XiaoyaPanelAnswer = { busy: () => answering };
    context.XiaoyaPanelVideo = { busy: () => video };
  }
  return { api: context.XiaoyaPanelItems, document, calls };
}

test('shared navigation reuses idle Xiaoya tabs and opens a new tab for other pages, missing tabs and running queues', async () => {
  for (const options of [{}, { run: { enabled: false, tabId: 7 } }, { run: { enabled: true, tabId: 8 } }, { missingPanels: true }]) {
    const f = fixture(options); await f.api.open(url);
    assert.equal(f.calls[0].action, 'update'); assert.equal(f.calls[0].id, 7); assert.equal(f.calls[0].url, url);
  }
  for (const options of [{ tab: null }, { tab: { id: 7 } }, { tab: { id: 7, url: 'https://example.com' } }, { run: { enabled: true, tabId: 7 } }, { answering: true }, { video: true }]) {
    const f = fixture(options); await f.api.open(url);
    assert.equal(f.calls[0].action, 'create'); assert.equal(f.calls[0].url, url);
  }
});

test('shared rows keep checkbox and keyboard-accessible navigation separate and report opening failures', async () => {
  const f = fixture({ tab: null, fail: true }), errors = [];
  const checkbox = f.document.createElement('input'); checkbox.type = 'checkbox';
  const content = f.document.createElement('span'); content.textContent = '作业';
  const row = f.api.row({ className: 'sample', checkbox, content: [content], url, onError: error => errors.push(error.message) });
  assert.equal(row.tagName, 'LI'); assert.equal(row.querySelector('button').type, 'button');
  assert.equal(checkbox.parentElement, row);
  row.querySelector('button').click();
  for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.deepEqual(errors, ['页面打开失败']);
  assert.equal(checkbox.checked, undefined);
});
