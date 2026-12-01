(function (root) {
  'use strict';
  const p = (text, extra = {}) => ({ type: 'paragraph', runs: [{ text }], ...extra });
  const heading = (text, level = 1, pageBreak = false) => p(text, { heading: level, pageBreak });
  const missing = { unpublished: '平台未公布', missing: '平台未提供', empty: '未作答' };
  const date = value => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(value || Date.now()));
  function exportTitle(batch) {
    const course = batch.courseName || '当前课程';
    const labels = batch.papers.map(paper => [...new Set([...(paper.task.chapters || []), paper.task.name || paper.title || '未命名作业'].map(value => value.trim()).filter(Boolean))].join('－'));
    const summary = batch.papers.length > 1 ? `作业汇总（共${batch.papers.length}份）－` : '';
    const suffix = `－复习资料${batch.failed?.length ? '（部分导出）' : ''}`;
    const full = `${course}－${summary}${labels.join('、')}${suffix}`;
    if (full.length <= 88) return full;
    // Keep long exports readable while distinguishing selections whose visible
    // names share the same prefix. Full task names remain in the document body.
    const identity = full + JSON.stringify(batch.papers.map(paper => [paper.task.id, paper.task.taskId, paper.task.nodeId]));
    let hash = 2166136261;
    for (let i = 0; i < identity.length; i++) hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
    return `${course.slice(0, 20)}－${summary}${labels[0].slice(0, 30)}…－${(hash >>> 0).toString(16).padStart(8, '0')}${suffix}`;
  }
  function compose(batch, options = {}) {
    options = { answer: true, analysis: true, mine: false, layout: 'end', ...options };
    if (!batch.papers?.length) throw Error('没有可导出的完整作业。');
    const title = exportTitle(batch);
    const blocks = [heading(title), p(`导出日期：${date(batch.createdAt)}　作业：${batch.papers.length} 份　题目：${batch.papers.reduce((n, paper) => n + paper.questionCount, 0)} 题`), heading('作业目录', 2)];
    batch.papers.forEach((paper, i) => blocks.push(p(`${i + 1}. ${paper.task.name}（${paper.questionCount} 题）`)));
    if (batch.failed?.length) {
      blocks.push(p(`本资料为部分导出，包含上列 ${batch.papers.length} 份作业。`));
      for (const row of batch.failed) blocks.push(p(`未包含：${row.name}；原因：${row.error}`));
    }
    const answers = [];
    function fields(q, target) {
      for (const [key, label] of [['answer', '平台正确／参考答案'], ['analysis', '平台解析'], ['mine', '我的作答']]) {
        if (!options[key]) continue;
        const value = q[key];
        if (!value) throw Error(`${q.number} 题的${label}尚未读取，请重新读取作业。`);
        target.push(p(`${label}：`, { bold: true, keepNext: true }));
        if (value.status === 'available') target.push(...value.content);
        else target.push(p(missing[value.status] || '读取失败'));
      }
    }
    function question(q, target, prefix = '') {
      const number = prefix ? `${prefix}（${q.number}）` : q.number;
      target.push(p(`${number}. ${q.typeLabel}${q.score ? `（${q.score} 分）` : ''}`, { bold: true, keepNext: true }));
      target.push(...q.stem);
      function optionBlocks(options) {
        for (const option of options) {
          const [first, ...rest] = option.content;
          if (first?.type === 'paragraph') target.push({ ...first, runs: [{ text: `${option.label}. ` }, ...first.runs] }, ...rest);
          else target.push(p(`${option.label}.`, { keepNext: true }), ...option.content);
        }
      }
      optionBlocks(q.options);
      if (q.match) {
        target.push(p('左侧匹配项', { bold: true, keepNext: true })); optionBlocks(q.match.left);
        target.push(p('右侧备选项', { bold: true, keepNext: true })); optionBlocks(q.match.right);
      }
      if (q.parts?.length) for (const part of q.parts) question(part, target, number);
      else if (options.layout === 'inline') fields(q, target);
      else if (options.answer || options.analysis || options.mine) { answers.push(p(`第 ${number} 题`, { bold: true, keepNext: true })); fields(q, answers); }
    }
    for (const [index, paper] of batch.papers.entries()) {
      blocks.push(heading(paper.task.name, 1, index > 0));
      if (paper.task.chapters?.length) blocks.push(p(paper.task.chapters.join(' / ')));
      if (options.layout !== 'inline' && (options.answer || options.analysis || options.mine)) answers.push(heading(paper.task.name, 2));
      for (const q of paper.questions) question(q, blocks);
    }
    if (answers.length) blocks.push(heading('答案与解析', 1, true), ...answers);
    return { title, blocks };
  }
  function imageSize(run, width = 475, height = 650) {
    if (!run.width || !run.height || !run.image?.startsWith('data:image/')) throw Error('导出图片缺少内容或尺寸。');
    const scale = Math.min(1, width / run.width, height / run.height);
    return [Math.max(1, run.width * scale), Math.max(1, run.height * scale)];
  }
  function pdfDefinition(model) {
    function convert(block) {
      if (block.type === 'table') return { table: { dontBreakRows: true, headerRows: 1, keepWithHeaderRows: Math.min(1, block.rows.length - 1), widths: Array(block.rows[0].length).fill('*'), body: block.rows.map(row => row.map(cell => ({ stack: cell.flatMap(convert), margin: [4, 4] }))) }, layout: { hLineColor: () => '#d9d9d9', vLineColor: () => '#d9d9d9' }, margin: [0, 6, 0, 8] };
      if (block.type === 'code') return { text: block.text, preserveLeadingSpaces: true, fontSize: 10, margin: [8, 4, 0, 8] };
      const result = []; let runs = [];
      const flush = () => {
        if (!runs.length) return;
        result.push({ text: runs, fontSize: block.heading ? (block.heading === 1 ? 18 : 14) : 12, bold: Boolean(block.bold || block.heading), margin: [0, block.heading ? 10 : 2, 0, block.heading ? 8 : 5], pageBreak: block.pageBreak && !result.length ? 'before' : undefined, headlineLevel: block.heading || (block.keepNext ? 3 : undefined) }); runs = [];
      };
      for (const run of block.runs || []) {
        if (run.image) { flush(); const [width, height] = imageSize(run); result.push({ image: run.image, width, height, margin: [0, 4, 0, 6] }); }
        else runs.push({ text: run.text || '', bold: run.bold || block.bold || Boolean(block.heading), italics: run.italic, decoration: run.underline ? 'underline' : undefined, sup: run.script === 'sup', sub: run.script === 'sub' });
      }
      flush(); return result;
    }
    const nodes = model.blocks.flatMap(convert), content = [];
    const plain = node => typeof node?.text === 'string' ? node.text : Array.isArray(node?.text) ? node.text.map(run => run.text || '').join('') : null;
    for (let i = 0; i < nodes.length; i++) {
      let end = i;
      if (nodes[i].headlineLevel) {
        while (nodes[end]?.headlineLevel && (end === i || !nodes[end].pageBreak)) end++;
        const text = plain(nodes[end]);
        const length = nodes.slice(i, end).reduce((n, node) => n + (plain(node)?.length || 0), 0);
        // Only keep bounded text together. Large stems and images remain free to
        // span pages; short question headings/answer labels cannot be orphaned.
        if (text !== null && !nodes[end].pageBreak && text.length + length < 600 && text.split('\n').length <= 8) {
          const stack = nodes.slice(i, end + 1).map(node => ({ ...node, headlineLevel: undefined, pageBreak: undefined }));
          content.push({ stack, unbreakable: true, pageBreak: nodes[i].pageBreak }); i = end; continue;
        }
      }
      content.push(nodes[i]);
    }
    return { info: { title: model.title, creator: '小雅助手 Pro' }, pageSize: 'A4', pageMargins: [56, 48, 56, 48], defaultStyle: { font: 'NotoSC', fontSize: 12, lineHeight: 1.35, color: '#000000' },
      content, footer: (current, total) => ({ text: `${current} / ${total}`, alignment: 'center', fontSize: 9, margin: [0, 12] }),
      pageBreakBefore: (current, following, next, previous) => Boolean(current.headlineLevel && !following.length && previous.length && next.length) };
  }
  async function docxBlob(model, D) {
    const { Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, WidthType, HeadingLevel, Footer, PageNumber } = D;
    function convert(block) {
      if (block.type === 'table') return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: block.rows.map(row => new TableRow({ children: row.map(cell => new TableCell({ margins: { top: 80, bottom: 80, left: 100, right: 100 }, children: cell.map(convert) })) })), borders: Object.fromEntries(['top', 'bottom', 'left', 'right', 'insideHorizontal', 'insideVertical'].map(side => [side, { style: 'single', size: 4, color: 'D9D9D9' }])) });
      if (block.type === 'code') return new Paragraph({ children: block.text.split('\n').flatMap((line, index) => [new TextRun({ text: line, break: index ? 1 : undefined, size: 20 })]), spacing: { after: 140 } });
      const children = [];
      for (const run of block.runs || []) {
        if (run.image) {
          const [width, height] = imageSize(run, 630, 860);
          children.push(new ImageRun({ type: 'png', data: run.image, transformation: { width, height }, altText: { title: '题目图片或公式', description: '导出自可见作业内容', name: '题目图片' } }));
        } else {
          for (const [i, line] of (run.text || '').split('\n').entries()) children.push(new TextRun({ text: line, break: i ? 1 : undefined, bold: Boolean(run.bold || block.bold || block.heading), italics: run.italic, underline: run.underline ? {} : undefined, superScript: run.script === 'sup', subScript: run.script === 'sub' }));
        }
      }
      return new Paragraph({ children, heading: block.heading ? (block.heading === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2) : undefined, pageBreakBefore: block.pageBreak, keepNext: Boolean(block.keepNext || block.heading), spacing: { after: block.heading ? 180 : 100, line: 330 } });
    }
    const doc = new Document({ title: model.title, creator: '小雅助手 Pro', styles: { default: { document: { run: { font: 'Noto Sans SC', size: 24, color: '000000' } }, heading1: { run: { font: 'Noto Sans SC', size: 36, bold: true, color: '000000' } }, heading2: { run: { font: 'Noto Sans SC', size: 28, bold: true, color: '000000' } } } }, sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 960, bottom: 960, left: 1120, right: 1120 } } }, footers: { default: new Footer({ children: [new Paragraph({ alignment: 'center', children: [new TextRun({ children: [PageNumber.CURRENT], size: 18 })] })] }) }, children: model.blocks.map(convert) }] });
    return Packer.toBlob(doc);
  }
  function pdfBlob(model, pdfMake) {
    let timer;
    return new Promise((resolve, reject) => {
      let stream;
      timer = setTimeout(() => { stream?.destroy?.(); reject(Error('PDF 生成超时，请减少本次导出的作业。')); }, 120000);
      try {
        stream = pdfMake.createPdf(pdfDefinition(model)).getStream();
        const chunks = [];
        stream.on('data', chunk => chunks.push(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' })));
        stream.end();
      } catch (error) { reject(error); }
    }).finally(() => clearTimeout(timer));
  }
  root.XiaoyaHomeworkDocument = { compose, pdfDefinition, pdfBlob, docxBlob, imageSize, date };
  if (typeof module !== 'undefined') module.exports = root.XiaoyaHomeworkDocument;
})(globalThis);
