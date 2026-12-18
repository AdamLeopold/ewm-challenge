'use strict';
/* The inspector: the selected node's properties, edited in place. Every change is checked the same way the
   agent's tools check it, written to the document, and told to the agent with its next turn. */
const Inspector = (() => {
  let box, cur = null, errT = 0, outT = 0;
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const e = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ICON = {
    variable: '<path d="M12 3.5l7.4 4.25v8.5L12 20.5l-7.4-4.25v-8.5z"/><path d="M9.5 10l2.5 5 2.5-5"/>', agent: '<circle cx="12" cy="9" r="3.2"/><path d="M6 19c1.2-4 10.8-4 12 0"/>',
    process: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M7.5 10h9M7.5 14h6"/>', compute: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9.5h4M10 7.5v4M13 16l3-3M8 16h4"/>',
    gateway: '<path d="M12 3l9 9-9 9-9-9z"/>', find: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l5 5"/>', call: '<rect x="3" y="7" width="18" height="10" rx="2.5"/><path d="M7 12h6M11 9.5l2.5 2.5-2.5 2.5"/>',
    startEvent: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5v5l3 2"/>', endEvent: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>',
    customChart: '<path d="M4 19.5h16M6 16l4-5 3.5 3L19 7"/>', llm: '<path d="M11 4.5l1.8 5.2 5.2 1.8-5.2 1.8L11 18.5l-1.8-5.2L4 11.5l5.2-1.8z"/><path d="M18.5 3.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>', successor: '<path d="M4 12h13M13 7l5 5-5 5"/>',
  };
  const t = () => (R && at != null ? at : null);
  const raw = v => v.valueType === 'dict' ? v.dictValue : v.value;
  const fmt = v => v == null ? '—' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(+v.toPrecision(6))) : Formula.py(JSON.parse(JSON.stringify(v, (k, x) => typeof x === 'number' ? +x.toPrecision(6) : x)));

  function mount(host) { box = document.createElement('aside'); box.className = 'insp'; box.hidden = true; host.appendChild(box); bind();
    box.addEventListener('animationend', ev => { if (ev.target === box && ev.animationName === 'insp-out') gone(); }); }
  function show(s) {
    if (!s && cur && box && box.contains(document.activeElement)) document.activeElement.blur();   // what was being typed is kept, as a click elsewhere keeps it
    cur = s; draw();
  }
  /* closing: closed at once (cur is null, nothing in it answers); the panel leaves the way it came in */
  function hide() {
    if (box.hidden || outT) return;
    if (REDUCED) { box.hidden = true; return; }
    box.classList.add('out'); box.inert = true; outT = setTimeout(gone, 260);
  }
  function gone() { if (!outT) return; clearTimeout(outT); outT = 0; box.hidden = true; box.classList.remove('out'); box.inert = false; }
  function refresh() { if (cur && !box.contains(document.activeElement)) draw(); else if (cur) live(); }
  function draw() {
    const n = cur && doc.nodes[cur.id]; if (!n) { hide(); return; }
    if (outT) { clearTimeout(outT); outT = 0; box.classList.remove('out'); box.inert = false; }   // reopened while leaving
    box.hidden = false; box.dataset.type = n.type;
    const head = `<header><svg viewBox="0 0 24 24" class="ti">${ICON[n.type] || ''}</svg>${n.type === 'successor' ? `<b>${e(nm(n.graph.source.cell))} → ${e(nm(n.graph.target.cell))}</b>` : `<input class="nm" data-k="name" value="${e(n.name)}" spellcheck="false" aria-label="名字">`}
      <button class="ib del" data-do="del" aria-label="删除"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button><button class="ib" data-do="close" aria-label="关闭">×</button></header>`;
    box.innerHTML = head + `<div class="ib-body">${body(n)}</div><p class="msg" hidden></p>`;
    box.querySelectorAll('.fx textarea').forEach(ta => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; });
    live();
  }
  const nm = id => (doc.nodes[id] || {}).name || '—';
  function body(n) {
    if (n.type === 'variable') return `<textarea class="code" data-k="value" rows="${Math.min(8, Math.max(2, Math.ceil(String(raw(n)).length / 34)))}" spellcheck="false">${e(raw(n))}</textarea><div class="lv" data-lv="var"></div>`;
    if (n.type === 'agent') {
      const props = doc.kids(n.id, 'variable');
      return `<label class="num"><input type="number" min="0" max="20000" data-k="initNumber" value="${+n.initNumber || 0}"><svg viewBox="0 0 24 24"><circle cx="8" cy="9" r="2.6"/><circle cx="16" cy="9" r="2.6"/><path d="M3.5 18c.9-3 7.1-3 8 0M12.5 18c.9-3 7.1-3 8 0"/></svg></label>
        <div class="props">${props.map(p => `<div class="row" data-prop="${p.id}"><input data-pk="name" value="${e(p.name)}" spellcheck="false"><input data-pk="value" class="mono" value="${e(raw(p))}" spellcheck="false"><button class="ib" data-do="prop-del" data-id="${p.id}">×</button></div>`).join('')}
        <button class="add" data-do="prop-add">+</button></div><div class="lv" data-lv="agent"></div>`;
    }
    if (n.type === 'process') {
      const st = doc.kids(n.id, 'startEvent')[0] || {}, inAgent = doc.nodes[n.parentId] && doc.nodes[n.parentId].type === 'agent';
      const mode = st.subType !== 'timer' ? 'call' : st.isLimited ? 'n' : 'all';
      return `<div class="seg" role="radiogroup"><button data-do="trig" data-v="all" class="${mode === 'all' ? 'on' : ''}">每个 tick</button><button data-do="trig" data-v="n" class="${mode === 'n' ? 'on' : ''}">前 <input type="number" min="1" data-k="cycles" value="${+st.cycles || 10}"> 个 tick</button>${inAgent ? `<button data-do="trig" data-v="call" class="${mode === 'call' ? 'on' : ''}">被调用时</button>` : ''}</div>`;
    }
    if (n.type === 'compute') { const fs = HB.byK(n.formulas).map(f => f.formula); return `<ol class="fx" data-k="formulas">${(fs.length ? fs : ['']).map(f => `<li><textarea rows="1" spellcheck="false">${e(f)}</textarea></li>`).join('')}</ol><div class="lv" data-lv="runs"></div>`; }
    if (n.type === 'gateway') { const outs = doc.out(n.id);
      return `<div class="branches">${outs.map(s => `<div class="row" data-edge="${s.id}"><span>${e(nm(s.graph.target.cell))}</span><input class="mono" data-ek="condition" value="${e(s.condition || '')}" placeholder="否则" spellcheck="false"></div>`).join('') || '<p class="soft">从右侧端口拖出箭头</p>'}</div><div class="lv" data-lv="runs"></div>`; }
    if (n.type === 'successor') { const from = doc.nodes[n.graph.source.cell]; return from && from.type === 'gateway' ? `<input class="mono wide" data-k="condition" value="${e(n.condition || '')}" placeholder="否则" spellcheck="false">` : ''; }
    if (n.type === 'find') return `<input class="mono wide" data-k="scope" value="${e(n.scope || '')}" placeholder="Agents.All[0]" spellcheck="false"><div class="lv" data-lv="runs"></div>`;
    if (n.type === 'call') {
      const finds = doc.kids(n.parentId, 'find'), procs = Object.values(doc.nodes).filter(p => p.type === 'process' && p.id !== n.parentId);
      const owner = finds.map(f => `<option value="${f.id}" ${n.owner === f.id ? 'selected' : ''}>${e(f.name)}</option>`).join('');
      return `<div class="pair"><select data-k="owner"><option value="">—</option>${owner}</select><svg viewBox="0 0 24 24"><path d="M4 12h13M13 7l5 5-5 5"/></svg><select data-k="callProcessId"><option value="">—</option>${procs.map(p => `<option value="${p.id}" ${n.callProcessId === p.id ? 'selected' : ''}>${e((doc.nodes[p.parentId] && doc.nodes[p.parentId].type === 'agent' ? doc.nodes[p.parentId].name + ' · ' : '') + p.name)}</option>`).join('')}</select></div><div class="lv" data-lv="runs"></div>`;
    }
    if (n.type === 'customChart') {
      const ys = n.yAxisItems || [], vars = doc.globals();
      return `<div class="chips">${ys.map((y, i) => `<span class="chip">${e(nm(y.referenceId))}${y.referenceField ? `<i>${e(y.referenceField)}</i>` : ''}<button data-do="ser-del" data-i="${i}">×</button></span>`).join('')}</div>
        <div class="pair"><select data-k="ser-var">${vars.map(v => `<option value="${v.id}">${e(v.name)}</option>`).join('')}</select><input class="mono" data-k="ser-field" placeholder="key" spellcheck="false"><button class="add" data-do="ser-add">+</button></div>`;
    }
    if (n.type === 'llm') {                                       // the official LLM node's panel, in its order
      const ports = io => doc.kids(n.id, 'variable').filter(v => v.subType === io), M = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], cur2 = n.model || HB.LLM_MODEL;
      const ty = { float: '数字', str: '文字', bool: '是/否', list: '列表' }, rec = HB.fresh(doc, n) ? n.samples.length : 0, stale = !rec && (n.samples || []).length;
      return `<div class="lf"><span>模型</span><select data-k="model">${M.map(m => `<option value="${m}" ${m === cur2 ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
        <div class="lf"><span>输入</span><div class="ports">${ports('I').map(v => `<div class="row" data-port="${v.id}"><input data-pp="name" value="${e(v.name)}" spellcheck="false"><input data-pp="value" class="mono" value="${e(v.value)}" placeholder="公式" spellcheck="false"><button class="ib" data-do="port-del" data-id="${v.id}">×</button></div>`).join('')}<button class="add" data-do="port-add" data-io="I">+ 输入</button></div></div>
        <div class="lf"><span>输出</span><div class="ports">${ports('O').map(v => `<div class="row out" data-port="${v.id}"><select data-pp="valueType">${Object.entries(ty).map(([k, l]) => `<option value="${k}" ${(v.valueType || 'float') === k ? 'selected' : ''}>${l}</option>`).join('')}</select><input data-pp="name" value="${e(v.name)}" spellcheck="false"><button class="ib" data-do="port-del" data-id="${v.id}">×</button></div>`).join('')}<button class="add" data-do="port-add" data-io="O">+ 输出</button></div></div>
        <div class="lf"><span>系统提示词</span><textarea class="pr" data-k="systemPrompt" rows="3" spellcheck="false" placeholder="它扮演谁、在乎什么、回答的单位">${e(n.systemPrompt || '')}</textarea></div>
        <div class="lf"><span>用户提示词</span><textarea class="pr" data-k="userPrompt" rows="4" spellcheck="false" placeholder="这一期的情况，用 {{输入名}} 放进输入的值，最后说要它决定什么">${e(n.userPrompt || '')}</textarea></div>
        <p class="soft rec">${rec ? `已记录 ${rec} 条真实回答；检查时按最接近的输入重放，不花钱` : stale ? '改过之后之前的回答作废了，下次运行会重新调用' : '还没有真实回答；运行时会调用大模型'}</p><div class="lv" data-lv="runs"></div>`;
    }
    if (n.type === 'startEvent' || n.type === 'endEvent') return '';
    return '';
  }
  /* values at the tick on screen */
  function live() {
    const n = cur && doc.nodes[cur.id]; if (!n || !box) return; const tk = t();
    box.querySelectorAll('[data-lv]').forEach(d => {
      const k = d.dataset.lv;
      if (!R || tk == null) { d.innerHTML = ''; return; }
      if (k === 'var') { const i = R.names.indexOf(n.name); d.innerHTML = i >= 0 ? `<span class="tk">${tk}</span><code>${e(fmt(R.trace[tk][i]))}</code>` : ''; }
      else if (k === 'runs') {                                    // inside a population, every instance runs its process each tick
        const pr = doc.nodes[n.parentId], ag = pr && doc.nodes[pr.parentId] && doc.nodes[pr.parentId].type === 'agent' ? doc.nodes[pr.parentId] : null, of = R.ticks * (ag ? Math.max(1, +ag.initNumber || 1) : 1), c = R.count[n.id] || 0;
        d.innerHTML = `<div class="meter"><i style="width:${Math.min(100, c / Math.max(1, of) * 100)}%"></i></div><span class="tk">${c.toLocaleString('en-US')} / ${of.toLocaleString('en-US')}</span>`; }
      else if (k === 'agent') { const pi = R.pops ? R.pops.findIndex(p => p.id === n.id) : -1; if (pi < 0) { d.innerHTML = ''; return; }
        const P = R.pops[pi], rows = R.ptrace ? R.ptrace[tk][pi] : R.popFinal[pi].map(x => P.props.map(k2 => x[k2]));
        d.innerHTML = `<span class="tk">${R.ptrace ? tk : R.ticks}</span><div class="tbl"><table><tr><th>#</th>${P.props.map(p => `<th>${e(p)}</th>`).join('')}</tr>${rows.slice(0, 40).map((r, i) => `<tr><td>${i}</td>${r.map(v => `<td>${e(typeof v === 'number' ? +v.toPrecision(5) : fmt(v))}</td>`).join('')}</tr>`).join('')}</table></div>`; }
    });
  }
  function say(text, bad) { const m = box.querySelector('.msg'); if (!m) return; m.textContent = text || ''; m.hidden = !text; m.classList.toggle('bad', !!bad); clearTimeout(errT); if (!bad && text) errT = setTimeout(() => { m.hidden = true; }, 1600); }

  /* ── edits ── */
  function commit(k, val, input) {
    if (!cur) return; const n = doc.nodes[cur.id]; if (!n) return;
    const where = n.parentId && doc.nodes[n.parentId] ? doc.nodes[n.parentId].name : '';
    if (k === 'name') {
      const v = val.trim(); if (!v || v === n.name) return;
      if (n.type === 'variable' && !/^[A-Za-z_]\w*$/.test(v)) return say('变量名只能用字母、数字和 _', true);
      Agent.edited(`renamed ${n.type} ${n.name} to ${v}${n.type === 'variable' ? ' (formulas that used the old name were not changed)' : ''}`); doc.set(n.id, { name: v }); return;
    }
    if (k === 'value') { let x; try { x = Formula.literal(val); } catch (er) { return say(er.zh || er.message, true); }
      const kind = x && typeof x === 'object' ? (Array.isArray(x) ? 'list' : 'dict') : 'value';
      doc.set(n.id, kind === 'dict' ? { valueType: kind, dictValue: Formula.py(x) } : { valueType: kind, value: Formula.py(x) }); Agent.edited(`set the starting value of ${n.name} to ${Formula.py(x)}`); return; }
    if (k === 'formulas') {
      const rows = [...box.querySelectorAll('.fx textarea')], lines = rows.map(r => r.value.replace(/\s*\n\s*/g, ' ').trim());
      rows.forEach(r => r.classList.remove('bad'));
      for (let i = 0; i < lines.length; i++) { if (!lines[i]) continue; const er = Formula.check(lines[i], 'stmt'); if (er) { rows[i].classList.add('bad'); return say(`${i + 1}  ${er.zh}`, true); } }
      say(''); const was = HB.byK(n.formulas).map(f => f.formula); lines.splice(0, lines.length, ...lines.filter(Boolean));
      if (was.join('\n') === lines.join('\n')) return;
      doc.set(n.id, { formulas: lines.map(f => ({ k: HB.kKey(), formula: f })) }); Agent.edited(`rewrote the formulas of ${where} / ${n.name}: ${lines.join(' ; ')}`); return;
    }
    if (k === 'initNumber') { const v = Math.max(0, Math.min(20000, Math.round(+val || 0))); doc.set(n.id, { initNumber: v }); Agent.edited(`set the population of ${n.name} to ${v}`); return; }
    if (k === 'cycles') { const st = doc.kids(n.id, 'startEvent')[0]; if (st) { doc.set(st.id, { cycles: String(Math.max(1, +val | 0)), isLimited: true, subType: 'timer' }); Agent.edited(`process ${n.name} now runs only in the first ${val} ticks`); } return; }
    if (k === 'condition' || k === 'scope') { if (val.trim()) { const er = Formula.check(val, 'expr'); if (er) return say(er.zh, true); }
      doc.set(n.id, { [k]: val.trim() }); Agent.edited(k === 'scope' ? `set the scope of find ${n.name} to ${val}` : `set the branch condition ${nm(n.graph.source.cell)} → ${nm(n.graph.target.cell)} to ${val || '(default)'}`); return; }
    if (k === 'model' || k === 'systemPrompt' || k === 'userPrompt') { if ((n[k] || '') === val) return; doc.set(n.id, { [k]: val });
      Agent.edited(k === 'model' ? `set the model of LLM step ${n.name} to ${val}` : `rewrote the ${k === 'model' ? '' : k === 'systemPrompt' ? 'system' : 'user'} prompt of LLM step ${where} / ${n.name}: ${val.replace(/s+/g, ' ').slice(0, 300)}`); return; }
    if (k === 'owner' || k === 'callProcessId') { doc.set(n.id, { [k]: val }); Agent.edited(`call ${n.name} now ${k === 'owner' ? 'acts on what ' + nm(val) + ' found' : 'runs process ' + nm(val)}`); return; }
  }
  function remove() {
    const n = cur && doc.nodes[cur.id]; if (!n) return;
    if (n.type === 'startEvent') return say('流程需要开始事件', true);
    Agent.edited(n.type === 'successor' ? `removed the arrow ${nm(n.graph.source.cell)} → ${nm(n.graph.target.cell)}` : `deleted ${n.type} ${n.name}`);
    doc.del(n.id); Canvas.select(null);
  }
  function bind() {
    box.addEventListener('change', ev => {
      const i = ev.target, k = i.dataset.k; if (k && !k.startsWith('ser-') && k !== 'formulas') commit(k, i.value, i);
      if (i.dataset.ek) { const s = doc.nodes[i.closest('[data-edge]').dataset.edge]; if (!s) return; if (i.value.trim()) { const er = Formula.check(i.value, 'expr'); if (er) return say(er.zh, true); } doc.set(s.id, { condition: i.value.trim() }); Agent.edited(`set the branch condition to ${nm(s.graph.target.cell)} to ${i.value || '(default)'}`); }
      if (i.dataset.pp) {                                          // an LLM step's port
        const p = doc.nodes[i.closest('[data-port]').dataset.port]; if (!p) return; const k = i.dataset.pp, v = i.value.trim();
        if (k === 'name' && !/^[A-Za-z_]w*$/.test(v)) return say('名字只能用字母、数字和 _', true);
        if (k === 'value') { const er = Formula.check(v || '0', 'expr'); if (er) return say(er.zh, true); }
        doc.set(p.id, { [k]: v }); Agent.edited(`LLM step ${nm(cur.id)}: ${p.subType === 'I' ? 'input' : 'output'} ${p.name} ${k === 'name' ? 'renamed to ' + v : k === 'value' ? 'now = ' + v : 'is now ' + v}`); return;
      }
      if (i.dataset.pk) {
        const p = doc.nodes[i.closest('[data-prop]').dataset.prop]; if (!p) return;
        if (i.dataset.pk === 'name') { if (!/^[A-Za-z_]\w*$/.test(i.value)) return say('属性名只能用字母、数字和 _', true); Agent.edited(`renamed property ${p.name} to ${i.value} in ${cur && nm(cur.id)}`); doc.set(p.id, { name: i.value }); }
        else { let x; try { x = Formula.literal(i.value); } catch (er) { return say(er.zh || er.message, true); } doc.set(p.id, { value: Formula.py(x), valueType: typeof x === 'object' && x ? (Array.isArray(x) ? 'list' : 'dict') : 'value' }); Agent.edited(`set the default ${p.name} of ${nm(cur.id)} to ${Formula.py(x)}`); }
      }
    });
    const grow = ta => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    box.addEventListener('input', ev => { const i = ev.target; if (i.closest('.fx')) { grow(i); clearTimeout(box._ft); box._ft = setTimeout(() => commit('formulas', '', i), 700); return; } if (i.dataset.k === 'formulas') { const g = box.querySelector('.gut'); const n = Math.max(1, i.value.split('\n').length); g.innerHTML = Array.from({ length: n }, (_, j) => `<li>${j + 1}</li>`).join(''); i.rows = Math.max(3, n + 1); clearTimeout(i._t); i._t = setTimeout(() => commit('formulas', i.value, i), 700); } });
    box.addEventListener('keydown', ev => { const i = ev.target;
      if (i.closest('.fx')) {
        const li = i.closest('li');
        if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); const at2 = i.selectionStart, rest = i.value.slice(at2); i.value = i.value.slice(0, at2); grow(i); const nl = document.createElement('li'); nl.innerHTML = '<textarea rows="1" spellcheck="false"></textarea>'; li.after(nl); const ta = nl.firstChild; ta.value = rest; grow(ta); ta.focus(); ta.setSelectionRange(0, 0); return; }
        if (ev.key === 'Backspace' && !i.value && li.parentNode.children.length > 1) { ev.preventDefault(); const prev = li.previousElementSibling || li.nextElementSibling; li.remove(); const ta = prev.firstChild; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); commit('formulas', '', ta); return; }
        if ((ev.key === 'ArrowUp' && i.selectionStart === 0) || (ev.key === 'ArrowDown' && i.selectionEnd === i.value.length)) { const o = ev.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling; if (o) { ev.preventDefault(); o.firstChild.focus(); } return; }
        return;
      } if (ev.key === 'Enter' && i.tagName === 'INPUT') { i.blur(); } if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && i.tagName === 'TEXTAREA') { ev.preventDefault(); commit(i.dataset.k, i.value, i); } if (ev.key === 'Escape') { i.blur(); } });
    box.addEventListener('focusout', ev => { const i = ev.target; if (i.closest('.fx')) { if (!box.contains(ev.relatedTarget) || !ev.relatedTarget.closest('.fx')) commit('formulas', '', i); return; } if (i.tagName === 'TEXTAREA' && i.dataset.k) commit(i.dataset.k, i.value, i); });
    box.addEventListener('paste', ev => { const i = ev.target; if (!i.closest('.fx')) return; const txt = (ev.clipboardData || {}).getData ? ev.clipboardData.getData('text') : ''; if (!txt.includes('\n')) return; ev.preventDefault();
      const parts = txt.split(/\r?\n/).map(x => x.trim()).filter(Boolean), li = i.closest('li'); i.value = (i.value.slice(0, i.selectionStart) + parts.shift() + i.value.slice(i.selectionEnd)); grow(i);
      let last = li; parts.forEach(p2 => { const nl = document.createElement('li'); nl.innerHTML = '<textarea rows="1" spellcheck="false"></textarea>'; nl.firstChild.value = p2; last.after(nl); grow(nl.firstChild); last = nl; }); commit('formulas', '', i); });
    box.addEventListener('click', ev => {
      const b = ev.target.closest('[data-do]'); if (!b) return; const n = cur && doc.nodes[cur.id]; const d = b.dataset.do;
      if (d === 'close') return Canvas.select(null);
      if (d === 'del') return remove();
      if (d === 'trig') { if (ev.target.tagName === 'INPUT') return; const st = doc.kids(n.id, 'startEvent')[0]; if (!st) return; const v = b.dataset.v;
        doc.set(st.id, v === 'call' ? { subType: undefined, isLimited: undefined } : v === 'n' ? { subType: 'timer', isLimited: true, cycles: String(+(box.querySelector('[data-k=cycles]') || {}).value || 10) } : { subType: 'timer', isLimited: false });
        Agent.edited(`process ${n.name} now starts ${v === 'call' ? 'only when called' : v === 'n' ? 'in the first ticks only' : 'every tick'}`); return; }
      if (d === 'prop-add') { const names = doc.kids(n.id, 'variable').map(v => v.name); let i = 1; while (names.includes('prop' + i)) i++;
        doc.add('variable', { name: 'prop' + i, value: '0', valueType: 'value', graph: { position: { x: names.length % 3 * 130, y: Math.floor(names.length / 3) * 90 } } }, n.id); Agent.edited(`added property prop${i} = 0 to ${n.name}`); return; }
      if (d === 'port-add') { const io = b.dataset.io, names = doc.kids(n.id, 'variable').map(v => v.name); const base = io === 'I' ? 'input' : 'output'; let i = 1; while (names.includes(base + i)) i++;
        doc.add('variable', io === 'I' ? { name: base + i, subType: 'I', valueType: 'any', value: '0' } : { name: base + i, subType: 'O', valueType: 'float' }, n.id); Agent.edited(`added ${io === 'I' ? 'input' : 'output'} ${base}${i} to LLM step ${n.name}`); return; }
      if (d === 'port-del') { const p = doc.nodes[b.dataset.id]; if (!p) return; Agent.edited(`removed ${p.subType === 'I' ? 'input' : 'output'} ${p.name} from LLM step ${n.name}`); doc.del(p.id); return; }
      if (d === 'prop-del') { const p = doc.nodes[b.dataset.id]; Agent.edited(`removed property ${p.name} from ${n.name}`); doc.del(p.id); return; }
      if (d === 'ser-add') { const v = box.querySelector('[data-k=ser-var]').value, f = box.querySelector('[data-k=ser-field]').value.trim(); if (!v) return;
        doc.set(n.id, { yAxisItems: (n.yAxisItems || []).concat([{ k: HB.kKey(), method: 'latest', referenceId: v, referenceField: f }]) }); Agent.edited(`chart ${n.name} now also plots ${nm(v)}${f ? `['${f}']` : ''}`); return; }
      if (d === 'ser-del') { const ys = (n.yAxisItems || []).slice(); ys.splice(+b.dataset.i, 1); doc.set(n.id, { yAxisItems: ys }); return; }
    });
  }
  return { mount, show, refresh, remove, get cur() { return cur; } };
})();
