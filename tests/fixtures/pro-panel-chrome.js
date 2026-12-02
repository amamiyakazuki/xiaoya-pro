// Local UI fixture only. No course, AI or browser extension API requests.
(() => {
  const snapshot = { status: 'ok', account: 'fixture', failures: [], fetchedAt: Date.now(), tasks: [
    { id: '1:1', courseId: '1', courseName: '编译原理', nodeId: '1', resourceId: 'r1', name: '第 1 章 概论', type: '视频课件', typeCode: 1, finished: false, start: Date.now() - 86400000, end: Date.now() + 2 * 86400000 },
    { id: '1:2', courseId: '1', courseName: '编译原理', nodeId: '2', name: '词法分析练习', type: '作业', typeCode: 2, finished: false, start: Date.now() - 86400000, end: Date.now() + 5 * 86400000 }
  ] };
  window.XiaoyaTaskData.createTaskStore = () => ({ peek: async () => snapshot, load: async () => snapshot, getPins: async () => [], setPins: async () => {} });
  const resources = window.chrome;
  const storage = { async get() { return {}; }, async set() {} };
  let homework = { phase: 'empty', tasks: [], items: [] };
  let exportStarted;
  const homeworkTasks = ['第2章 课后作业', '第3章 课后作业', '第4章 课后作业', '第五章课后作业', '第六章课后作业'].map((name, index) => ({ id: `1:${index + 10}`, courseId: '1', url: XiaoyaTaskData.taskUrl('1', null, String(index + 10)), name, chapters: [`第${index + 2}章`], finished: index !== 3, end: index === 3 ? Date.now() - 86400000 : null }));
  function exportPreview(message) {
    const action = message.type.slice('homework-export:'.length);
    if (action === 'scan') homework = { phase: 'listed', batchId: 'preview', courseId: '1', courseName: '编译原理', tasks: homeworkTasks, items: [], reason: '发现 5 份作业，请勾选。' };
    if (action === 'download') { exportStarted = Date.now(); homework = { ...homework, phase: 'reading', progress: { stage: 'opening' }, options: message.options, reason: '正在读取模拟作业', items: homeworkTasks.filter(task => message.ids.includes(task.id)).map(task => ({ id: task.id, name: task.name, status: 'reading' })) }; }
    if (action === 'get' && exportStarted && ['reading', 'generating'].includes(homework.phase)) {
      const elapsed = Date.now() - exportStarted;
      if (elapsed > 20000) homework = { ...homework, phase: 'done', reason: '模拟下载结束；不会下载真实文件。' };
      else if (elapsed > 12000) homework = { ...homework, phase: 'generating', progress: { stage: 'downloading', current: Math.min(99, Math.floor((elapsed - 12000) / 80)), total: 100 } };
      else if (elapsed > 6000) homework = { ...homework, phase: 'generating', progress: { stage: 'rendering' }, items: homework.items.map(item => ({ ...item, status: 'complete', questionCount: 6 })) };
    }
    if (action === 'generate') homework = { ...homework, phase: 'done', reason: '模拟生成结束；不会下载真实文件。' };
    if (action === 'stop') homework = { ...homework, phase: 'paused' };
    if (action === 'clear') homework = { phase: 'empty', tasks: [], items: [] };
    return { ok: true, state: structuredClone(homework) };
  }
  window.chrome = {
    runtime: { onMessage: { addListener() {} }, async sendMessage(message) {
      if (message.type.startsWith('resource-')) return resources.runtime.sendMessage(message);
      if (message.type.startsWith('homework-export:')) return exportPreview(message);
      if (message.type === 'auto:get') return { ok: true, batch: null };
      if (message.type === 'ai:get') return { ok: true, config: { address: '', model: '', hasKey: false, visionOk: true } };
      return { ok: false, error: '模拟页面仅验证资源入口，其他操作请在真实扩展中使用。' };
    } },
    storage: { local: storage, session: storage, onChanged: resources.storage.onChanged },
    // 模拟当前标签页停在课程 1 的课程内容页，打开课程工具会自动扫描。
    tabs: { query: async () => [{ id: 1, url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/1/resource' }], async create({ url }) { window.open(url, '_blank', 'noopener'); }, onUpdated: { addListener() {} }, onActivated: { addListener() {} } }
  };
  const banner = document.createElement('p'); banner.textContent = 'Pro 界面测试 · 模拟课程，不会下载真实文件';
  banner.style.cssText = 'margin:0;padding:8px 12px;color:#826423;background:#fff4d9;font-size:12px;text-align:center';
  document.body.prepend(banner);
})();
