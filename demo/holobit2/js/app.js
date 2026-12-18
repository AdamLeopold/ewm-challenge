'use strict';
/* HoloBit 2.0 prototype: conversation and voice on the left, the model's canvas on the right.
   The canvas is built by talking to the agent or by hand; both write the same document, and hand edits are
   passed to the agent with its next turn. */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let doc, T, R = null, runErr = null, mode = 'live', status = {}, at = null;   // at: the tick on screen
let openHook = null;                     // set by the shell: a dropped or chosen file becomes a new file in the workspace
const fresh = new Map();
const cost = { inp: 0, out: 0, cr: 0, cw: 0, cur: null };
const hot = id => { const t = fresh.get(id); return t && Date.now() - t < 1800 ? 'hot' : ''; };

/* ── document → canvas ── */
let paintT = 0, runT = 0, playing = 0;
function watch(d) {
  d.on(ev => {
    fresh.set(ev.id, Date.now()); const n = d.nodes[ev.id]; if (n && n.type === 'successor' && n.graph) fresh.set(n.graph.target.cell, Date.now());
    clearTimeout(paintT); paintT = setTimeout(() => { Canvas.changed(); Inspector.refresh(); }, 30);
    clearTimeout(runT); runT = setTimeout(rerun, 320);
    setTimeout(() => Canvas.render(), 1850);                 // let highlights fade
    if (typeof Shell !== 'undefined') Shell.dirty();
  });
}
/* a model with LLM steps: what is on screen is the last real run while the model is unchanged since; otherwise a
   replay of the recorded answers (nearest inputs), or nothing yet */
let liveRun = null, liveBusy = false;
function rerun() {
  cancelAnimationFrame(playing); playing = 0;
  if (liveBusy) return;
  if (liveRun && liveRun.doc === doc && liveRun.fp === T.fingerprint()) { R = liveRun.R; runErr = null; }
  else try { R = doc.processes().length || doc.kids(doc.scenario.id, 'agent').length ? HB.run(doc) : null; runErr = null; } catch (e) { R = null; runErr = e; }
  at = R ? R.ticks : null; Canvas.render(); Inspector.refresh(); bar();
}
/* the real run: every individual asks each LLM step every tick; the run bar shows calls and cost as they come; at the
   call limit the person decides whether to go on */
async function runLLM() {
  if (liveBusy) return null; liveBusy = true; cancelAnimationFrame(playing); playing = 0; R = null; at = 0; bar();
  const st = () => $('#rb .rb-st'), N = doc.scenario.totalTicks || 100; let ticks = 0;
  const show = (c, usd) => { const s = st(); if (s) { s.className = 'rb-st llm'; s.innerHTML = `<span><i class="spk"></i>大模型 · 第 ${ticks}/${N} 期 · ${c} 次 · $${usd.toFixed(3)}</span>`; } };
  const c0 = LLM.calls, s0 = LLM.spent; show(0, 0);
  try {
    const r = await LLM.live(doc, {
      onCall: () => show(LLM.calls - c0, LLM.spent - s0),
      onTick: t => { ticks = t; show(LLM.calls - c0, LLM.spent - s0); },
      onCap: used => askCap(used, LLM.spent - s0) });
    liveRun = { doc, fp: T.fingerprint(), R: r.R }; liveBusy = false; R = r.R; runErr = null;
    if (typeof Shell !== 'undefined') Shell.dirty();          // the answers were recorded on the steps
    add(`大模型真跑完成：${r.R.ticks} 期，调用 ${r.calls} 次，花费 $${r.cost.toFixed(3)}${r.stopped ? '（到上限后停下）' : ''}`, 'note');
    animate(); return { ok: true, ...r };
  } catch (e) { liveBusy = false; runErr = e; R = null; bar(); add(esc(e.zh || e.message), 'err'); return { ok: false, text: e.zh || e.message }; }
}
/* the call limit: a card in the conversation, go on (another 500 calls) or stop after this tick */
function askCap(used, usd) {
  return new Promise(res => {
    const el = add(`<div class="ph">大模型已经调用 ${used} 次（$${usd.toFixed(3)}）</div><div class="sum">再跑 500 次，还是停在这一期？停下的话，这一期剩下的个体用已有的回答。</div><div class="pa"><button class="go">继续</button><button class="fix">停在这一期</button></div>`, 'propose cap');
    const done = v => { el.classList.add('done'); el.querySelectorAll('button').forEach(b => { b.disabled = true; }); res(v); };
    el.querySelector('.go').onclick = () => done(true); el.querySelector('.fix').onclick = () => done(false);
  });
}
/* play the run tick by tick, the way HoloBit animates a run */
function play() {
  if (LLM.has(doc) && !(liveRun && liveRun.doc === doc && liveRun.fp === T.fingerprint())) { runLLM(); return; }
  rerun(); animate();
}
function animate() {
  if (!R) return; const N = R.ticks, D = Math.min(4200, 900 + N * 18), t0 = performance.now(); let last = -1;
  const step = now => { const u = Math.min(1, (now - t0) / D), k = Math.round(u * N); if (k !== last) { at = k; last = k; Canvas.render(); Inspector.refresh(); bar(); } if (u < 1) playing = requestAnimationFrame(step); else { playing = 0; bar(); } };
  at = 0; playing = requestAnimationFrame(step); bar();
}

