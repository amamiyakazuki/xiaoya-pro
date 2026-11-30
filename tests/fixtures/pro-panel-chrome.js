// Local UI fixture only. No course, AI or browser extension API requests.
(() => {
  const snapshot = { status: 'ok', account: 'fixture', failures: [], fetchedAt: Date.now(), tasks: [
    { id: '1:1', courseId: '1', courseName: '编译原理', nodeId: '1', resourceId: 'r1', name: '第 1 章 概论', type: '视频课件', typeCode: 1, finished: false, start: Date.now() - 86400000, end: Date.now() + 2 * 86400000 },
    { id: '1:2', courseId: '1', courseName: '编译原理', nodeId: '2', name: '词法分析练习', type: '作业', typeCode: 2, finished: false, start: Date.now() - 86400000, end: Date.now() + 5 * 86400000 }
  ] };
  window.XiaoyaTaskData.createTaskStore = () => ({ peek: async () => snapshot, load: async () => snapshot, getPins: async () => [], setPins: async () => {} });
  const resources = window.chrome;
  const storage = { async get() { return {}; }, async set() {} };
  window.chrome = {
    runtime: { onMessage: { addListener() {} }, async sendMessage(message) {
      if (message.type.startsWith('resource-')) return resources.runtime.sendMessage(message);
      if (message.type === 'auto:get') return { ok: true, batch: null };
      if (message.type === 'ai:get') return { ok: true, config: { address: '', model: '', hasKey: false, visionOk: true } };
      return { ok: false, error: '模拟页面仅验证资源入口，其他操作请在真实扩展中使用。' };
    } },
    storage: { local: storage, session: storage, onChanged: resources.storage.onChanged },
    tabs: { query: async () => [{ id: 1 }], async create({ url }) { window.open(url, '_blank', 'noopener'); }, onUpdated: { addListener() {} } }
  };
  const banner = document.createElement('p'); banner.textContent = 'Pro 界面测试 · 模拟课程，不会下载真实文件';
  banner.style.cssText = 'margin:0;padding:8px 12px;color:#826423;background:#fff4d9;font-size:12px;text-align:center';
  document.body.prepend(banner);
})();
