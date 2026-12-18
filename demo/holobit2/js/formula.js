'use strict';
/* HoloBit's formula language: Python-like statements and expressions, parsed here and compiled to closures
   (nothing is passed to eval). A statement is `name = expr` or `name['key'] = expr`; names resolve
   local → global → built-in (Tick). Dict and list literals are supported, so variables' stored values
   ("{'eth': 100, 'fee': 0.01}") are read with the same parser. */
const Formula = (() => {
  const KW = new Set(['and', 'or', 'not', 'if', 'else', 'True', 'False', 'None', 'in']);
  const FN = {
    sqrt: Math.sqrt, exp: Math.exp, log: Math.log, float: Number, abs: Math.abs,
    min: (...a) => Math.min(...(a.length === 1 && Array.isArray(a[0]) ? a[0] : a)),
    max: (...a) => Math.max(...(a.length === 1 && Array.isArray(a[0]) ? a[0] : a)),
    int: x => Math.trunc(+x), round: (x, d = 0) => { const k = 10 ** d; return Math.round(x * k) / k; },
    len: x => Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : String(x).length,
    sum: x => (Array.isArray(x) ? x : Object.values(x)).reduce((a, b) => a + b, 0),
  };
  const RAND = { random: c => c.rnd(), gauss: c => c.rnd.g() };          // seeded, so a run repeats exactly
  const OPS = ['**', '//', '==', '!=', '<=', '>=', '+', '-', '*', '/', '%', '<', '>', '(', ')', '[', ']', '{', '}', ',', ':', '=', '.'];

  function err(en, zh, at) { const e = new Error(en); e.zh = zh; e.at = at; return e; }
  function lex(src) {
    const out = []; let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '#') { out.push({ t: 'cm', v: src.slice(i), a: i, b: src.length }); break; }
      let m;
      if ((m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i)))) { out.push({ t: 'num', v: +m[0], a: i, b: i + m[0].length }); i += m[0].length; continue; }
      if ((m = /^[A-Za-z_]\w*/.exec(src.slice(i)))) { out.push({ t: KW.has(m[0]) ? 'kw' : 'name', v: m[0], a: i, b: i + m[0].length }); i += m[0].length; continue; }
      if (ch === '\'' || ch === '"') { const j = src.indexOf(ch, i + 1); if (j < 0) throw err('This text is missing its closing quote', '字符串缺少右引号', i); out.push({ t: 'str', v: src.slice(i + 1, j), a: i, b: j + 1 }); i = j + 1; continue; }
      const op = OPS.find(o => src.startsWith(o, i)); if (!op) throw err(`“${ch}” is not something a formula can use`, `公式里不能用“${ch}”`, i);
      out.push({ t: 'op', v: op, a: i, b: i + op.length }); i += op.length;
    }
    return out;
  }

  function parse(src, mode) {                                 // mode 'stmt' | 'expr'
    const tk = lex(src).filter(t => t.t !== 'cm'); let p = 0;
    const peek = (v, t) => tk[p] && (v == null || tk[p].v === v) && (t == null || tk[p].t === t);
    const take = (v, t) => { if (!peek(v, t)) { const at = tk[p] ? tk[p].a : src.length; throw err(v ? `Expected “${v}” here` : 'The formula ends too early', v ? `这里应该是“${v}”` : '公式提前结束了', at); } return tk[p++]; };
    const list = (close, item) => { const out = []; if (!peek(close)) { do { if (peek(close)) break; out.push(item()); } while (peek(',') && ++p); } take(close); return out; };

    function atom() {
      const t = tk[p];
      if (!t) throw err('The formula ends too early', '公式提前结束了', src.length);
      if (t.t === 'num' || t.t === 'str') { p++; const v = t.v; return () => v; }
      if (t.t === 'kw' && (t.v === 'True' || t.v === 'False' || t.v === 'None')) { p++; const v = t.v === 'None' ? null : t.v === 'True'; return () => v; }
      if (peek('(')) { p++; const e = ternary(); take(')'); return e; }
      if (peek('[')) { p++; const items = list(']', ternary); return c => items.map(x => x(c)); }
      if (peek('{')) { p++; const pairs = list('}', () => { const k = ternary(); take(':'); return [k, ternary()]; }); return c => Object.fromEntries(pairs.map(([k, v]) => [k(c), v(c)])); }
      if (t.t === 'name') {
        p++; const n = t.v;
        if (peek('(')) {
          p++; const args = list(')', ternary);
          if (RAND[n]) { const f = RAND[n]; return c => f(c); }
          const f = FN[n]; if (!f) throw err(`There is no function called ${n}`, `没有叫 ${n} 的函数`, t.a);
          return c => f(...args.map(a => a(c)));
        }
        return c => look(c, n, t.a);
      }
      throw err(`“${t.v}” cannot start a value`, `“${t.v}”不能作为数值的开头`, t.a);
    }
    function postfix() {
      let e = atom();
      while (peek('[') || peek('.')) {
        if (peek('.')) { const at = tk[p].a; p++; const nm = take(null, 'name').v, o = e; e = c => { const d = o(c); if (d == null || typeof d !== 'object' || !(nm in d)) throw err(`No attribute ${nm}`, `没有 ${nm} 这个属性`, at); return d[nm]; }; continue; } const at = tk[p].a; p++; const k = ternary(); take(']'); const o = e; e = c => { const d = o(c), key = k(c); if (d == null || typeof d !== 'object') throw err('Only a dict or list can be read with [ ]', '只有字典或列表可以用 [ ] 取值', at); if (!(key in d)) throw err(`No key '${key}'`, `没有 '${key}' 这个键`, at); return d[key]; }; }
      return e;
    }
    function power() { const b = postfix(); if (peek('**')) { p++; const x = unary(); return c => b(c) ** x(c); } return b; }
    function unary() { if (peek('-')) { p++; const x = unary(); return c => -x(c); } if (peek('+')) { p++; return unary(); } return power(); }
    function term() {
      let e = unary();
      for (;;) {
        const o = peek('*') || peek('/') || peek('//') || peek('%') ? tk[p++].v : null; if (!o) return e;
        const a = e, b = unary();
        e = o === '*' ? c => a(c) * b(c) : o === '/' ? c => a(c) / b(c) : o === '//' ? c => Math.floor(a(c) / b(c)) : c => { const y = b(c); return ((a(c) % y) + y) % y; };
      }
    }
    function sum() { let e = term(); for (;;) { const o = peek('+') || peek('-') ? tk[p++].v : null; if (!o) return e; const a = e, b = term(); e = o === '+' ? c => { const x = a(c), y = b(c); return Array.isArray(x) ? x.concat(y) : x + y; } : c => a(c) - b(c); } }
    const CMP = { '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '==': (a, b) => a === b, '!=': (a, b) => a !== b, in: (a, b) => Array.isArray(b) ? b.includes(a) : b && typeof b === 'object' ? a in b : String(b).includes(a) };
    function cmp() {
      const first = sum(), chain = [];
      while (tk[p] && ((tk[p].t === 'op' && CMP[tk[p].v]) || peek('in', 'kw'))) { const f = CMP[tk[p++].v]; chain.push([f, sum()]); }
      if (!chain.length) return first;
      return c => { let l = first(c); for (const [f, r] of chain) { const v = r(c); if (!f(l, v)) return false; l = v; } return true; };
    }
    function not_() { if (peek('not', 'kw')) { p++; const x = not_(); return c => !x(c); } return cmp(); }
    function and_() { let e = not_(); while (peek('and', 'kw')) { p++; const a = e, b = not_(); e = c => { const v = a(c); return v ? b(c) : v; }; } return e; }
    function or_() { let e = and_(); while (peek('or', 'kw')) { p++; const a = e, b = and_(); e = c => { const v = a(c); return v ? v : b(c); }; } return e; }
    function ternary() { const e = or_(); if (peek('if', 'kw')) { p++; const cond = or_(); take('else', 'kw'); const alt = ternary(); return c => cond(c) ? e(c) : alt(c); } return e; }

    if (mode === 'expr') { const e = ternary(); if (tk[p]) throw err(`Unexpected “${tk[p].v}”`, `多余的“${tk[p].v}”`, tk[p].a); return { expr: e, names: names(tk) }; }
    const nm = take(null, 'name'), path2 = [];                 // the target: a name, then any [key] / .attr steps
    while (peek('[') || peek('.')) { if (peek('[')) { p++; const k = ternary(); take(']'); path2.push(k); } else { p++; const a = take(null, 'name').v; path2.push(() => a); } }
    take('='); const e = ternary(); if (tk[p]) throw err(`Unexpected “${tk[p].v}”`, `多余的“${tk[p].v}”`, tk[p].a);
    const n = nm.v, at = nm.a;
    const run = path2.length
      ? c => { let d = n in c.loc ? c.loc[n] : c.self && n in c.self ? c.self[n] : n in c.g ? c.g[n] : c.pop && c.pop[n];
          for (let i = 0; i < path2.length - 1; i++) { const k = path2[i](c); if (d == null || typeof d !== 'object' || !(k in d)) throw err(`Cannot reach ${n}: no '${k}'`, `${n} 里没有 '${k}'`, at); d = d[k]; }
          if (d == null || typeof d !== 'object') throw err(`${n} is not a dict, list or agent`, `${n} 不是字典、列表或个体`, at); d[path2[path2.length - 1](c)] = e(c); }
      : c => { const v = e(c); if (n in c.loc) c.loc[n] = v; else if (c.self && n in c.self) c.self[n] = v; else if (n in c.g) c.g[n] = v; else c.loc[n] = v; };
    return { target: n, keyed: path2.length > 0, run, names: names(tk) };
  }
  const names = tk => [...new Set(tk.filter(t => t.t === 'name').map(t => t.v))];
  function look(c, n, at) {
    if (n in c.loc) return c.loc[n];
    if (c.self && n in c.self) return c.self[n];
    if (n in c.g) return c.g[n];
    if (c.pop && n in c.pop) return c.pop[n];
    if (n === 'Tick') return c.Tick;
    throw err(`Nothing called ${n} exists yet`, `还没有叫 ${n} 的变量`, at);
  }

  const cache = new Map();
  const compile = (src, mode) => { const k = mode + '\u0000' + src; if (!cache.has(k)) { if (cache.size > 2000) cache.clear(); cache.set(k, parse(src, mode)); } return cache.get(k); };
  function check(src, mode) { try { parse(src, mode); return null; } catch (e) { return { en: e.message, zh: e.zh || e.message, at: e.at }; } }
  /* a stored value, e.g. "{'eth': 100}" or "3000" */
  function literal(src) { if (src == null || String(src).trim() === '') return 0; return compile(String(src), 'expr').expr({ g: {}, loc: {}, Tick: 0, rnd: () => 0 }); }
  /* Python-style text for a value, the way HoloBit stores it */
  function py(v) {
    if (v === null || v === undefined) return 'None';
    if (v === true) return 'True'; if (v === false) return 'False';
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(+v.toPrecision(12));
    if (typeof v === 'string') return `'${v.replace(/'/g, "\\'")}'`;
    if (Array.isArray(v)) return '[' + v.map(py).join(', ') + ']';
    return '{' + Object.entries(v).map(([k, x]) => `${py(k)}: ${py(x)}`).join(', ') + '}';
  }
  function paint(src, globals) {
    let tk; try { tk = lex(src); } catch (e) { return esc(src); }
    let out = '', last = 0;
    for (const t of tk) {
      out += esc(src.slice(last, t.a));
      const s = esc(src.slice(t.a, t.b));
      const cls = t.t === 'num' ? 'n' : t.t === 'str' ? 's' : t.t === 'cm' ? 'c' : t.t === 'kw' ? 'k' : t.t === 'name' ? (globals.has(t.v) ? 'g' : FN[t.v] || RAND[t.v] ? 'f' : t.v === 'Tick' ? 'k' : 'l') : 'o';
      out += `<i class="${cls}">${s}</i>`; last = t.b;
    }
    return out + esc(src.slice(last));
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return { compile, check, literal, py, paint, FUNCTIONS: Object.keys(FN).concat(Object.keys(RAND)) };
})();
if (typeof module !== 'undefined') module.exports = Formula;
