const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../extension/resources.js');

const course = '7056040204699702446';
function tree() {
  return [
    { id: '7000000000000000001', parent_id: '1', name: 'root', type: 1 },
    { id: '7000000000000000002', parent_id: '7000000000000000001', name: '第一章', type: 1 },
    { id: '7000000000000000003', parent_id: '7000000000000000002', name: '讲义.ppt', type: 6, public: 2, download: 1 },
    { id: '7000000000000000004', parent_id: '7000000000000000002', name: '讲义.ppt', type: 6, public: 2, download: 2 },
    { id: '7000000000000000005', parent_id: '7000000000000000002', name: '测验', type: 7 },
    { id: '7000000000000000006', parent_id: '7000000000000000002', name: '课堂.mp4', type: 9, is_task: true },
    { id: '7000000000000000007', parent_id: '7000000000000000002', name: '附件.zip', type: 6 }
  ];
}
test('course tree preserves long string IDs, same names, visibility states and task videos', () => {
  const files = R.buildResources(tree(), course);
  assert.equal(files.length, 4);
  assert.deepEqual(files.map(r => r.id), ['7000000000000000003', '7000000000000000004', '7000000000000000006', '7000000000000000007']);
  assert.deepEqual(files[0].chapters, ['第一章']);
  assert.deepEqual(files[0].chapterIds, ['7000000000000000002']);
  assert.equal(files[0].kind, 'ppt');
  assert.equal(files[2].kind, 'video');
  assert.equal(files[3].kind, 'other');
  assert.equal(files[0].download, 1);
  assert.equal(files[1].download, 2);
  assert.ok(files.every(r => r.selected === false));
});
test('resource order follows each ancestor position rather than shuffled API file order', () => {
  const rows = [
    { id: 'b2', parent_id: 'b', name: '2.2.ppt', type: 6, sort_position: 2 },
    { id: 'a2', parent_id: 'nested', name: '1.2.ppt', type: 6, sort_position: '20' },
    { id: 'root', parent_id: '1', name: 'root', type: 1 },
    { id: 'b', parent_id: 'root', name: '第2章', type: 1, sort_position: '2' },
    { id: 'nested', parent_id: 'a', name: '教学课件', type: 1, sort_position: 0 },
    { id: 'a', parent_id: 'root', name: '第1章', type: 1, sort_position: 1 },
    { id: 'b1', parent_id: 'b', name: '2.1.ppt', type: 6, sort_position: 1 },
    { id: 'a1', parent_id: 'nested', name: '1.10.ppt', type: 6, sort_position: 10 }
  ];
  const before = structuredClone(rows);
  const files = R.buildResources(rows, course);
  assert.deepEqual(files.map(file => file.id), ['a1', 'a2', 'b1', 'b2']);
  assert.deepEqual(files[0].sortPath, [1, 0, 10]);
  assert.deepEqual(rows, before, 'sorting must not mutate the API response');
});

test('cached resources without positions use natural chapter and numbered file order', () => {
  const files = [5, 3, 2, 6, 7, 1, 4, 10].map(chapter => ({ id: `f${chapter}`, name: '讲义.ppt', chapters: [`第${chapter}章`], chapterIds: [`c${chapter}`] }));
  files.push({ id: 'f3-10', name: '3.10.ppt', chapters: ['第3章'], chapterIds: ['c3'] }, { id: 'f3-2', name: '3.2.ppt', chapters: ['第3章'], chapterIds: ['c3'] });
  const sorted = R.sortResources(files);
  assert.deepEqual([...new Set(sorted.map(file => file.chapters[0]))], ['第1章', '第2章', '第3章', '第4章', '第5章', '第6章', '第7章', '第10章']);
  assert.deepEqual(sorted.filter(file => file.id.startsWith('f3-')).map(file => file.name), ['3.2.ppt', '3.10.ppt']);
  assert.equal(files[0].id, 'f5');
});

test('platform positions take priority over names and equal or absent positions stay stable', () => {
  const files = [
    { id: 'b', name: '2.ppt', chapters: ['第2章'], sortPath: [0, 1] },
    { id: 'a', name: '1.ppt', chapters: ['第1章'], sortPath: [1, 1] }
  ];
  assert.deepEqual(R.sortResources(files).map(file => file.id), ['b', 'a']);
  const plain = [{ id: 'a', name: '讲义.ppt', chapters: [], sortPath: [null] }, { id: 'b', name: '附件.ppt', chapters: [], sortPath: [null] }];
  assert.deepEqual(R.sortResources(plain).map(file => file.id), ['a', 'b']);
});

