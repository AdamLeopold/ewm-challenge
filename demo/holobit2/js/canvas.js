'use strict';
/* The canvas: the model drawn the way HoloBit's canvas draws it, and edited the same way.
   Positions are the document's own graph.position (children relative to their container), so a layout made here
   is the layout HoloBit opens. Pan by dragging the background or scrolling; zoom with ⌘/Ctrl + scroll or the controls.
   Nodes drag; ports drag out into arrows; a double-click opens an agent's own canvas.
   Motion: the SVG elements stay between renders and are updated by key (kind + node id), so a highlight plays once,
   hover and selection can ease, and a run tick touches only what changed. When the layout moves an item, it glides
   there: what is on screen comes from `disp`, which abs() and size() read, so arrows and steps follow every frame.
   The item being dragged follows the pointer exactly. A pan keeps a little momentum; zooms ease. None of it under
   prefers-reduced-motion. */
const Canvas = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const PADX = 26, HEAD = 46, PADB = 26;
  const SIZE = { variable: [76, 52], startEvent: [36, 36], endEvent: [36, 36], compute: [44, 44], find: [44, 44], gateway: [44, 44], call: [132, 40], llm: [148, 48] };
  const STEP = new Set(['startEvent', 'endEvent', 'compute', 'find', 'gateway', 'call', 'llm']);
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const GLIDE = 360;                                                    // ms for an item the layout moves
  let el, svg, world, zoomB, crumbsEl, toolBtns = [], view = { x: 40, y: 40, k: 1 }, root = null, sel = null, tool = null, follow = true, drag = null, raf = 0, anim = 0, goal = null;
  const e = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cut = (s, n) => { s = String(s || ''); let w = 0, out = ''; for (const c of s) { w += c.charCodeAt(0) > 0x2e7f ? 2 : 1; if (w > n) return out + '…'; out += c; } return out; };
  const pos = n => (n.graph && n.graph.position) || { x: 0, y: 0 };
  const r2 = v => Math.round(v * 100) / 100, tr = p => `translate(${r2(p.x)},${r2(p.y)})`;

  /* ── geometry ── */
  const isBox = n => n.type === 'process' || n.type === 'agent' || n.type === 'customChart';
  /* the size the document gives (where a glide ends) */
  function tsize(n) {
    if (SIZE[n.type]) return { w: SIZE[n.type][0], h: SIZE[n.type][1] };
    if (n.type === 'process') {
      let w = 0, h = 0; doc.kids(n.id).filter(c => STEP.has(c.type)).forEach(c => { const p = pos(c), s = tsize(c); w = Math.max(w, p.x + s.w); h = Math.max(h, p.y + s.h + 20); });
      const g = (n.graph && n.graph.size) || {}; return { w: Math.max(240, w + PADX * 2, g.width || 0), h: Math.max(130, HEAD + h + PADB, g.height || 0) };
    }
    if (n.type === 'agent') { const g = n.graph && n.graph.size; return { w: Math.max(250, Math.min(420, g ? g.width : 0)), h: Math.max(176, Math.min(320, g ? g.height : 0)) }; }
    if (n.type === 'customChart') { const g = (n.graph && n.graph.size) || {}; return { w: Math.max(300, Math.min(480, g.width || 360)), h: Math.max(200, Math.min(320, g.height || 230)) }; }
    return { w: 60, h: 40 };
  }
  /* the size on screen */
  function size(n) { const d = disp.get(n.id); return d && d.w != null ? { w: d.w, h: d.h } : tsize(n); }
  const dp = n => disp.get(n.id) || pos(n);
  function absBy(n, P) {
    const p = P(n); if (!n.parentId || n.parentId === root) return { x: p.x, y: p.y };
    const par = doc.nodes[n.parentId]; if (!par) return { x: p.x, y: p.y }; const q = absBy(par, P);
    return par.type === 'process' ? { x: q.x + PADX + p.x, y: q.y + HEAD + p.y } : { x: q.x + p.x, y: q.y + p.y };
  }
  /* absolute position on the canvas being viewed: abs = on screen now, tabs = where it is going */
  const abs = n => absBy(n, dp), tabs = n => absBy(n, pos);
  const shown = () => doc.kids(root).filter(n => n.type !== 'successor');

  /* ── layout motion ── */
  const disp = new Map();                                               // id → on screen: {x, y} relative to its container (+ {w, h} for boxes)
  const tween = new Map();                                              // id → { f, t, t0 } glides in flight
  let glideRaf = 0, drawn = null;
  const same = (a, b, eps = .01) => Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && (a.w == null || b.w == null || (Math.abs(a.w - b.w) < eps && Math.abs(a.h - b.h) < eps));
  function track(n, snap) {
    const p = pos(n), to = { x: p.x, y: p.y }; if (isBox(n)) { const s = tsize(n); to.w = s.w; to.h = s.h; }
    const d = disp.get(n.id), g = tween.get(n.id);
    if (!d || snap === true || REDUCED) { disp.set(n.id, to); if (g) tween.delete(n.id); return; }    // new or held: exactly where it is
    if (snap === 'size') { d.w = to.w; d.h = to.h; if (g) { g.f.w = g.t.w = to.w; g.f.h = g.t.h = to.h; } }   // a step dragged inside it: the box follows too
    if (same(g ? g.t : d, to)) return;                                  // there, or already on its way
    if (!g && same(d, to, 1)) { disp.set(n.id, to); return; }           // rounding after a drag
    tween.set(n.id, { f: { ...d }, t: to, t0: performance.now() });
    if (!glideRaf) glideRaf = requestAnimationFrame(glideStep);
  }
  function glideStep(now) {
    glideRaf = 0;
    tween.forEach((g, id) => {
      const u = Math.min(1, Math.max(0, (now - g.t0) / GLIDE)), s = 1 - Math.pow(1 - u, 3);
      if (u >= 1) { disp.set(id, { ...g.t }); tween.delete(id); return; }
      const d = {}; for (const k in g.t) d[k] = g.f[k] + (g.t[k] - g.f[k]) * s; disp.set(id, d);
    });
    render();
    if (tween.size && !glideRaf) glideRaf = requestAnimationFrame(glideStep);
  }

  /* ── drawing ── */
  const live = new Map();                                               // key → element on the canvas
  let pend = 0, crumbsHTML = null;
  const stamp = id => { try { return (typeof fresh !== 'undefined' && fresh && fresh.get && fresh.get(id)) || 1; } catch (_) { return 1; } };
  const setA = (x, k, v) => { const c = x._a || (x._a = {}); v = String(v); if (c[k] !== v) { x.setAttribute(k, v); c[k] = v; } };
  /* at most one render per frame for drags, wires and bursts of changes; render() itself stays synchronous */
  function schedule() { if (!pend) pend = requestAnimationFrame(() => { pend = 0; render(); }); }
  function render() {
    if (!el || !doc) return;
    if (pend) { cancelAnimationFrame(pend); pend = 0; }
    if (!doc.nodes[root]) root = doc.scenario.id;
    if (drawn !== root) { disp.clear(); tween.clear(); drawn = root; }      // another canvas: it appears in place
    const items = shown(), procs = items.filter(n => n.type === 'process'), steps = [], list = [], over = [], seen = new Set();
    const t = R && at != null ? at : null;
    const H = id => (typeof hot === 'function' && hot(id) ? stamp(id) : 0);
    const S = n => sel && sel.id === n.id ? ' sel' : '';
    const held = drag && drag.kind === 'node' && drag.moved ? drag.id : null, heldIn = held && doc.nodes[held] ? doc.nodes[held].parentId : null;
    procs.forEach(pr => doc.kids(pr.id).forEach(c => { if (STEP.has(c.type)) steps.push(c); }));
    items.forEach(n => { track(n, n.id === held || (n.id === heldIn && 'size')); seen.add(n.id); });
    steps.forEach(n => { track(n, n.id === held); seen.add(n.id); });
    if (disp.size > seen.size) disp.forEach((_, id) => { if (!seen.has(id)) { disp.delete(id); tween.delete(id); } });
    // containers first
    items.filter(isBox).forEach(n => {
      const p = abs(n), s = size(n), h = H(n.id);
      if (n.type === 'process') list.push({ k: 'p' + n.id, c: 'cv-proc' + S(n), h, a: { 'data-id': n.id, transform: tr(p) },
        i: `<rect class="body" rx="12"/><g class="head"><rect x="14" y="14" width="18" height="18" rx="5" class="ic-bg"/><path d="M19 20h8M19 23.5h5M19 27h8" class="ic"/><text x="42" y="28">${e(cut(n.name, 34))}</text></g>`,
        f: g => { setA(g.firstChild, 'width', r2(s.w)); setA(g.firstChild, 'height', r2(s.h)); } });
      else if (n.type === 'agent') list.push(agentItem(n, p, s, t, h, S(n)));
      else if (n.type === 'customChart') list.push(chartItem(n, p, s, t, h, S(n)));
    });
    // arrows inside processes
    procs.forEach(pr => doc.kids(pr.id, 'successor').forEach(s => {
      const a = doc.nodes[s.graph.source.cell], b = doc.nodes[s.graph.target.cell]; if (!a || !b) return;
      const d = route(a, b);
      list.push({ k: 'e' + s.id, c: `cv-edge${s.condition ? ' cond' : ''}${S(s)}`, h: H(s.id), a: { 'data-id': s.id, 'data-edge': '1' },
        i: `<path class="hit"/><path class="ln" marker-end="url(#cv-ar${s.condition ? 'c' : ''})"/>`, f: g => { setA(g.firstChild, 'd', d.path); setA(g.lastChild, 'd', d.path); } });
      if (s.condition) { let lab = cut(s.condition, 22); while (lab.length > 6 && tw(lab) * .9 + 16 > d.room) lab = cut(s.condition, lab.length - 3); const w2 = tw(lab) * .9 + 16;
        over.push({ k: 'l' + s.id, c: 'cv-cond', a: { 'data-id': s.id, 'data-edge': '1', transform: `translate(${r2(d.mx)},${r2(d.my)})` }, i: `<rect x="0" y="-10" width="${w2}" height="20" rx="10"/><text x="${w2 / 2}" text-anchor="middle" y="4">${e(lab)}</text>` }); }
    }));
    // steps
    steps.forEach(n => list.push(stepItem(n, H(n.id), S(n))));
    // variables on this canvas
    items.filter(n => n.type === 'variable').forEach(n => {
      const p = abs(n), now = t != null ? valueAt(n, t) : null, txt = now != null && typeof now !== 'object' ? short(now) : '';
      list.push({ k: 'v' + n.id, c: 'cv-var' + S(n), h: H(n.id), a: { 'data-id': n.id, transform: tr(p) },
        i: `<path class="hex" d="${HEX}"/><text class="v" x="38" y="19.5" text-anchor="middle">v</text><text class="nm" x="38" y="46" text-anchor="middle">${e(cut(n.name, 14))}</text><text class="val" x="38" y="60" text-anchor="middle"></text>`,
        f: g => { const v = g.lastChild; if (v._t !== txt) { v.textContent = txt; v._t = txt; } } });
    });
    list.push(...over);
    if (drag && drag.kind === 'wire') list.push({ k: 'w', t: 'path', c: 'cv-wire', a: { d: `M${r2(drag.x0)} ${r2(drag.y0)} L${r2(drag.x1)} ${r2(drag.y1)}` } });
    sync(list);
    paintView(); crumbs();
    el.classList.toggle('placing', !!tool); toolBtns.forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
    el.classList.toggle('empty', !items.length);
  }
  /* reconcile: keep elements by key, touch only what changed, move only what is out of order */
  function sync(list) {
    const keep = new Set(list.map(x => x.k)), now = performance.now();
    live.forEach((g, k) => { if (!keep.has(k)) { g.remove(); live.delete(k); } });
    let prev = null;
    for (const it of list) {
      let g = live.get(it.k); const born = !g;
      if (born) { g = document.createElementNS(NS, it.t || 'g'); live.set(it.k, g); }
      let cls = it.c;
      if (it.h) {                                                       // a breath of light, once per change
        if (!g._h) { g._h = it.h; g._ht = now; g._re = born ? '' : 're'; }      // new: fades in; already on screen: glows only
        else if (it.h !== g._h) { if (now - g._ht > 900 && !REDUCED) { g._re = g._re === 're' ? 're2' : 're'; g._ht = now; } g._h = it.h; }   // changed again once the glow has faded
        cls += ' hot' + (g._re ? ' ' + g._re : '');
      } else g._h = 0;
      setA(g, 'class', cls);
      for (const k in it.a) setA(g, k, it.a[k]);
      if (it.i != null && g._i !== it.i) { g.innerHTML = it.i; g._i = it.i; }
      if (it.f) it.f(g);
      const want = prev ? prev.nextSibling : world.firstChild;
      if (want !== g) world.insertBefore(g, want);
      prev = g;
    }
  }
  const tw = s => [...String(s)].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e7f ? 11 : 6.2), 0);
  const hex = (cx, cy, r) => Array.from({ length: 6 }, (_, i) => { const a = Math.PI / 3 * i - Math.PI / 2; return `${i ? 'L' : 'M'}${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`; }).join('') + 'Z';
  const HEX = hex(38, 15, 15);
  const short = v => typeof v === 'number' ? (Math.abs(v) >= 1e4 ? v.toExponential(2) : +v.toPrecision(5)).toString() : String(v);
  function valueAt(v, t) { if (!R) return null; const i = R.names.indexOf(v.name); if (i >= 0) return R.trace[t][i]; return null; }
  function stepItem(n, h, selc) {
    const p = abs(n), s = size(n), cx = s.w / 2, label = n.type === 'startEvent' ? (n.name || 'Start') : n.name;
    let shape = '';
    if (n.type === 'startEvent') shape = `<circle class="sh start" cx="18" cy="18" r="17"/><path class="ic" d="M18 10.5v8l5 3"/><circle class="ic" cx="18" cy="18" r="9.5" fill="none"/>`;
    else if (n.type === 'endEvent') shape = `<circle class="sh end" cx="18" cy="18" r="16"/><circle class="ic-fill" cx="18" cy="18" r="8"/>`;
    else if (n.type === 'compute') shape = `<rect class="sh" width="44" height="44" rx="6"/><path class="ic" d="M14 17h7M17.5 13.5v7M24 28l6-6M14 28h7M24 15.5h6M24 18.5h6"/>`;
    else if (n.type === 'find') shape = `<rect class="sh" width="44" height="44" rx="6"/><circle class="ic" cx="20" cy="20" r="6.5" fill="none"/><path class="ic" d="M25 25l6 6"/>`;
    else if (n.type === 'gateway') shape = `<path class="sh gate" d="M22 1L43 22L22 43L1 22Z"/><path class="ic" d="M16 22h12M22 16v12" transform="rotate(45 22 22)"/>`;
    else if (n.type === 'call') { const callee = doc.nodes[n.callProcessId]; shape = `<rect class="sh call" width="132" height="40" rx="6"/><rect class="ic" x="11" y="13" width="14" height="14" rx="2" fill="none" stroke-dasharray="2 2"/><text class="in" x="34" y="24.5">${e(cut(callee ? callee.name : '—', 14))}</text>`; }
    else if (n.type === 'llm') {                                  // the official LLM node: a model decides at this step
      const outs = doc.kids(n.id, 'variable').filter(v => v.subType === 'O').map(v => v.name), rec = HB.fresh(doc, n) ? n.samples.length : 0;
      shape = `<rect class="sh llm" width="148" height="48" rx="10"/><g class="spark"><path d="M24 11.5l2.2 6.3 6.3 2.2-6.3 2.2L24 28.5l-2.2-6.3-6.3-2.2 6.3-2.2z"/><path d="M33 9l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z"/></g>`
        + `<text class="in" x="42" y="21">${e(cut(outs.join(', ') || '—', 14))}</text><text class="md" x="42" y="36">${e(String(n.model || HB.LLM_MODEL).replace(/^claude-/, ''))}${rec ? ' · ' + rec : ''}</text>`;
    }
    const runs = R && R.count[n.id] ? ' ran' : '';
    return { k: 's' + n.id, c: `cv-step ${n.type}${selc}${runs}`, h, a: { 'data-id': n.id, transform: tr(p) },
      i: `${shape}<text class="nm" x="${cx}" y="${s.h + 16}" text-anchor="middle">${e(cut(label, 18))}</text>${n.type !== 'endEvent' ? `<circle class="port" data-port="${n.id}" cx="${s.w + 1}" cy="${s.h / 2}" r="5"/>` : ''}` };
  }
  function route(a, b) {
    const pa = abs(a), sa = size(a), pb = abs(b), sb = size(b);
    const ac = { x: pa.x + sa.w / 2, y: pa.y + sa.h / 2 }, bc = { x: pb.x + sb.w / 2, y: pb.y + sb.h / 2 }, dx = bc.x - ac.x, dy = bc.y - ac.y;
    let x1, y1, x2, y2, path;
    if (Math.abs(dx) >= Math.abs(dy) * 0.8) { x1 = r2(dx > 0 ? pa.x + sa.w : pa.x); y1 = r2(ac.y); x2 = r2(dx > 0 ? pb.x - 4 : pb.x + sb.w + 4); y2 = r2(bc.y); const m = r2((x1 + x2) / 2); path = `M${x1} ${y1} C${m} ${y1}, ${m} ${y2}, ${x2} ${y2}`; }
    else { x1 = r2(ac.x); y1 = r2(dy > 0 ? pa.y + sa.h : pa.y); x2 = r2(bc.x); y2 = r2(dy > 0 ? pb.y - 4 : pb.y + sb.h + 4); const m = r2((y1 + y2) / 2); path = `M${x1} ${y1} C${x1} ${m}, ${x2} ${m}, ${x2} ${y2}`; }
    const horiz = Math.abs(dx) >= Math.abs(dy) * 0.8;
    return { path, mx: horiz ? x1 + 10 : x1 + 16, my: horiz ? Math.min(y1, y2) - 13 : (y1 + y2) / 2, anchor: 'start', room: horiz ? Math.abs(x2 - x1) - 20 : 220 };
  }
  function agentItem(n, p, s, t, h, selc) {
    const N = Math.max(0, +n.initNumber || 0), pi = R && R.pops ? R.pops.findIndex(x => x.id === n.id) : -1, props = doc.kids(n.id, 'variable').map(v => v.name);
    const ax = 18, ay = 52, aw = s.w - 36, ah = s.h - ay - 34;
    let cell = 28; while (cell > 5 && Math.floor(aw / cell) * Math.floor(ah / cell) < N) cell -= .5;     // the largest dot that fits every instance
    const cols = Math.max(1, Math.floor(aw / cell)), rows = Math.max(1, Math.floor(ah / cell)), cap = Math.min(N, cols * rows);
    const used = Math.min(cols, cap), ox = ax + (aw - used * cell) / 2, oy = ay + (ah - Math.ceil(cap / cols) * cell) / 2, r = Math.max(2.2, cell * .3);
    let shade = null;
    if (pi >= 0 && R.ptrace && t != null) {                         // brightness = the first numeric property at this tick
      const rowsAt = R.ptrace[t][pi], k = rowsAt.length ? rowsAt[0].findIndex(v => typeof v === 'number') : -1;
      if (k >= 0) { const vals = rowsAt.map(r3 => r3[k]); const lo = Math.min(...vals), hi = Math.max(...vals); shade = vals.map(v => hi > lo ? (v - lo) / (hi - lo) : .7); }
    }
    const op = Array.from({ length: cap }, (_, i) => shade ? (.22 + .78 * shade[i]).toFixed(2) : '0.85');
    const geo = `${cap}|${cols}|${cell}|${ox}|${oy}|${r}`;
    const tags = cut(props.join(' · '), Math.floor((s.w - 36) / 6.4));
    return { k: 'a' + n.id, c: 'cv-agent' + selc, h, a: { 'data-id': n.id, 'data-open': '1', transform: tr(p) },
      i: `<rect class="body" width="${r2(s.w)}" height="${r2(s.h)}" rx="14"/><g class="head"><rect x="10" y="10" width="${r2(s.w - 20)}" height="30" rx="8" class="pill"/><circle cx="26" cy="22" r="3.8" class="ic"/><path d="M19.5 31.5c1.3-3.8 11.7-3.8 13 0" class="ic"/><text x="41" y="30">${e(cut(n.name, 22))}</text><text x="${r2(s.w - 20)}" y="30" text-anchor="end" class="n">${N.toLocaleString('en-US')}</text></g><g class="dots"></g>${N > cap ? `<text x="${r2(s.w - 18)}" y="${r2(s.h - 36)}" text-anchor="end" class="more">+${(N - cap).toLocaleString('en-US')}</text>` : ''}<text x="18" y="${r2(s.h - 14)}" class="tags">${e(tags)}</text>`,
      f: g => {                                                     // the dots: rebuilt only when their grid changes; a tick only sets opacities
        let d = g._dots; if (!d || d.parentNode !== g) { d = g._dots = g.querySelector('.dots'); g._geo = null; }
        if (g._geo !== geo) { d.innerHTML = op.map((o, i) => `<circle cx="${(ox + (i % cols) * cell + cell / 2).toFixed(1)}" cy="${(oy + Math.floor(i / cols) * cell + cell / 2).toFixed(1)}" r="${r.toFixed(1)}" style="opacity:${o}"/>`).join(''); g._geo = geo; g._op = op; return; }
        const cs = d.children, was = g._op; for (let i = 0; i < cap; i++) if (was[i] !== op[i]) { cs[i].style.opacity = op[i]; was[i] = op[i]; }
      } };
  }
  const memo = new Map();                                           // chart id → its lines for the current run
  function chartItem(n, p, s, t, h, selc) {
    const W = s.w - 32, Hh = s.h - 64, cols = ['#5BC426', '#2fc6d6', '#ffb020', '#c8a2ff', '#ff7a8a', '#e6c07b'], ys = n.yAxisItems || [];
    const sig = `${W}x${Hh}|${JSON.stringify(ys)}|${ys.map(y => (doc.nodes[y.referenceId] || {}).name).join(',')}`;
    let m = memo.get(n.id);
    if (!m || m.R !== R || m.sig !== sig) {
      const S = R ? HB.series(doc, R, n) : [];
      const lines = S.slice(0, 6).map((sr, i) => { const d = sr.d.filter(isFinite); if (!d.length) return ''; const lo = Math.min(...d), hi = Math.max(...d), k = W / Math.max(1, sr.d.length - 1);
        const pts = sr.d.map((v, j) => isFinite(v) ? `${(16 + j * k).toFixed(1)},${(44 + Hh - (hi > lo ? (v - lo) / (hi - lo) : .5) * Hh).toFixed(1)}` : null).filter(Boolean).join(' ');
        return `<polyline points="${pts}" style="stroke:${cols[i]}"/>`; }).join('');
      const leg = S.slice(0, 6).map((sr, i) => `<tspan style="fill:${cols[i]}">●</tspan> ${e(cut(sr.name.replace(/^\w+\['?|'?\]$/g, ''), 16))}  `).join('');
      m = { R, sig, lines, leg }; memo.set(n.id, m);
    }
    const X = R && t != null ? 16 + t * W / Math.max(1, R.ticks) : null;
    return { k: 'c' + n.id, c: 'cv-chart' + selc, h, a: { 'data-id': n.id, transform: tr(p) },
      i: `<rect class="body" width="${r2(s.w)}" height="${r2(s.h)}" rx="10"/><text x="16" y="26" class="ttl">${e(cut(n.name, 30))}</text>${R ? m.lines + (X != null ? `<line y1="40" y2="${r2(44 + Hh + 4)}" class="mk"/>` : '') : ''}<text x="16" y="${r2(s.h - 12)}" class="leg">${m.leg}</text>`,
      f: g => { if (X == null) return; let k = g._mk; if (!k || k.parentNode !== g) k = g._mk = g.querySelector('.mk'); if (k) { setA(k, 'x1', X); setA(k, 'x2', X); } } };
  }
  function crumbs() {
    const path = []; let n = doc.nodes[root]; while (n && n.type !== 'root') { path.unshift(n); n = doc.nodes[n.parentId]; }
    const h = path.map((x, i) => `<button data-root="${x.id}" class="${i === path.length - 1 ? 'on' : ''}">${e(x.name || '')}</button>`).join('<i>/</i>');
    if (h !== crumbsHTML) { crumbsEl.innerHTML = h; crumbsHTML = h; }
  }

  /* ── view ── */
  let vt = '', zl = '';
  function paintView() {
    const s = `translate(${view.x},${view.y}) scale(${view.k})`; if (s !== vt) { world.setAttribute('transform', s); vt = s; }
    const z = Math.round(view.k * 100) + '%'; if (z !== zl) { zoomB.textContent = z; zl = z; }
  }
  function apply() { cancelAnimationFrame(raf); raf = requestAnimationFrame(paintView); }
  function bounds() {
    const items = shown(); if (!items.length) return null; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    items.forEach(n => { const p = tabs(n), s = tsize(n); x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + s.w); y1 = Math.max(y1, p.y + s.h + 20); });
    return { x0, y0, x1, y1 };
  }
  function fit(animate) {
    const b = bounds(), r = svg.getBoundingClientRect(); if (!b || !r.width) return;
    const L = r.width < 700 ? 20 : 80, Rm = (sel && r.width > 900 ? 396 : 28), Tm = 70, Bm = r.width < 700 ? 140 : 90, W = r.width - L - Rm, Hh = r.height - Tm - Bm;
    const k = Math.max(.25, Math.min(1.1, W / (b.x1 - b.x0), Hh / (b.y1 - b.y0)));
    const to = { k, x: L + (W - (b.x1 - b.x0) * k) / 2 - b.x0 * k, y: Tm + (Hh - (b.y1 - b.y0) * k) / 2 - b.y0 * k };
    if (!animate || REDUCED) { stopCam(); Object.assign(view, to); apply(); return; }
    glide(to);
  }
  /* one camera move at a time (glide, momentum or an eased zoom): a new move or any input replaces the one in flight */
  let zk = null, zc = null, zt = 0;
  function stopCam() { cancelAnimationFrame(anim); anim = 0; goal = null; zk = null; }
  function glide(to, D = 520) {
    stopCam(); if (REDUCED) { Object.assign(view, to); apply(); return; }
    goal = to; const from = { ...view }, t0 = performance.now();
    const step = now => { const u = Math.min(1, Math.max(0, (now - t0) / D)), s2 = 1 - Math.pow(1 - u, 3); view.x = from.x + (to.x - from.x) * s2; view.y = from.y + (to.y - from.y) * s2; view.k = from.k + (to.k - from.k) * s2; paintView(); if (u < 1) anim = requestAnimationFrame(step); else { anim = 0; goal = null; } };
    anim = requestAnimationFrame(step);
  }
  /* a released pan keeps going for a moment, slowing down */
  function fling(trail) {
    if (REDUCED || !trail || trail.length < 2) return;
    const now = performance.now(), last = trail[trail.length - 1], first = trail.find(q => last.t - q.t <= 80) || last, dt = last.t - first.t;
    if (dt < 8 || now - last.t > 60) return;                        // held still before letting go: it stays
    let vx = (last.x - first.x) / dt, vy = (last.y - first.y) / dt; const sp = Math.hypot(vx, vy);
    if (sp < .15) return; if (sp > 2.4) { vx *= 2.4 / sp; vy *= 2.4 / sp; }
    stopCam(); let t0 = now;
    const step = tm => { const d = Math.min(34, Math.max(0, tm - t0)); t0 = tm; const f = Math.exp(-d / 140); vx *= f; vy *= f; view.x += vx * d; view.y += vy * d; paintView(); anim = Math.hypot(vx, vy) > .02 ? requestAnimationFrame(step) : 0; };
    anim = requestAnimationFrame(step);
  }
  const clampK = k => Math.max(.2, Math.min(2.5, k));
  /* a wheel notch: ease toward the new zoom (exponentially, so it never overshoots), about the pointer */
  function zoomTo(k, cx, cy) {
    k = clampK(k); if (REDUCED) { stopCam(); zoomAt(k / view.k, cx, cy); return; }
    if (zk == null) { stopCam(); zt = performance.now() - 16; anim = requestAnimationFrame(zstep); }
    zk = k; zc = { x: cx, y: cy };
  }
  function zstep(now) {
    const dt = Math.min(50, Math.max(0, now - zt)); zt = now;
    const a = Math.log(view.k), b = Math.log(zk), done = Math.abs(b - a) < .002, k = done ? zk : Math.exp(a + (b - a) * (1 - Math.exp(-dt / 60)));
    view.x = zc.x - (zc.x - view.x) * k / view.k; view.y = zc.y - (zc.y - view.y) * k / view.k; view.k = k; paintView();
    if (done) { anim = 0; zk = null; } else anim = requestAnimationFrame(zstep);
  }
  function zoomBy(f) { const r = svg.getBoundingClientRect(), cx = r.width / 2, cy = r.height / 2, v = goal || view, k = clampK(v.k * f); glide({ k, x: cx - (cx - v.x) * k / v.k, y: cy - (cy - v.y) * k / v.k }, 280); }
  /* keep the selected node clear of the inspector and the floating chrome */
  function reveal(id) {
    const n = doc.nodes[id]; if (!n || n.type === 'successor') return; const r = svg.getBoundingClientRect(), p = tabs(n), s = tsize(n), v = goal || view;   // measure from where the camera and the node are going
    const x0 = v.x + p.x * v.k, y0 = v.y + p.y * v.k, x1 = x0 + s.w * v.k, y1 = y0 + s.h * v.k;
    const L = r.width < 700 ? 12 : 72, Rr = r.width - (r.width > 900 ? 392 : 16), T = 64, B = r.height - (r.width < 700 ? r.height * .6 : 84);
    let dx = 0, dy = 0; if (x1 > Rr) dx = Rr - x1; if (x0 + dx < L) dx = L - x0; if (y1 > B) dy = B - y1; if (y0 + dy < T) dy = T - y0;
    if (dx || dy) glide({ x: v.x + dx, y: v.y + dy, k: v.k }, 380);
  }
  function zoomAt(f, cx, cy) { const k = clampK(view.k * f); view.x = cx - (cx - view.x) * k / view.k; view.y = cy - (cy - view.y) * k / view.k; view.k = k; apply(); }
  const toWorld = (cx, cy) => { const r = svg.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k }; };

  /* ── editing ── */
  const container = id => { const n = doc.nodes[id]; return n && n.type === 'process' ? n : n && doc.nodes[n.parentId] && doc.nodes[n.parentId].type === 'process' ? doc.nodes[n.parentId] : null; };
  function boxAt(w, type) { return shown().filter(n => n.type === type).reverse().find(n => { const p = abs(n), s = size(n); return w.x >= p.x && w.x <= p.x + s.w && w.y >= p.y && w.y <= p.y + s.h; }); }
  function uniq(base, list) { let i = 1; while (list.includes(base + i)) i++; return base + i; }
  function place(w) {
    const k = tool; tool = null;
    const allNames = Object.values(doc.nodes).map(n => n.name);
    if (k === 'variable') { const name = uniq('Var', doc.globals().concat(root !== doc.scenario.id ? doc.kids(root, 'variable') : []).map(v => v.name));
      const n = doc.add('variable', { name, valueType: 'value', manner: 'text', value: '0', graph: { position: { x: Math.round(w.x - 38), y: Math.round(w.y - 15) }, zIndex: 1 } }, root); Agent.edited(`added variable ${name} = 0${root !== doc.scenario.id ? ' to ' + doc.nodes[root].name : ''}`); select(n.id); return; }
    if (k === 'agent') { const name = uniq('Agents', allNames); const n = doc.add('agent', { name, subType: 'population', initNumber: 10, properties: [], children: [], graph: { position: { x: Math.round(w.x - 115), y: Math.round(w.y - 20) } } }, doc.scenario.id); Agent.edited(`added agent population ${name} with 10 instances`); select(n.id); return; }
    if (k === 'process') { const name = uniq('Process', allNames); const p = doc.add('process', { name, isExpand: true, graph: { position: { x: Math.round(w.x - 120), y: Math.round(w.y - 20) }, zIndex: 2 } }, root);
      doc.add('startEvent', { name: 'Start', isActive: true, subType: 'timer', graph: { position: { x: 0, y: 6 }, zIndex: 1 } }, p.id); Agent.edited(`added process ${name}${root !== doc.scenario.id ? ' to agent ' + doc.nodes[root].name : ''} with a timer start`); select(p.id); return; }
    if (k === 'customChart') { const name = uniq('Chart', allNames); const n = doc.add('customChart', { name, yAxisItems: [], xAxisItem: { k: HB.kKey(), referenceId: '_tick', method: 'latest' }, graph: { position: { x: Math.round(w.x - 180), y: Math.round(w.y - 20) }, size: { width: 360, height: 230 } } }, doc.scenario.id); Agent.edited(`added chart ${name}`); select(n.id); return; }
    const pr = boxAt(w, 'process'); if (!pr) { nudge(); return; }
    const q = abs(pr), rel = { x: Math.round(w.x - q.x - PADX - 22), y: Math.round(w.y - q.y - HEAD - 22) };
    const kids = doc.kids(pr.id), name = uniq({ compute: 'Compute', gateway: 'Gateway', find: 'Find', call: 'Call', llm: 'LLM', endEvent: 'End' }[k], kids.map(c => c.name));
    const fields = { compute: { formulas: [] }, gateway: { subType: 'exclusiveCondition' }, find: { scope: '' }, call: { owner: '', callProcessId: '' }, llm: { provider: 'anthropic', model: HB.LLM_MODEL, params: { temperature: 1, maxRetries: 2, timeout: 60 }, systemPrompt: '', userPrompt: '' }, endEvent: {} }[k];
    const n = doc.add(k, { name, ...fields, graph: { position: rel, zIndex: 2 } }, pr.id);
    if (k === 'llm') doc.add('variable', { name: 'decision', subType: 'O', valueType: 'float', graph: { position: { x: 1, y: 0 }, zIndex: 3 } }, n.id);
    const from = sel && doc.nodes[sel.id] && doc.nodes[sel.id].parentId === pr.id && doc.nodes[sel.id].type !== 'endEvent' ? doc.nodes[sel.id] : null;
    if (from) doc.link(from.id, n.id);
    Agent.edited(`added ${k} step ${name} to ${pr.name}${from ? ' after ' + from.name : ''}`); select(n.id);
  }
  function nudge() { el.classList.remove('nudge'); void el.offsetWidth; el.classList.add('nudge'); }
  function select(id, kind) { sel = id ? { id, kind: kind || 'node' } : null; render(); Inspector.show(sel); if (id) { follow = false; reveal(id); } }
  function move(id, x, y) { const n = doc.nodes[id]; if (!n) return; const g = { ...(n.graph || {}), position: { x: Math.round(x), y: Math.round(y) } }; delete g.auto; doc.set(id, { graph: g }); }

  /* ── input ── */
  function bind() {
    svg.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      stopCam();                                                    // any press stops a glide or a throw
      const w = toWorld(ev.clientX, ev.clientY), port = ev.target.closest('[data-port]'), g = ev.target.closest('[data-id]');
      if (tool) { place(w); return; }
      if (port) { const n = doc.nodes[port.dataset.port], p = abs(n), s = size(n); drag = { kind: 'wire', from: n.id, x0: p.x + s.w, y0: p.y + s.h / 2, x1: w.x, y1: w.y }; svg.setPointerCapture(ev.pointerId); return; }
      if (g && !g.dataset.edge) { const n = doc.nodes[g.dataset.id]; const p = dp(n); drag = { kind: 'node', id: n.id, sx: ev.clientX, sy: ev.clientY, px: p.x, py: p.y, moved: false }; svg.setPointerCapture(ev.pointerId); return; }
      if (g && g.dataset.edge) { select(g.dataset.id, 'edge'); return; }
      drag = { kind: 'pan', sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y, moved: false, trail: [{ t: performance.now(), x: ev.clientX, y: ev.clientY }] }; svg.setPointerCapture(ev.pointerId);
    });
    svg.addEventListener('pointermove', ev => {
      if (!drag) return;
      if (drag.kind === 'pan') { const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy; if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; follow = false; stopCam(); } view.x = drag.vx + dx; view.y = drag.vy + dy; apply();
        drag.trail.push({ t: performance.now(), x: ev.clientX, y: ev.clientY }); if (drag.trail.length > 10) drag.trail.shift(); }
      else if (drag.kind === 'node') { const dx = (ev.clientX - drag.sx) / view.k, dy = (ev.clientY - drag.sy) / view.k; if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return; drag.moved = true; const n = doc.nodes[drag.id]; if (!n) return; n.graph = { ...(n.graph || {}), position: { x: drag.px + dx, y: drag.py + dy } }; schedule(); }
      else if (drag.kind === 'wire') { const w = toWorld(ev.clientX, ev.clientY); drag.x1 = w.x; drag.y1 = w.y; schedule(); }
    });
    svg.addEventListener('pointerup', ev => {
      const d = drag; drag = null; if (!d) return;
      if (d.kind === 'pan') { if (!d.moved) select(null); else fling(d.trail); return; }
      if (d.kind === 'node') { if (!doc.nodes[d.id]) { render(); return; } if (d.moved) { const p = pos(doc.nodes[d.id]); move(d.id, p.x, p.y); } else select(d.id); return; }
      if (d.kind === 'wire') {
        const tgt = document.elementFromPoint(ev.clientX, ev.clientY), g = tgt && tgt.closest('[data-id]'), a = doc.nodes[d.from], b = g && doc.nodes[g.dataset.id];
        if (a && b && b.id !== a.id && b.parentId === a.parentId && STEP.has(b.type) && b.type !== 'startEvent' && !doc.out(a.id).some(s => s.graph.target.cell === b.id)) {
          const s = doc.link(a.id, b.id); Agent.edited(`connected ${a.name} → ${b.name} in ${doc.nodes[a.parentId].name}`); if (a.type === 'gateway') select(s.id, 'edge'); else render();
        } else render();
      }
    });
    svg.addEventListener('pointercancel', () => { const d = drag; drag = null; if (d && d.kind === 'node' && d.moved && doc.nodes[d.id]) { const p = pos(doc.nodes[d.id]); move(d.id, p.x, p.y); } else if (d) render(); });
    svg.addEventListener('dblclick', ev => { const g = ev.target.closest('[data-open]'); if (g) { root = g.dataset.id; sel = null; Inspector.show(null); render(); fit(true); } });
    svg.addEventListener('wheel', ev => {
      ev.preventDefault(); follow = false; const r = svg.getBoundingClientRect(), u = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? r.height : 1;
      if (ev.ctrlKey || ev.metaKey) { const dy = ev.deltaY * u, cx = ev.clientX - r.left, cy = ev.clientY - r.top, f = Math.exp(-dy * 0.0025);
        if (zk == null && Math.abs(dy) < 40) { stopCam(); zoomAt(f, cx, cy); }           // a pinch comes in small steps: follow it directly
        else zoomTo((zk != null ? zk : view.k) * f, cx, cy); }                          // a wheel notch: ease toward it
      else { stopCam(); view.x -= ev.deltaX * u; view.y -= ev.deltaY * u; apply(); }
    }, { passive: false });
    el.addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b || !el.contains(b)) return;
      if (b.dataset.tool) { tool = tool === b.dataset.tool ? null : b.dataset.tool; render(); }
      else if (b.dataset.root) { root = b.dataset.root; sel = null; Inspector.show(null); render(); fit(true); }
      else if (b.dataset.z === 'in') { follow = false; zoomBy(1.2); }
      else if (b.dataset.z === 'out') { follow = false; zoomBy(1 / 1.2); }
      else if (b.dataset.z === 'fit') { follow = true; fit(true); }
    });
    document.addEventListener('keydown', ev => {
      if (ev.target instanceof Element && ev.target.closest('input, textarea, select')) return;
      if (ev.key === 'Escape') { tool = null; select(null); }
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && sel) { ev.preventDefault(); Inspector.remove(); }
    });
    new ResizeObserver(() => { if (follow) fit(false); }).observe(svg);
  }

  function mount(host) {
    el = host;
    el.innerHTML = `<svg class="cv-svg" xmlns="${NS}"><defs><linearGradient id="cv-llm" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a2a5c"/><stop offset="1" stop-color="#2a2238"/></linearGradient>
        <pattern id="cv-dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="rgba(255,255,255,.07)"/></pattern>
        <marker id="cv-ar" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8L2 4z" fill="#3ed3c0"/></marker>
        <marker id="cv-arc" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8L2 4z" fill="#ffb020"/></marker>
      </defs><rect class="cv-bg" width="100%" height="100%" fill="url(#cv-dots)"/><g class="cv-world"></g></svg>
      <nav class="cv-crumbs"></nav>
      <div class="cv-tools" role="toolbar">
        <button data-tool="variable" title="变量"><svg viewBox="0 0 24 24"><path d="M12 3.5l7.4 4.25v8.5L12 20.5l-7.4-4.25v-8.5z"/><path d="M9.5 10l2.5 5 2.5-5"/></svg></button>
        <button data-tool="agent" title="Agent"><svg viewBox="0 0 24 24"><circle cx="12" cy="9" r="3.2"/><path d="M6 19c1.2-4 10.8-4 12 0"/></svg></button>
        <button data-tool="process" title="流程"><svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M7.5 10h9M7.5 14h6"/></svg></button>
        <i></i>
        <button data-tool="compute" title="计算"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9.5h4M10 7.5v4M13 16l3-3M8 16h4"/></svg></button>
        <button data-tool="gateway" title="条件"><svg viewBox="0 0 24 24"><path d="M12 3l9 9-9 9-9-9z"/></svg></button>
        <button data-tool="find" title="查找"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l5 5"/></svg></button>
        <button data-tool="call" title="调用"><svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="10" rx="2.5"/><path d="M7 12h6M11 9.5l2.5 2.5-2.5 2.5"/></svg></button>
        <button data-tool="llm" title="大模型"><svg viewBox="0 0 24 24"><path d="M11 4.5l1.8 5.2 5.2 1.8-5.2 1.8L11 18.5l-1.8-5.2L4 11.5l5.2-1.8z"/><path d="M18.5 3.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg></button>
        <button data-tool="endEvent" title="结束"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/></svg></button>
        <i></i>
        <button data-tool="customChart" title="图表"><svg viewBox="0 0 24 24"><path d="M4 19.5h16M6 16l4-5 3.5 3L19 7"/></svg></button>
      </div>
      <div class="cv-zoom"><button data-z="out" aria-label="缩小">−</button><b>100%</b><button data-z="in" aria-label="放大">+</button><button data-z="fit" aria-label="适配"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button></div>
      <div class="cv-empty"><span></span></div>`;
    svg = el.querySelector('svg'); world = el.querySelector('.cv-world'); zoomB = el.querySelector('.cv-zoom b'); crumbsEl = el.querySelector('.cv-crumbs');
    toolBtns = [...el.querySelectorAll('.cv-tools [data-tool]')]; bind();
  }
  /* a new document: nothing carries over from the last one's elements or motion */
  function reset() {
    root = doc ? doc.scenario.id : null; sel = null; tool = null; follow = true; drag = null;
    disp.clear(); tween.clear(); memo.clear(); drawn = null; cancelAnimationFrame(glideRaf); glideRaf = 0; cancelAnimationFrame(pend); pend = 0;
    live.forEach(g => g.remove()); live.clear();
  }
  /* called whenever the document changes; keeps new work in view unless the person has moved the view */
  function changed() { schedule(); if (follow) fit(true); }
  return { mount, render, fit, reset, changed, select, get sel() { return sel; }, get root() { return root; }, set root(v) { root = v; }, abs, size, PADX, HEAD };
})();
