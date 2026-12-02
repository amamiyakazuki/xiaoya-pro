(function (root) {
  'use strict';
  const KEY = 'xiaoyaHomeworkExport';
  const ORIGIN = 'https://whut.ai-augmented.com';
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  function matchesTask(url, task) {
    if (!root.XiaoyaAnswerBatch.matches(url, task)) return false;
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return parts[2] !== 'course_paper' || parts[6] === String(task.taskId);
  }
  function orderedTasks(rows, tasks, courseId) {
    if (!Array.isArray(rows)) throw Error('课程目录读取失败。');
    const nodes = new Map();
    for (const row of rows) { if (typeof row.id !== 'string' || nodes.has(row.id)) throw Error('课程目录身份重复或不完整。'); nodes.set(row.id, row); }
    function path(row) {
      const ancestors = [], seen = new Set([row.id]);
      let parent = row.parent_id;
      while (parent && parent !== '0' && parent !== '1') {
        if (seen.has(parent)) throw Error('课程目录存在循环。'); seen.add(parent);
        const node = nodes.get(parent); if (!node) throw Error('课程目录不完整。');
        if (node.name && node.name !== 'root') ancestors.unshift(node.name); parent = node.parent_id;
      }
      return ancestors;
    }
    // The platform's resource tree is returned in course order. Keep its ordering,
    // including repeated names; join only by node ID plus the exact task ID.
    const result = [];
    for (const row of rows) {
      const matched = tasks.filter(task => task.typeCode === 2 && task.courseId === courseId && String(task.nodeId) === row.id && (row.task_id == null || String(task.taskId) === String(row.task_id)));
      if (matched.length > 1) throw Error('同一课程节点对应多份作业，无法确认身份。');
      if (!matched.length || row.del === 2) continue;
      const task = matched[0];
      if (!/^\d+$/.test(String(task.taskId)) || !/^\d+$/.test(String(task.nodeId))) throw Error('作业任务标识缺失。');
      result.push({ ...task, taskId: String(task.taskId), nodeId: String(task.nodeId), chapters: path(row), name: row.name || task.name });
    }
    if (tasks.filter(task => task.typeCode === 2 && task.courseId === courseId).some(task => !result.some(item => item.id === task.id))) throw Error('部分作业未能匹配课程目录，请刷新后重试。');
    return result;
  }
  function createService({ chrome, store, assertIdle, ensureOffscreen }) {
    const db = root.XiaoyaHomeworkDB.createDB();
    let ownedTab = null, childTabs = new Set(), entryPending = false, renderingKey, renderProgress;
    chrome.tabs.onCreated?.addListener(tab => { if (entryPending && tab.openerTabId === ownedTab) childTabs.add(tab.id); });
    const panel = sender => sender.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL('sidepanel.html');
    async function cleanup() {
      const ids = [...new Set([ownedTab, ...childTabs])].filter(Number.isInteger); ownedTab = null; childTabs.clear(); entryPending = false;
      await Promise.all(ids.map(id => chrome.tabs.remove(id).catch(() => {})));
    }
    async function check(signal) { if (signal?.aborted) throw Error('已停止作业导出。'); }
    async function waitTab(id, signal) {
      for (let i = 0; i < 90; i++) {
        await check(signal); const tab = await chrome.tabs.get(id).catch(() => null);
        if (!tab) throw Error('作业读取页已关闭，请重试。');
        if (tab.status === 'complete' && !tab.pendingUrl) return tab;
        await pause(500);
      }
      throw Error('作业页面加载超时。');
    }
    // 扫描直接在用户已打开的课程内容页里执行，不另开标签页。
    async function courseTab(courseId, tabId) {
      const onCourse = tab => root.XiaoyaResources.courseOf(tab) === courseId;
      let tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId).catch(() => null) : null;
      if (!onCourse(tab)) tab = (await chrome.tabs.query({ url: `${ORIGIN}/app/jx-web/mycourse/${courseId}/resource*` })).filter(onCourse).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
      if (!tab) throw Error('请先在小雅打开这门课程的课程内容页。');
      return tab;
    }
    async function execute(id, func, args = []) {
      const result = await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [0] }, func, args });
      return result[0]?.result;
    }
    const manager = root.XiaoyaHomeworkWorker.createManager({
      storage: { get: async () => (await chrome.storage.local.get(KEY))[KEY], set: state => chrome.storage.local.set({ [KEY]: state }) }, db,
      now: () => Date.now(), uuid: () => crypto.randomUUID(), account: () => store.currentAccount(), idle: assertIdle,
      cancel: () => { void cleanup(); if (renderingKey) void chrome.runtime.sendMessage({ type: 'homework-render:release', key: renderingKey }).catch(() => {}); },
      release: cleanup,
      async scan(courseId, signal, tabId) {
        const snapshot = await store.loadCourse(courseId);
        if (snapshot.status !== 'ok' || snapshot.failures.length) throw Error('课程任务信息不完整，请刷新后重试。');
        const tasks = snapshot.tasks.filter(task => task.courseId === courseId && task.typeCode === 2);
        const tab = await courseTab(courseId, tabId);
        let result;
        for (let i = 0; i < 4; i++) {
          await check(signal);
          const injected = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: root.xiaoyaPlatformRequest, args: ['scan', courseId, null] }); result = injected[0]?.result;
          if (result?.ok) break; await pause(1000);
        }
        if (!result?.ok) throw Error(result?.error || '课程目录读取失败。');
        await check(signal);
        const courseName = result.courseName || tasks[0]?.courseName || '当前课程';
        return { courseName, tasks: orderedTasks(result.rows, tasks, courseId).map(task => ({ ...task, courseName })) };
      },
      async read(task, options, signal, progress = async () => {}) {
        await progress({ stage: 'opening' });
        // 同一批作业复用一个后台读取页，逐份跳转；整批结束、停止或出错时统一关闭。
        if (Number.isInteger(ownedTab) && await chrome.tabs.get(ownedTab).catch(() => null)) await chrome.tabs.update(ownedTab, { url: task.url });
        else { childTabs.clear(); ownedTab = (await chrome.tabs.create({ url: task.url, active: false })).id; }
        await waitTab(ownedTab, signal);
        let opened = false;
        for (let i = 0; i < 60; i++) {
          await check(signal);
          for (const childId of childTabs) {
            const child = await chrome.tabs.get(childId).catch(() => null);
            if (matchesTask(child?.url, task)) { const previous = ownedTab; ownedTab = childId; await chrome.tabs.remove(previous).catch(() => {}); childTabs.clear(); break; }
          }
          const current = await chrome.tabs.get(ownedTab).catch(() => null);
          if (!matchesTask(current?.url, task)) throw Error('读取页已离开所选作业。');
          const status = await execute(ownedTab, () => ({ hasQuestions: Boolean(document.querySelector('#question_content .question')), hasTotal: [...document.querySelectorAll('#survey_page .score_sub_title')].some(el => /^共\s*\d+\s*题/.test(el.textContent.trim())), expand: Boolean(document.querySelector('#survey_page .in_paper_content.separator [title="展开"]')), entry: Boolean(document.querySelector('.entry_task_btn')), begin: [...document.querySelectorAll('button')].some(el => /^(开始答题|开始考试|开始作答)$/.test(el.textContent.trim())), loading: Boolean(document.querySelector('.ant-spin-spinning')) }));
          if (status?.hasQuestions && status.hasTotal && !status.loading) break;
          if (status?.begin && !status.hasQuestions) throw Error('需先手动进入：页面要求开始答题，导出不会自动开始。');
          if (status?.expand && status.hasQuestions) await execute(ownedTab, () => { document.querySelector('#survey_page .in_paper_content.separator [title="展开"]')?.click(); });
          if (status?.entry && !status.hasQuestions && !opened) {
            if (!task.finished) throw Error('需先手动进入：题目尚不可查看，导出不会自动开始答题。');
            entryPending = true; opened = true;
            await execute(ownedTab, () => { const entry = document.querySelector('.entry_task_btn'); if (entry?.textContent.trim() === '点击进入任务>>>') entry.click(); });
          }
          if (status?.entry && opened) await execute(ownedTab, () => {
            for (const dialog of document.querySelectorAll('.ant-modal')) {
              if (dialog.textContent.includes('窗口被浏览器拦截') && dialog.textContent.includes('当前页直接跳转')) {
                const buttons = [...dialog.querySelectorAll('button')].filter(button => button.textContent.trim() === '在当前页面跳转');
                if (buttons.length === 1) buttons[0].click();
              }
            }
          });
          if (i === 59) throw Error('题目或卷面总题数未完整加载，请手动打开作业后重试。');
          await pause(500);
        }
        entryPending = false;
        await check(signal);
        await chrome.scripting.executeScript({ target: { tabId: ownedTab }, files: ['vendor/html2canvas.min.js', 'homework-page.js', 'homework-assets.js'] });
        // Only platform answer/analysis display controls are expanded; never AI,
        // start, submit, note, or answer-writing controls.
        await execute(ownedTab, settings => {
          for (const item of document.querySelectorAll('#question_content .ext_question_operate .item:not(.active)')) {
            const label = item.textContent.trim(); if (settings.answer && label === '展示答案' || settings.analysis && label === '展示答案解析') item.click();
          }
        }, [options]);
        const pages = []; let previousKey = '';
        for (let page = 0; page < 200; page++) {
          await progress({ stage: 'reading' });
          let result;
          for (let i = 0; i < 8; i++) {
            await check(signal);
            const current = await chrome.tabs.get(ownedTab).catch(() => null);
            if (!matchesTask(current?.url, task)) throw Error('分页读取页已离开所选作业。');
            result = await execute(ownedTab, async args => {
              try {
                for (const item of document.querySelectorAll('#question_content .ext_question_operate .item:not(.active)')) {
                  const label = item.textContent.trim(); if (args.options.answer && label === '展示答案' || args.options.analysis && label === '展示答案解析') item.click();
                }
                return { ok: true, paper: await globalThis.XiaoyaHomeworkPage.read(document, { task: args.task, options: args.options, pageMode: true, asset: globalThis.XiaoyaHomeworkAssets.create(document) }) };
              } catch (error) { return { ok: false, error: error.message }; }
            }, [{ task, options }]);
            const key = result?.paper?.questions.map(q => q.id).join(',');
            if (result?.ok && (page === 0 || key !== previousKey)) { previousKey = key; break; }
            if (i === 7 || !result?.ok && !/尚未展开|加载|总题数/.test(result?.error || '')) throw Error(result?.error || '分页未加载新题目，未导出不完整作业。');
            await pause(750);
          }
          pages.push(result.paper);
          await progress({ stage: 'reading', current: pages.reduce((n, paper) => n + paper.questions.length, 0), total: result.paper.questionCount });
          if (!result.paper.hasNext) break;
          if (page === 199) throw Error('作业分页数量过多，无法完整导出。');
          const advanced = await execute(ownedTab, () => { const next = document.querySelector('#survey_page .ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"]) button:not([disabled])'); if (!next) return false; next.click(); return true; });
          if (!advanced) throw Error('无法进入作业下一页。');
        }
        await check(signal);
        return root.XiaoyaHomeworkPage.mergePages(pages);
      },
      async generate(token, signal, progress = async () => {}) {
        await ensureOffscreen(); await check(signal);
        renderingKey = token.key;
        renderProgress = { key: token.key, renderId: token.renderId, report: progress };
        try {
          const response = await chrome.runtime.sendMessage({ type: 'homework-render:build', key: token.key, renderId: token.renderId, options: token.options });
          if (!response?.ok) throw Error(response?.error || '作业文档生成失败。');
          if (typeof response.title !== 'string' || !response.title.trim()) throw Error('导出资料标题缺失，请重新生成文件。');
          const downloads = [];
          const receiptKey = token.receiptKey || token.key + ':downloads';
          const receipts = (await db.get(receiptKey)) || {};
          for (const file of response.files) {
            await progress({ stage: 'downloading', format: file.format });
            await check(signal);
            if (token.account && token.account !== await store.currentAccount()) throw Error('当前账号与导出批次不一致，已停止下载。');
            const name = root.XiaoyaResources.safeSegment(token.courseName);
            const filename = `小雅课程/${name}/作业导出/${root.XiaoyaResources.safeSegment(response.title)}－${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())}.${file.format}`;
            let receipt = receipts[file.format], id = receipt?.downloadId;
            if (receipt?.dispatching && !Number.isInteger(id)) throw Error('上次文件下载的派发结果不明，请核对浏览器下载记录；确认后重新读取作业再导出，避免重复下载。');
            if (Number.isInteger(id)) {
              const [prior] = await chrome.downloads.search({ id });
              if (prior?.state === 'complete' && prior.exists !== false) { downloads.push({ format: file.format, downloadId: id }); continue; }
              if (prior?.state !== 'in_progress') id = null;
            }
            if (!Number.isInteger(id)) {
              receipt = receipts[file.format] = { filename, dispatching: true }; await db.put(receiptKey, receipts);
              id = await chrome.downloads.download({ url: file.url, filename, conflictAction: 'uniquify', saveAs: false });
              receipt.downloadId = id; receipt.dispatching = false; await db.put(receiptKey, receipts);
            }
            for (let i = 0; i < 240; i++) {
              if (signal.aborted) { await chrome.downloads.cancel(id).catch(() => {}); throw Error('已停止下载。'); }
              const [info] = await chrome.downloads.search({ id });
              if (!info || info.state === 'interrupted') throw Error(`文件下载失败${info?.error ? `：${info.error}` : ''}。`);
              if (info.state === 'complete') { downloads.push({ format: file.format, downloadId: id }); break; }
              await progress({ stage: 'downloading', format: file.format, current: info.bytesReceived, total: info.totalBytes });
              if (i === 239) { await chrome.downloads.cancel(id).catch(() => {}); throw Error('文件下载未完成，请查看浏览器下载记录。'); }
              await pause(500);
            }
          }
          return downloads;
        } finally { renderingKey = null; renderProgress = null; await chrome.runtime.sendMessage({ type: 'homework-render:release', key: token.key }).catch(() => {}); }
      }
    });
    const ready = manager.recover(); ready.catch(() => {});
    return { isActive: () => manager.isActive(), expire: () => ready.then(() => manager.expire()),
      async progress(message, sender) {
        if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL('resource-offscreen.html')) return;
        if (!renderProgress || message.key !== renderProgress.key || message.renderId !== renderProgress.renderId || !['loading', 'composing', 'rendering'].includes(message.progress?.stage)) return;
        await renderProgress.report(message.progress);
      },
      async handle(message, sender) {
        if (!panel(sender)) throw Error('作业导出只能从 Pro 侧栏发起。'); await ready;
        const action = message.type.slice('homework-export:'.length);
        let state;
        if (action === 'get') state = await manager.get();
        else if (action === 'scan') {
          const tab = await chrome.tabs.get(message.tabId).catch(() => null);
          const url = new URL(tab?.url || 'about:blank');
          const route = url.pathname.match(/^\/app\/jx-web\/mycourse\/(\d+)\/resource(?:\/|$)/);
          if (url.origin !== ORIGIN || !route) throw Error('请先在小雅打开要导出作业的课程页面。');
          state = await manager.scan(route[1], tab.id);
        }
        else if (action === 'start') state = await manager.start(message.ids, message.options);
        else if (action === 'download') state = await manager.download(message.ids, message.options);
        else if (action === 'resume' || action === 'retry') state = await manager.resume(action === 'retry');
        else if (action === 'stop') state = await manager.stop();
        else if (action === 'generate') state = await manager.generate(message.options, message.allowPartial);
        else if (action === 'clear') state = await manager.clear();
        else throw Error('未知作业导出操作。');
        return { ok: true, state };
      }
    };
  }
  root.XiaoyaHomeworkService = { createService, orderedTasks, matchesTask };
  if (typeof module !== 'undefined') module.exports = root.XiaoyaHomeworkService;
})(globalThis);