/* ── run bar ── */
function bar() {
  const rb = $('#rb'); if (!rb || !doc) return; const sc = doc.scenario;
  const sb = rb.querySelector('.rb-scrub'); sb.max = R ? R.ticks : 0; sb.value = at != null ? at : 0; sb.disabled = !R; sb.style.setProperty('--p', R && R.ticks ? (at / R.ticks * 100) + '%' : '0%');
  rb.querySelector('.rb-t b').textContent = at != null ? at : 0;
  const n = rb.querySelector('.rb-n'); if (document.activeElement !== n) n.value = sc.totalTicks || 100;
  const s = rb.querySelector('.rb-seed input'); if (document.activeElement !== s) s.value = sc.randomSeed || 1;
  const st = rb.querySelector('.rb-st'); if (liveBusy) { rb.classList.toggle('playing', true); return; } st.className = 'rb-st ' + (runErr ? 'bad' : R ? 'ok' : '');
  if (runErr && runErr.noSamples) { st.className = 'rb-st llm'; st.innerHTML = `<span><i class="spk idle"></i>${(runErr.zh || '').includes('改过') ? '大模型步骤改过了' : '有大模型步骤'}，点 ▶ 真跑</span>`; rb.classList.toggle('playing', !!playing); return; }
  st.innerHTML = runErr ? `<button data-node="${esc(runErr.node || '')}">${esc((doc.nodes[runErr.node] || {}).name || '')} · ${runErr.tick} · ${esc(runErr.zh || runErr.message)}</button>` : '';
  rb.classList.toggle('playing', !!playing);
}
function mountBar(host) {
  const rb = document.createElement('div'); rb.id = 'rb'; rb.className = 'rb';
  rb.innerHTML = `<button class="rb-play" aria-label="运行"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg></button>
    <input class="rb-scrub" type="range" min="0" max="0" value="0" aria-label="tick">
    <span class="rb-t"><b>0</b><i>/</i><input class="rb-n" type="number" min="1" max="5000" aria-label="tick 数"></span>
    <label class="rb-seed" title="随机种子"><svg viewBox="0 0 24 24"><rect x="4.5" y="4.5" width="15" height="15" rx="3.5"/><circle cx="9" cy="9" r="1.2"/><circle cx="15" cy="15" r="1.2"/><circle cx="15" cy="9" r="1.2"/><circle cx="9" cy="15" r="1.2"/></svg><input type="number" aria-label="随机种子"></label>
    <span class="rb-st"></span>`;
  host.appendChild(rb);
  rb.querySelector('.rb-play').onclick = play;
  rb.querySelector('.rb-scrub').oninput = e => { cancelAnimationFrame(playing); playing = 0; at = +e.target.value; Canvas.render(); Inspector.refresh(); bar(); };
  rb.querySelector('.rb-n').onchange = e => { const r = T.updateScenarioSettings({ totalTicks: +e.target.value }); if (r.ok) Agent.edited(`set ${r.text}`); };
  rb.querySelector('.rb-seed input').onchange = e => { const r = T.updateScenarioSettings({ randomSeed: +e.target.value }); if (r.ok) Agent.edited(`set ${r.text}`); };
  rb.querySelector('.rb-st').onclick = e => { const b = e.target.closest('[data-node]'); if (b && doc.nodes[b.dataset.node]) Canvas.select(b.dataset.node); };
}

/* ── the conversation ── */
const log = () => $('#log');
/* the log follows new messages only while the person is at the bottom: reading further up is never interrupted.
   Scrolls are coalesced to one per frame, so a streaming reply glides instead of jittering. */
