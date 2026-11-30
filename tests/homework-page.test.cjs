const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const H = require('../extension/homework-page.js');
const task = { id: '11:31', courseId: '11', nodeId: '21', taskId: '31', name: '第二章作业', courseName: '编译原理' };
const choices = `<div class="question_single_subject" id="question_101"><label class="ant-radio-wrapper"><input type="radio" checked value="1"><span class="exam_answer_item_sequence">A.</span><div class="xy_rich_text_base">正确的产生式</div></label><label class="ant-radio-wrapper"><input type="radio" value="2"><span class="exam_answer_item_sequence">B.</span><div class="xy_rich_text_base">其他产生式</div></label></div>`;
const question = (body = choices, stem = '选出正规文法') => `<div class="question"><div class="exam_question_stem"><span class="sequence">1.</span><div class="stem_title">${stem}</div><span class="score">[单选题 3分]</span></div>${body}<div class="ext_question_operate"><span class="item">笔记</span></div></div>`;
function fixture(content = question(), extra = '', total = 1) {
  return parseHTML(`<html><body><div class="exam_steps"><div class="ant-steps-item"><div class="ant-steps-item-title">公布结果</div><div class="ant-steps-item-description">不公布</div></div></div><div id="survey_page"><h3>第二章作业</h3><div class="score_sub_title">共${total}题（3分）</div><div id="question_content">${content}</div>${extra}</div></body></html>`).document;
}
const text = value => JSON.stringify(value);
test('unpublished platform answers never come from checked student options', async () => {
  const paper = await H.read(fixture(), { task, options: { mine: true } });
  assert.equal(paper.questions.length, 1);
  assert.equal(paper.questions[0].answer.status, 'unpublished');
  assert.match(text(paper.questions[0].mine), /A/);
  assert.equal(paper.questions[0].options.length, 2);
  assert.equal(paper.questions[0].number, '1');
});
test('questions-only does not read student answers or unpublished answer structures', async () => {
  const paper = await H.read(fixture(), { task, options: { answer: false, analysis: false, mine: false } });
  assert.equal(paper.questions[0].mine, undefined);
  assert.equal(paper.questions[0].answer, undefined);
});
test('known answer containers are separate from student controls', async () => {
  const doc = fixture();
  doc.querySelector('.question').insertAdjacentHTML('beforeend', '<div class="correct_value xy_answer_text">B</div><div data-editor="exam-right-answer-description-101"><p>平台解析</p></div>');
  const paper = await H.read(doc, { task, options: { mine: true } });
  assert.match(text(paper.questions[0].answer), /B/);
  assert.match(text(paper.questions[0].analysis), /平台解析/);
  assert.match(text(paper.questions[0].mine), /A/);
});
test('unknown platform answer visibility is a reading failure, not unpublished', async () => {
  const doc = fixture(); doc.querySelector('.exam_steps').remove();
  await assert.rejects(H.read(doc, { task }), /答案.*确认|公布.*确认/);
});
test('missing, duplicate or mismatched questions fail the entire paper', async () => {
  await assert.rejects(H.read(fixture(question(), '', 2), { task }), /题数|不完整/);
  await assert.rejects(H.read(fixture(question() + question(), '', 2), { task }), /重复/);
  const doc = fixture(); doc.querySelector('.score_sub_title').remove();
  await assert.rejects(H.read(doc, { task }), /题数/);
});
test('rich content keeps paragraphs, tables, code and image order', async () => {
  const doc = fixture(question(choices, '<p>第一段 <b>重点</b></p><pre>a\n  b</pre><table><tr><th>列</th><td>值</td></tr></table><img src="/image.png"><math><mi>x</mi></math>'));
  const assets = [];
  const paper = await H.read(doc, { task, asset: async (node, kind) => { assets.push(kind); return { image: 'data:image/png;base64,aGVsbG8=', width: 100, height: 40 }; } });
  assert.deepEqual(assets, ['image', 'formula']);
  assert.match(text(paper.questions[0].stem), /table/);
  assert.match(text(paper.questions[0].stem), /a\\n  b/);
  assert.match(text(paper.questions[0].stem), /"bold":true/);
  await assert.rejects(H.read(doc, { task, asset: async () => { throw Error('图片加载失败'); } }), /图片加载失败/);
});
test('compound question keeps parent material and child identity without double counting', async () => {
  const child = question().replace('question_101', 'question_102');
  const outer = question(`<div id="question_100" class="question_composite_subject">${child}</div>`, '公共材料');
  const paper = await H.read(fixture(outer), { task });
  assert.equal(paper.questions[0].parts[0].id, 'question_102');
  assert.equal(paper.questions.length, 1);
});
test('requires manual entry rather than clicking start or submitting', async () => {
  await assert.rejects(H.read(fixture('', '<button>开始答题</button>'), { task }), /手动进入|题目/);
  await assert.rejects(H.read(fixture(question(choices, '<iframe src="/material"></iframe>')), { task }), /嵌入|不支持/);
});
test('recognized pagination is merged only when every unique question is present', async () => {
  const first = fixture(question(), '<ul class="ant-pagination"><li class="ant-pagination-next"><button>下一页</button></li></ul>', 2);
  const second = fixture(question().replace('question_101', 'question_102').replace('>1.</span>', '>2.</span>'), '<ul class="ant-pagination"><li class="ant-pagination-next ant-pagination-disabled"><button disabled>下一页</button></li></ul>', 2);
  const pages = [await H.read(first, { task, pageMode: true }), await H.read(second, { task, pageMode: true })];
  const merged = H.mergePages(pages);
  assert.equal(merged.questions.length, 2); assert.equal(merged.questions[1].number, '2');
  assert.throws(() => H.mergePages([pages[0]]), /不完整/);
  assert.throws(() => H.mergePages([pages[0], pages[0]]), /重复/);
});
test('blank multi-gap answers remain empty and populated gaps retain their positions', async () => {
  const content = question('<div id="question_101" class="question_gap_subject"><input type="text" value=""><input type="text" value=""></div>').replace('[单选题 3分]', '[填空题 3分]');
  const empty = await H.read(fixture(content), { task, options: { mine: true } });
  assert.equal(empty.questions[0].mine.status, 'empty');
  const doc = fixture(content); doc.querySelectorAll('input')[1].value = '   第二空';
  const filled = await H.read(doc, { task, options: { mine: true } });
  assert.match(text(filled.questions[0].mine), /填空 2/);
  assert.match(text(filled.questions[0].mine), /第二空/);
  assert.doesNotMatch(text(filled.questions[0].mine), /填空 1/);
});
test('choice labels without readable option content fail completeness checks', async () => {
  const doc = fixture(); doc.querySelector('.xy_rich_text_base').textContent = '';
  await assert.rejects(H.read(doc, { task }), /选项/);
});
test('ragged tables fail instead of silently losing cells', async () => {
  await assert.rejects(H.read(fixture(question(choices, '<table><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></table>')), { task }), /表格/);
});
test('known published missing fields differ from unread expanded controls', async () => {
  const doc = fixture();
  const step = doc.querySelector('.ant-steps-item'); step.classList.add('ant-steps-item-finish');
  step.querySelector('.ant-steps-item-description').textContent = '已公布';
  doc.querySelector('.ext_question_operate').insertAdjacentHTML('beforeend', '<div class="ext_operate_btn"></div>');
  const result = await H.read(doc, { task });
  assert.equal(result.questions[0].answer.status, 'missing');
  assert.equal(result.questions[0].analysis.status, 'missing');
  doc.querySelector('.ext_operate_btn').insertAdjacentHTML('beforeend', '<span class="item">展示答案</span>');
  await assert.rejects(H.read(doc, { task }), /尚未展开/);
});
test('choice variants and attachments preserve student ownership and visible filenames', async () => {
  for (const type of ['多选题', '判断题']) {
    const doc = fixture(question().replace('[单选题 3分]', `[${type} 3分]`));
    doc.querySelector('input').removeAttribute('checked');
    const result = await H.read(doc, { task, options: { mine: true } });
    assert.equal(result.questions[0].mine.status, 'empty');
    assert.equal(result.questions[0].answer.source, 'platform');
  }
  const doc = fixture(question('<div id="question_101"><a class="ant-upload-list-item-name" href="/file">我的程序.py</a></div>', '<a href="/question-file">题目数据.csv</a>').replace('[单选题 3分]', '[附件题 3分]'));
  const result = await H.read(doc, { task, options: { mine: true } });
  assert.match(text(result.questions[0].stem), /题目数据.csv/);
  assert.match(text(result.questions[0].mine), /我的程序.py/);
  assert.doesNotMatch(text(result), /href|\/file/);
});
test('answer cards, pagination identity and original numbering reject inconsistent documents', async () => {
  await assert.rejects(H.read(fixture(question(), '<div class="sheet_list"><a id="999"></a></div>'), { task }), /答题卡/);
  const page = await H.read(fixture(), { task });
  assert.throws(() => H.mergePages([]), /任何/);
  assert.throws(() => H.mergePages([page, { ...page, task: { id: 'other' } }]), /身份/);
  const doc = fixture(question(), '<ul class="ant-pagination"></ul>'); doc.querySelector('.sequence').remove();
  await assert.rejects(H.read(doc, { task, pageMode: true }), /原题号/);
});
test('sanitized reconstruction of the observed submitted page preserves six question identities', async () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures/homework-submitted-unpublished.html'), 'utf8');
  const paper = await H.read(parseHTML(html).document, { task, options: { mine: true } });
  assert.equal(paper.questionCount, 6);
  assert.equal(paper.questions.length, 6);
  assert.ok(paper.questions.every(q => q.answer.status === 'unpublished' && q.analysis.status === 'unpublished'));
  assert.equal(paper.questions[1].mine.source, 'student');
  assert.match(text(paper.questions[1].mine), /脱敏作答二/);
});
