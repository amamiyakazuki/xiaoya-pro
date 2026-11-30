'use strict';
const mockStorage = {};
const mockChanges = [];
const mockDownloads = new Map();
let mockSequence = 0;
const mockChrome = {
  runtime: { id: 'local-ui-test', async sendMessage(message) { return mockManager.command(message); } },
  tabs: { async update() {} },
  storage: { onChanged: { addListener(fn) { mockChanges.push(fn); } }, local: {
    async get(key) { return { [key]: structuredClone(mockStorage[key]) }; },
    async set(values) { const previous = structuredClone(mockStorage.xiaoyaDownloads); Object.assign(mockStorage, structuredClone(values)); mockChanges.forEach(fn => fn({ xiaoyaDownloads: { oldValue: previous, newValue: structuredClone(mockStorage.xiaoyaDownloads) } }, 'local')); }
  } },
  downloads: {
    async download(request) {
      const id = ++mockSequence;
      const item = { id, filename: request.filename, state: 'in_progress', bytesReceived: 0, totalBytes: 1048576, fileSize: 1048576, mime: 'application/octet-stream', byExtensionId: 'local-ui-test' };
      mockDownloads.set(id, item);
      const timer = setInterval(() => { if (item.state !== 'in_progress') return clearInterval(timer); item.bytesReceived += 262144; if (item.bytesReceived >= item.totalBytes) { item.state = 'complete'; clearInterval(timer); } void mockManager.tick(); }, 300);
      return id;
    },
    async search(query) { return [...mockDownloads.values()].filter(item => !query.id || query.id === item.id); },
    async cancel(id) { Object.assign(mockDownloads.get(id), { state: 'interrupted', error: 'USER_CANCELED' }); }
  }
};
window.chrome = mockChrome;
const mockManager = XiaoyaDownloadWorker.createManager({
  chrome: mockChrome, R: XiaoyaResources, now: () => Date.now(), uuid: () => String(++mockSequence),
  async assertIdle() {}, async tab() { return { url: 'https://whut.ai-augmented.com/app/jx-web/mycourse/7056040204699702446/resource' }; },
  async platform(action) {
    if (action !== 'scan') return { ok: true, url: 'https://oss.ai-augmented.com/mock.ppt', size: 1048576 };
    return { ok: true, courseName: '编译原理', rows: [
      { id: '1', type: 1, name: 'root' },
      { id: '2', parent_id: '1', type: 1, name: '第1章 概论' },
      { id: '3', parent_id: '1', type: 1, name: '第2章 文法与语言' },
      { id: '4', parent_id: '2', type: 1, name: '教学课件' },
      { id: '7000000000000000001', parent_id: '4', type: 6, name: '1.1 编译程序及其作用.ppt', public: 2, download: 1 },
      { id: '7000000000000000002', parent_id: '4', type: 6, name: '1.2 编译程序的组成及各部分的任务.pptx', public: 2, download: 2 },
      { id: '7000000000000000003', parent_id: '3', type: 6, name: '文法和语言（汇总）.pdf', public: 2, download: 1 },
      { id: '7000000000000000004', parent_id: '3', type: 9, name: '语法分析过程.mp4', public: 2, download: 2 },
      { id: '7000000000000000005', parent_id: '3', type: 6, name: '复习提纲.docx', public: 2, download: 1 }
    ] };
  },
  async probe() { return { expectedBytes: 1048576 }; }, async releasePdf() {},
  wake(when) { setTimeout(() => void mockManager.tick(), Math.max(0, (when || Date.now()) - Date.now())); }
});
const mockBanner = document.createElement('p');
mockBanner.textContent = '界面测试：使用模拟课程数据，不会下载真实文件。';
mockBanner.style.cssText = 'margin:0;padding:6px 24px;background:#fff4d9;color:#826423;font-size:12px;text-align:center';
document.body.prepend(mockBanner);
