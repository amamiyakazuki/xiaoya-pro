'use strict';
const pdfUrls = new Map();
const cancelledPdfs = new Set();
async function fetchPreviewImage(url) {
  XiaoyaResources.checkUrl(url);
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`预览图片加载失败（${response.status}）。`);
  XiaoyaResources.checkUrl(response.url);
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 32 * 1024 * 1024) throw new Error('单页预览图片超过 32 MB。');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if ((bytes[0] === 137 && bytes[1] === 80) || (bytes[0] === 255 && bytes[1] === 216)) return bytes;
  const mime = response.headers.get('content-type') || '';
  if (!/^image\//.test(mime)) throw new Error('预览图片返回了错误页面。');
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  } finally { bitmap.close(); }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!['resource-pdf-build', 'resource-pdf-release'].includes(message?.type)) return;
  if (sender.id !== chrome.runtime.id || sender.tab) return;
  if (message.type === 'resource-pdf-release') {
    cancelledPdfs.add(message.key);
    const url = pdfUrls.get(message.key);
    if (url) { URL.revokeObjectURL(url); pdfUrls.delete(message.key); }
    reply({ ok: true }); return;
  }
  // A long document must not lose its worker reply channel to the MV3 idle
  // timeout. This timer exists only while assembling a selected document.
  const keepAlive = setInterval(() => { void chrome.runtime.sendMessage({ type: 'resource-pdf-progress' }).catch(() => {}); }, 20000);
  XiaoyaPreviewPdf.buildPreviewPdf(message.images, message.pageCount, {
    PDFLib, checkUrl: XiaoyaResources.checkUrl, fetchImage: fetchPreviewImage,
    checkCancelled() { if (cancelledPdfs.has(message.key)) throw new Error('预览导出已停止。'); }
  }).then(bytes => {
    if (cancelledPdfs.has(message.key)) throw new Error('预览导出已停止。');
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    pdfUrls.set(message.key, url); reply({ ok: true, url, size: bytes.length });
  }).catch(error => reply({ ok: false, error: error.message })).finally(() => { clearInterval(keepAlive); cancelledPdfs.delete(message.key); });
  return true;
});
