/* ============================================================
 * browser-fit.js — 把第三方页面的配色整体迁到应用主题上
 *
 * 注入到内置浏览器的网页里跑：WebViewActivity 在 onPageFinished 注入本文件，
 * 再调 window.__glFit('dark'|'light', seeThrough) 指定当前主题。
 *
 * ═══ 为什么不是「改 body 底色」就完事 ═══
 * 第一版只覆盖 html/body 的 background-color。第三方页面的白色表面几乎都在
 * 内层容器上（`<div class="page">`、`.container{background:#fff}`、表格行…），
 * body 的底色被它们整片盖住 —— 结果是「注入了、也生效了、但看起来毫无变化」。
 *
 * 现在逐元素重上色，规则：
 *   · 近中性色贴主题色阶（纯白→页面底色、浅灰→卡片面、深灰→正文），保留层次；
 *   · 彩色保色相、明度翻转，链接仍是蓝的、警示仍是红的；
 *   · 彩色块（按钮、徽章）上的字不动 —— 那里的对比是页面自己配好的；
 *   · 只换颜色，不动布局、不反转图片。
 * ============================================================ */
(function () {
  'use strict';
  if (window.__glFitV === 2) return;

  var STYLE_ID = 'gl-fit-style';
  var DARK = { bg: '#0D1117', fg: '#E6EDF3', link: '#58A6FF' };
  var LIGHT = { bg: '#FFFFFF', fg: '#1F2328', link: '#0969DA' };
  var MAX_EL = 3000;          // 一页最多处理几个元素（更多交给 MutationObserver 补扫）
  var TAG = 'data-gl-fit';    // 改过的元素打标记：第二趟不再动它，免得越翻越偏
  var origLight = null;       // 页面**本来**是浅色还是深色（第一次上色前量，之后不再重算）

  /* ---------------- 颜色工具 ---------------- */

  function parse(s) {
    if (!s) return null;
    var m = /^rgba?\(([^)]+)\)$/i.exec(s.trim());
    if (!m) return null;
    var p = m[1].split(',').map(function (x) { return parseFloat(x); });
    if (p.length < 3 || isNaN(p[0])) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }

  function lum(c) { return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255; }

  function chromaOf(c) {
    return (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255;
  }

  function toHsl(c) {
    var r = c.r / 255, g = c.g / 255, b = c.b / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    var h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) {
      var d = mx - mn;
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return { h: h * 360, s: s, l: l };
  }

  function toRgb(h, s, l) {
    function f(p, q, t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    if (s === 0) {
      var v = Math.round(l * 255);
      return { r: v, g: v, b: v };
    }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    h /= 360;
    return {
      r: Math.round(f(p, q, h + 1 / 3) * 255),
      g: Math.round(f(p, q, h) * 255),
      b: Math.round(f(p, q, h - 1 / 3) * 255)
    };
  }

  /* 中性色直接贴主题的三个档位（页面底色 / 卡片面 / 正文），不再自己算灰度 */
  var SNAP = {
    dark: { bg: 'rgb(13,17,23)', surface: 'rgb(22,27,34)', text: 'rgb(230,237,243)', mute: 'rgb(139,148,158)' },
    light: { bg: 'rgb(255,255,255)', surface: 'rgb(246,248,250)', text: 'rgb(31,35,40)', mute: 'rgb(87,96,106)' }
  };

  /**
   * 一个颜色在当前主题下应该变成什么。
   * isBg：这块颜色是当底色用还是当文字色用 —— 两者的「对错」是反的：
   * 浅色主题下白底是对的、白字是错的，不能一套判据通吃。
   */
  function map(c, dark, isBg) {
    var t = dark ? SNAP.dark : SNAP.light;
    if (chromaOf(c) < 0.08) {              // 近中性：用色度判，不用 HSL 饱和度
      var l = toHsl(c).l;                  // （#F6F8FA 这种冷白的 HSL 饱和度有 0.28，
      if (dark) {                          //   拿饱和度当阈值会把它当彩色越翻越蓝）
        if (isBg) return l >= 0.99 ? t.bg : t.surface;
        return l <= 0.35 ? t.text : (l < 0.62 ? t.mute : t.text);
      }
      if (isBg) return l <= 0.08 ? t.bg : (l <= 0.26 ? t.surface : t.bg);
      return l < 0.42 ? t.text : (l < 0.68 ? t.mute : t.text);
    }
    var x = toHsl(c);
    x.l = 1 - x.l;
    x.l = dark ? Math.min(0.75, Math.max(0.42, x.l))
               : Math.min(0.55, Math.max(0.25, x.l));
    x.s = Math.min(0.90, x.s * 0.90);
    var o = toRgb(x.h, x.s, x.l);
    return 'rgb(' + o.r + ',' + o.g + ',' + o.b + ')';
  }

  /** 这个底色上该写什么颜色的字 */
  function textOn(bgLum) { return bgLum > 0.5 ? '#1F2328' : '#E6EDF3'; }

  /* 两套阈值：
     · 整页与主题反档 → 0.5，凡是反着来的都翻；
     · 整页与主题同档 → 只收拾「明显出格」的局部（深色页里一块纯白卡片、
       白页里一段接近黑的字），不然会把深绿按钮、白字标题这类合理搭配也翻掉。 */
  function wrongBg(c, dark) {
    var l = lum(c);
    var cut = coloredFlip ? 0.5 : (dark ? 0.80 : 0.20);
    return dark ? l > cut : l < cut;
  }

  function wrongFg(c, dark) {
    var l = lum(c);
    var cut = coloredFlip ? 0.5 : (dark ? 0.20 : 0.80);
    return dark ? l < cut : l > cut;
  }

  function set(el, prop, val) {
    try { el.style.setProperty(prop, val, 'important'); } catch (e) { }
  }

  var SKIP = /^(IMG|SVG|VIDEO|CANVAS|IFRAME|PICTURE|SOURCE|TRACK|BR|HR|OPTION|PATH|G|DEFS)$/;

  /**
   * 逐元素重上色。
   *
   * `html` / `body` / `a` 不在这里处理：它们由基础覆盖表统一给色，
   * 否则刚写进去的主题色会立刻被当成「反着来」再翻一次。
   */
  /**
   * 彩色（品牌绿按钮、蓝色徽章…）要不要翻转，取决于**整页**本来跟主题同不同档：
   * 浅色页面上的深绿按钮本身是合理的，不该因为「在浅色主题下它偏暗」就被提亮；
   * 只有整页是反的时候（深色主题打开白底站）才把彩色一起翻。
   */
  var coloredFlip = true;

  function recolor(dark) {
    var els = document.querySelectorAll('body, body *');
    var n = Math.min(els.length, MAX_EL);
    var got = false;
    for (var i = 0; i < n; i++) {
      var el = els[i];
      var tag = el.tagName;
      if (tag === 'BODY' || tag === 'HTML') continue;
      if (SKIP.test(tag) || el.hasAttribute(TAG)) continue;

      var cs;
      try { cs = window.getComputedStyle(el); } catch (e) { continue; }

      var bg = parse(cs.backgroundColor);
      var opaque = !!(bg && bg.a > 0.05);
      /* 只翻**中性**底色：品牌色（绿按钮、蓝 banner、黄 Doante）一律保留原样 ——
         那些块的文字色是页面照着它自己的底色配好的，连底一起翻只会配出
         「浅蓝字压浅蓝块」这种更糟的组合。 */
      var bgNeutral = opaque && chromaOf(bg) < 0.08;
      var touched = false, newBg = null;

      if (opaque && bgNeutral && wrongBg(bg, dark)) {
        newBg = map(bg, dark, true);
        set(el, 'background-color', newBg);
        touched = true;
      }
      /* 浅色渐变铺满整块时只换背景色看不出来 —— 它压在底色上面。
         只在「这块底色本来就要被翻」时才撤，避免把彩色 banner 拍平 */
      if (newBg && dark && cs.backgroundImage && cs.backgroundImage !== 'none'
              && /gradient/i.test(cs.backgroundImage)) {
        set(el, 'background-image', 'none');
      }

      var fg = parse(cs.color);
      /* 自家底色是彩色的（绿按钮、黄 banner）：对比是页面配好的，字一个都不动 */
      var ownColoredBg = opaque && chromaOf(bg) >= 0.08;
      if (tag === 'A' && !ownColoredBg) {
        /* 普通链接统一给主题链接色；「按钮样式」的链接有自己的底色，不动 */
        var themeLink = (dark ? DARK : LIGHT).link;
        if (coloredFlip || wrongFg(fg || { r: 0, g: 0, b: 0 }, dark)) {
          set(el, 'color', themeLink);
          touched = true;
        }
        if (touched) { el.setAttribute(TAG, ''); got = true; }
        continue;
      }
      if (fg && !ownColoredBg) {
        var fgNeutral = chromaOf(fg) < 0.08;
        /* 彩色文字只在「明显看不清」时才动（深蓝字压深底 / 浅黄字压白底） */
        var tooDark = dark && lum(fg) < 0.35;
        var tooLight = !dark && lum(fg) > 0.78;
        var want = null;
        if (wrongFg(fg, dark) && (fgNeutral || tooDark || tooLight)) {
          want = map(fg, dark, false);
        }
        /* 底换过了：字必须压得住新底，哪怕它本来不算「反着来」
           （浅灰字压在刚变黑的卡片上就是这一种） */
        if (newBg) {
          var bl = lum(parse(newBg));
          var cur = want ? parse(want) : fg;
          if (Math.abs(lum(cur) - bl) < 0.30) want = textOn(bl);
        }
        if (want) {
          set(el, 'color', want);
          touched = true;
        }
      }
      if (touched) {
        el.setAttribute(TAG, '');
        got = true;
      }
    }
    return got;
  }

  /** 页面本来偏浅还是偏深：只看原生描过的底色（第一次调用时记录） */
  function measureLight() {
    var el = document.body || document.documentElement;
    while (el) {
      var c = parse(window.getComputedStyle(el).backgroundColor);
      if (c && c.a > 0.05) return lum(c) > 0.5;
      el = el.parentElement;
    }
    return true;
  }

  function baseCss(dark, seeThrough) {
    var c = dark ? DARK : LIGHT;
    var plate = seeThrough
      ? (dark ? 'rgba(13,17,23,.92)' : 'rgba(255,255,255,.94)')
      : c.bg;
    return 'html{background:' + (seeThrough ? 'transparent' : c.bg) +
      ' !important;color-scheme:' + (dark ? 'dark' : 'light') + ' !important}' +
      'body{background-color:' + plate + ' !important;color:' + c.fg + ' !important}';
  }

  /**
   * 不做「先判页面是深是浅、一致就跳过」：判断要读计算样式，而计算样式里
   * 已经有上一趟写进去的颜色 —— 深色主题下第二趟会把页面判成深色、认定
   * 「已经一致」，把刚上的色又撤回去。
   *
   * 直接按主题重上色：本来就同档的颜色不满足 wrong()，一个都不会被改，
   * 所以「页面自带主题且与主题一致」这种情况依旧是零改动。
   */
  function apply(mode, seeThrough) {
    var dark = mode === 'dark';
    if (origLight === null) origLight = measureLight();
    coloredFlip = (origLight === dark);      // 整页与主题**反档**时才翻彩色
    var st = document.getElementById(STYLE_ID);
    if (!st) {
      st = document.createElement('style');
      st.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(st);
    }
    st.textContent = baseCss(dark, !!seeThrough);
    return recolor(dark);
  }

  var mode = 'dark', through = false, runs = 0, timer = null;

  function rerun() {
    if (runs >= 6) return;                 // 无限滚动的页面别一直扫
    runs++;
    recolor(mode === 'dark');
  }

  function watch() {
    if (!window.MutationObserver || !document.body) return;
    var mo = new MutationObserver(function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(rerun, 700);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  window.__glFit = function (m, seeThrough) {
    try {
      mode = m === 'light' ? 'light' : 'dark';
      through = !!seeThrough;
      window.__glFitForced = apply(mode, through);
      /* 首帧护栏（browser-firstpaint.js）把 body 藏起来了：这一趟上色完就放行，
         用户看到的第一帧已经是适配过的配色。护栏不存在时这里是空操作。 */
      window.__glFitDone = true;
      try { if (window.__glReveal) window.__glReveal(); } catch (e) { }
      /* 懒加载 / 骨架屏：首屏之后才铺的内容再补一次 */
      setTimeout(function () { try { apply(mode, through); } catch (e) { } }, 600);
      if (window.__glFitForced) watch();
    } catch (e) { }
  };

  window.__glFitV = 2;
})();
