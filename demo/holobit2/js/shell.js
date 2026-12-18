'use strict';
/* The app around the editor, laid out the way HoloBit is: a home page, a workspace of files and folders, and the
   editor, where a file's scenarios are tabs. Everything is kept in this browser (Store); the editor saves itself.
   Routes: #/ home · #/files (recent) · #/space · #/folder/<id> · #/samples · #/trash · #/m/<file>?s=<scenario>.
   The development hooks #demo and #open=… still open the editor directly, without a file. */
const Shell = (() => {
  const V = { home: $('#home'), files: $('#files'), editor: $('#editor') };
  let cur = null, si = 0, saveT = 0, savedAt = 0, lastView = '#/files', samples = null;
  const LS = { get(k, d) { try { const v = localStorage.getItem('hb2.' + k); return v == null ? d : v; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('hb2.' + k, v); } catch (e) { /* private window */ } } };

  /* ── helpers ── */
  const ago = t => { const s = (Date.now() - t) / 1000; if (s < 60) return '刚刚'; if (s < 3600) return `${Math.floor(s / 60)} 分钟前`; if (s < 86400) return `${Math.floor(s / 3600)} 小时前`; if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`; const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  const scName = nodes => { const r = nodes && nodes.root, s = r && r.children && nodes[r.children[0]]; return (s && s.name) || 'Scenario1'; };
  const count = nodes => Object.values(nodes || {}).filter(n => n.type !== 'root' && n.type !== 'scenario' && n.type !== 'successor').length;
  const clone = o => JSON.parse(JSON.stringify(o));
  const ICON = {
    mic: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
    logo: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="#5BC426" d="M3 3h4v18H3zM17 3h4v18h-4zM10 8h4v3h-4zM10 13h4v3h-4z"/></svg>',
    recent: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/></svg>',
    space: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>',
    samples: '<svg viewBox="0 0 24 24"><path d="M5 20V9l7-5 7 5v11z"/><path d="M9.5 20v-6h5v6"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M3.5 7.5V18a1.5 1.5 0 0 0 1.5 1.5h14a1.5 1.5 0 0 0 1.5-1.5V9a1.5 1.5 0 0 0-1.5-1.5h-7L10 5H5a1.5 1.5 0 0 0-1.5 1.5z"/></svg>',
    grid: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>',
    list: '<svg viewBox="0 0 24 24"><path d="M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01"/></svg>',
    more: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18" cy="12" r="1.4" fill="currentColor"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l5 5"/></svg>',
  };

  /* ── dialog and menu ── */
  function dialog({ title, text = '', input = null, ok = '确定', danger = false, choices = null }) {
    const el = $('#dlg');
    el.innerHTML = `<form class="dlg-box" method="dialog"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}
      ${input != null ? `<input class="dlg-in" value="${esc(input)}" maxlength="80" spellcheck="false">` : ''}
      ${choices ? `<div class="dlg-ch">${choices.map((c, i) => `<label><input type="radio" name="ch" value="${i}" ${c.on ? 'checked' : ''}><span>${c.icon || ''}${esc(c.label)}</span></label>`).join('')}</div>` : ''}
      <div class="dlg-a"><button type="button" class="dlg-no">取消</button><button type="submit" class="dlg-ok${danger ? ' danger' : ''}">${esc(ok)}</button></div></form>`;
    el.hidden = false; requestAnimationFrame(() => el.classList.add('in'));
    const inp = el.querySelector('.dlg-in'); if (inp) { inp.focus(); inp.select(); } else el.querySelector('.dlg-ok').focus();
    return new Promise(done => {
      const close = v => { el.classList.remove('in'); setTimeout(() => { el.hidden = true; el.innerHTML = ''; }, 160); document.removeEventListener('keydown', key); done(v); };
      const key = e => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', key);
      el.querySelector('.dlg-no').onclick = () => close(null);
      el.onclick = e => { if (e.target === el) close(null); };
      el.querySelector('form').onsubmit = e => { e.preventDefault();
        if (inp) { const v = inp.value.trim(); if (!v) { inp.focus(); return; } close(v); }
        else if (choices) { const c = el.querySelector('input[name=ch]:checked'); close(c ? +c.value : null); }
        else close(true); };
    });
  }
  function menu(x, y, items) {
    const el = $('#menu');
    el.innerHTML = items.map((it, i) => it === '-' ? '<i></i>' : `<button data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.off ? 'disabled' : ''}>${esc(it.label)}</button>`).join('');
    el.hidden = false; const r = el.getBoundingClientRect();
    el.style.left = Math.min(x, innerWidth - r.width - 8) + 'px'; el.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
    const close = () => { el.hidden = true; document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key); };
    const away = e => { if (!el.contains(e.target)) close(); };
    const key = e => { if (e.key === 'Escape') close(); };
    setTimeout(() => { document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', key); });
    el.onclick = e => { const b = e.target.closest('button[data-i]'); if (!b) return; close(); items[+b.dataset.i].run(); };
  }
  function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; el.classList.remove('in'); void el.offsetWidth; el.classList.add('in'); clearTimeout(toast.t); toast.t = setTimeout(() => { el.classList.remove('in'); setTimeout(() => { el.hidden = true; }, 300); }, 2600); }

  /* ── files ── */
  async function nextName(base = '未命名') { const fs = await Store.files(); let n = 1; const re = new RegExp(`^${base}(\\d+)$`); fs.forEach(f => { const m = f.name.match(re); if (m) n = Math.max(n, +m[1] + 1); }); return base + n; }
  async function create({ name, nodes, folder = null } = {}) {
    const now = Date.now(), sc = { id: Store.uid(), doc: nodes ? clone(nodes) : new HB.Doc().toJSON() };
    const f = { id: Store.uid(), name: name || await nextName(), folder, created: now, updated: now, trashed: false, active: sc.id, thumb: '', scenarios: [sc] };
    await Store.putFile(f); return f;
  }
  const parseModel = json => { const nodes = json && json.data && json.data.root ? json.data : json; if (!nodes || !nodes.root || !nodes.root.children || !nodes[nodes.root.children[0]]) throw new Error('不是 HoloBit 模型文件'); return nodes; };
  async function importFiles(list, folder = null) {
    let last = null;
    for (const file of list) {
      try { last = await create({ name: file.name.replace(/\.json$/i, ''), nodes: parseModel(JSON.parse(await file.text())), folder }); }
      catch (e) { toast(`打不开 ${file.name}：${e.message}`); }
    }
    return last;
  }
  function download(f) {
    const sc = f.scenarios.find(s => s.id === f.active) || f.scenarios[0];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(sc.doc, null, 1)], { type: 'application/json' }));
    a.download = `${f.name}${f.scenarios.length > 1 ? ' - ' + scName(sc.doc) : ''}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  /* the active scenario's run, one row per tick (and a second file with every instance when the model has populations) */
  function downloadCSV(f) {
    const sc = f.scenarios.find(s => s.id === f.active) || f.scenarios[0], d = new HB.Doc(clone(sc.doc));
    if (!d.processes().length && !d.kids(d.scenario.id, 'agent').length) { toast('这个模型还没有流程，没有运行数据'); return; }
    let R; try { R = HB.run(d); } catch (e) { toast(`模型跑不起来（第 ${e.tick} 步）：${e.message}`); return; }
    const base = `${f.name}${f.scenarios.length > 1 ? ' - ' + scName(sc.doc) : ''}`, c = HB.csv(d, R);
    saveText(c.ticks, `${base} - 运行数据.csv`, 'text/csv');
    if (c.people) setTimeout(() => saveText(c.people, `${base} - 个体数据.csv`, 'text/csv'), 400);
  }
  function saveText(text, name, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
    a.download = name.replace(/[\\/:*?"<>|]/g, '_'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function loadSamples() {
    if (samples) return samples;
    const get = u => fetch(u).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
    const official = [{ file: 'samples/amm-arbitrage-demo.json', title: 'AMM Arbitrage Demo', text: '官方 HoloBit 文件：x·y = k 资金池，套利者把池价拉回市场价，手续费从 0.3% 调到 1% 再跑一次。' },
      { file: 'samples/onchain-native-agents-amm.json', title: 'Onchain Native Agents · AMM Settlement', text: '官方 HoloBit 文件：三个链上原生 Agent 各自记账，在同一个 AMM 上成交结算。' }];
    let spoken = [];
    try { spoken = (await get('bench/scenarios.json')).map(s => ({ file: `scenarios/${s.id}.json`, title: s.title, text: (s.fragments || []).join(''), id: s.id })); } catch (e) { /* no bench */ }
    samples = { official, spoken }; return samples;
  }

  /* ── saving the open file ── */
  function thumb() {
    try {
      const svg = $('#stage .cv-svg'), w = svg && svg.querySelector('.cv-world'); if (!w || !w.childElementCount || (Canvas.root && Canvas.root !== doc.scenario.id)) return cur.thumb || '';
      const bb = w.getBBox(); if (!bb.width || !bb.height) return cur.thumb || '';
      const c = svg.cloneNode(true); c.querySelector('.cv-world').removeAttribute('transform'); c.querySelector('.cv-bg') && c.querySelector('.cv-bg').remove();
      const pad = Math.max(bb.width, bb.height) * 0.06;
      c.setAttribute('viewBox', `${bb.x - pad} ${bb.y - pad} ${bb.width + pad * 2} ${bb.height + pad * 2}`); c.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      c.removeAttribute('style'); c.setAttribute('class', 'th-svg');
      return c.outerHTML.length < 600000 ? c.outerHTML : (cur.thumb || '');
    } catch (e) { return cur.thumb || ''; }
  }
  function snapshot() {
    return { id: cur.scenarios[si].id, doc: clone(doc.toJSON()),
      chat: { messages: clone(Agent.messages), said: Agent.said, structure: Agent.structure, log: log().innerHTML, cost: { inp: cost.inp, out: cost.out, cr: cost.cr, cw: cost.cw } } };
  }
  function dirty() { if (!cur) return; clearTimeout(saveT); saveT = setTimeout(save, 700); paintSaved('保存中…'); }
  async function save() {
    clearTimeout(saveT); if (!cur) return;
    cur.scenarios[si] = snapshot(); cur.active = cur.scenarios[si].id; cur.updated = Date.now(); cur.thumb = thumb();
    try { await Store.putFile(cur); savedAt = Date.now(); paintSaved('已保存'); } catch (e) { paintSaved('没能保存'); toast(`没能保存：${e.message}`); }
  }
  function paintSaved(t) { const el = $('#saved'); if (el) el.textContent = cur ? t : '未保存的草稿'; }
  /* the agent's turn in flight finishes on the model it started on, before the editor shows another one */
  async function idle() {
    if (!Agent.busy) return;
    Agent.stop(); toast('等 Agent 做完这一步…');
    const t0 = Date.now(); while (Agent.busy && Date.now() - t0 < 120000) await new Promise(r => setTimeout(r, 250));
  }
  async function leave() {
    if (!cur) return;
    try { Voice.stop(); } catch (e) { /* not started */ }
    $('#mic').classList.remove('on'); await idle(); await save(); cur = null;
  }
  function restoreChat(chat) {
    Agent.restore(chat); log().innerHTML = chat.log || '';
    log().querySelectorAll('button').forEach(b => { b.disabled = true; });
    log().querySelectorAll('.it.propose:not(.done), .it.ask:not(.done), .it.struct:not(.done)').forEach(x => x.classList.add('done', 'old'));
    Object.assign(cost, chat.cost || {}, { cur: null }); const usd = (cost.inp * 2 + cost.out * 10 + cost.cr * 0.1 + cost.cw * 2.5) / 1e6; $('#cost').textContent = usd ? `$${usd.toFixed(3)}` : '';
    log().scrollTop = log().scrollHeight;
  }
  function loadScenario() {
    const sc = cur.scenarios[si]; setMode('live');
    load(new HB.Doc(clone(sc.doc)));
    if (sc.chat && (sc.chat.messages || []).length + (sc.chat.log || '').length) restoreChat(sc.chat);
    else if (count(sc.doc)) Agent.edited(`opened a model file. The model now is:\n${describe(doc)}`);
    Agent.resume(); UI.state('idle'); paintEditor(); paintSaved('已保存');
    requestAnimationFrame(() => Canvas.fit(false));
    const want = `#/m/${cur.id}?s=${sc.id}`; if (location.hash !== want) history.replaceState(null, '', want);
    startPending();
  }
  async function openFile(id, sid) {
    if (cur && cur.id === id && (!sid || cur.scenarios[si].id === sid)) { show('editor'); paintEditor(); return; }
    await leave();
    const f = await Store.file(id); if (!f || f.trashed) { toast('找不到这个模型'); location.hash = '#/files'; return; }
    cur = f; si = Math.max(0, f.scenarios.findIndex(s => s.id === (sid || f.active))); show('editor'); loadScenario();
    if (!f.opened) { f.opened = Date.now(); }
  }
  async function switchTo(i) { if (i === si) return; await idle(); await save(); si = i; loadScenario(); }

  /* ── the editor's header: where the file is, its name, its scenarios ── */
  async function paintEditor() {
    const crumb = $('#crumb'), tabs = $('#tabs');
    if (!cur) { crumb.innerHTML = `<a href="#/files">我的模型</a><i>/</i><span class="draft">草稿（不保存）</span>`; tabs.innerHTML = ''; paintSaved(''); return; }
    const folder = cur.folder ? (await Store.folders()).find(x => x.id === cur.folder) : null;
    crumb.innerHTML = `<a href="#/files">我的模型</a><i>/</i>${folder ? `<a href="#/folder/${folder.id}">${esc(folder.name)}</a><i>/</i>` : ''}<input id="fname" value="${esc(cur.name)}" spellcheck="false" aria-label="文件名" size="${Math.max(4, cur.name.length + 1)}">`;
    const inp = $('#fname');
    inp.oninput = () => { inp.size = Math.max(4, inp.value.length + 1); };
    inp.onkeydown = e => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = cur.name; inp.blur(); } };
    inp.onchange = () => { const v = inp.value.trim(); if (v) { cur.name = v; document.title = `${v} · HoloBit 2.0`; dirty(); } else inp.value = cur.name; };
    document.title = `${cur.name} · HoloBit 2.0`;
    tabs.innerHTML = cur.scenarios.map((s, i) => `<div class="tab${i === si ? ' on' : ''}" data-i="${i}"><button class="tn">${esc(i === si ? doc.scenario.name : scName(s.doc))}</button><button class="tm" aria-label="场景菜单">${ICON.more}</button></div>`).join('') + `<button class="tadd" title="新建场景" aria-label="新建场景">+</button>`;
  }
  async function scenarioMenu(i, x, y) {
    menu(x, y, [
      { label: '重命名', run: async () => { const old = i === si ? doc.scenario.name : scName(cur.scenarios[i].doc); const v = await dialog({ title: '重命名场景', input: old, ok: '保存' }); if (!v) return;
        if (i === si) { doc.set(doc.scenario.id, { name: v }); Agent.edited(`renamed the scenario to ${v}`); } else { const d = cur.scenarios[i].doc; d[d.root.children[0]].name = v; } paintEditor(); dirty(); } },
      { label: '复制', run: async () => { await save(); const s = cur.scenarios[i], d = clone(s.doc); d[d.root.children[0]].name = scName(d) + ' 副本'; cur.scenarios.splice(i + 1, 0, { id: Store.uid(), doc: d }); await switchTo(i + 1); } },
      '-',
      { label: '删除', danger: true, off: cur.scenarios.length < 2, run: async () => { if (!await dialog({ title: '删除场景', text: `删除“${scName(cur.scenarios[i].doc)}”和它的对话？之后不能恢复。`, ok: '删除', danger: true })) return;
        await idle(); if (i === si) { cur.scenarios.splice(i, 1); si = Math.min(i, cur.scenarios.length - 1); await Store.putFile(cur); loadScenario(); } else { if (i < si) si--; cur.scenarios.splice(i, 1); await save(); paintEditor(); } } },
    ]);
  }
  async function addScenario() {
    await idle(); await save(); const d = new HB.Doc(); const names = cur.scenarios.map(s => scName(s.doc)); let n = cur.scenarios.length + 1; while (names.includes('Scenario' + n)) n++;
    d.set(d.scenario.id, { name: 'Scenario' + n }); cur.scenarios.push({ id: Store.uid(), doc: d.toJSON() }); si = cur.scenarios.length - 1; loadScenario();
  }

  /* ── home ── */
  const GIST = {
    'AMM 资金池 · 套利 · 三明治攻击': ['DeFi · 市场微观结构', 'ETH/USDC 资金池里，散户、套利者和夹单机器人同场交易。算清做市的手续费和无常损失，看价差最后被谁赚走。'],
    '传染病 · 超级传播者 · 疫苗': ['流行病 · 网络', '2000 人里有 5% 是每天见 40 个人的超级传播者，中途开始打疫苗：看感染高峰在哪一天、一共多少人得病。'],
    '借贷市场 · 连锁清算': ['DeFi · 系统性风险', '1000 个借款人在类 Aave 的市场里抵押 ETH 借钱。ETH 下跌触发清算，清算又压低价格，看连锁反应能走多远。'],
    '预测市场 · LMSR 做市商': ['信息聚合 · 市场设计', '100 个各有噪声信号的知情者和 200 个噪声交易者在 LMSR 做市商上下注，看价格能不能找到真实概率。'],
    '啤酒游戏 · 牛鞭效应': ['供应链 · 牛鞭效应', '零售、批发、分销、工厂四级，顾客需求只翻了一倍，看越往上游订单是不是波动得越厉害。'],
    '算法稳定币 · 死亡螺旋': ['加密货币 · 挤兑', '一笔大额抛售让 UST 脱锚，持有人越恐慌越抛，LUNA 越印越多：看锚定能不能守住。'],
    '碳排放交易 · 总量递减': ['环境经济 · 排放交易', '100 家企业减排成本各不相同，总配额每年少 5%。比较碳价和自己的减排成本，决定是自己减排还是买配额。'],
    '健康保险 · 逆向选择': ['信息经济 · 逆向选择', '保险公司只能按平均风险定价，低风险的人嫌贵先走，保费跟着上涨：看市场会不会一步步缩小。'],
    '拍卖 · 第一价格与第二价格': ['拍卖理论 · 收入等价', '50 个竞拍人，第一价格和第二价格密封拍卖各拍一次，看两种规则下卖家的收入是不是一样。'],
    '古诺寡头 · 收敛到纳什均衡': ['产业组织 · 博弈', '5 家成本不同的企业，每期向自己的最优反应调整一半产量，看能不能收敛到纳什均衡。'],
    '蛛网模型 · 农产品价格': ['农业经济 · 预期', '300 个农民按去年价格或多年平均来预期、决定种多少，看价格是来回震荡还是慢慢稳定。'],
    '凯恩斯乘数 · 异质边际消费倾向': ['宏观 · 财政政策', '500 个家庭的边际消费倾向各不相同，政府支出永久增加 100，看总产出最后涨了多少。'],
    '广告竞价 · 广义第二价格': ['平台经济 · 机制设计', '30 个广告主按出价乘质量分争 5 个广告位，付广义第二价格，带着每日预算一期期调整出价。'],
    '技术扩散 · Bass 模型': ['市场营销 · 扩散', '2000 个潜在用户，少数人自己尝鲜，更多人看别人用了才跟着用：找出新增用户最多的那一期。'],
    '观点动态 · 有界信任': ['社会动力学 · 极化', '500 人只听和自己观点相近的人，另有 5% 的顽固派：看最后是达成共识还是分成几派。'],
    '电力市场 · 优先序出清': ['能源 · 市场出清', '煤、气、风、光 30 个电厂按报价从低到高调度，最后一台定电价：看一周里电价和排放怎么跟着风光变。'],
    '库存管理 · (s,S) 策略': ['运营管理 · 库存', '20 家门店用 (s, S) 策略订货，到货要 3 天：算持有、订货和缺货的总成本，看这个策略好不好。'],
    '通勤拥堵 · 路线选择': ['交通 · 拥堵收费', '1000 人每天在快但易堵的高速和慢但稳定的旧路之间选，第 30 天高速开始收拥堵费，看车流怎么重新分配。'],
    '谢林隔离 · 街区近似': ['城市经济 · 隔离', '500 户两类居民，街区里同类少于 40% 就搬走：看温和的偏好会不会变成严重的隔离。'],
    '基金挤兑 · 流动性错配与摆动定价': ['金融稳定 · 流动性', '开放式基金 80% 是难卖的资产，赎回越多甩卖越亏；再试摆动定价，看能不能让投资人不再抢着赎回。'],
    '城乡迁移 · 哈里斯–托达罗': ['发展经济学 · 劳动力', '2000 个农民比较进城的期望收入和留在农村，决定走不走；城市新增岗位后，看进城的人和城市失业怎么变。'],
    '外卖平台 · 三边市场 · 抽成': ['平台经济 · 三边市场', '餐馆、骑手和顾客互相吸引，平台把抽成从 15% 提到 25%，看三边各自怎么流失。'] };
  let exTimer = 0;
  async function renderHome() {
    const fs = (await Store.files()).filter(f => !f.trashed).sort((a, b) => b.updated - a.updated).slice(0, 4);
    /* the examples under the box: the cases that passed the blind review (EXAMPLES, js/examples.js), each with a tag and
       what it is about in a sentence or two; three at a time, the next three every 10 s; clicking one puts the full
       description in the box */
    const pool = (typeof EXAMPLES !== 'undefined' ? EXAMPLES : []).filter(e => GIST[e.title]);
    V.home.innerHTML = `<nav class="hm-nav"><a class="hm-logo" href="#/">${ICON.logo}<b>HoloBit</b><span>2.0</span></a><div class="hm-links"><a href="#/files">我的模型</a><a href="#/samples">示例</a></div><a class="hm-open" href="#/files">打开应用</a></nav>
      <section class="hm-hero"><div class="hm-glow" aria-hidden="true"></div><div class="hm-in">
        <p class="hm-kick">TALK OR TYPE · WORLD MODELING</p>
        <h1>说出或写下一个系统，<br>模型就在画布上长出来</h1>
        <p class="hm-sub">打字或者说话都行：Agent 一边读你的描述，一边把它建成 HoloBit 模型；没说清的地方先问你，另一个 Agent 独立复查，你确认之后才运行。</p>
        <form class="hm-ask"><div class="hm-box"><textarea id="hm-text" rows="3" placeholder="直接打字描述你想模拟的系统，比如：做一个银行挤兑的模型，银行有 500 个储户……（Enter 开始，Shift+Enter 换行）" spellcheck="false"></textarea>
          <button type="button" class="hm-mic" aria-label="用语音开始" title="用语音开始">${ICON.mic}</button></div>
          <button type="submit" class="hm-go">开始建模<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></form>
        <div class="hm-ex">${[0, 1, 2].map(i => `<button type="button" style="--i:${i}"></button>`).join('')}</div></div>
        <button type="button" class="hm-down" aria-label="往下看"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v13M6 12l6 6 6-6"/></svg></button>
      </section>
      ${fs.length ? `<section class="hm-sec"><div class="hm-h"><h2>最近的模型</h2><a href="#/files">全部 →</a></div><div class="fs-grid">${fs.map(card).join('')}</div></section>` : ''}
      <section class="hm-sec hm-steps"><div class="hm-h"><h2>一个模型是怎么来的</h2></div><ol>
        <li><b>说</b><span>打字或说话描述系统。每一句都马上变成变量、流程、Agent 群体和公式，画布实时更新。</span></li>
        <li><b>问</b><span>你没说到、前后矛盾或有两种理解的地方，Agent 在旁边弹出问题，等你回答再搭那一部分。</span></li>
        <li><b>查</b><span>说完之后它自查机制和敏感参数，另一个只看你原话和模型的 Agent 再独立复查一遍。</span></li>
        <li><b>跑</b><span>给你一张确认卡：你说的每一点在模型里是什么。你点“没问题”才运行，并说明结果从哪个机制来。</span></li></ol></section>
      <footer class="hm-foot">HoloBit 2.0 原型 · 模型只保存在这台电脑的浏览器里 · 也能打开官方 HoloBit 的 JSON 文件</footer>`;
    const ta = $('#hm-text');
    V.home.querySelector('.hm-ask').onsubmit = e => { e.preventDefault(); start(ta.value.trim()); };
    ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); start(ta.value.trim()); } };
    V.home.querySelector('.hm-mic').onclick = () => start('', true);
    const box = V.home.querySelector('.hm-box'), slots = [...V.home.querySelectorAll('.hm-ex button')], wrap = V.home.querySelector('.hm-ex');
    let at = 0;
    const fill = (b, e) => { b.dataset.t = e.text; b.innerHTML = `<i>${esc(GIST[e.title][0])}</i><b>${esc(e.title)}</b><span>${esc(GIST[e.title][1])}</span><em>填进输入框 →</em>`; };
    slots.forEach((b, i) => { if (pool[i]) fill(b, pool[i]); else b.hidden = true; b.onclick = () => { ta.value = b.dataset.t; ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0; box.classList.remove('fill'); void box.offsetWidth; box.classList.add('fill'); }; });
    /* every 10 s the three cards turn over one after another: out (up, fading, slightly blurred), new content, in from below;
       held while the pointer or focus is on them, or the page is hidden */
    const turn = () => {
      if (!document.body.contains(wrap) || pool.length <= 3) return;
      if (wrap.matches(':hover, :focus-within') || document.hidden || V.home.hidden) return;
      at = (at + 3) % pool.length;
      slots.forEach((b, i) => setTimeout(() => { b.classList.add('out');
        setTimeout(() => { fill(b, pool[(at + i) % pool.length]); b.classList.remove('out'); b.classList.add('pre'); void b.offsetWidth; b.classList.remove('pre'); }, 380); }, i * 110));
    };
    clearInterval(exTimer); exTimer = setInterval(turn, 10000);
    /* the arrow at the foot of the first screen: says there is more below, scrolls one screen, fades once scrolled */
    const down = V.home.querySelector('.hm-down'), hero = V.home.querySelector('.hm-hero');
    down.onclick = () => V.home.scrollTo({ top: hero.offsetTop + hero.offsetHeight - 64, behavior: 'smooth' });
    V.home.onscroll = () => down.classList.toggle('gone', V.home.scrollTop > 40);
    bindCards(V.home, fs);
  }
  let pending = null;                           // what the home page asked for, done once the new file is open
  async function start(text, voice) { const f = await create(); pending = { id: f.id, text, voice }; location.hash = `#/m/${f.id}`; }
  function startPending() {
    if (!pending || !cur || pending.id !== cur.id) return; const p = pending; pending = null;
    if (p.text) { $('#text').value = p.text; sendText(); } else if (p.voice) mic();
  }

  /* ── workspace ── */
  function card(f) {
    const n = f.scenarios.length;
    return `<div class="card" data-id="${f.id}" tabindex="0"><div class="th">${f.thumb || `<div class="cover"><b>${esc(f.name)}</b></div>`}</div>
      <div class="meta"><b title="${esc(f.name)}">${esc(f.name)}</b><span>${ago(f.updated)}${n > 1 ? ` · ${n} 个场景` : ''}</span><button class="more" aria-label="更多">${ICON.more}</button></div></div>`;
  }
  function row(f, folders) {
    const fo = folders.find(x => x.id === f.folder);
    return `<div class="card row" data-id="${f.id}" tabindex="0"><b>${esc(f.name)}</b><span>${fo ? esc(fo.name) : '—'}</span><span>${f.scenarios.length}</span><span>${ago(f.updated)}</span><button class="more" aria-label="更多">${ICON.more}</button></div>`;
  }
  function fileMenu(f, x, y, rerender) {
    if (f.trashed) return menu(x, y, [
      { label: '恢复', run: async () => { f.trashed = false; await Store.putFile(f); toast(`已恢复“${f.name}”`); rerender(); } },
      { label: '永久删除', danger: true, run: async () => { if (!await dialog({ title: '永久删除', text: `“${f.name}”和它所有场景、对话都会删掉，不能恢复。`, ok: '永久删除', danger: true })) return; await Store.delFile(f.id); rerender(); } }]);
    menu(x, y, [
      { label: '打开', run: () => { location.hash = `#/m/${f.id}`; } },
      { label: '在新标签页打开', run: () => window.open(`#/m/${f.id}`, '_blank') },
      '-',
      { label: '重命名', run: async () => { const v = await dialog({ title: '重命名', input: f.name, ok: '保存' }); if (!v) return; f.name = v; f.updated = Date.now(); await Store.putFile(f); rerender(); } },
      { label: '移动到…', run: async () => { const fo = await Store.folders(); const ch = [{ label: '我的空间（不放进文件夹）', on: !f.folder }].concat(fo.map(x => ({ label: x.name, on: f.folder === x.id, icon: '' })));
        const i = await dialog({ title: `移动“${f.name}”`, choices: ch, ok: '移动' }); if (i == null) return; f.folder = i === 0 ? null : fo[i - 1].id; await Store.putFile(f); rerender(); } },
      { label: '复制', run: async () => { const c = clone(f); c.id = Store.uid(); c.name = f.name + ' 副本'; c.created = c.updated = Date.now(); c.scenarios.forEach(s => { s.id = Store.uid(); }); c.active = c.scenarios[0].id; await Store.putFile(c); rerender(); } },
      { label: '导出 JSON', run: () => download(f) },
      { label: '导出运行数据 CSV', run: () => downloadCSV(f) },
      '-',
      { label: '删除', danger: true, run: async () => { f.trashed = true; f.updated = Date.now(); await Store.putFile(f); toast(`“${f.name}”已移到废纸篓`); rerender(); } },
    ]);
  }
  function bindCards(host, files, rerender = () => route()) {
    const byId = id => files.find(f => f.id === id);
    host.querySelectorAll('.card[data-id]').forEach(el => {
      const f = byId(el.dataset.id); if (!f) return;
      el.onclick = e => { if (e.target.closest('.more')) { const r = e.target.closest('.more').getBoundingClientRect(); fileMenu(f, r.left, r.bottom + 4, rerender); return; } if (!f.trashed) location.hash = `#/m/${f.id}`; else fileMenu(f, e.clientX, e.clientY, rerender); };
      el.onkeydown = e => { if (e.key === 'Enter' && !f.trashed) location.hash = `#/m/${f.id}`; };
      el.oncontextmenu = e => { e.preventDefault(); fileMenu(f, e.clientX, e.clientY, rerender); };
    });
  }
  async function renderFiles(view, arg) {
    const [all, folders] = await Promise.all([Store.files(), Store.folders()]);
    folders.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    const q = (LS.get('q', '') || '').toLowerCase(), sort = LS.get('sort', 'updated'), lay = LS.get('lay', 'grid');
    const folder = view === 'folder' ? folders.find(f => f.id === arg) : null;
    if (view === 'folder' && !folder) { location.hash = '#/space'; return; }
    let files = all.filter(f => view === 'trash' ? f.trashed : !f.trashed);
    if (view === 'folder') files = files.filter(f => f.folder === arg); else if (view === 'space') files = files.filter(f => !f.folder);
    if (q) files = files.filter(f => f.name.toLowerCase().includes(q));
    files.sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name, 'zh') : (a, b) => b.updated - a.updated);
    const title = { files: '最近', space: '我的空间', samples: '示例', trash: '废纸篓' }[view] || (folder && folder.name);
    const nav = (h, icon, label, on) => `<a href="${h}" class="${on ? 'on' : ''}">${icon}<span>${esc(label)}</span></a>`;
    V.files.innerHTML = `<aside class="fs-side">
        <a class="fs-logo" href="#/">${ICON.logo}<b>HoloBit</b><span>2.0</span></a>
        <label class="fs-search">${ICON.search}<input id="fs-q" placeholder="搜索" value="${esc(LS.get('q', ''))}" spellcheck="false"></label>
        <nav class="fs-nav">${nav('#/files', ICON.recent, '最近', view === 'files')}${nav('#/samples', ICON.samples, '示例', view === 'samples')}${nav('#/trash', ICON.trash, '废纸篓', view === 'trash')}</nav>
        <div class="fs-ws"><a href="#/space" class="fs-wsh${view === 'space' ? ' on' : ''}"><i>M</i><span>我的空间</span></a>
          ${folders.map(f => `<a href="#/folder/${f.id}" class="fs-fo${folder && folder.id === f.id ? ' on' : ''}" data-fo="${f.id}">${ICON.folder}<span>${esc(f.name)}</span></a>`).join('')}
          <button class="fs-newfo">+ 新建文件夹…</button></div>
        <p class="fs-note">模型保存在这台电脑的浏览器里</p>
      </aside>
      <main class="fs-main">
        <header class="fs-top"><h1>${view === 'folder' ? `<a href="#/space">我的空间</a><i>/</i>` : ''}${esc(title)}</h1>
          ${view === 'folder' ? `<button class="fs-fomenu" aria-label="文件夹菜单">${ICON.more}</button>` : ''}
          ${view !== 'samples' ? `<select id="fs-sort" aria-label="排序"><option value="updated"${sort === 'updated' ? ' selected' : ''}>最近修改</option><option value="name"${sort === 'name' ? ' selected' : ''}>名称</option></select>
          <button class="fs-lay" aria-label="${lay === 'grid' ? '列表显示' : '网格显示'}" title="${lay === 'grid' ? '列表显示' : '网格显示'}">${lay === 'grid' ? ICON.list : ICON.grid}</button>` : ''}</header>
        ${view === 'trash' || view === 'samples' ? '' : `<div class="fs-acts"><button class="pri fs-new">新建文件</button><button class="fs-imp">导入 JSON</button><input type="file" id="fs-file" accept=".json,application/json" multiple hidden></div>`}
        <div class="fs-body"></div>
      </main>`;
    const body = V.files.querySelector('.fs-body'), rerender = () => renderFiles(view, arg);
    if (view === 'samples') await renderSamples(body, q);
    else {
      let html = '';
      if (view === 'space' && folders.length && !q) html += `<div class="fs-folders">${folders.map(fo => { const ins = all.filter(f => f.folder === fo.id && !f.trashed).sort((a, b) => b.updated - a.updated);
        return `<a class="fo-card" href="#/folder/${fo.id}" data-fo="${fo.id}"><div class="fo-th">${ins.slice(0, 3).map(f => `<div class="fo-mini">${f.thumb || `<div class="cover"><b>${esc(f.name)}</b></div>`}</div>`).join('')}</div><div class="meta"><b>${esc(fo.name)}</b><span>${ins.length} 个文件</span></div></a>`; }).join('')}</div>`;
      if (!files.length && !(view === 'space' && folders.length && !q)) html += `<div class="fs-empty">${view === 'trash' ? '废纸篓是空的' : q ? '没有找到' : view === 'folder' ? '这个文件夹还是空的' : '还没有模型。新建一个，或者从“示例”里挑一个开始。'}</div>`;
      else if (lay === 'list') html += `<div class="fs-list"><div class="row head"><b>名称</b><span>文件夹</span><span>场景</span><span>修改</span><span></span></div>${files.map(f => row(f, folders)).join('')}</div>`;
      else html += `<div class="fs-grid">${files.map(card).join('')}</div>`;
      body.innerHTML = html; bindCards(body, files, rerender);
    }
    /* controls */
    const qi = $('#fs-q'); qi.oninput = () => { LS.set('q', qi.value); clearTimeout(qi._t); qi._t = setTimeout(async () => { const pos = qi.selectionStart; await renderFiles(view, arg); const n = $('#fs-q'); n.focus(); n.setSelectionRange(pos, pos); }, 160); };
    const so = $('#fs-sort'); if (so) so.onchange = () => { LS.set('sort', so.value); rerender(); };
    const ly = V.files.querySelector('.fs-lay'); if (ly) ly.onclick = () => { LS.set('lay', lay === 'grid' ? 'list' : 'grid'); rerender(); };
    const nw = V.files.querySelector('.fs-new'); if (nw) nw.onclick = async () => { const f = await create({ folder: folder ? folder.id : null }); location.hash = `#/m/${f.id}`; };
    const im = V.files.querySelector('.fs-imp'), fi = $('#fs-file');
    if (im) { im.onclick = () => fi.click(); fi.onchange = async () => { const f = await importFiles([...fi.files], folder ? folder.id : null); fi.value = ''; if (f) toast(`已导入“${f.name}”`); rerender(); }; }
    V.files.querySelector('.fs-main').ondragover = e => { if (view !== 'samples' && view !== 'trash') e.preventDefault(); };
    V.files.querySelector('.fs-main').ondrop = async e => { e.preventDefault(); if (view === 'samples' || view === 'trash') return; const f = await importFiles([...e.dataTransfer.files], folder ? folder.id : null); if (f) toast(`已导入“${f.name}”`); rerender(); };
    V.files.querySelector('.fs-newfo').onclick = async () => { const v = await dialog({ title: '新建文件夹', input: '新文件夹', ok: '创建' }); if (!v) return; const fo = { id: Store.uid(), name: v, created: Date.now() }; await Store.putFolder(fo); location.hash = `#/folder/${fo.id}`; };
    const folderMenu = (fo, x, y) => menu(x, y, [
      { label: '重命名', run: async () => { const v = await dialog({ title: '重命名文件夹', input: fo.name, ok: '保存' }); if (!v) return; fo.name = v; await Store.putFolder(fo); rerender(); } },
      { label: '删除文件夹', danger: true, run: async () => { if (!await dialog({ title: '删除文件夹', text: `删除“${fo.name}”？里面的文件会留在“我的空间”。`, ok: '删除', danger: true })) return;
        for (const f of all.filter(f => f.folder === fo.id)) { f.folder = null; await Store.putFile(f); } await Store.delFolder(fo.id); if (folder && folder.id === fo.id) location.hash = '#/space'; else rerender(); } }]);
    V.files.querySelectorAll('[data-fo]').forEach(a => { a.oncontextmenu = e => { e.preventDefault(); folderMenu(folders.find(f => f.id === a.dataset.fo), e.clientX, e.clientY); }; });
    const fm = V.files.querySelector('.fs-fomenu'); if (fm) fm.onclick = () => { const r = fm.getBoundingClientRect(); folderMenu(folder, r.left, r.bottom + 4); };
  }
  async function renderSamples(body, q) {
    const s = await loadSamples(), m = x => !q || (x.title + x.text).toLowerCase().includes(q);
    const tile = (x, kind) => `<button class="sm" data-file="${esc(x.file)}" data-title="${esc(x.title)}"><span class="sm-k">${kind}</span><b>${esc(x.title)}</b><span class="sm-t">${esc(x.text)}</span><span class="sm-go">用它新建 →</span></button>`;
    const off = s.official.filter(m), sp = s.spoken.filter(m);
    body.innerHTML = (off.length ? `<h2 class="fs-h2">HoloBit 官方文件</h2><div class="sm-grid">${off.map(x => tile(x, '官方')).join('')}</div>` : '')
      + (sp.length ? `<h2 class="fs-h2">口述建模场景 <small>${sp.length} 个，测试台里由 Agent 从这段话搭出的模型</small></h2><div class="sm-grid">${sp.map(x => tile(x, '口述')).join('')}</div>` : '')
      + (!off.length && !sp.length ? '<div class="fs-empty">没有找到</div>' : '');
    body.querySelectorAll('.sm').forEach(b => { b.onclick = async () => {
      try { const nodes = parseModel(await fetch(b.dataset.file).then(r => r.json())); const f = await create({ name: b.dataset.title, nodes }); location.hash = `#/m/${f.id}`; }
      catch (e) { toast(`打不开：${e.message}`); } }; });
  }

  /* ── routing ── */
  function show(v) { Object.entries(V).forEach(([k, el]) => { el.hidden = k !== v; }); document.body.dataset.view = v; if (v !== 'editor') document.title = 'HoloBit 2.0'; }
  async function route() {
    const h = location.hash || '#/';
    if (h === '#demo' || h.startsWith('#open=')) { await leave(); show('editor'); paintEditor(); return; }
    const m = h.match(/^#\/m\/([^?]+)(?:\?s=(.+))?$/);
    if (m) return openFile(m[1], m[2]);
    await leave();
    const f = h.match(/^#\/(files|space|folder|samples|trash)(?:\/(.+))?$/);
    if (f) { lastView = h; show('files'); return renderFiles(f[1], f[2]); }
    show('home'); return renderHome();
  }

  /* ── start ── */
  function boot() {
    /* the editor's own buttons work on files here: 新建 makes a new file, 打开文件 imports one */
    $('#new').onclick = async () => { const f = await create({ folder: cur ? cur.folder : null }); location.hash = `#/m/${f.id}`; };
    $('#file').onchange = async e => { const f = await importFiles([...e.target.files], cur ? cur.folder : null); e.target.value = ''; if (f) location.hash = `#/m/${f.id}`; };
    openHook = async file => { const f = await importFiles([file], cur ? cur.folder : null); if (f) location.hash = `#/m/${f.id}`; };
    $('#tabs').onclick = e => {
      const t = e.target.closest('.tab'); if (e.target.closest('.tadd')) return addScenario();
      if (!t) return; const i = +t.dataset.i;
      if (e.target.closest('.tm')) { const r = e.target.closest('.tm').getBoundingClientRect(); return scenarioMenu(i, r.left, r.bottom + 4); }
      switchTo(i);
    };
    $('#tabs').ondblclick = e => { const t = e.target.closest('.tab'); if (t && +t.dataset.i === si) scenarioMenu(si, e.clientX, e.clientY); };
    new MutationObserver(() => { if (cur) dirty(); }).observe(log(), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    addEventListener('hashchange', route);
    addEventListener('beforeunload', () => { if (cur) { cur.scenarios[si] = snapshot(); cur.updated = Date.now(); Store.putFile(cur); } });
    document.addEventListener('visibilitychange', () => { if (document.hidden && cur) save(); });
    route();
  }
  boot();
  return { dirty, save, route, menu, toast, get file() { return cur; } };
})();
