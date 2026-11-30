const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PDFLib = require('../extension/vendor/pdf-lib.min.js');
const R = require('../extension/resources.js');
const { buildPreviewPdf } = require('../extension/resource-pdf.js');
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
function fixture(options = {}) {
  let listener;
  const urls = new Map(), revoked = [];
  let fetcher = async () => {
    const response = new Response(options.body || png, { status: options.status || 200, headers: { 'Content-Type': options.mime || 'image/png' } });
    Object.defineProperty(response, 'url', { value: 'https://oss.ai-augmented.com/1.png' }); return response;
  };
  const context = vm.createContext({ Blob, Uint8Array, AbortSignal, PDFLib, XiaoyaResources: R, XiaoyaPreviewPdf: { buildPreviewPdf }, setInterval() { return 1; }, clearInterval() {},
    fetch: (...args) => fetcher(...args),
    URL: { createObjectURL(blob) { urls.set('blob:test', blob); return 'blob:test'; }, revokeObjectURL(url) { revoked.push(url); } },
    async createImageBitmap() { return { width: 1, height: 1, close() {} }; },
    OffscreenCanvas: class { getContext() { return { drawImage() {} }; } async convertToBlob() { return new Blob([png]); } },
    chrome: { runtime: { id: 'extension', onMessage: { addListener(fn) { listener = fn; } } } }
  });
  const file = path.resolve(__dirname, '../extension/resource-offscreen.js');
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { urls, revoked, context, setFetch(fn) { fetcher = fn; },
    send(message, sender = { id: 'extension' }) { return new Promise(resolve => { const result = listener({ type: 'resource-pdf-build', key: 'test', pageCount: 1, images: ['https://oss.ai-augmented.com/1.png'], ...message }, sender, resolve); if (result !== true && !['resource-pdf-release'].includes(message?.type)) resolve(undefined); }); }
  };
}
test('offscreen builds a valid local PDF and revokes the blob after completion', async () => {
  const f = fixture(); const result = await f.send({});
  assert.equal(result.ok, true);
  const pdf = await PDFLib.PDFDocument.load(await f.urls.get(result.url).arrayBuffer()); assert.equal(pdf.getPageCount(), 1);
  await f.send({ type: 'resource-pdf-release' }); assert.deepEqual(f.revoked, ['blob:test']);
  assert.equal(await f.send({}, { id: 'other' }), undefined);
  assert.equal(await f.send({}, { id: 'extension', tab: { id: 1 } }), undefined);
});
test('offscreen rejects failed or non-image pages and can normalize another image encoding locally', async () => {
  assert.equal((await fixture({ status: 403 }).send({})).ok, false);
  assert.match((await fixture({ body: '<html>login', mime: 'text/html' }).send({})).error, /错误页面/);
  assert.equal((await fixture({ body: 'webp-test', mime: 'image/webp' }).send({})).ok, true);
  const large = fixture();
  large.setFetch(async () => ({ ok: true, url: 'https://oss.ai-augmented.com/1.png', body: { getReader() { return { async read() { return { done: false, value: { length: 33 * 1024 * 1024 } }; }, async cancel() {} }; } } }));
  assert.match((await large.send({})).error, /32 MB/);
});
test('stopping PDF assembly prevents a late blob from becoming downloadable', async () => {
  const f = fixture();
  let release;
  f.setFetch(() => new Promise(resolve => { release = resolve; }));
  const build = f.send({});
  for (let i = 0; !release && i < 30; i++) await Promise.resolve();
  await f.send({ type: 'resource-pdf-release' });
  const response = new Response(png); Object.defineProperty(response, 'url', { value: 'https://oss.ai-augmented.com/1.png' }); release(response);
  assert.equal((await build).ok, false); assert.equal(f.urls.size, 0);
});
test('cancelling after PDF rendering but before blob handoff also prevents delivery', async () => {
  const f = fixture(); let finish;
  f.context.XiaoyaPreviewPdf = { buildPreviewPdf: () => new Promise(resolve => { finish = resolve; }) };
  const pending = f.send({}); await f.send({ type: 'resource-pdf-release' }); finish(png);
  assert.equal((await pending).ok, false); assert.equal(f.urls.size, 0);
  assert.equal(await f.send({ type: 'unrelated' }), undefined);
});
