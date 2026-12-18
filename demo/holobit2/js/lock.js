'use strict';
/* Public demo: the scripted walkthrough plays by itself; visitors can only press the buttons on the cards it brings up
   (the question pop-up, the structure card, the confirmation card) and the run bar. Nothing is sent anywhere. */
(() => {
  const ALLOW = '#popq .opt, #popq .skip, .it.struct:not(.done) .go, .it.propose:not(.done) .go, .it.ask:not(.done) .opt, .rb-play, .rb-scrub, .hb2-demo-bar button';
  const block = e => {
    if (e.target.closest && e.target.closest(ALLOW)) return;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  for (const t of ['click', 'dblclick', 'contextmenu', 'pointerdown', 'mousedown', 'wheel', 'keydown', 'dragstart', 'drop']) document.addEventListener(t, block, { capture: true, passive: false });
  document.body.classList.add('hb2-demo');
  const bar = document.createElement('div');
  bar.className = 'hb2-demo-bar';
  bar.innerHTML = '<span><b>HoloBit 2.0 演示</b><i>自动播放：一段话 → 对结构 → 搭模型 → 检验与复查 → 确认 → 运行。请点击弹出卡片上的按钮继续。</i></span><button type="button">重新播放</button>';
  bar.querySelector('button').onclick = () => location.reload();
  document.body.appendChild(bar);
})();
