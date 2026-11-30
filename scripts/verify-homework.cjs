// Generates deterministic visual fixtures and a 20-paper/200-question benchmark.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const H = require('../extension/homework-document.js');
const dir = path.resolve(__dirname, '../private-evidence/homework');
fs.mkdirSync(dir, { recursive: true });
const vendor = path.resolve(__dirname, '../extension/vendor');
const pdfMake = require('../extension/vendor/pdfmake.min.js');
const font = fs.readFileSync(path.join(vendor, 'NotoSansSC-Regular.ttf')).toString('base64');
pdfMake.addVirtualFileSystem({ 'NotoSC.ttf': font });
pdfMake.fonts = { NotoSC: { normal: 'NotoSC.ttf', bold: 'NotoSC.ttf', italics: 'NotoSC.ttf', bolditalics: 'NotoSC.ttf' } };
const context = vm.createContext({ Blob, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, atob, btoa, setTimeout, clearTimeout, console });
vm.runInContext(fs.readFileSync(path.join(vendor, 'docx.min.js'), 'utf8'), context);
const p = text => [{ type: 'paragraph', runs: [{ text }] }];
async function sample() {
  const runtime = process.env.CODEX_DOCUMENT_NODE_MODULES;
  if (!runtime) throw Error('Set CODEX_DOCUMENT_NODE_MODULES to the bundled workspace node_modules path.');
  const sharp = require(path.join(runtime, 'sharp'));
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="330" height="100"><rect width="330" height="100" fill="white"/><text x="15" y="65" font-size="44" font-family="serif">x² + 1 = 2</text></svg>')).png().toBuffer();
  const image = { image: 'data:image/png;base64,' + png.toString('base64'), width: 220, height: 67 };
  const q = n => ({ id: 'question_' + n, number: String(n), typeLabel: n === 1 ? '单选题' : '简答题', score: '3',
    stem: [...p(n === 1 ? '以下哪个选项描述了一个有效的正规文法产生式？' : '请说明以下公式，并结合材料给出推导过程。'), ...(n === 2 ? [{ type: 'paragraph', runs: [image] }, { type: 'code', text: 'S -> Ac | aB\nA -> ab\nB -> bc' }, { type: 'table', rows: [[p('符号'), p('含义')], [p('S'), p('开始符号')]] }] : [])],
    options: n === 1 ? ['A -> aB | b', 'A -> aA | bB', 'A -> aA | b | ab', 'A -> aA | a'].map((text, i) => ({ label: 'ABCD'[i], content: p(text) })) : [], parts: [],
    answer: { status: n === 3 ? 'unpublished' : 'available', content: p(n === 1 ? 'A' : '代入 x = 1，可得 x² + 1 = 2。') }, analysis: { status: 'available', content: p('按定义逐项核对，保留题目给定的条件。') }, mine: { status: 'available', content: p(n === 1 ? 'B' : '我的推导记录。') } });
  const batch = { createdAt: Date.UTC(2026, 10, 30), courseName: '编译原理', papers: [1, 2].map(chapter => ({ task: { name: `第${chapter}章 课后作业`, chapters: [`第${chapter}章`], courseName: '编译原理' }, questionCount: 3, questions: [q(1), q(2), q(3)] })), failed: [{ name: '第3章作业', error: '需先手动进入' }] };
  async function generate(name, batch, options) {
    const t = performance.now(), model = H.compose(batch, options);
    const pdf = Buffer.from(await (await H.pdfBlob(model, pdfMake)).arrayBuffer());
    fs.writeFileSync(path.join(dir, name + '.pdf'), pdf);
    const pdfMs = performance.now() - t;
    const wordStart = performance.now();
    const blob = await H.docxBlob(model, context.XiaoyaDocx);
    fs.writeFileSync(path.join(dir, name + '.docx'), Buffer.from(await blob.arrayBuffer()));
    return { name, papers: batch.papers.length, questions: batch.papers.reduce((n, paper) => n + paper.questionCount, 0), pdfMs: Math.round(pdfMs), docxMs: Math.round(performance.now() - wordStart), pdfBytes: pdf.length, docxBytes: blob.size, heapMB: Math.round(process.memoryUsage().heapUsed / 1048576) };
  }
  const results = [];
  results.push(await generate('appendix', batch, { answer: true, analysis: true, mine: true, layout: 'end' }));
  results.push(await generate('inline', batch, { answer: true, analysis: true, mine: false, layout: 'inline' }));
  results.push(await generate('questions-only', batch, { answer: false, analysis: false, mine: false }));
  const many = { ...batch, failed: [], papers: Array.from({ length: 20 }, (_, i) => ({ task: { name: `第${i + 1}次课后作业` }, questionCount: 10, questions: Array.from({ length: 10 }, (_, j) => q(j + 1)) })) };
  results.push(await generate('benchmark-200', many, { answer: true, analysis: true, mine: true }));
  fs.writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(results, null, 2)); console.log(JSON.stringify(results, null, 2));
}
sample().catch(error => { console.error(error); process.exitCode = 1; });
