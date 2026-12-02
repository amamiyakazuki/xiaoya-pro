// 顶栏“课程工具”：一个图标进入课程资源／作业导出，标题下方切换；工具页里刷新按钮改为重新扫描当前课程。
(() => {
  'use strict';
  const button = document.getElementById('toolsBtn');
  const refresh = document.getElementById('refresh');
  const tabs = document.getElementById('toolSwitch');
  const tools = { resource: globalThis.XiaoyaResourcePanel, homework: globalThis.XiaoyaHomeworkPanel };
  const toolIcon = button.innerHTML;
  const closeIcon = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg>';
  const remembered = () => { try { return globalThis.localStorage?.getItem('xiaoyaTool'); } catch { return null; } };
  let last = remembered() === 'homework' ? 'homework' : 'resource';
  let refreshTitle = refresh.title;
  const current = () => Object.keys(tools).find(name => tools[name].isOpen()) || null;

  function sync() {
    const open = current();
    const label = open ? '返回任务列表' : '课程工具';
    button.setAttribute('aria-expanded', String(Boolean(open)));
    button.title = label; button.setAttribute('aria-label', label);
    const icon = open ? closeIcon : toolIcon;
    if (button.innerHTML !== icon) button.innerHTML = icon;
    for (const tab of tabs.querySelectorAll('[data-tool]')) tab.setAttribute('aria-selected', String(tab.dataset.tool === open));
    if (open) {
      if (refresh.title !== '重新扫描当前课程') refreshTitle = refresh.title;
      refresh.title = '重新扫描当前课程'; refresh.setAttribute('aria-label', '重新扫描当前课程');
    } else if (refresh.title === '重新扫描当前课程') {
      refresh.title = refreshTitle; refresh.setAttribute('aria-label', '刷新任务');
    }
    refresh.classList.toggle('tool-scanning', Boolean(open && tools[open].scanning()));
    if (open && open !== last) {
      last = open;
      try { globalThis.localStorage?.setItem('xiaoyaTool', open); } catch { /* 记不住上次的工具也不影响使用。 */ }
    }
  }
  async function show(name) {
    const open = current();
    if (open === name) return;
    if (open) tools[open].close();
    sync();
    if (name) await tools[name].open();
    sync();
  }
  button.addEventListener('click', () => { void show(current() ? null : last); });
  tabs.addEventListener('click', event => { const tab = event.target.closest('[data-tool]'); if (tab) void show(tab.dataset.tool); });
  // 工具页里点刷新只重新扫描当前课程；sidepanel.js 此时不刷新任务。
  refresh.addEventListener('click', () => { const open = current(); if (open) void tools[open].rescan(); });
  const follow = () => { const open = current(); if (open) void tools[open].autoScan(); };
  chrome.tabs.onActivated?.addListener(follow);
  chrome.tabs.onUpdated?.addListener((tabId, info, tab) => { if (info.status === 'complete' && tab.active) follow(); });
  globalThis.XiaoyaTools = { sync, show, current };
  sync();
})();
