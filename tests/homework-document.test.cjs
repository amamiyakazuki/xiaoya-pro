const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../extension/homework-document.js');
const p = text => [{ type: 'paragraph', runs: [{ text }] }];
const paper = { task: { name: '第一章', courseName: '编译原理', chapters: ['第一章'] }, questionCount: 1, questions: [{ id: 'question_1', number: '1', typeLabel: '简答题', score: '3', stem: p('问题正文'), options: [], parts: [], answer: { status: 'available', content: p('标准答案内容') }, analysis: { status: 'available', content: p('解释内容') }, mine: { status: 'available', content: p('自己的答案') } }] };

test('export title identifies the selected assignment and chapter in the heading and PDF metadata', () => {
  const first = { ...paper, task: { id: '1', name: '作业/测练', chapters: ['0 绪论', '随堂小测'] } };
  const second = { ...paper, task: { id: '2', name: '作业/测练(2)', chapters: ['2 对称加密算法', '随堂小测'] } };
  const one = H.compose({ courseName: '信息安全', papers: [first] });
  const two = H.compose({ courseName: '信息安全', papers: [second] });
  assert.equal(one.title, '信息安全－0 绪论－随堂小测－作业/测练－复习资料');
  assert.notEqual(one.title, two.title);
  assert.match(two.title, /2 对称加密算法.*作业\/测练\(2\)/);
  assert.equal(two.blocks[0].runs[0].text, two.title);
  assert.equal(H.pdfDefinition(two).info.title, two.title);
  const combined = H.compose({ courseName: '信息安全', papers: [first, second] });
  assert.match(combined.title, /作业汇总.*共2份/);
  assert.match(combined.title, /0 绪论.*2 对称加密算法/);
});

test('export titles deduplicate chapter names, label partial output and handle missing metadata', () => {
  assert.equal(H.compose({ courseName: '编译原理', papers: [paper] }).title, '编译原理－第一章－复习资料');
  const partial = H.compose({ courseName: '编译原理', papers: [paper], failed: [{ name: '第二章', error: '未读取' }] });
  assert.match(partial.title, /第一章.*部分导出/); assert.doesNotMatch(partial.title, /第二章/);
  const unnamed = { ...paper, task: {} };
  assert.equal(H.compose({ papers: [unnamed] }).title, '当前课程－未命名作业－复习资料');
  assert.equal(H.compose({ papers: [{ ...unnamed, title: '平台标题' }] }).title, '当前课程－平台标题－复习资料');
});

