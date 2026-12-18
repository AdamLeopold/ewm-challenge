'use strict';
/* The model's tree, as HoloBit's left panel shows it: the scenario and everything in it, in document order.
   A click selects the node on the canvas (opening the agent it lives in); a double-click on an agent opens its
   canvas. It follows the document as the agent or the person edits it. */
const Tree = (() => {
  let host, box, list, q = '', d = null, off = null, t = 0;
  const shut = new Set();                       // collapsed containers
  const seen = new Set();                       // containers already given their default state
  const e = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ICON = {
    scenario: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    variable: '<path d="M12 3.5l7.4 4.25v8.5L12 20.5l-7.4-4.25v-8.5z"/>', agent: '<circle cx="12" cy="9" r="3.2"/><path d="M6 19c1.2-4 10.8-4 12 0"/>',
    process: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M7.5 10h9M7.5 14h6"/>', compute: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9.5h4M10 7.5v4M13 16l3-3M8 16h4"/>',
    gateway: '<path d="M12 3l9 9-9 9-9-9z"/>', find: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l5 5"/>', call: '<rect x="3" y="7" width="18" height="10" rx="2.5"/><path d="M7 12h6M11 9.5l2.5 2.5-2.5 2.5"/>',
    startEvent: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5v5l3 2"/>', endEvent: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>',
    customChart: '<path d="M4 19.5h16M6 16l4-5 3.5 3L19 7"/>',
  };
  const NAME = { startEvent: '开始', endEvent: '结束', compute: '计算', gateway: '条件', find: '查找', call: '调用', customChart: '图表' };
  const LS = { get(k, v) { try { const x = localStorage.getItem('hb2.' + k); return x == null ? v : x; } catch (err) { return v; } }, set(k, v) { try { localStorage.setItem('hb2.' + k, v); } catch (err) { /* private window */ } } };

  function mount(stage) {
    host = stage;
    box = document.createElement('aside'); box.className = 'tree';
    box.innerHTML = `<div class="tr-h"><b>结构</b><button class="tr-x" aria-label="收起结构树" title="收起"><svg viewBox="0 0 24 24"><path d="M14.5 6l-6 6 6 6"/></svg></button></div>
      <label class="tr-q"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l5 5"/></svg><input placeholder="搜索" spellcheck="false" aria-label="搜索节点"></label>
      <div class="tr-l" role="tree"></div>`;
    const tog = document.createElement('button'); tog.className = 'tr-tog'; tog.title = '结构树'; tog.setAttribute('aria-label', '打开结构树');
    tog.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 6h4M5 12h4M5 18h4M12 6h7M14 12h5M14 18h5M9 6v12"/></svg>';
    stage.appendChild(box); stage.appendChild(tog); list = box.querySelector('.tr-l');
    const set = on => { stage.classList.toggle('tree-on', on); LS.set('tree', on ? '1' : '0'); if (on) paint(); };
    tog.onclick = () => set(true); box.querySelector('.tr-x').onclick = () => set(false);
    set(LS.get('tree', innerWidth > 1100 ? '1' : '0') === '1');
    box.querySelector('.tr-q input').oninput = ev => { q = ev.target.value.trim().toLowerCase(); paint(); };
    list.addEventListener('click', ev => {
      const tw = ev.target.closest('.tw'); const r = ev.target.closest('[data-id]'); if (!r) return;
      if (tw) { const id = r.dataset.id; shut.has(id) ? shut.delete(id) : shut.add(id); paint(); return; }
      go(r.dataset.id);
    });
    list.addEventListener('dblclick', ev => { const r = ev.target.closest('[data-id]'); if (!r) return; const n = d.nodes[r.dataset.id]; if (n && n.type === 'agent') { Canvas.root = n.id; Canvas.render(); Canvas.fit(true); paint(); } });
    stage.addEventListener('pointerup', () => setTimeout(paint, 0));
  }
  /* select a node wherever it is: its canvas is the nearest agent above it */
  function go(id) {
    const n = d.nodes[id]; if (!n) return;
    if (n.type === 'scenario') { Canvas.root = d.scenario.id; Canvas.select(null); Canvas.render(); Canvas.fit(true); paint(); return; }
    let p = d.nodes[n.parentId], root = d.scenario.id; while (p && p.type !== 'scenario') { if (p.type === 'agent') { root = p.id; break; } p = d.nodes[p.parentId]; }
    if (Canvas.root !== root) { Canvas.root = root; Canvas.render(); }
    Canvas.select(id); paint();
  }
  function attach(doc) { if (off) off(); d = doc; shut.clear(); seen.clear(); off = d.on(() => { clearTimeout(t); t = setTimeout(paint, 60); }); paint(); }
  const label = n => n.name || NAME[n.type] || n.type;
  function rows(n, depth, out) {
    const kids = d.kids(n.id).filter(c => c.type !== 'successor');
    if (kids.length && !seen.has(n.id)) { seen.add(n.id); if (n.type === 'process') shut.add(n.id); }
    const match = !q || label(n).toLowerCase().includes(q);
    const sub = []; if (q || !shut.has(n.id)) kids.forEach(c => rows(c, depth + 1, sub));
    if (!match && !sub.length) return;
    const sel = Canvas.sel && Canvas.sel.id === n.id, open = n.type === 'agent' && Canvas.root === n.id;
    out.push(`<div class="tr-r t-${n.type}${sel ? ' on' : ''}${open ? ' open' : ''}" data-id="${n.id}" role="treeitem" style="--d:${depth}">${kids.length ? `<button class="tw${!q && shut.has(n.id) ? '' : ' x'}" aria-label="展开"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>` : '<i class="tw0"></i>'}<svg class="ic" viewBox="0 0 24 24">${ICON[n.type] || ICON.variable}</svg><span>${e(label(n))}</span>${n.type === 'agent' && n.initNumber ? `<em>×${e(n.initNumber)}</em>` : ''}</div>`);
    out.push(...sub);
  }
  function paint() {
    if (!d || !host || !host.classList.contains('tree-on')) return;
    const out = []; if (d.scenario) rows(d.scenario, 0, out);
    list.innerHTML = out.join('') || '<div class="tr-0">没有找到</div>';
  }
  return { mount, attach, refresh: paint };
})();
