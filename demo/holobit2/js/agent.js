'use strict';
/* The agent loop that keeps up with speech.
   - Speech fragments are queued; at most one model turn is in flight. When a turn ends (or stops to use tools),
     everything queued meanwhile goes into the next request, so the agent is always working on what was just said.
   - Tool calls are carried out the moment each tool block finishes streaming, while the model keeps writing the next.
   - The transport is the local proxy (real model) or a scripted stand-in (demo, no key needed).
   After the person has finished speaking, the review runs in this order, and nothing later rests on a check made on an
   earlier version of the model:
     1. the builder's own review: points, formulas, a run, the mechanism check, the sweep of settings (sent back when a
        part is missing, fails, or was made before the model last changed);
     2. an independent check by a second agent that sees only what the person said and the model; the builder fixes
        what it finds and runs its checks again;
     3. questions for the person, about facts only they know, on the model as it now is;
     4. a short second independent check of the fixes (and of the questions), when the first one found something;
     5. the proposal, shown with the questions priced on the final model; it runs only after the person confirms. */
const Agent = (() => {
  let doc, tools, ui, transport;
  const messages = [];
  let living = false;                     // the real run of a model with LLM steps, after the person confirmed
  let queue = [], busy = false, pendingResults = [], stopped = false, edits = [], review = false, reporting = false;
  let checks = null;                                           // what the end-of-speech review has established
  const said = [];                                             // what the person said, for the independent check
  /* questions waiting for an answer (shown with the proposal, priced again whenever it is proposed), and the proposal */
  const questions = new Map(), shown = new Set();
  let proposal = null, reproposeAsked = false, speaking = false;
  /* questions about how something should work (gaps, conflicts, ambiguities in what was said): shown at once; the
     end-of-speech review waits while any is open */
  const hows = new Map(); let howCount = 0, waiting = false;
  /* a new model starts with its structure: who acts, what is tracked, what happens each tick in order. The agent
     builds nothing until the person has agreed it (or corrected it and agreed the new one). */
  let structure = null, structAsks = 0, structureFirst = true;
  const built = () => Object.values(doc.nodes).some(n => n.type === 'process' || n.type === 'agent');
  const needStructure = () => structureFirst && !(structure && structure.agreed) && !built();
  const MAX_PASSES = 2, MAX_ASK = 4, MAX_HOW = 4, MAX_CHANGE_CHECKS = 2;
  /* tools that add a new part to the model: refused once the last check of the changes has run */
  const CREATES = new Set(['createProcess', 'createCompute', 'createExclusiveConditionGateway', 'createOrUpdateAgent', 'createFind', 'createCall']);
  const EDITS = new Set(['updateOrCreateGlobalVariable', 'createOrUpdateAgent', 'createProcess', 'createCompute', 'updateCompute', 'createExclusiveConditionGateway', 'createFind', 'createCall', 'createLLM', 'updateLLM', 'deleteNode', 'updateScenarioSettings']);
  const GATED = new Set([...EDITS, 'createChart']);              // refused until the structure is agreed
  const norm = x => String(x).replace(/\s+/g, '').replace(/"/g, "'");
  const num = x => typeof x === 'number' ? String(+x.toPrecision(4)) : String(x);
  const fp = () => tools.fingerprint();
  const fresh = () => ({ tested: false, testedFp: null, verdict: null, passes: 0, open: new Map(), gone: new Map(), swept: false, sweptFp: null, deciding: new Map(), asked: new Map(), statedDeciding: new Set(), independent: null, second: null, nudged: new Set(), nudges: 0, proposed: false, proposedFp: null, proposeAsks: 0, lastCheck: null, changes: null, changeChecks: 0, ruleAsked: false, settled: [], sizeNudged: new Set(), withdrawn: [], ticks0: null });

  function init(d, u) { doc = d; tools = Tools(d); ui = u; }
  function use(t) { transport = t; }
  function reset() { messages.length = 0; said.length = 0; queue = []; pendingResults = []; busy = false; living = false; stopped = false; edits = []; checks = null; reporting = false; questions.clear(); shown.clear(); proposal = null; reproposeAsked = false; speaking = false; hows.clear(); howCount = 0; waiting = false; structure = null; structAsks = 0; }
  /* the person changed the model by hand; the agent hears about it with its next turn. Their own change does not need
     their confirmation again. */
  function edited(note) { edits.push(note); if (proposal && !proposal.confirmed) proposal.fp = fp(); }
  /* the person answered a question: its value is set in the model */
  function answered(key) { questions.delete(key); if (proposal) proposal.fp = fp(); }

  /* the person answered a question about how something works: an option, or their own words (choice -1) */
  function answerHow(key, choice, text) {
    const q = hows.get(key); if (!q) return false; hows.delete(key);
    const o = q.options[choice], words = String(text || '').trim();
    const ans = o ? `${o.label}${words ? ' — ' + words : ''}` : words || '按你现在搭的';
    said.push(`(问：${q.question}) ${ans}`);                      // their answer is part of what they said
    if (checks) { checks.settled.push({ question: q.question, answer: ans }); if (checks.changes != null && checks.changeChecks < MAX_CHANGE_CHECKS) checks.changes = null; }
    const same = o && choice === q.built;
    hear(`(Answer to your question “${q.question}”: ${ans}.${same ? ' That is what the model does now.' : ' Rebuild the model to match.'}${hows.size ? '' : ' All your questions are answered: carry on with the review.'})`, { typed: true });
    return true;
  }
  /* the person leaves the open questions as the model has them */
  function skipHow() {
    if (!hows.size) return false; const qs = [...hows.values()]; hows.clear();
    qs.forEach(q => said.push(`(问：${q.question}) 按你现在搭的`));
    hear(`(The person left these to you: ${qs.map(q => `“${q.question}”${q.built >= 0 ? ' (the model has: ' + q.options[q.built].label + ')' : ''}`).join('; ')}. Build the most ordinary option for each, list each in proposeModel as a setting you chose (rule: true), and carry on.)`, { typed: true });
    return true;
  }

  /* a fragment of what the person said; `done` marks the end of what they wanted to say */
  function hear(text, opts = {}) {
    const t = String(text || '').trim(); if (!t && !opts.done) return;
    if (t && !/^\(/.test(t)) said.push(t);                     // not the page's own messages, such as an answer to a question
    /* a message the person typed is everything they wanted to say, so the review follows it, as it follows the end of
       speech; except a correction to a model already proposed (it gets a new proposal) or a message during a review
       (it is part of that review) */
    const ends = opts.done || (opts.person && !review && !(proposal && !proposal.confirmed) && !(typeof Voice !== 'undefined' && Voice.on));
    queue.push(ends && needStructure() ? `${t ? t + '\n' : ''}(The person has finished speaking. Do not build yet: first the two of you agree the structure. Go through what they said; ask with askHow about every point where it leaves open how something works, contradicts itself or reads two ways, if you have not asked already, and end your turn: their answers come back to you. If nothing is open, call proposeStructure now and end your turn. You build only after they agree.)`
      : ends ? `${t ? t + '\n' : ''}(The person has finished speaking. Do the careful review now: accuracy matters more than speed. Start with step 1, and ask with askHow about every point where what they said leaves open how something works, contradicts itself or reads two ways, if you have not asked already; then end your turn — the rest of the review waits for their answers.)` : `${t} (still speaking)`);
    if (opts.typed && !ends) queue[queue.length - 1] = t;        // a typed message is complete in itself
    if (!busy) turn();
  }

  async function turn() {
    if (stopped) return; busy = true; waiting = false; ui.state('thinking');
    const content = [...pendingResults];
    if (edits.length) content.push({ type: 'text', text: '(Since your last turn the person edited the model by hand: ' + edits.join('; ') + '.)' });
    if (queue.length) content.push({ type: 'text', text: queue.join('\n') });
    if (!queue.length && !pendingResults.length) { busy = false; ui.state('idle'); return; }
    if (queue.some(q => q.includes('finished speaking'))) { review = true; checks = fresh(); }
    const sent = { results: pendingResults, queue, edits };            // put back if the request fails
    if (queue.length) speaking = queue.some(q => q.endsWith('(still speaking)'));   // more is coming: the review at the end covers it
    pendingResults = []; queue = []; edits = [];
    if (!content.length) { busy = false; ui.state('idle'); return; }
    messages.push({ role: 'user', content });

    const blocks = []; let stop = null, error = null;
    const doneTools = [];
    try {
      for await (const ev of transport(messages, { review: review || reporting })) {
        if (ev.type === 'error') { error = ev.error; break; }
        if (ev.type === 'content_block_start') {
          const b = JSON.parse(JSON.stringify(ev.content_block)); b._json = ''; blocks[ev.index] = b;
          if (b.type === 'tool_use') ui.toolStart(b.id, b.name);
          if (b.type === 'text') ui.textStart(ev.index);
        } else if (ev.type === 'content_block_delta') {
          const b = blocks[ev.index], d = ev.delta; if (!b) continue;
          if (d.type === 'text_delta') { b.text = (b.text || '') + d.text; ui.textDelta(ev.index, b.text); }
          else if (d.type === 'input_json_delta') { b._json += d.partial_json; ui.toolDelta(b.id, b.name, b._json); }
          else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
          else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
        } else if (ev.type === 'content_block_stop') {
          const b = blocks[ev.index]; if (!b || b.type !== 'tool_use') continue;
          let input, perr = ''; try { input = b._json ? JSON.parse(b._json) : {}; } catch (e) {
            // the model sometimes writes nested objects as Python dicts ({'a': '1'}); read those with the formula language's literal reader
            try { input = Formula.literal(b._json.replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None')); if (!input || typeof input !== 'object' || Array.isArray(input)) throw e; }
            catch (e2) { input = null; perr = `${e.message}; the input ended with: ${b._json.slice(-120)}`; } }
          b.input = input || {};
          let r = refuse(b.name, input) || (input && typeof input === 'object' && tools[b.name] ? safe(() => tools[b.name](input)) : { ok: false, text: input ? `unknown tool ${b.name}; the tools you have are listed in your tool definitions` : `INVALID_JSON (${perr}). Send the call again with valid JSON; for many per-instance values use generate instead of a long list.` });
          if (r && typeof r.then === 'function') r = await r.then(x => x, e => ({ ok: false, text: String(e.message || e) }));   // a long tool yields to the page while it runs
          if (b.name === 'proposeModel' && r.ok && r.proposal) r = withQuestions(r);
          doneTools.push({ type: 'tool_result', tool_use_id: b.id, content: r.text, ...(r.ok ? {} : { is_error: true }) });
          if (review && checks && r.ok) track(b.name, input, r);
          if (b.name === 'askPerson' && r.ok && r.asked) questions.set(r.asked.key, r.asked);
          if (b.name === 'askHow' && r.ok && r.how && !hows.has(r.how.key)) { hows.set(r.how.key, r.how); howCount++; if (ui.how) ui.how(r.how); }
          if (b.name === 'proposeModel' && r.ok && r.proposal) showProposal(r);
          if (b.name === 'proposeStructure' && r.ok && r.structure) { structure = { ...r.structure, agreed: false }; if (ui.structure) ui.structure(r.structure); }
          ui.toolDone(b.id, b.name, b.input, r);
        } else if (ev.type === 'message_delta') { if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason; if (ev.usage) ui.usage(ev.usage, 'end'); }
        else if (ev.type === 'message_start' && ev.message && ev.message.usage) ui.usage(ev.message.usage, 'start');
      }
    } catch (e) { error = { type: 'network', message: String(e.message || e) }; }
    if (!error && !stop && !blocks.some(Boolean)) error = { type: 'empty', message: 'The proxy returned an empty reply; check the server window for an error.' };

    if (error) { messages.pop(); pendingResults = sent.results; queue = sent.queue.concat(queue); edits = sent.edits.concat(edits); busy = false; ui.error(error); ui.state('idle'); return; }
    const content2 = blocks.filter(Boolean).map(b => { const c = { ...b }; delete c._json; return c; });
    messages.push({ role: 'assistant', content: content2 });
    ui.turnEnd();

    if (stop === 'tool_use' && doneTools.length) { pendingResults = doneTools; return turn(); }
    if (stop === 'max_tokens' && doneTools.length) { pendingResults = doneTools.map(r => ({ ...r, is_error: true, content: 'output was cut off; send that call again in smaller parts' })); return turn(); }
    /* the review waits while a question about how something works is open */
    if (review && checks && !stopped && !queue.length && hows.size) { busy = false; waiting = true; ui.state('waiting'); if (ui.waiting) ui.waiting(hows.size); return; }
    /* something arrived during the turn (an answer, a typed correction): it is part of the same review */
    if (review && checks && !stopped && queue.length) return turn();
    /* a new model: nothing is built until the person has agreed its structure */
    if (review && checks && !stopped && !queue.length && needStructure()) {
      if (structure && !structure.agreed) { busy = false; waiting = true; ui.state('waiting'); return; }
      if (structAsks < 2) { structAsks++; queue.push('(Before building: call proposeStructure with the structure you will build — who acts, what is tracked, what happens each tick in order, the time, the results — marking what you filled in, then end your turn.)'); return turn(); }
      structureFirst = false; ui.note('Agent 没有给出结构，直接搭');                // it would not: do not leave the person with nothing
      queue.push('(Build the model now from what the person said, then carry on with the review from step 1.)'); return turn();
    }
    if (review && checks && !stopped && !queue.length) {
      const c = checks;
      /* 1. the builder's own checks: sent back (at most twice) while a part is missing, fails, or is out of date */
      const back = c.passes < MAX_PASSES ? sendBack(c) : null;
      if (back) { c.passes++; ui.note(back.note); queue.push(`(Before you finish — check ${c.passes} of ${MAX_PASSES}. ${back.ask})`); return turn(); }
      /* 2. a second agent checks the model, seeing only what the person said and the model; the builder fixes it */
      if (c.independent == null) {
        const found = c.independent = await independentCheck();
        if (found.length && !stopped) { c.passes = Math.min(c.passes, MAX_PASSES - 1); queue.push(fixMessage(found, false)); return turn(); }
      }
      /* 3. questions, now that the model is the one that will run */
      const ask = !stopped && questionTime(c);
      if (ask) { queue.push(ask); return turn(); }
      /* 4. a short second check of the fixes, when the first check found something */
      if (c.independent.length && c.second == null && !stopped) {
        const found = c.second = await independentCheck({ earlier: c.independent, questions: [...c.asked.values()] });
        if (found.length && !stopped) { c.passes = Math.min(c.passes, MAX_PASSES - 1); queue.push(fixMessage(found, true)); return turn(); }
      }
      /* 4b. changes made after the last independent check (fixes of the second check, a rewrite, new rules) are looked
         at once more by a short check that sees only what changed; after it no new parts may be added */
      if (c.independent && c.changes == null && c.lastCheck && c.lastCheck.fp !== fp() && c.changeChecks < MAX_CHANGE_CHECKS && !stopped) {
        c.changeChecks++;
        const found = c.changes = await independentCheck({ changes: c.lastCheck.desc });
        if (found.length && !stopped) { c.passes = Math.min(c.passes, MAX_PASSES - 1); queue.push(fixMessage(found, 'changes')); return turn(); }
      }
      /* 5. the model goes to the person in plain words; results come only after they confirm. A change after the
         proposal means the person has not seen the model that would run: it is proposed again. */
      if (!stopped && c.proposeAsks < 3 && (c.proposed !== true || c.proposedFp !== fp())) {
        const again = c.proposed === true; c.proposed = 'asked'; c.proposeAsks++;
        queue.push(again ? '(You changed the model after proposing it, so the person has not seen the model that would run. Call proposeModel again with the model as it is now, and say in the summary what changed.)'
          : '(Your review is done. Do not report results yet: call proposeModel so the person can confirm the model before it runs. Your questions are shown with it.)');
        return turn();
      }
    }
    /* a correction after the proposal: the person confirms the corrected model before it runs */
    if (!review && !reporting && !speaking && proposal && !proposal.confirmed && !reproposeAsked && !stopped && !queue.length && fp() !== proposal.fp) {
      reproposeAsked = true; queue.push('(You changed the model after proposing it. Check what changed with runModel, then call proposeModel again so the person confirms the model that will run.)'); return turn();
    }
    if (review && checks) {
      /* what is left goes with the proposal, where the person decides; without one, into the conversation */
      const say = checks.proposed === true && ui.proposeNote ? t => ui.proposeNote(t) : t => ui.note(t);
      const now = fp();
      const mech = [...checks.open.values()].filter(it => it.role === 'mechanism'), asm = [...checks.open.values()].filter(it => it.role !== 'mechanism');
      if (mech.length) say('仍未通过的机制检验：' + mech.map(it => it.text).join('；'));
      const notAsked = [...checks.deciding.entries()].filter(([k]) => !checks.asked.has(k)).map(([, d]) => `${d.setting}（决定 ${d.results.join('、')}）`);
      if (asm.length || notAsked.length) say('结果还取决于 Agent 自己定、没问过你的设置：' + [...asm.map(it => it.text), ...notAsked].join('；'));
      if (checks.gone.size) say('没通过、之后被删掉的检验对象（是换了机制，还是把常数写进了公式？）：' + [...checks.gone.values()].map(it => it.text).join('；'));
      if (checks.statedDeciding.size) say('结果取决于这些数，Agent 认为是你给的，请核对：' + [...checks.statedDeciding].join('、'));
      const late = [checks.tested && checks.testedFp !== now ? '机制检验' : '', checks.swept && checks.sweptFp !== now ? '敏感性扫描' : '', checks.lastCheck && checks.lastCheck.fp !== now ? '独立复查' : ''].filter(Boolean);
      const t1 = ticksOf(describe(doc)); if (checks.ticks0 && t1 && t1 !== checks.ticks0) say(`运行时长在复查中从 ${checks.ticks0} 期改成了 ${t1} 期：结论可能只在这个时长下成立`);
      if (checks.withdrawn.length) say('撤下的问题（选项结果已没有差别，或设置已不在）：' + checks.withdrawn.join('；'));
      if (late.length) say(`模型在最后一次${late.join('和')}之后又改过：${late.join('和')}的结论不一定适用于现在的模型`);
    }
    busy = false; review = false; reporting = false; checks = null;
    if (queue.length) return turn();
    ui.state('idle');
  }
  /* the person agreed the structure: the agent builds it, then the review goes on as usual */
  function agreeStructure() {
    if (!structure || structure.agreed) return false;
    structure.agreed = true;
    const msg = '(The person agreed the structure as you showed it, including the parts you filled in. Build it now, exactly as agreed: the same actors and counts, the same tracked quantities and starting values, the steps each tick in that order, the same time. Do not add a mechanism, rule or step that is not in it. Then carry on with the review from step 1.)';
    hear(msg, review ? { typed: true } : { typed: true, done: true });
    return true;
  }
  const structText = s => [s.summary,
    ...(s.actors.length ? ['Who acts:', ...s.actors.map(a => `- ${a.name}${a.count ? ' ×' + a.count : ''}: ${a.each}${a.differs ? ' (they differ in ' + a.differs + ')' : ''}${a.filled ? ' [filled in by the builder]' : ''}`)] : []),
    ...(s.quantities.length ? ['Tracked:', ...s.quantities.map(q => `- ${q.name}, starting at ${q.start}${q.filled ? ' [filled in by the builder]' : ''}`)] : []),
    'Each tick, in order:', ...s.steps.map((x, i) => `${i + 1}. ${x.who ? x.who + ': ' : ''}${x.does}${x.filled ? ' [filled in by the builder]' : ''}`),
    ...(s.time ? ['Time: ' + s.time] : []), ...(s.results.length ? ['Results: ' + s.results.join('; ')] : [])].join('\n');
  /* the person confirmed the model: now it runs and the agent reports the results */
  function confirm() {
    if (busy || living) return false;
    if (proposal) proposal.confirmed = true;
    reporting = true;
    /* with LLM steps, the checks only replayed recorded answers: the model now runs for real, and the report is on that run */
    if (Object.values(doc.nodes).some(n => n.type === 'llm') && ui.live) {
      living = true;
      Promise.resolve().then(() => ui.live()).then(x => x, e => ({ ok: false, text: String(e.zh || e.message || e) })).then(r => {
        living = false;
        queue.push(r && r.ok ? `(The person confirmed the model. It was run for real: each LLM step was asked by every individual that reached it, every tick (${r.calls} real calls, ${(+r.cost || 0).toFixed(3)})${r.stopped ? `; the person stopped it at the call limit, so it covers ${r.R.ticks} of ${doc.scenario.totalTicks || 100} ticks` : ''}. Results of that real run:
${tools.report(r.R)}
Report these results in two or three short lines, as in step 8, from this real run, not from runModel (runModel only replays the recorded answers). Say in a few words where they differ from what the checks showed.)`
          : `(The person confirmed the model, but the real run with the LLM steps failed: ${r ? r.text : 'no result'}. Tell them in one line what happened; do not change the model.)`);
        turn();
      });
      return true;
    }
    queue.push('(The person confirmed the model. Run it and report the results in two or three short lines, as in step 8.)'); turn(); return true;
  }

  /* the questions asked so far, priced again on the model as it is now; one whose setting is gone or whose options no
     longer change the results is dropped */
  function withQuestions(r) {
    const keep = [], drop = [];
    for (const [k, q] of questions) { const p = tools.reprice(q); if (p.ok) { questions.set(k, p.asked); keep.push(p.asked); } else { questions.delete(k); drop.push({ q, why: p.why, zh: p.zh }); } }
    const t = keep.length ? `\nShown with it, priced on the model as it is now:\n${keep.map(q => `- “${q.question}” (${q.setting}): ${q.options.map(o => `${o.label} → ${o.results.map(x => `${x.name} ${num(x.value)}`).join(', ')}`).join(' | ')}`).join('\n')}` : '';
    const d = drop.length ? `\nNot shown: ${drop.map(x => `${x.q.setting} (${x.why})`).join('; ')}.` : '';
    return { ...r, text: r.text + t + d, questions: keep, dropped: drop };
  }
  function showProposal(r) {
    proposal = { fp: fp(), confirmed: false }; reproposeAsked = false;
    if (checks) { checks.proposed = true; checks.proposedFp = proposal.fp; }
    if (ui.propose) ui.propose(r.proposal, { questions: r.questions.length });
    r.questions.forEach(q => { if (shown.has(q.key) && ui.askUpdate) ui.askUpdate(q); else if (ui.ask) { ui.ask(q); shown.add(q.key); } });
    r.dropped.forEach(x => { if (shown.has(x.q.key) && ui.askUpdate) ui.askUpdate({ ...x.q, gone: x.zh }); shown.delete(x.q.key); });
  }

  /* An independent check: a second agent with its own instructions sees only what the person said and the model as it
     is now, never the builder's reasoning, so it is not anchored on the builder's story. It can read and run the model
     (never edit it) and ends with reportFindings. The second check is short: it looks at whether the first check's
     findings were fixed, whether the fixes broke something, and whether the questions are about facts or about rules. */
  const CHECK_TOOLS = new Set(['runModel', 'findDecidingSettings', 'getModel']);
  async function independentCheck(opts = {}) {
    const changes = opts.changes != null, second = !!opts.earlier || changes, calls = changes ? 5 : second ? 6 : 10, most = changes ? 3 : second ? 4 : 8;
    if (ui.checkStart) ui.checkStart(changes ? 'changes' : second ? 'second' : 'first');
    const nowDesc = describe(doc);
    if (checks) { checks.lastCheck = { fp: fp(), desc: nowDesc }; if (checks.ticks0 == null) checks.ticks0 = ticksOf(nowDesc); }
    const agreed = structure && structure.agreed && structure.steps ? `The structure the person agreed before anything was built (they saw and confirmed every part, including the parts marked as filled in by the builder, so those count as theirs):\n${structText(structure)}\n\nThe model must follow it: report an actor, quantity or step that is missing or different, a step in another order, and any mechanism or rule in the model that is in neither what they said nor this structure.\n\n` : '';
    let text = `What the person said, in order:\n${said.map(s => '- ' + s).join('\n') || '(nothing recorded)'}\n\n${agreed}The model that was built from it${second ? ', as it is now, after the builder changed it' : ''}:\n${describe(doc)}\n\n`;
    if (changes) {
      const d = lineDiff(opts.changes, nowDesc);
      text += `This is a short check of the builder's last changes, made after the earlier independent checks; nobody has looked at them yet. What changed in the description above (− before, + now):\n${d || '(only values inside lines)'}\n\nCheck only these changes: whether they add a rule or mechanism that is not in what the person said, settled in an answer${agreed ? ' or agreed in the structure' : ''}; whether a result now comes from such a rule; whether they break names, conservation or the order of events; whether they change the run length or a starting value the person gave. Use only a few tool calls. Then call reportFindings with at most ${most} problems the changes caused; an empty list if they are fine.`;
    }
    else if (!second) text += 'Check the model against what the person said, then call reportFindings.';
    else {
      const qs = opts.questions || [];
      text += `This is a short second check. An earlier independent check found these problems, and the builder then changed the model:\n${opts.earlier.map((f, i) => `${i + 1}. ${f.problem} — at ${f.where}. Suggested fix: ${f.fix}`).join('\n')}\n`;
      if (qs.length) text += `\nThe builder will also ask the person these questions, shown with its proposal:\n${qs.map(q => `- ${q.setting}: “${q.question}” (${q.options.map(o => `${o.label} = ${num(o.value)}`).join(' / ')})`).join('\n')}\n`;
      text += `\nCheck, in the model as it is now: whether each earlier problem is really fixed (not hidden by a renamed setting, a constant written into a formula, or a tuned value); whether the changes broke something else (names, conservation, the order of events, a result that now comes from a new rule that is not in the story)${qs.length ? '; and whether each question is about a fact of the person\'s case that only they know (fine), or about a rule or constant the builder made up, which should be reworked rather than asked (report it as kind result-from-rule)' : ''}. Use only a few tool calls. Then call reportFindings with only the problems that remain or are new, at most ${most}; an empty list if everything is fixed.`;
    }
    const msgs = [{ role: 'user', content: [{ type: 'text', text }] }];
    let report = null;
    for (let n = 0; n < calls && !report && !stopped; n++) {
      const blocks = [], results = []; let stop = null, error = null;
      try {
        for await (const ev of transport(msgs, { role: 'checker' })) {
          if (ev.type === 'error') { error = ev.error; break; }
          if (ev.type === 'content_block_start') { const b = JSON.parse(JSON.stringify(ev.content_block)); b._json = ''; blocks[ev.index] = b; }
          else if (ev.type === 'content_block_delta') { const b = blocks[ev.index], d = ev.delta; if (!b) continue;
            if (d.type === 'text_delta') b.text = (b.text || '') + d.text; else if (d.type === 'input_json_delta') b._json += d.partial_json;
            else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking; else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature; }
          else if (ev.type === 'content_block_stop') {
            const b = blocks[ev.index]; if (!b || b.type !== 'tool_use') continue;
            let input = null; try { input = b._json ? JSON.parse(b._json) : {}; } catch (e) { input = null; }
            b.input = input || {};
            let r;
            if (!input) r = { ok: false, text: 'INVALID_JSON: send the call again with valid JSON.' };
            else if (b.name === 'reportFindings') {
              /* the checker sometimes sends the list as a JSON string: read it, and never take an unreadable list for "nothing found" */
              let fs = input.findings; if (typeof fs === 'string') { try { fs = JSON.parse(fs); } catch (e) { try { fs = Formula.literal(fs); } catch (e2) { fs = null; } } }
              if (fs != null && !Array.isArray(fs)) fs = null;
              if (fs == null && input.findings != null) r = { ok: false, text: 'findings must be a list of objects ({problem, where, why, fix, kind}), not text. Send reportFindings again.' };
              else { report = { summary: String(input.summary || ''), findings: (fs || []).filter(f => f && f.problem).slice(0, most) }; r = { ok: true, text: 'recorded' }; } }
            else if (CHECK_TOOLS.has(b.name) && tools[b.name]) { r = safe(() => tools[b.name](input)); if (r && typeof r.then === 'function') r = await r.then(x => x, e => ({ ok: false, text: String(e.message || e) })); }
            else { r = { ok: false, text: `you can only read and run the model (${[...CHECK_TOOLS].join(', ')}) and report with reportFindings` }; error = { type: 'checker', message: '代理还不认识独立复查（重启 server.py 后才有），这次跳过' }; }
            results.push({ type: 'tool_result', tool_use_id: b.id, content: r.text, ...(r.ok ? {} : { is_error: true }) });
            if (ui.checkTool) ui.checkTool(b.name, b.input, r);
          }
          else if (ev.type === 'message_delta') { if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason; if (ev.usage) ui.usage(ev.usage, 'end'); }
          else if (ev.type === 'message_start' && ev.message && ev.message.usage) ui.usage(ev.message.usage, 'start');
        }
      } catch (e) { error = { type: 'network', message: String(e.message || e) }; }
      if (error) { ui.error(error); break; }
      msgs.push({ role: 'assistant', content: blocks.filter(Boolean).map(b => { const c = { ...b }; delete c._json; return c; }) });
      if (report) break;
      const last = n >= calls - 2 ? [{ type: 'text', text: '(This is your last turn: call reportFindings now with what you have found.)' }] : [];
      msgs.push({ role: 'user', content: results.length ? [...results, ...last] : [{ type: 'text', text: '(Finish your check and call reportFindings.)' }] });
    }
    const found = report ? report.findings : [];
    if (ui.checkDone) ui.checkDone(found, report ? report.summary : '独立复查没有完成');
    return found;
  }
  const fixMessage = (found, second) => second === 'changes' ? `(A short check of the changes you made after the independent checks found:\n${found.map((f, i) => `${i + 1}. [${f.kind || '?'}] ${f.problem} — at ${f.where}.${f.why ? ' Why it matters: ' + f.why : ''} Fix: ${f.fix}`).join('\n')}\nFix each one by correcting or undoing that change. The checks are over, so do not add new parts now: what is missing goes in proposeModel as a rule you chose (rule: true). Then run your mechanism check and findDecidingSettings again.)`
    : `(${second ? 'A second, short independent check of your changes' : 'An independent reviewer, who saw only what the person said and the model, checked it and'} found:\n${found.map((f, i) => `${i + 1}. [${f.kind || '?'}] ${f.problem} — at ${f.where}.${f.why ? ' Why it matters: ' + f.why : ''} Fix: ${f.fix}`).join('\n')}\nFix each one in the model, or say in one line why it is not a problem.${second ? ' A question it says is about a rule you made up: rework that rule instead of asking.' : ' A finding of kind ask-the-person is a fact only the person knows: keep it for the questions, which come after your fixes.'} Then run your mechanism check (runModel with compare) and findDecidingSettings again on the changed model: a check made before your changes no longer counts.)`;
  const safe = f => { try { return f(); } catch (e) { return { ok: false, text: String(e.message || e) }; } };
  const ticksOf = d => { const m = /Scenario: (\d+) ticks/.exec(d || ''); return m ? +m[1] : null; };
  /* lines of the model description that appear only before (−) or only now (+), at most 80 */
  function lineDiff(a, b) {
    const A = String(a || '').split('\n'), B = String(b || '').split('\n'), sa = new Set(A), sb = new Set(B);
    const out = [...A.filter(l => !sb.has(l)).map(l => '− ' + l.trim()), ...B.filter(l => !sa.has(l)).map(l => '+ ' + l.trim())];
    return out.slice(0, 80).join('\n') + (out.length > 80 ? `\n… ${out.length - 80} more lines` : '');
  }
  /* questions whose options no longer give different results, or whose setting is gone, are withdrawn at once and stop
     counting against the limit, so the person can be asked about something that matters instead */
  function pruneAsked(c) {
    for (const [k, q] of [...questions]) { const p = tools.reprice(q); if (p.ok) questions.set(k, p.asked); else { questions.delete(k); c.asked.delete(k); c.withdrawn.push(`${q.setting}（${p.zh || p.why}）`); } }
    return c.asked.size;
  }
  /* questions come after the independent check, only a few; proposals come when asked for; the confirmed model is not
     changed while its results are reported */
  function refuse(name, input) {
    if (name === 'proposeStructure') {
      if (structure && structure.agreed) return { ok: false, text: 'The person has already agreed the structure: build it.' };
      if (built()) return { ok: false, text: 'The model is already built: change it directly instead.' };
      if (!review) return { ok: false, text: 'Not yet: wait until the person has finished speaking. For now reply in one short line with what you understood.' };
      if (hows.size) return { ok: false, text: `Not yet: ${hows.size} question${hows.size > 1 ? 's' : ''} about how things work ${hows.size > 1 ? 'are' : 'is'} still open. End your turn; the answers come back to you, then show the structure.` };
      return null;
    }
    if (GATED.has(name) && needStructure()) return { ok: false, text: `Do not build yet: in a new model the person first agrees the structure. ${review ? 'Call proposeStructure (after any askHow questions are answered) and end your turn.' : 'While they speak, reply in one short line with what you understood, and ask with askHow where it leaves open how something works; when they finish, you show them the structure.'}` };
    if (name === 'askHow') {
      if (reporting) return { ok: false, text: 'The person confirmed the model; report the results now.' };
      const k = 'how:' + norm((input && input.question) || '');
      if (howCount >= MAX_HOW && !hows.has(k)) return { ok: false, text: `You have already asked ${MAX_HOW} questions about how things work. Build the most ordinary option for the rest and list each in proposeModel (rule: true).` };
      return null;
    }
    if (review && checks && checks.changes != null && CREATES.has(name)) return { ok: false, text: 'The checks are over: do not add new parts to the model now. Fix within what is there; list anything missing in proposeModel as a rule you chose (rule: true).' };
    /* the person answers first: a proposal made while a question about how something works is open would show a model
       that is about to change */
    if (name === 'proposeModel' && hows.size) return { ok: false, text: `Not yet: ${hows.size} question${hows.size > 1 ? 's' : ''} about how things work ${hows.size > 1 ? 'are' : 'is'} still open. End your turn now; the answers come back to you. Rebuild to match them, and you will be asked to propose the model then.` };
    if (name === 'proposeModel' && review && checks && checks.proposed === 'asked' && !checks.ruleAsked && howCount < MAX_HOW) {
      const rules = ((input && input.assumptions) || []).filter(a => a && a.rule);
      if (rules.length) { checks.ruleAsked = true; ui.note('复查：Agent 自己定的做法，先问你');
        return { ok: false, text: `Not yet. You list ${rules.length} way${rules.length > 1 ? 's' : ''} something works that the person did not describe: ${rules.map(a => `“${a.what}” (${a.value})`).join('; ')}. These are their story, not yours to settle. Ask the person about each one that can change the results with askHow (at most ${MAX_HOW - howCount} more; the ones that matter most first), then end your turn: their answers come back to you; rebuild to match and you will be asked to propose again. Keep as rule: true only the ones that cannot change the results.` }; }
    }
    if (name === 'sampleLLM' && reporting) return { ok: false, text: 'The model was confirmed and has been run for real; do not sample now. Report from the real run.' };
    if (reporting && EDITS.has(name)) return { ok: false, text: 'The person confirmed the model as you proposed it, so do not change it now: run it and report. If something should change, say so in one line; they can ask for it.' };
    if (name === 'proposeModel' && review && checks && !checks.proposed) return { ok: false, text: checks.independent == null ? 'Not yet: when you finish your review, an independent reviewer checks the model first; you will then be asked to propose it. Finish your review now.' : 'Not yet: finish fixing and checking; you will be asked to propose the model when the review is done.' };
    if (name !== 'askPerson') return null;
    if (!review) return { ok: false, text: 'Ask the person only after they have finished speaking. For now build what they said and make a sensible assumption.' };
    if (checks && checks.independent == null) return { ok: false, text: 'Not yet: an independent reviewer checks the model first and you fix what it finds, so that the questions are about the model that will run. For now rework the rules that are not in the person\'s story; keep the facts only they know for later — you will be told when to ask.' };
    const k = norm((input && input.setting) || '');
    if (checks && checks.asked.size >= MAX_ASK && !checks.asked.has(k) && pruneAsked(checks) >= MAX_ASK) return { ok: false, text: `You have already asked ${MAX_ASK} questions. Name the other settings the results depend on in your reply instead.` };
    return null;
  }
  /* what the review has established so far */
  function track(name, input, r) {
    const c = checks;
    if (name === 'runModel' && input && Array.isArray(input.compare) && input.compare.length) {
      c.tested = true; c.testedFp = fp(); c.verdict = r.verdict || null;
      /* a failed finding stays open until the same test (same result, same setting changed) passes; dropping or
         renaming the check does not close it. A failed assumption is also closed by asking the person about it. */
      ((r.verdict && r.verdict.items) || []).forEach(it => { c.gone.delete(it.key); if (it.ok || (it.role === 'assumption' && it.set.some(s => c.asked.has(norm(s))))) c.open.delete(it.key); else c.open.set(it.key, it); });
    }
    if (name === 'findDecidingSettings') {
      c.swept = true; c.sweptFp = fp(); const judged = new Set(r.judged || []);
      (r.stated || []).forEach(s => c.deciding.delete(s));
      (r.statedDeciding || []).forEach(s => c.statedDeciding.add(s));
      /* a setting stops deciding a result only when a later sweep that looked at that result says so */
      for (const [k, d] of c.deciding) { d.results = d.results.filter(x => !judged.has(norm(x))); if (!d.results.length) c.deciding.delete(k); }
      (r.deciding || []).forEach(d => { if (c.asked.has(d.key)) return; const e = c.deciding.get(d.key); if (e) d.results.forEach(x => { if (!e.results.includes(x)) e.results.push(x); }); else c.deciding.set(d.key, { setting: d.setting, results: d.results.slice() }); });
    }
    if (name === 'askPerson' && r.asked) {
      const k = r.asked.key; c.asked.set(k, r.asked); c.deciding.delete(k);
      for (const [key, it] of c.open) if (it.role === 'assumption' && it.set.some(s => norm(s) === k)) c.open.delete(key);
    }
    for (const [k, it] of c.gone) if (tools.canTest(it)) { c.gone.delete(k); c.open.set(k, it); }   // the setting is back: the finding is open again until re-run
    /* a finding about a setting the model no longer has cannot be re-run: it no longer blocks the review, but the
       person is told, because the setting may have been replaced by a new mechanism or simply written into a formula */
    for (const [k, it] of c.open) if (!tools.canTest(it)) { c.open.delete(k); c.gone.set(k, it); }
    for (const [k, d] of c.deciding) if (!tools.canTest({ set: [d.setting] })) { c.deciding.delete(k); c.gone.set('decides ' + k, { text: `${d.setting} decided ${d.results.join(', ')}`, set: [d.setting], skip: [] }); }
  }
  function sendBack(c) {
    const v = c.verdict;
    if (!c.tested) return { note: '复查：先检验结果从哪来',
      ask: 'You have not tested where your results come from. Do step 4 now: call runModel with compare and watch (the results you will report), with a "mechanism" variant that switches off what you say causes each result. Then act on the verdict it gives.' };
    if (!v || !v.roles || !v.lines.length) return { note: '复查：检验没有给出结论，重新检验',
      ask: 'Your last check gave no verdict. Give each variant a role ("mechanism" if it switches off what you say causes a result, "assumption" if it changes a constant you chose yourself; a value the person stated is not your assumption) and list the results you report in watch, then run it again and act on the verdict.' };
    if (!c.swept) return { note: '复查：找出结果取决于哪些设置',
      ask: 'Now call findDecidingSettings with the results you report in watch, and in stated the settings whose values the person gave. For each deciding setting they did not give that comes from a rule not in their story, rework that rule. Keep the facts only they know for the questions, which come later.' };
    /* a check on an earlier version of the model says nothing about this one */
    const now = fp(), late = [c.testedFp !== now ? 'mechanism check (runModel with compare)' : '', c.sweptFp !== now ? 'findDecidingSettings' : ''].filter(Boolean);
    if (late.length) return { note: '复查：模型改过，检验要重做',
      ask: `You changed the model after your last ${late.join(' and ')}. A check on an earlier version says nothing about this one: run ${late.length > 1 ? 'both' : 'it'} again on the model as it is now, with the same watch, and act on what ${late.length > 1 ? 'they show' : 'it shows'}.` };
    const mech = [...c.open.values()].filter(it => it.role === 'mechanism').map(it => it.text);
    if (!mech.length) return null;
    return { note: `复查：${mech.length} 项机制检验没通过`,
      ask: `These results barely move when the mechanism you named is switched off (a check you dropped or renamed stays open until the same test passes):\n- ${mech.join('\n- ')}\nSomething else produces them: find what, and rework the model so they come from what the person described (who decides what, from which information, how prices or quantities respond); then run the same check again. If you are sure that in the person's story the result really comes from that mechanism, say so plainly in your reply.` };
  }
  /* after the independent check and the fixes: the settings that decide results and that nobody gave, as questions.
     Each setting is put to the builder once (twice in all, when a later sweep finds new ones). */
  function questionTime(c) {
    if (c.nudges >= 2 || (c.asked.size >= MAX_ASK && pruneAsked(c) >= MAX_ASK)) return null;
    const sizes = c.settled.filter(x => !c.sizeNudged.has(x.question));
    const asm = [...c.open.values()].filter(it => it.role !== 'mechanism' && !c.nudged.has(it.key)).map(it => [it.key, it.text]);
    const dec = [...c.deciding.entries()].filter(([k]) => !c.nudged.has(k) && !c.asked.has(k)).map(([k, d]) => [k, `${d.setting} decides ${d.results.join(', ')}`]);
    const list = [...dec, ...asm]; if (!list.length && !sizes.length) return null;
    c.nudges++; list.forEach(([k]) => c.nudged.add(k)); sizes.forEach(x => c.sizeNudged.add(x.question));
    const sz = sizes.length ? `${list.length ? '\n\nAlso: t' : 'T'}he person settled how these work:\n- ${sizes.map(x => `“${x.question}” → ${x.answer}`).join('\n- ')}\nThey said which way it works, not how strongly. If the size of it (a step, a rate, a share, a threshold, how fast) decides a result and they did not give it, that size is a fact about their case: put it in Params if it is not, and ask it with askPerson (2–3 plausible values in their words). A size that does not move the results needs no question.` : '';
    ui.note('复查：只有你知道的事，问你');
    const main = list.length ? `These results hang on settings the person did not give:\n- ${list.map(x => x[1]).join('\n- ')}\nFor each: if it is a rule or constant that is not in the person's story (a fixed step, a cap, a switch at a fixed tick), rework it and run your checks again. If it is a fact about their case that only they know, ask them with askPerson: at most ${MAX_ASK - c.asked.size} more, the ones that move the results most first, each with 2–3 plausible values described in their words. Do not tune, rename or rewrite the model to hide the dependence. Questions are shown with your proposal, priced on the model as it is then; a question whose options give the same results is refused.` : '';
    return `(Now the questions — after the independent check and your fixes, so they are about the model that will run. ${main}${sz})`;
  }

  /* ── transports ── */
  async function* http(msgs, opt = {}) {
    const res = await fetch('/api/turn', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: msgs, review: !!opt.review, role: opt.role || 'builder' }) });
    if (!res.ok || !res.body) { yield { type: 'error', error: { type: 'http', message: 'proxy answered ' + res.status } }; return; }
    const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await rd.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 2); if (line.startsWith('data: ')) yield JSON.parse(line.slice(6)); }
    }
  }
  /* a saved conversation, reopened: what was said and the turns up to the last one that ended (a turn cut off mid-way
     would leave a tool call without its result) */
  function restore(saved) {
    reset(); if (!saved) return;
    const m = (saved.messages || []).slice(); let end = m.length;
    while (end > 0) { const x = m[end - 1]; const c = Array.isArray(x.content) ? x.content : []; if (x.role === 'assistant' && !c.some(b => b.type === 'tool_use')) break; end--; }
    messages.push(...m.slice(0, end)); said.push(...(saved.said || []));
    if (saved.structure && saved.structure.agreed) structure = saved.structure;     // one not yet agreed is shown again after they speak
  }
  return { init, use, hear, reset, restore, edited, answered, answerHow, skipHow, agreeStructure,
    get structure() { return structure ? JSON.parse(JSON.stringify(structure)) : null; }, get structurePending() { return !!(structure && !structure.agreed); },
    set structureFirst(v) { structureFirst = !!v; }, get structureFirst() { return structureFirst; }, get waiting() { return waiting; }, get openHow() { return [...hows.values()]; }, http, confirm, get said() { return said.slice(); }, get pending() { return { queue: queue.slice(), edits: edits.slice(), results: pendingResults.length }; }, get busy() { return busy || living; }, get living() { return living; }, messages, stop() { stopped = true; }, resume() { stopped = false; } };
})();
