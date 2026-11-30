(() => {
  'use strict';
  async function buildPreviewPdf(images, pageCount, env) {
    if (!Number.isInteger(pageCount) || pageCount < 1 || !Array.isArray(images) || images.length !== pageCount) throw new Error('预览页数不完整，未生成 PDF。');
    const doc = await env.PDFLib.PDFDocument.create();
    doc.setTitle('课程资源（预览版）');
    let total = 0;
    for (const url of images) {
      env.checkCancelled?.();
      env.checkUrl(url);
      const bytes = await env.fetchImage(url);
      total += bytes.byteLength;
      if (total > 128 * 1024 * 1024) throw new Error('预览图片超过 128 MB，请分开下载资源。');
      let image;
      if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) image = await doc.embedPng(bytes);
      else if (bytes[0] === 255 && bytes[1] === 216) image = await doc.embedJpg(bytes);
      else throw new Error('预览页不是完整的 PNG 或 JPEG 图片，未生成 PDF。');
      const width = image.width * 0.75, height = image.height * 0.75;
      const page = doc.addPage([width, height]);
      page.drawImage(image, { x: 0, y: 0, width, height });
    }
    env.checkCancelled?.();
    return doc.save();
  }
  if (typeof module !== 'undefined') module.exports = { buildPreviewPdf };
  globalThis.XiaoyaPreviewPdf = { buildPreviewPdf };
})();
