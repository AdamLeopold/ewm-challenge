'use strict';
/* Speech in, fragments out. Chrome's recogniser streams interim text; a fragment is handed on as soon as the
   interim text has been stable for a moment (a pause inside a sentence) or the recogniser finalises it.
   If the recogniser later revises words already handed on, the correction goes on as its own fragment. */
const Voice = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, on = false, sent = '', utter = '', timer = 0, silence = 0, lang = 'zh-CN', cb = {};
  const STABLE = 650, END = 2200;

  function start(opts) {
    if (!SR) { opts.unsupported && opts.unsupported(); return false; }
    cb = opts; lang = opts.lang || lang; on = true; sent = ''; utter = '';
    rec = new SR(); rec.lang = lang; rec.continuous = true; rec.interimResults = true;
    rec.onresult = e => {
      let fin = '', inter = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; (r.isFinal ? (fin += r[0].transcript) : (inter += r[0].transcript)); }
      clearTimeout(silence); silence = setTimeout(() => cb.pause && cb.pause(), END);
      if (fin) { flush(utter + fin, true); utter = ''; sent = ''; cb.interim && cb.interim(''); return; }
      cb.interim && cb.interim(inter);
      clearTimeout(timer); timer = setTimeout(() => flush(inter, false), STABLE);
      utter = '';
    };
    rec.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { on = false; cb.denied && cb.denied(); } };
    rec.onend = () => { if (on) try { rec.start(); } catch (x) { /* already restarting */ } };
    rec.start(); return true;
  }
  /* hand on whatever of `text` has not been handed on yet */
  function flush(text, final) {
    clearTimeout(timer); text = text.trim(); if (!text) return;
    if (text.startsWith(sent)) { const rest = text.slice(sent.length).trim(); if (rest) cb.fragment(rest); }
    else cb.fragment(`(correction: the last words were “${text}”)`);
    sent = final ? '' : text;
  }
  function stop() { on = false; clearTimeout(timer); clearTimeout(silence); if (rec) try { rec.stop(); } catch (e) { /* stopped */ } }
  return { start, stop, get on() { return on; }, supported: !!SR };
})();
