const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const file = path.resolve(__dirname, '../extension/resource-platform.js');
function fixture({ fail, detail, original, images } = {}) {
  const calls = [];
  const context = vm.createContext({ location: { origin: 'https://whut.ai-augmented.com', pathname: '/app/jx-web/mycourse/7056040204699702446/resource' }, document: { querySelectorAll() { return [{ textContent: '编译原理', getAttribute() { return '/mycourse/7056040204699702446'; } }]; } },
    window: { __xiaoyaResourceApi: {
      async get(url, params) {
        calls.push({ url, params });
        if (fail) return fail;
        if (url.includes('queryCourseResources')) return { success: true, data: [] };
        if (url.includes('/group/queryGroup/')) return { success: true, data: { name: '编译原理' } };
        if (url.includes('file/image')) return { success: true, data: images };
        if (url.includes('/vod/video/')) return { success: true, data: { download_url: 'https://vod.ai-augmented.com/original/workflow/class.mp4', size: 10 } };
        return { success: true, data: detail || { id: '7064398570627044743', group_id: '7056040204699702446', quote_id: '7064398574217369474', name: '讲义.ppt' } };
      },
      async download(id, name) { calls.push({ id, name }); return original || { success: true, data: { download_url: 'https://oss.ai-augmented.com/lecture.ppt', size: 2666496 } }; }
    } } });
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { calls, context, run: (action = 'resolve', type = 6, courseId = '7056040204699702446') => context.xiaoyaPlatformRequest(action, courseId, { courseId, id: '7064398570627044743', type }) };
}
test('platform scan uses complete course API and resolve uses normal platform download helper', async () => {
  const f = fixture();
  assert.equal((await f.run('scan')).courseName, '编译原理');
  assert.match(f.calls[0].url, /queryCourseResources\/v2/);
  const source = await f.run();
  assert.equal(source.url, 'https://oss.ai-augmented.com/lecture.ppt');
  assert.equal(source.size, 2666496);
  assert.equal(f.calls.at(-1).id, '7064398574217369474');
});
test('video uses platform video metadata, not Office file decoding', async () => {
  const f = fixture();
  const source = await f.run('resolve', 9);
  assert.equal(source.url, 'https://vod.ai-augmented.com/original/workflow/class.mp4');
  assert.equal(require('../extension/resources.js').checkUrl(source.url).hostname, 'vod.ai-augmented.com');
  assert.ok(f.calls.some(call => call.url?.includes('/vod/video/')));
});
test('preview uses verified image contract and rejects missing pages', async () => {
  const f = fixture({ images: { page_size: 2, images: [{ image_url: 'https://oss.ai-augmented.com/1.png' }, { image_url: 'https://oss.ai-augmented.com/2.png' }] } });
  const result = await f.run('preview');
  assert.equal(result.preview, true);
  assert.equal(result.images.length, 2);
  const missing = fixture({ images: { page_size: 2, images: [{ image_url: 'https://oss.ai-augmented.com/1.png' }] } });
  assert.equal((await missing.run('preview')).ok, false);
});
test('login failures, course mismatch and incomplete metadata fail without exposing credentials', async () => {
  assert.equal((await fixture({ fail: { success: false, code: 401, message: '登录已失效' } }).run()).code, 'AUTH');
  assert.equal((await fixture({ detail: { id: 'wrong' } }).run()).ok, false);
  assert.equal((await fixture({ original: { success: true, data: {} } }).run()).ok, false);
  assert.equal((await fixture().run('scan', 6, 'invalid')).ok, false);
  const f = fixture(); f.context.location.origin = 'https://evil.example';
  assert.equal((await f.run()).ok, false);
});
test('module discovery reuses the current platform module instead of copying credentials or decoding secrets', async () => {
  const source = 'getFUrlBS_V3 as kB, xyApiGet as x';
  const f = fixture();
  delete f.context.window.__xiaoyaResourceApi;
  f.context.AbortSignal = AbortSignal;
  f.context.performance = { getEntriesByType: () => [{ name: 'https://whut.ai-augmented.com/app/jx-web/js/index-current.js' }] };
  f.context.document.scripts = [];
  f.context.fetch = async () => ({ ok: true, text: async () => source });
  vm.runInContext(fs.readFileSync(file, 'utf8'), f.context, { filename: file, importModuleDynamically: () => import('./fixtures/platform-module.mjs') });
  assert.equal((await f.run('scan')).ok, true);
  assert.equal(typeof f.context.window.__xiaoyaResourceApi.download, 'function');
});
test('module discovery reports changed platform exports and fetch failures', async () => {
  const f = fixture(); delete f.context.window.__xiaoyaResourceApi;
  f.context.AbortSignal = AbortSignal;
  f.context.performance = { getEntriesByType: () => [{ name: 'https://whut.ai-augmented.com/app/jx-web/js/index-changed.js' }] };
  f.context.document.scripts = [];
  f.context.fetch = async () => ({ ok: false });
  assert.equal((await f.run('scan')).ok, false);
  f.context.fetch = async () => ({ ok: true, text: async () => 'exports changed' });
  assert.match((await f.run('scan')).error, /接口已变化/);
  f.context.fetch = async () => { throw new Error('network timeout'); };
  assert.equal((await f.run('scan')).code, 'NETWORK');
});
test('platform context changes, transcode failures and unavailable source payloads are explicit', async () => {
  const f = fixture(); f.context.location.pathname = '/app/jx-web/mycourse/other/resource';
  assert.equal((await f.run()).code, 'CONTEXT');
  const missing = fixture({ fail: { success: false, code: 401 } }); assert.equal((await missing.run()).code, 'AUTH');
  const forbidden = fixture({ fail: { success: false, message: '资源不可用' } }); assert.equal((await forbidden.run()).code, 'SOURCE');
  assert.equal((await fixture().run('preview', 9)).ok, false);
  const video = fixture();
  const get = video.context.window.__xiaoyaResourceApi.get;
  video.context.window.__xiaoyaResourceApi.get = async (...args) => args[0].includes('/vod/video/') ? { success: true, data: { status: 'TranscodeFail' } } : get(...args);
  assert.match((await video.run('resolve', 9)).error, /转码失败/);
  const noSize = fixture({ original: { success: true, data: { download_url: 'https://oss.ai-augmented.com/a.ppt' } } }); assert.equal((await noSize.run()).size, null);
});
test('resource identity is checked before lookup; a missing course name falls back to its ID', async () => {
  const f = fixture();
  assert.equal((await f.context.xiaoyaPlatformRequest('resolve', '7056040204699702446', null)).ok, false);
  assert.equal((await f.context.xiaoyaPlatformRequest('resolve', '7056040204699702446', { courseId: 'other', id: '1' })).ok, false);
  assert.equal((await f.context.xiaoyaPlatformRequest('resolve', '7056040204699702446', { courseId: '7056040204699702446', id: 'invalid' })).ok, false);
  f.context.window.__xiaoyaResourceApi.get = async url => ({ success: true, data: url.includes('queryCourseResources') ? [] : {} });
  assert.equal((await f.run('scan')).courseName, '编译原理');
  f.context.document.querySelectorAll = () => [];
  assert.equal((await f.run('scan')).courseName, '课程 7056040204699702446');
  assert.equal(typeof require('../extension/resource-platform.js'), 'function');
});
test('changed export types are rejected rather than invoked as platform helpers', async () => {
  const f = fixture(); delete f.context.window.__xiaoyaResourceApi;
  f.context.AbortSignal = AbortSignal;
  f.context.performance = { getEntriesByType: () => [] };
  f.context.document.scripts = [{ src: 'https://whut.ai-augmented.com/app/jx-web/js/index-changed.js' }];
  f.context.fetch = async () => ({ ok: true, text: async () => 'getFUrlBS_V3 as kB, xyApiGet as x' });
  vm.runInContext(fs.readFileSync(file, 'utf8'), f.context, { filename: file, importModuleDynamically: () => import('./fixtures/platform-invalid.mjs') });
  assert.equal((await f.run('scan')).ok, false);
});
