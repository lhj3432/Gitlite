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

  function clamp01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
  function srgbEncode(x) { x = clamp01(x); return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; }

  /* oklab → sRGB（Browne 的矩阵）。oklch 只是 oklab 的极坐标写法 */
  function oklabToRgb(L, a, b) {
    var l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    var m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    var s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    var l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    return {
      r: Math.round(srgbEncode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) * 255),
      g: Math.round(srgbEncode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) * 255),
      b: Math.round(srgbEncode(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s) * 255)
    };
  }

  /** 0–1 的分数：`50%` 与 `0.5` 都读成 0.5 */
  function frac(x) {
    if (x == null) return 0;
    var v = String(x).trim();
    return v.charAt(v.length - 1) === '%' ? parseFloat(v) / 100 : parseFloat(v);
  }

  function pct(x, full) {
    if (x == null) return 0;
    var v = String(x).trim();
    return v.charAt(v.length - 1) === '%' ? parseFloat(v) / 100 * full : parseFloat(v);
  }

  /**
   * 任意 CSS 颜色 → {r,g,b,a}。认不出来返回 null。
   *
   * 为什么不能只认 `rgb()`：新版 WebView 的**计算样式**会把作者写的
   * `color-mix(...)` 留成 `color(srgb 0.98 0.98 0.99 / 0.88)`、`oklch(...)`
   * 留成 `oklch(0.98 0.01 275)` —— 这两种都不是 `rgb()`，老的正则一个都读不出来，
   * 于是「读不到颜色」被当成「这一块没有底色」，页面照旧白着。
   * zm94.com/lite 顶部那条白就是这么漏掉的。
   */
  function parse(s) {
    if (!s) return null;
    s = String(s).trim();
    var low = s.toLowerCase();
    if (low === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

    /* #rgb / #rrggbb / #rrggbbaa */
    if (s.charAt(0) === '#') {
      var h = s.slice(1);
      if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
      if (h.length !== 6 && h.length !== 8) return null;
      var n = parseInt(h.slice(0, 6), 16);
      if (isNaN(n)) return null;
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255,
               a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    }

    var i = low.indexOf('(');
    if (i > 0) {
      var fn = low.slice(0, i);
      var body = low.slice(i + 1, low.lastIndexOf(')'));
      var alpha = 1;
      var sl = body.split('/');
      if (sl.length > 1) { alpha = pct(sl[1], 1); body = sl[0]; }
      var p = body.split(/[\s,]+/).filter(function (x) { return x !== ''; });
      if (fn === 'rgb' || fn === 'rgba') {
        if (p.length < 3) return null;
        var cc = { r: pct(p[0], 255), g: pct(p[1], 255), b: pct(p[2], 255),
                   a: p.length > 3 ? pct(p[3], 1) : alpha };
        return isNaN(cc.r) ? null : cc;
      }
      if (fn === 'hsl' || fn === 'hsla') {
        var hh = parseFloat(p[0]) || 0, ss = frac(p[1]), ll = frac(p[2]);
        var rgb = toRgb(((hh % 360) + 360) % 360, ss, ll);
        rgb.a = p.length > 3 ? pct(p[3], 1) : alpha;
        return rgb;
      }
      if (fn === 'oklch') {
        var L = pct(p[0], 1), C = parseFloat(p[1]) || 0, H = (parseFloat(p[2]) || 0) * Math.PI / 180;
        var o = oklabToRgb(L, C * Math.cos(H), C * Math.sin(H));
        o.a = alpha;
        return o;
      }
      if (fn === 'oklab') {
        var o2 = oklabToRgb(pct(p[0], 1), parseFloat(p[1]) || 0, parseFloat(p[2]) || 0);
        o2.a = alpha;
        return o2;
      }
      if (fn === 'color') {
        /* color(srgb 0.98 0.98 0.99 / 0.88)：分量是 0–1；
           display-p3 / a98-rgb 等按 sRGB 近似处理（只用来判明暗，够用） */
        if (p.length < 4) return null;
        var lin = p[0] === 'srgb-linear';
        function enc(v) { v = clamp01(v); return Math.round((lin ? srgbEncode(v) : v) * 255); }
        return { r: enc(parseFloat(p[1])), g: enc(parseFloat(p[2])), b: enc(parseFloat(p[3])), a: alpha };
      }
    }

    /* 具名色（white / black / rebeccapurple…）：让 canvas 归一化一次再读 */
    try {
      var cv = parse._cv;
      if (!cv) {
        cv = parse._cv = document.createElement('canvas');
        cv.width = cv.height = 1;
      }
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#010203';
      ctx.fillStyle = s;
      var out = ctx.fillStyle;
      if (!out || out === '#010203') return null;
      if (String(out).toLowerCase() === low) return null;
      return parse(out);
    } catch (e) { return null; }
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
  /** 顶层逗号切分（括号里的逗号不算） */
  function splitTop(str) {
    var out = [], d = 0, cur = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      if (ch === '(') d++;
      else if (ch === ')') d--;
      if (ch === ',' && d === 0) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out;
  }

  /** 一段渐变里的第一个 token（可能是 `rgba(…)`、`color(…)`、`oklch(…)`、`to right`、`45deg`） */
  function leadingToken(str) {
    var d = 0, i = 0;
    for (; i < str.length; i++) {
      var ch = str.charAt(i);
      if (ch === '(') d++;
      else if (ch === ')') d--;
      else if (d === 0 && (ch === ' ' || ch === '\t')) break;
    }
    return { tok: str.slice(0, i), rest: str.slice(i) };
  }

  function mapGradient(str, dark) {
    if (!str) return null;
    var open = str.indexOf('(');
    if (open < 0) return null;
    var close = str.lastIndexOf(')');
    if (close < open) return null;
    var parts = splitTop(str.slice(open + 1, close));
    var changed = false, out = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      var lead = leadingToken(seg.replace(/^\s+/, ''));
      var c = parse(lead.tok);
      /* 读不出来 / 透明的 / 彩色的 / 这一档在当前主题里本来就对 —— 一律原样 */
      if (!c || c.a <= 0.05 || chromaOf(c) >= 0.08 || !wrongBg(c, dark)) { out.push(seg); continue; }
      var t = parse(map(c, dark, true));
      if (!t) { out.push(seg); continue; }
      changed = true;
      out.push(' ' + (c.a < 0.95
        ? 'rgba(' + t.r + ',' + t.g + ',' + t.b + ',' + c.a + ')'
        : 'rgb(' + t.r + ',' + t.g + ',' + t.b + ')') + lead.rest);
    }
    if (!changed) return null;
    return str.slice(0, open + 1) + out.join(',') + ')';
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
    /* 深色这一档从 0.20 放到 0.30：`#333` 的亮度正好 0.2000，
       用 `< 0.20` 判会把这类「深灰字压深底」整片漏掉（/w/ 详情页就是这样读不出字） */
    var cut = coloredFlip ? 0.5 : (dark ? 0.30 : 0.80);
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
      /* 还没渲染出来的（display:none、收起的面板）：**不占预算、不打标**。
         不打标是因为它显示出来时得再处理；不占预算是因为这类元素很多
         （下拉菜单、隐藏弹层），占着预算会把真正该处理的元素挤到后面。 */
      var boxed = 1;
      try { boxed = el.getClientRects().length ? 1 : 0; } catch (e) { boxed = 1; }
      if (!boxed) continue;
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
    /* 还没渲染出来的（display:none、收起的面板、还没展开的页头）**不打标**：
       打了标就等于「处理过了」，等它显示出来时没人会再看它 —— 那块就永远是原色。
       这正是「首页正常、点进子页/展开页头后顶部一片白」的来路。 */
    try { if (!el.getClientRects().length) return false; } catch (e) { }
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
  /* ============================================================
   * 「量一遍再补」：从屏幕上的点反查是谁在画浅色
   *
   * 逐元素上色只能处理「读得出颜色的元素」。剩下的漏点有三类：
   *   ① 颜色读不出来（`color(srgb …)` / `oklch()` 这类新写法，见 parse 的注释）；
   *   ② 底色是渐变而色标读不出来（mapGradient 返回 null）；
   *   ③ 浅色根本不是元素画的，而是它的 `::before` / `::after` 画的。
   *
   * 这三类都表现为「一屏浅色，但每个元素的背景色都正常」。所以这里换个方向：
   * 在视口上打一张稀疏网格，用 `elementFromPoint` 找出「这一块实际是什么颜色」——
   * 从元素自己往祖先走，取第一层真正上色的（含伪元素），拼出屏幕上的实际底色。
   * 与主题反档就地把那一层改掉，伪元素的则生成一条针对它的 CSS 规则。
   *
   * 只在「放行之后」跑（护栏期间 `body` 是 visibility:hidden，命中测试全空），
   * 且与放行在同一个任务里完成，所以补出来的颜色跟着这一帧一起画，不会再闪一次。
   * ============================================================ */

  /** 某一层自己的底色（含渐变第一色标）；伪元素可指定 */
  function ownPaint(el, pseudo) {
    var cs;
    try { cs = window.getComputedStyle(el, pseudo || null); } catch (e) { return null; }
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null;
    var c = parse(cs.backgroundColor);
    if (c && c.a > 0.05) return c;
    var img = cs.backgroundImage;
    if (img && img !== 'none') {
      var m = /((?:rgba?|oklch|oklab|hsl|color)\([^)]*\))/i.exec(img);
      if (m) {
        var g = parse(m[1]);
        if (g && g.a > 0.05) return g;
      }
    }
    return null;
  }

  /** 屏幕上这一点的实际底色：自己 → 祖先，第一层真正上色的 */
  function areaPaint(el) {
    for (var i = 0; el && i < 16; i++, el = el.parentElement) {
      var p = ownPaint(el, null);
      if (p && p.a > 0.25) return { c: p, el: el, pseudo: '' };
      var ps = ownPaint(el, '::before');
      if (ps && ps.a > 0.25) return { c: ps, el: el, pseudo: '::before' };
      ps = ownPaint(el, '::after');
      if (ps && ps.a > 0.25) return { c: ps, el: el, pseudo: '::after' };
    }
    return null;
  }

  var psSeq = 0;
  function addPseudoFix(el, pseudo, dark) {
    if (!el || el.nodeType !== 1) return false;
    var key = el.getAttribute('data-gl-ps');
    if (!key) {
      key = 'p' + (++psSeq);
      el.setAttribute('data-gl-ps', key);
    }
    var st = document.getElementById('gl-fit-ps');
    if (!st) {
      st = document.createElement('style');
      st.id = 'gl-fit-ps';
      (document.head || document.documentElement).appendChild(st);
    }
    var bg = (dark ? SNAP.dark : SNAP.light).bg;
    var rule = '[data-gl-ps="' + key + '"]' + pseudo +
      '{background-color:' + bg + ' !important;background-image:none !important}';
    if (st.textContent.indexOf(rule) < 0) st.textContent += rule;
    return true;
  }

  /** 把「这一块浅色」就地改掉；改不了（是图片本身）返回 false */
  function mendOne(area, dark) {
    var el = area.el, c = area.c;
    if (!el || el.nodeType !== 1) return false;
    if (area.pseudo) return addPseudoFix(el, area.pseudo, dark);
    if (SKIP.test(el.tagName)) return false;              // 图片 / 画布：内容不是我们的
    var cs;
    try { cs = window.getComputedStyle(el); } catch (e) { return false; }
    var own = parse(cs.backgroundColor);
    if (own && own.a > 0.05) {
      /* body 在「有背景图」时是半透明底板，别把它拍成实心，否则壁纸就看不出来了 */
      if (el === document.body && through) {
        set(el, 'background-color', dark ? 'rgba(13,17,23,.92)' : 'rgba(255,255,255,.94)');
        return true;
      }
      var t = parse(map(own, dark, true));
      if (t) { set(el, 'background-color', 'rgb(' + t.r + ',' + t.g + ',' + t.b + ')'); return true; }
    }
    var bi = cs.backgroundImage;
    if (bi && bi !== 'none') {
      var g = mapGradient(bi, dark);
      if (g) { set(el, 'background-image', g); return true; }
      /* 渐变里没有一个色标读得出来：整张压成主题底色，别留着这条白带 */
      set(el, 'background-image', 'none');
      set(el, 'background-color', (dark ? SNAP.dark : SNAP.light).bg);
      return true;
    }
    /* 自己没底色、也不是伪元素：说明浅色来自更外面一层，交给下一次循环 */
    return false;
  }

  var probeTimer = null, probeRuns = 0, lastProbeAt = 0;

  /**
   * 排一次「量一遍再补」。
   *
   * 只在加载后跑三趟是不够的：站内路由（`#/w/…`）、点开的弹层、无限滚出来的卡片
   * 都是**用户后来才让它出现**的，那之后的浅色块没人管。所以这里改成事件驱动：
   * DOM 变化、hash 变化、点击、滚动停下，各排一次；限频 400ms、整页最多 80 趟，
   * 免得把主线程占住。
   */
  function probeSoon(delay) {
    if (probeRuns >= 80) return;
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = setTimeout(function () {
      probeTimer = null;
      var wait = 400 - (Date.now() - lastProbeAt);
      if (wait > 0) { probeSoon(wait); return; }
      lastProbeAt = Date.now();
      probeRuns++;
      try { probeFix(mode === 'dark'); } catch (e) { }
    }, delay == null ? 500 : delay);
  }

  /**
   * 顶部一带强制复查（不信 `data-gl-fit`、不信「这元素处理过了」）。
   *
   * 网格取样只能命中「点」上的元素，粘顶条、固定头、`::before` 画的整条底板
   * 只要取样点恰好落在它的子元素上、而子元素自己也有底色，就会被判成「正常」；
   * 而且一旦某个元素早先被打过标，后面它被站内脚本改回浅色也没人再看。
   * 这里换一种更笨但更稳的做法：把视口顶部这一带的**每一个**元素挨个查一遍，
   * 自己的底色 / 渐变 / `::before` / `::after` 只要与主题反档就改，不认标签。
   *
   * 粘顶与固定定位的条另外加一条：**一律不透明**。半透明底 + `backdrop-filter`
   * 在浅色底层上会合成出一片灰白，看起来就是「顶部白着」。
   */
  function bandFix(dark) {
    if (!document.body) return 0;
    var vh = window.innerHeight || 800, vw = window.innerWidth || 400;
    var limit = Math.min(vh * 0.45, 420);
    var all = document.body.getElementsByTagName('*');
    var fixed = 0, checked = 0, i, k;
    for (i = 0; i < all.length && checked < 280; i++) {
      var el = all[i], T = el.tagName;
      if (SKIP.test(T)) continue;
      var r;
      try { r = el.getBoundingClientRect(); } catch (e) { continue; }
      if (!r.width || !r.height) continue;
      if (r.bottom < 1 || r.top > limit) continue;
      checked++;
      var cs;
      try { cs = window.getComputedStyle(el); } catch (e) { continue; }
      var sticky = cs.position === 'fixed' || cs.position === 'sticky';
      /* 「条」才配它：整宽、不高于 220px、贴着顶上。
         固定定位的整屏遮罩（弹层底下的 .mask）也满足前两条判据，但它比 220px 高，
         这里必须排除，否则会把整页糊成一块 —— 遮罩是要透出内容的。 */
      var bandLike = r.width >= vw * 0.6 && r.height <= 220 && r.top <= 8;
      var c = parse(cs.backgroundColor);
      if (c && c.a > 0.05) {
        if (sticky && bandLike && c.a < 0.98) {
          set(el, 'background-color', (dark ? SNAP.dark : SNAP.light).bg); fixed++;
        } else {
          var l = lum(c);
          if (dark ? l > 0.62 : l < 0.18) {
            var t = parse(map(c, dark, true));
            if (t) { set(el, 'background-color', 'rgb(' + t.r + ',' + t.g + ',' + t.b + ')'); fixed++; }
          }
        }
      } else if (sticky && bandLike && el !== document.body) {
        /* 粘顶条自己是透明的：底下露出来的是谁不确定，直接补实心底 */
        set(el, 'background-color', (dark ? SNAP.dark : SNAP.light).bg); fixed++;
      }
      var bi = cs.backgroundImage;
      if (bi && bi !== 'none' && /gradient/i.test(bi)) {
        var g = mapGradient(bi, dark);
        if (g && g !== bi) { set(el, 'background-image', g); fixed++; }
      }
      for (k = 0; k < 2; k++) {
        var pn = k ? '::after' : '::before';
        var pc = ownPaint(el, pn);
        if (!pc || pc.a <= 0.25) continue;
        var pl = lum(pc);
        if (dark ? pl > 0.55 : pl < 0.2) { try { if (addPseudoFix(el, pn, dark)) fixed++; } catch (e) { } }
      }
    }
    return fixed;
  }

  function probeFix(dark) {
    if (!document.body || !document.elementFromPoint) return 0;
    var vw = window.innerWidth || 400, vh = window.innerHeight || 800;
    var list = [], i, j, fixed = 0;
    for (i = 1; i <= 8; i++) {
      for (j = 1; j <= 14; j++) {
        var el = null;
        try { el = document.elementFromPoint(Math.round(vw * i / 9), Math.round(vh * j / 15)); } catch (e) { }
        if (el && el.nodeType === 1 && list.indexOf(el) < 0 && list.length < 80) list.push(el);
      }
    }
    for (i = 0; i < list.length; i++) {
      var a = areaPaint(list[i]);
      if (!a) continue;
      var l = lum(a.c);
      var bad = dark ? l > 0.62 : l < 0.18;
      if (!bad) continue;
      try { if (mendOne(a, dark)) fixed++; } catch (e) { }
    }
    try { fixed += bandFix(dark); } catch (e) { }
    return fixed;
  }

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
    if (runs >= 60) return;                // 无限滚动的页面别一直扫（60 趟 ≈ 二十秒）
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
      probeSoon(500);
    });
    /* `attributes` 这一类是给「display:none → 显示」准备的：页头折叠、面板展开、
       路由切换都是改 class / style，不是插节点，只盯 childList 会永远等不到 */
    mo.observe(document.body, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open']
    });
    /* 站内路由 / 打开弹层 / 滚动停下：都再量一遍屏幕 */
    try {
      if (!window.__glProbeHooked) {
        window.__glProbeHooked = 1;
        window.addEventListener('hashchange', function () { probeSoon(600); }, true);
        window.addEventListener('popstate', function () { probeSoon(600); }, true);
        document.addEventListener('click', function () { probeSoon(700); }, true);
        window.addEventListener('scroll', function () { probeSoon(400); }, true);
      }
    } catch (e) { }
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
      /* 放行后再量一遍屏幕：把「读不出颜色的那几块」就地补掉。
         与放行同一个任务里完成，所以补出来的颜色也跟着这一帧画出来。 */
      try { probeFix(mode === 'dark'); } catch (e) { }
      /* 懒加载 / 骨架屏 / 站内 JS 建出来的浮层（底部导航、toast、弹出面板都是
         页面跑起来以后才插进 DOM 的）：几个时间点各补一次，别等 MutationObserver
         那 300ms 去抖和「最多 24 趟」的限制轮到自己。 */
      setTimeout(function () { try { apply(mode, through); probeFix(mode === 'dark'); } catch (e) { } }, 600);
      setTimeout(function () { try { apply(mode, through); probeFix(mode === 'dark'); } catch (e) { } }, 1500);
      setTimeout(function () { try { apply(mode, through); probeFix(mode === 'dark'); } catch (e) { } }, 3500);
      /* 无条件装观察器：第一趟「一个都没改」不代表以后不用改 ——
         首屏本来就同档的页面，后面流进来的卡片照样是白底。 */
      watch();
    } catch (e) { }
  };

  window.__glFitV = 2;
})();
