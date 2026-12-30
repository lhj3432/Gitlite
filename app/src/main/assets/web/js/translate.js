/* ============================================================
 * translate.js — 翻译引擎（v2，按《翻译规则》整体重构）
 *
 * 这一版不再有「选一个引擎硬翻、谁先探通用谁」那套轮转，而是按内容分流：
 *
 *   短标签 / UI 文字（<50 字）        → 百度 → Bing（匿名网页链路）→ 保留原文
 *   中等自然语言段落（50–6000 字）    → 百度 → DeepL → Bing
 *   长段落（>6000 字 或 README 正文） → DeepL → 百度 → 保留原文
 *
 * 规则原文里的几条硬约束都在这里落地：
 *   · 结构排除先于引擎选择：文件名 / 路径 / SHA / 版本号 / URL / 用户名 /
 *     仓库名 / 相对时间 / 编程语言名 / 代码块 / 导航栏 / 文件目录区域，
 *     在采集阶段就被挡掉，不生成翻译单元；
 *   · 混合单元里的标识符先换成 ⟦PTn⟧，回来一个不少才落 DOM，
 *     少一个就丢弃这条译文（换下一个引擎或留原文）；
 *   · 缓存按 (引擎, 模型, 源语言, 目标语言, 文本哈希)，落在 B 目录
 *     （externalCacheDir/b/tr/cache.json）—— 清缓存自然带走，A 一字节不动；
 *   · 百度按 10 次/秒限速，54003 自动降速重试；DeepL 每天字符上限（默认
 *     100000），456 当天标记不可用、长文本退回百度；
 *   · Bing 走网页版匿名链路（ttranslatev3）：GET /translator 取匿名令牌
 *     （IG / IID / params_AbusePreventionHelper），再逐条 POST；不需要 Key、
 *     没有月额度，只在 429 / 验证码时当天退让。这是 MyMemory 的替代者
 *     —— MyMemory 单条只吃 500 字节、当天额度几十次就光，且回的是翻译记忆库里的旧句。
 *
 * 只在应用自己的页面里跑：内置浏览器的整页翻译已经整块移除，
 * 引擎选择 / 限速 / 占位符 / 缓存只有这一份实现。
 * ============================================================ */
