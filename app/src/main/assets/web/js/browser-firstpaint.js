/* ============================================================
 * 首帧护栏 —— 内置浏览器「不闪白」的那一半
 *
 * 闪白有两个来源，光铺底色只能解决第一个：
 *
 *   ① WebView 自己那层白底：页面还没画上来的那一段，露的是 WebView 的底色
 *      （原生侧已经把 WebView 与容器都设成透明，交给根布局的背景图 / 页面底色）；
 *   ② **页面自己画的第一帧**：白底站点从「开始绘制」到「配色脚本跑完」之间，
 *      整屏就是它原本的白。这一段时间少则几十毫秒，慢则整秒 —— 用户看到的
 *      「闪白」主要是这一段。
 *
 * 所以这里的做法是：在页面画第一帧**之前**（原生 onPageStarted 里就注入）
 *   1. 把 html 的底色钉成主题色（有背景图时钉成透明，露出壁纸）；
 *   2. 把 body 藏起来（visibility:hidden）—— 页面的第一帧画出来也是空的；
 *   3. 配色脚本逐元素重上色完成后调 __glReveal() 放行，用户看到的第一帧
 *      就已经是适配过的配色。
 *
 * 兜底：3 秒还没放行就自己放（页面卡死、配色脚本被吞），宁可看到原色，
 * 也不让用户对着空屏。整份 load 完成后也放一次 —— 走不到那里说明配色那步
 * 压根没执行。
 *
 * 注入方式：原生读 assets 里这份，onPageStarted 与 onPageCommitVisible 各调
 * 一次 __glFirstPaint(mode, seeThrough)。样式节点 id 固定，重复注入不叠加。
 * ============================================================ */
(function () {
  'use strict';

  /** 放行：删掉护栏样式、撤掉兜底定时器。可以重复调用，没有副作用。 */
  window.__glReveal = function () {
    try {
      var st = document.getElementById('gl-fp');
      if (st && st.parentNode) st.parentNode.removeChild(st);
    } catch (e) { }
    try {
      if (window.__glFpTimer) { clearTimeout(window.__glFpTimer); window.__glFpTimer = 0; }
      if (window.__glFpEarly) { clearTimeout(window.__glFpEarly); window.__glFpEarly = 0; }
    } catch (e) { }
    window.__glFpOn = false;
  };

  /**
   * @param {string} mode      'dark' | 'light'
   * @param {boolean} seeThrough  有背景图：html 底色透明，让壁纸透上来
   */
  window.__glFirstPaint = function (mode, seeThrough) {
    /* 注入时机可能早到 documentElement 都还没建（导航刚起、解析器还没造 <html>）：
       那时候写不了样式，但这不是错 —— 隔一个 tick 再来，通常几毫秒内就成了。
       最多试 200 次（≈2 秒），之后交给 onPageCommitVisible 的第二次注入。 */
    function boot(tries) {
      try {
        if (!document || !document.documentElement) {
          if (tries > 0) setTimeout(function () { boot(tries - 1); }, 10);
          return;
        }
        install();
      } catch (e) { }
    }
    boot(200);

    function install() {
      try {
      /* 配色已经跑过（fit 先到、护栏后到：主线程被页面的阻塞脚本占着时就会这样）：
         这时再把 body 藏起来就没人来放行了 —— 干脆不装。 */
      if (window.__glFitDone) return;
      var d = document, root = d.documentElement;
      var dark = mode === 'dark';
      var bg = seeThrough ? 'transparent' : (dark ? '#0D1117' : '#FFFFFF');
      var st = d.getElementById('gl-fp');
      if (!st) {
        st = d.createElement('style');
        st.id = 'gl-fp';
        (d.head || root).appendChild(st);
      }
      /* !important 才压得住页面自己的 html{background:#fff}
         （有些站把它写在内联样式或后到的样式表里）；
         关掉过渡：页面常给 body 写 transition，放行时会淡入一下，看着像又闪了一次 */
      st.textContent =
        'html{background:' + bg + ' !important;' +
        'color-scheme:' + (dark ? 'dark' : 'light') + ' !important}' +
        'body{visibility:hidden !important}' +
        'html,body{transition:none !important}';
      window.__glFpOn = true;
      if (window.__glFpTimer) clearTimeout(window.__glFpTimer);
      if (window.__glFpEarly) clearTimeout(window.__glFpEarly);
      /* 慢站兜底分两级，别让空屏拖太久：
         · 1.2 秒：不管 DOMContentLoaded 到没到，先把已经解析出来的部分上色并放行
           （后面到的内容由 MutationObserver 补扫；宁可晚一点补上，也不让用户
           盯着空屏等整页）；
         · 3 秒：连配色都跑不起来就硬放行，看到原色总比空白强。 */
      window.__glFpEarly = setTimeout(function () {
        try {
          if (window.__glFpOn && window.__glFit) window.__glFit(mode, seeThrough);
          else window.__glReveal();
        } catch (e) { try { window.__glReveal(); } catch (e2) { } }
      }, 1200);
      window.__glFpTimer = setTimeout(function () {
        try { window.__glReveal(); } catch (e) { }
      }, 3000);
      } catch (e) { }
    }
  };

  window.addEventListener('load', function () {
    setTimeout(function () {
      try { if (window.__glFpOn) window.__glReveal(); } catch (e) { }
    }, 60);
  });
})();
