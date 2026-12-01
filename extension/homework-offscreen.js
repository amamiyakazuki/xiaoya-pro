(() => {
  'use strict';
  const urls = new Map(), builds = new Map();
  let libraries;
  const loadScript = name => new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = chrome.runtime.getURL(name); script.onload = resolve; script.onerror = () => reject(Error('文档组件加载失败。')); document.head.append(script); });
  async function load() {
    if (!libraries) libraries = (async () => {
      await loadScript('vendor/pdfmake.min.js'); await loadScript('vendor/docx.min.js');
      const response = await fetch(chrome.runtime.getURL('vendor/NotoSansSC-Regular.ttf'));
      if (!response.ok) throw Error('中文字体加载失败。');
      const bytes = new Uint8Array(await response.arrayBuffer()); let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      pdfMake.addVirtualFileSystem({ 'NotoSC.ttf': btoa(binary) });
      pdfMake.fonts = { NotoSC: { normal: 'NotoSC.ttf', bold: 'NotoSC.ttf', italics: 'NotoSC.ttf', bolditalics: 'NotoSC.ttf' } };
    })().catch(error => { libraries = null; throw error; });
    await libraries;
  }
  function release(key) { const build = builds.get(key); if (build) build.cancelled = true; for (const file of urls.get(key) || []) URL.revokeObjectURL(file.url); urls.delete(key); }
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (!['homework-render:build', 'homework-render:release'].includes(message?.type)) return;
    if (sender.id !== chrome.runtime.id || sender.tab || sender.url && sender.url !== chrome.runtime.getURL('worker.js')) return;
    if (message.type === 'homework-render:release') { release(message.key); reply({ ok: true }); return; }
    release(message.key);
    const build = { cancelled: false };
    builds.set(message.key, build);
    const check = () => { if (build.cancelled) throw Error('已停止文档生成。'); };
    const progress = value => { check(); return chrome.runtime.sendMessage({ type: 'homework-render:progress', key: message.key, renderId: message.renderId, progress: value }).catch(() => {}); };
    const keepAlive = setInterval(() => { void chrome.runtime.sendMessage({ type: 'homework-export:heartbeat' }).catch(() => {}); }, 20000);
    (async () => {
      await progress({ stage: 'loading' });
      await load(); check();
      const batch = await XiaoyaHomeworkDB.createDB().get(message.key);
      check();
      if (!batch) throw Error('导出内容已清理，请重新读取。');
      await progress({ stage: 'composing' });
      const model = XiaoyaHomeworkDocument.compose(batch, message.options), files = [];
      urls.set(message.key, files);
      const formats = message.options.format === 'both' ? ['pdf', 'docx'] : [message.options.format];
      for (const format of formats) {
        await progress({ stage: 'rendering', format, current: files.length, total: formats.length });
        let blob;
        if (format === 'pdf') blob = await XiaoyaHomeworkDocument.pdfBlob(model, pdfMake);
        else blob = await XiaoyaHomeworkDocument.docxBlob(model, XiaoyaDocx);
        check();
        if (!blob?.size) throw Error('生成的文档为空。');
        files.push({ format, url: URL.createObjectURL(blob), size: blob.size });
      }
      return { ok: true, files, title: model.title };
    })().then(reply).catch(error => { release(message.key); reply({ ok: false, error: error.message || '文档生成失败。' }); }).finally(() => { if (builds.get(message.key) === build) builds.delete(message.key); clearInterval(keepAlive); });
    return true;
  });
})();
