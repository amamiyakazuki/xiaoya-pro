(() => {
  'use strict';
  const KEY = 'xiaoyaDownloads';
  const active = state => ['scanning', 'running'].includes(state?.phase);
  const cleanError = error => String(error?.message || error || '下载失败').replace(/https?:\/\/\S+/g, '[文件地址]').slice(0, 240);
  function createManager(env) {
    const { chrome, R } = env;
    let lock = Promise.resolve();
    let inFlight = false;
    const exclusive = fn => {
      const result = lock.then(fn);
      lock = result.catch(() => {});
      return result;
    };
    const read = async () => (await chrome.storage.local.get(KEY))[KEY] || { phase: 'empty', files: [], items: [], generation: 0 };
    const write = state => chrome.storage.local.set({ [KEY]: state });
    const matches = (a, b) => a.batchId === b.batchId && a.generation === b.generation;
    const kick = when => env.wake(when);
    async function fail(state, item, error) {
      const code = error.code || 'SOURCE';
      item.error = cleanError(error);
      delete item.downloadId;
      if (code === 'AUTH' || code === 'CONTEXT') {
        item.status = 'waiting'; state.phase = 'paused'; state.reason = code === 'AUTH' ? '登录已失效，请在小雅重新登录后继续未完成项。' : item.error;
      } else if (code === 'EXPIRED' && !item.refreshed && !item.preview) {
        item.refreshed = true; item.status = 'waiting'; item.retryAt = env.now();
      } else if (code === 'NETWORK' && item.retries < 2) {
        item.retries++; item.status = 'waiting'; item.retryAt = env.now() + (item.retries === 1 ? 2000 : 5000);
      } else if (code !== 'NETWORK' && ['ppt', 'word', 'pdf'].includes(item.kind) && !item.preview) {
        item.preview = true; item.retries = 0; item.status = 'waiting'; item.retryAt = env.now();
      } else {
        item.status = 'failed';
      }
    }
    async function complete(item, download) {
      const actual = download.fileSize > 0 ? download.fileSize : download.bytesReceived;
      if (!actual || (item.expectedBytes && actual !== item.expectedBytes) || /html|json|mpegurl|dash\+xml/i.test(download.mime || '')) {
        item.status = 'failed'; item.error = '浏览器保存的文件大小或类型不符，请检查后重试。';
        await chrome.downloads.removeFile?.(download.id).catch(() => {});
      } else {
        item.status = 'complete'; item.error = ''; item.actualFilename = download.filename;
        item.receivedBytes = actual; item.totalBytes = actual; item.bytesPerSecond = 0; item.remainingSeconds = 0;
      }
      if (item.preview) await env.releasePdf(item.pdfKey).catch(() => {});
    }
    async function reconcile(state) {
      for (const item of state.items.filter(entry => ['dispatching', 'downloading'].includes(entry.status))) {
        let download;
        if (item.downloadId !== undefined) {
          [download] = await chrome.downloads.search({ id: item.downloadId });
        } else {
          // Dispatch was persisted before calling the browser. If the worker
          // died before saving the returned ID, recover conservatively by path
          // and time rather than blindly creating another download.
          const escaped = item.filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\//g, '[/\\\\]');
          const candidates = (await chrome.downloads.search({ startedAfter: new Date(item.dispatchAt - 1000).toISOString() }))
            .filter(entry => entry.byExtensionId === chrome.runtime.id && new RegExp(escaped.replace(/(\\\.[^./]+)$/, '(?: \\(\\d+\\))?$1') + '$').test(entry.filename.replaceAll('\\', '/')));
          if (candidates.length === 1) download = candidates[0];
          else {
            item.status = 'failed'; item.error = '上次提交下载时被中断，无法唯一核对文件；请检查浏览器下载记录后重试。';
            state.phase = 'paused'; state.reason = item.error; continue;
          }
          item.downloadId = download.id;
        }
        if (!download) {
          item.status = 'failed'; item.error = '浏览器中找不到这项下载，请重试失败项。'; continue;
        }
        const received = download.bytesReceived || 0;
        const now = env.now();
        if (item.sampleAt !== undefined && now > item.sampleAt) {
          item.bytesPerSecond = Math.max(0, received - (item.receivedBytes || 0)) * 1000 / (now - item.sampleAt);
        }
        item.sampleAt = now;
        item.receivedBytes = received;
        item.totalBytes = download.totalBytes > 0 ? download.totalBytes : item.expectedBytes || 0;
        item.remainingSeconds = item.bytesPerSecond > 0 && item.totalBytes > 0
          ? Math.ceil(Math.max(0, item.totalBytes - received) / item.bytesPerSecond) : null;
        if (download.state === 'complete') {
          await complete(item, download);
        } else if (download.state === 'interrupted') {
          const code = /SERVER_(?:FORBIDDEN|UNAUTHORIZED)|SERVER_BAD_CONTENT/.test(download.error) ? 'EXPIRED'
            : /NETWORK|SERVER_(?:FAILED|UNREACHABLE)|CRASH/.test(download.error) ? 'NETWORK' : 'SOURCE';
          if (item.preview) await env.releasePdf(item.pdfKey).catch(() => {});
          await fail(state, item, { code, message: `下载中断：${download.error || '未知原因'}` });
        } else item.status = 'downloading';
      }
    }
    async function command(message) {
      if (message.type === 'resource-get') return { ok: true, state: await exclusive(read) };
      if (message.type === 'resource-progress') {
        const state = await exclusive(async () => {
          const current = await read();
          await reconcile(current); await write(current); return current;
        });
        if (state.phase === 'running' && !state.items.some(item => ['dispatching', 'downloading'].includes(item.status))) kick();
        return { ok: true, state };
      }
      if (message.type === 'resource-scan') {
        const token = await exclusive(async () => {
          await env.assertIdle();
          const state = await read();
          if (active(state)) throw new Error('资源任务正在运行，请先停止。');
          const tab = await env.tab(message.tabId);
          const url = new URL(tab.url || 'about:blank');
          const route = url.pathname.match(/^\/app\/jx-web\/mycourse\/(\d+)\/resource(?:\/|$)/);
          if (url.origin !== 'https://whut.ai-augmented.com' || !route) throw new Error('请先在小雅打开要下载的课程资源页面。');
          state.phase = 'scanning'; state.generation++; state.reason = '正在读取当前课程全部资源…';
          await write(state);
          return { ...state, nextCourse: route[1], nextTab: message.tabId };
        });
        try {
          const result = await env.platform('scan', token.nextTab, token.nextCourse);
          if (!result?.ok) throw Object.assign(new Error(result?.error || '课程扫描失败。'), { code: result?.code });
          const files = R.buildResources(result.rows, token.nextCourse);
          return await exclusive(async () => {
            const current = await read();
            if (!matches(current, token)) return { ok: true, state: current };
            const state = { batchId: env.uuid(), generation: current.generation, courseId: token.nextCourse, tabId: token.nextTab,
              courseName: result.courseName, phase: 'ready', reason: `发现 ${files.length} 个文件，请勾选要下载的内容。`, files, items: [] };
            await write(state); return { ok: true, state };
          });
        } catch (error) {
          const stopped = await exclusive(async () => { const state = await read(); if (!matches(state, token)) return state; state.phase = 'paused'; state.reason = cleanError(error); await write(state); });
          if (stopped) return { ok: true, state: stopped };
          throw error;
        }
      }
      return exclusive(async () => {
        const state = await read();
        if (message.type === 'resource-stop') {
          state.generation++; state.phase = 'paused'; state.reason = '已停止下载，已成功保存的文件保留。';
          for (const item of state.items) {
            if (['waiting', 'resolving', 'dispatching', 'downloading'].includes(item.status)) {
              if (item.downloadId !== undefined) {
                await chrome.downloads.cancel(item.downloadId).catch(() => {});
                const [download] = await chrome.downloads.search({ id: item.downloadId });
                if (download?.state === 'complete') { await complete(item, download); continue; }
              }
              item.status = 'cancelled';
              if (item.preview) await env.releasePdf(item.pdfKey).catch(() => {});
            }
          }
        } else if (message.type === 'resource-select') {
          if (active(state)) throw new Error('资源任务正在运行，停止后才能修改选择。');
          if (!Array.isArray(message.ids)) throw new Error('选择列表格式错误。');
          const selected = new Set(message.ids);
          for (const file of state.files) file.selected = selected.has(file.id);
        } else if (['resource-start', 'resource-resume', 'resource-retry'].includes(message.type)) {
          await env.assertIdle();
          if (active(state)) throw new Error('资源任务正在运行，请等待或先停止。');
          if (!state.courseId) throw new Error('请先扫描当前课程。');
          if (message.type === 'resource-start') {
            if (!Array.isArray(message.ids) || !message.ids.length || message.ids.some(id => !state.files.some(file => file.id === id))) throw new Error('请先选择当前课程的文件。');
            const selected = new Set(message.ids);
            for (const file of state.files) file.selected = selected.has(file.id);
            // Starting is an explicit new download, including previously saved files.
            // Resume/retry below retain successful items from the existing batch.
            state.items = R.sortResources(state.files.filter(file => file.selected)).map(file => ({ ...file, status: 'waiting', retries: 0, preview: false }));
          } else {
            await reconcile(state);
            if (!state.items.some(item => message.type === 'resource-retry' ? item.status === 'failed' : item.status !== 'complete')) throw new Error('没有需要继续或重试的文件。');
            for (const item of state.items) {
              if (item.status === 'complete' || item.status === 'downloading' || (message.type === 'resource-retry' && item.status !== 'failed')) continue;
              item.status = 'waiting'; item.retries = 0; item.refreshed = false; item.preview = false; item.retryAt = 0; delete item.downloadId;
            }
          }
          state.generation++; state.phase = 'running'; state.reason = '正在下载所选资源…';
        } else throw new Error('不支持的资源操作。');
        await write(state);
        if (state.phase === 'running') kick();
        return { ok: true, state };
      });
    }
    async function tick() {
      if (inFlight) return;
      inFlight = true;
      let work;
      try {
        work = await exclusive(async () => {
          const state = await read();
          await reconcile(state);
          if (state.phase !== 'running') { await write(state); return null; }
          if (state.items.some(item => ['downloading', 'dispatching'].includes(item.status))) { await write(state); return null; }
          const item = state.items.find(entry => entry.status === 'waiting');
          if (!item) { state.phase = 'done'; state.reason = '下载队列结束，请查看每个文件的结果。'; await write(state); return null; }
          if (item.retryAt > env.now()) { await write(state); kick(item.retryAt); return null; }
          item.status = 'resolving'; item.error = ''; await write(state);
          return { state, item: { ...item } };
        });
        if (!work) return;
        const { state: snapshot, item } = work;
        let pdfKey;
        try {
          const source = await env.platform(item.preview ? 'preview' : 'resolve', snapshot.tabId, snapshot.courseId, item);
          if (!source?.ok) throw Object.assign(new Error(source?.error || '未取得资源地址。'), { code: source?.code });
          if (item.preview && source.preview !== true) throw new Error('平台没有返回有效的文档预览来源。');
          // Recheck before potentially expensive PDF assembly or network reads.
          if (!matches(await exclusive(read), snapshot)) return;
          let url, expectedBytes;
          if (source.preview && source.images) {
            if (source.pageCount !== source.images.length || !source.pageCount) throw new Error('预览页数不完整。');
            source.images.forEach(R.checkUrl);
            pdfKey = `${snapshot.batchId}-${snapshot.generation}-${item.id}`;
            const prepare = await exclusive(async () => { const current = await read(); if (!matches(current, snapshot)) return false; current.items.find(entry => entry.id === item.id).pdfKey = pdfKey; await write(current); return true; });
            if (!prepare) return;
            const pdf = await env.createPdf(source.images, source.pageCount, pdfKey);
            url = pdf.url; expectedBytes = pdf.size;
          } else {
            url = R.checkUrl(source.url).href;
            const probe = await env.probe(url, source.preview ? 'pdf' : item.kind);
            // VOD metadata describes a different rendition from download_url.
            // The verified response length is authoritative for the saved video.
            expectedBytes = probe.expectedBytes || (item.kind === 'video' ? 0 : source.size) || 0;
            if (item.kind === 'video') env.debug?.('video-size', { resourceId: item.id, metadataBytes: source.size || 0, probedBytes: probe.expectedBytes || 0 });
            else if (source.size > 0 && probe.expectedBytes > 0 && source.size !== probe.expectedBytes) throw new Error('来源文件大小与资源详情不符。');
          }
          await exclusive(async () => {
            const state = await read();
            if (!matches(state, snapshot) || state.phase !== 'running') { if (pdfKey) await env.releasePdf(pdfKey); return; }
            const current = state.items.find(entry => entry.id === item.id);
            current.preview = source.preview === true;
            current.filename = R.filename(state.courseName, current, current.preview);
            current.expectedBytes = expectedBytes; current.pdfKey = pdfKey || null;
            current.receivedBytes = 0; current.totalBytes = expectedBytes; current.sampleAt = env.now();
            current.bytesPerSecond = 0; current.remainingSeconds = null;
            current.status = 'dispatching'; current.dispatchAt = env.now(); delete current.downloadId;
            await write(state);
            try {
              current.downloadId = await chrome.downloads.download({ url, filename: current.filename, conflictAction: 'uniquify', saveAs: false });
            } catch (error) {
              // A rejected browser API call did not create a download. It can
              // fail independently; a crash after successful dispatch cannot.
              current.status = 'resolving';
              await fail(state, current, { code: 'SOURCE', message: cleanError(error) });
              await write(state); return;
            }
            current.status = 'downloading'; await write(state);
          });
        } catch (error) {
          if (pdfKey) await env.releasePdf(pdfKey).catch(() => {});
          await exclusive(async () => {
            const state = await read();
            if (!matches(state, snapshot)) return;
            const current = state.items.find(entry => entry.id === item.id);
            // A successfully dispatched browser download must be reconciled
            // after a storage failure, never submitted again automatically.
            if (current?.status === 'dispatching') { state.phase = 'paused'; state.reason = '下载提交未确认，请继续未完成项以核对浏览器记录。'; }
            else if (current) await fail(state, current, error);
            await write(state);
          });
        }
      } finally {
        inFlight = false;
        const state = await exclusive(read);
        if (state.phase === 'running' && !state.items.some(item => ['downloading', 'dispatching'].includes(item.status))) kick(state.items.find(item => item.status === 'waiting')?.retryAt);
      }
    }
    async function recover(pause) {
      await exclusive(async () => {
        const state = await read();
        if (state.phase === 'empty') return;
        await reconcile(state);
        for (const item of state.items) if (item.status === 'resolving') {
          if (item.pdfKey) await env.releasePdf(item.pdfKey).catch(() => {});
          item.status = 'waiting'; state.generation++;
        }
        if (state.phase === 'scanning' || (pause && state.phase === 'running')) { state.phase = 'paused'; state.generation++; state.reason = '浏览器已重新启动，请点击继续未完成项，或重新扫描课程。'; }
        await write(state);
        if (state.phase === 'running') kick();
      });
    }
    return { command, tick, recover, async isActive() { return active(await exclusive(read)); } };
  }
  async function probeFile(url, type, fetcher = fetch) {
    let response;
    try { response = await fetcher(url, { headers: { Range: 'bytes=0-1023' }, credentials: 'omit', signal: AbortSignal.timeout(30000), cache: 'no-store' }); }
    catch (error) { throw Object.assign(new Error('文件连接超时或网络异常。'), { code: 'NETWORK' }); }
    if (!response.ok) { await response.body?.cancel(); throw Object.assign(new Error(`文件请求失败（${response.status}）。`), { code: [401, 403, 404, 410].includes(response.status) ? 'EXPIRED' : response.status === 429 || response.status >= 500 ? 'NETWORK' : 'SOURCE' }); }
    if (response.url) globalThis.XiaoyaResources.checkUrl(response.url);
    const reader = response.body.getReader();
    const prefix = new Uint8Array(1024);
    let length = 0;
    try {
      while (length < prefix.length) {
        const { value, done } = await reader.read();
        if (done) break;
        const part = value.subarray(0, prefix.length - length); prefix.set(part, length); length += part.length;
      }
    } catch (error) { throw Object.assign(new Error('接收文件时连接中断。'), { code: 'NETWORK' }); }
    finally { await reader.cancel().catch(() => {}); }
    globalThis.XiaoyaResources.validateFile(prefix.subarray(0, length), response.headers.get('content-type') || '', type);
    const total = response.headers.get('content-range')?.match(/\/(\d+)$/)?.[1];
    return { expectedBytes: Number(total || (response.status === 200 ? response.headers.get('content-length') : 0)) || 0 };
  }
  const api = { createManager, probeFile };
  if (typeof module !== 'undefined') module.exports = api;
  globalThis.XiaoyaDownloadWorker = api;
})();
