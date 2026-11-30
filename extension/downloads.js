'use strict';
const $ = id => document.getElementById(id);
const R = XiaoyaResources;
const types = [['all', '全部文件'], ['ppt', 'PPT'], ['video', '视频'], ['word', 'Word'], ['pdf', 'PDF'], ['other', '其他文件']];
const labels = { waiting: '等待下载', resolving: '正在获取文件…', dispatching: '正在提交下载…', downloading: '正在下载', complete: '已下载', failed: '下载失败', cancelled: '已停止' };
const sourceTabId = Number(new URLSearchParams(location.search).get('tabId'));
let state = { files: [], items: [], phase: 'empty' };
let filter = 'all';
let batchId;
let selected = new Set();
const closedGroups = new Set();
let commands = Promise.resolve();
const busy = () => ['running', 'scanning'].includes(state.phase);
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function size(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}
function send(type, extra = {}) {
  const run = async () => {
    $('status').classList.remove('error');
    const result = await chrome.runtime.sendMessage({ type, ...extra });
    if (!result?.ok) throw new Error(result?.error || '后台未响应，请重新加载扩展后再试。');
    if (result.state) update(result.state);
  };
  const task = type === 'resource-stop' ? run() : commands.then(run);
  const settled = task.catch(error => { $('status').textContent = error.message; $('status').classList.add('error'); });
  if (type !== 'resource-stop') commands = settled;
  return settled;
}
function persistSelection() {
  render();
  return send('resource-select', { ids: [...selected] });
}
function checkbox(ids, title) {
  const input = element('input'); input.type = 'checkbox'; input.title = title;
  input.checked = ids.length > 0 && ids.every(id => selected.has(id));
  input.indeterminate = !input.checked && ids.some(id => selected.has(id));
  input.disabled = busy();
  input.addEventListener('change', () => { ids.forEach(id => input.checked ? selected.add(id) : selected.delete(id)); void persistSelection(); });
  return input;
}
function renderFile(file, items) {
  const row = element('div', 'file-row');
  const label = element('label', 'file-label');
  label.append(checkbox([file.id], `选择 ${file.name}`), element('span', 'file-type ' + file.kind, types.find(type => type[0] === file.kind)[1]));
  const info = element('span', 'file-info');
  info.append(element('span', 'file-name', file.name), element('span', 'file-meta', file.download === 2 ? '可下载' : file.public === 2 ? '可见' : '平台资源'));
  label.append(info);
  const item = items.get(file.id);
  const result = element('div', 'file-result ' + (item?.status || ''), item ? labels[item.status] : '尚未下载');
  if (item && item.status !== 'failed') result.append(element('small', '', item.preview ? '预览版 PDF' : '原文件'));
  if (item?.status === 'downloading') {
    const progress = element('progress'); progress.setAttribute('aria-label', `${file.name} 下载进度`);
    if (item.totalBytes > 0) { progress.max = item.totalBytes; progress.value = item.receivedBytes || 0; }
    result.append(progress, element('small', '', item.totalBytes > 0 ? `${size(item.receivedBytes || 0)} / ${size(item.totalBytes)}` : '正在接收文件…'));
  }
  if (item?.error) result.append(element('small', '', item.error));
  row.append(label, result); return row;
}
function render() {
  $('course').textContent = state.courseName || '当前课程';
  $('selected').textContent = `已选 ${selected.size} 个`;
  const files = R.filtered(state.files, filter);
  $('visible-count').textContent = `当前显示 ${files.length} 个`;
  $('filters').replaceChildren(...types.map(([value, text]) => {
    const button = element('button', '', text); button.setAttribute('aria-pressed', String(filter === value));
    button.append(element('span', '', String(R.filtered(state.files, value).length)));
    button.addEventListener('click', () => { filter = value; render(); }); return button;
  }));
  const items = new Map(state.items.map(item => [item.id, item]));
  function group(list, depth, prefix) {
    const fragment = document.createDocumentFragment();
    const children = new Map();
    for (const file of list) {
      const name = file.chapters[depth];
      if (!name) fragment.append(renderFile(file, items));
      else { const id = file.chapterIds?.[depth] || name; if (!children.has(id)) children.set(id, []); children.get(id).push(file); }
    }
    for (const [id, descendants] of children) {
      const name = descendants[0].chapters[depth];
      const key = JSON.stringify([...prefix, id]);
      const details = element('details', depth ? 'nested' : ''); details.open = !closedGroups.has(key);
      const summary = element('summary');
      const label = element('label'); label.append(checkbox(descendants.map(file => file.id), `选择本章节当前显示的文件（含子章节）：${name}`), element('span', '', name));
      label.addEventListener('click', event => event.stopPropagation());
      summary.append(label, element('span', 'folder-count', `${descendants.length} 个文件`));
      details.append(summary, group(descendants, depth + 1, [...prefix, id]));
      details.addEventListener('toggle', () => details.open ? closedGroups.delete(key) : closedGroups.add(key));
      fragment.append(details);
    }
    return fragment;
  }
  if (files.length) $('files').replaceChildren(group(files, 0, []));
  else {
    const empty = element('div', 'empty');
    empty.append(element('h2', '', state.phase === 'empty' ? '从一门课程开始' : '没有对应的文件'), element('p', '', state.phase === 'empty' ? '点击“扫描当前课程”，查看各章节可获取的文件。' : '可以切换文件类型，或重新扫描当前课程。'));
    $('files').replaceChildren(empty);
  }
  const complete = state.items.filter(item => item.status === 'complete').length;
  const failed = state.items.filter(item => item.status === 'failed').length;
  $('summary').textContent = state.items.length ? `已下载 ${complete} / ${state.items.length} 个，失败 ${failed} 个` : `已发现 ${state.files.length} 个文件`;
  $('scan').disabled = busy(); $('scan').textContent = state.phase === 'scanning' ? '正在扫描…' : '扫描当前课程';
  $('start').disabled = busy() || !selected.size;
  $('stop').disabled = !busy();
  $('resume').disabled = busy() || !state.items.some(item => item.status !== 'complete');
  $('retry').disabled = busy() || !failed;
  $('select-visible').disabled = busy() || !files.length; $('clear').disabled = busy() || !selected.size;
}
function update(next) {
  if (next.batchId !== batchId) { batchId = next.batchId; selected = new Set(next.files.filter(file => file.selected).map(file => file.id)); closedGroups.clear(); }
  state = next;
  if (state.reason) $('status').textContent = state.reason;
  render();
}
$('scan').addEventListener('click', () => void send('resource-scan', { tabId: sourceTabId }));
$('start').addEventListener('click', () => void send('resource-start', { ids: [...selected] }));
$('stop').addEventListener('click', () => void send('resource-stop'));
$('resume').addEventListener('click', () => void send('resource-resume'));
$('retry').addEventListener('click', () => void send('resource-retry'));
$('select-visible').addEventListener('click', () => { R.filtered(state.files, filter).forEach(file => selected.add(file.id)); void persistSelection(); });
$('clear').addEventListener('click', () => { selected.clear(); void persistSelection(); });
$('back').addEventListener('click', () => chrome.tabs.update(sourceTabId || state.tabId, { active: true }).catch(() => { $('status').textContent = '课程标签页已关闭，请打开课程后从扩展重新进入。'; }));
let renderTimer;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.xiaoyaDownloads?.newValue) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => update(changes.xiaoyaDownloads.newValue), 120);
});
void send('resource-get');
