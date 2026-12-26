/* ============================================================
 * browser-links.js — 把网页里的「新窗口链接」收回当前页
 *
 * 内置浏览器只有一个 WebView，也没有实现 onCreateWindow：
 * target="_blank" 的链接与 window.open() 在 WebView 里默认什么都不会发生
 * —— 点了没反应，是这一页最常见的「按钮点不动」。
 *
 * 这里做两件事，都只改**去向**，不改页面本身：
 *   · 点击带 target="_blank" 的 http(s) 链接 → 在当前页打开；
 *   · window.open(url) → 同样在当前页打开（弹窗没有意义，一个 WebView 也开不出第二个）。
 * 非 http(s)（mailto:、tg://、intent:// 这类）不拦，交回页面自己交给系统。
 * ============================================================ */
(function () {
  'use strict';
  if (window.__glLinks) return;

  function isWeb(u) { return /^https?:\/\//i.test(u || ''); }

  function go(u) {
    try { window.location.href = u; } catch (e) { }
  }

  /* 冒泡阶段挂：页面自己的 click 处理先跑，它没拦下来我们才接管 */
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var t = (a.getAttribute('target') || '').toLowerCase();
    if (t !== '_blank') return;
    if (e.defaultPrevented) return;
    var href = a.href || '';                    // DOM 属性：已是绝对地址
    if (!isWeb(href)) return;
    e.preventDefault();
    e.stopPropagation();
    go(href);
  }, false);

  var nativeOpen = window.open;
  window.open = function (u) {
    if (u && isWeb(u)) { go(u); return window; }
    return nativeOpen ? nativeOpen.apply(window, arguments) : null;
  };

  window.__glLinks = true;
})();
