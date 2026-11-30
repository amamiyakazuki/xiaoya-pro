// Executed only in the course tab's MAIN world. Authentication stays inside the
// platform's own API helpers; cookies and credentials never cross the bridge.
async function xiaoyaPlatformRequest(action, courseId, resource) {
  try {
    if (location.origin !== 'https://whut.ai-augmented.com' || !/^[0-9]+$/.test(courseId)) throw new Error('请先打开一门小雅课程。');
    if (!new RegExp(`^/app/jx-web/mycourse/${courseId}/resource(?:/|$)`).test(location.pathname)) throw Object.assign(new Error('课程标签页已切换或关闭，请回到所选课程后继续。'), { code: 'CONTEXT' });
    async function loadApi() {
      if (window.__xiaoyaResourceApi) return window.__xiaoyaResourceApi;
      const urls = [...new Set([...performance.getEntriesByType('resource').map(entry => entry.name),
        ...[...document.scripts].map(script => script.src)])].filter(url => /^https:\/\/whut\.ai-augmented\.com\/app\/jx-web\/js\/index-[\w-]+\.js$/.test(url)).slice(0, 18);
      for (const url of urls) {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000), credentials: 'same-origin' });
        if (!response.ok) continue;
        const text = await response.text();
        const download = text.match(/getFUrlBS_V3 as ([\w$]+)/);
        const get = text.match(/xyApiGet as ([\w$]+)/);
        if (!download || !get) continue;
        const imported = await import(url);
        if (typeof imported[download[1]] !== 'function' || typeof imported[get[1]] !== 'function') continue;
        window.__xiaoyaResourceApi = { get: imported[get[1]], download: imported[download[1]] };
        return window.__xiaoyaResourceApi;
      }
      throw new Error('平台资源接口已变化或仍在加载，请刷新课程页面后重试。');
    }
    const api = await loadApi();
    const unwrap = reply => {
      if (!reply?.success) {
        const error = new Error(reply?.message || '平台未返回有效资源。');
        error.code = /登录|令牌|token|unauthor|401/i.test(error.message) || [401, 400001].includes(reply?.code) ? 'AUTH' : 'SOURCE';
        throw error;
      }
      return reply.data;
    };
    if (action === 'scan') {
      const rows = unwrap(await api.get('/api/jx-iresource/resource/queryCourseResources/v2', { group_id: courseId }));
      const groupReply = await api.get(`/api/jx-iresource/group/queryGroup/${courseId}`);
      const heading = [...document.querySelectorAll('a')].find(a => a.getAttribute('href')?.includes(`/mycourse/${courseId}`));
      return { ok: true, rows, courseName: (groupReply?.success && groupReply.data?.name) || heading?.textContent.trim() || `课程 ${courseId}` };
    }
    if (!resource || resource.courseId !== courseId || !/^[0-9]+$/.test(resource.id)) throw new Error('资源不属于当前课程。');
    const detail = unwrap(await api.get('/api/jx-iresource/resource/queryResource/v3', { node_id: resource.id, group_id: courseId }));
    if (detail.id !== resource.id || detail.group_id !== courseId || !detail.quote_id) throw new Error('资源详情不完整或归属发生变化，请重新扫描。');
    if (action === 'preview') {
      if (resource.type === 9) throw new Error('视频没有文档预览版。');
      const preview = unwrap(await api.get(`/api/jx-oresource/cloud/file/image/${detail.quote_id}`));
      if (!Number.isInteger(preview?.page_size) || preview.page_size < 1 || !Array.isArray(preview.images) || preview.images.length !== preview.page_size || preview.images.some(image => !image.image_url)) throw new Error('预览页数不完整，无法导出 PDF。');
      return { ok: true, preview: true, images: preview.images.map(image => image.image_url), pageCount: preview.page_size };
    }
    let source;
    if (resource.type === 9) {
      source = unwrap(await api.get(`/api/jx-oresource/vod/video/${detail.quote_id}`));
      if (source.status === 'TranscodeFail') throw new Error('视频转码失败，无法下载。');
    } else {
      source = unwrap(await api.download(detail.quote_id, detail.name));
    }
    if (!source?.download_url) throw new Error('平台没有返回原文件地址。');
    return { ok: true, url: source.download_url, size: Number(source.size) || null, preview: false };
  } catch (error) {
    return { ok: false, error: error.message, code: error.code || (/fetch|network|timeout/i.test(error.message) ? 'NETWORK' : 'SOURCE') };
  }
}
if (typeof module !== 'undefined') module.exports = xiaoyaPlatformRequest;
