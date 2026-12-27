/* ============================================================
 * browser-translate.js — 内置浏览器的「整页翻译」（v2，按《翻译规则》重构）
 *
 * 这一份是**注入到第三方网页里**跑的（WebViewActivity 在 onPageStarted +
 * onPageFinished 各注入一次），所以：
 *   · 不能依赖 App 的 Store / I18n / UI / API —— 这里什么都没有；
 *   · 只认两个东西：原生注入的 `GitLiteTr`（请求翻译 / 上报状态）与
 *     全局 `window.__glTr`（本文件自己的入口）；
 *   · 只改文本节点的 nodeValue，不动 DOM 结构、不插标签 —— 页面里的
 *     点击、长按、滚动、折叠都不会被破坏。
 *
 * 采集规则（《翻译规则》「不翻译内容」那一段）：以下内容在采集阶段直接
 * 跳过，不生成翻译单元 ——
 *   · 仓库文件目录区域：文件名、目录名、路径（.react-directory-filename-column 等）
 *   · 代码块：pre / code / .blob-code
 *   · 标识符：SHA、版本号、URL、用户名、仓库名（混合单元里由引擎层用占位符保留）
 *   · 相对时间：<relative-time>
 *   · 编程语言名
 *   · 应用面板 / 导航栏：nav、.AppHeader、.tree-view
 *
 * 流式加载：MutationObserver 监听 childList + characterData，同一帧内的多次
 * 变更合并成一次采集；只处理新增节点，已标 data-translated="true" 的不再处理；
 * 视口外的内容用 IntersectionObserver 推迟（先翻用户看得见的那一块）。
 *
 * 翻译本身不在这里做：文字按批交给原生（GitLiteTr.request），原生转给主界面
 * 那份 translate.js（分流规则、限速、占位符、缓存、配额只有一份实现），
 * 译完再回到这边落地（window.__glApply）。
 * ============================================================ */
