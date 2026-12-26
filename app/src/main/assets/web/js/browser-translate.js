/* ============================================================
 * browser-translate.js — 内置浏览器的「整页翻译」
 *
 * 这一份是**注入到第三方网页里**跑的（WebViewActivity 在页面加载完成后
 * evaluateJavascript 注入），所以：
 *   · 不能依赖 App 的 Store / I18n / UI / API —— 这里什么都没有；
 *   · 只认两个东西：原生注入的 `GitLiteTr`（请求翻译）与全局
 *     `window.__glTr`（本文件自己的入口）；
 *   · 只改文本节点的 nodeValue，不动 DOM 结构、不插标签 —— 页面里的
 *     点击、长按、滚动、折叠都不会被破坏。
 *
 * 翻译本身不在这里做：文字按批交给原生（GitLiteTr.request），原生转给
 * 主界面那份 translate.js（引擎顺序、Key、离合全在那边，只有一份实现），
 * 译完再回到这边落地（window.__glApply）。
 * ============================================================ */
(function () {
  'use strict';
  if (window.__glTr) return;

  /* 跳过的标签：脚本、样式、代码块、输入类、可编辑区。
     正文里的 <a> / <strong> 这些照翻 —— 它们只是行内样式。 */
  var SKIP_TAG = /^(SCRIPT|STYLE|NOSCRIPT|PRE|CODE|KBD|SAMP|TEXTAREA|INPUT|SELECT|OPTION|SVG|CANVAS|IFRAME)$/;
  /* 不值得送翻的短文本：纯数字、纯符号、纯 URL、邮箱、sha、文件路径 */
  var URL_RE = /^(https?:\/\/|www\.)\S+$/i;
  var MAIL_RE = /^\S+@\S+\.\S+$/;
  var SHA_RE = /^[0-9a-f]{7,40}$/i;
  var PATH_RE = /^[\w.@-]+(\/[\w.@-]+)+\/?$/ ;

  var BATCH_ITEMS = 40;        // 一批最多几段（与 translate.js 的 MAX_ITEMS 一致）
  var BATCH_CHARS = 4000;      // 一批最多几个字符
  var MAX_NODES = 800;         // 一页最多送几段（GitHub 的页面能到几千节点，
                               // 全送出去要翻十几批，等半天还更卡）
  var seq = 0;
  var pending = {};            // batchId → 回调
  var jobs = [];               // 本次翻译的 {node, orig}
  var busy = false;
  var shown = false;           // 是否处于「已翻」状态

  function okText(s) {
    if (!s) return false;
    var t = s.trim();
    if (t.length < 2) return false;
    if (!/[A-Za-z\u4e00-\u9fa5]/.test(t)) return false;   // 纯数字/符号
    if (URL_RE.test(t) || MAIL_RE.test(t) || SHA_RE.test(t) || PATH_RE.test(t)) return false;
    return true;
  }

  /** 收集可翻的文本节点（只看可见区域之外的也算，滚动时不用重扫） */
  function collect() {
    var out = [];
    var root = document.body || document.documentElement;
    if (!root) return out;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var p = n.parentNode;
        if (!p || !p.nodeName) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAG.test(p.nodeName.toUpperCase())) return NodeFilter.FILTER_REJECT;
        if (p.isContentEditable) return NodeFilter.FILTER_REJECT;
        /* 不看 computedStyle：几千个节点逐个取样式要按秒算，而隐藏区域的
           文本翻了也不显示，不值得为它卡住主线程。 */
        return okText(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    }, false);
    var n;
    while ((n = walker.nextNode())) {
      out.push(n);
      if (out.length >= MAX_NODES) break;
    }
    return out;
  }

  /** 把一批文本交给原生；返回 Promise<译文数组> */
  function request(texts) {
    return new Promise(function (resolve) {
      if (!window.GitLiteTr || typeof window.GitLiteTr.request !== 'function') {
        resolve(null);
        return;
      }
      var id = 'b' + (++seq) + '-' + Date.now();
      var timer = setTimeout(function () {
        if (pending[id]) { delete pending[id]; resolve(null); }
      }, 30000);                       // 30 秒没回来就当这批失败，原文留着
      pending[id] = function (arr) {
        clearTimeout(timer);
        resolve(arr);
      };
      try {
        window.GitLiteTr.request(id, JSON.stringify(texts));
      } catch (e) {
        clearTimeout(timer);
        delete pending[id];
        resolve(null);
      }
    });
  }

  /** 原生把译文送回来（由 JsBridge → WebViewActivity 调用） */
  window.__glApply = function (id, arr) {
    var cb = pending[id];
    if (!cb) return;
    delete pending[id];
    try { cb(arr); } catch (e) { }
  };

  /** 落地一条：保留原来的前后空白，只换掉有内容的中间部分 */
  function put(node, text, orig) {
    if (!node || !text) return false;
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(orig);
    var head = m ? m[1] : '';
    var tail = m ? m[3] : '';
    try {
      node.nodeValue = head + text + tail;
      return true;
    } catch (e) {
      return false;
    }
  }

  function restore() {
    for (var i = 0; i < jobs.length; i++) {
      try { jobs[i].node.nodeValue = jobs[i].orig; } catch (e) { }
    }
    jobs = [];
    shown = false;
    notify(false);
  }

  /** 告诉原生当前状态（按钮文案靠它切换「译 / 原」） */
  function notify(on) {
    try {
      if (window.GitLiteTr && typeof window.GitLiteTr.state === 'function') {
        window.GitLiteTr.state(on ? 'on' : 'off');
      }
    } catch (e) { }
  }

  function translatePage() {
    if (busy) return;
    var nodes = collect();
    if (!nodes.length) { notify(false); return; }
    busy = true;
    notify(false);

    /* 切片：按段数与字符数双重上限，别让一条正文长段落撑爆一次请求 */
    var groups = [];
    var cur = [], chars = 0;
    for (var i = 0; i < nodes.length; i++) {
      var s = nodes[i].nodeValue.trim();
      if (cur.length && (cur.length >= BATCH_ITEMS || chars + s.length > BATCH_CHARS)) {
        groups.push(cur); cur = []; chars = 0;
      }
      cur.push({ node: nodes[i], text: s, orig: nodes[i].nodeValue });
      chars += s.length;
    }
    if (cur.length) groups.push(cur);

    var left = groups.length;
    groups.forEach(function (g) {
      request(g.map(function (x) { return x.text; })).then(function (arr) {
        if (arr && arr.length === g.length) {
          for (var k = 0; k < g.length; k++) {
            /* 同一段原文不重复翻：引擎有时会把译文回成原文，那种就跳过 */
            if (arr[k] && arr[k] !== g[k].text) {
              if (put(g[k].node, arr[k], g[k].orig)) jobs.push({ node: g[k].node, orig: g[k].orig });
            }
          }
        }
        if (--left <= 0) {
          busy = false;
          shown = jobs.length > 0;
          notify(shown);
        }
      });
    });
  }

  window.__glTr = {
    /** 工具栏按钮：一次翻整页，再点一次还原 */
    toggle: function () {
      if (busy) return;
      if (shown) restore(); else translatePage();
    },
    /** 页面换了（站内跳转）就丢掉上一页的记录，按钮状态复位 */
    reset: function () {
      pending = {};
      jobs = [];
      busy = false;
      shown = false;
      notify(false);
    }
  };

  /* 页面里也能直接调（调试用） */
  window.__glTrReady = true;
})();
