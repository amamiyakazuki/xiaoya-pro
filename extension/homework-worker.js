(function (root) {
  'use strict';
  const TTL = 24 * 60 * 60 * 1000;
  const active = state => ['scanning', 'reading', 'generating'].includes(state?.phase);
  const empty = () => ({ phase: 'empty', tasks: [], items: [] });
  const errorText = error => String(error?.message || error).replace(/https?:\/\/\S+/g, '[资源地址]').slice(0, 250);
  function invalidImage(value) {
    if (!value || typeof value !== 'object') return false;
    if (Object.hasOwn(value, 'image') && (!/^data:image\/[^;,]+;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.image) || !Number.isFinite(value.width) || !Number.isFinite(value.height) || value.width <= 0 || value.height <= 0)) return true;
    return Object.values(value).some(invalidImage);
  }
  function createManager(env) {
    let lock = Promise.resolve(), running, scanning = false, rendering = false, controller;
    const exclusive = action => { const promise = lock.then(action); lock = promise.catch(() => {}); return promise; };
    const load = async () => (await env.storage.get()) || empty();
    const save = state => env.storage.set(state);
    const report = (token, phase) => progress => exclusive(async () => {
      const state = await load();
      if (state.batchId !== token.batchId || state.generation !== token.generation || state.phase !== phase || state.account !== await env.account()) return;
      if (!(phase === 'reading' ? ['opening', 'reading'] : ['loading', 'composing', 'rendering', 'downloading']).includes(progress?.stage)) return;
      const valid = Number.isFinite(progress.current) && Number.isFinite(progress.total) && progress.total > 0 && progress.current >= 0 && progress.current <= progress.total;
      state.progress = { stage: progress.stage, ...(valid ? { current: progress.current, total: progress.total } : {}), ...(['pdf', 'docx'].includes(progress.format) ? { format: progress.format } : {}) };
      await save(state);
    });
    async function owned() { const state = await load(); if (!state.account || state.account !== await env.account()) throw Error('当前账号与导出批次不一致，请切回原账号。'); return state; }
    async function idle() { if (active(await load()) || running || scanning || rendering) throw Error('作业导出仍在运行或停止中，请稍后重试。'); await env.idle(); }
    async function work() {
      for (;;) {
        const token = await exclusive(async () => {
          const state = await owned();
          if (state.phase !== 'reading') return null;
          const item = state.items.find(item => item.status === 'waiting');
          if (!item) {
            state.phase = 'ready'; state.reason = state.items.some(item => item.status !== 'complete') ? '部分作业读取失败，请重试或仅导出成功作业。' : '读取完成。'; await save(state);
            return { finished: true, automatic: state.autoDownload && state.items.length > 0 && state.items.every(item => item.status === 'complete'), batchId: state.batchId, generation: state.generation };
          }
          item.status = 'reading'; state.reason = `正在读取：${item.name}`; state.progress = { stage: 'opening' }; await save(state);
          return { batchId: state.batchId, generation: state.generation, item, task: state.tasks.find(task => task.id === item.id), options: state.options };
        });
        if (!token) return;
        if (token.finished) { if (token.automatic) await generate({}, false, token); return; }
        let paper, error;
        try { paper = await env.read(token.task, token.options, controller.signal, report(token, 'reading')); } catch (caught) { error = caught; }
        await exclusive(async () => {
          const state = await owned();
          if (state.batchId !== token.batchId || state.generation !== token.generation || state.phase !== 'reading') return;
          const item = state.items.find(item => item.id === token.item.id);
          if (error) { item.status = 'failed'; item.error = errorText(error); }
          else {
            await env.db.put(`${state.batchId}:${item.id}`, paper); item.status = 'complete'; item.questionCount = paper.questionCount; delete item.error;
            const leaves = (paper.questions || []).flatMap(q => q.parts?.length ? q.parts : [q]);
            const missing = [];
            for (const [key, label] of [['answer', '平台答案'], ['analysis', '解析'], ['mine', '作答']]) {
              const count = leaves.filter(q => q[key] && q[key].status !== 'available').length;
              if (count) missing.push(`${count} 题无${label}`);
            }
            item.missingSummary = missing.join('，');
          }
          await save(state);
        });
      }
    }
    function kick() {
      controller = new AbortController();
      running = work().catch(async error => {
        await exclusive(async () => { const state = await load(); if (state.phase === 'reading' || state.phase === 'ready' && state.autoDownload) { if (state.phase === 'reading') state.phase = 'paused'; state.reason = errorText(error); for (const item of state.items) if (item.status === 'reading') item.status = 'waiting'; await save(state); } });
      }).finally(() => { running = null; });
      running.catch(() => {});
    }
    async function scan(courseId) {
      const token = await exclusive(async () => {
        await idle(); if (!/^\d+$/.test(courseId)) throw Error('请选择一门有效课程。');
        const account = await env.account(); await env.db.clear();
        const state = { ...empty(), account, courseId, batchId: env.uuid(), generation: 1, phase: 'scanning', createdAt: env.now() }; await save(state); return state;
      });
      controller = new AbortController(); scanning = true;
      try {
        const found = await env.scan(courseId, controller.signal);
        return await exclusive(async () => {
          const state = await owned(); if (state.batchId !== token.batchId || state.generation !== token.generation) return state;
          if (found.tasks.some(task => task.typeCode !== 2 || task.courseId !== courseId) || new Set(found.tasks.map(task => task.id)).size !== found.tasks.length) throw Error('作业清单身份异常，请重新扫描。');
          state.tasks = found.tasks; state.courseName = found.courseName; state.phase = 'listed'; state.reason = `发现 ${found.tasks.length} 份作业，请勾选。`; await save(state); return state;
        });
      } catch (error) { await exclusive(async () => { const state = await load(); if (state.batchId === token.batchId && state.generation === token.generation) { state.phase = 'paused'; state.reason = errorText(error); await save(state); } }); throw error; }
      finally { scanning = false; }
    }
    async function start(ids, options, autoDownload = false) {
      await exclusive(async () => {
        await idle(); const state = await owned();
        if (!Array.isArray(ids) || !ids.length || ids.length > 200 || new Set(ids).size !== ids.length || ids.some(id => !state.tasks.some(task => task.id === id))) throw Error('请选择清单内 1–200 份作业。');
        state.generation++; state.options = { answer: true, analysis: true, mine: false, layout: 'end', format: 'pdf', ...options }; state.items = state.tasks.filter(task => ids.includes(task.id)).map(task => ({ id: task.id, name: task.name, status: 'waiting' }));
        state.phase = 'reading'; state.autoDownload = autoDownload; state.downloads = []; state.progress = { stage: 'opening' }; await env.db.clear(); await save(state);
      }); kick(); return get();
    }
    async function download(ids, options = {}) {
      const state = await get();
      const reusable = Array.isArray(ids) && ids.length > 0 && ids.length === state.items.length && state.items.every(item => item.status === 'complete' && ids.includes(item.id))
        && !['answer', 'analysis', 'mine'].some(key => options[key] && !state.options[key]);
      if (reusable) {
        let valid = true;
        for (const item of state.items) if (invalidImage(await env.db.get(`${state.batchId}:${item.id}`))) valid = false;
        if (valid) return generate(options, false);
      }
      return start(ids, options, true);
    }
    async function resume(failedOnly = false) {
      await exclusive(async () => {
        await idle(); const state = await owned();
        if (!state.items.length) throw Error('请先勾选作业并读取。');
        for (const item of state.items) if (item.status === 'failed' || !failedOnly && item.status !== 'complete') { item.status = 'waiting'; delete item.error; }
        state.generation++; state.phase = 'reading'; state.progress = { stage: 'opening' }; await save(state);
      }); kick(); return get();
    }
    async function stop() {
      controller?.abort(); env.cancel?.();
      return exclusive(async () => { const state = await owned(); state.generation++; state.phase = 'paused'; delete state.progress; state.reason = '已停止，成功读取的作业保留。'; for (const item of state.items) if (item.status === 'reading') item.status = 'waiting'; await save(state); return state; });
    }
    async function get() {
      return exclusive(async () => {
        const state = await load();
        if (!state.account) return state;
        if (state.createdAt + TTL <= env.now()) { controller?.abort(); await env.db.clear(); await save(empty()); return empty(); }
        if (state.account !== await env.account()) return empty();
        return state;
      });
    }
    async function generate(options, allowPartial, automatic) {
      const token = await exclusive(async () => {
        if (!automatic) await idle();
        const state = await owned();
        if (automatic) {
          if (state.batchId !== automatic.batchId || state.generation !== automatic.generation || state.phase !== 'ready' || !state.autoDownload) return null;
          await env.idle();
        }
        const incomplete = state.items.filter(item => item.status !== 'complete');
        if (incomplete.length && allowPartial !== true) throw Error('部分作业失败或未读完，请重试或确认仅导出成功作业。');
        const papers = [];
        for (const item of state.items.filter(item => item.status === 'complete')) { const paper = await env.db.get(`${state.batchId}:${item.id}`); if (!paper) throw Error('临时内容已丢失，请重新读取作业。'); papers.push(paper); }
        if (!papers.length) throw Error('没有可导出的完整作业。');
        const settings = { ...state.options, ...options };
        if (['answer', 'analysis', 'mine'].some(key => settings[key] && !state.options[key])) throw Error('新增的答案选项尚未读取，请重新读取作业。');
        if (!['pdf', 'docx', 'both'].includes(settings.format) || !['end', 'inline'].includes(settings.layout)) throw Error('导出格式或答案位置无效。');
        const key = `${state.batchId}:render`;
        await env.db.put(key, { courseName: state.courseName, createdAt: state.createdAt, papers, failed: incomplete.map(item => ({ name: item.name, error: item.error || '未读取完成' })) });
        const configuration = JSON.stringify(settings);
        if (!state.outputId || state.outputConfiguration !== configuration || state.phase === 'done') state.outputId = env.uuid();
        state.outputConfiguration = configuration;
        state.phase = 'generating'; state.generation++; state.progress = { stage: 'loading' }; state.reason = '正在生成文件…'; await save(state);
        return { key, renderId: env.uuid(), account: state.account, receiptKey: `${state.batchId}:output:${state.outputId}`, batchId: state.batchId, generation: state.generation, options: settings, courseName: state.courseName };
      });
      if (!token) return get();
      controller = new AbortController(); rendering = true;
      try {
        const downloads = await env.generate(token, controller.signal, report(token, 'generating'));
        return await exclusive(async () => { const state = await owned(); if (state.batchId === token.batchId && state.generation === token.generation) { state.downloads = downloads; state.phase = 'done'; delete state.progress; state.reason = '文件已保存，请查看浏览器下载记录。'; await save(state); } return state; });
      } catch (error) { await exclusive(async () => { const state = await load(); if (state.generation === token.generation) { state.phase = 'ready'; state.reason = errorText(error); await save(state); } }); throw error; }
      finally { rendering = false; await env.db.delete(token.key); }
    }
    async function recover() {
      return exclusive(async () => { const state = await load(); if (state.createdAt + TTL <= env.now()) { await env.db.clear(); await save(empty()); } else if (active(state)) { state.phase = 'paused'; state.generation++; state.reason = '上次导出已中断，请主动继续。'; for (const item of state.items) if (item.status === 'reading') item.status = 'waiting'; await save(state); } });
    }
    async function expire() { return exclusive(async () => { const state = await load(); if (state.account && state.createdAt + TTL <= env.now()) { controller?.abort(); env.cancel?.(); await env.db.clear(); await save(empty()); } }); }
    return { scan, start, download, resume, stop, get, generate, recover, expire, drain: async () => { await running; }, isActive: async () => Boolean(running || scanning || rendering || active(await load())),
      clear: () => exclusive(async () => { await idle(); await owned(); await env.db.clear(); await save(empty()); return empty(); }) };
  }
  root.XiaoyaHomeworkWorker = { createManager, active, TTL, errorText };
  if (typeof module !== 'undefined') module.exports = root.XiaoyaHomeworkWorker;
})(globalThis);
