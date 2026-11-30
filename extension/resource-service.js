(function (root) {
  'use strict';
  function createService({ chrome, assertIdle }) {
    let pdfDocument;
    let ready;
    const manager = root.XiaoyaDownloadWorker.createManager({
      chrome, R: root.XiaoyaResources, now: () => Date.now(), uuid: () => crypto.randomUUID(),
      tab: id => chrome.tabs.get(id), assertIdle,
      async platform(action, tabId, courseId, resource) {
        let timeout;
        try {
          const belongsToCourse = tab => {
            try {
              const url = new URL(tab?.url);
              return url.origin === 'https://whut.ai-augmented.com' && new RegExp(`^/app/jx-web/mycourse/${courseId}/resource(?:/|$)`).test(url.pathname);
            } catch { return false; }
          };
          let courseTab = await chrome.tabs.get(tabId).catch(() => null);
          if (!belongsToCourse(courseTab)) {
            const candidates = await chrome.tabs.query({ url: `https://whut.ai-augmented.com/app/jx-web/mycourse/${courseId}/resource*` });
            courseTab = candidates.filter(belongsToCourse).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
          }
          if (!courseTab) return { ok: false, code: 'CONTEXT', error: '请在小雅打开所选课程的课程内容页，再点击继续未完成项。' };
          const results = await Promise.race([
            chrome.scripting.executeScript({ target: { tabId: courseTab.id }, world: 'MAIN', func: root.xiaoyaPlatformRequest, args: [action, courseId, resource || null] }),
            new Promise((_, reject) => { timeout = setTimeout(() => reject(Object.assign(Error('平台资源请求超时，请稍后重试。'), { code: 'NETWORK' })), 45000); })
          ]);
          return results[0]?.result || { ok: false, code: 'SOURCE', error: '课程页面未返回资源，请刷新小雅页面。' };
        } finally { clearTimeout(timeout); }
      },
      probe: root.XiaoyaDownloadWorker.probeFile,
      async createPdf(images, pageCount, key) {
        if (!pdfDocument) pdfDocument = (async () => {
          const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL('resource-offscreen.html')] });
          if (!contexts.length) await chrome.offscreen.createDocument({ url: 'resource-offscreen.html', reasons: ['BLOBS'], justification: '在本机将课程预览图片按页序合成 PDF，并提供下载所需的 Blob 地址。' });
        })().finally(() => { pdfDocument = null; });
        await pdfDocument;
        const result = await chrome.runtime.sendMessage({ type: 'resource-pdf-build', images, pageCount, key });
        if (!result?.ok) throw Error(result?.error || '预览 PDF 生成失败。');
        return result;
      },
      async releasePdf(key) { if (key) await chrome.runtime.sendMessage({ type: 'resource-pdf-release', key }).catch(() => {}); },
      wake(when) {
        if (when && when > Date.now()) chrome.alarms.create('xiaoya-download-retry', { when });
        else void ready.then(() => manager.tick()).catch(() => {});
      }
    });
    ready = (async () => {
      const stored = await chrome.storage.session.get('xiaoyaDownloadsAlive');
      await manager.recover(!stored.xiaoyaDownloadsAlive);
      await chrome.storage.session.set({ xiaoyaDownloadsAlive: true });
    })();
    ready.catch(() => {});
    chrome.downloads.onChanged.addListener(() => { void ready.then(() => manager.tick()).catch(() => {}); });
    const panel = sender => sender.id === chrome.runtime.id && !sender.tab && [chrome.runtime.getURL('sidepanel.html'), chrome.runtime.getURL('downloads.html')].includes(sender.url?.split('?')[0]);
    return {
      async isActive() { await ready; return manager.isActive(); },
      async tick() { await ready; return manager.tick(); },
      async handle(message, sender) {
        if (!panel(sender)) throw Error('资源操作只能从 Pro 侧栏或资源管理页面发起。');
        await ready;
        if (message.type === 'resource-open') {
          await assertIdle();
          const url = chrome.runtime.getURL(`downloads.html?tabId=${encodeURIComponent(message.tabId)}`);
          const existing = await chrome.tabs.query({ url: chrome.runtime.getURL('downloads.html') + '*' });
          if (existing.length) await chrome.tabs.update(existing[0].id, { url, active: true });
          else await chrome.tabs.create({ url, active: true });
          return { ok: true };
        }
        return manager.command(message);
      }
    };
  }
  root.XiaoyaResourceService = { createService };
})(globalThis);
