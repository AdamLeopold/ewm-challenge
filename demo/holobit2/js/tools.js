'use strict';
/* The agent's tools, carried out on the model document. Names follow the official HoloBit Copilot's tool set.
   Each returns { ok, text } — text goes back to the model as the tool result. New nodes get canvas positions
   from a simple layout (variables and agents along the top, processes stacked below, steps left to right,
   branches below each other), so whatever the agent builds is laid out the way a person would. */
const Tools = (doc) => {
  const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const sc = () => doc.scenario;
  const allProcs = () => Object.values(doc.nodes).filter(n => n.type === 'process');
  const proc = name => allProcs().find(p => p.name === name);
  const agent = name => doc.kids(sc().id, 'agent').find(a => a.name === name);
  const step = (p, name) => doc.kids(p.id).find(n => n.name === name && n.type !== 'startEvent' && n.type !== 'successor');
  const fail = text => ({ ok: false, text }), okay = (text, extra) => ({ ok: true, text, ...(extra || {}) });
  let verdict = null;                                     // what the last compare concluded, for the agent loop
  const fl = list => list.map(f => ({ k: HB.kKey(), formula: String(f).trim() })).filter(f => f.formula);
  const lit = v => Formula.py(Formula.literal(v));
  function badFormulas(list) { const bad = list.map((f, i) => { const e = Formula.check(String(f), 'stmt'); return e ? `formula ${i + 1} (${f}): ${e.en}` : null; }).filter(Boolean); return bad.length ? bad.join('; ') : null; }
  const P = n => (n.graph && n.graph.position) || { x: 0, y: 0 };
  const SZ = { startEvent: [36, 36], compute: [44, 44], find: [44, 44], gateway: [44, 44], call: [132, 40], llm: [148, 48], endEvent: [36, 36] };

  /* ── layout ── */
  /* Nodes the tools place carry graph.auto; they are arranged by rule whatever order they were made in:
     variables in a row, agent populations in a row below, processes stacked below those, charts in a column on the
     right. A node a person has moved (no graph.auto) keeps its place. */
  function procHeight(p) { const kids = doc.kids(p.id).filter(n => SZ[n.type]); return kids.length ? Math.max(...kids.map(n => P(n).y + SZ[n.type][1])) + 46 + 46 : 130; }
  function procWidth(p) { const kids = doc.kids(p.id).filter(n => SZ[n.type]); return kids.length ? Math.max(240, Math.max(...kids.map(n => P(n).x + SZ[n.type][0])) + 52) : 240; }
  const auto = n => n.graph && n.graph.auto;
  const put = (n, x, y) => { const p = P(n); if (Math.abs(p.x - x) > .5 || Math.abs(p.y - y) > .5) doc.set(n.id, { graph: { ...n.graph, position: { x, y }, auto: true } }); };
  function arrange(host) {
    host = host || sc();
    const vars = doc.kids(host.id, 'variable'), agents = host.type === 'scenario' ? doc.kids(host.id, 'agent') : [], procs = doc.kids(host.id, 'process'), charts = host.type === 'scenario' ? doc.kids(host.id, 'customChart') : [];
    vars.forEach((v, i) => auto(v) && put(v, i * 104, 0));
    const yA = vars.length ? 100 : 0; agents.forEach((a, i) => auto(a) && put(a, i * 290, yA));
    let y = yA + (agents.length ? 216 : 0); procs.forEach(p => { if (auto(p)) put(p, 0, y); y = Math.max(y, P(p).y + procHeight(p) + 40); });
    const right = Math.max(380, ...procs.map(p => P(p).x + procWidth(p)), ...agents.map(a => P(a).x + 260), vars.length * 104);
    charts.forEach((c, i) => auto(c) && put(c, right + 70, yA + i * 262));
  }
  function stepSlot(p, from, type) {
    const [, h] = SZ[type]; if (!from) return { x: 0, y: 0 };
    const f = P(from), [fw, fh] = SZ[from.type] || [44, 44], branch = doc.out(from.id).length;
    return { x: Math.round(f.x + fw + (from.type === 'startEvent' ? 50 : from.type === 'gateway' ? 168 : 86)), y: Math.round(f.y + fh / 2 - h / 2 + branch * 100) };
  }
  const relayoutCharts = () => { arrange(sc()); doc.kids(sc().id, 'agent').forEach(a => arrange(a)); };

  /* the last step along the arrows, where a new step is appended */
  function tail(p) { const path = doc.path(p); let n = path[0]; const seen = new Set(); while (n && !seen.has(n.id)) { seen.add(n.id); const o = doc.out(n.id); if (!o.length) return n; n = doc.nodes[o[o.length - 1].graph.target.cell]; } return n; }
  function attach(p, type, fields, after, when) {
    const from = after ? step(p, after) : tail(p);
    if (after && !from) return { err: `there is no step called ${after} in ${p.name}` };
    if (when && (!from || from.type !== 'gateway')) return { err: `“when” only applies after a gateway; ${from ? from.name : 'the start'} is not one` };
    if (when) { const e = Formula.check(when, 'expr'); if (e) return { err: `condition (${when}): ${e.en}` }; }
    const node = doc.add(type, { ...fields, graph: { position: stepSlot(p, from, type), zIndex: 2 } }, p.id);
    if (from) doc.link(from.id, node.id, when ? { condition: when } : {});
    return { node };
  }
  function setStart(p, trigger, ticks) {
    const st = doc.kids(p.id, 'startEvent')[0] || doc.add('startEvent', { name: 'Start', graph: { position: { x: 0, y: 4 }, zIndex: 1 } }, p.id);
    const f = trigger === 'when_called' ? { subType: undefined, isActive: true, isLimited: undefined, cycles: undefined }
      : trigger === 'first_ticks' ? { subType: 'timer', isActive: true, isLimited: true, cycles: String(Math.max(1, ticks | 0 || 1)) } : { subType: 'timer', isActive: true, isLimited: false };
    doc.set(st.id, f);
  }
  function reorder(node, before) {
    if (!before) return null; const par = doc.nodes[node.parentId], target = doc.kids(par.id).find(x => x.name === before && (x.type === 'process' || x.type === 'agent'));
    if (!target) return `nothing called ${before} to run before`;
    const kids = par.children.filter(id => id !== node.id), i = kids.indexOf(target.id); kids.splice(i, 0, node.id); par.children = kids; doc.emit({ op: 'set', id: par.id }); return null;
  }
  const order = () => doc.kids(sc().id).filter(n => n.type === 'process' || n.type === 'agent').map(n => n.name).join(' → ');
  const LLM_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], OUT_TYPES = ['float', 'str', 'bool', 'list'];
  function checkLLM({ inputs, outputs, userPrompt, model }) {
    if (!Array.isArray(outputs) || !outputs.length) return 'an LLM step needs at least one output: [{name, type: float | str | bool | list}]';
    if (!Array.isArray(inputs)) return 'inputs must be a list of {name, formula}';
    const names = new Set();
    for (const x of [...inputs, ...outputs]) { if (!x || !NAME.test(x.name || '')) return `“${x && x.name}” is not a valid port name`; if (names.has(x.name)) return `${x.name} is used twice`; names.add(x.name); }
    for (const i of inputs) { const e = Formula.check(String(i.formula == null ? '' : i.formula), 'expr'); if (e) return `input ${i.name} (${i.formula}): ${e.en}`; }
    for (const o of outputs) { if (!OUT_TYPES.includes(o.type || 'float')) return `output ${o.name}: type must be ${OUT_TYPES.join(', ')}`; if (o.elementType && !['float', 'str', 'bool'].includes(o.elementType)) return `output ${o.name}: elementType must be float, str or bool`; }
    if (!String(userPrompt || '').trim()) return 'an LLM step needs a userPrompt; put {{input}} where an input goes';
    const bad = [...String(userPrompt).matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map(m => m[1]).filter(k => !inputs.some(i => i.name === k));
    if (bad.length) return `the user prompt uses {{${bad.join('}}, {{')}}} but there is no input with that name`;
    if (model && !LLM_MODELS.includes(model)) return `model must be one of ${LLM_MODELS.join(', ')}`;
    return null;
  }
  function setPorts(node, inputs, outputs) {
    inputs.forEach((x, i) => doc.add('variable', { name: x.name, subType: 'I', valueType: 'any', value: String(x.formula), graph: { position: { x: 0, y: i * 24 }, zIndex: 3 } }, node.id));
    outputs.forEach((x, i) => doc.add('variable', { name: x.name, subType: 'O', valueType: x.type || 'float', ...(x.type === 'list' && x.elementType ? { elementType: x.elementType } : {}), graph: { position: { x: 1, y: i * 24 }, zIndex: 3 } }, node.id));
  }

  const T = {
    updateOrCreateGlobalVariable({ name, valueType, value, desc }) {
      if (!NAME.test(name || '')) return fail(`“${name}” is not a valid name: use letters, digits and _`);
      let v; try { v = Formula.literal(value); } catch (e) { return fail(`value ${value}: ${e.message}`); }
      const kind = v && typeof v === 'object' ? (Array.isArray(v) ? 'list' : 'dict') : 'value';
      const fields = kind === 'dict' ? { valueType: kind, manner: 'text', dictValue: Formula.py(v) } : { valueType: kind, manner: 'text', value: Formula.py(v) };
      if (desc) fields.desc = desc;
      const ex = doc.globals().find(x => x.name === name);
      if (ex) { doc.set(ex.id, fields); return okay(`${name} updated: ${Formula.py(v)}`); }
      if (agent(name) || proc(name)) return fail(`${name} is already the name of an agent or process`);
      doc.add('variable', { name, ...fields, graph: { position: { x: doc.globals().length * 104, y: 0 }, zIndex: 1, auto: true } });
      relayoutCharts(); return okay(`${name} created: ${Formula.py(v)}`);
    },
    createOrUpdateAgent({ name, count, properties, individual, generate, desc }) {
      if (!NAME.test(name || '')) return fail(`“${name}” is not a valid name for an agent population`);
      if (doc.globals().some(v => v.name === name) || proc(name)) return fail(`${name} is already used`);
      let a = agent(name);
      const N = count != null ? Math.max(0, Math.min(20000, count | 0)) : a ? +a.initNumber : 1;
      if (!a) a = doc.add('agent', { name, subType: 'population', initNumber: N, properties: [], children: [], desc: desc || '', graph: { position: { x: doc.kids(sc().id, 'agent').length * 290, y: doc.globals().length ? 100 : 0 }, auto: true } });
      else doc.set(a.id, { initNumber: N, ...(desc ? { desc } : {}) });
      for (const [k, v] of Object.entries(properties || {})) {
        if (!NAME.test(k)) return fail(`property “${k}” is not a valid name`);
        let x; try { x = lit(v); } catch (e) { return fail(`property ${k} = ${v}: ${e.message}`); }
        const ex = doc.kids(a.id, 'variable').find(p => p.name === k), vt = /^[{]/.test(x) ? 'dict' : /^\[/.test(x) ? 'list' : 'value';
        if (ex) doc.set(ex.id, vt === 'dict' ? { dictValue: x, valueType: vt } : { value: x, valueType: vt });
        else { const i = doc.kids(a.id, 'variable').length; doc.add('variable', { name: k, valueType: vt, ...(vt === 'dict' ? { dictValue: x } : { value: x }), graph: { position: { x: i * 104, y: 0 }, auto: true } }, a.id); }
      }
      if (individual) {
        const list = (a.properties || []).filter(p => !Object.keys(individual).includes((doc.nodes[p.propertyId] || {}).name));
        for (const [k, vals] of Object.entries(individual)) {
          const pv = doc.kids(a.id, 'variable').find(p => p.name === k); if (!pv) return fail(`individual values for unknown property ${k}`);
          if (!Array.isArray(vals)) return fail(`individual.${k} must be a list, one value per instance`);
          try { list.push({ k: HB.kKey(), propertyId: pv.id, values: Object.fromEntries(vals.slice(0, N).map((v, i) => [String(i), lit(v)])) }); } catch (e) { return fail(`individual.${k}: ${e.message}`); }
        }
        doc.set(a.id, { properties: list });
      }
      if (generate) {                                             // a rule per property, worked out per instance (Index, N, random(), gauss()) and stored as plain values
        /* every property draws from its own stream, keyed by seed, population and property: two properties with the
           same rule get independent values, and regenerating one property gives the same values again */
        const streamFor = k => { let h = 2166136261; for (const ch of `${sc().randomSeed || 1}:${name}:${k}`) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0; return HB.rng(h || 1); };
        const list = (a.properties || []).filter(p => !Object.keys(generate).includes((doc.nodes[p.propertyId] || {}).name));
        a.properties = list;
        /* instance i as it starts: defaults, then its individual values, including ones generated just before */
        const inst = i => Object.fromEntries(doc.kids(a.id, 'variable').map(v => { const iv = (a.properties || []).find(p => p.propertyId === v.id); const raw = iv && iv.values[String(i)] != null ? iv.values[String(i)] : (v.valueType === 'dict' ? v.dictValue : v.value); return [v.name, Formula.literal(raw)]; }));
        for (const [k, ex] of Object.entries(generate)) {
          const pv = doc.kids(a.id, 'variable').find(p => p.name === k); if (!pv) return fail(`generate: unknown property ${k}; list it in properties first`);
          let f; try { f = Formula.compile(String(ex), 'expr').expr; } catch (e) { return fail(`generate.${k} (${ex}): ${e.message}`); }
          const rng = streamFor(k), vals = {}; try { for (let i = 0; i < N; i++) vals[String(i)] = Formula.py(f({ g: { Index: i, N }, loc: {}, self: inst(i), Tick: 0, rnd: rng })); } catch (e) { return fail(`generate.${k}: ${e.message}`); }
          list.push({ k: HB.kKey(), propertyId: pv.id, values: vals }); a.properties = list;
        }
        doc.set(a.id, { properties: list });
      }
      relayoutCharts();
      return okay(`agent population ${name}: ${N} instances, properties ${doc.kids(a.id, 'variable').map(p => `${p.name} = ${p.value != null ? p.value : p.dictValue}`).join(', ')}. Run order: ${order()}`);
    },
    createProcess({ name, desc, agent: on, trigger, ticks, before }) {
      if (!name) return fail('a process needs a name');
      if (proc(name) || agent(name) || doc.globals().some(v => v.name === name)) return fail(`${name} is already used; add steps to it with createCompute`);
      const host = on ? agent(on) : sc(); if (!host) return fail(`no agent population called ${on}`);
      const p = doc.add('process', { name, isExpand: true, desc: desc || '', graph: { position: { x: 0, y: 99999 }, zIndex: 2, auto: true } }, host.id);
      doc.add('startEvent', { name: 'Start', isActive: true, subType: 'timer', graph: { position: { x: 0, y: 4 }, zIndex: 1 } }, p.id);
      setStart(p, trigger || 'every_tick', ticks);
      const e = reorder(p, before); if (e) return fail(e);
      relayoutCharts();
      return okay(`process ${name} created${on ? ` inside agent ${on} (runs once per instance${trigger === 'when_called' ? ' when called' : ''})` : ''}; starts ${trigger === 'when_called' ? 'only when a call step runs it' : trigger === 'first_ticks' ? `in the first ${ticks} ticks` : 'every tick'}. Run order: ${order()}`);
    },
    createCompute({ process, name, formulas, after, when, desc }) {
      const p = proc(process); if (!p) return fail(`no process called ${process}; create it first`);
      if (!name) return fail('a step needs a name'); if (step(p, name)) return fail(`${process} already has a step called ${name}; use updateCompute`);
      if (!Array.isArray(formulas) || !formulas.length) return fail('formulas must be a non-empty list');
      const bad = badFormulas(formulas); if (bad) return fail(bad);
      const r = attach(p, 'compute', { name, desc: desc || '', formulas: fl(formulas) }, after, when); if (r.err) return fail(r.err);
      relayoutCharts(); return okay(`step ${name} added to ${process} with ${formulas.length} formulas`);
    },
    updateCompute({ process, name, formulas, newName }) {
      const p = proc(process); if (!p) return fail(`no process called ${process}`);
      const s = step(p, name); if (!s || s.type !== 'compute') return fail(`no compute step called ${name} in ${process}`);
      const bad = badFormulas(formulas || []); if (bad) return fail(bad);
      doc.set(s.id, { formulas: fl(formulas), ...(newName ? { name: newName } : {}) });
      return okay(`step ${newName || name} now has ${formulas.length} formulas`);
    },
    createExclusiveConditionGateway({ process, name, after, when }) {
      const p = proc(process); if (!p) return fail(`no process called ${process}`); if (step(p, name)) return fail(`${process} already has a step called ${name}`);
      const r = attach(p, 'gateway', { name, subType: 'exclusiveCondition' }, after, when); if (r.err) return fail(r.err);
      relayoutCharts(); return okay(`gateway ${name} added; add its branches with createCompute(after="${name}", when=...)`);
    },
    createFind({ process, name, scope, after, when }) {
      const p = proc(process); if (!p) return fail(`no process called ${process}`); if (step(p, name)) return fail(`${process} already has a step called ${name}`);
      const e = Formula.check(scope || '', 'expr'); if (e) return fail(`scope (${scope}): ${e.en}`);
      const r = attach(p, 'find', { name, scope }, after, when); if (r.err) return fail(r.err);
      relayoutCharts(); return okay(`find ${name} selects ${scope}`);
    },
    createCall({ process, name, find, callProcess, after, when }) {
      const p = proc(process); if (!p) return fail(`no process called ${process}`); if (step(p, name)) return fail(`${process} already has a step called ${name}`);
      const callee = proc(callProcess); if (!callee) return fail(`no process called ${callProcess} to call`);
      const owner = find ? step(p, find) : null; if (find && (!owner || owner.type !== 'find')) return fail(`no find step called ${find} in ${process}`);
      const r = attach(p, 'call', { name, owner: owner ? owner.id : '', callProcessId: callee.id }, after, when); if (r.err) return fail(r.err);
      relayoutCharts(); return okay(`call ${name} runs ${callProcess}${owner ? ` for each instance ${find} found` : ''}`);
    },
    /* an LLM step (official node type `llm`): a model decides, given the inputs worked out by formulas; its outputs
       become local names the later steps of the process read. Ports are child variables, subType 'I' / 'O'. */
    createLLM({ process, name, inputs, outputs, systemPrompt, userPrompt, model, after, when, desc } = {}) {
      const p = proc(process); if (!p) return fail(`no process called ${process}; create it first`);
      if (!name) return fail('a step needs a name'); if (step(p, name)) return fail(`${process} already has a step called ${name}; use updateLLM`);
      const err = checkLLM({ inputs: inputs || [], outputs, userPrompt, model }); if (err) return fail(err);
      const r = attach(p, 'llm', { name, desc: desc || '', provider: 'anthropic', model: model || HB.LLM_MODEL, params: { temperature: 1, maxRetries: 2, timeout: 60 }, systemPrompt: systemPrompt || '', userPrompt }, after, when);
      if (r.err) return fail(r.err);
      setPorts(r.node, inputs || [], outputs);
      relayoutCharts();
      return okay(`LLM step ${name} added to ${process}: ${(inputs || []).length} inputs, outputs ${outputs.map(o => o.name).join(', ')} (local names the later steps of ${process} read). It has no recorded answers yet: call sampleLLM before runModel.`);
    },
    updateLLM({ process, name, newName, inputs, outputs, systemPrompt, userPrompt, model } = {}) {
      const p = proc(process); if (!p) return fail(`no process called ${process}`);
      const s = step(p, name); if (!s || s.type !== 'llm') return fail(`no LLM step called ${name} in ${process}`);
      const cur = { inputs: doc.kids(s.id, 'variable').filter(v => v.subType === 'I').map(v => ({ name: v.name, formula: v.value })),
        outputs: doc.kids(s.id, 'variable').filter(v => v.subType === 'O').map(v => ({ name: v.name, type: v.valueType, elementType: v.elementType })) };
      const next = { inputs: inputs || cur.inputs, outputs: outputs || cur.outputs, userPrompt: userPrompt != null ? userPrompt : s.userPrompt, model: model || s.model };
      const err = checkLLM(next); if (err) return fail(err);
      const was = HB.sig(doc, s);
      doc.set(s.id, { ...(newName ? { name: newName } : {}), ...(systemPrompt != null ? { systemPrompt } : {}), ...(userPrompt != null ? { userPrompt } : {}), ...(model ? { model } : {}) });
      if (inputs || outputs) { doc.kids(s.id, 'variable').forEach(v => doc.del(v.id)); setPorts(s, next.inputs, next.outputs); }
      const stale = HB.sig(doc, s) !== was && (s.samples || []).length;
      return okay(`LLM step ${newName || name} updated${stale ? '; its recorded answers no longer count: call sampleLLM again before runModel' : ''}`);
    },
    /* the small real run the checks need: the first ticks, a capped number of real calls, answers recorded on the
       steps; later runModel / findDecidingSettings / compare answer from them (nearest inputs) and cost nothing */
    async sampleLLM({ ticks, calls } = {}) {
      if (!Object.values(doc.nodes).some(n => n.type === 'llm')) return fail('the model has no LLM step');
      if (typeof LLM === 'undefined') return fail('LLM steps cannot be run here');
      const t = Math.max(1, Math.min(5, ticks | 0 || 2)), cap = Math.max(5, Math.min(60, calls | 0 || 30));
      let r; try { r = await LLM.sample(doc, { ticks: t, cap }); }
      catch (e) { const n = doc.nodes[e.node]; return fail(`the sample stopped${e.tick ? ` at tick ${e.tick}` : ''}${n ? ` in ${n.name}` : ''}: ${e.message}`); }
      const lines = Object.values(doc.nodes).filter(n => n.type === 'llm').map(n => {
        const S = HB.fresh(doc, n) ? n.samples : [], outs = doc.kids(n.id, 'variable').filter(v => v.subType === 'O');
        const spread = outs.map(o => { const xs = S.map(s => s.out && s.out[o.name]);
          if ((o.valueType || 'float') === 'float') { const ns = xs.map(Number).filter(isFinite); return ns.length ? `${o.name} min ${short(Math.min(...ns))} mean ${short(ns.reduce((a, b) => a + b, 0) / ns.length)} max ${short(Math.max(...ns))}` : `${o.name}: no numbers`; }
          const d = [...new Set(xs.map(x => typeof x === 'string' ? x.slice(0, 40) : JSON.stringify(x)))]; return `${o.name}: ${d.length} different (${d.slice(0, 4).join(' | ')})`; }).join('; ');
        const ex = S.slice(0, 3).map(s => `  ${JSON.stringify(s.in)} → ${JSON.stringify(s.out)}`).join('\n');
        return `${n.name}: ${S.length} recorded answers. ${spread}\n${ex}`;
      });
      return okay(`sampled ${r.ticks} ticks with ${r.calls} real calls ($${r.cost.toFixed(4)}). The other requests in those ticks reused the nearest recorded answer, and so will every runModel from now on (it costs nothing and is only as good as these samples: say so when you report results, and they are run for real after the person confirms).\n${lines.join('\n')}`);
    },
    deleteNode({ name, process, agent: on }) {
      const p = process && proc(process), a = on && agent(on);
      const n = p ? step(p, name) : a ? (doc.kids(a.id, 'variable').find(x => x.name === name) || doc.kids(a.id, 'process').find(x => x.name === name)) : (doc.globals().find(x => x.name === name) || proc(name) || agent(name) || doc.kids(sc().id, 'customChart').find(x => x.name === name));
      if (!n) return fail(`nothing called ${name}${process ? ' in ' + process : on ? ' in ' + on : ''}`);
      if (p) { const ins = Object.values(doc.nodes).filter(s => s.type === 'successor' && s.graph.target.cell === n.id), outs = doc.out(n.id);
        if (ins.length === 1 && outs.length === 1) doc.link(ins[0].graph.source.cell, outs[0].graph.target.cell, ins[0].condition ? { condition: ins[0].condition } : {}); }
      doc.del(n.id); relayoutCharts(); return okay(`${name} deleted`);
    },
    createChart({ name, items }) {
      if (!Array.isArray(items) || !items.length) return fail('a chart needs at least one item');
      const ys = []; for (const it of items) { const v = doc.globals().find(x => x.name === it.variable); if (!v) return fail(`no global variable called ${it.variable}`); ys.push({ k: HB.kKey(), method: 'latest', referenceId: v.id, referenceField: it.field || '' }); }
      const ex = doc.kids(sc().id, 'customChart').find(x => x.name === name);
      if (ex) doc.set(ex.id, { yAxisItems: ys }); else doc.add('customChart', { name, yAxisItems: ys, xAxisItem: { k: HB.kKey(), referenceId: '_tick', method: 'latest' }, graph: { position: { x: 0, y: 0 }, zIndex: 7, size: { width: 360, height: 230 }, auto: true } });
      relayoutCharts(); return okay(`chart ${name} plots ${items.map(i => i.variable + (i.field ? `['${i.field}']` : '')).join(', ')}`);
    },
    updateScenarioSettings({ totalTicks, randomSeed }) {
      const patch = {}; if (totalTicks) patch.totalTicks = Math.max(1, Math.min(5000, totalTicks | 0)); if (randomSeed != null) patch.randomSeed = randomSeed | 0;
      doc.set(sc().id, patch); return okay(`scenario: ${sc().totalTicks || 100} ticks, seed ${sc().randomSeed || 1}`);
    },
    runModel({ seeds, compare, watch } = {}) {
      verdict = null;
      try { const R = HB.run(doc);
        const note = R.llm ? `\n(LLM steps answered from ${Object.values(doc.nodes).filter(n => n.type === 'llm').map(n => `${(n.samples || []).length} recorded answers of ${n.name}`).join(', ')}, nearest inputs; not a real run.)` : '';
        return okay(report(R) + note + acrossSeeds(R, seeds) + variants(R, compare, watch, seeds), verdict ? { verdict } : {}); }
      catch (e) { const n = doc.nodes[e.node]; return fail(`error at tick ${e.tick}${n ? ` in ${n.name || n.type}` : ''}: ${e.message}`); }
    },
    /* Which settings decide the results: each number setting moved down and up by about half again, one at a time,
       with the same seed. A result that moves a lot with a setting nobody gave is a question for the person, not
       something to tune away. */
    async findDecidingSettings({ watch, stated } = {}) {
      const W = (Array.isArray(watch) ? watch : []).map(String).filter(Boolean);
      if (!W.length) return fail(`list the results you report in watch, e.g. ["Market['price']", "Households mean loan"]`);
      let R0; const t0 = Date.now(); try { R0 = HB.run(doc); } catch (e) { const n = doc.nodes[e.node]; return fail(`the model fails at tick ${e.tick}${n ? ` in ${n.name || n.type}` : ''}: ${e.message}`); }
      const per = Date.now() - t0 + 2;
      const base = series(R0), ks = [], missing = [];
      W.forEach(w => { const k = Object.keys(base).find(x => norm(x) === norm(w)); if (k) ks.push(k); else missing.push(w); });
      if (!ks.length) return fail(`not numbers in this model: ${missing.join(', ')} (use Name['key'] or “Population mean property”)`);
      const cyc = Object.fromEntries(ks.map(k => [k, swings(base[k])])), b0 = Object.fromEntries(ks.map(k => [k, levelOf(base[k], cyc[k])]));
      /* how far each result moves between random seeds, so a difference caused by one setting is not mistaken for noise */
      const noise = {};
      if (live()) { const lv = [b0, ...[1, 2, 3, 4].map(j => { try { const m = series(HB.run(doc, { seed: (sc().randomSeed || 1) + j })); return Object.fromEntries(ks.map(k => [k, levelOf(m[k], cyc[k])])); } catch (e) { return null; } }).filter(Boolean)];
        ks.forEach(k => { const v = lv.map(m => m[k]).filter(x => typeof x === 'number' && isFinite(x)); noise[k] = v.length > 1 ? (Math.max(...v) - Math.min(...v)) / 2 : 0; }); }
      /* about 40 seconds at most. A fast model gets every setting moved both ways; a slow one first moves every
         setting up, then down for the ones whose upper side moved a result, then the rest as time allows */
      const S = settingsOf(), BUDGET = 40000, tb = Date.now(), over = () => Date.now() - tb > BUDGET;
      const plan = S.list.map(c => ({ c, todo: c.zero ? [c.probe] : bump(c.value), done: [] })).filter(p => p.todo.length);
      const own = new Set((Array.isArray(stated) ? stated : []).map(norm)), fx = Object.fromEntries(ks.map(k => [k, []])), errs = [];
      let runs = 0;
      const one = async (p, nv) => {
        await new Promise(res => setTimeout(res, 0));          // let the page breathe between runs
        p.done.push(nv); const c = p.c;
        let now; try { now = series(HB.run(changed({ set: { [c.key]: nv } }))); runs++; } catch (e) { errs.push(`${c.key} = ${short(nv)}: ${e.message}`); return; }
        ks.forEach(k => { const a = now[k]; if (!a) return; const av = levelOf(a, cyc[k]), bv = b0[k], d = (av - bv) / Math.max(Math.abs(bv), 0.05 * rangeOf(base[k], a), 1e-12); fx[k].push({ c, nv, av, d }); });
      };
      if (plan.reduce((s, p) => s + p.todo.length, 0) * per <= BUDGET) { for (const p of plan) for (const nv of p.todo) { if (over()) break; await one(p, nv); } }
      else {
        for (const p of plan) { if (over()) break; await one(p, p.todo[p.todo.length - 1]); }
        const moved = p => ks.some(k => fx[k].some(e => e.c === p.c && Math.abs(e.d) >= 0.1));
        const rest = plan.filter(p => p.done.length && p.todo.length > 1);
        for (const p of [...rest.filter(moved), ...rest.filter(p => !moved(p))]) { if (over()) break; await one(p, p.todo[0]); }
      }
      const tag = c => (c.state ? ' (start)' : '') + (c.each ? ' (each)' : '') + (c.zero ? ' (off)' : '');
      const deciding = new Map(), out = [`What decides each result: ${plan.filter(p => p.done.length).length} number settings, each moved down and up by about half again (×⅔ and ×1.5; a fraction goes at most halfway to 1; a whole number stays whole), one at a time with the same seed — ${runs} runs.` +
        (plan.some(p => p.c.state) ? ' (start) marks the starting value of something the model changes as it runs.' : '') +
        (plan.some(p => p.c.each) ? ' (each) marks a property whose instances have their own values: they were all scaled together, and the value shown is their mean.' : '') +
        (plan.some(p => p.c.zero) ? ' (off) marks a setting that is 0 and that no formula changes, so it switches something off: it was tried at a small value (half the smallest other value beside it) to see whether what it stands for matters.' : '')];
      ks.forEach(k => {
        const by = new Map(); fx[k].forEach(e => { const g = by.get(e.c.key) || { c: e.c, sides: [] }; g.sides.push(e); by.set(e.c.key, g); });
        const ranked = [...by.values()].map(g => ({ ...g, top: Math.max(...g.sides.map(e => Math.abs(e.d))), gap: Math.max(...g.sides.map(e => Math.abs(e.av - b0[k]))) })).sort((x, y) => y.top - x.top);
        out.push(`  ${k} as built: ${cyc[k] ? `last-quarter mean ${short(b0[k])} (it swings)` : `final ${short(b0[k])}`}${noise[k] ? `; under 5 seeds it varies by ±${short(noise[k])}` : ''}`);
        const shown = ranked.filter(g => g.top >= 0.1).slice(0, 5);
        shown.forEach(g => {
          const decides = g.top > 0.25 && g.gap > 2 * (noise[k] || 0);
          if (decides) { const nk = norm(g.c.key); if (!deciding.has(nk)) deciding.set(nk, { setting: g.c.key, value: g.c.value, results: [] }); deciding.get(nk).results.push(k); }
          out.push(`    ${decides ? '✱' : ' '} ${g.c.key}${tag(g.c)} ${short(g.c.value)} → ` + g.sides.map(e => `${short(e.nv)}: ${short(e.av)} (${e.d > 0 ? '+' : ''}${+(e.d * 100).toPrecision(3)}%)`).join('; → ') + (g.top > 0.25 && !decides ? '  (within the spread across seeds)' : ''));
        });
        const rest = ranked.length - shown.length; if (rest > 0) out.push(`      ${rest} other setting${rest === 1 ? '' : 's'} move${rest === 1 ? 's' : ''} it by less than 10%${shown.length < 5 ? '' : ' or less than those above'}.`);
        if (!ranked.length) out.push('      no setting could be moved for it.');
      });
      if (missing.length) out.push(`  (not numbers in this model: ${missing.join(', ')})`);
      if (S.zeros.length) out.push(`  Also 0 and never changed by a formula, so not moved (there is nothing beside them to size a step by): ${S.zeros.join(', ')}. If one of them stands for an effect in the person's story, or one they did not mention, test it with runModel compare at a plausible value.`);
      if (S.unused) out.push(`  (${S.unused} setting${S.unused === 1 ? '' : 's'} that no formula, condition or scope reads ${S.unused === 1 ? 'was' : 'were'} left out: ${S.unused === 1 ? 'it cannot' : 'they cannot'} change anything)`);
      const half = plan.filter(p => p.done.length && p.done.length < p.todo.length), none = plan.filter(p => !p.done.length);
      if (half.length || none.length) out.push(`  (the model is slow, about ${short(per / 1000)} s a run: ` + [half.length ? `${half.length} setting${half.length === 1 ? ' was' : 's were'} moved up only (${half.map(p => p.c.key).join(', ')})` : '', none.length ? `${none.length} ${none.length === 1 ? 'was' : 'were'} not moved: ${none.map(p => p.c.key).join(', ')}` : ''].filter(Boolean).join('; ') + ')');
      if (S.more) out.push(`  (${S.more} more settings were not considered; the first 60 were)`);
      out.push('  A value moved outside what it can mean (an hour past 24, a share above 1, a count below 1) says nothing about the result: ignore that side.');
      if (errs.length) out.push(`  (could not run ${errs.length} change${errs.length === 1 ? '' : 's'}: ${errs.slice(0, 4).join('; ')})`);
      const dec = [...deciding.values()], mine = dec.filter(d => !own.has(norm(d.setting))), theirs = dec.filter(d => own.has(norm(d.setting)));
      if (!dec.length) out.push('\nNo single setting moves a result by more than 25%: the results do not hang on one number.');
      else {
        out.push(`\nSettings that decide a result (✱, more than 25% either way): ${dec.map(d => d.setting).join(', ')}.`);
        if (theirs.length) out.push(`  The person gave: ${theirs.map(d => d.setting).join(', ')} — nothing to ask; the results depend on what they said.`);
        if (mine.length) out.push(`  Not given by the person: ${mine.map(d => `${d.setting} = ${short(d.value)} (decides ${d.results.join(', ')})`).join('; ')}.\n  Do not tune or rewrite the model to make this go away. If the dependence comes from a rule that is not in the person's story (a fixed step, a cap, a switch at a fixed tick, a 0 that switches off an effect they described), rework that rule. Otherwise it is a fact only the person knows: it becomes a question for them after the independent review (askPerson; you will be told when). If they did give a value, run this again with it in stated.`);
      }
      return okay(out.join('\n'), { deciding: mine.map(d => ({ key: norm(d.setting), setting: d.setting, results: d.results })), stated: [...own], statedDeciding: theirs.map(d => d.setting), judged: ks.map(norm) });
    },
    /* put one setting to the person: their story did not fix it and the results hang on it. The model keeps its value
       until they answer; the card shows the result under each option. */
    askPerson({ setting, question, options, watch } = {}) {
      if (!question || !String(question).trim()) return fail('give the question to show the person, in their language');
      let opts = (Array.isArray(options) ? options : []).map(o => ({ value: typeof o.value === 'string' ? Number(o.value) : o.value, label: String(o.label || '').trim() })).filter(o => typeof o.value === 'number' && isFinite(o.value) && o.label);
      if (opts.length < 2) return fail('give 2–3 options, each {value, label}: a value the setting could take and what it would mean in the person\'s story');
      opts = opts.filter((o, i) => opts.findIndex(p => p.value === o.value) === i).slice(0, 3);
      const W = (Array.isArray(watch) ? watch : []).map(String).filter(Boolean);
      if (!W.length) return fail('list in watch the results the answer changes');
      const p = priceOptions(setting || '', opts, W); if (p.err) return fail(p.err);
      const rows = p.opts.map(o => `  ${o.label} (${setting} = ${short(o.value)}${o.current ? ', as built' : ''}): ` + o.results.map(r => `${r.name} ${r.how} ${short(r.value)}`).join('; '));
      if (p.same) return fail(`Not asked: every option gives about the same results (within 5%):\n${rows.join('\n')}\nThe answer would change nothing the person cares about, so there is nothing to ask. Ask about a setting that moves the results, or none.`);
      const each = !!eachOf(setting);
      return okay(`Saved for the person. It is shown with your proposal, with the results under each option recomputed on the model as it is then (a question whose setting is gone, or whose options no longer change the results, is dropped):\n${rows.join('\n')}\nUntil they answer, the model keeps ${setting} = ${short(p.cur)}.${each ? ` (Each instance has its own ${setting}: an option sets their mean, each instance keeping its place.)` : ''} When you report results, give the result under each option, one short line each, and do not choose for them.`,
        { asked: { key: norm(setting), setting, question: String(question).trim(), options: p.opts, watch: p.ks, ...(each ? { mean: true } : {}) } });
    },
    /* how something should work, where the story is silent, contradicts itself or reads two ways: shown to the person
       at once; the model keeps the option it has until they answer */
    askHow({ about, question, options, built, why } = {}) {
      if (!question || !String(question).trim()) return fail('give the question to show the person, in their language');
      const O = (Array.isArray(options) ? options : []).filter(o => o && o.label).map(o => ({ label: String(o.label).trim(), builds: String(o.builds || '').trim() })).slice(0, 3);
      if (O.length < 2) return fail('give 2–3 options, each {label, builds}: a way it could work and what the model would do with it');
      const b = Number.isInteger(built) && built >= 0 && built < O.length ? built : -1;
      const kind = ['gap', 'conflict', 'ambiguity'].includes(about) ? about : 'gap';
      return okay(`Shown to the person: “${String(question).trim()}” (${O.map((o, i) => `${i}. ${o.label}${i === b ? ' — as built' : ''}`).join('; ')}). Do not build that part yet${b >= 0 ? ' any further (it has option ' + b + ' now)' : ''}: build the rest of what they said, and when their answer comes back as a message, build that part to match it.`,
        { how: { key: 'how:' + norm(question), about: kind, question: String(question).trim(), options: O, built: b, why: String(why || '').trim() } });
    },
    /* before anything is built in a new model: the structure in the person's words, for them to agree or correct */
    proposeStructure({ summary, actors, quantities, steps, time, results } = {}) {
      if (!summary || !String(summary).trim()) return fail('give one line on what the model is, in the person\'s language');
      const L = x => Array.isArray(x) ? x : [], S = x => x == null ? '' : String(x).trim();
      const A = L(actors).filter(a => a && a.name).map(a => ({ name: S(a.name), count: S(a.count), each: S(a.each), differs: S(a.differs), filled: !!a.filled })).slice(0, 8);
      const Q = L(quantities).filter(q => q && q.name).map(q => ({ name: S(q.name), start: S(q.start), filled: !!q.filled })).slice(0, 12);
      const St = L(steps).filter(s => s && s.does).map(s => ({ who: S(s.who), does: S(s.does), filled: !!s.filled })).slice(0, 14);
      if (!St.length) return fail('list what happens each tick, in order, as steps ({who, does})');
      if (!A.length && !Q.length) return fail('list who acts (actors) or what is tracked (quantities)');
      const filled = [...A, ...Q, ...St].filter(x => x.filled).length;
      return okay(`Shown to the person: ${A.length} kind${A.length === 1 ? '' : 's'} of actor, ${Q.length} tracked quantit${Q.length === 1 ? 'y' : 'ies'}, ${St.length} step${St.length === 1 ? '' : 's'} each tick${filled ? `, ${filled} part${filled === 1 ? '' : 's'} you filled in` : ''}. End your turn now and build nothing: they agree it (then you build exactly this) or correct it (then change it and show it again).`,
        { structure: { summary: S(summary), actors: A, quantities: Q, steps: St, time: S(time), results: L(results).map(S).filter(Boolean).slice(0, 6) } });
    },
    /* before any results: the model in the person's words, for them to confirm or correct */
    proposeModel({ summary, points, assumptions } = {}) {
      if (!summary || !String(summary).trim()) return fail('give one line on what the model is, in the person\'s language');
      const P = (Array.isArray(points) ? points : []).filter(p => p && p.said && p.built).map(p => ({ said: String(p.said).trim(), built: String(p.built).trim() })).slice(0, 12);
      if (!P.length) return fail('list each point the person made (said) and what the model does with it (built)');
      const A = (Array.isArray(assumptions) ? assumptions : []).filter(a => a && a.what).map(a => ({ what: String(a.what).trim(), value: a.value == null ? '' : String(a.value).trim(), decides: !!a.decides, rule: !!a.rule })).slice(0, 10);
      try { HB.run(doc); } catch (e) { const n = doc.nodes[e.node]; return fail(`the model does not run yet (tick ${e.tick}${n ? `, ${n.name || n.type}` : ''}: ${e.message}); fix it before showing it`); }
      return okay(`Shown to the person for confirmation: ${P.length} point${P.length === 1 ? '' : 's'}, ${A.length} setting${A.length === 1 ? '' : 's'} you chose. Stop here and wait: they will confirm it (then you run it and report the results) or correct it.`,
        { proposal: { summary: String(summary).trim(), points: P, assumptions: A } });
    },
    getModel() { return okay(describe(doc)); },
  };
  /* for the page: the person answered a question; set the value in the model itself */
  Object.defineProperty(T, 'applySetting', { enumerable: false, value: (target, x) => {
    const g = sc(); let m;
    if ((m = /^\s*([A-Za-z_]\w*)\s*\[\s*['"]([^'"]+)['"]\s*\]\s*$/.exec(target))) { const gv = doc.kids(g.id, 'variable').find(n => n.name === m[1]); const f = gv && gv.valueType === 'dict' ? 'dictValue' : 'value'; const d = gv && Formula.literal(gv[f] || '{}'); if (!d || !(m[2] in d)) return fail(`no ${target}`); d[m[2]] = x; doc.set(gv.id, { [f]: Formula.py(d) }); }
    else if ((m = /^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*$/.exec(target))) { const a = doc.kids(g.id, 'agent').find(n => n.name === m[1]); const pv = a && doc.kids(a.id, 'variable').find(n => n.name === m[2]); if (!pv) return fail(`no ${target}`);
      const s = indiv(a, pv), ys = s ? scaled(s, x) : null;          // instances with their own values keep their places around the new mean
      if (ys) doc.set(a.id, { properties: (a.properties || []).map(p => p.propertyId === pv.id ? { ...p, values: Object.fromEntries(ys.map((y, i) => [String(i), Formula.py(y)])) } : p) });
      else { doc.set(pv.id, { value: Formula.py(x) }); doc.set(a.id, { properties: (a.properties || []).filter(p => p.propertyId !== pv.id) }); } }
    else if ((m = /^\s*([A-Za-z_]\w*)\s*$/.exec(target))) { const gv = doc.kids(g.id, 'variable').find(n => n.name === m[1]); if (!gv) return fail(`no ${target}`); doc.set(gv.id, { value: Formula.py(x) }); }
    else return fail(`cannot read ${target}`);
    return okay(`${target} = ${short(x)}`);
  } });
  /* for the agent loop: can a check that changed these settings still be run on the model as it is now? */
  Object.defineProperty(T, 'canTest', { enumerable: false, value: it => { try { changed({ set: Object.fromEntries((it.set || []).map(k => [k, 0])), skip: it.skip || [] }); return true; } catch (e) { return false; } } });
  /* for the agent loop: a question asked earlier, priced again on the model as it is now (shown with the proposal) */
  Object.defineProperty(T, 'reprice', { enumerable: false, value: q => {
    if (typeof currentValue(q.setting) !== 'number') return { ok: false, why: 'the model no longer has this setting', zh: '模型里已经没有这个设置' };
    const p = priceOptions(q.setting, q.options || [], q.watch || []);
    if (p.err) return { ok: false, why: p.err, zh: '模型改过之后算不出来' };
    if (p.same) return { ok: false, why: 'its options no longer change the results', zh: '模型改过之后，几个选项的结果已经一样' };
    return { ok: true, asked: { ...q, options: p.opts } };
  } });
  /* for the agent loop: what the model is, as a short hash — the same model gives the same value. Layout, notes and
     charts are left out: they do not change what the model does */
  Object.defineProperty(T, 'fingerprint', { enumerable: false, value: () => {
    const chart = id => (doc.nodes[id] || {}).type === 'customChart';
    const rep = (k, v) => k === 'desc' || k === 'isExpand' || k === 'samples' || k === 'samplesFor' ? undefined : k === 'graph' ? (v && v.source ? [v.source.cell, v.target && v.target.cell] : undefined) : k === 'children' && Array.isArray(v) ? v.filter(c => !chart(c)) : v;
    let h = 2166136261, n = 0;
    for (const id of Object.keys(doc.nodes).sort()) { if (chart(id)) continue; n++; const s = id + JSON.stringify(doc.nodes[id], rep); for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; }
    return h.toString(36) + '.' + n;
  } });
  /* for every numeric global (or dict field): where it started, its lowest and highest points and when, where it ended */
  function paths(R) {
    const out = [], N = R.ticks, at = sampleTicks(N);
    R.names.forEach((n, i) => {
      const v0 = R.trace[N][i], keys = typeof v0 === 'number' ? [null] : v0 && typeof v0 === 'object' && !Array.isArray(v0) ? Object.keys(v0).filter(k => typeof v0[k] === 'number') : [];
      keys.slice(0, 14).forEach(k => {
        const s2 = R.trace.map(tr => { const x = tr[i]; return k == null ? x : x && x[k]; }); if (s2.every(x => x === s2[0])) return;
        let lo = 0, hi = 0; s2.forEach((x, t) => { if (x < s2[lo]) lo = t; if (x > s2[hi]) hi = t; });
        const run = s2.slice(1).filter(x => typeof x === 'number'), mean = run.length ? run.reduce((a, b) => a + b, 0) / run.length : NaN;
        out.push(`  ${k == null ? n : `${n}['${k}']`}: ${short(s2[0])} → min ${short(s2[lo])}@${lo}, max ${short(s2[hi])}@${hi} → ${short(s2[N])}; mean over ticks 1–${N} ${short(mean)}  [${at.map(t => short(s2[t])).join(', ')}]; ${shape(s2)}`);
      });
    });
    return out.slice(0, 40).join('\n') || '  (nothing changed)';
  }
  /* the same model with one thing changed: a starting value set, or a step switched off. Shows which numbers move,
     so a result can be traced to the mechanism that produces it (or found to hang on a constant) */
  /* every number a run produces, by the name the agent uses for it: final value, mean over the run, tick by tick */
  const series = R => { const m = {}; R.names.forEach((nm, i) => { const v0 = R.trace[R.ticks][i];
    const keys = typeof v0 === 'number' ? [null] : v0 && typeof v0 === 'object' && !Array.isArray(v0) ? Object.keys(v0).filter(k => typeof v0[k] === 'number') : [];
    keys.forEach(k => { const xs = R.trace.map(tr => k == null ? tr[i] : tr[i] && tr[i][k]); const run = xs.slice(1).filter(x => typeof x === 'number');
      m[k == null ? nm : `${nm}['${k}']`] = { end: xs[R.ticks], mean: run.length ? run.reduce((a, b) => a + b, 0) / run.length : NaN, xs }; }); });
    (R.pops || []).forEach((p, pi) => p.props.forEach(k => { const xs = (R.popFinal[pi] || []).map(x => x[k]).filter(v => typeof v === 'number'); if (xs.length) m[`${p.name} mean ${k}`] = { end: xs.reduce((a, b) => a + b, 0) / xs.length }; }));
    return m; };
  const kind = t => /^(flat|settled|levels)/.test(t) ? 'settles' : /^(ALTERNATES|moves|swings)/.test(t) ? 'swings' : /^rising/.test(t) ? 'rising' : /^falling/.test(t) ? 'falling' : null;
  const norm = x => String(x).replace(/\s+/g, '').replace(/"/g, "'");
  const tailMean = xs => { const t = xs.slice(Math.max(1, Math.floor((xs.length - 1) * 0.75))).filter(y => typeof y === 'number'); return t.length ? t.reduce((p, q) => p + q, 0) / t.length : NaN; };
  /* the value a result settles at: its final value, or its last-quarter mean when it swings (the final value of a
     cycle depends on where the run stops) */
  const swings = s => !!(s && s.xs && kind(shape(s.xs)) === 'swings');
  const levelOf = (s, cyc) => s ? (cyc && s.xs ? tailMean(s.xs) : s.end) : NaN;
  const rangeOf = (...ss) => Math.max(...ss.flatMap(s => s && s.xs ? s.xs.filter(y => typeof y === 'number') : s ? [s.end] : []).map(y => Math.abs(y)), 1e-12);
  const live = () => Object.values(doc.nodes).some(x => x.type !== 'agent' && /\b(random|gauss)\s*\(/.test(JSON.stringify(x)));
  function variants(R0, list, watch, seeds) {
    if (!Array.isArray(list) || !list.length) return '';
    const base = series(R0), pct = (a, b) => a === b ? '' : Math.abs(a) > 1e-12 ? ` (${b > a ? '+' : ''}${+((b - a) / Math.abs(a) * 100).toPrecision(3)}%)` : '';
    const out = ['\nCompared with the model as built (same seed; final value, and mean over the run):'];
    /* with seeds, watched numbers are also compared across seeds, so a difference that holds only for one draw shows */
    const nSeeds = Math.max(0, Math.min(10, seeds | 0));
    const seedList = nSeeds >= 2 && live() ? Array.from({ length: nSeeds }, (_, j) => (sc().randomSeed || 1) + j) : [];
    const finalsAcross = d => seedList.map(sd => series(HB.run(d, { seed: sd })));
    let baseAcross = null;
    const acrossBase = () => (baseAcross = baseAcross || finalsAcross(doc));
    verdict = { rework: [], lines: [], items: [], unjudged: [], roles: 0, noWatch: false };
    const spread = (runs, k) => { const v = runs.map(m => m[k] && m[k].end).filter(x => typeof x === 'number').sort((a, b) => a - b); return v.length ? `${short(v[0])} / ${short(v[Math.floor(v.length / 2)])} / ${short(v[v.length - 1])}` : '—'; };
    /* an assumption is tested on both sides of the value the model was built with: moving a step from 1 to 0.5
       says nothing about 1.5, which may be where the result flips */
    const runList = [];
    list.slice(0, 4).forEach((v, vi) => {
      const lab = v.label || `variant ${vi + 1}`, own = { ...v, label: lab }; runList.push(own);
      if (v.role !== 'assumption' || !v.set || v.skip && v.skip.length) return;
      const mirror = {}; let up = null;
      for (const [k, x] of Object.entries(v.set)) {
        const c = currentValue(k), n = typeof x === 'string' ? Number(x) : x;
        if (typeof c !== 'number' || typeof n !== 'number' || !isFinite(n) || c === n) return;
        let m = c > 0 && n > 0 ? c * c / n : 2 * c - n;
        if (Number.isInteger(c) && Number.isInteger(n)) m = Math.round(m);
        if (!isFinite(m) || m === c) return;
        mirror[k] = +m.toPrecision(4); if (up == null) up = n > c;
      }
      /* each side is its own test: a pass on one side must not clear a failure on the other */
      own.side = up ? 'up' : 'down';
      runList.push({ ...v, set: mirror, label: `${lab} — other side`, side: up ? 'down' : 'up' });
    });
    runList.forEach((v, vi) => {
      const label = v.label || `variant ${vi + 1}`, what = [...Object.entries(v.set || {}).map(([k, x]) => `${k} = ${typeof x === 'string' ? x : short(x)}`), ...(v.skip || []).map(x => `${x} off`)].join(', ');
      let copy; try { copy = changed(v); } catch (e) { out.push(`  “${label}”: cannot apply — ${e.message}`); return; }
      let R; try { R = HB.run(copy); } catch (e) { const n = copy.nodes[e.node]; out.push(`  “${label}” (${what}): error at tick ${e.tick}${n ? ` in ${n.name || n.type}` : ''}: ${e.message}`); return; }
      const now = series(R), rows = [];
      let vAcross = null; const acrossVar = () => (vAcross = vAcross || finalsAcross(copy));
      const echo = new Set(Object.keys(v.set || {}).map(norm)), watched = (Array.isArray(watch) ? watch : []).map(norm), seen = [];
      for (const [k, b] of Object.entries(base)) {
        const a = now[k]; if (!a || echo.has(norm(k))) continue;
        const rel = x => Math.abs(x[0] - x[1]) / Math.max(Math.abs(x[0]), Math.abs(x[1]), 1e-12);
        const dEnd = rel([b.end, a.end]), dMean = b.mean != null ? rel([b.mean, a.mean]) : 0;
        const wi = watched.indexOf(norm(k)); if (wi >= 0) seen.push(wi);
        if (Math.max(dEnd, dMean) > 1e-9 || wi >= 0) rows.push([wi >= 0 ? 1e9 - wi : (dEnd + dMean) / 2, Math.max(dEnd, dMean) <= 1e-9 ? `    ${k}: unchanged (final ${short(b.end)})` : `    ${k}: final ${short(b.end)} → ${short(a.end)}${pct(b.end, a.end)}` + (b.mean != null ? `; mean ${short(b.mean)} → ${short(a.mean)}${pct(b.mean, a.mean)}` : ''), k]);
      }
      rows.sort((x, y) => y[0] - x[0]);
      const nw = rows.filter(r => r[0] >= 1e8).length, changedN = rows.filter(r => !/: unchanged \(/.test(r[1])).length, MAX = nw + 20;
      out.push(`  “${label}” (${what}): ` + (changedN ? `${changedN} number${changedN === 1 ? '' : 's'} change` + (rows.length > MAX ? `; ${nw ? 'the ones you watch, then ' : ''}the 20 largest:` : ':') : 'no number changes — the results do not depend on this'));
      rows.slice(0, MAX).forEach(r => {
        out.push(r[1]);
        if (r[0] < 1e8) return;
        const k = r[2], b = base[k], a = now[k];
        if (b && b.xs && a && a.xs) out.push(`      last quarter — as built: ${shape(b.xs)}; changed: ${shape(a.xs)}`);
        if (seedList.length) { try { out.push(`      final across seeds ${seedList[0]}–${seedList[seedList.length - 1]} (min / median / max) — as built: ${spread(acrossBase(), k)}; changed: ${spread(acrossVar(), k)}`); } catch (e) { out.push(`      across seeds: error ${e.message}`); } }
      });
      /* the verdict: a result should move when the mechanism it is said to come from is switched off, and should
         stay roughly where it is when one of the agent's own constants changes */
      watched.forEach((w, wi) => { if (!seen.includes(wi)) out.push(`    ${w}: not a number in this model (use Name['key'] or “Population mean property”)`); });
      const role = v.role === 'mechanism' || v.role === 'assumption' ? v.role : null;
      if (!role) return;
      verdict.roles++;
      /* what this variant tests, independent of its label: renaming a failed check does not make it a new one */
      const tested = role + ' ' + [...Object.keys(v.set || {}).map(norm).sort(), ...(v.skip || []).map(x => 'skip:' + x).sort()].join(',') + (v.side ? ' ' + v.side : '');
      const targets = (Array.isArray(v.targets) && v.targets.length ? v.targets : Array.isArray(watch) ? watch : []).map(norm);
      if (!targets.length) { verdict.noWatch = true; return; }
      targets.forEach(t => {
        const k = Object.keys(base).find(x => norm(x) === t), b = k && base[k], a = k && now[k];
        if (!b || !a) { verdict.unjudged.push(t); return; }
        /* a change is measured against the result itself (with a floor of 5% of the number's range over the run, so a
           count near zero does not swing wildly): 1 → 16 people is a large change even if the count started at 995 */
        const range = rangeOf(b, a);
        /* measured against the model as built (x), so a rise of a third counts as much as a fall of a third */
        const rel = (x, y) => Math.abs(x - y) / Math.max(Math.abs(x), 0.05 * range, 1e-12);
        const cyc = !!(b.xs && a.xs && (kind(shape(b.xs)) === 'swings' || kind(shape(a.xs)) === 'swings'));
        const endOf = m => cyc ? (m[k] && m[k].xs ? tailMean(m[k].xs) : NaN) : (m[k] && m[k].end);
        const med = runs => { const v = runs.map(endOf).filter(x => typeof x === 'number' && isFinite(x)).sort((p, q) => p - q); return v.length ? v[Math.floor(v.length / 2)] : NaN; };
        const what2 = cyc ? 'last-quarter mean (it swings, so the final value depends on where the cycle stops)' : 'final';
        let dEnd = rel(endOf(base), endOf(now)), how = `${what2} ${short(endOf(base))} → ${short(endOf(now))}`;
        if (seedList.length) { try { const mb = med(acrossBase()), ma = med(acrossVar()); dEnd = rel(mb, ma); how = `median ${what2} across seeds ${short(mb)} → ${short(ma)}`; } catch (e) { /* keep the one-seed figure */ } }
        const dMean = b.mean != null && a.mean != null ? rel(b.mean, a.mean) : 0;
        /* a change of shape counts when a swing appears or disappears, or the direction flips with a real change in
           level; a slow drift that becomes “levels off” with the same numbers is not a different result */
        const cb = b.xs ? kind(shape(b.xs)) : null, ca = a.xs ? kind(shape(a.xs)) : null, move = Math.max(dEnd, dMean);
        const reshaped = !!(cb && ca && ((cb === 'swings') !== (ca === 'swings') || (cb !== ca && move > 0.05 && [cb, ca].every(x => x === 'rising' || x === 'falling'))));
        const desc = how + (b.mean != null ? `, mean ${short(b.mean)} → ${short(a.mean)}` : '') + (cb && ca && cb !== ca ? `, last quarter ${cb} → ${ca}` : '');
        /* an assumption is judged on where the result ends up (a constant that only changes how fast it gets there is
           not deciding it); a mechanism on the whole path */
        const bad = role === 'mechanism' ? move < 0.05 && !reshaped : dEnd > 0.25 || (reshaped && dEnd > 0.05);
        const m = role === 'mechanism' ? (bad ? `${k} barely moves when “${label}” is switched off (${desc}): what you named is not what produces it` : `${k} moves when “${label}” is switched off (${desc})`)
          : (bad ? `${k} hangs on your own assumption “${label}” (${desc})` : `${k} holds when your assumption “${label}” changes (${desc})`);
        verdict.lines.push((bad ? '  ✗ ' : '  ✓ ') + m); if (bad) verdict.rework.push(m);
        verdict.items.push({ key: norm(k) + ' | ' + tested, ok: !bad, role, text: m, set: Object.keys(v.set || {}), skip: (v.skip || []).slice() });
      });
    });
    if (list.length > 4) out.push(`  (only the first 4 variants were run, each assumption also on its other side)`);
    if (!verdict.roles) out.push('(Give each variant a role — "mechanism" if it switches off what you say causes a result, "assumption" if it changes a constant you chose — and list the results you report in watch, to get a verdict.)');
    else {
      out.push('\nWhere your results come from:', ...verdict.lines);
      if (verdict.noWatch) out.push('  (some variants have a role but no results to judge: list the results you report in watch)');
      if (verdict.unjudged.length) out.push(`  (not judged, not a number in this model: ${[...new Set(verdict.unjudged)].join(', ')})`);
      out.push(!verdict.lines.length ? 'NO VERDICT: none of the results you listed could be judged. List the numbers you report (Name[\'key\'] or “Population mean property”) in watch and run the check again.' : verdict.rework.length ? `REWORK NEEDED: ${verdict.rework.length === 1 ? 'one finding says a result does' : verdict.rework.length + ' findings say results do'} not come from what the person described. Change the model so they do, then run this same check again.` : 'These checks find nothing to rework.');
    }
    return out.join('\n');
  }
  /* the number settings a person could be asked about: global values, dict entries and population properties.
     Settings no formula writes come first, then starting values of things the model changes as it runs.
     - A property whose instances have their own values is one setting: all instances scaled together (flags left out).
     - A 0 that no formula changes switches something off: it is tried at half the smallest other value beside it
       (in the same dict, or among the population's properties); with nothing beside it, it is only listed.
     - A setting that no formula, condition or scope reads cannot change anything and is left out. */
  function settingsOf() {
    const g = sc(), written = new Set(), writtenIn = new Map(), out = [], zeros = [];
    const LHS = /^\s*([A-Za-z_]\w*)\s*(?:\[\s*['"]([^'"]+)['"]\s*\])?\s*=(?!=)/, OTHER = /^\s*([A-Za-z_]\w*)\.All\s*\[[^\]]*\]\s*\.\s*([A-Za-z_]\w*)\s*=(?!=)/;
    Object.values(doc.nodes).filter(n => n.type === 'compute').forEach(n => {
      const p = doc.nodes[n.parentId], host = p && doc.nodes[p.parentId];
      doc.formulas(n).forEach(f => {
        const o = OTHER.exec(f);                              // Pop.All[i].prop = …: another instance's property is written
        if (o) { const a = doc.kids(g.id, 'agent').find(x => x.name === o[1]); if (a) { if (!writtenIn.has(a.id)) writtenIn.set(a.id, new Set()); writtenIn.get(a.id).add(o[2]); } return; }
        const m = LHS.exec(f); if (!m) return; written.add(m[2] != null ? `${m[1]}['${m[2]}']` : m[1]);
        if (host && host.type === 'agent') { if (!writtenIn.has(host.id)) writtenIn.set(host.id, new Set()); writtenIn.get(host.id).add(m[1]); } });
    });
    const code = codeText(), rx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const readsName = n => new RegExp(`\\b${rx(n)}\\b`).test(code);
    /* a dict key is read when it is indexed by name, or when the dict is indexed by a variable or used whole */
    const readsKey = (n, k) => new RegExp(`\\b${rx(n)}\\s*\\[\\s*(?:['"]${rx(k)}['"]|[^'"\\s])`).test(code) || new RegExp(`\\b${rx(n)}\\b(?!\\s*\\[)`).test(code);
    let unused = 0;
    const push = (c, beside) => {
      if (c.value !== 0) { out.push(c); return; }
      if (c.state) return;                                    // a count or total that starts at 0
      const s = beside.filter(x => typeof x === 'number' && x !== 0).map(x => Math.abs(x));
      if (s.length) out.push({ ...c, zero: true, probe: +(Math.min(...s) / 2).toPrecision(3) }); else zeros.push(c.key);
    };
    doc.globals().forEach(v => { let x; try { x = Formula.literal(v.valueType === 'dict' ? v.dictValue : v.value); } catch (e) { return; }
      if (typeof x === 'number') { if (!readsName(v.name)) { unused++; return; } push({ key: v.name, value: x, state: written.has(v.name) }, []); }
      else if (x && typeof x === 'object' && !Array.isArray(x)) { const beside = Object.values(x);
        Object.entries(x).forEach(([k, y]) => { if (typeof y !== 'number') return; if (!readsKey(v.name, k)) { unused++; return; }
          push({ key: `${v.name}['${k}']`, value: y, state: written.has(v.name) || written.has(`${v.name}['${k}']`) }, beside); }); }
    });
    doc.kids(g.id, 'agent').forEach(a => { const w = writtenIn.get(a.id) || new Set(), uni = [];
      doc.kids(a.id, 'variable').forEach(pv => {
        if ((a.properties || []).some(p => p.propertyId === pv.id)) {
          const s = indiv(a, pv); if (!s || !s.mean || s.xs.every(v => v === 0 || v === 1 || v === -1)) return;   // flags are not levels
          const lo = Math.min(...s.xs), hi = Math.max(...s.xs);                 // nor is a numbering of the instances (0…N-1, 1…N)
          if (s.xs.every(Number.isInteger) && hi - lo === s.xs.length - 1 && new Set(s.xs).size === s.xs.length) return;
          if (!readsName(pv.name)) { unused++; return; }
          out.push({ key: `${a.name}.${pv.name}`, value: +s.mean.toPrecision(6), state: w.has(pv.name), each: true }); return; }
        let x; try { x = Formula.literal(pv.value); } catch (e) { return; }
        if (typeof x === 'number') uni.push({ pv, x }); });
      uni.forEach(({ pv, x }) => { if (!readsName(pv.name)) { unused++; return; } push({ key: `${a.name}.${pv.name}`, value: x, state: w.has(pv.name) }, uni.map(u => u.x)); });
    });
    /* a starting value of 1 on something the model changes is nearly always a flag or a running factor (active = 1,
       cap_factor = 1): moving it to 0.67 means nothing */
    const all = out.filter(c => !(c.state && Math.abs(c.value) === 1)).sort((p, q) => p.state - q.state);
    return { list: all.slice(0, 60), more: Math.max(0, all.length - 60), zeros, unused };
  }
  /* every expression in the model: formulas, branch conditions, find scopes */
  const codeText = () => Object.values(doc.nodes).map(n => n.type === 'compute' ? doc.formulas(n).join('\n') : n.type === 'variable' && n.subType === 'I' ? String(n.value || '') : n.type === 'successor' ? String(n.condition || '') : n.type === 'find' ? String(n.scope || '') : '').join('\n');
  /* a population property whose instances have their own values: those values, one per instance (the property's
     default fills any gaps), and their mean; null when they are not all numbers */
  function indiv(a, pv) {
    const e = (a.properties || []).find(p => p.propertyId === pv.id); if (!e) return null;
    let def; try { def = Formula.literal(pv.value); } catch (er) { def = undefined; }
    const xs = [], N = Math.max(0, +a.initNumber || 0);
    for (let i = 0; i < N; i++) { const raw = e.values && e.values[String(i)]; let x; try { x = raw != null ? Formula.literal(raw) : def; } catch (er) { return null; } if (typeof x !== 'number' || !isFinite(x)) return null; xs.push(x); }
    return xs.length ? { e, xs, mean: xs.reduce((p, q) => p + q, 0) / xs.length } : null;
  }
  /* those values scaled so their mean becomes x, each instance keeping its place; shares stay within 0–1 and whole
     numbers stay whole. null when there is no mean to scale from */
  function scaled(s, x) {
    if (!s || !s.mean || typeof x !== 'number' || !isFinite(x)) return null;
    const f = x / s.mean, share = s.xs.every(v => v >= 0 && v <= 1), whole = s.xs.every(v => Number.isInteger(v));
    return s.xs.map(v => { let y = v * f; if (share) y = Math.min(1, Math.max(0, y)); if (whole) y = Math.round(y); return +y.toPrecision(6); });
  }
  /* Population.property whose instances have their own number values */
  function eachOf(target) {
    const m = /^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*$/.exec(target || ''); if (!m) return null;
    const a = doc.kids(sc().id, 'agent').find(n => n.name === m[1]), pv = a && doc.kids(a.id, 'variable').find(n => n.name === m[2]);
    return pv ? indiv(a, pv) : null;
  }
  /* each option's results on the model as it is now (the value the model has is added if missing); `same` when no
     option moves any watched result by more than 5% */
  function priceOptions(setting, opts, W) {
    const cur = currentValue(setting);
    if (typeof cur !== 'number') return { err: `${setting} is not a number setting in this model (use Name, Name['key'] or Population.property)` };
    let base; try { base = series(HB.run(doc)); } catch (e) { return { err: `the model fails: ${e.message}` }; }
    const ks = W.map(w => Object.keys(base).find(x => norm(x) === norm(w))).filter(Boolean);
    if (!ks.length) return { err: `not numbers in this model: ${W.join(', ')}` };
    const near = (p, q) => Math.abs(p - q) <= 1e-9 * Math.max(1, Math.abs(q));
    const os = opts.filter(o => !o.auto).map(o => ({ value: o.value, label: o.label }));
    if (!os.some(o => near(o.value, cur))) os.push({ value: +(+cur).toPrecision(6), label: '保持模型现在的值', auto: true });
    os.sort((p, q) => p.value - q.value);                    // a range, low to high
    const cyc = Object.fromEntries(ks.map(k => [k, swings(base[k])]));
    for (const o of os) {
      let m; try { m = near(o.value, cur) ? base : series(HB.run(changed({ set: { [setting]: o.value } }))); } catch (e) { return { err: `with ${setting} = ${short(o.value)} the model fails: ${e.message}` }; }
      o.current = near(o.value, cur);
      o.results = ks.map(k => ({ name: k, value: +(+levelOf(m[k], cyc[k])).toPrecision(4), how: cyc[k] ? 'last-quarter mean' : 'final' }));
    }
    const same = ks.every((k, j) => { const v = os.map(o => o.results[j].value).filter(x => isFinite(x)); if (!v.length) return true; const hi = Math.max(...v), lo = Math.min(...v); return hi - lo <= 0.05 * Math.max(Math.abs(hi), Math.abs(lo), 1e-9); });
    return { ks, opts: os, cur, same };
  }
  /* a setting moved down and up by about half again; a fraction goes at most halfway to 1, a count stays whole */
  function bump(c) {
    let lo = c > 0 ? c / 1.5 : c * 1.5, hi = c > 0 ? c * 1.5 : c / 1.5;
    if (c > 0 && c < 1) hi = Math.min(hi, c + (1 - c) / 2);
    if (Number.isInteger(c) && Math.abs(c) >= 3) { lo = Math.round(lo); hi = Math.round(hi); }
    return [lo, hi].map(x => +x.toPrecision(4)).filter((x, i, a) => x !== c && a.indexOf(x) === i);
  }
  function currentValue(target) {
    const g = doc.scenario; let m;
    try {
      if ((m = /^\s*([A-Za-z_]\w*)\s*\[\s*['"]([^'"]+)['"]\s*\]\s*$/.exec(target))) { const gv = doc.kids(g.id, 'variable').find(n => n.name === m[1]); const d = gv && Formula.literal(gv.valueType === 'dict' ? gv.dictValue : gv.value); return d && d[m[2]]; }
      if ((m = /^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*$/.exec(target))) { const a = doc.kids(g.id, 'agent').find(n => n.name === m[1]); const pv = a && doc.kids(a.id, 'variable').find(n => n.name === m[2]); if (!pv) return undefined; const s = indiv(a, pv); return s ? s.mean : Formula.literal(pv.value); }
      if ((m = /^\s*([A-Za-z_]\w*)\s*$/.exec(target))) { const gv = doc.kids(g.id, 'variable').find(n => n.name === m[1]); return gv && Formula.literal(gv.value); }
    } catch (e) { return undefined; }
  }
  function changed(v) {
    const copy = new HB.Doc(doc.nodes), g = copy.scenario;
    const val = x => { if (typeof x !== 'string') return x; try { return Formula.literal(x); } catch (e) { return x; } };
    for (const [target, x] of Object.entries(v.set || {})) {
      let m;
      if ((m = /^\s*([A-Za-z_]\w*)\s*\[\s*['"]([^'"]+)['"]\s*\]\s*$/.exec(target))) {
        const gv = copy.kids(g.id, 'variable').find(n => n.name === m[1]); if (!gv) throw new Error(`no global variable ${m[1]}`);
        const d = Formula.literal(gv.valueType === 'dict' ? (gv.dictValue || '{}') : (gv.value || '{}')); if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error(`${m[1]} is not a dict`);
        if (!(m[2] in d)) throw new Error(`${m[1]} has no key '${m[2]}'`);
        d[m[2]] = val(x); if (gv.valueType === 'dict') gv.dictValue = Formula.py(d); else gv.value = Formula.py(d);
      } else if ((m = /^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*$/.exec(target))) {
        const a = copy.kids(g.id, 'agent').find(n => n.name === m[1]); if (!a) throw new Error(`no agent population ${m[1]}`);
        const pv = copy.kids(a.id, 'variable').find(n => n.name === m[2]); if (!pv) throw new Error(`${m[1]} has no property ${m[2]}`);
        /* instances with their own values are scaled so their mean is the new value (0 switches it off for all) */
        const s = indiv(a, pv), ys = s ? scaled(s, val(x)) : null;
        if (ys) s.e.values = Object.fromEntries(ys.map((y, i) => [String(i), Formula.py(y)]));
        else { pv.value = Formula.py(val(x)); a.properties = (a.properties || []).filter(p => p.propertyId !== pv.id); }
      } else if ((m = /^\s*([A-Za-z_]\w*)\s*$/.exec(target))) {
        const gv = copy.kids(g.id, 'variable').find(n => n.name === m[1]); if (!gv) throw new Error(`no global variable ${m[1]}`);
        const t = Formula.py(val(x)); if (gv.valueType === 'dict') gv.dictValue = t; else gv.value = t;
      } else throw new Error(`cannot read “${target}”: use Name, Name['key'] or Population.property`);
    }
    for (const name of v.skip || []) {
      const [pn, sn] = String(name).includes('/') ? String(name).split('/') : [null, String(name)];
      const hits = Object.values(copy.nodes).filter(n => n.type === 'compute' && n.name === sn && (!pn || (copy.nodes[n.parentId] || {}).name === pn));
      if (!hits.length) throw new Error(`no compute step called ${name}`);
      if (hits.length > 1) throw new Error(`${hits.length} steps are called ${sn}; write Process/Step`);
      hits[0].formulas = [];
    }
    return copy;
  }
  function sampleTicks(N) { return [...new Set([0, .2, .4, .6, .8, 1].map(f => Math.round(f * N)))]; }
  /* the same model under several random seeds: does a result hold, or does it depend on the draw? */
  function acrossSeeds(R0, seeds) {
    const n = Math.max(0, Math.min(20, seeds | 0)); if (n < 2) return '';
    const live = Object.values(doc.nodes).some(x => x.type !== 'agent' && /\b(random|gauss)\s*\(/.test(JSON.stringify(x)));
    if (!live) return '\nSeeds: no step draws random numbers while the model runs (individual values were drawn once, when the population was built), so every seed gives exactly the same run and seeds say nothing about robustness here. To test a result, change the settings that drive it and run again.';
    const base = sc().randomSeed || 1, finals = [], fails = [];
    for (let j = 0; j < n; j++) { try { const R = j ? HB.run(doc, { seed: base + j }) : R0; finals.push(R); } catch (e) { fails.push(`seed ${base + j}: ${e.message}`); } }
    const rows = [];
    const add = (label, xs) => { if (xs.some(x => typeof x !== 'number')) return; const v = xs.slice().sort((a, b) => a - b); if (v[0] === v[v.length - 1]) return; rows.push(`  ${label}: ${short(v[0])} / ${short(v[Math.floor(v.length / 2)])} / ${short(v[v.length - 1])}`); };
    R0.names.forEach((nm, i) => {
      const v0 = R0.trace[R0.ticks][i];
      if (typeof v0 === 'number') add(nm, finals.map(R => R.trace[R.ticks][i]));
      else if (v0 && typeof v0 === 'object' && !Array.isArray(v0)) Object.keys(v0).filter(k => typeof v0[k] === 'number').forEach(k => add(`${nm}['${k}']`, finals.map(R => (R.trace[R.ticks][i] || {})[k])));
    });
    (R0.pops || []).forEach((p, pi) => p.props.forEach(k => add(`${p.name} mean ${k}`, finals.map(R => { const xs = (R.popFinal[pi] || []).map(x => x[k]).filter(v => typeof v === 'number'); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN; }))));
    return `\nAcross ${finals.length} seeds (${base}–${base + n - 1}), final values that differ (min / median / max):\n` + (rows.slice(0, 40).join('\n') || '  every final value is the same under every seed') + (fails.length ? '\nErrors: ' + fails.join('; ') : '');
  }
  /* what a number does in the last quarter of the run, tick by tick, so a swing between samples or a level that has
     not settled is not mistaken for convergence */
  function shape(s) {
    const N = s.length - 1, from = Math.max(1, Math.floor(N * 0.75)), tail = s.slice(from).filter(x => typeof x === 'number');
    if (tail.length < 3) return 'too short to judge';
    const lo = Math.min(...tail), hi = Math.max(...tail), first = tail[0], last = tail[tail.length - 1], R = hi - lo;
    const scale = Math.max(Math.abs(lo), Math.abs(hi), 1e-12), tol = 0.005 * scale, span = `ticks ${from}–${N}`;
    if (R <= 1e-9 * scale) return `flat at ${short(last)} over ${span}`;
    if (R <= tol) return `settled near ${short(last)} (within ±0.5%) over ${span}`;
    const d = []; for (let i = 1; i < tail.length; i++) d.push(tail[i] - tail[i - 1]);
    const moving = d.filter(x => Math.abs(x) > 1e-9 * scale); let rev = 0, dir = 0;
    for (const x of moving) { const sg = Math.sign(x); if (dir && sg !== dir) rev++; dir = sg; }
    /* a real two-tick cycle: odd and even ticks sit in two separate bands */
    if (moving.length >= 4 && moving.length >= 0.7 * d.length && rev >= 0.8 * (moving.length - 1)) {
      const a = tail.filter((_, i) => i % 2), b = tail.filter((_, i) => !(i % 2));
      const [L, H] = Math.max(...a) < Math.min(...b) ? [a, b] : Math.max(...b) < Math.min(...a) ? [b, a] : [];
      if (L) return `ALTERNATES every tick: one tick ${short(Math.min(...L))}–${short(Math.max(...L))}, the next ${short(Math.min(...H))}–${short(Math.max(...H))}, over ${span} — not settled`;
    }
    /* flat over its last ticks: where it stopped, and from when */
    let j = tail.length - 1; while (j > 0 && Math.abs(tail[j - 1] - last) <= tol) j--;
    if (tail.length - j >= Math.max(3, Math.ceil(tail.length / 5))) return `levels off at ${short(last)} from tick ${from + j} (over ${span} it was between ${short(lo)} and ${short(hi)})`;
    const net = last - first;
    if (Math.abs(net) >= 0.6 * R) return `${net > 0 ? 'rising' : 'falling'} over ${span} (${short(first)} → ${short(last)})${rev >= 3 ? ', with small reversals' : ''} — not settled`;
    if (rev >= 3) return `moves up and down between ${short(lo)} and ${short(hi)} over ${span} (${rev} turns) — not settled`;
    return `turns ${rev} time${rev === 1 ? '' : 's'} between ${short(lo)} and ${short(hi)} over ${span}, ends at ${short(last)}`;
  }

  /* a run in words: final values, populations, steps that never ran, how each number moved */
  function report(R) {
    const pops = (R.pops || []).map((p, i) => { const all = R.popFinal[i]; return `${p.name} (${p.n} instances): ` + p.props.map(k => { const xs = all.map(x => x[k]).filter(v => typeof v === 'number'); return xs.length ? `${k} min ${short(Math.min(...xs))} mean ${short(xs.reduce((a, b) => a + b, 0) / xs.length)} max ${short(Math.max(...xs))}` : `${k} = ${short(all[0] && all[0][k])}`; }).join(', '); });
    return `ran ${R.ticks} ticks. Final values: ` + R.names.map((n, i) => `${n} = ${short(R.trace[R.ticks][i])}`).join('; ') + (pops.length ? '. ' + pops.join('. ') : '') + '. Steps that never ran: ' + (neverRan(R) || 'none') + `.\nHow each number moved (start → min@tick, max@tick → end; mean over the run; [values at ticks ${sampleTicks(R.ticks).join(', ')}]; then what it does tick by tick over the last quarter):\n` + paths(R);
  }
  Object.defineProperty(T, 'report', { enumerable: false, value: report });
  const neverRan = R => Object.values(doc.nodes).filter(n => (n.type === 'compute' || n.type === 'call' || n.type === 'find' || n.type === 'llm') && !R.count[n.id]).map(n => `${(doc.nodes[n.parentId] || {}).name}/${n.name}`).join(', ');
  return T;
};
function short(v) { const s = Formula.py(typeof v === 'number' ? +v.toPrecision(6) : v && typeof v === 'object' ? JSON.parse(JSON.stringify(v, (k, x) => typeof x === 'number' ? +x.toPrecision(6) : x)) : v); return s.length > 400 ? s.slice(0, 400) + '…' : s; }
function describe(doc) {
  const sc = doc.scenario, out = [`Scenario: ${sc.totalTicks || 100} ticks, seed ${sc.randomSeed || 1}`, 'Global variables:'];
  doc.globals().forEach(v => out.push(`  ${v.name} (${v.valueType}) = ${v.valueType === 'dict' ? v.dictValue : v.value}`));
  const proc = (p, ind) => {
    const st = doc.kids(p.id, 'startEvent')[0] || {};
    out.push(`${ind}process ${p.name} — starts ${st.subType !== 'timer' ? 'when called' : st.isLimited ? `in the first ${st.cycles} ticks` : 'every tick'}`);
    doc.path(p).forEach(n => {
      const into = Object.values(doc.nodes).find(s => s.type === 'successor' && s.graph.target.cell === n.id && s.condition), w = into ? ` [when ${into.condition}]` : '';
      if (n.type === 'gateway') out.push(`${ind}  gateway “${n.name}”${w}`);
      else if (n.type === 'compute') { out.push(`${ind}  compute “${n.name}”${w}`); doc.formulas(n).forEach(f => out.push(`${ind}    ${f}`)); }
      else if (n.type === 'find') out.push(`${ind}  find “${n.name}”${w}: ${n.scope}`);
      else if (n.type === 'call') out.push(`${ind}  call “${n.name}”${w}: runs ${(doc.nodes[n.callProcessId] || {}).name}${n.owner ? ` for each found by ${(doc.nodes[n.owner] || {}).name}` : ''}`);
      else if (n.type === 'llm') {
        const pt = io => doc.kids(n.id, 'variable').filter(v => v.subType === io), rec = HB.fresh(doc, n) ? (n.samples || []).length : 0;
        out.push(`${ind}  LLM step “${n.name}”${w} (${n.model || HB.LLM_MODEL}, ${rec} recorded answers): inputs ${pt('I').map(v => `${v.name} = ${v.value}`).join(', ') || 'none'}; outputs ${pt('O').map(v => `${v.name} (${v.valueType || 'float'}${v.elementType ? ' of ' + v.elementType : ''})`).join(', ')}`);
        if (n.systemPrompt) out.push(`${ind}    system prompt: ${String(n.systemPrompt).replace(/\s+/g, ' ')}`);
        out.push(`${ind}    user prompt: ${String(n.userPrompt || '').replace(/\s+/g, ' ')}`);
      }
      else if (n.type === 'endEvent') out.push(`${ind}  end${w}`);
    });
  };
  out.push('Each tick, in this order:');
  doc.kids(sc.id).forEach(n => {
    if (n.type === 'process') proc(n, '  ');
    if (n.type === 'agent') {
      out.push(`  agent population ${n.name}: ${n.initNumber} instances; properties ${doc.kids(n.id, 'variable').map(p => `${p.name} = ${p.valueType === 'dict' ? p.dictValue : p.value}`).join(', ')}${(n.properties || []).length ? '; individual values for ' + n.properties.map(p => (doc.nodes[p.propertyId] || {}).name).join(', ') : ''}`);
      doc.kids(n.id, 'process').forEach(p => proc(p, '    '));
    }
  });
  const ch = doc.kids(sc.id, 'customChart'); if (ch.length) out.push('Charts: ' + ch.map(c => `${c.name} [${(c.yAxisItems || []).map(y => (doc.nodes[y.referenceId] || {}).name + (y.referenceField ? `['${y.referenceField}']` : '')).join(', ')}]`).join('; '));
  return out.join('\n');
}
