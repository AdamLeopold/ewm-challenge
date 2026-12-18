'use strict';
/* LLM steps in a running model, asked for real through the local proxy (POST /api/llm, the key stays there).
   - ask(batch): one answer per request, at most 8 in flight; cost and call counts add up in LLM.spent / LLM.calls.
   - sample(doc): the small real run the checks need (user's choice 2026-12-06, "小样本真跑"): the first few ticks,
     at most `cap` real calls; every LLM step gets at least one; the rest of a batch is answered from the answers
     recorded so far (nearest inputs). Answers are recorded on the step and the checks replay them.
   - live(doc): the real run after the person confirms: every request is real, up to `cap` calls; then `onCap` decides
     whether to go on (another `cap`) or stop after the current tick, the rest of that tick replayed. */
const LLM = (() => {
  const S = { spent: 0, calls: 0, errors: 0 };
  let post = async body => { const r = await fetch('/api/llm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return r.json(); };
  const CAP = 500, POOL = 8;
  async function one(q) {
    /* a dropped connection to the local proxy is tried again twice before the run fails (bench 2026-12-10: one
       "fetch failed" after 159 calls ended a 240-call real run) */
    let j;
    for (let a = 0; ; a++) {
      try { j = await post({ model: q.model || HB.LLM_MODEL, system: q.system, user: q.user, outputs: q.outputs }); break; }
      catch (e) { if (a >= 2) { e.zh = e.zh || `连不上本机代理，大模型步骤「${q.name}」没跑成：${e.message}`; throw e; } await new Promise(r => setTimeout(r, 1000 * (a + 1))); }
    }
    if (j.error) { S.errors++; const e = new Error(j.error.message || 'LLM step failed'); e.api = j.error; e.node = q.node;
      e.zh = /credit balance/i.test(j.error.message || '') ? 'Claude API 余额不足，大模型步骤跑不了' : j.error.type === 'no_key' ? '这台机器上没有 Claude API 密钥' : `大模型步骤「${q.name}」调用失败：${j.error.message || j.error.type}`; throw e; }
    S.calls++; S.spent += +j.cost || 0; return j.out;
  }
  async function ask(batch, onCall) {
    const outs = new Array(batch.length); let next = 0, err = null;
    const worker = async () => { while (next < batch.length && !err) { const i = next++; try { outs[i] = await one(batch[i]); if (onCall) onCall(batch[i], outs[i]); } catch (e) { err = err || e; } } };
    await Promise.all(Array.from({ length: Math.min(POOL, batch.length) }, worker));
    if (err) throw err; return outs;
  }
  /* real answers for the requests at `real`, recorded; the others replayed from what is recorded by then */
  async function mixed(doc, batch, realIdx, onCall) {
    const outs = new Array(batch.length), real = realIdx.map(i => batch[i]);
    const got = real.length ? await ask(real, onCall) : [];
    realIdx.forEach((i, k) => { outs[i] = got[k]; HB.record(doc, batch[i], got[k]); });
    const rp = HB.replay(doc); batch.forEach((q, i) => { if (outs[i] === undefined) outs[i] = rp(q); });
    return outs;
  }
  async function sample(doc, { ticks = 2, cap = 30, onCall } = {}) {
    const N = Math.min(ticks, doc.scenario.totalTicks || 100), t0 = { ...S }; let used = 0;
    const R = await HB.runLive(doc, { ticks: N, record: false, ask: async batch => {
      const idx = [], seen = new Set();
      batch.forEach((q, i) => { const first = !seen.has(q.node) && !HB.fresh(doc, doc.nodes[q.node]); seen.add(q.node);
        if (used < cap || first) { idx.push(i); used++; } });
      return mixed(doc, batch, idx, onCall);
    } });
    return { R, calls: S.calls - t0.calls, cost: S.spent - t0.spent, ticks: N };
  }
  async function live(doc, { cap = CAP, onCap, onCall, onTick } = {}) {
    let limit = cap, used = 0, stop = false; const t0 = { ...S };
    const R = await HB.runLive(doc, { record: false, onTick, stop: () => stop, ask: async batch => {
      if (used + batch.length > limit && !stop) { const go = onCap ? await onCap(used) : false; if (go) limit += cap; else stop = true; }
      const room = stop ? Math.max(0, limit - used) : batch.length, idx = [], seen = new Set();
      batch.forEach((q, i) => { const first = !seen.has(q.node) && !HB.fresh(doc, doc.nodes[q.node]); seen.add(q.node);
        if (idx.length < room || first) idx.push(i); });
      used += idx.length; return mixed(doc, batch, idx, onCall);
    } });
    return { R, calls: S.calls - t0.calls, cost: S.spent - t0.spent, stopped: stop, cap: limit };
  }
  const has = doc => Object.values(doc.nodes).some(n => n.type === 'llm');
  return { ask, sample, live, has, get spent() { return S.spent; }, get calls() { return S.calls; }, use(fn) { post = fn; } };
})();
if (typeof module !== 'undefined') module.exports = LLM;
