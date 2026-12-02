(() => {
  'use strict';
  function kind(name = '', mime = '') {
    if (/\.pptx?$/i.test(name) || /presentation|powerpoint/i.test(mime)) return 'ppt';
    if (/\.docx?$/i.test(name) || /word/i.test(mime)) return 'word';
    if (/\.pdf$/i.test(name) || mime === 'application/pdf') return 'pdf';
    if (/\.(mp4|webm|m4v|mov|mkv|avi)$/i.test(name) || /^video\//i.test(mime)) return 'video';
    return 'other';
  }
  function position(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  function sortResources(files) {
    const ranks = new Map();
    const collator = new Intl.Collator('zh-CN', { numeric: true });
    const entries = files.map(file => {
      const names = [...file.chapters, file.name];
      const ids = [...file.chapters.map((name, depth) => file.chapterIds?.[depth] || name), file.id];
      const keys = ids.map((id, depth) => JSON.stringify([file.courseId, ...ids.slice(0, depth + 1)]));
      for (const key of keys) if (!ranks.has(key)) ranks.set(key, ranks.size);
      return { file, names, keys };
    });
    return entries.sort((a, b) => {
      for (let depth = 0; depth < Math.min(a.keys.length, b.keys.length); depth++) {
        if (a.keys[depth] === b.keys[depth]) continue;
        const left = position(a.file.sortPath?.[depth]);
        const right = position(b.file.sortPath?.[depth]);
        if (left !== null || right !== null) {
          if (left === null) return 1;
          if (right === null) return -1;
          return left - right || ranks.get(a.keys[depth]) - ranks.get(b.keys[depth]);
        }
        // Older saved scans have no platform positions. Keep numbered chapters
        // and files in natural order, preserving source order for other names.
        const numberedA = /^(?:第\s*)?\d/.test(a.names[depth]);
        const numberedB = /^(?:第\s*)?\d/.test(b.names[depth]);
        if (numberedA !== numberedB) return numberedA ? -1 : 1;
        if (numberedA) {
          const order = collator.compare(a.names[depth], b.names[depth]);
          if (order) return order;
        }
        return ranks.get(a.keys[depth]) - ranks.get(b.keys[depth]);
      }
      return a.keys.length - b.keys.length;
    }).map(entry => entry.file);
  }
  function buildResources(rows, courseId) {
    if (!Array.isArray(rows)) throw new Error('课程资源列表格式异常，请重新扫描。');
    const nodes = new Map();
    for (const row of rows) {
      if (typeof row.id !== 'string' || !row.id || nodes.has(row.id)) throw new Error('课程资源 ID 异常或重复，未完成扫描。');
      nodes.set(row.id, row);
    }
    return sortResources(rows.filter(row => row.del !== 2 && (row.type === 6 || row.type === 9)).map(row => {
      const chapters = [];
      const chapterIds = [];
      const sortPath = [position(row.sort_position)];
      const visited = new Set([row.id]);
      let parent = row.parent_id;
      while (parent && parent !== '1' && parent !== '0') {
        if (visited.has(parent)) throw new Error('课程目录存在循环，未完成扫描。');
        visited.add(parent);
        const node = nodes.get(parent);
        if (!node) throw new Error('课程目录不完整，请重新扫描。');
        if (node.name && !(node.name === 'root' && node.parent_id === '1')) { chapters.unshift(node.name); chapterIds.unshift(node.id); sortPath.unshift(position(node.sort_position)); }
        parent = node.parent_id;
      }
      return { courseId, id: row.id, parentId: row.parent_id, name: row.name || '未命名文件',
        mime: row.mimetype || '', type: row.type, kind: row.type === 9 ? 'video' : kind(row.name, row.mimetype),
        public: row.public, download: row.download, chapters, chapterIds, sortPath, selected: false };
    }));
  }
  const filtered = (files, type) => type === 'all' ? files : files.filter(file => file.kind === type);
  function select(files, ids, selected) {
    const wanted = new Set(ids);
    for (const file of files) if (wanted.has(file.id)) file.selected = selected;
  }
  function safeSegment(value) {
    let text = String(value).normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/g, '').trim();
    if (!text || /^\.+$/.test(text)) text = '未命名';
    if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(text)) text = '_' + text;
    return text.slice(0, 100);
  }
  function filename(courseName, file, preview = false) {
    const suffix = preview ? '（预览版）.pdf' : file.name.match(/\.[a-z0-9]{1,12}$/i)?.[0] || '';
    const stem = !preview && suffix ? file.name.slice(0, -suffix.length) : file.name;
    const name = safeSegment(stem).slice(0, 100 - suffix.length) + suffix;
    return [...['小雅课程', courseName, ...file.chapters].map(safeSegment), name].join('/');
  }
  function checkUrl(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password ||
      !['oss.ai-augmented.com', 'whut.ai-augmented.com', 'vod.ai-augmented.com'].includes(url.hostname) ||
      /\.(m3u8|mpd|html?|aspx)(?:$|\/)/i.test(url.pathname)) throw new Error('来源不是已验证的文件地址，无法下载。');
    return url;
  }
  function validateFile(bytes, mime = '', type = 'other') {
    if (!bytes.length) throw new Error('文件为空，无法下载。');
    const text = new TextDecoder().decode(bytes.slice(0, 256)).trim();
    if (/^(?:<!doctype|<html|<head|<body|\{|\[|#EXTM3U|<\?xml|<MPD)/i.test(text) || /text\/html|application\/json|mpegurl|dash\+xml/i.test(mime)) throw new Error('返回了登录页、错误页或播放列表，未保存为文件。');
    const signature = (values, offset = 0) => values.every((v, i) => bytes[offset + i] === v);
    const zip = signature([80, 75, 3, 4]);
    const office = signature([208, 207, 17, 224, 161, 177, 26, 225]);
    const pdf = text.startsWith('%PDF-');
    const video = signature([102, 116, 121, 112], 4) || signature([26, 69, 223, 163]) || signature([82, 73, 70, 70]);
    if ((['ppt', 'word'].includes(type) && !zip && !office) || (type === 'pdf' && !pdf) || (type === 'video' && !video)) throw new Error('文件内容与资源类型不符，未保存。');
    return true;
  }
  // 标签页停在某门课程的课程内容页时返回课程 ID，否则返回 null。
  function courseOf(tab) {
    try {
      const url = new URL(tab?.url || '');
      return url.origin === 'https://whut.ai-augmented.com' && url.pathname.match(/^\/app\/jx-web\/mycourse\/(\d+)\/resource(?:\/|$)/)?.[1] || null;
    } catch { return null; }
  }
  const api = { kind, buildResources, sortResources, filtered, select, safeSegment, filename, checkUrl, validateFile, courseOf };
  if (typeof module !== 'undefined') module.exports = api;
  globalThis.XiaoyaResources = api;
})();