let stick = true, scrollQ = 0;
function follow() { if (!stick || scrollQ) return; scrollQ = requestAnimationFrame(() => { scrollQ = 0; const l = log(); l.scrollTo({ top: l.scrollHeight, behavior: REDUCED_MOTION ? 'auto' : 'smooth' }); }); }
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;
function add(html, cls) { const el = document.createElement('div'); el.className = 'it ' + cls; el.innerHTML = html; log().appendChild(el); follow(); return el; }
const md = t => esc(t).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').split('\n').map(l => /^\s*[-*] /.test(l) ? `<span class="li">${l.replace(/^\s*[-*] /, '')}</span>` : l).join('<br>').replace(/(<br>)+(<span class="li">)/g, '$2').replace(/(<\/span>)<br>/g, '$1');
const LABEL = { updateOrCreateGlobalVariable: '变量', createOrUpdateAgent: 'Agent', createProcess: '流程', createCompute: '计算', updateCompute: '计算', createExclusiveConditionGateway: '条件', createFind: '查找', createCall: '调用', createLLM: '大模型', updateLLM: '大模型', sampleLLM: '试跑', deleteNode: '删除', createChart: '图表', updateScenarioSettings: '场景', runModel: '运行', findDecidingSettings: '敏感性', askPerson: '提问', askHow: '提问', proposeModel: '确认', proposeStructure: '结构', reportFindings: '报告', getModel: '读取' };
const num = v => +(+v).toPrecision(4);
const chips = new Map(), texts = new Map();
const UI = {
  state(s) { document.body.dataset.agent = s; },
  textStart(i) { texts.set(i, add('', 'say')); },
  textDelta(i, t) { const el = texts.get(i); if (el) { el.innerHTML = md(t); follow(); } },
  toolStart(id, name) { chips.set(id, add(`<span class="tg">${LABEL[name] || name}</span><span class="pv"></span>`, 'tool run')); },
  toolDelta(id, name, json) { const el = chips.get(id); if (!el) return; const m = json.match(/"name"\s*:\s*"([^"]*)/); el.querySelector('.pv').innerHTML = m ? `<b>${esc(m[1])}</b>` : ''; },
  toolDone(id, name, input, r) { const el = chips.get(id); if (!el) return; el.className = 'it tool ' + (r.ok ? 'ok' : 'bad');
    const what = input.name || input.process || '';
    el.innerHTML = `<span class="tg">${LABEL[name] || name}</span><span class="pv">${what ? `<b>${esc(what)}</b>` : ''}${r.ok ? '' : `<small>${esc(r.text)}</small>`}</span>`;
    const n = what && Object.values(doc.nodes).find(x => x.name === what); if (n && r.ok) el.dataset.node = n.id; },
  turnEnd() { texts.clear(); },
  usage(u, at2) {
    if (at2 === 'start') cost.cur = { inp: u.input_tokens || 0, cr: u.cache_read_input_tokens || 0, cw: u.cache_creation_input_tokens || 0 };
    else if (cost.cur) { cost.inp += cost.cur.inp; cost.cr += cost.cur.cr; cost.cw += cost.cur.cw; cost.out += u.output_tokens || 0; cost.cur = null; const usd = (cost.inp * 2 + cost.out * 10 + cost.cr * 0.1 + cost.cw * 2.5) / 1e6; $('#cost').textContent = `$${usd.toFixed(3)}`; }
  },
  error(e) {
    const m = String(e.message || e.type || '');
    add(e.type === 'no_key' ? '这台电脑上还没有可用的 Claude API 密钥：运行 <code>start.ps1</code>（Windows）或 <code>start.sh</code>（Mac）启动。'
      : /credit balance|billing|insufficient/i.test(m) ? 'Claude API 余额不足，Agent 暂时用不了。充值后发一句话就能接着来。'
      : e.type === 'empty' ? '服务器没有返回内容，请看运行 server 的那个窗口里的报错。'
      : esc(m), 'err');
  },
  /* the real run of a model with LLM steps, after the person confirmed */
  live() { return runLLM(); },
  interim(t) { $('#live').textContent = t; $('#live').hidden = !t; },
  heard(t) { add(esc(t), 'me'); },
  note(t) { add(esc(t), 'note'); },
  /* the agent asks about a setting the person's story did not fix: the result under each answer; choosing one sets
     it in the model and tells the agent */
  ask(q) {
    const el = add(askHTML(q), 'ask'); el._q = q; asks.set(q.key, el);
    el.addEventListener('click', e => {
      const b = e.target.closest('.opt'); if (!b || el.classList.contains('done')) return;
      const q2 = el._q, o = q2.options[+b.dataset.i], r = T.applySetting(q2.setting, o.value); if (!r.ok) { add(esc(r.text), 'err'); return; }
      el.classList.add('done'); b.classList.add('chosen'); el.querySelectorAll('.opt').forEach(x => { x.disabled = true; });
      Agent.answered(q2.key); UI.heard(o.label);
      Agent.hear(`(Answer to your question “${q2.question}”: ${o.label} — ${q2.setting} = ${num(o.value)}, now set in the model.)`, { typed: true });
    });
  },
  /* how something should work, where what was said leaves it open, contradicts itself or reads two ways: the question
     pops up beside the conversation, one at a time; the agent builds that part after the answer */
  how(q) { howQ.push(q); if (howQ.length === 1) add('Agent 有问题要你确认，在旁边的弹出框里', 'note'); paintHow(); },
  howDone(key, i, words) {
    const k = howQ.findIndex(q => q.key === key); if (k < 0) return; const q = howQ.splice(k, 1)[0];
    if (howTyping === key) { howTyping = null; $('#text').placeholder = '输入文字，或点麦克风说话'; }
    add(`<b>问</b> ${esc(q.question)}<br><b>答</b> ${esc(i >= 0 ? q.options[i].label : words || '你来定')}`, 'note qa'); paintHow();
  },
  /* the review waits for the answers */
  waiting() { howWait = true; paintHow(); },
  /* the model changed and was proposed again: the card shows the results on the new model, or is withdrawn */
  askUpdate(q) {
    const el = asks.get(q.key); if (!el || el.classList.contains('done')) return;
    if (q.gone) { el.classList.add('done', 'gone'); el.querySelectorAll('.opt').forEach(x => { x.disabled = true; }); el.querySelector('.foot').textContent = `已撤下：${q.gone}`; asks.delete(q.key); return; }
    el._q = q; el.innerHTML = askHTML(q); el.classList.remove('upd'); void el.offsetWidth; el.classList.add('upd');
  },
  /* the independent check: a second agent that sees only what the person said and the model */
  checkStart(kind) {
    check = add(kind === 'changes' ? `<div class="ck-h"><span class="ck-dot"></span>复查之后的改动</div><div class="ck-s">只看最后一次独立复查之后又改了什么</div><div class="ck-t"></div>`
      : kind === 'second' ? `<div class="ck-h"><span class="ck-dot"></span>第二次独立复查</div><div class="ck-s">只看上次的问题改好没有、改动有没有带出新问题</div><div class="ck-t"></div>`
      : `<div class="ck-h"><span class="ck-dot"></span>独立复查</div><div class="ck-s">另一个 Agent 只看你说的话和模型，逐条核对、自己运行</div><div class="ck-t"></div>`, 'check run');
  },
  checkTool(name, input, r) { if (!check) return; const t = document.createElement('span'); t.className = 'ck-c' + (r.ok ? '' : ' bad'); t.textContent = LABEL[name] || name; check.querySelector('.ck-t').appendChild(t); follow(); },
  checkDone(found, summary) {
    if (!check) return; const el = check; check = null; el.classList.remove('run'); el.classList.add(found.length ? 'found' : 'clean');
    el.querySelector('.ck-s').textContent = summary || (found.length ? `发现 ${found.length} 个问题` : '没有发现问题');
    if (found.length) el.insertAdjacentHTML('beforeend', `<ol class="ck-f">${found.map(f => `<li><b>${esc(f.problem)}</b>${f.where ? `<i>${esc(f.where)}</i>` : ''}${f.fix ? `<span>改法：${esc(f.fix)}</span>` : ''}</li>`).join('')}</ol><div class="ck-n">交给搭建的 Agent 逐条修改</div>`);
    follow();
  },
  /* before any results: the model in plain words, for the person to confirm or correct */
  propose(p, extra = {}) {
    log().querySelectorAll('.it.propose:not(.done)').forEach(x => { x.classList.add('done', 'old'); x.querySelectorAll('button').forEach(b => { b.disabled = true; }); });
    const nq = extra.questions || 0;
    const el = add(`<div class="ph">请确认模型</div><div class="sum">${esc(p.summary)}</div>
      <ol class="pts">${p.points.map(x => `<li><span class="said">${esc(x.said)}</span><span class="built">${esc(x.built)}</span></li>`).join('')}</ol>
      ${p.assumptions.length ? `<div class="sec">你没说、我先定的</div><ul class="asm">${p.assumptions.map(a => `<li><span>${esc(a.what)}</span><b>${esc(a.value)}</b>${a.rule ? '<i class="rl">待确认</i>' : ''}${a.decides ? '<i>影响结果</i>' : ''}</li>`).join('')}</ul>` : ''}
      ${nq ? `<div class="qn">下面${nq === 1 ? '有一个问题' : `有 ${nq} 个问题`}只有你知道答案；不选就按模型现在的值运行</div>` : ''}
      <div class="pa"><button class="go">没问题，开始运行</button><button class="fix">要改</button></div>`, 'propose');
    el.querySelector('.go').onclick = () => {
      if (!Agent.confirm()) { el.classList.remove('wait'); void el.offsetWidth; el.classList.add('wait'); return; }   // the agent is still working
      el.classList.add('done', 'ok'); el.querySelectorAll('button').forEach(b => { b.disabled = true; }); UI.heard('没问题，开始运行'); if (!LLM.has(doc)) play();   // with LLM steps the agent starts the real run (UI.live)
    };
    el.querySelector('.fix').onclick = () => { const i = $('#text'); i.placeholder = '说出要改的地方，比如“手续费改成千分之五”'; i.focus(); };
  },
  /* before anything is built in a new model: the structure, for the person to agree or correct. Parts the agent
     filled in are marked, because those are what the person most needs to look at. */
  structure(s) {
    log().querySelectorAll('.it.struct:not(.done)').forEach(x => { x.classList.add('done', 'old'); x.querySelectorAll('button').forEach(b => { b.disabled = true; }); });
    const fl = x => x.filled ? '<i class="fl">我补的</i>' : '';
    const n = [...s.actors, ...s.quantities, ...s.steps].filter(x => x.filled).length;
    const el = add(`<div class="ph">先对一下结构，再搭模型</div><div class="sum">${esc(s.summary)}</div>
      ${s.actors.length ? `<div class="sec">谁</div><ul class="st-a">${s.actors.map(a => `<li><b>${esc(a.name)}</b>${a.count ? `<span class="ct">× ${esc(a.count)}</span>` : ''}${fl(a)}<span class="ds">${esc(a.each)}${a.differs ? `；各不相同：${esc(a.differs)}` : ''}</span></li>`).join('')}</ul>` : ''}
      ${s.quantities.length ? `<div class="sec">记录什么</div><ul class="st-q">${s.quantities.map(q => `<li><span>${esc(q.name)}</span><b>${esc(q.start)}</b>${fl(q)}</li>`).join('')}</ul>` : ''}
      <div class="sec">每一期，按顺序</div><ol class="st-s">${s.steps.map(x => `<li>${x.who ? `<b>${esc(x.who)}</b>` : ''}<span>${esc(x.does)}</span>${fl(x)}</li>`).join('')}</ol>
      ${s.time ? `<div class="sec">时间</div><div class="st-t">${esc(s.time)}</div>` : ''}
      ${s.results.length ? `<div class="sec">看什么结果</div><div class="st-t">${s.results.map(esc).join('；')}</div>` : ''}
      ${n ? `<div class="qn">标了“我补的”的 ${n} 处你没说过，是 Agent 补上的，请特别看一下</div>` : ''}
      <div class="pa"><button class="go">对，开始搭</button><button class="fix">要改</button></div>`, 'struct');
    el.querySelector('.go').onclick = () => {
      if (!Agent.agreeStructure()) { el.classList.remove('wait'); void el.offsetWidth; el.classList.add('wait'); return; }
      el.classList.add('done', 'ok'); el.querySelectorAll('button').forEach(b => { b.disabled = true; }); UI.heard('对，开始搭');
    };
    el.querySelector('.fix').onclick = () => { const i = $('#text'); i.placeholder = '说出要改的地方，比如“银行也要算进来”'; i.focus(); };
  },
  /* something left from the review, shown in the latest proposal, above its buttons */
  proposeNote(t) {
    const cards = log().querySelectorAll('.it.propose'), el = cards[cards.length - 1]; if (!el) return UI.note(t);
    const i = t.indexOf('：'), head = i > 0 ? t.slice(0, i) : '请注意', body = i > 0 ? t.slice(i + 1) : t;
    el.querySelector('.pa').insertAdjacentHTML('beforebegin', `<div class="sec warn">${esc(head)}</div><div class="wn">${esc(body)}</div>`); follow();
  },
};
let check = null;
const asks = new Map(), howQ = []; let howTyping = null, howWait = false;   // open questions about how things work; the one the person is typing an answer to
/* the question panel beside the conversation: the first open question, how many are waiting */
function paintHow() {
  const el = $('#popq'), q = howQ[0];
  if (!q) { el.classList.remove('in'); howWait = false; setTimeout(() => { if (!howQ.length) el.hidden = true; }, 220); return; }
  const kind = { gap: '没说到', conflict: '前后矛盾', ambiguity: '有两种理解' }[q.about] || '没说到';
  el.hidden = false; requestAnimationFrame(() => el.classList.add('in'));
  el.innerHTML = `<div class="ph"><span class="kd">${kind}</span>${howQ.length > 1 ? `<span class="n">1 / ${howQ.length}</span>` : ''}</div><div class="q">${esc(q.question)}</div>${q.why ? `<div class="why">${esc(q.why)}</div>` : ''}
    <div class="opts">${q.options.map((o, i) => `<button class="opt" data-i="${i}"><b>${esc(o.label)}${i === q.built ? '<span class="now">现在</span>' : ''}</b><span class="rs">${esc(o.builds)}</span></button>`).join('')}</div>
    <div class="pa"><button class="own">${howTyping === q.key ? '在下面输入你的意思…' : '都不对，我来说'}</button><button class="skip">你来定</button></div>
    ${howWait ? '<div class="wt">复查等你回答完再继续</div>' : ''}`;
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('opt')) { const i = +b.dataset.i; UI.howDone(q.key, i); UI.heard(q.options[i].label); Agent.answerHow(q.key, i, ''); }
    else if (b.classList.contains('own')) { howTyping = q.key; const t = $('#text'); t.placeholder = '说说你的意思'; t.focus(); paintHow(); }
    else if (b.classList.contains('skip')) { UI.howDone(q.key, -1, '你来定'); Agent.answerHow(q.key, -1, '你来定，按最普通的做法'); }
  };
}                                       // question cards by setting, so a new proposal can update them
const askHTML = q => `<div class="q">${esc(q.question)}</div><div class="opts">${q.options.map((o, i) => `<button class="opt" data-i="${i}"><b>${esc(o.label)}<span class="val">${esc(num(o.value))}</span>${o.current ? '<span class="now">现在</span>' : ''}</b><span class="rs">${o.results.map(r => `<i>${esc(r.name)}</i> ${esc(num(r.value))}`).join(' · ')}</span></button>`).join('')}</div><div class="foot">${esc(q.setting)}${q.mean ? '（每个个体的值按比例一起变，这里是平均值）' : ''} · 选一个，模型就按它重新运行</div>`;

