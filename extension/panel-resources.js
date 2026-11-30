(() => {
  'use strict';
  const get = id => document.getElementById(id);
  const panel = document.querySelector('.panel');
  const entry = get('resourceDownload');
  const entryIcon = get('resourceEntryIcon');
  const folderIcon = entryIcon.innerHTML;
  const R = globalThis.XiaoyaResources;
  const types = [['all', '全部'], ['ppt', 'PPT'], ['video', '视频'], ['word', 'Word'], ['pdf', 'PDF'], ['other', '其他']];
  const labels = { waiting: '等待下载', resolving: '正在获取文件…', dispatching: '正在提交下载…', downloading: '正在下载', complete: '已下载', failed: '下载失败', cancelled: '已停止' };
  let state = { phase: 'empty', files: [], items: [] };
  let opened = false;
  let loading = false;
  let filter = 'all';
  let commands = Promise.resolve();
  let batchId;
  const selected = new Set();
  const closedGroups = new Set();
  const busy = () => ['scanning', 'running'].includes(state.phase);
  const visibleFiles = () => R.filtered(state.files, filter);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function error(message) {
    get('resourceStatus').textContent = message;
    get('resourceStatus').hidden = false;
  }
  function layoutDock() {
    get('resourceScroller').style.paddingBottom = `${get('resourceDock').offsetHeight + 20}px`;
  }
  new ResizeObserver(layoutDock).observe(get('resourceDock'));

  function setOpen(value) {
    opened = value;
    panel.classList.toggle('resource-mode', opened);
    for (const id of ['resourceControls', 'resourceScroller', 'resourceDock']) get(id).hidden = !opened;
    get('resourceDock').classList.toggle('on', opened);
    entry.setAttribute('aria-expanded', String(opened));
    get('resourceEntryLabel').textContent = opened ? '返回任务列表' : '课程资源';
    get('resourceEntryHint').textContent = opened ? '查看作业与学习任务' : '查看课件、文档和视频';
    entryIcon.innerHTML = opened ? '<path d="m8 3-5 5 5 5M3 8h10"/>' : folderIcon;
    get('resourceEntryChevron').hidden = opened;
    get('resourceStatus').hidden = true;
    if (opened) layoutDock();
  }
  function update(next, restoreSelection = false) {
    const newBatch = next.batchId !== batchId;
    if (newBatch) {
      batchId = next.batchId;
      closedGroups.clear();
    }
    state = next;
    if (newBatch || restoreSelection) {
      selected.clear();
      state.files.filter(file => file.selected).forEach(file => selected.add(file.id));
    }
    render();
  }
  async function request(type, extra = {}) {
    get('resourceStatus').hidden = true;
    const result = await chrome.runtime.sendMessage({ type, ...extra });
    if (!result?.ok) throw Error(result?.error || '后台未响应，请重新加载扩展后再试。');
    if (result.state) update(result.state, type === 'resource-get');
  }
  function send(type, extra = {}) {
    const run = () => request(type, extra);
    const task = type === 'resource-stop' ? run() : commands.then(run);
    const settled = task.catch(cause => error(cause.message));
    if (type !== 'resource-stop') commands = settled;
    return settled;
  }
  async function scan() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw Error('请先在当前窗口打开一门小雅课程。');
    await request('resource-scan', { tabId: tab.id });
  }
  function persistSelection() {
    // Reflect immediate clicks locally while selection commands reach the background in order.
    state.files.forEach(file => { file.selected = selected.has(file.id); });
    const ids = [...selected];
    render();
    void send('resource-select', { ids });
  }
  function checkbox(ids, title, className) {
    const input = element('input', `resource-check ${className}`);
    input.type = 'checkbox'; input.title = title; input.setAttribute('aria-label', title);
    input.checked = ids.length > 0 && ids.every(id => selected.has(id));
    input.indeterminate = !input.checked && ids.some(id => selected.has(id));
    input.disabled = busy();
    input.addEventListener('change', () => {
      ids.forEach(id => input.checked ? selected.add(id) : selected.delete(id));
      persistSelection();
    });
    return input;
  }
  const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
  function fileRow(file, items) {
    const row = element('li', 'row resource-row');
    const label = element('label', 'open resource-file');
    const icon = element('span', 'ticon', types.find(([kind]) => kind === file.kind)[1]);
    icon.style.setProperty('--h', file.kind === 'video' ? '262' : '217');
    const info = element('span', 'resource-info');
    const name = element('span', 'name', file.name); name.title = file.name;
    const item = items.get(file.id);
    const status = element('span', `resource-result ${item?.status || ''}`, item ? labels[item.status] : '尚未下载');
    if (item?.preview) status.append(element('span', '', ' · 预览版 PDF'));
    if (item?.status === 'downloading') {
      const progress = element('progress', ''); progress.setAttribute('aria-label', `${file.name} 下载进度`);
      if (item.totalBytes > 0) { progress.max = item.totalBytes; progress.value = item.receivedBytes || 0; }
      status.append(progress, element('span', '', item.totalBytes > 0 ? `${size(item.receivedBytes || 0)} / ${size(item.totalBytes)}` : '正在接收文件…'));
    }
    if (item?.error) status.append(element('span', 'resource-error', item.error));
    info.append(name, status);
    label.append(checkbox([file.id], `选择 ${file.name}`, ''), icon, info);
    row.append(label);
    return row;
  }
  function group(list, depth, prefix, items) {
    const fragment = document.createDocumentFragment();
    const rows = element('ul', 'rows');
    const children = new Map();
    for (const file of list) {
      const name = file.chapters[depth];
      if (!name) rows.append(fileRow(file, items));
      else {
        const id = file.chapterIds?.[depth] || name;
        if (!children.has(id)) children.set(id, []);
        children.get(id).push(file);
      }
    }
    if (rows.children.length) fragment.append(rows);
    for (const [id, descendants] of children) {
      const name = descendants[0].chapters[depth];
      const key = JSON.stringify([...prefix, id]);
      const card = element('article', depth ? 'resource-chapter' : 'card');
      card.classList.toggle('closed', closedGroups.has(key));
      const head = element('div', 'resource-group-head');
      const button = element('button', 'chead'); button.type = 'button';
      button.setAttribute('aria-expanded', String(!closedGroups.has(key)));
      button.innerHTML = '<svg class="chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>';
      button.append(element('strong', '', name), element('span', 'cnt', `${descendants.length} 个`));
      button.addEventListener('click', () => {
        if (closedGroups.has(key)) closedGroups.delete(key); else closedGroups.add(key);
        render();
      });
      head.append(checkbox(descendants.map(file => file.id), `选择章节：${name}`, 'resource-group-check'), button);
      const body = element('div', 'cbody');
      const inner = element('div', 'cbody-inner'); inner.append(group(descendants, depth + 1, [...prefix, id], items));
      body.append(inner); card.append(head, body); fragment.append(card);
    }
    return fragment;
  }
  function render() {
    const files = visibleFiles();
    get('resourceCourse').textContent = state.courseName || '当前课程';
    get('resourceReason').textContent = state.reason || '打开一门课程，即可扫描课件、文档和视频。';
    get('resourceCount').textContent = `共 ${files.length} 项`;
    get('resourceSelected').textContent = `已选 ${selected.size} 个`;
    get('resourceFilters').replaceChildren(...types.map(([kind, text]) => {
      const button = element('button', 'chip', text); button.type = 'button'; button.dataset.kind = kind;
      button.setAttribute('aria-pressed', String(filter === kind));
      button.addEventListener('click', () => { filter = kind; render(); });
      return button;
    }));
    if (files.length) get('resourceList').replaceChildren(group(files, 0, [], new Map(state.items.map(item => [item.id, item]))));
    else {
      const empty = element('div', 'empty');
      empty.append(element('strong', '', state.phase === 'empty' ? '从一门课程开始' : '没有对应的文件'), element('span', '', state.phase === 'empty' ? '打开课程后，点击“扫描当前课程”。' : '可以切换文件类型，或重新扫描当前课程。'));
      get('resourceList').replaceChildren(empty);
    }
    const checked = files.filter(file => selected.has(file.id)).length;
    get('resourceSelectAll').setAttribute('aria-checked', !checked ? 'false' : checked === files.length ? 'true' : 'mixed');
    get('resourceSelectAll').disabled = busy() || !files.length;
    const anyOpen = !!get('resourceList').querySelector('.chead[aria-expanded="true"]');
    get('resourceFold').textContent = anyOpen ? '全部收起' : '全部展开';
    get('resourceFold').hidden = !get('resourceList').querySelector('.chead');
    const failed = state.items.filter(item => item.status === 'failed').length;
    const complete = state.items.filter(item => item.status === 'complete').length;
    get('resourceSummary').textContent = state.items.length ? `已下载 ${complete} / ${state.items.length} 个，失败 ${failed} 个` : `已发现 ${state.files.length} 个文件`;
    get('resourceScan').disabled = busy() || loading; get('resourceScan').textContent = state.phase === 'scanning' ? '正在扫描…' : '扫描当前课程';
    get('resourceStart').disabled = busy() || !selected.size;
    get('resourceStart').hidden = busy(); get('resourceStop').hidden = !busy();
    get('resourceClear').disabled = busy() || !selected.size;
    get('resourceResume').hidden = busy() || !state.items.some(item => item.status !== 'complete');
    get('resourceRetry').hidden = busy() || !failed;
    if (opened) layoutDock();
  }
  entry.addEventListener('click', async () => {
    if (opened) { setOpen(false); return; }
    setOpen(true); render();
    if (loading) return;
    loading = true; render();
    try {
      await request('resource-get');
      if (state.phase === 'empty') await scan();
    } catch (cause) { error(cause.message); }
    finally { loading = false; render(); }
  });
  get('resourceScan').addEventListener('click', () => {
    get('resourceScan').disabled = true;
    commands = commands.then(scan).catch(cause => error(cause.message)).finally(render);
  });
  get('resourceStart').addEventListener('click', () => void send('resource-start', { ids: [...selected] }));
  get('resourceStop').addEventListener('click', () => void send('resource-stop'));
  get('resourceResume').addEventListener('click', () => void send('resource-resume'));
  get('resourceRetry').addEventListener('click', () => void send('resource-retry'));
  get('resourceClear').addEventListener('click', () => { selected.clear(); persistSelection(); });
  get('resourceSelectAll').addEventListener('click', () => {
    const files = visibleFiles();
    const all = files.every(file => selected.has(file.id));
    files.forEach(file => all ? selected.delete(file.id) : selected.add(file.id));
    persistSelection();
  });
  get('resourceFold').addEventListener('click', () => {
    const close = !!get('resourceList').querySelector('.chead[aria-expanded="true"]');
    for (const file of visibleFiles()) for (let depth = 0; depth < file.chapters.length; depth++) {
      const key = JSON.stringify(file.chapters.slice(0, depth + 1).map((name, index) => file.chapterIds?.[index] || name));
      if (close) closedGroups.add(key); else closedGroups.delete(key);
    }
    render();
  });
  let renderTimer;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.xiaoyaDownloads?.newValue) return;
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => update(changes.xiaoyaDownloads.newValue), 120);
  });
})();
