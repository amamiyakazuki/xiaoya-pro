const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const H = require('../extension/homework-page.js');
const D = require('../extension/homework-document.js');
const task = { id: '11:31', name: '匹配题作业' };
const fixture = () => parseHTML(fs.readFileSync(path.join(__dirname, 'fixtures/homework-matching.html'), 'utf8')).document;
const read = (document, options = {}, extra = {}) => H.read(document, { task, options, ...extra });

test('published matching analysis with a KaTeX text array exports as editable text without rasterization', async () => {
  const doc = fixture();
  const source = '["个人信息保护法匹配2021年11月1日", "数据安全法匹配2021年9月1日", "网络安全法匹配2017年6月1日", "密码法匹配2020年1月1日"]';
  doc.querySelector('.question').insertAdjacentHTML('beforeend', `<div class="details_box"><div class="des_title">展示答案解析</div><div class="des_content"><p>正确匹配如下：</p><span data-testid="react-katex"><span class="katex"><span class="katex-mathml"><math><semantics><mrow>重复的无障碍内容</mrow><annotation encoding="application/x-tex"> ${source} </annotation></semantics></math></span><span class="katex-html" aria-hidden="true">重复的可见内容</span></span></span></div></div>`);
  const paper = await read(doc, {}, { asset: async () => { throw Error('公式转换返回空图像'); } });
  const analysis = JSON.stringify(paper.questions[0].analysis);
  assert.match(analysis, /个人信息保护法匹配2021年11月1日/);
  assert.doesNotMatch(analysis, /重复的/);
  const model = D.compose({ courseName: '信息安全', papers: [paper] });
  assert.doesNotThrow(() => D.pdfDefinition(model));
  const { unzipSync, strFromU8 } = require('fflate');
  const files = unzipSync(new Uint8Array(await (await D.docxBlob(model, require('docx'))).arrayBuffer()));
  assert.match(strFromU8(files['word/document.xml']), /密码法匹配2020年1月1日/);
});

test('mathematical TeX and non-text JSON retain the formula image renderer', async () => {
  for (const source of ['x^2+1', '[1,2]', '[]', 'null']) {
    const doc = parseHTML(`<span class="katex"><math><annotation encoding="application/x-tex">${source}</annotation></math></span>`).document;
    let captures = 0;
    const content = await H.rich(doc.querySelector('.katex'), async () => { captures++; return { image: 'data:image/png;base64,AA==', width: 10, height: 10 }; });
    assert.equal(captures, 1); assert.equal(content[0].runs[0].type, 'image');
  }
});

test('matching export preserves both sides and student mappings without collection controls or search text', async () => {
  const paper = await read(fixture(), { mine: true });
  const q = paper.questions[0];
  assert.equal(paper.questionCount, 1); assert.equal(q.number, '5');
  assert.deepEqual(q.match.left.map(item => item.label), ['A', 'B']);
  assert.deepEqual(q.match.right.map(item => item.label), ['a', 'b']);
  assert.match(JSON.stringify(q.match.left), /概念甲/);
  assert.match(JSON.stringify(q.match.right), /说明乙/);
  assert.match(JSON.stringify(q.mine), /A → b/); assert.match(JSON.stringify(q.mine), /B → a/);
  assert.equal(q.answer.status, 'unpublished'); assert.equal(q.analysis.status, 'unpublished');
  assert.deepEqual(q.options, []);
  assert.doesNotMatch(JSON.stringify(q), /收录|搜索词|svg|rich_text_summary/);
});

test('matching supports multiple targets, partial and empty answers, and obeys the mine switch', async () => {
  const doc = fixture();
  const choice = doc.querySelector('.ant-select-selection__choice');
  const second = choice.cloneNode(true); second.querySelector('.ant-select-selection__choice__content > span').textContent = '(a)'; choice.after(second);
  doc.querySelectorAll('.left_answer')[1].replaceChildren();
  const q = (await read(doc, { mine: true })).questions[0];
  assert.match(JSON.stringify(q.mine), /A → b、a/); assert.match(JSON.stringify(q.mine), /B → 未作答/);
  for (const answer of doc.querySelectorAll('.left_answer')) answer.replaceChildren();
  assert.equal((await read(doc, { mine: true })).questions[0].mine.status, 'empty');
  assert.equal((await read(doc, { mine: false })).questions[0].mine, undefined);
});

test('matching fails closed on missing sides, blank content, duplicate labels and unknown selected targets', async () => {
  const cases = [
    doc => doc.querySelector('.question_match_subject').classList.remove('question_match_subject'),
    doc => doc.querySelector('.right_item_panel').remove(),
    doc => doc.querySelector('.right_item_panel').after(doc.querySelector('.right_item_panel').cloneNode(true)),
    doc => doc.querySelector('.left_item_panel').replaceChildren(),
    doc => doc.querySelector('.left_content').replaceChildren(),
    doc => doc.querySelector('.right_item_panel .xy_rich_text_base').replaceChildren(),
    doc => { doc.querySelector('.right_item_panel .exam_answer_item_sequence').textContent = ''; },
    doc => { doc.querySelectorAll('.right_item_panel .exam_answer_item_sequence')[1].textContent = 'a.'; },
    doc => { doc.querySelectorAll('.left_item_panel .exam_answer_item_sequence')[1].textContent = 'A.'; },
    doc => { doc.querySelector('.ant-select-selection__choice__content > span').textContent = '(z)'; },
    doc => { doc.querySelector('.ant-select-selection__choice__content > span').remove(); },
    doc => doc.querySelector('.ant-select-selection__choice').after(doc.querySelector('.ant-select-selection__choice').cloneNode(true)),
    doc => doc.querySelector('.left_content').remove(),
    doc => doc.querySelector('.left_answer').remove()
  ];
  for (const mutate of cases) { const doc = fixture(); mutate(doc); await assert.rejects(read(doc, { mine: true }), /匹配/); }
});

