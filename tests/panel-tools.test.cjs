const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

function fixture(stored = {}) {
  const dir = path.resolve(__dirname, '../extension');
  const { document } = parseHTML(fs.readFileSync(path.join(dir, 'sidepanel.html'), 'utf8'));
  const calls = [], listeners = {};
  const tool = name => {
    let open = false, scanning = false;
    return {
      open: async () => { calls.push(`${name}:open`); open = true; }, close: () => { calls.push(`${name}:close`); open = false; },
      isOpen: () => open, rescan: async () => { calls.push(`${name}:rescan`); }, autoScan: async () => { calls.push(`${name}:auto`); },
      scanning: () => scanning, setScanning: value => { scanning = value; }
    };
  };
  const tools = { resource: tool('resource'), homework: tool('homework') };
  const localStorage = { getItem: key => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } };
  const event = name => ({ addListener: fn => { listeners[name] = fn; } });
  const context = vm.createContext({ document, localStorage, XiaoyaResourcePanel: tools.resource, XiaoyaHomeworkPanel: tools.homework,
    chrome: { tabs: { onActivated: event('activated'), onUpdated: event('updated') } } });
  // 模拟 sidepanel.js 自己的任务刷新监听。
  document.getElementById('refresh').addEventListener('click', () => { if (!context.XiaoyaTools?.current()) calls.push('tasks:refresh'); });
  vm.runInContext(fs.readFileSync(path.join(dir, 'panel-tools.js'), 'utf8'), context, { filename: path.join(dir, 'panel-tools.js') });
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const click = async node => { node.dispatchEvent(new document.defaultView.Event('click', { bubbles: true })); await settle(); };
  return { context, document, calls, tools, stored, listeners, settle, click, button: document.getElementById('toolsBtn'), refresh: document.getElementById('refresh'), tab: name => document.querySelector(`#toolSwitch [data-tool="${name}"]`) };
}

test('the header course tools icon opens the last tool, switches between tools and returns to tasks', async () => {
  const f = fixture();
  assert.equal(f.document.getElementById('resourceDownload'), null);
  assert.equal(f.document.getElementById('homeworkExportOpen'), null);
  assert.equal(f.button.getAttribute('aria-expanded'), 'false');
  await f.click(f.button);
  assert.deepEqual(f.calls, ['resource:open']);
  assert.equal(f.button.getAttribute('aria-expanded'), 'true'); assert.equal(f.button.title, '返回任务列表');
  assert.equal(f.tab('resource').getAttribute('aria-selected'), 'true'); assert.equal(f.tab('homework').getAttribute('aria-selected'), 'false');
  await f.click(f.tab('homework'));
  assert.deepEqual(f.calls.slice(1), ['resource:close', 'homework:open']);
  assert.equal(f.tab('homework').getAttribute('aria-selected'), 'true'); assert.equal(f.stored.xiaoyaTool, 'homework');
  await f.click(f.tab('homework')); assert.equal(f.calls.length, 3, 'the selected tool is not reopened');
  await f.click(f.button);
  assert.equal(f.calls.at(-1), 'homework:close'); assert.equal(f.button.getAttribute('aria-expanded'), 'false'); assert.equal(f.button.title, '课程工具');
  const again = fixture({ xiaoyaTool: 'homework' }); await again.click(again.button);
  assert.deepEqual(again.calls, ['homework:open'], 'the last used tool is remembered');
});

test('inside a tool the header refresh rescans the course instead of refreshing tasks', async () => {
  const f = fixture();
  await f.click(f.refresh); assert.deepEqual(f.calls, ['tasks:refresh']);
  await f.click(f.button); await f.click(f.refresh);
  assert.deepEqual(f.calls.slice(1), ['resource:open', 'resource:rescan']);
  assert.equal(f.refresh.title, '重新扫描当前课程');
  f.tools.resource.setScanning(true); f.context.XiaoyaTools.sync();
  assert.equal(f.refresh.classList.contains('tool-scanning'), true, 'the refresh icon spins while the course is scanned');
  await f.click(f.button); assert.equal(f.refresh.title, '刷新'); assert.equal(f.refresh.classList.contains('tool-scanning'), false);
});

test('switching browser tabs lets only the open tool follow the current course', async () => {
  const f = fixture();
  f.listeners.activated({ tabId: 3 }); f.listeners.updated(3, { status: 'complete' }, { active: true });
  await f.settle(); assert.deepEqual(f.calls, [], 'no tool open, nothing scans');
  await f.click(f.button);
  f.listeners.activated({ tabId: 3 }); f.listeners.updated(3, { status: 'loading' }, { active: true }); f.listeners.updated(4, { status: 'complete' }, { active: false });
  f.listeners.updated(3, { status: 'complete' }, { active: true }); await f.settle();
  assert.deepEqual(f.calls, ['resource:open', 'resource:auto', 'resource:auto']);
});
