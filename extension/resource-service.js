(function (root) {
  'use strict';
  function createService({ chrome, assertIdle }) {
    let pdfDocument;
    let ready;
    async function ensureOffscreen() {
      if (!pdfDocument) pdfDocument = (async () => {
        const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL('resource-offscreen.html')] });
        if (!contexts.length) await chrome.offscreen.createDocument({ url: 'resource-offscreen.html', reasons: ['BLOBS'], justification: '在本机生成课程资料 PDF 和作业 PDF／Word，并管理临时下载文件。' });
      })().finally(() => { pdfDocument = null; });
      await pdfDocument;
    }
    const manager = root.XiaoyaDownloadWorker.createManager({
      chrome, R: root.XiaoyaResources, now: () => Date.now(), uuid: () => crypto.randomUUID(),
      debug: (event, values) => console.debug('[课程资源]', event, values),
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
        await ensureOffscreen();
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
    const panel = sender => sender.id === chrome.runtime.id && !sender.tab && sender.url?.split('?')[0] === chrome.runtime.getURL('sidepanel.html');
    return {
      ensureOffscreen,
      async isActive() { await ready; return manager.isActive(); },
      async tick() { await ready; return manager.tick(); },
      async handle(message, sender) {
        if (!panel(sender)) throw Error('资源操作只能从 Pro 侧栏发起。');
        await ready;
        return manager.command(message);
      }
    };
  }
  root.XiaoyaResourceService = { createService };
})(globalThis);
