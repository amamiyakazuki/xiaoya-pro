(() => {
  'use strict';
  const $ = id => document.getElementById('homework' + id);
  const view = $('ExportView'), panel = document.querySelector('.panel'), entry = $('ExportOpen'), selected = new Set();
  const exportIcon = $('EntryIcon').innerHTML;
  let state = { phase: 'empty', tasks: [], items: [] }, timer, polling = false, busy = false, batchId, opened = false, restoredOptionsBatch;
  function layoutDock() { $('Scroller').style.paddingBottom = `${$('Dock').offsetHeight + 20}px`; }
  new ResizeObserver(layoutDock).observe($('Dock'));
  function setOpen(value) {
    opened = value; view.hidden = !opened;
    panel.classList.toggle('homework-mode', opened); $('Dock').classList.toggle('on', opened);
    entry.setAttribute('aria-expanded', String(opened));
    $('EntryLabel').textContent = opened ? '返回任务列表' : '作业导出';
    $('EntryHint').textContent = opened ? '查看作业与学习任务' : '导出线上作业';
    $('EntryIcon').innerHTML = opened ? '<path d="m8 3-5 5 5 5M3 8h10"/>' : exportIcon;
    if (opened) layoutDock(); else clearInterval(timer);
  }
  const active = () => ['scanning', 'reading', 'generating'].includes(state.phase);
  const settings = () => ({ answer: Boolean($('Answer').checked), analysis: Boolean($('Analysis').checked), mine: Boolean($('Mine').checked), layout: $('Layout').value, format: $('Format').value });
  function element(tag, text) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; return node; }
  function update(next) {
    if (batchId !== next.batchId) { selected.clear(); batchId = next.batchId; for (const item of next.items || []) selected.add(item.id); }
    state = next;
    render();
  }
  function render() {
    const list = $('List'); list.replaceChildren();
    for (const task of state.tasks || []) {
      const input = element('input'); input.type = 'checkbox'; input.className = 'resource-check'; input.checked = selected.has(task.id); input.disabled = active(); input.setAttribute('aria-label', task.name);
      input.addEventListener('change', () => { if (input.checked) selected.add(task.id); else selected.delete(task.id); render(); });
      const icon = element('span'); icon.className = 'ticon'; icon.style.setProperty('--h', '217');
      icon.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 13l.7-3L10.5 3.2a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L6 12.3z"/></svg>';
      const info = element('span'); info.className = 'homework-task-info';
      const meta = element('small', (task.chapters || []).join(' / ') || '课程作业');
      const status = element('span', task.finished ? '已提交' : task.end && task.end <= Date.now() ? '已截止' : '未提交'); status.className = `homework-task-status ${task.finished ? 'complete' : 'pending'}`;
      info.append(element('strong', task.name), meta);
      list.append(globalThis.XiaoyaPanelItems.row({ tag: 'div', className: 'homework-task', checkbox: input, content: [icon, info, status], url: task.url,
        onError: error => { $('Error').textContent = error.message; $('Error').hidden = false; } }));
    }
    $('Count').textContent = `已选 ${selected.size} / ${(state.tasks || []).length} 份`;
    $('Selected').textContent = `已选 ${selected.size} 份`;
    $('Empty').hidden = Boolean(state.tasks?.length);
    const emptyCourse = state.phase === 'listed' && state.courseId;
    $('EmptyTitle').textContent = emptyCourse ? '这门课程暂无作业' : '先在小雅打开一门课程';
    $('EmptyHint').textContent = emptyCourse ? '可以在小雅切换课程后重新扫描' : '扫描当前课程，勾选需要复习的作业';
    $('Course').textContent = state.courseName || '当前课程';
    $('All').checked = Boolean(state.tasks?.length && selected.size === state.tasks.length); $('All').indeterminate = selected.size > 0 && selected.size < (state.tasks || []).length; $('All').disabled = active() || !state.tasks?.length;
    $('Scan').disabled = active() || busy;
    $('Scan').textContent = state.phase === 'scanning' ? '正在扫描…' : '扫描当前课程';
    $('Read').disabled = active() || busy || !selected.size; $('Read').hidden = active();
    $('Options').disabled = active() || busy;
    const included = [['answer', '答案'], ['analysis', '解析'], ['mine', '我的作答']].filter(([key]) => settings()[key]).map(([, label]) => label);
    $('SettingsSummary').textContent = `${{ pdf: 'PDF', docx: 'Word', both: 'PDF + Word' }[$('Format').value]} · ${included.length ? '含' + included.join('、') : '仅题目与选项'}`;
    $('Layout').disabled = !($('Answer').checked || $('Analysis').checked || $('Mine').checked) || active() || busy;
    $('Stop').hidden = !active(); $('Clear').disabled = active() || busy || state.phase === 'empty';
    const complete = (state.items || []).filter(item => item.status === 'complete');
    const incomplete = (state.items || []).filter(item => item.status !== 'complete');
    $('Retry').hidden = active() || !state.items?.some(item => item.status === 'failed'); $('Retry').disabled = busy;
    $('Resume').hidden = active() || state.phase !== 'paused' || !incomplete.length; $('Resume').disabled = busy;
    $('Generate').hidden = active() || !complete.length || incomplete.length > 0; $('Generate').disabled = busy;
    $('Partial').hidden = active() || !complete.length || !incomplete.length; $('Partial').disabled = busy;
    $('Status').textContent = state.phase === 'listed' ? '' : `${state.reason || '在小雅打开一门课程，点击“扫描当前课程”。'}${state.items?.length ? `\n已完整读取 ${complete.length} 份，共 ${complete.reduce((n, item) => n + (item.questionCount || 0), 0)} 题；失败或未完成 ${incomplete.length} 份。` : ''}`;
    $('Status').hidden = !$('Status').textContent;
    $('Results').replaceChildren();
    const labels = { waiting: '等待', reading: '读取中', complete: '已完整读取', failed: '失败' };
    for (const item of state.items || []) $('Results').append(element('li', `${item.name}：${labels[item.status] || item.status}${item.questionCount ? `，${item.questionCount} 题` : ''}${item.error ? `；${item.error}` : ''}${item.missingSummary ? `；${item.missingSummary}` : ''}`));
    if (opened) layoutDock();
  }
  async function request(action, extra = {}) {
    const result = await chrome.runtime.sendMessage({ type: 'homework-export:' + action, ...extra });
    if (!result?.ok) throw Error(result?.error || '作业导出后台未响应。');
    if (result.state) update(result.state); return result;
  }
  async function command(action, extra) {
    busy = true; $('Error').hidden = true; render();
    try {
      if (action === 'scan') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw Error('请先在小雅打开要导出作业的课程页面。');
        extra = { tabId: tab.id };
      }
      return await request(action, extra);
    }
    catch (error) { $('Error').textContent = error.message; $('Error').hidden = false; }
    finally { busy = false; render(); }
  }
  async function poll() {
    if (!opened || polling) return; polling = true;
    try { await request('get'); } catch (error) { $('Error').textContent = error.message; $('Error').hidden = false; } finally { polling = false; }
  }
  entry.addEventListener('click', async () => {
    if (opened) { setOpen(false); return; }
    setOpen(true);
    const result = await command('get');
    if (result) {
      if (state.options && restoredOptionsBatch !== state.batchId) { for (const key of ['answer', 'analysis', 'mine']) $(key[0].toUpperCase() + key.slice(1)).checked = state.options[key]; $('Format').value = state.options.format; $('Layout').value = state.options.layout; restoredOptionsBatch = state.batchId; }
      render();
    }
    clearInterval(timer); if (opened) timer = setInterval(poll, 2000);
  });
  $('Scan').addEventListener('click', () => { void command('scan'); });
  $('Read').addEventListener('click', () => { restoredOptionsBatch = state.batchId; void command('start', { ids: [...selected], options: settings() }); });
  $('Stop').addEventListener('click', () => { void command('stop'); });
  $('Resume').addEventListener('click', () => { void command('resume'); });
  $('Retry').addEventListener('click', () => { void command('retry'); });
  $('Clear').addEventListener('click', () => { selected.clear(); void command('clear'); });
  $('Generate').addEventListener('click', () => { void command('generate', { options: settings(), allowPartial: false }); });
  $('Partial').addEventListener('click', () => { void command('generate', { options: settings(), allowPartial: true }); });
  $('All').addEventListener('change', () => { for (const task of state.tasks) { if ($('All').checked) selected.add(task.id); else selected.delete(task.id); } render(); });
  for (const key of ['Answer', 'Analysis', 'Mine', 'Format', 'Layout']) $(key).addEventListener('change', render);
})();