/* ── controls ── */
function load(d, label) {
  doc = d; T = Tools(doc); watch(doc); Agent.init(doc, UI); Agent.reset(); R = null; runErr = null; at = null; log().innerHTML = ''; fresh.clear(); asks.clear(); howQ.length = 0; howTyping = null; paintHow();
  Object.assign(cost, { inp: 0, out: 0, cr: 0, cw: 0, cur: null }); $('#cost').textContent = '';
  Canvas.reset(); Inspector.show(null); Tree.attach(doc);
  if (label) { UI.note(label); Agent.edited(`opened a model file. The model now is:\n${describe(doc)}`); }
  rerun(); Canvas.changed();
}
const newModel = () => load(new HB.Doc());
function setMode(m) { mode = m; Agent.use(m === 'demo' ? Demo.transport : Agent.http); document.body.dataset.mode = m; }
function finish() { Voice.stop(); $('#mic').classList.remove('on'); UI.interim(''); UI.note('—'); Agent.hear('', { done: true }); }
function mic() {
  if (Voice.on) return finish();
  if (mode === 'demo') setMode('live');
  const ok = Voice.start({ lang: $('#lang').value, interim: UI.interim, fragment: t => { UI.heard(t); Agent.hear(t); }, pause: () => { if (Voice.on) finish(); },
    denied: () => { $('#mic').classList.remove('on'); add('没有拿到麦克风权限。', 'err'); }, unsupported: () => add('这个浏览器不支持语音识别，请用 Chrome。', 'err') });
  if (ok) $('#mic').classList.add('on');
}
/* the text box grows with its text, up to about seven lines */
function grow(t = $('#text')) {
  t.style.height = 'auto'; const h = t.scrollHeight; t.style.height = Math.min(h, 168) + 'px'; t.style.overflowY = h > 168 ? 'auto' : 'hidden';
  t.closest('.composer').classList.toggle('has', !!t.value.trim());
}
/* an empty conversation shows examples from cases that passed review above the input; a new batch comes every 10 s
   (paused while the pointer or focus is on them); clicking one puts its text in the box, ready to send */