test('partial positions have a consistent order and equal platform positions preserve source order', () => {
  const files = [
    { id: 'a', name: '讲义', chapters: ['第9章'], sortPath: [1, null] },
    { id: 'b', name: '讲义', chapters: ['第2章'], sortPath: [2, null] },
    { id: 'c', name: '讲义', chapters: ['第1章'], sortPath: [null, null] }
  ];
  assert.deepEqual(R.sortResources(files).map(file => file.id), ['a', 'b', 'c']);
  const equal = files.slice(0, 2).map(file => ({ ...file, sortPath: [0, 0] }));
  assert.deepEqual(R.sortResources(equal).map(file => file.id), ['a', 'b']);
  for (const invalid of ['', 'invalid', Infinity, false]) {
    assert.deepEqual(R.buildResources([{ id: 'file', type: 6, sort_position: invalid }], course)[0].sortPath, [null]);
  }
});

test('invalid, duplicate, unsafe numeric IDs, orphan and circular trees fail instead of reporting full scan', () => {
  for (const rows of [null, [...tree(), tree()[2]], [{ id: 7000000000000000003, type: 6 }], [{ id: 'f', parent_id: 'missing', name: 'a.pdf', type: 6 }], [{ id: 'a', parent_id: 'b', type: 1 }, { id: 'b', parent_id: 'a', type: 1 }, { id: 'f', parent_id: 'a', type: 6 }]]) {
    assert.throws(() => R.buildResources(rows, course));
  }
  assert.deepEqual(R.buildResources([], course), []);
  assert.equal(R.buildResources([{ id: 'f', type: 6, name: 'deleted.pdf', del: 2 }], course).length, 0);
  assert.equal(R.buildResources([{ id: 'f', type: 6 }], course)[0].name, '未命名文件');
  assert.equal(R.kind(), 'other');
});
test('classification uses filenames and MIME types without treating links or surveys as attachments', () => {
  for (const [name, mime, expected] of [['x.PPTX', '', 'ppt'], ['x', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'word'], ['x.doc', '', 'word'], ['x', 'application/pdf', 'pdf'], ['x', 'video/mp4', 'video'], ['x.txt', '', 'other']]) assert.equal(R.kind(name, mime), expected);
});
test('filter selection preserves hidden selections and section selection stays in its chapter', () => {
  const files = R.buildResources(tree(), course);
  files[2].selected = true;
  const visible = R.filtered(files, 'ppt');
  R.select(files, visible.map(r => r.id), true);
  assert.equal(files.filter(r => r.selected).length, 3);
  R.select(files, [files[0].id], false);
  assert.equal(files[2].selected, true);
  assert.equal(R.filtered(files, 'all').length, 4);
});
test('safe filenames retain chapter hierarchy and distinguish preview PDF', () => {
  const file = R.buildResources(tree(), course)[0];
  assert.equal(R.filename('编译/原理', file), '小雅课程/编译_原理/第一章/讲义.ppt');
  assert.equal(R.filename('编译原理', file, true), '小雅课程/编译原理/第一章/讲义.ppt（预览版）.pdf');
  for (const name of ['..', '.', 'CON', 'nul.txt', 'a\u0000b', 'a:b?', '  ']) assert.ok(!/[\\/:?\u0000]/.test(R.safeSegment(name)));
  assert.match(R.filename('课程', { ...file, name: '长'.repeat(160) + '.pptx' }), /\.pptx$/);
  assert.match(R.filename('课程', { ...file, name: '长'.repeat(160) + '.pptx' }, true), /（预览版）\.pdf$/);
  assert.equal(R.filename('课程', { ...file, name: 'README', chapters: [] }), '小雅课程/课程/README');
});
test('file validation rejects HTML, JSON, playlists, empty files and wrong signatures', () => {
  const bytes = s => Uint8Array.from(Buffer.from(s, 'binary'));
  for (const content of ['<!doctype html>login', '{"error":"login"}', '#EXTM3U\n', '']) assert.throws(() => R.validateFile(bytes(content), 'application/octet-stream', 'ppt'));
  assert.throws(() => R.validateFile(bytes('%PDF-1.7'), 'application/pdf', 'ppt'));
  assert.equal(R.validateFile(bytes('%PDF-1.7'), 'application/pdf', 'pdf'), true);
  assert.equal(R.validateFile(bytes('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'), '', 'ppt'), true);
  assert.equal(R.validateFile(bytes('PK\x03\x04document'), '', 'word'), true);
  assert.equal(R.validateFile(bytes('\0\0\0\x18ftypisom'), 'video/mp4', 'video'), true);
});
test('download URLs require observed source domains and reject pages, blob and internal hosts', () => {
  assert.equal(R.checkUrl('https://vod.ai-augmented.com/original/workflow/class.mp4').hostname, 'vod.ai-augmented.com');
  assert.equal(R.checkUrl('https://oss.ai-augmented.com/path/file.ppt?signature=private').hostname, 'oss.ai-augmented.com');
  for (const url of ['blob:https://whut.ai-augmented.com/id', 'http://localhost/a', 'https://evil.example/a', 'https://oss.ai-augmented.com.evil.example/a', 'https://oss.ai-augmented.com/x.m3u8', 'https://x1.ow365.cn/owview/p/pv.aspx']) assert.throws(() => R.checkUrl(url));
});