test('long export titles stay bounded and distinguish batches with identical visible prefixes', async () => {
  const first = { ...paper, task: { id: '1', name: '很长的作业标题'.repeat(20), chapters: ['很长的章节名称'.repeat(20)] } };
  const second = { ...paper, task: { id: '2', name: '第二份作业' } };
  const third = { ...paper, task: { id: '3', name: '第三份作业' } };
  const courseName = '很长的课程名称'.repeat(20);
  const one = H.compose({ courseName, papers: [first, second] });
  const two = H.compose({ courseName, papers: [first, third] });
  assert.ok(one.title.length <= 88); assert.ok(two.title.length <= 88);
  assert.notEqual(one.title, two.title);
  assert.equal(one.title, H.compose({ courseName, papers: [first, second] }).title);
  assert.match(one.title, /作业汇总（共2份）/);
  const { unzipSync, strFromU8 } = require('fflate');
  const files = unzipSync(new Uint8Array(await (await H.docxBlob(one, require('docx'))).arrayBuffer()));
  assert.ok(strFromU8(files['docProps/core.xml']).includes(one.title));
  assert.ok(strFromU8(files['word/document.xml']).includes(one.title));
});
test('both exporters use one projected document and do not leak excluded answers', () => {
  const model = H.compose({ courseName: '编译原理', papers: [paper], failed: [] }, { answer: false, analysis: false, mine: false });
  assert.match(JSON.stringify(model), /问题正文/);
  assert.doesNotMatch(JSON.stringify(model), /标准答案内容|解释内容|自己的答案/);
  assert.doesNotMatch(JSON.stringify(H.pdfDefinition(model)), /标准答案内容|解释内容|自己的答案/);
});
test('appendix and inline answer placement preserve assignment/number mapping', () => {
  const batch = { courseName: '编译原理', papers: [paper], failed: [{ name: '第二章', error: '需先手动进入' }] };
  const model = H.compose(batch, { answer: true, analysis: true, mine: true, layout: 'end' });
  assert.match(JSON.stringify(model), /未包含.*第二章/);
  assert.match(JSON.stringify(model), /答案与解析/);
  assert.ok(JSON.stringify(model).indexOf('问题正文') < JSON.stringify(model).indexOf('标准答案内容'));
  assert.doesNotMatch(JSON.stringify(H.compose(batch, { answer: true, layout: 'inline' })), /答案与解析/);
});
test('Word produces actual OOXML with editable text and embedded images', async () => {
  const docx = require('docx');
  const blob = await H.docxBlob(H.compose({ courseName: '编译原理', papers: [paper] }, { answer: true }), docx);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 4)], [80, 75, 3, 4]);
  const { unzipSync, strFromU8 } = require('fflate');
  const files = unzipSync(bytes);
  const xml = strFromU8(files['word/document.xml']);
  assert.match(xml, /问题正文/); assert.match(xml, /标准答案内容/); assert.match(xml, /w:pgSz/);
});
test('real PDF and Word generators preserve tables/code/images and exclude answer content', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const image = { image: 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'fixtures/homework-image.png')).toString('base64'), width: 30, height: 20 };
  const rich = structuredClone(paper);
  rich.questions[0].stem.push({ type: 'code', text: 'S -> Ac\nA -> ab' }, { type: 'table', rows: [[p('列一'), p('列二')], [p('值一'), p('值二')]] }, { type: 'paragraph', runs: [image, { text: '重点', bold: true, italic: true, underline: true, script: 'sup' }] });
  rich.questions[0].parts = [{ ...structuredClone(paper.questions[0]), id: 'question_2' }];
  const model = H.compose({ courseName: '编译原理', papers: [rich] }, { answer: false, analysis: false, mine: false });
  const pdfMake = require('../extension/vendor/pdfmake.min.js');
  pdfMake.addVirtualFileSystem({ 'NotoSC.ttf': fs.readFileSync(path.resolve(__dirname, '../extension/vendor/NotoSansSC-Regular.ttf')).toString('base64') });
  pdfMake.fonts = { NotoSC: { normal: 'NotoSC.ttf', bold: 'NotoSC.ttf', italics: 'NotoSC.ttf', bolditalics: 'NotoSC.ttf' } };
  const pdf = Buffer.from(await (await H.pdfBlob(model, pdfMake)).arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const parsed = await require('../extension/vendor/pdf-lib.min.js').PDFDocument.load(pdf);
  assert.ok(parsed.getPageCount() >= 1);
  const blob = await H.docxBlob(model, require('docx'));
  const { unzipSync, strFromU8 } = require('fflate'), files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const xml = strFromU8(files['word/document.xml']);
  assert.match(xml, /w:tbl/); assert.match(xml, /列一/); assert.match(xml, /wp:inline/);
  assert.doesNotMatch(xml, /标准答案内容|解释内容|自己的答案/);
  assert.ok(Object.keys(files).some(key => /^word\/media\/.*png$/.test(key)));
  assert.throws(() => H.imageSize({ image: '', width: 1, height: 1 }), /图片/);
  assert.throws(() => H.compose({ papers: [] }), /没有/);
});
test('PDF generation reports synchronous and asynchronous library errors', async () => {
  const model = { title: '资料', blocks: [] };
  await assert.rejects(H.pdfBlob(model, { createPdf() { throw Error('字体无效'); } }), /字体无效/);
  const { EventEmitter } = require('node:events'), stream = new EventEmitter();
  stream.end = () => stream.emit('error', Error('生成失败'));
  await assert.rejects(H.pdfBlob(model, { createPdf: () => ({ getStream: () => stream }) }), /生成失败/);
});
test('PDF keeps short headings and answer labels with their first content block', () => {
  const model = H.compose({ courseName: '编译原理', papers: [paper] }, { answer: true, analysis: true, layout: 'inline' });
  const definition = H.pdfDefinition(model);
  assert.ok(definition.content.some(node => node.unbreakable && JSON.stringify(node.stack).includes('平台正确') && JSON.stringify(node.stack).includes('标准答案内容')));
});
test('every content-switch combination removes excluded fields in both layouts and editable Word XML', async () => {
  const { unzipSync, strFromU8 } = require('fflate');
  const fields = [['answer', '标准答案内容'], ['analysis', '解释内容'], ['mine', '自己的答案']];
  for (let mask = 0; mask < 8; mask++) for (const layout of ['end', 'inline']) {
    const options = Object.fromEntries(fields.map(([key], index) => [key, Boolean(mask & (1 << index))]));
    const model = H.compose({ courseName: '编译原理', papers: [paper] }, { ...options, layout });
    const pdfContent = JSON.stringify(H.pdfDefinition(model));
    const bytes = new Uint8Array(await (await H.docxBlob(model, require('docx'))).arrayBuffer());
    const xml = strFromU8(unzipSync(bytes)['word/document.xml']);
    for (const [key, content] of fields) {
      assert.equal(pdfContent.includes(content), options[key], `PDF mask=${mask} layout=${layout} field=${key}`);
      assert.equal(xml.includes(content), options[key], `Word mask=${mask} layout=${layout} field=${key}`);
    }
  }
});
