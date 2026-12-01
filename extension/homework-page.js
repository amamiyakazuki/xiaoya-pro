(function (root) {
  'use strict';
  const defaults = { answer: true, analysis: true, mine: false, layout: 'end', format: 'pdf' };
  const own = (node, selector) => [...node.querySelectorAll(selector)].filter(el => el.closest('.question') === node);
  const text = node => (node?.textContent || '').replace(/\u00a0/g, ' ').trim();
  const fail = reason => { throw Error(reason); };
  const paragraph = value => [{ type: 'paragraph', runs: [{ text: value }] }];
  function unpublished(document) {
    return [...document.querySelectorAll('.exam_steps .ant-steps-item,.survey_steps .ant-steps-item')].some(step =>
      text(step.querySelector('.ant-steps-item-title')) === '公布结果' && (/不公布|未公布|尚未公布/.test(text(step.querySelector('.ant-steps-item-description'))) || step.classList.contains('ant-steps-item-wait')));
  }
  // This is an export representation, independent of the AI input schema and limits.
  async function rich(node, asset) {
    let visited = 0;
    async function walk(el, style = {}) {
      if (++visited > 60000) fail('题目结构过大，无法完整导出。');
      if (el.nodeType === 3) return [{ text: el.textContent.replace(/\u00a0/g, ' '), ...style }];
      if (el.nodeType !== 1 || el.matches('script,style,button,input,textarea,select,.xiaoya-ai-float,.ext_question_operate,[hidden]')) return [];
      if (el.matches('video,audio,iframe,object,embed')) fail('题目包含尚不支持的音视频或嵌入材料。');
      if (el.matches('.katex')) {
        const source = text(el.querySelector('annotation[encoding="application/x-tex"]'));
        // The platform also wraps plain JSON text lists in KaTeX. Keep their
        // complete source editable and avoid duplicate MathML/visual text.
        try {
          const value = JSON.parse(source);
          if (Array.isArray(value) && value.length && value.every(item => typeof item === 'string')) return [{ text: source, ...style }];
        } catch { /* Mathematical TeX continues through the formula renderer. */ }
      }
      if (el.matches('img,svg,canvas,math,.katex,.MathJax,.mathjax,math-field,[data-latex],[data-tex]')) {
        if (!asset) fail('图片或公式读取器不可用。');
        return [{ ...(await asset(el, el.matches('img') ? 'image' : 'formula')), type: 'image' }];
      }
      if (el.matches('table')) {
        const rows = [];
        for (const tr of [...el.querySelectorAll('tr')].filter(tr => tr.closest('table') === el)) {
          const cells = [];
          for (const cell of tr.children) cells.push(await rich(cell, asset));
          rows.push(cells);
        }
        if (!rows.length || rows.some(row => !row.length || row.length !== rows[0].length) || el.querySelector('[rowspan]:not([rowspan="1"]),[colspan]:not([colspan="1"])')) fail('表格含合并单元格或结构不完整，暂不能可靠导出。');
        return [{ type: 'table', rows }];
      }
      if (el.matches('br')) return [{ text: '\n', ...style }];
      const next = { ...style };
      if (el.matches('b,strong') || /font-weight:\s*(?:bold|[6-9]00)/.test(el.getAttribute('style') || '')) next.bold = true;
      if (el.matches('i,em')) next.italic = true;
      if (el.matches('u')) next.underline = true;
      if (el.matches('sup,sub')) next.script = el.localName;
      const children = [];
      for (const child of el.childNodes) children.push(...await walk(child, next));
      if (el.matches('pre')) return [{ type: 'code', text: el.textContent }];
      if (el.matches('p,div,li,figure,h1,h2,h3,h4,tr') && children.length) return [{ type: 'group', children }];
      return children;
    }
    function blocks(items) {
      const result = []; let runs = [];
      const flush = () => { if (runs.some(run => run.image || run.text?.trim())) result.push({ type: 'paragraph', runs }); runs = []; };
      for (const item of items) {
        if (item.type === 'group') { flush(); result.push(...blocks(item.children)); }
        else if (['table', 'code'].includes(item.type)) { flush(); result.push(item); }
        else runs.push(item);
      }
      flush(); return result;
    }
    return blocks(await walk(node));
  }
  async function read(document, { task, options = defaults, asset, pageMode = false } = {}) {
    options = { ...defaults, ...options };
    const container = document.querySelector('#question_content');
    const nodes = [...(container?.querySelectorAll('.question') || [])].filter(node => !node.parentElement?.closest('.question'));
    if (!nodes.length) fail('题目未显示；若页面要求开始答题，请先手动进入后再导出。');
    const totals = [...new Set([...document.querySelectorAll('#survey_page .score_sub_title')].map(el => Number(text(el).match(/^共\s*(\d+)\s*题/)?.[1])).filter(n => n > 0))];
    if (totals.length !== 1) fail('无法确认平台总题数，请打开卷面情况后重试。');
    const paginated = pageMode && document.querySelectorAll('#survey_page .ant-pagination').length === 1;
    const seen = new Set();
    const hiddenAnswers = unpublished(document);
    async function field(node, kind) {
      if (!options[kind]) return undefined;
      const selectors = kind === 'answer' ? '.correct_value' : '[data-editor^="exam-right-answer-description-"],[id^="exam-right-answer-description-"],[data-editor-name^="exam-right-answer-description-"]';
      let matches = own(node, selectors);
      const boxes = own(node, '.details_box').filter(box => !box.classList.contains('hide') && text(box.querySelector('.des_title')) === (kind === 'answer' ? '答案' : '展示答案解析'));
      if (boxes.length) matches = boxes.map(box => box.querySelector('.des_content')).filter(Boolean);
      // Draft editorName appears on data-editor-name/id in different platform releases.
      if (!matches.length && kind === 'analysis') matches = own(node, '.homework-platform-analysis');
      if (matches.length) {
        const content = [];
        for (const match of matches.filter(el => !matches.some(other => other !== el && other.contains(el)))) content.push(...await rich(match, asset));
        return { status: content.length ? 'available' : 'missing', content, source: 'platform' };
      }
      if (hiddenAnswers) return { status: 'unpublished', content: [], source: 'platform' };
      // A visible platform toggle without its content means loading/adapter failure.
      const controls = own(node, '.ext_question_operate .item');
      if (controls.some(el => text(el) === (kind === 'answer' ? '展示答案' : '展示答案解析'))) fail(`平台${kind === 'answer' ? '答案' : '解析'}尚未展开或读取失败。`);
      if (document.querySelector('.exam_steps,.survey_steps') && !document.querySelector('.exam_steps .ant-steps-item-error,.survey_steps .ant-steps-item-error')) {
        const published = [...document.querySelectorAll('.exam_steps .ant-steps-item,.survey_steps .ant-steps-item')].some(step => text(step.querySelector('.ant-steps-item-title')) === '公布结果' && step.classList.contains('ant-steps-item-finish'));
        if (published && own(node, '.ext_question_operate .ext_operate_btn').length) return { status: 'missing', content: [], source: 'platform' };
      }
      fail('平台答案公布状态无法确认，请进入正式作业页核对后重试。');
    }
    async function parse(node, index, depth = 0) {
      const subjects = own(node, '[id^="question_"]').filter(el => /^question_\d+$/.test(el.id));
      if (subjects.length !== 1 || seen.has(subjects[0]?.id)) fail('题目身份缺失或重复，无法完整导出。');
      const subject = subjects[0]; seen.add(subject.id);
      const stem = own(node, '.exam_question_stem .stem_title')[0];
      const score = text(own(node, '.exam_question_stem .score')[0]);
      const typeLabel = score.replace(/[\[\]［］]/g, '').replace(/\s*[\d.]+\s*分\s*$/, '').trim();
      const number = text(own(node, '.exam_question_stem .sequence')[0]).replace(/[.．、\s]+$/, '') || String(index + 1);
      if (paginated && !own(node, '.exam_question_stem .sequence').length) fail('分页作业缺少原题号，无法可靠合并。');
      if (!stem || !typeLabel) fail(`第 ${number} 题题干或题型不完整。`);
      const children = [...node.querySelectorAll('.question')].filter(child => child.parentElement?.closest('.question') === node);
      if (depth > 1) fail('组合题嵌套超过支持层级。');
      const q = { id: subject.id, number, typeLabel, score: score.match(/([\d.]+)\s*分/)?.[1] || '', stem: await rich(stem, asset), options: [], parts: [] };
      if (!q.stem.length) fail(`第 ${number} 题题干为空。`);
      const labels = own(node, 'label.ant-radio-wrapper,label.ant-checkbox-wrapper').filter(label => subject.contains(label));
      for (const [i, label] of labels.entries()) {
        const marker = text(label.querySelector('.exam_answer_item_sequence')).replace(/[.．、]$/, '') || String.fromCharCode(65 + i);
        const option = label.querySelector('.xy_rich_text_base') || label;
        q.options.push({ label: marker, content: await rich(option, asset) });
      }
      if (q.options.some(option => !option.content.length)) fail(`第 ${number} 题选项内容未完整加载。`);
      if (/单选|多选|不定项|判断|是非/.test(typeLabel) && !children.length && labels.length < 2) fail(`第 ${number} 题选项不完整。`);
      if (!children.length && /匹配/.test(typeLabel)) {
        if (!subject.matches('.question_match_subject')) fail(`第 ${number} 题匹配题结构未完整加载。`);
        q.match = { left: [], right: [] };
        const leftRows = [];
        for (const [side, selector] of [['left', '.left_item_panel'], ['right', '.right_item_panel']]) {
          const panels = subject.querySelectorAll(selector);
          const rows = panels.length === 1 ? [...panels[0].children].filter(el => el.matches('.item')) : [];
          if (!rows.length) fail(`第 ${number} 题匹配项未完整加载。`);
          const markers = new Set();
          for (const row of rows) {
            const marker = text(row.querySelector('.exam_answer_item_sequence')).replace(/[.．、]$/, '');
            const contentNode = row.querySelector(side === 'left' ? '.left_content' : '.xy_rich_text_base');
            if (!marker || markers.has(marker) || !contentNode) fail(`第 ${number} 题匹配项标识缺失、重复或内容不完整。`);
            markers.add(marker);
            const content = await rich(contentNode, asset);
            if (!content.length) fail(`第 ${number} 题匹配项内容未完整加载。`);
            q.match[side].push({ label: marker, content });
            if (side === 'left') leftRows.push(row);
          }
        }
        if (options.mine) {
          const mappings = []; let answered = false;
          const targets = new Set(q.match.right.map(item => item.label));
          for (const [i, row] of leftRows.entries()) {
            const answers = row.querySelectorAll('.left_answer');
            if (answers.length !== 1) fail(`第 ${number} 题匹配作答区未完整加载。`);
            const selected = [...answers[0].querySelectorAll('.ant-select-selection__choice__content')].map(choice => text(choice.firstElementChild).match(/^[（(](.+)[）)]$/)?.[1]);
            if (selected.some(label => !targets.has(label)) || new Set(selected).size !== selected.length) fail(`第 ${number} 题匹配作答与备选项不一致。`);
            if (selected.length) answered = true;
            mappings.push(...paragraph(`${q.match.left[i].label} → ${selected.length ? selected.join('、') : '未作答'}`));
          }
          q.mine = { source: 'student', status: answered ? 'available' : 'empty', content: answered ? mappings : [] };
        }
      }
      if (!children.length && !/单选|多选|不定项|判断|是非|填空|简答|问答|名词解释|论述|作文|写作|计算|证明|推导|附件|上传|匹配/.test(typeLabel)) fail(`第 ${number} 题的${typeLabel}尚未适配导出。`);
      if (options.mine && !children.length && !q.match) {
        let content = [];
        if (labels.length) {
          const selected = labels.map((label, i) => { const input = label.querySelector('input'); return (typeof input?.checked === 'boolean' ? input.checked : input?.hasAttribute('checked')) ? q.options[i].label : ''; }).filter(Boolean);
          if (selected.length) content = paragraph(selected.join('、'));
        } else {
          const editors = own(node, '.question_subjective_subject .public-DraftEditor-content,.question_gap_subject .public-DraftEditor-content,textarea,input[type="text"]');
          for (const [i, editor] of editors.entries()) {
            const answer = editor.matches('input,textarea') ? paragraph(editor.value || editor.getAttribute('value') || '') : await rich(editor, asset);
            if (answer.some(block => block.type !== 'paragraph' || block.runs?.some(run => run.image || run.text?.trim()))) {
              if (editors.length > 1) content.push(...paragraph(`填空 ${i + 1}：`));
              content.push(...answer);
            }
          }
          if (/附件|上传/.test(typeLabel)) for (const link of own(node, '.ant-upload-list-item-name')) content.push(...paragraph(text(link)));
        }
        q.mine = { source: 'student', status: content.length ? 'available' : 'empty', content };
      }
      if (!children.length) { q.answer = await field(node, 'answer'); q.analysis = await field(node, 'analysis'); }
      for (const [i, child] of children.entries()) q.parts.push(await parse(child, i, depth + 1));
      return q;
    }
    const questions = [];
    for (const [i, node] of nodes.entries()) questions.push(await parse(node, i));
    const leaves = questions.flatMap(q => q.parts.length ? q.parts : [q]);
    if (!paginated && totals[0] !== questions.length && totals[0] !== leaves.length) fail(`平台共 ${totals[0]} 题，仅读到 ${questions.length} 道大题／${leaves.length} 道子题，题目不完整。`);
    const card = document.querySelector('#survey_page .sheet_list');
    if (card) {
      const ids = [...card.querySelectorAll('a')].map(a => 'question_' + a.id.replace(/^#/, ''));
      const top = questions.map(q => q.id), leaf = leaves.map(q => q.id);
      if (![top, leaf].some(group => (paginated || group.length === ids.length) && group.every(id => ids.includes(id)))) fail('答题卡与题目身份不一致，题目不完整。');
    }
    return { task: { ...task }, title: task?.name || text(document.querySelector('#survey_page h3')), questions, questionCount: totals[0], ...(paginated ? { hasNext: Boolean(document.querySelector('#survey_page .ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"]) button:not([disabled])')) } : {}) };
  }
  function mergePages(pages) {
    if (!pages.length) fail('未读取到任何题目。');
    const questions = [], seen = new Set(), first = pages[0];
    for (const page of pages) {
      if (page.questionCount !== first.questionCount || page.task.id !== first.task.id) fail('分页期间作业身份或总题数发生变化。');
      for (const question of page.questions) {
        for (const id of [question.id, ...question.parts.map(part => part.id)]) { if (seen.has(id)) fail('分页题目身份重复，未完成合并。'); seen.add(id); }
        questions.push(question);
      }
    }
    const leaves = questions.flatMap(q => q.parts.length ? q.parts : [q]);
    if (first.questionCount !== questions.length && first.questionCount !== leaves.length) fail('分页题目不完整，请核对后重试。');
    const { hasNext, ...result } = first;
    return { ...result, questions };
  }
  root.XiaoyaHomeworkPage = { read, rich, defaults, unpublished, mergePages };
  if (typeof module !== 'undefined') module.exports = root.XiaoyaHomeworkPage;
})(globalThis);
