const { test } = require('node:test');
const assert = require('node:assert/strict');
const PDFLib = require('../extension/vendor/pdf-lib.min.js');
const R = require('../extension/resources.js');
const { buildPreviewPdf } = require('../extension/resource-pdf.js');
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
test('preview PDF embeds all pages in order and can be reopened with the expected page count', async () => {
  const requests = [];
  const result = await buildPreviewPdf(['https://oss.ai-augmented.com/1.png', 'https://oss.ai-augmented.com/2.png'], 2, {
    PDFLib, checkUrl: R.checkUrl, async fetchImage(url) { requests.push(url); return png; }
  });
  const pdf = await PDFLib.PDFDocument.load(result);
  assert.equal(pdf.getPageCount(), 2);
  assert.equal(pdf.getTitle(), '课程资源（预览版）');
  assert.match(requests[0], /1.png$/); assert.match(requests[1], /2.png$/);
});
test('incomplete previews, wrong image bytes and failed pages never produce a partial PDF', async () => {
  const env = { PDFLib, checkUrl: R.checkUrl, async fetchImage() { return new Uint8Array([1, 2, 3]); } };
  await assert.rejects(buildPreviewPdf(['https://oss.ai-augmented.com/1.png'], 2, env), /完整/);
  await assert.rejects(buildPreviewPdf(['https://oss.ai-augmented.com/1.png'], 1, env), /图片/);
  env.fetchImage = async () => { throw new Error('页面加载失败'); };
  await assert.rejects(buildPreviewPdf(['https://oss.ai-augmented.com/1.png'], 1, env), /加载失败/);
  env.fetchImage = async () => ({ byteLength: 129 * 1024 * 1024 });
  await assert.rejects(buildPreviewPdf(['https://oss.ai-augmented.com/1.png'], 1, env), /128 MB/);
  env.fetchImage = async () => Uint8Array.from([255, 216, 0]);
  await assert.rejects(buildPreviewPdf(['https://oss.ai-augmented.com/1.jpg'], 1, env));
});