test('matching exports tables and images as editable blocks before each field in a compound question', async () => {
  const doc = fixture();
  doc.querySelector('.left_content').innerHTML = '<table><tr><td>概念甲</td></tr></table><p>补充材料</p>';
  const child = doc.querySelector('.question');
  child.insertAdjacentHTML('beforebegin', '<div class="question"><div class="exam_question_stem"><span class="sequence">1.</span><div class="stem_title">组合题材料</div><span class="score">[组合题 10分]</span></div><div id="question_100" class="question_composite_subject"></div></div>');
  doc.querySelector('.question_composite_subject').append(child);
  doc.querySelector('.sheet_list').remove();
  const paper = await read(doc, { mine: true });
  assert.equal(paper.questions[0].parts[0].match.left[0].content[0].type, 'table');
  const model = D.compose({ courseName: '课程', papers: [paper] }, { mine: true });
  assert.match(JSON.stringify(model), /补充材料/); assert.match(JSON.stringify(model), /第 1（5） 题/);
});

test('unknown question types still reject instead of silently exporting an incomplete paper', async () => {
  const doc = fixture(); doc.querySelector('.score').textContent = '[未知题型 10分]';
  await assert.rejects(read(doc), /未知题型尚未适配/);
});

test('matching snapshot generates an actual PDF with the bundled Chinese font', async () => {
  const paper = await read(fixture(), { mine: true });
  const pdfMake = require('../extension/vendor/pdfmake.min.js');
  pdfMake.addVirtualFileSystem({ 'NotoSC.ttf': fs.readFileSync(path.join(__dirname, '../extension/vendor/NotoSansSC-Regular.ttf')).toString('base64') });
  pdfMake.fonts = { NotoSC: { normal: 'NotoSC.ttf', bold: 'NotoSC.ttf', italics: 'NotoSC.ttf', bolditalics: 'NotoSC.ttf' } };
  const model = D.compose({ courseName: '匹配题课程', papers: [paper] }, { mine: true });
  const pdf = Buffer.from(await (await D.pdfBlob(model, pdfMake)).arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-'); assert.match(pdf.subarray(-50).toString(), /%%EOF/);
});

test('matching rich content uses the same image reader and keeps platform fields separate from mine', async () => {
  const doc = fixture();
  doc.querySelector('.right_item_panel .xy_rich_text_base').innerHTML = '<b>说明甲</b><img src="/diagram.png">';
  doc.querySelector('.question').insertAdjacentHTML('beforeend', '<div class="details_box"><div class="des_title">答案</div><div class="des_content">A → a；B → b</div></div><div class="details_box"><div class="des_title">展示答案解析</div><div class="des_content">平台解释</div></div>');
  const assets = [];
  const q = (await read(doc, { mine: true }, { asset: async (node, kind) => { assets.push(kind); return { image: 'data:image/png;base64,aGVsbG8=', width: 10, height: 10 }; } })).questions[0];
  assert.deepEqual(assets, ['image']); assert.match(JSON.stringify(q.match.right), /"bold":true/);
  assert.match(JSON.stringify(q.answer), /A → a/); assert.match(JSON.stringify(q.mine), /A → b/);
  assert.match(JSON.stringify(q.analysis), /平台解释/);
  await assert.rejects(read(doc, {}, { asset: async () => { throw Error('匹配图片加载失败'); } }), /图片加载失败/);
});

test('matching PDF content and actual editable Word retain both groups under every answer switch and layout', async () => {
  const paper = await read(fixture(), { mine: true });
  const { unzipSync, strFromU8 } = require('fflate');
  for (let mask = 0; mask < 8; mask++) for (const layout of ['inline', 'end']) {
    const options = { answer: Boolean(mask & 1), analysis: Boolean(mask & 2), mine: Boolean(mask & 4), layout };
    const model = D.compose({ courseName: '测试课程', papers: [paper] }, options);
    const pdf = JSON.stringify(D.pdfDefinition(model));
    const bytes = new Uint8Array(await (await D.docxBlob(model, require('docx'))).arrayBuffer());
    const xml = strFromU8(unzipSync(bytes)['word/document.xml']);
    for (const content of [pdf, xml]) {
      for (const label of ['左侧匹配项', '右侧备选项', 'A. ', 'a. ', '概念甲', '说明乙']) assert.ok(content.includes(label), `${layout} ${mask}: ${label}`);
      assert.equal(content.includes('A → b'), options.mine);
      assert.equal(content.includes('平台正确'), options.answer);
      assert.equal(content.includes('平台解析'), options.analysis);
    }
  }
});