(function () {
  'use strict';
  if (window.__glTr) return;

  /* 跳过的标签：脚本、样式、代码块、输入类、可编辑区 */
  var SKIP_TAG = /^(SCRIPT|STYLE|NOSCRIPT|PRE|CODE|KBD|SAMP|TEXTAREA|INPUT|SELECT|OPTION|SVG|CANVAS|IFRAME)$/;
  /* 跳过的结构：导航 / 应用面板 / 文件目录 / 代码块 / 相对时间 / 已翻过 */
  var SKIP_SEL = 'nav, .AppHeader, .tree-view, .blob-code, .blob-code-inner,' +
    ' .react-directory-filename-column, .react-directory-row, .react-directory-filename,' +
    ' relative-time, .no-translate, .notranslate, [data-no-translate],' +
    ' [data-translated="true"], [contenteditable="true"], [contenteditable=""]';

  /* 不值得送翻的整段文本：URL / 邮箱 / sha / 路径 / 版本号 / 相对时间 / 语言名 */
  var URL_RE = /^(https?:\/\/|www\.)\S+$/i;
  var MAIL_RE = /^\S+@\S+\.\S+$/;
  var SHA_RE = /^[0-9a-f]{7,40}$/i;
  var PATH_RE = /^[\w.@-]+(\/[\w.@-]+)+\/?$/;
  var VER_RE = /^v?\d+(\.\d+){1,3}(-[0-9A-Za-z.]+)?$/;
  var AGO_RE = /^(\d+\s+(seconds?|s|minutes?|m|hours?|h|days?|d|weeks?|w|months?|years?|y)\s*ago|just now|now|yesterday|seconds?|minutes?|hours?|days?)$/i;
  var LANG_RE = /^(actionscript|ada|assembly|bash|c|c\+\+|c#|clojure|cmake|cobol|coffee(script)?|crystal|css|d|dart|dockerfile|elixir|erlang|f#|fortran|go|gradle|groovy|haskell|html|java|javascript|julia|jupyter(\s?notebook)?|kotlin|lua|matlab|nim|nix|objective-c|ocaml|pascal|perl|php|powershell|prolog|python|r|racket|ruby|rust|scala|scheme|shell|smalltalk|solidity|sql|svelte|swift|tcl|typescript|vb\.?net|vue|vue\.js|zig)$/i;

  var BATCH_ITEMS = 40;        // 一批最多几段（与引擎层一致）
  var BATCH_CHARS = 4000;      // 一批最多几个字符
  var MAX_NODES = 1200;        // 一页最多送几段
  var REST_DELAY = 1200;       // 视口外的内容推迟这么久才送

  var seq = 0;
  var pending = {};            // batchId → 回调
  var jobs = [];               // 已落地的 {node, orig}
  var recs = [];               // 待送 {node, text, orig, at, sent}
  var tracked = new WeakSet(); // 已登记过的文本节点（characterData 去重）
  var busy = false;
  var shown = false;
  var enabled = false;     // 本页是否开着翻译：原生每换一页都把按钮复位，默认关
  var toldEmpty = false;   // 「这一页没正文可翻」只报一次
  var everOk = false;      // 这一页成功落地过译文没有：失败提示只在从没成功过时打扰用户
  var force = false;       // 手动点「翻译」时置 true：不等 REST_DELAY
  var restTimer = 0;
  var scanTimer = 0;
  var io = null;
  var applyN = {};             // 文本 → {t0,n}：同一段文字最近落地了几次
  var applyCool = {};          // 文本 → 到什么时候为止不再翻（页面会自己重画的就别翻了）
  var outSet = {};             // 我们产出的译文：整块重画回来的别当新内容再翻一遍
  var APPLY_WIN = 6000, APPLY_MAX = 4, APPLY_HOLD = 300000;

  /* ---------------- 文本筛选 ---------------- */
  function okText(s) {
    if (!s) return false;
    var t = s.trim();
    if (t.length < 2) return false;
    if (!/[A-Za-z\u00c0-\u024f\u0400-\u04ff\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(t)) return false;
    if (URL_RE.test(t) || MAIL_RE.test(t) || SHA_RE.test(t) || PATH_RE.test(t) ||
      VER_RE.test(t) || AGO_RE.test(t)) return false;
    if (t.length <= 20 && LANG_RE.test(t)) return false;
    return true;
  }
  function blocked(node) {
    var p = node.parentNode;
    if (!p || !p.nodeName) return true;
    if (SKIP_TAG.test(p.nodeName.toUpperCase())) return true;
    if (p.isContentEditable) return true;
    try { if (p.closest && p.closest(SKIP_SEL)) return true; } catch (e) { }
    return false;
  }

  /* ---------------- 采集 ---------------- */
  function observe(node) {
    if (io && node.parentElement) {
      try { io.observe(node.parentElement); } catch (e) { }
    }
  }
  function push(node) {
    if (tracked.has(node)) return false;
    var s = node.nodeValue;
    if (!okText(s)) return false;
    if (applyCool[s.trim()] > Date.now()) return false;
    if (outSet[s.trim()]) return false;
    tracked.add(node);
    recs.push({ node: node, text: s.trim(), orig: s, at: Date.now(), sent: false, try: 0 });
    observe(node);
    if (recs.length >= MAX_NODES) return true;
    return true;
  }
  function scan(root) {
    if (!root) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    var n, count = 0;
    while ((n = walker.nextNode())) {
      if (blocked(n)) continue;
      push(n);
      if (++count > MAX_NODES || recs.length >= MAX_NODES) break;
    }
  }
  function scanAll() {
    scan(document.body || document.documentElement);
    kick();
  }

  /* ---------------- 视口优先 ---------------- */
  function setupIO() {
    if (!window.IntersectionObserver) return;
    io = new IntersectionObserver(function (entries) {
      var hit = false;
      for (var i = 0; i < entries.length; i++) {
        if (!entries[i].isIntersecting) continue;
        var el = entries[i].target;
        for (var j = 0; j < recs.length; j++) {
          if (!recs[j].sent && recs[j].node.parentElement === el) { recs[j].at = 0; hit = true; }
        }
      }
      if (hit) kick();
    }, { rootMargin: '120px 0px' });
  }

  /* ---------------- 送翻 ---------------- */
  function takeBatch() {
    var now = Date.now(), picked = [], rest = [];
    /* 视口内的（at=0 表示已被 IO 提前）先走；其余等 REST_DELAY 再走。
       手动点翻译时 force=true：不再等，按页面顺序整页走。 */
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      if (r.sent) continue;
      if (r.at === 0) { if (picked.length < BATCH_ITEMS) picked.push(r); }
      else if (force || now - r.at >= REST_DELAY) rest.push(r);
    }
    if (!picked.length) picked = rest.slice(0, BATCH_ITEMS);
    /* 按字符数再切一刀 */
    var out = [], chars = 0;
    for (var k = 0; k < picked.length; k++) {
      if (out.length && chars + picked[k].text.length > BATCH_CHARS) break;
      out.push(picked[k]);
      chars += picked[k].text.length;
    }
    for (var m = 0; m < out.length; m++) out[m].sent = true;
    force = false;
    return out;
  }
  /* 还在等 REST_DELAY 的（或者根本没收进来的）还有没有 */
  function waiting() {
    var n = 0;
    for (var i = 0; i < recs.length; i++) if (!recs[i].sent) n++;
    return n;
  }

  function request(texts) {
    return new Promise(function (resolve) {
      if (!window.GitLiteTr || typeof window.GitLiteTr.request !== 'function') { resolve(null); return; }
      var id = 'b' + (++seq) + '-' + Date.now();
      var timer = setTimeout(function () {
        if (pending[id]) { delete pending[id]; resolve(null); }
      }, 30000);                        // 30 秒没回来就当这批失败，原文留着
      pending[id] = function (arr) { clearTimeout(timer); resolve(arr); };
      try { window.GitLiteTr.request(id, JSON.stringify(texts)); }
      catch (e) { clearTimeout(timer); delete pending[id]; resolve(null); }
    });
  }

  window.__glApply = function (id, arr) {
    var cb = pending[id];
    if (!cb) return;
    delete pending[id];
    try { cb(arr); } catch (e) { }
  };

  function put(node, text, orig) {
    if (!node || !text) return false;
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(orig);
    var head = m ? m[1] : '';
    var tail = m ? m[3] : '';
    try {
      node.nodeValue = head + text + tail;
      outSet[(head + text + tail).trim()] = 1;
      /* 规则要求：已翻节点标 data-translated="true"，下次采集不再处理 */
      var p = node.parentElement;
      if (p && p.childNodes && p.childNodes.length === 1) p.setAttribute('data-translated', 'true');
      return true;
    } catch (e) { return false; }
  }

  /* 同一段文字六秒内落地超过 4 次：页面在把译文重画回原文（React/Vue 那种），
     再翻也只是陪着它抖，直接按住 5 分钟。 */
  function bumpText(t) {
    var now = Date.now(), r = applyN[t];
    if (!r || now - r.t0 > APPLY_WIN) { applyN[t] = { t0: now, n: 1 }; return; }
    if (++r.n > APPLY_MAX) { applyCool[t] = now + APPLY_HOLD; applyN[t] = null; }
  }

  function kick() {
    if (!enabled) return;        // 没点过「译」：只采集，不发请求
    if (busy) return;
    var b = takeBatch();
    if (!b.length) {
      /* 没有可送的：如果还有在等时间窗的（或 IO 没上报的），到点再来一次。
         ——没有这行的后果是「点了翻译，半天没动静」，视口判定一失手就卡住。 */
      if (waiting() && !restTimer) {
        restTimer = setTimeout(function () { restTimer = 0; kick(); }, REST_DELAY);
      } else if (enabled && !waiting() && !toldEmpty && !everOk && !shown) {
        /* 整页确实没有可翻的正文：告一声，别让用户对着一个「原」字干等 */
        toldEmpty = true;
        notify('empty');
        stop();                    // 没东西可翻：顺手把状态收回去，按钮别停在「原」上
      }
      return;
    }
    busy = true;
    notify(enabled);          // 开着就保持「原」：原来这里固定 notify(false)，点一下按钮又弹回「译」
    request(b.map(function (r) { return r.text; })).then(function (arr) {
      busy = false;
      if (!enabled) {                        // 这批回来时已经关掉了
        for (var k0 = 0; k0 < b.length; k0++) b[k0].sent = true;
        return;
      }
      var failed = 0;
      if (arr && arr.length === b.length) {
        for (var i = 0; i < b.length; i++) {
          if (applyCool[b[i].text] > Date.now()) continue;   // 这段一直被打回去，别再碰
          if (arr[i] && arr[i] !== b[i].text && put(b[i].node, arr[i], b[i].orig)) {
            jobs.push({ node: b[i].node, orig: b[i].orig });
            bumpText(b[i].text);
          } else if (arr[i] === b[i].text && b[i].try < 2) {
            /* 回来的还是原文：这一段这次没翻成（引擎在退避 / 密钥刚填上 / 时段限流）。
               以前直接标成「已送」，整页就那样停在英文上，用户只会觉得「翻译没生效」。
               放开重试，最多两次，靠 takeBatch 的 REST_DELAY 自然拉开间隔。 */
            b[i].try++;
            b[i].sent = false;
          } else if (arr[i] === b[i].text && /[A-Za-z]/.test(b[i].text)) {
            /* 重试也拿不回来，而且这一段本来是该翻的外文：算一次真失败。
               已经是目标语言的段落（纯中文页）不算 —— 否则一页中文也会报「没翻成」。 */
            failed++;
          }
        }
      } else {
        /* 这一批没回来：标记成已送，别再无限重试（页面留原文） */
        for (var j = 0; j < b.length; j++) b[j].sent = true;
        notify('fail');
      }
      shown = jobs.length > 0;
      if (shown) { everOk = true; notify('on'); }
      else if (!everOk && failed >= Math.max(2, Math.ceil(b.length / 2))) {
        /* 半数以上都没翻成才说 —— 一页里只有「Sign in」这类短标签原样返回时别惊动用户 */
        notify('fail'); toldEmpty = true;
      }
      else notify('on');
      setTimeout(kick, 40);    });
  }

  function restore() {
    for (var i = 0; i < jobs.length; i++) {
      try {
        jobs[i].node.nodeValue = jobs[i].orig;
        var p = jobs[i].node.parentElement;
        if (p && p.getAttribute && p.getAttribute('data-translated') === 'true') p.removeAttribute('data-translated');
        tracked.delete(jobs[i].node);
      } catch (e) { }
    }
    /* 页面被重画过的节点已经不在 jobs 里，标记还挂在它们的父元素上：整页扫一遍清掉 */
    try {
      var left = document.querySelectorAll('[data-translated="true"]');
      for (var j = 0; j < left.length; j++) left[j].removeAttribute('data-translated');
    } catch (e) { }
    jobs = [];
    recs = [];
    tracked = new WeakSet();
    shown = false;
    notify(false);
  }

  function notify(st) {
    try {
      if (window.GitLiteTr && typeof window.GitLiteTr.state === 'function') {
        window.GitLiteTr.state(st === true ? 'on' : (st === false ? 'off' : st));
      }
    } catch (e) { }
  }

  /* ---------------- 监听：同一帧内的变更合并成一次采集 ---------------- */
  function watch() {
    if (!window.MutationObserver || !document.body) return;
    var mo = new MutationObserver(function (records) {
      var dirty = false;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'characterData') {
          /* 自己写回去的不算新内容 */
          if (r.target && !tracked.has(r.target) && okText(r.target.nodeValue)) {
            push(r.target); dirty = true;
          }
          continue;
        }
        for (var j = 0; j < r.addedNodes.length; j++) {
          var n = r.addedNodes[j];
          if (!n) continue;
          if (n.nodeType === 3) { if (push(n)) dirty = true; }
          else if (n.nodeType === 1) {
            if (n.matches && n.matches(SKIP_SEL)) continue;
            scan(n); dirty = true;
          }
        }
      }
      if (dirty) {
        clearTimeout(scanTimer);
        scanTimer = setTimeout(kick, 60);      // 合并同一帧
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    setupIO();
    scanAll();
    watch();
    /* 页面是 SPA，路由切换会整块重建：再补一次全量扫描 */
    var lastUrl = location.href;
    setInterval(function () {
      if (location.href !== lastUrl) { lastUrl = location.href; recs = []; setTimeout(scanAll, 200); }
    }, 800);
  }

  function stop() {
    enabled = false;
    force = false;
    clearTimeout(restTimer);
    restTimer = 0;
    restore();
  }

  window.__glTr = {
    /** 工具栏按钮：一次翻整页，再点一次还原（翻到一半也能按停） */
    toggle: function () {
      if (shown || busy) { stop(); return; }
      enabled = true;
      force = true;
      toldEmpty = false;
      everOk = false;
      notify('on');              // 点了就有反应：按钮马上变成「原」，不必等第一批回来
      scanAll();
      kick();
    },
    /** 页面换了就丢掉上一页的记录，按钮状态复位 */
    reset: function () {
      pending = {}; jobs = []; recs = []; tracked = new WeakSet();
      busy = false; shown = false; force = false; enabled = false; toldEmpty = false; everOk = false;
      clearTimeout(scanTimer); clearTimeout(restTimer); restTimer = 0;
      notify(false);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  /* 页面里也能直接调（调试用） */
  window.__glTrReady = true;
})();