(function () {
  'use strict';

  /* ================= 常量 ================= */
  var KEY_AUTO = 'gh_tr_auto';                 // 总开关，默认关
  var KEY_TARGET = 'gh_tr_target';
  var KEY_BAIDU_APPID = 'gh_tr_baidu_appid';
  var KEY_BAIDU_KEY = 'gh_tr_baidu_key';
  var KEY_DEEPL = 'gh_tr_deepl_key';
  var KEY_DEEPL_HOST = 'gh_tr_deepl_host';
  var KEY_DEEPL_USED = 'gh_tr_deepl_used';     // { m:'2026-12', n:1234 } 本月已用
  var KEY_DEEPL_DEAD = 'gh_tr_deepl_dead';     // 456 当天标记
  var KEY_BAIDU_DEAD = 'gh_tr_baidu_dead';     // 54004 当天标记
  var KEY_BING_DEAD = 'gh_tr_bing_dead';       // 429/验证码 当天标记
  var KEY_MM_DEAD = 'gh_tr_mm_dead';           // 旧 MyMemory 键：只用于清理
  var KEY_DEEPL_USAGE = 'gh_tr_deepl_usage';   // { at:ts, n, cap } 来自官方 /v2/usage
  var KEY_DEEPL_PERIOD = 'gh_tr_deepl_period';
  var KEY_MM_USED = 'gh_tr_mm_used';           // 旧 MyMemory 键：只用于清理
  var KEY_BING_USED = 'gh_tr_bing_used';       // { m:'2026-12', n:1234 } 本月送出字符（统计用，非额度）
  var KEY_BAIDU_USED = 'gh_tr_baidu_used';     // { m:'2026-12', n:1234 }
  var KEY_OFF = 'gh_tr_off';                   // ['deepl'] 用户停用
  var KEY_MIG = 'gh_tr_v2';                    // 旧版清理由此只做一次

  /* 旧版留下的键：这一版不再读写，启动时清一次 */
  var LEGACY_KEYS = ['gh_tr_cache', 'gh_tr_reach', 'gh_tr_pick', 'gh_tr_engine',
    'gh_tr_mm_quota', 'gh_tr_mm_quota_n', 'gh_tr_order_v2', 'gh_tr_busy_timeout'];

  var CACHE_MODEL = '2';        // 路由 / 解析版本号：算法一改旧缓存即失效
  var CACHE_MAX = 3000;         // 缓存条数上限（LRU）
  var FLUSH_MS = 800;           // 落盘去抖

  var TARGETS = [
    { key: 'zh-Hans', label: window.I18n.t('简体中文'), short: window.I18n.t('中文') },
    { key: 'en', label: window.I18n.t('English（英文）'), short: window.I18n.t('英文') }
  ];
  var TARGET_DEFAULT = 'zh-Hans';

  /* 内容分级阈值（<50 短标签、50–6000 中等、>6000 长段落） */
  var LABEL_MAX = 50;
  var LONG_MIN = 6000;
  var MD_LONG_MIN = 100;      // README / 议题正文里达到这句长度就按质量敏感走 DeepL

  /* 引擎单请求上限 */
  var BAIDU_MAX_CHARS = 6000;
  var BAIDU_MAX_ITEMS = 40;
  var BAIDU_QPS_GAP = 115;    // 10 次/秒
  var DEEPL_MAX_CHARS = 3000;
  var DEEPL_MAX_ITEMS = 50;
  /* 额度：只统计、不拦。三家都不再按字符数掐断（用户要求「取消所有限额」），
     这里唯一的用途是把本月用量显示给人看。MONTH_CAP 只是面板上的分母。 */
  var MONTH_CAP = 1000000;
  var BING_MAX_CHARS = 3000;  // 单条上限（网页接口没有 Key，长文逐条发，超了就留给别的引擎）

  var REQ_TIMEOUT = 8000;
  var CHAIN_MAX = 4;          // 一条单元最多换几个引擎（含限速重试轮）

  function prefGet(k, def) {
    try {
      var v = window.Store.getJSON(k, undefined);
      if (v !== undefined && v !== null) return v;
    } catch (e) { }
    return def;
  }
  function prefSet(k, v) { try { window.Store.setJSON(k, v); } catch (e) { } }
  function prefDel(k) { try { window.Store.delJSON(k); } catch (e) { } }

  function normalizeTarget(v) {
    for (var i = 0; i < TARGETS.length; i++) if (TARGETS[i].key === v) return TARGETS[i].key;
    return TARGET_DEFAULT;
  }
  var TO = normalizeTarget(prefGet(KEY_TARGET, TARGET_DEFAULT));

  /* ================= 小工具 ================= */
  function norm(s) { return String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function today() {
    var d = new Date();
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function hash(s) {
    var h = 5381, i = s.length;
    while (i) h = (h * 33) ^ s.charCodeAt(--i);
    return (h >>> 0).toString(36);
  }
  function utf8len(s) {
    s = String(s == null ? '' : s);
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  function delay(ms) { return new Promise(function (res) { setTimeout(res, ms > 0 ? ms : 0); }); }
  function toast(msg) {
    if (window.UI && UI.toast) window.UI.toast(msg, { dedupe: 2600 });
    else console.log('[translate] ' + msg);
  }
  function icon(name, size) {
    if (typeof window.icon === 'function') {
      try { var s = window.icon(name, size || 20); if (s) return s; } catch (e) { }
    }
    return name === 'globe' ? window.I18n.t('译') : '';
  }
  function mapLimit(items, limit, fn, abort) {
    var out = new Array(items.length), i = 0, active = 0;
    return new Promise(function (resolve) {
      if (!items.length) return resolve(out);
      function next() {
        while (active < limit && i < items.length) {
          if (abort && abort()) break;
          (function (idx) {
            active++;
            Promise.resolve().then(function () { return fn(items[idx], idx); })
              .then(function (r) { out[idx] = r; }, function () { out[idx] = null; })
              .then(function () { active--; next(); });
          })(i++);
        }
        if (active === 0) resolve(out);
      }
      next();
    });
  }

  /* ================= 网络 ================= */
  var DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

  function hasBridge() {
    return !!(window.Native && typeof window.Native.http === 'function' &&
      window.Native.has && window.Native.has());
  }
  function nativeHttp(method, url, body, headers) {
    var h = { 'User-Agent': DEFAULT_UA, 'X-Hub-Reuse': '1' };
    if (headers) for (var k in headers) if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k];
    return window.Native.http(method, url, body || null, h).then(function (res) {
      if (!res || !res.status || res.status >= 400) throw new Error('HTTP ' + (res ? res.status : 0));
      return res.body || '';
    });
  }
  function fetchHttp(method, url, body, headers) {
    var init = { method: method, mode: 'cors', credentials: 'omit', headers: headers || {} };
    if (body) init.body = body;
    return fetch(url, init).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }
  function request(method, url, body, headers) {
    var run = hasBridge()
      ? nativeHttp(method, url, body, headers).catch(function () { return fetchHttp(method, url, body, headers); })
      : fetchHttp(method, url, body, headers);
    return Promise.race([run, new Promise(function (_, rej) {
      setTimeout(function () { rej(new Error(window.I18n.t('请求超时'))); }, REQ_TIMEOUT);
    })]);
  }
  function rawRequest(method, url, body, headers) {
    var h = { 'User-Agent': DEFAULT_UA };
    if (headers) for (var k in headers) if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k];
    if (hasBridge()) {
      return window.Native.http(method, url, body || null, h).then(function (res) {
        /* headers 要带回来：Bing 的匿名会话靠 set-cookie 里的 MUID 认人 */
        return { status: (res && res.status) || 0, body: (res && res.body) || '', headers: (res && res.headers) || {} };
      });
    }
    var init = { method: method, mode: 'cors', credentials: 'omit', headers: h };
    if (body) init.body = body;
    return fetch(url, init).then(function (r) {
      var hs = {};
      try { r.headers.forEach(function (v, k) { hs[k] = v; }); } catch (e) { }
      return r.text().then(function (t) { return { status: r.status, body: t, headers: hs }; });
    });
  }

  /* ================= MD5（百度签名用） ================= */
  function md5hex(str) {
    function rl(n, c) { return (n << c) | (n >>> (32 - c)); }
    function au(a, b) { return (a + b) & 0xFFFFFFFF; }
    function cmn(q, a, b, x, s2, t) { return au(rl(au(au(a, q), au(x, t)), s2), b); }
    function ff(a, b, c, d, x, s2, t) { return cmn((b & c) | (~b & d), a, b, x, s2, t); }
    function gg(a, b, c, d, x, s2, t) { return cmn((b & d) | (c & ~d), a, b, x, s2, t); }
    function hh(a, b, c, d, x, s2, t) { return cmn(b ^ c ^ d, a, b, x, s2, t); }
    function ii(a, b, c, d, x, s2, t) { return cmn(c ^ (b | ~d), a, b, x, s2, t); }
    var bytes = [], i, j;
    for (i = 0; i < str.length; i++) {
      var cp = str.charCodeAt(i);
      if (cp < 0x80) bytes.push(cp);
      else if (cp < 0x800) bytes.push(0xC0 | (cp >> 6), 0x80 | (cp & 63));
      else if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < str.length) {
        var cp2 = str.charCodeAt(++i);
        var full = 0x10000 + ((cp - 0xD800) << 10) + (cp2 - 0xDC00);
        bytes.push(0xF0 | (full >> 18), 0x80 | ((full >> 12) & 63),
          0x80 | ((full >> 6) & 63), 0x80 | (full & 63));
      } else bytes.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
    var n = bytes.length * 8, words = [];
    for (i = 0; i < bytes.length * 8; i += 8) {
      words[i >> 5] = (words[i >> 5] || 0) | (bytes[i / 8] << (i % 32));
    }
    words[n >> 5] = (words[n >> 5] || 0) | (0x80 << (n % 32));
    words[(((n + 64) >>> 9) << 4) + 14] = n;
    var a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
    for (i = 0; i < words.length; i += 16) {
      var oa = a, ob = b, oc = c, od = d;
      a = ff(a, b, c, d, words[i] | 0, 7, -680876936);
      d = ff(d, a, b, c, words[i + 1] | 0, 12, -389564586);
      c = ff(c, d, a, b, words[i + 2] | 0, 17, 606105819);
      b = ff(b, c, d, a, words[i + 3] | 0, 22, -1044525330);
      a = ff(a, b, c, d, words[i + 4] | 0, 7, -176418897);
      d = ff(d, a, b, c, words[i + 5] | 0, 12, 1200080426);
      c = ff(c, d, a, b, words[i + 6] | 0, 17, -1473231341);
      b = ff(b, c, d, a, words[i + 7] | 0, 22, -45705983);
      a = ff(a, b, c, d, words[i + 8] | 0, 7, 1770035416);
      d = ff(d, a, b, c, words[i + 9] | 0, 12, -1958414417);
      c = ff(c, d, a, b, words[i + 10] | 0, 17, -42063);
      b = ff(b, c, d, a, words[i + 11] | 0, 22, -1990404162);
      a = ff(a, b, c, d, words[i + 12] | 0, 7, 1804603682);
      d = ff(d, a, b, c, words[i + 13] | 0, 12, -40341101);
      c = ff(c, d, a, b, words[i + 14] | 0, 17, -1502002290);
      b = ff(b, c, d, a, words[i + 15] | 0, 22, 1236535329);
      a = gg(a, b, c, d, words[i + 1] | 0, 5, -165796510);
      d = gg(d, a, b, c, words[i + 6] | 0, 9, -1069501632);
      c = gg(c, d, a, b, words[i + 11] | 0, 14, 643717713);
      b = gg(b, c, d, a, words[i] | 0, 20, -373897302);
      a = gg(a, b, c, d, words[i + 5] | 0, 5, -701558691);
      d = gg(d, a, b, c, words[i + 10] | 0, 9, 38016083);
      c = gg(c, d, a, b, words[i + 15] | 0, 14, -660478335);
      b = gg(b, c, d, a, words[i + 4] | 0, 20, -405537848);
      a = gg(a, b, c, d, words[i + 9] | 0, 5, 568446438);
      d = gg(d, a, b, c, words[i + 14] | 0, 9, -1019803690);
      c = gg(c, d, a, b, words[i + 3] | 0, 14, -187363961);
      b = gg(b, c, d, a, words[i + 8] | 0, 20, 1163531501);
      a = gg(a, b, c, d, words[i + 13] | 0, 5, -1444681467);
      d = gg(d, a, b, c, words[i + 2] | 0, 9, -51403784);
      c = gg(c, d, a, b, words[i + 7] | 0, 14, 1735328473);
      b = gg(b, c, d, a, words[i + 12] | 0, 20, -1926607734);
      a = hh(a, b, c, d, words[i + 5] | 0, 4, -378558);
      d = hh(d, a, b, c, words[i + 8] | 0, 11, -2022574463);
      c = hh(c, d, a, b, words[i + 11] | 0, 16, 1839030562);
      b = hh(b, c, d, a, words[i + 14] | 0, 23, -35309556);
      a = hh(a, b, c, d, words[i + 1] | 0, 4, -1530992060);
      d = hh(d, a, b, c, words[i + 4] | 0, 11, 1272893353);
      c = hh(c, d, a, b, words[i + 7] | 0, 16, -155497632);
      b = hh(b, c, d, a, words[i + 10] | 0, 23, -1094730640);
      a = hh(a, b, c, d, words[i + 13] | 0, 4, 681279174);
      d = hh(d, a, b, c, words[i] | 0, 11, -358537222);
      c = hh(c, d, a, b, words[i + 3] | 0, 16, -722521979);
      b = hh(b, c, d, a, words[i + 6] | 0, 23, 76029189);
      a = hh(a, b, c, d, words[i + 9] | 0, 4, -640364487);
      d = hh(d, a, b, c, words[i + 12] | 0, 11, -421815835);
      c = hh(c, d, a, b, words[i + 15] | 0, 16, 530742520);
      b = hh(b, c, d, a, words[i + 2] | 0, 23, -995338651);
      a = ii(a, b, c, d, words[i] | 0, 6, -198630844);
      d = ii(d, a, b, c, words[i + 7] | 0, 10, 1126891415);
      c = ii(c, d, a, b, words[i + 14] | 0, 15, -1416354905);
      b = ii(b, c, d, a, words[i + 5] | 0, 21, -57434055);
      a = ii(a, b, c, d, words[i + 12] | 0, 6, 1700485571);
      d = ii(d, a, b, c, words[i + 3] | 0, 10, -1894986606);
      c = ii(c, d, a, b, words[i + 10] | 0, 15, -1051523);
      b = ii(b, c, d, a, words[i + 1] | 0, 21, -2054922799);
      a = ii(a, b, c, d, words[i + 8] | 0, 6, 1873313359);
      d = ii(d, a, b, c, words[i + 15] | 0, 10, -30611744);
      c = ii(c, d, a, b, words[i + 6] | 0, 15, -1560198380);
      b = ii(b, c, d, a, words[i + 13] | 0, 21, 1309151649);
      a = ii(a, b, c, d, words[i + 4] | 0, 6, -145523070);
      d = ii(d, a, b, c, words[i + 11] | 0, 10, -1120210379);
      c = ii(c, d, a, b, words[i + 2] | 0, 15, 718787259);
      b = ii(b, c, d, a, words[i + 9] | 0, 21, -343485551);
      a = au(a, oa); b = au(b, ob); c = au(c, oc); d = au(d, od);
    }
    function hx(v) {
      var out = '';
      for (j = 0; j < 4; j++) out += ('0' + ((v >> (j * 8)) & 0xFF).toString(16)).slice(-2);
      return out;
    }
    return hx(a) + hx(b) + hx(c) + hx(d);
  }

  /* ================= 百度 ================= */
  var BAIDU_API = 'https://fanyi-api.baidu.com/api/trans/vip/translate';
  function baiduAppid() {
    var v = prefGet(KEY_BAIDU_APPID, '');
    return typeof v === 'string' ? v.trim() : '';
  }
  function baiduKey() {
    var v = prefGet(KEY_BAIDU_KEY, '');
    return typeof v === 'string' ? v.trim() : '';
  }
  function baiduLang(code) {
    var c = String(code || '').toLowerCase();
    if (!c || c === 'auto') return 'auto';
    if (c.indexOf('zh') === 0) return (c.indexOf('hant') >= 0 || c === 'zh-tw' || c === 'zh-hk') ? 'cht' : 'zh';
    var table = {
      en: 'en', ja: 'jp', ko: 'kor', fr: 'fra', es: 'spa', de: 'de', ru: 'ru',
      pt: 'pt', it: 'it', ar: 'ara', th: 'th', vi: 'vie', id: 'id', nl: 'nl',
      tr: 'tr', pl: 'pl', ro: 'rom', el: 'el', hu: 'hu'
    };
    var base = c.split('-')[0];
    return table[base] || base;
  }
  function baiduErr(code, msg) {
    var c = String(code || ''), e;
    if (c === '52003' || c === '54001' || c === '90107' || c === '58000') {
      e = new Error(window.I18n.t('百度翻译拒绝访问：APP ID 或密钥不对'));
    } else if (c === '54003' || c === '54005') {
      e = new Error(window.I18n.t('百度翻译请求过于频繁，已自动降速重试'));
      e.rate = true;
    } else if (c === '54004') {
      e = new Error(window.I18n.t('百度翻译今日额度已用完'));
      e.quota = true;
    } else if (c === '58001') {
      e = new Error(window.I18n.t('百度翻译不支持这个语言方向'));
      e.dead = true;
    } else if (c === '58002') {
      e = new Error(window.I18n.t('百度翻译服务已关闭（控制台里可能没开通通用文本翻译）'));
      e.dead = true;
    } else if (c === '52001' || c === '52002') {
      e = new Error(window.I18n.t('百度翻译超时或服务异常'));
      e.rate = true;
    } else {
      e = new Error(window.I18n.t('百度翻译 ') + c + (msg ? '：' + msg : ''));
    }
    return e;
  }
  function baiduFlat(s) {
    return String(s == null ? '' : s).replace(/[\s\u200b\u200c\u200d\ufeff]+/g, '');
  }
  function baiduJoin(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (/[\u4e00-\u9fff]$/.test(a) || /^[\u4e00-\u9fff]/.test(b)) return a + b;
    return /[.。!！?？;；:：,，、…"'”’)\]）】」』》〉]\s*$/.test(a) ? a + b : a + ' ' + b;
  }
  /* 百度会把长行按句切成多条 trans_result（条目数 ≠ 请求行数）：
   * 拿每条的 src 反推它属于哪一行，拼不齐就抛错、上层对半拆批重试。 */
  function baiduAlign(list, lines) {
    var out = new Array(lines.length), row = 0, srcAcc = '', dstAcc = '';
    for (var k = 0; k < list.length; k++) {
      var it = list[k] || {};
      var dst = String(it.dst == null ? '' : it.dst);
      if (row >= lines.length) {
        out[lines.length - 1] = baiduJoin(out[lines.length - 1] || '', dst);
        continue;
      }
      srcAcc += String(it.src == null ? '' : it.src);
      dstAcc = baiduJoin(dstAcc, dst);
      if (baiduFlat(srcAcc) === baiduFlat(lines[row])) {
        out[row] = dstAcc;
        row++; srcAcc = ''; dstAcc = '';
      }
    }
    if (row >= lines.length) return out;
    if (lines.length === 1) {
      var whole = '';
      list.forEach(function (x) { whole = baiduJoin(whole, String((x && x.dst) || '')); });
      if (whole.trim()) return [whole];
    }
    var err = new Error(window.I18n.t('百度翻译返回的行对不上，已改逐行重试'));
    err.align = true;
    throw err;
  }
  var baiduNextAt = 0;
  var baiduExtraGap = 0;
  function baiduReserve() {
    var now = Date.now();
    var at = Math.max(now, baiduNextAt);
    baiduNextAt = at + BAIDU_QPS_GAP + baiduExtraGap;
    return at - now;
  }
  function baiduPost(q) {
    var appid = baiduAppid(), key = baiduKey();
    if (!appid || !key) return Promise.reject(new Error(window.I18n.t('未填写百度翻译 APP ID 或密钥')));
    var salt = String(Math.floor(Math.random() * 1e9));
    var body = 'q=' + encodeURIComponent(q) +
      '&from=auto' +
      '&to=' + encodeURIComponent(baiduLang(TO) || 'zh') +
      '&appid=' + encodeURIComponent(appid) +
      '&salt=' + salt +
      '&sign=' + md5hex(appid + q + salt + key);
    return rawRequest('POST', BAIDU_API, body, {
      'Content-Type': 'application/x-www-form-urlencoded'
    }).then(function (res) {
      var d = null;
      try { d = JSON.parse(String(res.body || '')); } catch (e) { d = null; }
      if (!d) throw new Error(window.I18n.t('百度翻译 HTTP ') + res.status);
      if (d.error_code) throw baiduErr(d.error_code, d.error_msg);
      var list = d.trans_result || [];
      if (!list.length) throw new Error(window.I18n.t('百度翻译返回空译文'));
      return list;
    });
  }
  function baiduBatch(lines, depth) {
    depth = depth || 0;
    var q = lines.join('\n');
    return delay(baiduReserve()).then(function () { return baiduPost(q); })
      .then(function (list) {
        try { return baiduAlign(list, lines); }
        catch (e) {
          if (!e || !e.align || lines.length <= 1 || depth >= 3) throw e;
          var mid = Math.ceil(lines.length / 2);
          return Promise.all([
            baiduBatch(lines.slice(0, mid), depth + 1),
            baiduBatch(lines.slice(mid), depth + 1)
          ]).then(function (p) { return p[0].concat(p[1]); });
        }
      });
  }

  /* ================= DeepL ================= */
  var DEEPL_FREE_HOST = 'https://api-free.deepl.com';
  var DEEPL_PRO_HOST = 'https://api.deepl.com';
  function deeplKey() {
    var v = prefGet(KEY_DEEPL, '');
    return typeof v === 'string' ? v.trim() : '';
  }
  function deeplHost() {
    return prefGet(KEY_DEEPL_HOST, '') === DEEPL_PRO_HOST ? DEEPL_PRO_HOST : DEEPL_FREE_HOST;
  }
  function deeplLang(code) {
    var c = String(code || '').toLowerCase();
    if (!c || c === 'auto') return '';
    if (c.indexOf('zh') === 0) return (c.indexOf('hant') >= 0 || c === 'zh-tw' || c === 'zh-hk') ? 'ZH-HANT' : 'ZH-HANS';
    if (c.indexOf('en') === 0) return 'EN-US';
    if (c.indexOf('pt') === 0) return c.indexOf('br') >= 0 ? 'PT-BR' : 'PT-PT';
    return c.split('-')[0].toUpperCase();
  }
  /* 本月用量：只做统计。旧版存的是 { d:'2026-12-27' }，月份对不上自然归零。 */
  function monthId() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
  }
  function monthUsed(key) {
    var u = prefGet(key, null), m = monthId();
    if (!u || u.m !== m || typeof u.n !== 'number') return 0;
    return u.n;
  }
  function addUsed(key, n) {
    if (!n) return;
    prefSet(key, { m: monthId(), n: monthUsed(key) + n });
  }
  function deeplSpent() { return monthUsed(KEY_DEEPL_USED); }
  /* DeepL 有官方用量接口：拿到就以服务端为准，拿不到退回本地账 */
  function deeplUsageCache() {
    var u = prefGet(KEY_DEEPL_USAGE, null);
    if (!u || typeof u.n !== 'number' || typeof u.cap !== 'number') return null;
    if (!(u.at > 0) || Date.now() - u.at > 86400000) return null;   // 超过一天作废，回落本地账
    return u;
  }
  function deeplSpentView() {
    var u = deeplUsageCache();
    return u ? u.n : deeplSpent();
  }
  function deeplCapView() {
    var u = deeplUsageCache();
    return u && u.cap > 0 ? u.cap : MONTH_CAP;
  }
  function baiduSpent() { return monthUsed(KEY_BAIDU_USED); }
  function bingSpent() { return monthUsed(KEY_BING_USED); }
  /* 服务端说「额度用完了」只封当天。各家计费周期的起始日不一样，
     按我们的自然月去封会误伤下一个月里已经重置的帐号。 */
  var DEAD_KEYS = { baidu: KEY_BAIDU_DEAD, deepl: KEY_DEEPL_DEAD, bing: KEY_BING_DEAD };
  function deadToday(k) { return prefGet(DEAD_KEYS[k], '') === today(); }
  /* 手动「启用」不是「今天免封」，只是「再给我试一次」：
     试的结果只有两种 —— 真通了（清标记、清统计、摘标签，见 noteOk）；
     又报额度（markDead 照旧封当天，标签继续挂着，引擎重新被跳过）。
     所以这里不再记任何「豁免」，只按内存里的 trial 放行这一轮调度。 */
  function trialOn(k) { return !!state.trial[k]; }
  /* 额度报错就封当天；「今日额度已用完」标签跟着这枚标记走，一直留到真调通。 */
  function markDead(k) {
    delete state.trial[k];        // 这次又失败：重试资格收回，回到「被跳过」
    prefSet(DEAD_KEYS[k], today());
  }
  function trialMark(k) { state.trial[k] = true; }
  function clearStats(k) {
    if (k === 'baidu') prefDel(KEY_BAIDU_USED);
    else if (k === 'deepl') { prefDel(KEY_DEEPL_USED); prefDel(KEY_DEEPL_USAGE); }
    else prefDel(KEY_BING_USED);
  }
  /* 调通一次：只要这家还挂着「今日额度已用完」标签、或刚被手动启用过，
     就说明额度其实还在（换了 Key / 扩了容 / 服务端提前恢复）——
     清标记、清这一家的本地记账、标签一起摘掉，当天恢复正常调度。 */
  function noteOk(k) {
    var hadTrial = trialOn(k);
    if (hadTrial) delete state.trial[k];
    var hadDead = deadToday(k);
    /* 隔天留下的旧标记也算：标签已经不显示了，但那次的统计还挂着，
       这次真调通了就一并清零。 */
    var stale = !!prefGet(DEAD_KEYS[k], '');
    if (!hadTrial && !hadDead && !stale) return false;
    prefDel(DEAD_KEYS[k]);
    clearStats(k);
    toast(hadDead ? window.tf('{s} 已恢复可用，额度统计已重置', { s: engLabel(k) })
      : window.tf('{s} 已恢复正常，额度统计已重置', { s: engLabel(k) }));
    return true;
  }
  /* 面板上的「停用」= 用户手动关的、今天被服务端挡下来的、或者重试也失败又落回去的 */
  function paused(k) { return isOff(k) || (deadToday(k) && !trialOn(k)); }
  /* GET /v2/usage：只回 character_count / character_limit（Free 与 Pro Classic），
     成功就用它覆盖本地账，顺带记下账单周期起止。 */
  function deeplUsageFetch() {
    var key = deeplKey();
    if (!key) return Promise.reject(new Error(window.I18n.t('未填写 DeepL API Key')));
    return rawRequest('GET', deeplHost() + '/v2/usage', null, {
      'Authorization': 'DeepL-Auth-Key ' + key
    }).then(function (res) {
      if (res.status !== 200) throw new Error('DeepL usage HTTP ' + res.status);
      var d = null;
      try { d = JSON.parse(String(res.body || '')); } catch (e) { d = null; }
      if (!d || typeof d.character_count !== 'number') throw new Error(window.I18n.t('DeepL 用量接口返回异常'));
      var cap = typeof d.character_limit === 'number' && d.character_limit > 0 ? d.character_limit : MONTH_CAP;
      prefSet(KEY_DEEPL_USAGE, { at: Date.now(), n: d.character_count, cap: cap });
      prefSet(KEY_DEEPL_USED, { m: monthId(), n: d.character_count });   // 本地账对齐服务端
      if (typeof d.billing_period_end === 'string') prefSet(KEY_DEEPL_PERIOD, d.billing_period_end);
      if (d.character_count >= cap) markDead('deepl');                  // 已经满了就别再去撞 456
      return { n: d.character_count, cap: cap };
    });
  }
  var usageTryAt = 0;
  /* 打开面板就问一次 DeepL 官方用量：5 秒内不重复问（刚关又开不算），
     成没成都用 toast 说一声 —— 用户点了面板就该知道同步结果。 */
  function refreshDeeplUsage() {
    if (!deeplKey()) return Promise.resolve(null);
    if (Date.now() - usageTryAt < 5000) return Promise.resolve(null);
    usageTryAt = Date.now();
    return deeplUsageFetch().then(function (v) {
      toast(window.I18n.t('额度已同步'));
      return v;
    }, function () {
      toast(window.I18n.t('额度同步失败，显示本地记账'));
      return null;
    });
  }

  function deeplPost(body) {
    var key = deeplKey();
    if (!key) return Promise.reject(new Error(window.I18n.t('未填写 DeepL API Key')));
    var host = deeplHost();
    function send(h) {
      return rawRequest('POST', h + '/v2/translate', body, {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': 'DeepL-Auth-Key ' + key
      }).then(function (res) {
        var s = String(res.body || '');
        if (res.status >= 200 && res.status < 300) {
          var d = null;
          try { d = JSON.parse(s); } catch (e) { d = null; }
          var list = d && d.translations;
          if (!list || !list.length) throw new Error(window.I18n.t('DeepL 返回空译文'));
          return list.map(function (x) { return norm(x && x.text); });
        }
        if (res.status === 403) {
          var e403 = new Error(window.I18n.t('DeepL 拒绝访问：Key 无效，或与接口域名不匹配'));
          var low = s.toLowerCase();
          if (h === DEEPL_FREE_HOST && low.indexOf('api.deepl.com') >= 0) e403.switchHost = DEEPL_PRO_HOST;
          else if (h === DEEPL_PRO_HOST && low.indexOf('api-free.deepl.com') >= 0) e403.switchHost = DEEPL_FREE_HOST;
          e403.dead = true;
          throw e403;
        }
        if (res.status === 456) {
          var e456 = new Error(window.I18n.t('DeepL 额度已用完，今天改走百度'));
          e456.quota = true;
          throw e456;
        }
        if (res.status === 429) {
          var e429 = new Error(window.I18n.t('DeepL 请求过于频繁，稍后重试'));
          e429.rate = true;
          throw e429;
        }
        throw new Error('DeepL HTTP ' + res.status);
      });
    }
    return send(host).catch(function (err) {
      if (err && err.switchHost) {
        prefSet(KEY_DEEPL_HOST, err.switchHost);
        return send(err.switchHost);
      }
      throw err;
    });
  }

  /* ================= Bing（网页版匿名链路，取代 MyMemory） =================
   *
   * MyMemory 的问题是硬的：单条 500 字节、当天免费额度几十次就光、命中的还是
   * 公开翻译记忆库里的旧句子。Bing 网页版不需要 Key，也没有月额度：
   *   ① GET https://www.bing.com/translator → 取 IG / data-iid /
   *      params_AbusePreventionHelper=[key, token, interval]
   *   ② POST /ttranslatev3?isVertical=1&IG=…&IID=…，表单 fromLang=auto-detect&text&token&key&to
   * 令牌按 tokenTTL 复用（一次抓页面换 50 分钟），401/403 立刻重抓一次再重试；
   * 429 或 ShowCaptcha 视为「这一阵被限流」—— 当天退让，交给别的引擎。
   */
  var BING_PAGE = 'https://www.bing.com/translator';
  var BING_PATH = '/ttranslatev3?isVertical=1&';
  var BING_TTL = 50 * 60 * 1000;
  var bingCfg = null, bingAt = 0, bingPending = null, bingCookie = '';

  function bingHeaders(extra) {
    var h = {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
    };
    if (bingCookie) h['Cookie'] = bingCookie;
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k];
    return h;
  }
  /* 只留形状：桥把同名头折叠成最后一个，够用（Bing 认 MUID 一类就够） */
  function bingGrabCookie(res) {
    var raw = res && res.headers && res.headers['set-cookie'];
    if (!raw) return;
    var one = String(raw).split(';')[0];
    if (!one || one.indexOf('=') < 0) return;
    var parts = bingCookie ? bingCookie.split('; ') : [];
    var name = one.slice(0, one.indexOf('='));
    parts = parts.filter(function (x) { return x.slice(0, x.indexOf('=')) !== name; });
    parts.push(one);
    bingCookie = parts.join('; ');
  }
  function bingFetchCfg() {
    return rawRequest('GET', BING_PAGE + '?_=' + Date.now(), null,
      bingHeaders({ 'Accept': 'text/html,*/*' })).then(function (res) {
      bingGrabCookie(res);
      if (res.status !== 200) throw new Error('Bing 页面 HTTP ' + res.status);
      var html = String(res.body || '');
      var ig = html.match(/IG:"([^"]+)"/);
      var iid = html.match(/data-iid="([^"]+)"/);
      var helper = html.match(/params_AbusePreventionHelper\s?=\s?([^\]]+\])/);
      if (!ig || !iid || !helper) throw new Error(window.I18n.t('Bing 匿名令牌解析失败'));
      var arr = null;
      try { arr = JSON.parse(helper[1]); } catch (e) { arr = null; }
      if (!arr || !arr[0] || !arr[1]) throw new Error(window.I18n.t('Bing 匿名令牌内容异常'));
      return { ig: ig[1], iid: iid[1], key: String(arr[0]), token: String(arr[1]) };
    });
  }
  function bingEnsure(force) {
    if (!force && bingCfg && Date.now() - bingAt < BING_TTL) return Promise.resolve(bingCfg);
    if (bingPending) return bingPending;
    bingPending = bingFetchCfg().then(function (c) {
      bingCfg = c; bingAt = Date.now(); bingPending = null; return c;
    }, function (err) {
      bingPending = null; throw err;
    });
    return bingPending;
  }
  function bingPost(cfg, text, host) {
    host = host || 'www.bing.com';
    var url = 'https://' + host + BING_PATH +
      'IG=' + encodeURIComponent(cfg.ig) + '&IID=' + encodeURIComponent(cfg.iid);
    var body = 'fromLang=' + encodeURIComponent('auto-detect') +
      '&text=' + encodeURIComponent(text) +
      '&token=' + encodeURIComponent(cfg.token) +
      '&key=' + encodeURIComponent(cfg.key) +
      '&to=' + encodeURIComponent(TO || 'zh-Hans') +
      '&tryFetchingGenderDebiasedTranslations=true';
    return rawRequest('POST', url, body, bingHeaders({
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'Referer': 'https://' + host + '/translator',
      'Accept': '*/*'
    })).then(function (res) {
      if (res.status === 401 || res.status === 403) {
        var eA = new Error(window.I18n.t('Bing 匿名令牌失效')); eA.stale = true; throw eA;
      }
      if (res.status === 429) {
        var eR = new Error(window.I18n.t('Bing 请求过于频繁')); eR.rate = true; throw eR;
      }
      if (res.status !== 200) {
        var eH = new Error('Bing HTTP ' + res.status);
        if (res.status === 400 || res.status === 404) eH.host = true;   // 换 cn.bing.com 再来
        throw eH;
      }
      var d = null;
      try { d = JSON.parse(String(res.body || '')); } catch (e) { d = null; }
      if (d && !Array.isArray(d) && d.ShowCaptcha) {
        var eC = new Error(window.I18n.t('Bing 触发验证码')); eC.rate = true; eC.captcha = true; throw eC;
      }
      var tr = d && d[0] && d[0].translations && d[0].translations[0];
      if (!tr || typeof tr.text !== 'string' || !tr.text) throw new Error(window.I18n.t('Bing 响应格式异常'));
      return tr.text;
    });
  }
  /* 同一段文字：令牌过期就重抓一次再发，429 交给调度重试 */
  function bingGet(text, tried) {
    return bingEnsure(false).then(function (cfg) {
      return bingPost(cfg, text);
    }).catch(function (err) {
      if (err && err.stale && !tried) {
        return bingEnsure(true).then(function (cfg) { return bingPost(cfg, text); });
      }
      /* 大陆网络下 www 常被跳到 cn：同一份令牌换主机再发一次 */
      if (err && err.host && !tried) {
        return bingEnsure(false).then(function (cfg) {
          return bingPost(cfg, text, 'cn.bing.com').catch(function (e2) {
            if (e2) e2.rate = true;    // 两家都 400：多半是这条文本本身不被接受
            throw e2;
          });
        });
      }
      throw err;
    });
  }

  /* ================= 占位符保护 ================= */
  var PH_OPEN = '⟦', PH_CLOSE = '⟧';
  function protect(raw) {
    var tokens = [];
    var s = String(raw == null ? '' : raw);
    function stash(str) { tokens.push(str); return PH_OPEN + 'PT' + (tokens.length - 1) + PH_CLOSE; }
    s = s.replace(/`[^`\n]*`/g, function (m) { return stash(m); });
    s = s.replace(/https?:\/\/[^\s<>()（）]+/g, function (m) { return stash(m); });
    s = s.replace(/(^|[^\w@])@[A-Za-z0-9][A-Za-z0-9-]*/g, function (m, pre) { return pre + stash(m.slice(pre.length)); });
    s = s.replace(/(^|[^\w#])#\d+/g, function (m, pre) { return pre + stash(m.slice(pre.length)); });
    s = s.replace(/\b[0-9a-fA-F]{7,40}\b/g, function (m) {
      return (/[0-9]/.test(m) && /[a-fA-F]/.test(m)) ? stash(m) : m;
    });
    s = s.replace(/\bv?\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.]+)?\b/g, function (m) { return stash(m); });
    s = s.replace(/\b[\w-]+\.(?:md|markdown|json|json5|js|ts|py|java|kt|kts|xml|yml|yaml|gradle|txt|sh|css|html|htm|pro|toml|lock|apk|png|jpg|svg)\b/gi,
      function (m) { return stash(m); });
    s = s.replace(/(^|[^\w\/.@-])((?:[\w.-]+\/)+[\w.-]+)/g, function (m, pre, path) { return pre + stash(path); });
    return { text: s, tokens: tokens };
  }
  function restore(text, tokens) {
    if (!tokens || !tokens.length) return text;
    var seen = new Array(tokens.length), bad = false;
    var out = String(text == null ? '' : text).replace(
      /[⟦\uE000\[]\s*P?T?\s*(\d+)\s*[⟧\uE001\]]/g, function (m, d) {
        var i = parseInt(d, 10);
        if (!(i >= 0 && i < tokens.length)) { bad = true; return m; }
        seen[i] = true;
        return tokens[i];
      });
    for (var k = 0; k < seen.length; k++) if (!seen[k]) bad = true;
    return bad ? '' : out;
  }

  /* ================= 语言 / 内容判定 ================= */
  var SCRIPTS = [
    { id: 'cjk', ranges: [[0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff], [0x3005, 0x3007]] },
    { id: 'kana', ranges: [[0x3040, 0x30ff], [0x31f0, 0x31ff], [0xff66, 0xff9f]] },
    { id: 'hangul', ranges: [[0x1100, 0x11ff], [0x3130, 0x318f], [0xac00, 0xd7af]] },
    { id: 'cyrillic', ranges: [[0x0400, 0x04ff], [0x0500, 0x052f]] },
    { id: 'arabic', ranges: [[0x0600, 0x06ff], [0x0750, 0x077f], [0xfb50, 0xfdff]] },
    { id: 'hebrew', ranges: [[0x0590, 0x05ff]] },
    { id: 'thai', ranges: [[0x0e00, 0x0e7f]] },
    { id: 'greek', ranges: [[0x0370, 0x03ff], [0x1f00, 0x1fff]] },
    { id: 'devanagari', ranges: [[0x0900, 0x097f], [0xa8e0, 0xa8ff]] },
    { id: 'latin', ranges: [[0x41, 0x5a], [0x61, 0x7a], [0xc0, 0x24f], [0x1e00, 0x1eff], [0xff21, 0xff3a], [0xff41, 0xff5a]] }
  ];
  var TARGET_SCRIPT = { 'zh-Hans': 'cjk', 'en': 'latin' };
  var OWN_RATIO = 0.5;
  function scriptOfChar(cc) {
    if (cc < 0x80) return ((cc >= 0x41 && cc <= 0x5a) || (cc >= 0x61 && cc <= 0x7a)) ? 'latin' : '';
    for (var i = 0; i < SCRIPTS.length; i++) {
      var rs = SCRIPTS[i].ranges;
      for (var j = 0; j < rs.length; j++) if (cc >= rs[j][0] && cc <= rs[j][1]) return SCRIPTS[i].id;
    }
    return '';
  }
  function scriptMixed(s) {
    var counts = {}, letters = 0, i, id;
    for (i = 0; i < SCRIPTS.length; i++) counts[SCRIPTS[i].id] = 0;
    for (i = 0; i < s.length; i++) {
      id = scriptOfChar(s.charCodeAt(i));
      if (id) { counts[id]++; letters++; }
    }
    return { counts: counts, letters: letters };
  }
  function detectScript(s) {
    var m = scriptMixed(s), best = '', bestN = 0;
    if (!m.letters) return '';
    for (var k in m.counts) if (Object.prototype.hasOwnProperty.call(m.counts, k) && m.counts[k] > bestN) { bestN = m.counts[k]; best = k; }
    return best;
  }
  var RE_ACCENTED = /[\u00c0-\u00ff\u0100-\u017f\u1e00-\u1eff]/;
  function heavyAccent(s) {
    if (!RE_ACCENTED.test(s)) return false;
    var lat = (s.match(/[A-Za-z\u00c0-\u00ff\u0100-\u017f\u1e00-\u1eff]/g) || []).length;
    if (!lat) return false;
    var acc = (s.match(/[\u00c0-\u00ff\u0100-\u017f\u1e00-\u1eff]/g) || []).length;
    return acc / lat > 0.08;
  }
  function hasForeignWord(s, want) {
    var run = 0, at = 0, i, id, w;
    for (i = 0; i <= s.length; i++) {
      id = i < s.length ? scriptOfChar(s.charCodeAt(i)) : 0;
      if (id && id !== want) { if (!run) at = i; run++; continue; }
      if (run) {
        /* 夹在中文里的短拉丁词（ZIP / AES / API / 1.8.0）是技术名，不算外语。
           以前一律当外语：「将 ZipCrypto 改为 AES-256」这种整句被判成外语，
           白占一次额度，回来还可能被改写成「材料设计」这类怪词。 */
        w = s.slice(at, i);
        /* 12 个字母以内都当技术名/产品名（ZipCrypto 9、JavaScript 10、
           Kubernetes 10 都在里面）；再长就真是外语句子了。 */
        if (!(want === 'cjk' && run <= 12 && /^[A-Za-z0-9.+#_\-]+$/.test(w))) return true;
        run = 0;
      }
    }
    return false;
  }
  function isTargetLanguage(s, counted) {
    var want = TARGET_SCRIPT[TO] || 'cjk';
    var m = counted || scriptMixed(s);
    if (!m.letters) return true;
    if (want === 'cjk' && m.counts.kana > 0) return false;
    if (want === 'latin' && heavyAccent(s)) return false;
    if ((m.counts[want] || 0) / m.letters <= OWN_RATIO) return false;
    return !hasForeignWord(s, want);
  }
  var RE_URL = /^(https?:\/\/|www\.)\S+$/i;
  var RE_PATH = /^[\w.@-]+(\/[\w.@-]+)+\/?$/;
  var RE_SHA = /^[0-9a-f]{7,40}$/i;
  var RE_NUM = /^[\s\d.,:;+\-–—%()\[\]/]*$/;
  var RE_REF = /^#\d+$/;
  var RE_VER = /^v?\d+(\.\d+){1,3}(-[0-9A-Za-z.]+)?$/;
  var RE_AGO = /^(\d+\s+(seconds?|s|minutes?|m|hours?|h|days?|d|weeks?|w|months?|years?|y)\s*ago|just now|now|yesterday|last (hour|day|week|month|year)|刚刚|分钟前|小时前|天前|周前|个月前|年前)$/i;
  var RE_LANG = /^(actionscript|ada|assembly|bash|c|c\+\+|c#|clojure|cmake|cobol|coffee(script)?|crystal|css|d|dart|dockerfile|elixir|erlang|f#|fortran|go|gradle|groovy|haskell|html|java|javascript|julia|jupyter(\s?notebook)?|kotlin|lua|matlab|nim|nix|objective-c|ocaml|pascal|perl|php|powershell|prolog|python|r|racket|ruby|rust|scala|scheme|shell|smalltalk|solidity|sql|svelte|swift|tcl|typescript|vb\.?net|vue|vue\.js|zig)$/i;

  /* 正文里这些短串本来就不该翻：许可证名、常见文档标题、全大写缩写。
     翻出来反而怪（「MIT License」→「麻省理工许可证」），还白占一次额度。
     只作用于 md 正文、且 ≤12 字，界面文案不受影响。 */
  var NO_TRANS_RE = /^(mit|apache( 2\.0)?|bsd(-[23](-clause)?)?|gpl(v?[23])?|lgpl(v?[23])?|agpl(v?3)?|mpl( 2\.0)?|isc|unlicense)( license)?$|^(all rights reserved|read ?me|changelog|license|notice|contributors|contributing|code of conduct|security policy|pull request|release notes|table of contents)$/i;
  function skipShortEnglish(s) {
    var t = norm(s).replace(/\s+/g, ' ').trim();
    if (!t || t.length > 12) return false;
    if (NO_TRANS_RE.test(t)) return true;
    /* 全大写缩写（API / SDK / CLI / JSON / HTTP）也是术语 */
    return /^[A-Z][A-Z0-9.+#-]{1,5}$/.test(t);
  }

  /* 中文段落里夹着的一整句英文（「…这版还改了 UI：the list now loads faster…」）。
     isTargetLanguage 判定「已经是中文」会把整段放过，那句英文就永远留着 ——
     这里把它单独抽出来，只翻这一句，前后中文原样不动。
     门槛：至少 5 个英文词、≥19 个字符，免得把 ZIP / API 这种单词当句子。 */
  var RE_ASCII_SPAN = /[A-Za-z0-9][A-Za-z0-9 .,'"()!?;:\-]{18,}/g;
  function foreignSpan(s) {
    var m, best = null;
    RE_ASCII_SPAN.lastIndex = 0;
    while ((m = RE_ASCII_SPAN.exec(s))) {
      var frag = m[0].trim();
      if ((frag.match(/[A-Za-z]{2,}/g) || []).length < 5) continue;   // 不足 5 个词不算句子
      if (!needTranslate(frag)) continue;                              // URL / SHA / 版本号之类
      var at = m[0].indexOf(frag);
      var st = { s: m.index + at, e: m.index + at + frag.length, text: frag };
      if (!best || st.text.length > best.text.length) best = st;
    }
    return best;
  }

  function needTranslate(s) {
    var t = norm(s);
    if (t.length < 2) return false;
    var m = scriptMixed(t);
    if (!m.letters) return false;
    if (isTargetLanguage(t, m)) return false;
    if (RE_URL.test(t) || RE_PATH.test(t) || RE_SHA.test(t) || RE_NUM.test(t) ||
      RE_REF.test(t) || RE_VER.test(t) || RE_AGO.test(t)) return false;
    if (t.length <= 20 && RE_LANG.test(t)) return false;
    return true;
  }
  var NOTICE_RE = /older version|update to the latest|please update|ältere Version|Bitte aktualisieren|ancienne version|mettre à jour|старую версию|обновите|旧版本|更新至最新|古いバージョン|最新版へ|versión antigua|actualízala|versione precedente|aggiornala|MYMEMORY WARNING/i;
  function looksLikeNotice(out, src) {
    if (!out) return false;
    if (NOTICE_RE.test(out)) return true;
    var cap = Math.max(240, (src ? src.length : 0) * 6 + 120);
    return out.length > cap;
  }

  /* ================= 译文缓存（B 目录） ================= */
  var cache = {}, cacheCount = 0, cacheDirty = false, flushTimer = 0, cacheLoaded = false;

  function cacheLoad() {
    if (cacheLoaded) return;
    cacheLoaded = true;
    var raw = '';
    try {
      if (window.NativeBridge && typeof window.NativeBridge.trCacheRead === 'function') {
        raw = window.NativeBridge.trCacheRead() || '';
      } else {
        raw = localStorage.getItem('gh_tr_cache_b') || '';
      }
    } catch (e) { raw = ''; }
    if (!raw) return;
    try {
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') {
        for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) { cache[k] = o[k]; cacheCount++; }
      }
    } catch (e) { cache = {}; cacheCount = 0; }
  }
  function ck(eng, text) {
    return eng + '|' + CACHE_MODEL + '|auto|' + TO + '|' + hash(norm(text));
  }
  function cacheGet(k) {
    cacheLoad();
    var v = cache[k];
    if (v !== undefined && cacheCount > 1) { delete cache[k]; cache[k] = v; }
    return v;
  }
  function cacheSet(k, v) {
    cacheLoad();
    if (cache[k] === undefined) cacheCount++;
    cache[k] = v;
    cacheDirty = true;
    scheduleFlush();
  }
  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(function () { flushTimer = 0; flushCache(); }, FLUSH_MS);
  }
  function flushCache() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (!cacheDirty) return;
    cacheDirty = false;
    if (cacheCount > CACHE_MAX) {
      var keys = Object.keys(cache);
      var dropN = Math.min(keys.length, (cacheCount - CACHE_MAX) + Math.floor(CACHE_MAX / 8));
      for (var i = 0; i < dropN; i++) delete cache[keys[i]];
      cacheCount -= dropN;
    }
    var raw = JSON.stringify(cache);
    try {
      if (window.NativeBridge && typeof window.NativeBridge.trCacheWrite === 'function') {
        window.NativeBridge.trCacheWrite(raw);
      } else {
        localStorage.setItem('gh_tr_cache_b', raw);
      }
    } catch (e) { }
  }
  function clearCache(silent) {
    cache = {}; cacheCount = 0; cacheDirty = false;
    resetTries();
    try {
      if (window.NativeBridge && typeof window.NativeBridge.trCacheClear === 'function') {
        window.NativeBridge.trCacheClear();
      } else {
        localStorage.removeItem('gh_tr_cache_b');
      }
    } catch (e) { }
    if (!silent) toast(window.I18n.t('已清空译文缓存'));
  }
  function cacheInfo() {
    cacheLoad();
    return { n: cacheCount, bytes: JSON.stringify(cache).length };
  }
  (function installFlushHooks() {
    window.addEventListener('pagehide', flushCache);
    window.addEventListener('beforeunload', flushCache);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flushCache();
    });
  })();

  /* ================= 内容分级与路由 ================= */
  var CLS_LABEL = 'label';
  var CLS_MID = 'mid';
  var CLS_LONG = 'long';

  function classOf(text, ctx) {
    var len = text.length;
    /* 正文（.md / README / 议题 / 发布说明）里的短句也是正文，不是界面标签。
       以前不区分：20 字的 bullet 和「Read」这种按钮一样被归成 label，
       而 label 的引擎链只有 百度 → 免费兜底 —— 百度额度一用完，正文里所有短句
       集体留英文，长段落却还能靠 DeepL 翻出来。截图里那三行英文就是这么来的：
       三条 bullet 都在 50 字以内，正好掉进没有 DeepL 的那条链。 */
    var md = !!(ctx && ctx.md);
    /* body：仓库简介 / 个人简介 / 议题正文这类「内容区」，虽然不是 .md 长文，
       但同样是给人读的整句，不是按钮。四十来字的简介正好落在 50 字以下，
       以前和「Read」一样进 label 链（只有 百度 → 免费兜底），
       百度额度一用完，整页简介集体留英文 —— 和 1.4.5 修的是同一类错。 */
    var body = !!(ctx && ctx.body);
    if (md && len >= MD_LONG_MIN) return CLS_LONG;
    if (len > LONG_MIN) return CLS_LONG;
    if (!md && !body && len < LABEL_MAX) return CLS_LABEL;
    return CLS_MID;
  }
  function chainOf(cls) {
    if (cls === CLS_LONG) return ['deepl', 'baidu'];
    if (cls === CLS_LABEL) return ['baidu', 'bing'];
    return ['baidu', 'deepl', 'bing'];
  }
  var SHORT = { baidu: window.I18n.t('百度翻译'), deepl: 'DeepL', bing: 'Bing' };
  /* 段尾那枚小签只用极短的名字：写「百度翻译」比正文还长 */
  var BADGE = { baidu: window.I18n.t('百度'), deepl: 'DeepL', bing: 'Bing' };
  function engLabel(k) { return SHORT[k] || String(k || ''); }
  function offList() {
    var v = prefGet(KEY_OFF, []);
    return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string'; }) : [];
  }
  function isOff(k) { return offList().indexOf(k) >= 0; }
  function setOff(k, off) {
    var list = offList(), i = list.indexOf(k);
    if (off && i < 0) list.push(k);
    if (!off && i >= 0) list.splice(i, 1);
    prefSet(KEY_OFF, list);
  }
  function usable(k, u) {
    if (isOff(k)) return false;
    var dead = deadToday(k) && !trialOn(k);     // 手动启用放行的那一轮照常参与调度
    if (k === 'baidu') return !!(baiduAppid() && baiduKey()) && !dead;
    if (k === 'deepl') return !!deeplKey() && !dead;
    if (k === 'bing') return !!u && u.text.length <= BING_MAX_CHARS && !dead;
    return false;
  }
  function engineFor(u) {
    var ch = chainOf(u.cls);
    for (var i = u.ci; i < ch.length; i++) {
      if (usable(ch[i], u)) { u.ci = i; u.eng = ch[i]; return ch[i]; }
    }
    u.ci = 99;
    return '';
  }

  function keyOf(u) { return u.cls + '|' + u.text; }
  /* 冷却：值存「到什么时候为止」的时间戳，不是开始时间 —— 失败退避用 60 秒，
     原地重画的死循环要按得更久。 */
  function setCool(k, ms) { state.cool[k] = Date.now() + (ms || COOL_MS); }
  function cooled(u) {
    var t = state.cool[keyOf(u)];
    return t && Date.now() < t;
  }

  /* ================= 落地 ================= */
  /* 同一段文字最多试几轮、每轮隔多久 —— 没有这两个数，一段一直翻不成的文字会
     被 pump 每 1.5 秒重排一次队列，看着就是「同一段内容反复翻译、转个不停」。 */
  var MAX_TRIES = 2, RETRY_BASE = 1500, RETRY_MAX = 8000;
  /* 放弃之后冷却多久：页面每变一次都会重新采集，不冷却的话同一段翻不成的
     文字会在「采集 → 试两轮 → 放弃 → 再采集」里无限转下去。 */
  var COOL_MS = 60000;
  var state = {
    seq: 1, busy: false, done: false, nodes: [], okCount: 0, used: {}, silent: true,
    tries: {}, flying: {}, cool: {}, giveUp: 0,
    wire: {},          /* 正在飞的那一行（引擎|文本哈希）：别把同一段文字发第二遍，额度按字符算 */
    manual: false,      /* 用户手动翻的这一批还没结束（自动开关关着也要让它落地） */
    trial: {},          /* 手动「启用」过的引擎：这一次调用成功就重置它的额度统计 */
    outs: {}, outN: 0 } /* 我们产出的译文（识别「重画回来的已经是译文」） */
  /* 我们产出的译文样本：页面被整块重画时，重画用的 HTML 里可能已经带上译文，
     再翻一遍就会叠成「中:中:…」。采集时先认一下这个表。 */
  function rememberOut(s) {
    if (!s) return;
    state.outs[s] = 1;
    if (++state.outN > 3000) { state.outs = {}; state.outs[s] = 1; state.outN = 1; }
  }
  function isOurOut(s) { return !!state.outs[s]; }

  var APPLY_WIN = 6000, APPLY_MAX = 4;
  /**
   * 「同一段几秒内落地几十次」才判定原地重画循环 —— 但这个判定必须按**节点**算。
   *
   * 以前按文字算（key = 分类|文字）：列表重排会整块换掉文本节点
   * （Star 时间异步回填、切排序、下拉刷新都会），新节点第一次落地也去累加同一串
   * 文字的次数，数到第 5 次就锁 5 分钟 —— 表现正是「译文闪几下变回原文，最后只剩原文」。
   * 现在新节点永远放行（缓存命中，不会多发请求），只有同一个节点被人反复写回原文
   * 才会冷却它自己。 */
  function bumpApply(n) {
    var now = Date.now();
    if (n.__tr_cool && now < n.__tr_cool) return true;
    if (!n.__tr_t0 || now - n.__tr_t0 > APPLY_WIN) { n.__tr_t0 = now; n.__tr_n = 1; return false; }
    if (++n.__tr_n > APPLY_MAX) { n.__tr_cool = now + COOL_MS; n.__tr_n = 0; return true; }
    return false;
  }

  function applyNodes(u, out) {
    for (var i = 0; i < u.nodes.length; i++) {
      var n = u.nodes[i];
      if (!n || n.__tr_done) continue;
      if (!document.contains(n)) continue;
      if (bumpApply(n)) continue;         // 这一个节点几秒内被反复写回原文：停手，别抖
      /* 半句翻译：只把那一段英文换掉，前后中文原样。半句不挂来源标记 ——
         「本段由谁译」在半句场景下会误导（其余部分是原文）。 */
      if (n.__tr_span) {
        var cur = String(n.nodeValue || '');
        n.nodeValue = cur.slice(0, n.__tr_span.s) + out + cur.slice(n.__tr_span.e);
        n.__tr_span = null;
        n.__tr_done = true;         // 这一节点到此为止；再 collect 不要重翻这段
        n.__tr_sig = String(n.nodeValue);

        state.nodes.push(n);
        continue;
      }
      if (n.__tr_orig === undefined) n.__tr_orig = n.nodeValue;
      /* 原文首尾的空白要还回去：采集时 norm() 剥掉了空格，
         而紧邻内联元素（链接、加粗）时那一格就是词与词的分隔 ——
         不还回去，「See <a>the docs</a>」会粘成「Seethe docs」。 */
      var raw = String(n.nodeValue || '');
      var lead = (raw.match(/^\s*/) || [''])[0];
      var tail = (raw.match(/\s*$/) || [''])[0];
      var next = lead + out + tail;
      if (raw === next) {          // 已经是这段译文：不再写回（写回会惊动 observer，形成「同一段翻好几次」）
        n.__tr_done = true;
        n.__tr_sig = next;
        continue;
      }
      n.nodeValue = next;
      n.__tr_done = true;
      n.__tr_sig = String(n.nodeValue);  // 记下我们写进去的内容，供 observer 区分来源
      state.nodes.push(n);
      /* data-translated：规则要求的「已翻」标记。只在父元素里只有一个文本子节点时
       * 打属性 —— 否则同一父元素里别的文本节点会被一起跳过。
       * data-tr-eng / data-tr-src 顺带挂上：CSS 用 ::after 在段尾显示一枚极小的
       * 引擎名（伪元素不进 textContent，复制出来是干净译文），点这段能换引擎重译。 */
      try {
        var p = n.parentElement;
        if (p && p.childNodes && p.childNodes.length === 1) {
          p.setAttribute('data-translated', 'true');
          var blk = (p.closest && p.closest('p,li,h1,h2,h3,h4,h5,h6,td,th,dd,blockquote')) || p;
          if (u.eng && blk.setAttribute) {
            blk.setAttribute('data-tr-eng', u.eng);
            blk.setAttribute('data-tr-eng-name', BADGE[u.eng] || u.eng);
            blk.setAttribute('data-tr-src', n.__tr_orig);
          }
        }
      } catch (e) { }
    }
  }
  function commitUnit(u, dst) {
    if (!dst) return false;
    var out = restore(String(dst), u.tokens);
    if (!out || !norm(out)) return false;
    if (norm(out) === norm(u.src)) return false;
    if (looksLikeNotice(out, u.src)) return false;
    u.out = out;
    rememberOut(norm(out));
    /* 页面重画带回来的是「我们写进去的样子」，collect 比较前会先 protect（URL 变 token），
       所以保护后的形态也要登记，否则同一段会被当成新文本再翻一遍（还会叠成「百译:百译:」）。 */
    try { rememberOut(norm(protect(out).text)); } catch (e) { }
    cacheSet(ck(u.eng, u.text), out);
    if (u.nodes && u.nodes.length) applyNodes(u, out);
    state.used[u.eng] = (state.used[u.eng] || 0) + 1;
    state.okCount++;
    return true;
  }
  function failUnit(u, keepEngine) { if (!keepEngine) u.ci++; }

  /* ================= 译文来源 / 换引擎重译 ================= */
  /**
   * 点一段译文 → 底部菜单：告诉你这段是谁翻的，并且能换一家重翻。
   *
   * 为什么是「点」不是「长按」：正文里的长按留给选词（WebView 里那是系统手势），
   * 抢过来会让人没法复制一句话。点正文本身没有别的行为，用它是安全的。
   * 选区非空时直接放过 —— 用户正在选字，别弹菜单。
   */
  var blockMenuBound = false;
  function bindBlockMenu() {
    if (blockMenuBound) return;
    blockMenuBound = true;
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('a,button,input,textarea,select,summary,label')) return;   // 链接/控件保持原行为
      var el = t.closest('[data-tr-eng]');
      if (!el) return;
      var sel = '';
      try { sel = String((window.getSelection && window.getSelection()) || ''); } catch (err) { }
      if (sel) return;
      var eng = el.getAttribute('data-tr-eng') || '';
      UI.menu(window.tf('译文来自 {s}', { s: engLabel(eng) }), [
        { icon: 'refresh', label: window.I18n.t('换引擎重译'), key: 're' },
        { icon: 'copy', label: window.I18n.t('复制译文'), key: 'copy' },
        { icon: 'copy', label: window.I18n.t('复制原文'), key: 'origs' }
      ]).then(function (k) {
        if (k === 'copy') return UI.copy(el.textContent || '', window.I18n.t('已复制译文'));
        if (k === 'origs') return UI.copy(el.getAttribute('data-tr-src') || '', window.I18n.t('已复制原文'));
        if (k === 're') return retranslate(el);
      });
    });
  }

  /**
   * 用「另一家」引擎把这一段重翻一遍。
   *
   * 复用整条调度链（限速、占位符校验、落地、来源标记都是同一份实现），
   * 只是把 u.ci 指到当前引擎的下一个可用项、并关掉缓存读 ——
   * 否则会把百度那条旧结果原样拿回来，看着像「点了没反应」。
   */
  function retranslate(el) {
    var src = el.getAttribute('data-tr-src') || '';
    if (!src.trim()) return UI.toast(window.I18n.t('这一段没有可重译的原文'));
    var node = null, kids = el.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === 3 && String(kids[i].nodeValue || '').trim()) { node = kids[i]; break; }
    }
    if (!node) return UI.toast(window.I18n.t('这一段没有可重译的原文'));

    var pr = protect(src);
    var u = { text: pr.text, src: src, tokens: pr.tokens, cls: classOf(pr.text, { md: true }),
      nodes: [node], ci: 0, eng: '', out: null, noCache: 1 };
    var ch = chainOf(u.cls);
    var at = ch.indexOf(el.getAttribute('data-tr-eng'));
    var picked = '';
    for (var j = 1; j <= ch.length; j++) {
      var c = (at + j) % ch.length;
      if (usable(ch[c], u)) { u.ci = c; picked = ch[c]; break; }
    }
    /* 只有一家能用（比如没配 DeepL）：那就用同一家绕过缓存重翻一次，
       提示换成「没有别的可用引擎」，别让人以为真换了 */
    if (!picked) { u.ci = at >= 0 ? at : 0; picked = ch[u.ci]; }
    node.__tr_span = null;
    node.__tr_done = false;
    var k = keyOf(u);
    delete state.tries[k]; delete state.cool[k];
    delete node.__tr_t0; delete node.__tr_n; delete node.__tr_cool;   // 手动重译不受落地守卫影响
    el.removeAttribute('data-tr-eng');
    setBusy(true);
    routeUnits([u], state.seq).then(function () {
      setBusy(false);
      if (u.out != null) {
        UI.toast(picked === el.getAttribute('data-tr-eng') || !u.eng
          ? window.I18n.t('没有别的可用引擎，已重翻一次')
          : window.tf('已换 {s} 重译', { s: engLabel(u.eng) }));
      }
      else UI.toast(window.I18n.t('换引擎后仍没翻成，原文留着'));
    });
  }

  /* ================= 批处理 ================= */
  function chunkByChars(units, maxChars, maxItems) {
    var out = [], cur = [], chars = 0;
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (cur.length && (chars + u.text.length > maxChars || cur.length >= maxItems)) {
        out.push(cur); cur = []; chars = 0;
      }
      cur.push(u); chars += u.text.length + 1;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  /**
   * 额度按「发出的字符」算，同一批里文本相同的单元只该发一行。
   *
   * 同一个句子可能来自不同分类（列表标签 / 简介 / 正文），单元键带 cls 就被拆成两份；
   * 两份一起进批，百度那边就是两行同样的字，白烧一倍额度。这里按文本合并：
   * 返回 uniq（真正要发的行）、idx（每个单元对应 uniq 的第几行）、extra（另外在途请求里已有的，
   * 不必再发，等它落地即可）。
   *
   * 顺便再查一次缓存：同一批并发（DeepL 与百度同时开跑）时，另一条链可能刚刚把这段写进缓存，
   * 那就直接落地，不再发请求。
   */
  function dedupeByText(units, eng) {
    var idx = {}, uniq = [], at = [], extra = [];   /* idx 按 norm(文本) 归并 */
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      var hit = cacheGet(ck(eng, u.text));
      if (hit) { u.eng = eng; if (commitUnit(u, hit)) continue; }   // 落地失败还得继续发，不能悄悄丢掉
      var w = wireKey(eng, u.text);
      if (state.wire[w]) { extra.push(u); continue; }
      /* key 用 norm()：同一句话里多敲一个空格就是两个 raw 文本，cache 与 wire 都按 norm 算，
         只有这里按 raw 就会把同一段发两行（额度翻倍）。 */
      var nk = norm(u.text);
      var j = idx[nk];
      if (j === undefined) { j = uniq.length; idx[nk] = j; uniq.push(u.text); }
      at.push({ u: u, at: j, text: u.text });
    }
    return { uniq: uniq, at: at, extra: extra };
  }
  /* 已经在飞的那一行，别再发第二遍（同一段文字换个分类就会走到这里） */
  function wireKey(eng, text) { return eng + '|' + hash(norm(text)); }

  function runBaidu(units, seqAt) {
    var d0 = dedupeByText(units, 'baidu');
    if (d0.extra.length) for (var x = 0; x < d0.extra.length; x++) d0.extra[x].waitWire = 1;
    if (!d0.at.length) return Promise.resolve();
    var batches = chunkByChars(d0.at, BAIDU_MAX_CHARS, BAIDU_MAX_ITEMS);
    d0.at.forEach(function (w) { state.wire[wireKey('baidu', w.u.text)] = 1; });
    return mapLimit(batches, 3, function (b) {
      if (seqAt !== undefined && seqAt !== state.seq) return null;
      var lines = b.map(function (w) { return w.u.text; });
      var sent = 0;
      for (var q = 0; q < lines.length; q++) sent += lines[q].length;
      return baiduBatch(lines).then(function (arr) {
        var fresh = noteOk('baidu');
        addUsed(KEY_BAIDU_USED, fresh ? 0 : sent);
        for (var i = 0; i < b.length; i++) {
          if (seqAt !== undefined && seqAt !== state.seq) break;
          if (!commitUnit(b[i].u, arr[i])) failUnit(b[i].u);
        }
      }, function (err) {
        var soft = !!(err && err.rate);                 // 限速/超时：留在百度下一轮重试
        if (err && err.rate) baiduExtraGap = Math.min(1500, baiduExtraGap + 400);
        if (err && err.quota) markDead('baidu');
        if (err && err.dead) setOff('baidu', true);
        for (var i = 0; i < b.length; i++) failUnit(b[i].u, soft);
      });
    }, function () { return seqAt !== undefined && seqAt !== state.seq; })
      .then(function () { d0.at.forEach(function (w) { delete state.wire[wireKey('baidu', w.u.text)]; }); });
  }

  function runDeepl(units, seqAt) {
    var d0 = dedupeByText(units, 'deepl');
    if (!d0.at.length) return Promise.resolve();
    var batches = chunkByChars(d0.at, DEEPL_MAX_CHARS, DEEPL_MAX_ITEMS);
    d0.at.forEach(function (w) { state.wire[wireKey('deepl', w.u.text)] = 1; });
    return mapLimit(batches, 2, function (b) {
      if (seqAt !== undefined && seqAt !== state.seq) return null;
      var body = b.map(function (w) { return 'text=' + encodeURIComponent(w.u.text); }).join('&') +
        '&target_lang=' + encodeURIComponent(deeplLang(TO) || 'ZH-HANS');
      return deeplPost(body).then(function (arr) {
        if (!arr || arr.length !== b.length) throw new Error(window.I18n.t('DeepL 返回条数不符'));
        var sent = 0;
        for (var i = 0; i < b.length; i++) {
          sent += b[i].u.text.length;
          if (seqAt !== undefined && seqAt !== state.seq) break;
          if (!commitUnit(b[i].u, arr[i])) failUnit(b[i].u);
        }
        var freshD = noteOk('deepl');
        addUsed(KEY_DEEPL_USED, freshD ? 0 : sent);
      }, function (err) {
        if (err && err.quota) markDead('deepl');
        if (err && err.dead) setOff('deepl', true);
        var soft = !!(err && err.rate);
        for (var i = 0; i < b.length; i++) failUnit(b[i].u, soft);
      });
    }, function () { return seqAt !== undefined && seqAt !== state.seq; })
      .then(function () { d0.at.forEach(function (w) { delete state.wire[wireKey('deepl', w.u.text)]; }); });
  }

  function runBing(units, seqAt) {
    var d0 = dedupeByText(units, 'bing');
    if (!d0.at.length) return Promise.resolve();
    /* 网页接口是「一条文本一个请求」，按行收一次费：同文只发一次，落地时展开 */
    var byLine = {};
    d0.at.forEach(function (w) {
      var j = byLine[w.at] || (byLine[w.at] = { text: w.u.text, us: [] });
      j.us.push(w.u);
    });
    var lines = [];
    for (var key in byLine) if (Object.prototype.hasOwnProperty.call(byLine, key)) lines.push(byLine[key]);
    lines.forEach(function (l) { state.wire[wireKey('bing', l.text)] = 1; });
    return mapLimit(lines, 3, function (l) {
      if (seqAt !== undefined && seqAt !== state.seq) return null;
      if (l.text.length > BING_MAX_CHARS) { for (var z = 0; z < l.us.length; z++) failUnit(l.us[z]); return null; }
      return bingGet(l.text, 0).then(function (dst) {
        var fresh = noteOk('bing');
        addUsed(KEY_BING_USED, fresh ? 0 : l.text.length);
        for (var i = 0; i < l.us.length; i++) {
          if (!commitUnit(l.us[i], dst)) failUnit(l.us[i]);
        }
      }, function (err) {
        /* 429 / 验证码：这一阵被限流，当天退让；其它错误换下一家 */
        if (err && (err.captcha || err.rate)) markDead('bing');
        var soft = !!(err && err.rate);
        for (var i = 0; i < l.us.length; i++) failUnit(l.us[i], soft);
      });
    }, function () { return seqAt !== undefined && seqAt !== state.seq; })
      .then(function () { lines.forEach(function (l) { delete state.wire[wireKey('bing', l.text)]; }); });
  }

  /* ================= 调度 ================= */
  /**
   * 缓存命中就当场贴回去（同步、零请求），返回还要走网络的单元。
   *
   * 列表重排（Star 时间异步回填、切排序、下拉刷新）会把文本节点整块换掉：
   * 只走正常队列要过防抖 + 排期，实测 280ms 才回来 —— 肉眼就是「闪一下英文」。
   * 这里有缓存就直接落，剩下的才交给队列。
   */
  function applyCached(units) {
    var rest = [];
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (u.noCache) { rest.push(u); continue; }
      var hitEng = '', hit = null, ch = chainOf(u.cls);
      for (var c = u.ci; c < ch.length; c++) {
        if (!usable(ch[c], u)) continue;
        var v = cacheGet(ck(ch[c], u.text));
        if (v) { hitEng = ch[c]; hit = v; break; }
      }
      if (!hitEng) { rest.push(u); continue; }
      u.eng = hitEng;
      u.out = hit;
      rememberOut(norm(hit));
      if (u.nodes && u.nodes.length) applyNodes(u, hit);
      state.used[hitEng] = (state.used[hitEng] || 0) + 1;
      state.okCount++;
    }
    return rest;
  }

  function routeUnits(units, seqAt) {
    return new Promise(function (resolve) {
      var round = 0;
      function step() {
        if (seqAt !== undefined && seqAt !== state.seq) return resolve(units);
        /* 等那条在途请求的：别再发第二遍（它落地后写进缓存，下一轮直接命中）。
           同一段文字换个分类就是另一个单元，靠这道闸拦住重复计费。 */
        for (var w = 0; w < units.length; w++) {
          var uw = units[w];
          if (!uw.waitWire) continue;
          delete uw.waitWire;
          if (uw.out != null) continue;
          var chW = chainOf(uw.cls), hitW = '', engW = '';
          for (var cw = uw.ci; cw < chW.length && !hitW; cw++) {
            if (!usable(chW[cw], uw)) continue;
            hitW = cacheGet(ck(chW[cw], uw.text));
            if (hitW) engW = chW[cw];
          }
          if (hitW) { uw.eng = engW; commitUnit(uw, hitW); }
        }
        var live = units.filter(function (u) { return u.out == null && u.ci < 99; });
        if (!live.length || round >= CHAIN_MAX) return resolve(units);
        round++;
        var groups = { baidu: [], deepl: [], bing: [] };
        for (var i = 0; i < live.length; i++) {
          var u = live[i];
          /* 缓存先于引擎：《翻译规则》「滚动时先查缓存」 */
          var hitEng = '', hit = null;
          var ch = chainOf(u.cls);
          /* noCache：用户点「换引擎重译」时不许拿旧结果糊弄 */
          for (var c = u.noCache ? ch.length : u.ci; c < ch.length; c++) {
            if (!usable(ch[c], u)) continue;
            var v = cacheGet(ck(ch[c], u.text));
            if (v) { hitEng = ch[c]; hit = v; break; }
          }
          if (hitEng) {
            u.eng = hitEng;
            u.out = hit;
            rememberOut(norm(hit));
            if (u.nodes && u.nodes.length) applyNodes(u, hit);
            state.used[hitEng] = (state.used[hitEng] || 0) + 1;
            state.okCount++;
            continue;
          }
          if ((u.att || 0) >= 2) continue;      // 一次 pump 里同一段最多发两回
          var k = engineFor(u);
          if (!k) continue;
          u.att = (u.att || 0) + 1;
          groups[k].push(u);
        }
        var jobs = [];
        if (groups.baidu.length) jobs.push(runBaidu(groups.baidu, seqAt));
        if (groups.deepl.length) jobs.push(runDeepl(groups.deepl, seqAt));
        if (groups.bing.length) jobs.push(runBing(groups.bing, seqAt));
        if (!jobs.length) return resolve(units);
        Promise.all(jobs).then(function () {
          var more = units.some(function (x) { return x.out == null && x.ci < 99; });
          if (!more) return resolve(units);
          setTimeout(step, baiduExtraGap ? 700 : 250);
        });
      }
      step();
    });
  }

  /* ================= 采集 ================= */
  var SKIP_SEL = 'pre, code, kbd, samp, .blob-code, .blob-code-inner, textarea, input, select, option,' +
    ' svg, canvas, iframe, script, style, noscript, nav, .AppHeader, .appbar, .tree-view, relative-time,' +
    ' .react-directory-filename-column, .react-directory-filename, .react-directory-row, .file-list,' +
    ' .files, .breadcrumb, [data-no-translate], .no-translate, .hljs, .tr-skip, .tr-btn, .tabbar';
  var CONTENT_SEL = '.md, .repo-desc, .profile-bio, .repo-blurb, .tr-body, [data-tr-content]';

  function inContent(p) {
    if (!p) return false;
    if (p.closest) { try { return !!p.closest(CONTENT_SEL); } catch (e) { } }
    while (p) {
      if (p.getAttribute) {
        var cn = ' ' + (p.className || '') + ' ';
        if (cn.indexOf(' md ') >= 0 || cn.indexOf(' repo-desc ') >= 0 ||
          cn.indexOf(' profile-bio ') >= 0 || cn.indexOf(' repo-blurb ') >= 0 ||
          cn.indexOf(' tr-body ') >= 0) return true;
      }
      p = p.parentElement;
    }
    return false;
  }
  function looksLikeAddress(s) {
    return RE_URL.test(s) || RE_PATH.test(s) || /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(s);
  }
  /* 内容区（简介 / 个人简介 / 议题正文）≠ 长文：决定这条短句走哪条引擎链。 */
  function inBody(p) {
    if (!p || !p.closest) return false;
    try { return !!p.closest('.repo-desc, .repo-blurb, .profile-bio, .tr-body, [data-tr-content]'); }
    catch (e) { return false; }
  }
  function inSkip(node) {
    var p = node.parentElement;
    if (!p) return true;
    if (!inContent(p)) return true;
    /* 链接文字一律不翻 —— 不分是不是整块、是不是在标题里。
       链接指向的是别处，「前往 Releases 下载最新版 APK。」里的 Releases
       翻了就成了中文名，点进去却是英文页面，对不上。
       1.4.9 只排除了「整块就是一个链接」的标题，1.4.10 起连句子里的链接也排除。
       链接地址本身早在 1.4.7 就不进请求体。 */
    try { if (p.closest('a[href]')) return true; } catch (e) { }
    if (p.closest) {
      try {
        if (p.closest(SKIP_SEL)) return true;
        var dt = p.closest('[data-translated="true"]');
        if (dt && dt !== p) return true;
        if (p.closest('[contenteditable="true"], [contenteditable=""]')) return true;
      } catch (e) { }
    }
    return false;
  }

  function collect(root, whole, ctxMd) {
    var out = [];
    var vh = (window.innerHeight || document.documentElement.clientHeight || 800);
    var pad = 600, down = whole ? Infinity : pad;
    var rects = new Map(), skips = new Map();
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    var n;
    while ((n = walker.nextNode())) {
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      if (n.__tr_done) {
        /* __tr_done 不是永恒状态：页面把这段文字写回原文了（同一节点重画、
           撤销了译文、自己改了内容），就该重新入队，否则永远停在原文。 */
        if (n.__tr_orig !== undefined && norm(n.nodeValue) === norm(n.__tr_orig)) {
          delete n.__tr_done;
          delete n.__tr_orig;
        } else continue;
      }
      var p = n.parentElement;
      var skipped = skips.get(p);
      if (skipped === undefined) { skipped = inSkip(n); skips.set(p, skipped); }
      if (skipped) continue;
      /* 先做两件最便宜的判断（长度 / 是否目标语言），过了再跑 protect：
         protect 是一串正则，整页几百个节点上都跑一遍很贵，而 GitHub 页面上
         大半节点（日期、数字、已经中文的文案）在这两步就该出局。 */
      var src = norm(n.nodeValue);
      if (src.length < 2) continue;
      /* 链接文字里的「网址 / 邮箱 / 路径」不翻：送出去只会回来一串乱码，
         而且这些串本身不需要翻译。正文里「Read the docs」这种链接标签照常翻。 */
      if (looksLikeAddress(src)) continue;
      var mix = scriptMixed(src);
      if (!mix.letters) continue;
      /* 已经是目标语言的段落：只有 md 正文里「夹着一整句英文」才继续，
         并且只翻那一句（sp 记下它的位置）。界面文字不做这种拆句。 */
      var sp = null;
      var tgt = isTargetLanguage(src, mix);
      if (!tgt) {
        /* 中文占一大半的混排段（「普通中文段落…：the archive inspector now opens twice as fast…」）
           按「外语段」整段送出去，会把中文一起翻掉 —— 额度按整段算（实测一段 117 字全烧掉），
           落地又是整段替换，页面一重画就再烧一次。这里退回「只翻那一句英文」。 */
        var cjkN = (mix.counts.cjk || 0), share = cjkN / (mix.letters || 1);
        if (cjkN >= 6 && share >= 0.15 && /[A-Za-z]{2,}/.test(src)) tgt = true;
      }
      if (tgt) {
        if (!ctxMd) continue;
        sp = foreignSpan(src);
        if (!sp) continue;
      }
      var base = sp ? sp.text : src;
      /* 正文里的许可证名 / 文档标题 / 全大写缩写：本来就不该翻，别发出去白占额度 */
      if (!sp && ctxMd && skipShortEnglish(base)) continue;
      var pr = protect(base);
      if (pr.text.length > BAIDU_MAX_CHARS) continue;       // 超长单节点不拆，留原文
      if (!needTranslate(pr.text)) continue;
      if (isOurOut(norm(pr.text))) continue;        // 页面重画时带回来的就是我们自己的译文
      var top = 0;
      if (p && p.getBoundingClientRect) {
        var r = rects.get(p);
        if (!r) { r = p.getBoundingClientRect(); rects.set(p, r); }
        top = r.top;
        if (!whole && !(r.bottom > -pad && r.top < vh + down)) continue;
      }
      out.push({ node: n, text: pr.text, src: base, tokens: pr.tokens,
        cls: classOf(pr.text, { md: !!ctxMd, body: !ctxMd && inBody(p) }), top: top,
        span: sp ? { s: sp.s, e: sp.e } : null });
    }
    out.sort(function (a, b) { return Math.abs(a.top - vh / 2) - Math.abs(b.top - vh / 2); });
    return out;
  }

  /* 同一个文本节点只收一次：collect 会随页面变化反复跑，同一个中文段落里那句英文
     可能被算成四份候选并进同一个单元，落地时就把「百译:」连贴四遍。 */
  function addNode(u, n) {
    for (var i = 0; i < u.nodes.length; i++) if (u.nodes[i] === n) return;
    u.nodes.push(n);
  }

  function makeUnits(cands) {
    var byKey = {}, units = [];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      var key = c.cls + '|' + c.text;
      var u = byKey[key];
      if (!u) {
        u = { text: c.text, src: c.src, tokens: c.tokens, cls: c.cls, bytes: utf8len(c.text),
          nodes: [], ci: 0, eng: '', out: null };
        byKey[key] = u;
        units.push(u);
      }
      /* 半句翻译的偏移是「这一处」的，挂在节点上而不是单元上 ——
         同一个英文句子出现在两段里，前后偏移并不一样。 */
      if (c.span) c.node.__tr_span = c.span;
      addNode(u, c.node);
    }
    return units;
  }

  var queue = [], pumping = false, pumpTimer = 0, t0 = 0;

  function enqueue(units) {
    if (!units || !units.length) return;
    /* 正在翻的（state.flying）和已经试满次数的（state.tries ≥ MAX_TRIES）不再进队：
       页面每变一次都会重新 collect，不拦的话同一段文字会同时挂三四份请求。 */
    units = units.filter(function (u) {
      var k = keyOf(u);
      return !state.flying[k] && (state.tries[k] || 0) < MAX_TRIES && !cooled(u);
    });
    if (!units.length) return;
    var waiting = {};
    for (var i = 0; i < queue.length; i++) waiting[queue[i].cls + '|' + queue[i].text] = queue[i];
    for (var j = 0; j < units.length; j++) {
      var u = units[j], w = waiting[u.cls + '|' + u.text];
      if (w) { for (var k = 0; k < u.nodes.length; k++) addNode(w, u.nodes[k]); }
      else { waiting[u.cls + '|' + u.text] = u; queue.push(u); }
    }
    if (!t0) t0 = Date.now();
    pump();
  }

  function pump() {
    if (pumping) return;
    if (!queue.length) return;
    pumping = true;
    setBusy(true);
    var seqAt = state.seq;
    var batch = queue;
    queue = [];
    batch.forEach(function (u) { state.flying[keyOf(u)] = 1; });
    routeUnits(batch, seqAt).then(function (units) {
      pumping = false;
      setBusy(false);
      units.forEach(function (u) { delete state.flying[keyOf(u)]; });
      if (seqAt !== state.seq) return;
      /* 没翻成的：记一轮次数，够了就放弃（留原文），别无限重排。 */
      var left = [], wait = 0;
      units.forEach(function (u) {
        if (u.out != null) return;
        if (u.ci >= 99) { setCool(keyOf(u)); return; }
        var k = keyOf(u);
        var n = (state.tries[k] || 0) + 1;
        state.tries[k] = n;
        if (n >= MAX_TRIES) { u.ci = 99; setCool(k); state.giveUp++; return; }
        left.push(u);
        wait = Math.min(RETRY_BASE * n, RETRY_MAX);
      });
      if (left.length) {
        queue = queue.concat(left);
        if (!pumpTimer) {
          pumpTimer = setTimeout(function () { pumpTimer = 0; pump(); }, wait || RETRY_BASE);
        }
        return;
      }
      finish(seqAt);
      if (queue.length) pump();
    });
  }

  function finish(seqAt) {
    if (seqAt !== state.seq) return;
    state.manual = false;
    if (!state.okCount) { t0 = 0; return; }
    state.done = true;
    var ms = Date.now() - (t0 || Date.now());
    t0 = 0;
    var who = Object.keys(state.used);
    var name = who.length > 1 ? window.I18n.t('多引擎协作')
      : who.length === 1 ? engLabel(who[0]) : window.I18n.t('缓存');
    if (state.silent) return;
    state.silent = true;        // 只弹一次：自动补翻不再重复提示
    toast(window.tf('已翻译 {n} 段 · {s} 秒 · {engine}', {
      n: state.okCount, s: Math.max(0.1, ms / 1000).toFixed(1), engine: name
    }));
    if (state.giveUp) {
      state.giveUp = 0;
      toast(window.tf('有 {n} 段没翻成，原文先留着', { n: state.giveUp }));
    }
  }

  /* ================= 页面集成 ================= */
  function pageRoot() { return document.getElementById('view') || document.body; }

  function collectNew() {
    var root = pageRoot();
    var all = [], seen = [];
    var mdRoots = [];
    try { mdRoots = Array.prototype.slice.call(root.querySelectorAll('.md')); } catch (e) { mdRoots = []; }
    for (var i = 0; i < mdRoots.length; i++) {
      var whole = (mdRoots[i].textContent || '').length >= 200;   // 真的是一篇文章才整篇翻
      all = all.concat(collect(mdRoots[i], whole, true));
      seen.push(mdRoots[i]);
    }
    var rest = collect(root, false, false).filter(function (c) {
      for (var m = 0; m < seen.length; m++) if (seen[m].contains(c.node)) return false;
      return true;
    });
    return makeUnits(all.concat(rest));
  }

  /* 页面原地重画后会调 refresh（UI.noticeRefresh）。这里必须过两道闸：
     ① 自动翻译关着、也没有正在手动翻的批次 —— 什么都不做；
        （原来这里不看开关，关了自动翻译，列表一重画就又翻一遍）
     ② 同一组内容 4 秒内刷新到第 3 次 —— 按住 10 秒，掐死「重画↔翻译」的循环。 */
  var rfTimer = 0, rfSig = '', rfAt = 0, rfHits = 0, rfHoldUntil = 0, rfResume = 0;

  function refresh() {
    if (!prefGet(KEY_AUTO, false) && !state.manual) return;
    if (rfTimer) return;
    /* 60ms 而不是 120ms：列表重排后这一小段就是「闪一下英文」的时长 */
    rfTimer = setTimeout(function () {
      rfTimer = 0;
      doRefresh();
    }, 60);
  }

  function doRefresh() {
    if (!prefGet(KEY_AUTO, false) && !state.manual) return;
    var now = Date.now();
    if (now < rfHoldUntil) return;
    /* 先贴缓存：重画出来的还是同一段文字时，这里同步补上，不闪英文 */
    var units = applyCached(collectNew());
    if (!units.length) return;
    var sig = units.map(keyOf).join('\u0001');
    if (sig === rfSig && now - rfAt < 4000) {
      if (++rfHits >= 2) {                  // 同一组内容 4 秒里第 3 次
        /* 掐一下，但必须自己回来：以前按住 10 秒且没人再触发，
           结果就是「闪几下 → 停在原文」。我们的落地已经不会再喂这个计数器
           （落地后的节点带 __tr_done，collect 直接跳），所以 2.5 秒足够断循环。 */
        rfHoldUntil = now + 2500;
        rfHits = 0; rfSig = '';
        if (!rfResume) {
          rfResume = setTimeout(function () {
            rfResume = 0;
            doRefresh();
          }, 2600);
        }
        return;
      }
    } else {
      rfHits = 0;
    }
    rfSig = sig; rfAt = now;
    enqueue(units);
  }

  var watchTimer = 0;
  function schedule(ms) {
    if (watchTimer) return;
    watchTimer = setTimeout(function () {
      watchTimer = 0;
      if (!prefGet(KEY_AUTO, false)) return;
      var units = applyCached(collectNew());
      if (units.length) enqueue(units);
    }, ms || 260);
  }

  function manualTranslate() {
    /* 连点两下「翻译」不该发两轮请求：额度按字符算，第二轮全是同一批文字。
       队列里还有活、或者这一批正在飞，就直接拦下并说明。 */
    if (pumping || queue.length) {
      toast(window.I18n.t('正在翻译，请稍候'));
      return;
    }
    state.silent = false;
    state.manual = true;
    var units = applyCached(collectNew());
    if (!units.length) {
      /* 全都是缓存命中（刚贴完）：也算翻完了，别说「没有需要翻译的内容」 */
      if (state.okCount) { finish(state.seq); return; }
      toast(window.I18n.t('这一页没有需要翻译的内容'));
      return;
    }
    enqueue(units);
  }

  function restoreAll(silent) {
    state.manual = false;
    state.seq++;
    setBusy(false);
    pumping = false; queue = [];
    if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = 0; }
    var n = 0;
    for (var i = 0; i < state.nodes.length; i++) {
      var node = state.nodes[i];
      try {
        if (node.__tr_orig !== undefined) { node.nodeValue = node.__tr_orig; delete node.__tr_orig; n++; }
        delete node.__tr_done;
        var p = node.parentElement;
        if (p && p.getAttribute && p.getAttribute('data-translated') === 'true') p.removeAttribute('data-translated');
      } catch (e) { }
    }
    /* 原地重画过的节点换了替身，标记留在旧父元素上：整页扫一遍清掉 */
    try {
      var mark = pageRoot().querySelectorAll('[data-translated="true"]');
      for (var j = 0; j < mark.length; j++) mark[j].removeAttribute('data-translated');
    } catch (e) { }
    state.nodes = [];
    state.okCount = 0; state.done = false; state.used = {}; t0 = 0;
    resetTries();
    flushCache();
    if (n && !silent) toast(window.I18n.t('已还原原文'));
  }

  function resetTries() {
    state.tries = {};
    state.flying = {};
    state.cool = {};
    state.giveUp = 0;
    if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = 0; }
  }

  function onRoute() {
    state.seq++;
    setBusy(false);
    pumping = false; queue = [];
    if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = 0; }
    state.nodes = []; state.okCount = 0; state.done = false; state.used = {}; t0 = 0;
    resetTries();
    flushCache();
    if (prefGet(KEY_AUTO, false)) autoTranslate(3);
  }
  function patchHistory() {
    if (patchHistory._on) return;
    patchHistory._on = true;
    ['pushState', 'replaceState'].forEach(function (fn) {
      var orig = history[fn];
      if (typeof orig !== 'function') return;
      history[fn] = function () {
        var r = orig.apply(this, arguments);
        try { onRoute(); } catch (e) { }
        return r;
      };
    });
    window.addEventListener('hashchange', onRoute);
    window.addEventListener('popstate', onRoute);
  }

  function autoTranslate(rounds) {
    var mySeq = state.seq;
    var n = rounds || 2, i = 0;
    (function tick() {
      if (mySeq !== state.seq) return;
      if (!prefGet(KEY_AUTO, false)) return;
      if (pumping) { if (i < n) { i++; setTimeout(tick, 600); } return; }
      var units = collectNew();
      if (units.length) enqueue(units);
      if (i < n) { i++; setTimeout(tick, i === 1 ? 300 : 500); }
    })();
  }

  function watchView() {
    var view = pageRoot();
    if (!view || !window.MutationObserver) return;
    new MutationObserver(function (records) {
      if (!prefGet(KEY_AUTO, false)) return;
      /* 我们自己落地只是改 nodeValue，这些变更不必再采集一遍：
         每翻完一批都会立刻回报一次，整页 walk 全白跑（长列表滚动时最贵）。
         逐个看变更记录，全是「已翻节点上的文字变化」就直接略过；
         页面自己换文本节点（childList）或改别的文字，照常 refresh。 */
      var mine = true;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        /* 只有「内容仍是我们写进去的那份」才算自我写入；页面把文字改回原文
           （相对时间刷新、列表原地回填）时内容对不上，要照常采集。 */
        if (r.type === 'characterData' && r.target && r.target.__tr_done &&
          String(r.target.nodeValue) === r.target.__tr_sig) continue;
        mine = false;
        break;
      }
      if (mine) return;
      /* 走 refresh（60ms 合并 + 先贴缓存）：原来这条 260ms 的慢路径正是
         「列表重排后闪一下英文」的时长；缓存命中时现在是同帧补回。 */
      refresh();
    }).observe(view, { childList: true, subtree: true, characterData: true });
  }
  function watchScroll() {
    if (watchScroll._on) return;
    watchScroll._on = true;
    var t = 0;
    document.addEventListener('scroll', function () {
      if (!prefGet(KEY_AUTO, false)) return;
      clearTimeout(t);
      t = setTimeout(function () { schedule(60); }, 250);
    }, { capture: true, passive: true });
  }

  /* ================= 按钮 ================= */
  var btn = null;
  var TR_NO_BTN = { '/profile': 1, '/settings': 1, '/downloads': 1 };
  function trBtnAllowed() {
    var h = (location.hash || '').replace(/^#/, '').split('?')[0];
    return !TR_NO_BTN[h];
  }
  function setBusy(on) {
    state.busy = !!on;
    if (btn) btn.classList.toggle('busy', !!on);
  }
  function setOn(on) {
    if (!btn) return;
    btn.classList.toggle('on', !!on);
    btn.innerHTML = icon('globe', 20);
    btn.setAttribute('aria-label', on ? window.I18n.t('关闭翻译') : window.I18n.t('开启翻译'));
  }
  function mount() {
    var box = document.getElementById('appbar-actions');
    if (!trBtnAllowed()) {
      if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
      return;
    }
    if (box) {
      if (btn && btn.parentNode === box) return;
      btn = document.createElement('button');
      btn.id = 'tr-btn';
      btn.className = 'icon-btn tr-btn';
      box.appendChild(btn);
    } else if (!btn) {
      btn = document.createElement('button');
      btn.id = 'tr-fab';
      btn.className = 'tr-btn tr-fab';
      document.body.appendChild(btn);
    }
    setOn(prefGet(KEY_AUTO, false));
    bind(btn);
  }
  function toggle() {
    if (prefGet(KEY_AUTO, false)) {
      prefSet(KEY_AUTO, false);
      restoreAll();
      setOn(false);
      toast(window.I18n.t('已关闭自动翻译'));
    } else {
      prefSet(KEY_AUTO, true);
      setOn(true);
      manualTranslate();
    }
  }
  function bind(el) {
    var timer = 0, longPressed = false;
    el.addEventListener('click', function (e) {
      e.preventDefault();
      if (longPressed) { longPressed = false; return; }
      if (window.UI && UI.haptic) UI.haptic();
      toggle();
    });
    el.addEventListener('touchstart', function () {
      longPressed = false;
      timer = setTimeout(function () { longPressed = true; openMenu(); }, 550);
    }, { passive: true });
    el.addEventListener('touchend', function () { clearTimeout(timer); });
    el.addEventListener('touchmove', function () { clearTimeout(timer); });
  }
  function watchAppbar() {
    var box = document.getElementById('appbar-actions');
    if (!box || !window.MutationObserver) return;
    new MutationObserver(function () {
      if (!document.getElementById('tr-btn')) { btn = null; mount(); }
    }).observe(box, { childList: true });
  }

  /* ================= 菜单与设置 ================= */
  function targetLabel(k) {
    for (var i = 0; i < TARGETS.length; i++) if (TARGETS[i].key === k) return TARGETS[i];
    return TARGETS[0];
  }
  /* 菜单行右侧：只放一个短数，明细在引擎面板里 */
  function usageText() {
    var n = baiduSpent() + deeplSpentView() + bingSpent();
    if (!deeplKey() && !baiduAppid() && !n) return window.I18n.t('未配置');
    return window.tf('本月已用 {n} 字符', { n: n });
  }
  function openMenu() {
    if (!window.UI || !UI.menu) return;
    UI.menu(window.I18n.t('翻译'), [
      { key: 'auto', label: window.I18n.t('打开页面时自动翻译'),
        value: prefGet(KEY_AUTO, false) ? window.I18n.t('已开启') : window.I18n.t('关'), icon: 'zap' },
      { key: 'again', label: window.I18n.t('重新翻译本页'), icon: 'sync' },
      { key: 'lang', label: window.I18n.t('翻译成'), value: targetLabel(TO).label, icon: 'globe' },
      { key: 'eng', label: window.I18n.t('翻译引擎与密钥'), value: usageText(), icon: 'gear' },
      { key: 'clear', label: window.I18n.t('清空译文缓存'), icon: 'trash' }
    ]).then(function (k) {
      if (k === 'auto') { toggle(); return; }
      if (k === 'again') { restoreAll(true); setTimeout(manualTranslate, 60); return; }
      if (k === 'lang') { pickTarget(); return; }
      if (k === 'eng') { engineSheet(); return; }
      if (k === 'clear') clearCache();
    });
  }
  function pickTarget() {
    if (!window.UI || !UI.choose) return;
    UI.choose(window.I18n.t('翻译成哪种语言'),
      TARGETS.map(function (t) { return { key: t.key, label: t.label, icon: 'globe' }; }),
      TO, function (k) {
        if (!k || k === TO) return;
        TO = normalizeTarget(k);
        prefSet(KEY_TARGET, TO);
        clearCache(true);
        restoreAll(true);
        toast(window.tf('已切换为 {lang}', { lang: targetLabel(TO).short }));
        setTimeout(manualTranslate, 80);
      });
  }
  /* 面板里每家的第二行：密钥状态 + 本月用量（只统计，不拦） */
  function statusLine(k) {
    if (k === 'baidu') {
      if (!(baiduAppid() && baiduKey())) return window.I18n.t('未填 APP ID 或密钥');
      var bq = window.tf('月额度:{n}/{m}字符', { n: baiduSpent(), m: MONTH_CAP });
      return window.I18n.t('已填 APP ID 与密钥') + ' · ' + bq +
        (deadToday('baidu') ? ' · ' + window.I18n.t('今日额度已用完') : '') + retryHint('baidu');
    }
    if (k === 'deepl') {
      if (!deeplKey()) return window.I18n.t('未填 Key');
      var dq = window.tf('月额度:{n}/{m}字符', { n: deeplSpentView(), m: deeplCapView() });
      return window.I18n.t('已填 Key') + ' · ' + dq +
        (deadToday('deepl') ? ' · ' + window.I18n.t('今日额度已用完，长文本走百度') : '') + retryHint('deepl');
    }
    return window.I18n.t('匿名通道 · 无需 Key（本月已用') + ' ' + bingSpent() + ' ' +
      window.I18n.t('字符）') +
      (deadToday('bing') ? ' · ' + window.I18n.t('今日请求过多，暂退让') : '') + retryHint('bing');
  }
  /* 手动启用放行的那一轮：标签还在，但调度已经恢复，得让用户看出来在试 */
  function retryHint(k) {
    return (deadToday(k) && trialOn(k)) ? ' · ' + window.I18n.t('正在重试') : '';
  }
  function engineSheet() {
    if (!window.UI || !UI.sheet) return;
    var rows = [
      { k: 'baidu', title: window.I18n.t('百度翻译'), role: window.I18n.t('主力：短标签与中等段落') },
      { k: 'deepl', title: 'DeepL', role: window.I18n.t('提质：README / 长段落') },
      { k: 'bing', title: 'Bing', role: window.I18n.t('兜底：匿名网页链路，无需 Key') }
    ];
    var html = '<div class="set-group">';
    rows.forEach(function (r) {
      var off = paused(r.k);
      html += '<div class="set-row static" style="cursor:default;flex-direction:column;align-items:stretch;gap:6px">' +
        '<div style="display:flex;align-items:center;gap:8px">' +
        '<span style="flex:1;min-width:0;font-size:14px' + (off ? ';opacity:.5' : '') + '">' + esc(r.title) + '</span>' +
        (r.k === 'bing' ? '' : '<button class="btn sm" data-key="' + r.k + '">' + (r.k === 'deepl' ? 'Key' : 'APP ID') + '</button>') +
        '<button class="btn sm" data-off="' + r.k + '">' + (off ? window.I18n.t('启用') : window.I18n.t('停用')) + '</button>' +
        '</div>' +
        '<div class="row-desc" style="margin:0">' + esc(r.role) + '</div>' +
        '<div class="row-desc" style="margin:0;opacity:.72" data-trstat="' + r.k + '">' + esc(statusLine(r.k)) + '</div>' +
        '</div>';
    });
    html += '</div>';
    html += '<p class="muted tiny" style="margin:6px 2px 0">' +
      esc(window.I18n.t('额度报错当天自动停用；手动「启用」只是再试一次，仍报额度就继续停用，「今日额度已用完」标签保留到真调通为止，调通即清统计与标签。')) +
      '</p>';
    UI.sheet({
      title: window.I18n.t('翻译引擎与密钥'), icon: 'gear', body: html,
      onMount: function (bodyEl) {
        /* 打开面板顺便问一次 DeepL 官方用量；拿到了就地把这行改成服务端真数 */
        refreshDeeplUsage().then(function (v) {
          if (!v) return;
          try {
            var el = bodyEl.querySelector('[data-trstat="deepl"]');
            if (el) el.textContent = statusLine('deepl');
          } catch (e) { }
        });
        bodyEl.onclick = function (ev) {
          var t = ev.target;
          while (t && t !== bodyEl && t.tagName !== 'BUTTON') t = t.parentNode;
          if (!t || t === bodyEl) return;
          var key = t.getAttribute('data-key');
          var off = t.getAttribute('data-off');
          if (key === 'baidu') { editBaiduKeys(); return; }
          if (key === 'deepl') { editDeeplKey(); return; }
          if (off) {
            var wasPaused = paused(off);
            /* 点「启用」= 回到正常运行，不是「今天免封」：
               额度停用只清当天标记，绝不写进「用户停用」名单（写进去就跨天还关着）。 */
            setOff(off, !wasPaused);
            if (wasPaused) {
              /* 顺带把这一批的失败计数与冷却清掉：不清的话同一个 key 还要再等
                 60 秒才重排队，「点了启用却没反应」就是这么来的 */
              resetTries();
              /* 只给这一轮放行（内存里的 trial），不写任何「豁免」：
                 再报额度就照旧自动停用；「今日额度已用完」标签也故意留着，
                 它说的是服务端当天确实报过额度，只有真调通一次（noteOk）才翻篇。 */
              if (deadToday(off)) {
                trialMark(off);
                toast(window.tf('已重新尝试 {s}：额度标记保留，调通后自动清除', { s: engLabel(off) }));
              }
            } else {
              delete state.trial[off];   // 主动停用：把这一轮放行也收回去
            }
            if (window.UI.closeSheet) UI.closeSheet();
            engineSheet();
          }
        };
      }
    });
  }
  function editBaiduKeys() {
    if (!window.UI || !UI.prompt) return;
    UI.prompt(window.I18n.t('百度翻译 APP ID'), {
      desc: window.I18n.t('在百度翻译开放平台「管理控制台 → 开发者信息」里能看到 APP ID 与密钥；只存本机，不上传。') +
        ' https://fanyi-api.baidu.com/manage/developer',
      value: baiduAppid(), placeholder: '20240101000000000'
    }).then(function (v1) {
      if (v1 === null || v1 === undefined) return;
      var appid = String(v1).trim();
      if (!appid) { prefSet(KEY_BAIDU_APPID, ''); prefSet(KEY_BAIDU_KEY, ''); toast(window.I18n.t('已清空百度配置')); return; }
      UI.prompt(window.I18n.t('百度翻译密钥'), {
        desc: window.I18n.t('与上面那个 APP ID 配对的密钥（32 位）。只存本机，不上传。'),
        value: baiduKey(), placeholder: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
      }).then(function (v2) {
        if (v2 === null || v2 === undefined) return;
        var key = String(v2).trim();
        if (!key) { prefSet(KEY_BAIDU_APPID, appid); prefSet(KEY_BAIDU_KEY, ''); toast(window.I18n.t('已保存 APP ID，还没填密钥')); return; }
        toast(window.I18n.t('正在验证，通过后才保存…'));
        var salt = String(Math.floor(Math.random() * 1e9));
        var body = 'q=hello&from=auto&to=zh&appid=' + encodeURIComponent(appid) +
          '&salt=' + salt + '&sign=' + md5hex(appid + 'hello' + salt + key);
        rawRequest('POST', BAIDU_API, body, { 'Content-Type': 'application/x-www-form-urlencoded' })
          .then(function (res) {
            var d = null;
            try { d = JSON.parse(String(res.body || '')); } catch (e) { d = null; }
            if (!d || d.error_code) throw baiduErr(d ? d.error_code : res.status, d ? d.error_msg : '');
            prefSet(KEY_BAIDU_APPID, appid);
            prefSet(KEY_BAIDU_KEY, key);
            setOff('baidu', false);
            toast(window.I18n.t('百度翻译可用，已保存'));
          }, function (err) {
            toast(window.I18n.t('验证失败，未保存：') + String((err && err.message) || err));
          });
      });
    });
  }
  function editDeeplKey() {
    if (!window.UI || !UI.prompt) return;
    UI.prompt(window.I18n.t('DeepL API Key'), {
      desc: window.I18n.t('填 DeepL 官方 API 的 Key（免费档以 :fx 结尾）。只存在本机，不上传。') +
        ' https://www.deepl.com/pro-api',
      value: deeplKey(), placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx'
    }).then(function (v) {
      if (v === null || v === undefined) return;
      var key = String(v).trim();
      if (!key) { prefSet(KEY_DEEPL, ''); toast(window.I18n.t('已清空 DeepL Key')); return; }
      toast(window.I18n.t('正在验证 Key，通过后才保存…'));
      var body = 'text=hello&target_lang=' + encodeURIComponent(deeplLang(TO) || 'ZH-HANS');
      var host = deeplHost();
      rawRequest('POST', host + '/v2/translate', body, {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': 'DeepL-Auth-Key ' + key
      }).then(function (res) {
        var d = null;
        try { d = JSON.parse(String(res.body || '')); } catch (e) { d = null; }
        if (res.status >= 200 && res.status < 300 && d && d.translations) {
          prefSet(KEY_DEEPL, key);
          prefSet(KEY_DEEPL_DEAD, '');
          setOff('deepl', false);
          toast(window.I18n.t('DeepL 可用，已保存'));
          return;
        }
        if (res.status === 403) {
          var low = String(res.body || '').toLowerCase();
          var other = host === DEEPL_FREE_HOST ? DEEPL_PRO_HOST : DEEPL_FREE_HOST;
          if (low.indexOf('api-free.deepl.com') >= 0 || low.indexOf('api.deepl.com') >= 0) {
            prefSet(KEY_DEEPL, key);
            prefSet(KEY_DEEPL_HOST, other);
            toast(window.I18n.t('Key 与免费/付费域名不匹配，已自动换域名保存'));
            return;
          }
          throw new Error(window.I18n.t('DeepL 拒绝访问：Key 无效'));
        }
        if (res.status === 456) throw new Error(window.I18n.t('DeepL 额度已用完，今天先歇着'));
        throw new Error('DeepL HTTP ' + res.status);
      }).catch(function (err) {
        toast(window.I18n.t('验证失败，未保存：') + String((err && err.message) || err));
      });
    });
  }

  /* ================= 迁移 / 导出 / 初始化 ================= */
  function orderList() { return ['baidu', 'deepl', 'bing']; }
  function migrate() {
    if (prefGet('gh_tr_v6', '') !== '1') {
      /* 旧版那套「整天不自动封」用 gh_tr_force_on，1.4.11 起废弃，老记录清掉；
         现在的手动启用只写内存里的 trial（见 trialOn()），不落盘，两者不共用键。 */
      prefDel('gh_tr_force_on');
      prefSet('gh_tr_v6', '1');
    }
    if (prefGet('gh_tr_v5', '') !== '1') {
      /* 1.3.65 起额度「只统计、不拦」，1.3.73 收尾：只清真正没用的旧键。
         注意别再删 KEY_DEEPL_USED / KEY_BING_USED —— 那是当前还在用的本月记账，
         早先在这里一起删过，等于把正在用的数当垃圾清了。 */
      prefDel('gh_tr_deepl_daily');     // 1.3.64 的「每日额度」计数
      prefDel('gh_tr_mm_quota');        // 更早的 MyMemory 配额键
      prefDel(KEY_MM_DEAD); prefDel(KEY_MM_USED);   // MyMemory 已由 Bing 取代
      prefDel('gh_tr_v4');              // 上一轮迁移标记，任务已完成
      prefSet('gh_tr_v5', '1');
    }
    if (prefGet(KEY_MIG, '') === '1') return;
    for (var i = 0; i < LEGACY_KEYS.length; i++) prefDel(LEGACY_KEYS[i]);
    prefSet(KEY_MIG, '1');
  }

  function init() {
    migrate();
    cacheLoad();
    mount();
    watchAppbar();
    patchHistory();
    watchView();
    watchScroll();
    bindBlockMenu();
    if (prefGet(KEY_AUTO, false)) {
      setTimeout(function () {
        var units = collectNew();
        if (units.length) enqueue(units);
      }, 120);
      autoTranslate(3);
    }
  }

  window.GhTranslator = {
    translate: manualTranslate,
    restore: function () { restoreAll(); },
    toggle: toggle,
    refresh: function () { refresh(); },
    menu: openMenu,
    retranslate: retranslate,
    chooseEngine: engineSheet,
    manage: engineSheet,
    clearCache: function () { clearCache(true); },
    cacheInfo: cacheInfo,
    setTarget: function (k) {
      TO = normalizeTarget(k);
      prefSet(KEY_TARGET, TO);
      clearCache(true);
      restoreAll(true);
    },
    targets: TARGETS,
    probe: function () {
      var out = [];
      out.push((baiduAppid() && baiduKey())
        ? baiduBatch(['hello']).then(function (a) { return { engine: 'baidu', ok: true, sample: a[0] }; }, function () { return { engine: 'baidu', ok: false }; })
        : Promise.resolve({ engine: 'baidu', ok: false }));
      out.push(deeplKey()
        ? deeplPost('text=hello&target_lang=' + encodeURIComponent(deeplLang(TO) || 'ZH-HANS')).then(function () { return { engine: 'deepl', ok: true }; }, function () { return { engine: 'deepl', ok: false }; })
        : Promise.resolve({ engine: 'deepl', ok: false }));
      return Promise.all(out);
    },
    /* 设置页那一行要的元信息（沿用旧接口名，page-user.js 不用改） */
    _order: function () { return orderList().filter(function (k) { return !isOff(k); }).concat(offList()); },
    _off: function () { return offList().slice(); },
    _short: function (k) { return engLabel(k); },
    _state: function () {
      return { busy: state.busy, seq: state.seq, done: state.done, nodes: state.nodes.length,
        okCount: state.okCount, engine: '', cur: 'auto', target: TO };
    },
    _cache: cache,
    _usage: function () {
      var u = deeplUsageCache();
      return { baidu: baiduSpent(), deepl: deeplSpentView(), bing: bingSpent(), cap: MONTH_CAP,
        deeplCap: deeplCapView(), deeplLive: !!u };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
