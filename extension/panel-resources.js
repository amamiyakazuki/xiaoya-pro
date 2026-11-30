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
  const rowViews = new Map();
  const groupViews = new Map();
  const rowLists = new Map();
  let treeSignature;
  let renderedFilter;
  let pollTimer;
  let polling = false;
  let disposed = false;
  const busy = () => ['scanning', 'running'].includes(state.phase);
  const visibleFiles = () => R.filtered(R.sortResources(state.files), filter);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  const summaryCount = element('span', 'resource-summary-count');
  const summaryDetail = element('span', 'resource-summary-detail');
  get('resourceSummary').append(summaryCount, summaryDetail);
  function error(message) {
    get('resourceStatus').textContent = message;
    get('resourceStatus').hidden = false;
  }
  function layoutDock() {
    const padding = `${get('resourceDock').offsetHeight + 20}px`;
    if (get('resourceScroller').style.paddingBottom !== padding) get('resourceScroller').style.paddingBottom = padding;
  }
  new ResizeObserver(layoutDock).observe(get('resourceDock'));
  const filters = get('resourceFilters');
  const pill = element('span', 'chip-pill');
  pill.setAttribute('aria-hidden', 'true');
  filters.append(pill);
  for (const [kind, text] of types) {
    const button = element('button', 'chip', text); button.type = 'button'; button.dataset.kind = kind;
    button.addEventListener('click', () => { filter = kind; render(); });
    filters.append(button);
  }
  function movePill() {
    const button = filters.querySelector(`[data-kind="${filter}"]`);
    pill.style.width = `${button.offsetWidth}px`; pill.style.height = `${button.offsetHeight}px`;
    pill.style.transform = `translate(${button.offsetLeft}px, ${button.offsetTop}px)`;
  }
  new ResizeObserver(movePill).observe(filters);
  function syncPolling() {
    const active = opened && !document.hidden && !disposed && state.phase === 'running' && state.items.some(item => ['dispatching', 'downloading'].includes(item.status));
    if (!active) { clearTimeout(pollTimer); pollTimer = undefined; return; }
    if (pollTimer !== undefined || polling) return;
    pollTimer = setTimeout(async () => {
      pollTimer = undefined; polling = true;
      try { await request('resource-progress'); }
      catch (cause) { error(cause.message); }
      finally { polling = false; syncPolling(); }
    }, 1000);
  }
  document.addEventListener('visibilitychange', syncPolling);
  globalThis.addEventListener?.('pagehide', () => { disposed = true; syncPolling(); });

  function setOpen(value) {
    opened = value;
    panel.classList.toggle('resource-mode', opened);
    for (const id of ['resourceControls', 'resourceScroller', 'resourceDock']) get(id).hidden = !opened;
    get('resourceDock').classList.toggle('on', opened);
    entry.setAttribute('aria-expanded', String(opened));
    get('resourceEntryLabel').textContent = opened ? '返回任务列表' : '课程资源';
    get('resourceEntryHint').textContent = opened ? '查看作业与学习任务' : '查看课件、文档和视频';
    entryIcon.innerHTML = opened ? '<path d="m8 3-5 5 5 5M3 8h10"/>' : folderIcon;
    get('resourceEntryChevron').style.visibility = opened ? 'hidden' : '';
    get('resourceStatus').hidden = true;
    if (opened) { layoutDock(); movePill(); }
    syncPolling();
  }
  function update(next, restoreSelection = false) {
    const newBatch = next.batchId !== batchId;
    if (newBatch) {
      batchId = next.batchId;
      closedGroups.clear();
      treeSignature = undefined;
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
    input.resourceIds = ids;
    input.checked = ids.length > 0 && ids.every(id => selected.has(id));
    input.indeterminate = !input.checked && ids.some(id => selected.has(id));
    input.disabled = busy();
    input.addEventListener('change', () => {
      input.resourceIds.forEach(id => input.checked ? selected.add(id) : selected.delete(id));
      persistSelection();
    });
    return input;
  }
  const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
  const percent = item => `${Math.min(100, Math.floor((item.receivedBytes || 0) * 100 / item.totalBytes))}%`;
  const remaining = seconds => seconds < 60 ? `${seconds} 秒` : seconds < 3600 ? `${Math.ceil(seconds / 60)} 分钟` : `${Math.ceil(seconds / 3600)} 小时`;
  function fileRow(file, items) {
    if (rowViews.has(file.id)) return rowViews.get(file.id).row;
    const icon = element('span', 'ticon', types.find(([kind]) => kind === file.kind)[1]);
    icon.style.setProperty('--h', file.kind === 'video' ? '262' : '217');
    const info = element('span', 'resource-info');
    const name = element('span', 'name', file.name); name.title = file.name;
    const status = element('span', 'resource-result');
    const label = element('span', '');
    const progress = element('progress', ''); progress.setAttribute('aria-label', `${file.name} 下载进度`);
    const detail = element('span', '');
    const transfer = element('span', 'resource-transfer');
    const rate = element('span', 'resource-rate');
    detail.className = 'resource-metrics'; detail.append(transfer, rate);
    const failure = element('span', 'resource-error');
    status.append(label, progress, detail, failure);
    info.append(name, status);
    const row = globalThis.XiaoyaPanelItems.row({
      className: 'resource-row', buttonClass: 'resource-file',
      checkbox: checkbox([file.id], `选择 ${file.name}`, ''), content: [icon, info],
      url: globalThis.XiaoyaTaskData.taskUrl(file.courseId, null, file.id), onError: cause => error(cause.message)
    });
    rowViews.set(file.id, { row, status, label, progress, detail, transfer, rate, failure });
    return row;
  }
  function syncChildren(parent, nodes) {
    nodes.forEach((node, index) => { if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null); });
    while (parent.children.length > nodes.length) parent.lastElementChild.remove();
  }
  function group(list, depth, prefix, items) {
    const fragment = document.createDocumentFragment();
    const listKey = JSON.stringify(prefix);
    if (!rowLists.has(listKey)) rowLists.set(listKey, element('ul', 'rows'));
    const rows = rowLists.get(listKey);
    const rowNodes = [];
    const children = new Map();
    for (const file of list) {
      const name = file.chapters[depth];
      if (!name) rowNodes.push(fileRow(file, items));
      else {
        const id = file.chapterIds?.[depth] || name;
        if (!children.has(id)) children.set(id, []);
        children.get(id).push(file);
      }
    }
    syncChildren(rows, rowNodes);
    if (rowNodes.length) fragment.append(rows);
    for (const [id, descendants] of children) {
      const name = descendants[0].chapters[depth];
      const key = JSON.stringify([...prefix, id]);
      if (groupViews.has(key)) {
        const view = groupViews.get(key);
        view.check.resourceIds = descendants.map(file => file.id);
        view.button.querySelector('.cnt').textContent = `${descendants.length} 个`;
        syncChildren(view.inner, [...group(descendants, depth + 1, [...prefix, id], items).children]);
        fragment.append(view.card); continue;
      }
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
      const check = checkbox(descendants.map(file => file.id), `选择章节：${name}`, 'resource-group-check');
      head.append(check, button);
      const body = element('div', 'cbody');
      const inner = element('div', 'cbody-inner'); inner.append(group(descendants, depth + 1, [...prefix, id], items));
      body.append(inner); card.append(head, body); fragment.append(card);
      groupViews.set(key, { card, button, check, inner });
    }
    return fragment;
  }
  function render() {
    const files = visibleFiles();
    const sameSelection = state.items.length === selected.size && state.items.every(item => selected.has(item.id));
    const pendingSelection = !busy() && selected.size > 0 && !sameSelection;
    setText(get('resourceCourse'), state.courseName || '当前课程');
    const reason = state.phase === 'ready' ? '' : pendingSelection ? '已选择文件，点击“下载所选”开始下载。' : state.reason || '打开一门课程，即可扫描课件、文档和视频。';
    setText(get('resourceReason'), reason);
    get('resourceReason').hidden = !reason;
    setText(get('resourceCount'), `共 ${files.length} 项`);
    setText(get('resourceSelected'), `已选 ${selected.size} 个`);
    for (const button of filters.querySelectorAll('.chip')) button.setAttribute('aria-pressed', String(filter === button.dataset.kind));
    movePill();
    const signature = JSON.stringify(state.files.map(({ selected, ...file }) => file));
    const changed = signature !== treeSignature;
    if (changed) { rowViews.clear(); groupViews.clear(); rowLists.clear(); treeSignature = signature; }
    if (changed || renderedFilter !== filter || !files.length) {
      renderedFilter = filter;
      const list = get('resourceList');
      if (files.length) syncChildren(list, [...group(files, 0, [], new Map()).children]);
      else {
        const empty = element('div', 'empty');
        empty.append(element('strong', '', state.phase === 'empty' ? '从一门课程开始' : '没有对应的文件'), element('span', '', state.phase === 'empty' ? '打开课程后，点击“扫描当前课程”。' : '可以切换文件类型，或重新扫描当前课程。'));
        syncChildren(list, [empty]);
      }
      list.classList.add('animate');
      [...list.children].forEach((node, index) => node.style.setProperty('--i', index));
    }
    for (const [key, view] of groupViews) {
      view.card.classList.toggle('closed', closedGroups.has(key));
      view.button.setAttribute('aria-expanded', String(!closedGroups.has(key)));
    }
    for (const input of get('resourceList').querySelectorAll('.resource-check')) {
      const ids = input.resourceIds;
      input.checked = ids.length > 0 && ids.every(id => selected.has(id));
      input.indeterminate = !input.checked && ids.some(id => selected.has(id)); input.disabled = busy();
    }
    const items = new Map(state.items.map(item => [item.id, item]));
    for (const [id, view] of rowViews) {
      const item = items.get(id);
      view.status.className = `resource-result ${item?.status || ''}`;
      setText(view.label, (item ? labels[item.status] : '尚未下载') + (item?.preview ? ' · 预览版 PDF' : ''));
      view.progress.hidden = view.detail.hidden = item?.status !== 'downloading';
      if (item?.status === 'downloading') {
        if (item.totalBytes > 0) { view.progress.max = item.totalBytes; view.progress.value = item.receivedBytes || 0; }
        else view.progress.removeAttribute('value');
        setText(view.transfer, item.totalBytes > 0 ? `${percent(item)} · ${size(item.receivedBytes || 0)} / ${size(item.totalBytes)}` : '正在接收文件…');
        setText(view.rate, (item.bytesPerSecond > 0 ? `${size(item.bytesPerSecond)}/s` : '正在计算速度…')
          + (item.remainingSeconds != null ? ` · 剩余 ${remaining(item.remainingSeconds)}` : ''));
        view.transfer.title = view.transfer.textContent; view.rate.title = view.rate.textContent;
      }
      setText(view.failure, item?.error || ''); view.failure.hidden = !item?.error;
    }
    const checked = files.filter(file => selected.has(file.id)).length;
    get('resourceSelectAll').setAttribute('aria-checked', !checked ? 'false' : checked === files.length ? 'true' : 'mixed');
    get('resourceSelectAll').disabled = busy() || !files.length;
    const anyOpen = !!get('resourceList').querySelector('.chead[aria-expanded="true"]');
    get('resourceFold').textContent = anyOpen ? '全部收起' : '全部展开';
    get('resourceFold').hidden = !get('resourceList').querySelector('.chead');
    const failed = state.items.filter(item => item.status === 'failed').length;
    const complete = state.items.filter(item => item.status === 'complete').length;
    const showBatch = state.items.length && (busy() || sameSelection);
    setText(summaryCount, pendingSelection ? `待下载 ${selected.size} 个` : showBatch ? `已下载 ${complete} / ${state.items.length} 个，失败 ${failed} 个` : `已发现 ${state.files.length} 个文件`);
    let detail = pendingSelection ? '点击“下载所选”开始下载' : '';
    if (showBatch) {
      const total = state.items.reduce((sum, item) => sum + (item.totalBytes || item.expectedBytes || 0), 0);
      const received = state.items.reduce((sum, item) => sum + (item.status === 'complete' ? item.totalBytes || item.expectedBytes || 0 : item.receivedBytes || 0), 0);
      const unknown = state.items.some(item => !(item.totalBytes || item.expectedBytes));
      detail = `${size(received)}${total ? ` / ${size(total)}${unknown ? '（已知大小）' : ` · ${percent({ receivedBytes: received, totalBytes: total })}`}` : ''}`;
    }
    setText(summaryDetail, detail); summaryDetail.title = detail;
    get('resourceScan').disabled = busy() || loading; get('resourceScan').textContent = state.phase === 'scanning' ? '正在扫描…' : '扫描当前课程';
    get('resourceStart').disabled = busy() || !selected.size;
    const allSaved = selected.size > 0 && [...selected].every(id => items.get(id)?.status === 'complete');
    setText(get('resourceStart'), allSaved ? '重新下载所选' : '下载所选');
    get('resourceStart').title = '下载全部所选文件（含已下载项），已有文件保留，同名文件自动另存副本。';
    get('resourceStart').hidden = busy(); get('resourceStop').hidden = !busy();
    get('resourceClear').disabled = busy() || !selected.size;
    get('resourceResume').hidden = busy() || !state.items.some(item => item.status !== 'complete');
    get('resourceRetry').hidden = busy() || !failed;
    if (opened) layoutDock();
    syncPolling();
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
