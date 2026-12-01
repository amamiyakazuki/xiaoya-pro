(function (root) {
  'use strict';
  function create(document) {
    const cache = new Map(); let total = 0;
    async function capture(element, kind) {
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('题目图片或公式读取超时。')), 15000); });
      try { return await Promise.race([read(element, kind), timeout]); } finally { clearTimeout(timer); }
    }
    async function read(element, kind) {
      let canvas, width, height;
      if (kind === 'image') {
        const source = element.currentSrc || element.getAttribute('src') || element.getAttribute('data-src');
        const url = new URL(source || '', document.location.href);
        if (!source || !['https:', 'data:', 'blob:'].includes(url.protocol) || url.username || url.password) throw Error('题目图片地址无效。');
        if (cache.has(url.href)) return cache.get(url.href);
        let image = element;
        if (!element.complete || !element.naturalWidth) {
          if (!source) throw Error('图片尚未加载。');
          image = new Image(); image.src = url.href; await image.decode().catch(() => { throw Error('图片加载失败。'); });
        }
        width = image.naturalWidth; height = image.naturalHeight;
        if (!width || !height || width * height > 24000000) throw Error('图片未加载或尺寸过大。');
        canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        canvas.getContext('2d').drawImage(image, 0, 0);
        try { canvas.toDataURL('image/png'); }
        catch {
          if (url.origin !== document.location.origin && url.hostname !== 'oss.ai-augmented.com') throw Error('图片跨域且无法读取，未省略图片。');
          const response = await fetch(url.href, { credentials: url.origin === document.location.origin ? 'same-origin' : 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) });
          if (!response.ok) throw Error('图片读取失败。');
          const blob = await response.blob(); if (blob.size > 12 * 1024 * 1024 || !blob.type.startsWith('image/')) throw Error('图片过大或返回了错误页面。');
          const bitmap = await createImageBitmap(blob);
          // Redrawing clean pixels alone cannot clear a canvas's tainted flag.
          canvas.width = width; canvas.height = height;
          canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height); bitmap.close();
        }
      } else {
        const rect = element.getBoundingClientRect(); width = Math.ceil(rect.width); height = Math.ceil(rect.height);
        if (!width || !height || width * height > 4000000) throw Error('公式尚未显示或尺寸过大。');
        if (element.matches('canvas')) canvas = element;
        else {
          if (!root.html2canvas) throw Error('公式渲染模块不可用。');
          // Inline formula spans can acquire zero bounds in html2canvas's clone.
          // Preserve the dimensions measured on the visible, original page.
          canvas = await root.html2canvas(element, { width, height, scale: 3, backgroundColor: '#ffffff', logging: false, useCORS: true });
        }
      }
      const image = canvas.toDataURL('image/png');
      if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) throw Error(`${kind === 'image' ? '图片' : '公式'}未能生成有效图像，请展开作业后重试。`);
      total += image.length;
      if (image.length > 16 * 1024 * 1024 || total > 32 * 1024 * 1024) throw Error('作业图片总量过大，请减少导出的内容。');
      const result = { image, width: kind === 'image' ? Math.min(width, 630) : width, height: kind === 'image' ? height * Math.min(1, 630 / width) : height };
      if (kind === 'image') cache.set(new URL(element.currentSrc || element.getAttribute('src') || element.getAttribute('data-src'), document.location.href).href, result);
      return result;
    }
    return capture;
  }
  root.XiaoyaHomeworkAssets = { create };
  if (typeof module !== 'undefined') module.exports = root.XiaoyaHomeworkAssets;
})(globalThis);
