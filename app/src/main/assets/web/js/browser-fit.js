/* ============================================================
 * browser-fit.js — 把第三方页面的底色/文字色拉回应用主题
 *
 * 注入到内置浏览器的网页里跑（WebViewActivity 在 onPageFinished 注入，
 * 再用 __glFit('dark'|'light') 指定当前主题）。
 *
 * 为什么需要这一层：
 *   · Chromium 的算法深色化只管「页面没写深色」的情况，页面自己写死白底时
 *     它未必动手，结果就是深色主题里白一块；
 *   · 反过来，浅色主题下遇到写死深色的页面，没有任何系统机制把它拉回来。
 * 所以这里做一件事：量一下页面**实际**的底色，跟应用主题不一致时才追加
 * 一张覆盖表 —— 只覆盖底板与基础文字色，不动布局、不反转图片、不重排 DOM。
 * 页面自己的配色与主题一致时什么都不做（不上去改别人家的设计）。
 * ============================================================ */
(function () {
  'use strict';

  var STYLE_ID = 'gl-fit-style';
  /* 与应用一致的取值（与 Theme.java 的 PAGE_DARK / PAGE_LIGHT 同一套色值） */
  var DARK = { bg: '#0D1117', fg: '#E6EDF3', link: '#58A6FF', line: '#30363D', field: '#161B22' };
  var LIGHT = { bg: '#FFFFFF', fg: '#1F2328', link: '#0969DA', line: '#D8DEE4', field: '#F6F8FA' };

  function parseColor(s) {
    if (!s) return null;
    var m = /^rgba?\(([^)]+)\)$/i.exec(s.trim());
    if (!m) return null;
    var p = m[1].split(',').map(function (x) { return parseFloat(x); });
    if (p.length < 3) return null;
    var a = p.length > 3 ? p[3] : 1;
    if (a === 0) return null;                       // 全透明不算底色
    return { r: p[0], g: p[1], b: p[2] };
  }

  /** 页面看起来是浅色还是深色：从 body 往上找第一个不透明底色 */
  function pageIsLight() {
    var el = document.body || document.documentElement;
    while (el) {
      var c = parseColor(window.getComputedStyle(el).backgroundColor);
      if (c) return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) > 140;
      el = el.parentElement;
    }
    /* 一点底色都没有：浏览器默认是白底 */
    return true;
  }

  /** seeThrough：背后有用户的壁纸时用半透明底板，别把图整块盖死 */
  function css(mode, seeThrough) {
    var c = mode === 'dark' ? DARK : LIGHT;
    var scheme = mode === 'dark' ? 'dark' : 'light';
    var plate = seeThrough
      ? (mode === 'dark' ? 'rgba(13,17,23,.92)' : 'rgba(255,255,255,.94)')
      : c.bg;
    return [
      'html{background:' + (seeThrough ? 'transparent' : c.bg) +
        ' !important;color-scheme:' + scheme + ' !important}',
      'body{background-color:' + plate + ' !important;color:' + c.fg + ' !important}',
      /* 只改链接本身的颜色：链接里面再套彩色标签（按钮、徽章）的不动 */
      'body a{color:' + c.link + ' !important}',
      'body input,body textarea,body select{background-color:' + c.field +
        ' !important;color:' + c.fg + ' !important;border-color:' + c.line + ' !important}',
      /* 透明底色的元素统一走主题文字色（由 repaint() 打标记）：
         页面把 color 写死在元素上时，光改 body 是压不住的 */
      '[data-gl-fg]{color:' + c.fg + ' !important}',
      'body a[data-gl-fg]{color:' + c.link + ' !important}',
      'body ::selection{background:' + (mode === 'dark' ? '#1F6FEB' : '#B6D7FF') + ' !important;color:' +
        (mode === 'dark' ? '#FFFFFF' : '#1F2328') + ' !important}'
    ].join('\n');
  }

  /**
   * 给「透明底 + 自己写了 color」的元素打标记，让覆盖表把文字色拉回来。
   *
   * 只处理透明底的：有自己底色的块（卡片、按钮、徽章）保持原配色，
   * 那里面的文字本来就压在它自己的底色上，硬改反而会变得看不见。
   */
  function repaint() {
    var els = document.querySelectorAll('body *');
    var n = 0;
    for (var i = 0; i < els.length && n < 2000; i++) {
      var el = els[i];
      var tag = el.tagName;
      if (/^(IMG|SVG|VIDEO|CANVAS|IFRAME|INPUT|TEXTAREA|SELECT|BUTTON|OPTION|HR)$/.test(tag)) continue;
      var bg = null;
      try { bg = parseColor(window.getComputedStyle(el).backgroundColor); } catch (e) { bg = null; }
      if (bg) { el.removeAttribute('data-gl-fg'); continue; }
      el.setAttribute('data-gl-fg', '');
      n++;
    }
  }

  function clearMarks() {
    var marked = document.querySelectorAll('[data-gl-fg]');
    for (var i = 0; i < marked.length; i++) marked[i].removeAttribute('data-gl-fg');
  }

  function apply(mode, seeThrough) {
    var pageLight = pageIsLight();
    var wantLight = mode !== 'dark';
    var old = document.getElementById(STYLE_ID);
    if (pageLight === wantLight) {                 // 已经一致：不碰
      if (old && old.parentNode) old.parentNode.removeChild(old);
      clearMarks();
      return false;
    }
    var st = old;
    if (!st) {
      st = document.createElement('style');
      st.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(st);
    }
    st.textContent = css(mode, !!seeThrough);
    repaint();
    return true;
  }

  window.__glFit = function (mode, seeThrough) {
    try {
      window.__glFitForced = apply(mode, seeThrough);
      /* 懒加载的页面（滚动后才出内容）底色可能后定，隔一拍再判一次 */
      setTimeout(function () {
        try { apply(mode, seeThrough); } catch (e) { }
      }, 600);
    } catch (e) { }
  };
})();
