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
  var CHUNK = 900;            // 一趟最多检查多少个元素：够快，剩下的分批在后台扫完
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

  /**
   * 渐变也算「底色」。
   *
   * `background-color:transparent` + `background-image:linear-gradient(#fafafe,#f0f0fc)`
   * 是白底站页头最常见的写法（zm94.com/lite 顶部那条就是），只改背景色根本压不住 ——
   * 渐变画在颜色**上面**。所以这里把渐变里的**中性色标**逐个换成主题档位，
   * 保持渐变的方向与层次，只是把颜色换掉。
   *
   * 三条保护：
   *   · 彩色色标一律不动（绿色按钮的渐变、品牌蓝的背景条，对比是页面自己配的）；
   *   · alpha ≤ 0.05 的色标跳过（`transparent` 那头要保持透明，否则渐变会变成硬边）；
   *   · 半透明色标保留 alpha（白纱压图片的情况不会被拍成实心色块）。
   *
   * @returns {string|null} 换过的渐变；一个色标都不用换时返回 null（调用方据此跳过）
   */
  function mapGradient(str, dark) {
    var changed = false;
    var out = str.replace(/rgba?\(([^)]+)\)/gi, function (all, body) {
      var c = parse('rgb(' + body + ')');
      if (!c || c.a <= 0.05) return all;
      if (chromaOf(c) >= 0.08) return all;         // 彩色色标：保留
      if (!wrongBg(c, dark)) return all;           // 这一档在当前主题里不算「反着来」
      var m = parse(map(c, dark, true));
      if (!m) return all;
      changed = true;
      return c.a < 0.95
        ? 'rgba(' + m.r + ',' + m.g + ',' + m.b + ',' + c.a + ')'
        : 'rgb(' + m.r + ',' + m.g + ',' + m.b + ')';
    });
    return changed ? out : null;
  }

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

  /**
   * 逐元素重上色（一趟只扫 `budget` 个，剩下的交给 drain 分批扫完）。
   *
   * 为什么要分批：一页 5000+ 元素很常见（zm94.com/lite 有 5540 个），一次性
   * 全扫要 100ms 以上，正好压在「第一帧该出现」的时候，用户看到的就是卡。
   * 现在先扫**屏幕附近**的一批（首屏立刻正确），其余元素在后台一小段一小段补，
   * 每段之间让出主线程。
   *
   * 看过的元素一律打 TAG（改没改都打）：不打的话下一趟又会重新算它，
   * 预算就永远花在同一批「本来就对」的元素上，后面的永远轮不到。
   *
   * @param {number} budget  这一趟最多检查多少个元素
   * @param {boolean} onScreenOnly  只处理视口附近的（首屏优先）
   * @returns {{got:boolean, more:boolean}} 有没有真的改过、还有没有没扫到的
   */
  function recolor(dark, budget, onScreenOnly) {
    var els = document.querySelectorAll('body, body *');
    var n = els.length;
    var got = false, more = false, seen = 0;
    var vh = window.innerHeight || 800;
    for (var i = 0; i < n; i++) {
      var el = els[i];
      if (el.hasAttribute(TAG)) continue;
      var tag0 = el.tagName;
      if (tag0 === 'BODY' || tag0 === 'HTML' || SKIP.test(tag0)) {
        el.setAttribute(TAG, '');          // 这些永远不用改，打标省掉以后的重复判断
        continue;
      }
      if (onScreenOnly) {
        var rb = el.getBoundingClientRect();
        if (rb.top > vh * 2 || rb.bottom < -vh) { more = true; continue; }
      }
      if (seen >= budget) { more = true; break; }
      seen++;
      if (recolorOne(el, dark)) got = true;
    }
    return { got: got, more: more };
  }

  /**
   * 单个元素重上色。调用前保证它没有 TAG（否则会重复翻）。
   * @returns {boolean} 有没有真的写进样式
   */
  function recolorOne(el, dark) {
    var tag = el.tagName;
    var cs;
    try { cs = window.getComputedStyle(el); } catch (e) { el.setAttribute(TAG, ''); return false; }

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
    /* 渐变铺满整块时只换背景色看不出来 —— 它压在底色上面（见 mapGradient） */
    var bi = cs.backgroundImage;
    if (bi && bi !== 'none' && /gradient/i.test(bi)) {
      var g = mapGradient(bi, dark);
      if (g) { set(el, 'background-image', g); touched = true; }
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
      el.setAttribute(TAG, '');
      return touched;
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
    el.setAttribute(TAG, '');
    return touched;
  }

  /**
   * 对一棵新插入的子树立刻上色。
   *
   * <p>为什么必须「立刻」而不是等去抖：MutationObserver 的回调在**当前任务结束、
   * 渲染之前**作为微任务跑，所以在这里写进去的颜色会跟着这一帧一起画出来 ——
   * 用户根本看不到「白着出现再变暗」。之前去抖 300ms，页面边流边渲染时就是
   * 一段一段的白，那正是「又闪白」的来源。
   */
  function recolorTree(root, dark) {
    if (!root || root.nodeType !== 1) return;
    var n = 0;
    if (!root.hasAttribute(TAG)) recolorOne(root, dark);
    if (!root.querySelectorAll) return;
    var list = root.querySelectorAll('*');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.hasAttribute(TAG)) continue;
      var tag = el.tagName;
      if (tag === 'BODY' || tag === 'HTML' || SKIP.test(tag)) { el.setAttribute(TAG, ''); continue; }
      recolorOne(el, dark);
      if (++n > 500) return;              // 一次插入太多：剩下的交给 drain/去抖
    }
  }

  /**
   * 把没扫到的元素在后台补完：每 16ms 一段、一段 CHUNK 个，最多再花 4 秒。
   *
   * 4 秒是给自己上的闸 —— 无限滚动的页面（每滚一段就长出新 DOM）不能一直扫，
   * 后续增量由 MutationObserver 接手。
   */
  var draining = 0;
  function drain(dark) {
    var token = ++draining;
    var t0 = Date.now();
    (function step() {
      if (token !== draining) return;
      if (Date.now() - t0 > 4000) return;
      var r;
      try { r = recolor(dark, CHUNK, false); } catch (e) { return; }
      if (r.more) setTimeout(step, 16);
    })();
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
    /* body 不在 recolor 的遍历范围里（它的底色由上面那张基础覆盖表管），
       但它也可能用渐变当底色 —— 单独按同一套规则换一次 */
    try {
      var bEl = document.body;
      if (bEl) {
        var bbi = window.getComputedStyle(bEl).backgroundImage;
        if (bbi && bbi !== 'none' && /gradient/i.test(bbi)) {
          var bg2 = mapGradient(bbi, dark);
          if (bg2) set(bEl, 'background-image', bg2);
        }
      }
    } catch (e) { }
    /* 首屏优先：屏幕附近的一批先处理（这一趟决定「放行」时长），
       其余元素 drain 在后台补完 */
    var first;
    try { first = recolor(dark, CHUNK, true); } catch (e) { first = { got: false, more: true }; }
    drain(dark);
    return first.got;
  }

  var mode = 'dark', through = false, runs = 0, timer = null;

  function rerun() {
    if (runs >= 24) return;                // 无限滚动的页面别一直扫（24 趟 ≈ 十几秒）
    runs++;
    recolor(mode === 'dark', CHUNK, false);
  }

  /**
   * 盯着 DOM 变化。
   *
   * 新插入的节点**当场**上色：MutationObserver 的回调是微任务，跑在「当前任务结束、
   * 渲染之前」，所以这一帧画出来就已经是适配后的颜色 —— 页面边流边渲染、框架重新
   * 渲染整块列表，都不会再出现「白着出现、过一会儿才变暗」。
   *
   * 去抖的全量补扫留着兜另外两类变化：class/style 被站内脚本原地改掉、
   * 以及一次插入太多（>500 个节点）没来得及处理完的部分。
   */
  function watch() {
    if (!window.MutationObserver || !document.body) return;
    var mo = new MutationObserver(function (muts) {
      var n = 0;
      for (var i = 0; i < muts.length; i++) {
        var add = muts[i].addedNodes;
        for (var j = 0; j < add.length; j++) {
          var nd = add[j];
          if (!nd || nd.nodeType !== 1) continue;
          try { recolorTree(nd, mode === 'dark'); } catch (e) { }
          if (++n > 40) break;
        }
        if (n > 40) break;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(rerun, 300);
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
      /* 懒加载 / 骨架屏 / 站内 JS 建出来的浮层（底部导航、toast、弹出面板都是
         页面跑起来以后才插进 DOM 的）：几个时间点各补一次，别等 MutationObserver
         那 300ms 去抖和「最多 24 趟」的限制轮到自己。 */
      setTimeout(function () { try { apply(mode, through); } catch (e) { } }, 600);
      setTimeout(function () { try { apply(mode, through); } catch (e) { } }, 1500);
      setTimeout(function () { try { apply(mode, through); } catch (e) { } }, 3500);
      /* 无条件装观察器：第一趟「一个都没改」不代表以后不用改 ——
         首屏本来就同档的页面，后面流进来的卡片照样是白底。 */
      watch();
    } catch (e) { }
  };

  window.__glFitV = 2;
})();
