const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function fixture(options = {}) {
  let draws = 0, tainted = false;
  const canvas = { width: 100, height: 50, getContext: () => ({ drawImage(image) { draws++; if (options.tainted && image.currentSrc) tainted = true; } }), toDataURL() { if (tainted) throw Error('tainted'); return options.data || 'data:image/png;base64,AA=='; } };
  Object.defineProperty(canvas, 'width', { set() { tainted = false; }, get() { return 100; } });
  const document = { location: { href: 'https://whut.ai-augmented.com/test', origin: 'https://whut.ai-augmented.com' }, createElement: () => canvas };
  const context = vm.createContext({ document, URL, Error, AbortSignal, setTimeout, clearTimeout, Image: class { async decode() { throw Error('bad image'); } }, fetch: async () => ({ ok: Boolean(options.recover), blob: async () => ({ size: 200, type: options.badType ? 'text/html' : 'image/png' }) }), createImageBitmap: async () => ({ close() {} }), html2canvas: async () => canvas });
  const file = path.resolve(__dirname, '../extension/homework-assets.js'); vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const image = { currentSrc: options.source || 'https://whut.ai-augmented.com/image.png', naturalWidth: 200, naturalHeight: 100, complete: !options.incomplete, getAttribute() { return ''; } };
  const formula = { getBoundingClientRect: () => ({ width: options.zero ? 0 : 100, height: 30 }), matches: () => false };
  return { read: context.XiaoyaHomeworkAssets.create(document), image, formula, canvas, context, draws: () => draws };
}
test('export embeds and caches images and rasterizes formulas without AI limits', async () => {
  const f = fixture(); const image = await f.read(f.image, 'image'); assert.equal(image.width, 200);
  await f.read(f.image, 'image'); assert.equal(f.draws(), 1);
  const formula = await f.read(f.formula, 'formula'); assert.equal(formula.height, 30);
});
test('allowed tainted images use authenticated local fetch and reject returned login pages', async () => {
  const good = fixture({ tainted: true, recover: true });
  assert.match((await good.read(good.image, 'image')).image, /^data:image\/png/);
  assert.equal(good.draws(), 2);
  for (const options of [{ tainted: true }, { tainted: true, recover: true, badType: true }]) {
    const f = fixture(options); await assert.rejects(f.read(f.image, 'image'), /图片/);
  }
});
test('large images, missing formula renderers and invalid render sizes fail explicitly', async () => {
  const f = fixture(); f.image.naturalWidth = 25000000;
  await assert.rejects(f.read(f.image, 'image'), /尺寸/);
  delete f.context.html2canvas;
  await assert.rejects(f.read(f.formula, 'formula'), /渲染模块/);
  f.formula.matches = () => true; f.formula.toDataURL = f.canvas.toDataURL;
  assert.equal((await f.read(f.formula, 'formula')).width, 100);
});
test('unreadable images and hidden formulas fail instead of being silently omitted', async () => {
  for (const options of [{ source: 'javascript:alert(1)' }, { incomplete: true }, { tainted: true, source: 'https://other.example/image.png' }]) {
    const f = fixture(options); await assert.rejects(f.read(f.image, 'image'));
  }
  const f = fixture({ zero: true }); await assert.rejects(f.read(f.formula, 'formula'), /公式/);
});

test('inline KaTeX rasterization uses explicit bounds instead of accepting an empty canvas', async () => {
  const f = fixture();
  f.formula.getBoundingClientRect = () => ({ width: 1130.65, height: 22.67 });
  f.context.html2canvas = async (element, options) => ({ toDataURL: () => options.width === 1131 && options.height === 23 ? 'data:image/png;base64,AA==' : 'data:,' });
  const result = await f.read(f.formula, 'formula');
  assert.match(result.image, /^data:image\/png;base64,/);
  assert.equal(result.width, 1131); assert.equal(result.height, 23);
});

test('empty or invalid raster output fails while reading, before a paper is marked complete', async () => {
  for (const data of ['data:,', 'data:image/png;base64,', 'not an image']) {
    const f = fixture({ data });
    await assert.rejects(f.read(f.formula, 'formula'), /公式.*生成.*重试/);
    await assert.rejects(f.read(f.image, 'image'), /图片.*生成.*重试/);
  }
});