const Ideas = (() => {
  const PERIOD = 10000, L = typeof EXAMPLES !== 'undefined' ? EXAMPLES : [];
  let el, deck, bar, at = Math.floor(Math.random() * L.length), busy = false;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const fit = () => Math.max(1, Math.min(4, Math.floor((deck.clientHeight + 8) / 96)));
  function restart() { bar.classList.remove('run'); void bar.offsetWidth; bar.style.animationDuration = PERIOD + 'ms'; bar.classList.add('run'); }
  async function show(next) {
    if (busy || !L.length) return; busy = true;
    const old = [...deck.children];
    if (next && old.length) {
      old.forEach((c, k) => setTimeout(() => c.classList.add('out'), k * 70));
      await wait(old.length * 70 + 480); at = (at + old.length) % L.length;
    }
    deck.innerHTML = '';
    for (let k = 0, n = fit(); k < n; k++) {
      const x = L[(at + k) % L.length], b = document.createElement('button');
      b.className = 'idea pre'; b.title = x.text; b.innerHTML = `<b>${esc(x.title)}</b><span>${esc(x.text)}</span><i>填入 ↵</i>`;
      b.onclick = () => pick(x, b); deck.append(b);
    }
    void deck.offsetHeight;
    [...deck.children].forEach((c, k) => setTimeout(() => c.classList.remove('pre'), 30 + k * 90));
    busy = false; restart();
  }
  function pick(x, b) {
    const t = $('#text'); t.value = x.text; grow(t); t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.scrollTop = t.scrollHeight;
    const c = t.closest('.composer'); c.classList.remove('fill'); void c.offsetWidth; c.classList.add('fill');
    deck.querySelectorAll('.picked').forEach(c => c.classList.remove('picked')); b.classList.add('picked');
  }
  function mount() {
    el = $('#ideas'); if (!el || !L.length) return;
    el.innerHTML = `<div class="ih"><div><b>说说你想模拟什么</b><small>点一个例子填进输入框，再发送</small></div>
      <button class="more" type="button"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4"/></svg>换一批</button></div>
      <div class="deck"></div><div class="tick"><i></i></div>`;
    deck = el.querySelector('.deck'); bar = el.querySelector('.tick i');
    el.querySelector('.more').onclick = () => show(true);
    bar.addEventListener('animationend', () => show(true));
    const hold = on => el.classList.toggle('hold', on);
    el.addEventListener('mouseenter', () => hold(true)); el.addEventListener('mouseleave', () => hold(el.contains(document.activeElement)));
    el.addEventListener('focusin', () => hold(true)); el.addEventListener('focusout', e => { if (!el.contains(e.relatedTarget) && !el.matches(':hover')) hold(false); });
    /* shown or resized (the panel was hidden, or the window changed): rebuild when a different number of cards fits */
    let rz = 0; new ResizeObserver(() => { clearTimeout(rz); rz = setTimeout(() => { if (deck.clientHeight && fit() !== deck.children.length) show(false); }, 120); }).observe(deck);
    show(false);
  }
  return { mount, show };
})();
function sendText() {
  const i = $('#text'), t = i.value.trim(); if (!t) return; i.value = ''; grow(i);
  if (howTyping) { const k = howTyping; UI.howDone(k, -1, t); UI.heard(t); Agent.answerHow(k, -1, t); return; }   // their own answer to a question
  if (mode === 'demo') setMode('live'); UI.heard(t); Agent.hear(t, { typed: true, person: true });
}
async function demo() { newModel(); setMode('demo'); await Demo.speak(UI); }
function saveText(text, name, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  a.download = name.replace(/[\\/:*?"<>|]/g, '_'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportBase() {
  const f = typeof Shell !== 'undefined' && Shell.file; if (!f) return 'holobit-model';
  return f.scenarios.length > 1 ? `${f.name} - ${doc.scenario.name || 'Scenario'}` : f.name;
}
function exportJSON() { saveText(JSON.stringify(doc.toJSON(), null, 1), exportBase() + '.json', 'application/json'); }
/* the run on screen as CSV: one row per tick; with populations, a second file with one row per tick per instance */
function exportCSV(which) {
  if (!R) rerun();
  if (!R) { add(runErr ? `模型跑不起来，没有运行数据：${esc(runErr.zh || runErr.message)}` : '这个模型还没有流程，没有运行数据', 'err'); return; }
  const c = HB.csv(doc, R), base = exportBase();
  if (which !== 'people') saveText(c.ticks, `${base} - 运行数据.csv`, 'text/csv');
  if (which !== 'ticks' && c.people) setTimeout(() => saveText(c.people, `${base} - 个体数据.csv`, 'text/csv'), which === 'people' ? 0 : 400);
  if (!c.everyTick && typeof Shell !== 'undefined') Shell.toast('个体太多，个体数据只导出了最后一步');
}
function exportMenu(e) {
  const pops = doc && doc.kids(doc.scenario.id, 'agent').length;
  const items = [{ label: '模型 JSON', run: exportJSON }, '-',
    { label: '运行数据 CSV（每步一行）', run: () => exportCSV('ticks') },
    { label: '个体数据 CSV（每步每个个体一行）', off: !pops, run: () => exportCSV('people') }];
  if (typeof Shell !== 'undefined' && Shell.menu) { const r = e.currentTarget.getBoundingClientRect(); Shell.menu(r.left, r.bottom + 6, items); }
  else exportJSON();
}
async function openFile(file) {
  try {
    const json = JSON.parse(await file.text()); const nodes = json.data && json.data.root ? json.data : json;
    if (!nodes.root || !nodes.root.children || !nodes[nodes.root.children[0]]) throw new Error('not a HoloBit model');
    load(new HB.Doc(nodes), file.name.replace(/\.json$/, ''));
  } catch (e) { add(`打不开：${esc(e.message)}`, 'err'); }
}

function boot() {
  const stage = $('#stage'); Canvas.mount(stage); Inspector.mount(stage); mountBar(stage); Tree.mount(stage);
  fetch('/api/status').then(r => r.json()).catch(() => ({})).then(s => { status = s; if (location.hash === '#demo') demo(); });
  /* development: #open=samples/<file>.json opens a sample, &sel=<node name> selects a node, &in=<agent> opens its canvas */
  const H = new URLSearchParams(location.hash.slice(1));
  if (H.get('open')) fetch(H.get('open')).then(r => r.text()).then(t => openFile(new File([t], H.get('open').split('/').pop()))).then(() => setTimeout(() => {
    if (H.get('in')) { const a = Object.values(doc.nodes).find(n => n.name === H.get('in')); if (a) { Canvas.root = a.id; Canvas.render(); Canvas.fit(false); } }
    if (H.get('sel')) { const n = Object.values(doc.nodes).find(x => x.name === H.get('sel')); if (n) Canvas.select(n.id); }
    if (H.get('t') != null && R) { at = Math.min(R.ticks, +H.get('t')); Canvas.render(); Inspector.refresh(); bar(); }
  }, 500));
  newModel(); setMode('live'); UI.state('idle');
  $('#mic').onclick = mic; $('#send').onclick = sendText; $('#new').onclick = newModel; $('#export').onclick = exportMenu;
  $('#open').onclick = () => $('#file').click(); $('#file').onchange = e => { if (e.target.files[0]) (openHook || openFile)(e.target.files[0]); e.target.value = ''; };
  $('#text').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendText(); } });
  $('#text').addEventListener('input', () => grow());
  Ideas.mount();
  /* only the person's own scrolling up stops the log from following; reaching the bottom again resumes it */
  log().addEventListener('scroll', () => { const l = log(); if (l.scrollHeight - l.scrollTop - l.clientHeight < 48) stick = true; }, { passive: true });
  log().addEventListener('wheel', e => { if (e.deltaY < 0) stick = false; }, { passive: true });
  log().addEventListener('touchmove', () => { stick = false; }, { passive: true });
  log().addEventListener('click', e => { const c = e.target.closest('[data-node]'); if (c && doc.nodes[c.dataset.node]) Canvas.select(c.dataset.node); });
  stage.addEventListener('dragover', e => e.preventDefault()); stage.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) (openHook || openFile)(f); });
  if (!Voice.supported) $('#mic').title = '这个浏览器不支持语音识别';
}
boot();
