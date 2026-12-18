'use strict';
/* A HoloBit model document and the engine that runs it.
   The document is the official format: a flat map { id → node }, nodes linked by parentId / children,
   process steps linked by `successor` nodes.
   Run order each tick, for every process on the scenario in canvas order:
     process.computeBefore → start event fires (timer: every tick) → its computeAfter →
     follow successors: compute = formulas top to bottom; gateway = choose one outgoing successor; end = stop.
   Gateway branches and successor conditions are not in the files read so far; they are written here as
   `successor.condition` (an expression) and `successor.isDefault`, to be checked against an official file. */
const HB = (() => {
  const F = typeof Formula !== 'undefined' ? Formula : require('./formula.js');
  let seq = 0;
  const uid = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'n' + Date.now().toString(36) + (++seq).toString(36));
  const kKey = () => Date.now() / 1000 * 1.978 + (++seq) * 1e-6;          // fractional sort key, like the official `k`
  const byK = a => [...(a || [])].sort((x, y) => x.k - y.k);

  class Doc {
    constructor(json) {
      this.listeners = new Set();
      this.nodes = json ? JSON.parse(JSON.stringify(json)) : { root: { type: 'root', id: 'root', graph: {}, children: [] } };
      if (!json) this.add('scenario', { name: 'Scenario1', totalTicks: 100, randomSeed: 1 }, 'root');
    }
    get scenario() { return this.nodes[(this.nodes.root.children || [])[0]]; }
    kids(id, type) { return ((this.nodes[id] || {}).children || []).map(c => this.nodes[c]).filter(n => n && (!type || n.type === type)); }
    find(name, type) { return Object.values(this.nodes).find(n => n.name === name && (!type || n.type === type)); }
    on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    emit(ev) { this.listeners.forEach(f => f(ev)); }
    add(type, fields, parentId) {
      const id = uid(), parent = this.nodes[parentId || (this.scenario && this.scenario.id) || 'root'];
      const node = { type, id, graph: { position: { x: 0, y: 0 }, zIndex: 1 }, parentId: parent.id, ...fields };
      this.nodes[id] = node;
      if (type !== 'successor') (parent.children = parent.children || []).push(id); else (parent.children = parent.children || []).push(id);
      this.emit({ op: 'add', id }); return node;
    }
    set(id, patch) { const n = this.nodes[id]; if (!n) throw new Error('no node ' + id); Object.assign(n, patch); this.emit({ op: 'set', id }); return n; }
    del(id) {
      const n = this.nodes[id]; if (!n) return;
      (n.children || []).slice().forEach(c => this.del(c));
      Object.values(this.nodes).filter(s => s.type === 'successor' && s.graph && (s.graph.source.cell === id || s.graph.target.cell === id)).forEach(s => this.del(s.id));
      const p = this.nodes[n.parentId]; if (p && p.children) p.children = p.children.filter(c => c !== id);
      if (p && p.type === 'agent' && p.properties) p.properties = p.properties.filter(x => x.propertyId !== id);
      delete this.nodes[id]; this.emit({ op: 'del', id });
    }
    link(fromId, toId, extra = {}) {
      const from = this.nodes[fromId];
      return this.add('successor', { graph: { source: { cell: fromId, port: 'right' }, target: { cell: toId } }, ...extra }, from.parentId);
    }
    out(id) { return Object.values(this.nodes).filter(s => s.type === 'successor' && s.graph && s.graph.source.cell === id); }
    toJSON() { return this.nodes; }

    /* ── reading ── */
    globals() { return this.kids(this.scenario.id, 'variable'); }
    initialValue(v) {
      const raw = v.valueType === 'dict' ? v.dictValue : v.value;
      return F.literal(raw == null ? (v.valueType === 'dict' ? '{}' : v.valueType === 'list' ? '[]' : '0') : raw);
    }
    processes() { return this.kids(this.scenario.id, 'process'); }
    /* a process's steps in the order its arrows take them, from the start event */
    path(proc) {
      const start = this.kids(proc.id, 'startEvent').find(s => s.isActive !== false) || this.kids(proc.id, 'startEvent')[0];
      const seen = new Set(), out = []; let cur = start;
      const walk = n => { if (!n || seen.has(n.id)) return; seen.add(n.id); out.push(n); this.out(n.id).forEach(s => walk(this.nodes[s.graph.target.cell])); };
      walk(cur); return out;
    }
    formulas(node, field = 'formulas') { return byK(node[field]).map(f => f.formula); }
  }

  /* ── running ── */
  /* Each tick, the scenario's children run in canvas order: a process runs once; an agent population runs its
     timer processes once per instance (its other processes run only when a `call` step invokes them).
     Inside an agent's process, bare names are that instance's properties. `find` evaluates its scope and keeps
     the instances it found; `call` runs a process for each of them. */
  /* LLM steps (official type `llm`): the step's input ports (child variables with subType 'I', `value` = a formula)
     are worked out, `{{name}}` in the user prompt is replaced by their values, the model answers, and each output port
     (subType 'O', valueType float / str / bool / list) becomes a local name the later steps of the process read.
     A process that reaches an LLM step runs as a generator that yields one request per step; every instance of a
     population runs up to its LLM step, the requests go out together, and the instances resume in instance order
     (they all decide on the same information). `run` answers synchronously, by default from the answers recorded on
     the step (`samples`, the nearest inputs); `runLive` asks the real model through `opt.ask(batch)`. */
  const ports = (doc, n, io) => doc.kids(n.id, 'variable').filter(v => v.subType === io);
  const showVal = v => typeof v === 'number' ? String(+v.toPrecision(6)) : typeof v === 'string' ? v : F.py(v);
  function coerce(spec, v) {
    const t = spec.type || 'float';
    if (t === 'list') { const a = Array.isArray(v) ? v : v == null ? [] : [v]; return spec.elementType ? a.map(x => coerce({ type: spec.elementType }, x)) : a; }
    if (t === 'bool') return v === true || v === 1 || /^(true|yes|1|是)$/i.test(String(v).trim());
    if (t === 'str') return v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    const x = typeof v === 'number' ? v : parseFloat(String(v).replace(/[,，]/g, '')); return isFinite(x) ? x : 0;
  }
  const LLM_MODEL = 'claude-haiku-5-5';
  /* what the recorded answers were given: they stop counting when the prompts, the model or the outputs change */
  const sig = (doc, n) => JSON.stringify([n.model || LLM_MODEL, n.systemPrompt || '', n.userPrompt || '', ports(doc, n, 'O').map(v => [v.name, v.valueType || 'float', v.elementType || '']), ports(doc, n, 'I').map(v => v.name)]);
  const fresh = (doc, n) => !!(n && n.samples && n.samples.length && n.samplesFor === sig(doc, n));
  /* the recorded answer whose inputs are nearest; numbers by relative distance, anything else equal or not */
  function replay(doc) {
    return req => {
      const n = doc.nodes[req.node], S = fresh(doc, n) ? n.samples : [];
      if (!S.length) throw Object.assign(new Error(n && n.samples && n.samples.length ? `LLM step ${req.name} changed since its answers were recorded: run it live again (sampleLLM)` : `LLM step ${req.name} has no recorded answers yet: run it live first (sampleLLM)`),
        { zh: n && n.samples && n.samples.length ? `大模型步骤「${req.name}」改过了，之前的回答不能再用，需要重新真跑` : `大模型步骤「${req.name}」还没有真实回答，需要先真跑一次`, node: req.node, noSamples: true });
      let best = S[0], bd = Infinity;
      for (const s of S) {
        let d = 0; for (const k in req.inputs) { const a = req.inputs[k], b = s.in ? s.in[k] : undefined;
          d += typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) / (Math.abs(a) + Math.abs(b) + 1e-9) : F.py(a) === F.py(b) ? 0 : 1; }
        if (d < bd) { bd = d; best = s; if (!d) break; }
      }
      return best.out;
    };
  }
  function record(doc, req, out, max = 300) {
    const n = doc.nodes[req.node]; if (!n || out == null) return; const s = sig(doc, n);
    if (n.samplesFor !== s) { n.samples = []; n.samplesFor = s; }
    if (n.samples.length < max) n.samples.push({ in: req.inputs, out, tick: req.tick, who: req.who });
  }
  function run(doc, opt = {}) {
    const g = body(doc, opt), ans = opt.llm || replay(doc); let r = g.next();
    while (!r.done) { let outs; try { outs = r.value.map(q => ans(q)); } catch (e) { r = g.throw(e); continue; } r = g.next(outs); }
    return r.value;
  }
  /* the real run: `opt.ask(batch)` resolves to one answer per request; answers are recorded on their steps.
     `opt.stop()` returning true ends the run after the current tick (the result covers the ticks that ran). */
  async function runLive(doc, opt = {}) {
    const g = body(doc, opt); let r = g.next();
    while (!r.done) { let outs; try { outs = await opt.ask(r.value); } catch (e) { r = g.throw(e); continue; } if (opt.record !== false) r.value.forEach((q, i) => record(doc, q, outs[i])); r = g.next(outs); }
    return r.value;
  }
  function* body(doc, opt) {
    const sc = doc.scenario, seed = opt.seed != null ? opt.seed : (sc.randomSeed || 1); let N = opt.ticks || sc.totalTicks || 100;
    const g = {}; doc.globals().forEach(v => { g[v.name] = doc.initialValue(v); });
    const pop = {}, pops = doc.kids(sc.id, 'agent').map(a => {
      const props = doc.kids(a.id, 'variable'), n = Math.max(0, +a.initNumber || 1), indiv = {};
      (a.properties || []).forEach(p => { indiv[p.propertyId] = p.values || {}; });
      const All = Array.from({ length: n }, (_, i) => Object.fromEntries(props.map(v => [v.name, indiv[v.id] && indiv[v.id][i] != null ? F.literal(indiv[v.id][i]) : doc.initialValue(v)])));
      All.forEach((x, i) => Object.defineProperty(x, '__i', { value: i }));
      pop[a.name] = { All, PopulationSize: n };
      return { a, props: props.map(v => v.name), All };
    });
    const c = { g, pop, loc: {}, self: null, found: {}, Tick: 0, rnd: rng(seed) };
    const cnt = {}, trace = [], names = Object.keys(g), ptrace = [];
    const big = pops.reduce((s2, p) => s2 + p.All.length * p.props.length, 0) > 20000;
    const snap = () => { trace.push(JSON.parse(JSON.stringify(names.map(n => g[n])))); if (!big) ptrace.push(pops.map(p => p.All.map(x => p.props.map(k => x[k])))); };
    const stmt = (src, at) => { try { return F.compile(src, 'stmt').run; } catch (e) { e.node = at; throw e; } };
    const expr = (src, at) => { try { return F.compile(src, 'expr').expr; } catch (e) { e.node = at; throw e; } };
    /* compile every process once, wherever it lives */
    const plan = {};
    Object.values(doc.nodes).filter(n => n.type === 'process').forEach(pr => {
      const start = doc.kids(pr.id, 'startEvent').find(s2 => s2.isActive !== false) || doc.kids(pr.id, 'startEvent')[0];
      const steps = {};
      doc.path(pr).forEach(n => {
        const outs = doc.out(n.id).map(s2 => ({ to: s2.graph.target.cell, cond: s2.condition ? expr(s2.condition, s2.id) : null, dflt: !!s2.isDefault || !s2.condition, p: s2.probability, id: s2.id }));
        steps[n.id] = { n, outs, f: n.type === 'compute' ? doc.formulas(n).map(src => stmt(src, n.id)) : [], after: n.computeAfter ? doc.formulas(n, 'computeAfter').map(src => stmt(src, n.id)) : [],
          scope: n.type === 'find' && n.scope ? expr(n.scope, n.id) : null,
          llm: n.type === 'llm' ? { ins: ports(doc, n, 'I').map(v => [v.name, expr(String(v.value == null || v.value === '' ? 'None' : v.value), n.id)]),
            outs: ports(doc, n, 'O').map(v => ({ name: v.name, type: v.valueType || 'float', elementType: v.elementType })) } : null };
      });
      plan[pr.id] = { pr, start, steps, before: pr.computeBefore ? doc.formulas(pr, 'computeBefore').map(src => stmt(src, pr.id)) : [] };
    });
    /* processes that reach an LLM step, directly or through a call */
    Object.values(plan).forEach(P => { P.llm = Object.values(P.steps).some(s => s.llm); });
    for (let more = true; more;) { more = false; Object.values(plan).forEach(P => { if (!P.llm && Object.values(P.steps).some(s => s.n.type === 'call' && plan[s.n.callProcessId] && plan[s.n.callProcessId].llm)) more = P.llm = true; }); }
    const ask = (s, self) => {
      const n = s.n, inputs = {}; s.llm.ins.forEach(([k, e]) => { inputs[k] = e(c); });
      const user = String(n.userPrompt || '').replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (m, k) => k in inputs ? showVal(inputs[k]) : m);
      return { node: n.id, name: n.name, provider: n.provider || 'anthropic', model: n.model || '', system: String(n.systemPrompt || ''), user, inputs, outputs: s.llm.outs,
        temperature: n.params && n.params.temperature != null ? +n.params.temperature : undefined, tick: c.Tick, who: self && self.__i != null ? self.__i : null };
    };
    const timed = (P, t) => P.start && P.start.subType === 'timer' && !(P.start.isLimited && t > +(P.start.cycles || P.start.totalTimes || Infinity));
    let at = null, depth = 0;
    function exec(P, self) {
      if (!P || !P.start) return; if (++depth > 50) throw Object.assign(new Error('calls nest too deeply'), { zh: '调用嵌套太深' });
      const frame = { loc: c.loc, self: c.self, found: c.found };
      c.loc = {}; c.self = self; c.found = {}; at = P.pr.id; P.before.forEach(f => f(c));
      let cur = P.steps[P.start.id], hops = 0;
      while (cur && hops++ < 500) {
        at = cur.n.id; cnt[at] = (cnt[at] || 0) + 1;
        cur.f.forEach(f => f(c));
        if (cur.scope) { const r = cur.scope(c); c.found[cur.n.id] = r == null ? [] : Array.isArray(r) ? r : r.All ? r.All : [r]; }
        if (cur.n.type === 'call') { const list = cur.n.owner ? (c.found[cur.n.owner] || []) : (self ? [self] : [null]); const callee = plan[cur.n.callProcessId]; for (const x of list) exec(callee, x); at = cur.n.id; }
        cur.after.forEach(f => f(c));
        if (cur.n.type === 'endEvent' || !cur.outs.length) break;
        let next;
        if (cur.n.type === 'gateway' && cur.n.subType === 'exclusiveProbability') { const r = c.rnd(); let acc = 0; next = cur.outs.find(o => (acc += +o.p || 0) >= r) || cur.outs[cur.outs.length - 1]; }
        else if (cur.n.type === 'gateway') next = cur.outs.find(o => o.cond && o.cond(c)) || cur.outs.find(o => o.dflt && !o.cond);
        else next = cur.outs[0];
        if (!next) break; if (cur.n.type === 'gateway') cnt[next.id] = (cnt[next.id] || 0) + 1;
        cur = P.steps[next.to];
      }
      c.loc = frame.loc; c.self = frame.self; c.found = frame.found; depth--;
    }
    /* the same walk for a process that reaches an LLM step: it yields at each one and keeps its own frame across the
       yield, since other instances run in between */
    function* execG(P, self, d) {
      if (!P || !P.start) return; if (d > 50) throw Object.assign(new Error('calls nest too deeply'), { zh: '调用嵌套太深' });
      const frame = { loc: c.loc, self: c.self, found: c.found };
      c.loc = {}; c.self = self; c.found = {}; at = P.pr.id; P.before.forEach(f => f(c));
      let cur = P.steps[P.start.id], hops = 0;
      while (cur && hops++ < 500) {
        at = cur.n.id; cnt[at] = (cnt[at] || 0) + 1;
        cur.f.forEach(f => f(c));
        if (cur.llm) {
          const mine = [c.loc, c.self, c.found], out = (yield [ask(cur, self)])[0];
          [c.loc, c.self, c.found] = mine; at = cur.n.id;
          cur.llm.outs.forEach(o => { c.loc[o.name] = coerce(o, out && typeof out === 'object' ? out[o.name] : undefined); });
        }
        if (cur.scope) { const r = cur.scope(c); c.found[cur.n.id] = r == null ? [] : Array.isArray(r) ? r : r.All ? r.All : [r]; }
        if (cur.n.type === 'call') { const list = cur.n.owner ? (c.found[cur.n.owner] || []) : (self ? [self] : [null]); const callee = plan[cur.n.callProcessId];
          if (callee && callee.llm) { const mine = [c.loc, c.self, c.found]; yield* together(list.map(x => execG(callee, x, d + 1))); [c.loc, c.self, c.found] = mine; }
          else for (const x of list) exec(callee, x);
          at = cur.n.id; }
        cur.after.forEach(f => f(c));
        if (cur.n.type === 'endEvent' || !cur.outs.length) break;
        let next;
        if (cur.n.type === 'gateway' && cur.n.subType === 'exclusiveProbability') { const r = c.rnd(); let acc = 0; next = cur.outs.find(o => (acc += +o.p || 0) >= r) || cur.outs[cur.outs.length - 1]; }
        else if (cur.n.type === 'gateway') next = cur.outs.find(o => o.cond && o.cond(c)) || cur.outs.find(o => o.dflt && !o.cond);
        else next = cur.outs[0];
        if (!next) break; if (cur.n.type === 'gateway') cnt[next.id] = (cnt[next.id] || 0) + 1;
        cur = P.steps[next.to];
      }
      c.loc = frame.loc; c.self = frame.self; c.found = frame.found;
    }
    /* every instance runs to its next LLM step; their requests go out as one batch; they resume in instance order.
       Each walk yields a list of requests (its own, or those of the instances it calls, which also run in step) */
    function* together(gens) {
      const st = gens.map(g => g.next());
      for (;;) {
        const idx = []; st.forEach((s, i) => { if (!s.done) idx.push(i); }); if (!idx.length) break;
        const outs = yield [].concat(...idx.map(i => st[i].value));
        let k = 0; idx.forEach(i => { const n = st[i].value.length; st[i] = gens[i].next(outs.slice(k, k + n)); k += n; });
      }
    }
    function* lockstep(P, list) {
      c.loc = {}; c.self = null; c.found = {};
      yield* together(list.map(x => execG(P, x, 0)));
      c.loc = {}; c.self = null; c.found = {};
    }
    snap(); let ran = 0;
    try {
      for (let t = 1; t <= N; t++) {
        if (opt.stop && opt.stop(t)) break;
        c.Tick = t;
        for (const ch of doc.kids(sc.id)) {
          if (ch.type === 'process') { const P = plan[ch.id]; if (timed(P, t)) { if (P.llm) yield* lockstep(P, [null]); else exec(P, null); } }
          else if (ch.type === 'agent') { const pp = pops.find(p => p.a.id === ch.id); for (const pr of doc.kids(ch.id, 'process')) { const P = plan[pr.id]; if (timed(P, t)) { if (P.llm) yield* lockstep(P, pp.All); else pp.All.forEach(x => exec(P, x)); } } }
        }
        snap(); ran = t;
        if (opt.onTick) opt.onTick(t, g);
      }
    } catch (e) { e.node = e.node || at; e.tick = c.Tick; throw e; }
    N = ran;
    return { names, trace, count: cnt, final: g, ticks: N, pops: pops.map(p => ({ id: p.a.id, name: p.a.name, props: p.props, n: p.All.length })), ptrace: big ? null : ptrace, popFinal: pops.map(p => p.All),
      llm: Object.values(plan).some(P => P.llm) };
  }
  /* a chart's series: each y item is a variable (and optional field); dict variables plot every numeric field */
  function series(doc, R, chart) {
    const out = [];
    (chart.yAxisItems || []).forEach(it => {
      const v = doc.nodes[it.referenceId]; if (!v) return; const i = R.names.indexOf(v.name);
      const at = t => R.trace[t][i];
      const first = at(0), last = at(R.trace.length - 1);
      if (it.referenceField) out.push({ name: `${v.name}['${it.referenceField}']`, d: R.trace.map((_, t) => +((at(t) || {})[it.referenceField]) || 0) });
      else if (last && typeof last === 'object') Object.keys(last).filter(k => typeof last[k] === 'number').forEach(k => out.push({ name: `${v.name}['${k}']`, d: R.trace.map((_, t) => { const x = at(t); return x && typeof x[k] === 'number' ? x[k] : NaN; }) }));
      else out.push({ name: v.name, d: R.trace.map((_, t) => +at(t)) });
    });
    return out;
  }
  /* a run as CSV text: `ticks` has one row per tick (every global; dict fields and list items get their own column;
     per population: count and the mean of each numeric property); `people` has one row per tick per instance
     (only the final tick when the run was too big to keep every instance). Both start with a BOM so Excel reads UTF-8. */
  function csv(doc, R) {
    const cell = v => { if (v == null || (typeof v === 'number' && !isFinite(v))) return ''; if (v === true) return 1; if (v === false) return 0;
      if (typeof v === 'number') return String(v); const s = typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const line = a => a.map(cell).join(','), T = R.trace.length;
    const cols = [];                                           // [header, value at tick t]
    R.names.forEach((n, i) => {
      const keys = [], seen = new Set(); let list = 0, plain = false;
      R.trace.forEach(row => { const v = row[i];
        if (Array.isArray(v)) list = Math.max(list, v.length);
        else if (v && typeof v === 'object') Object.keys(v).forEach(k => { if (!seen.has(k)) { seen.add(k); keys.push(k); } });
        else if (v != null) plain = true; });
      if (plain || (!keys.length && !list)) cols.push([n, t => { const v = R.trace[t][i]; return v && typeof v === 'object' ? null : v; }]);
      keys.forEach(k => cols.push([`${n}['${k}']`, t => { const v = R.trace[t][i]; return v && typeof v === 'object' && !Array.isArray(v) ? v[k] : null; }]));
      for (let j = 0; j < list; j++) cols.push([`${n}[${j}]`, t => { const v = R.trace[t][i]; return Array.isArray(v) ? v[j] : null; }]);
    });
    (R.pops || []).forEach((p, pi) => {
      cols.push([`${p.name}.count`, t => R.ptrace ? R.ptrace[t][pi].length : (t === T - 1 ? R.popFinal[pi].length : null)]);
      p.props.forEach((k, ki) => cols.push([`${p.name}.${k} (mean)`, t => {
        const xs = R.ptrace ? R.ptrace[t][pi].map(x => x[ki]) : t === T - 1 ? R.popFinal[pi].map(x => x[k]) : [];
        const ns = xs.filter(v => typeof v === 'number' && isFinite(v)); return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null; }]));
    });
    const ticks = '﻿' + [line(['tick', ...cols.map(c => c[0])]), ...R.trace.map((_, t) => line([t, ...cols.map(c => c[1](t))]))].join('\r\n') + '\r\n';
    let people = null;
    if ((R.pops || []).length) {
      const props = [...new Set(R.pops.flatMap(p => p.props))], rows = [line(['tick', 'population', 'instance', ...props])];
      const emit = (t, pi, insts, get) => insts.forEach((x, j) => rows.push(line([t, R.pops[pi].name, j, ...props.map(k => get(x, k, pi))]))) ;
      if (R.ptrace) R.ptrace.forEach((byPop, t) => byPop.forEach((insts, pi) => emit(t, pi, insts, (x, k) => { const ki = R.pops[pi].props.indexOf(k); return ki < 0 ? null : x[ki]; })));
      else R.popFinal.forEach((insts, pi) => emit(T - 1, pi, insts, (x, k) => x[k]));
      people = '﻿' + rows.join('\r\n') + '\r\n';
    }
    return { ticks, people, everyTick: !!R.ptrace || !(R.pops || []).length };
  }
  function rng(seed) {
    let a = seed >>> 0;
    const f = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    f.g = () => { let u = 0, v = 0; while (!u) u = f(); v = f(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    return f;
  }
  return { Doc, run, runLive, replay, record, coerce, fresh, sig, LLM_MODEL, series, csv, kKey, byK, uid, rng };
})();
if (typeof module !== 'undefined') module.exports = HB;
