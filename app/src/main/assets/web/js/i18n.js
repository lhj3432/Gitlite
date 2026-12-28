/* ============================================================
 * i18n.js — 界面多语言
 *
 * 必须在所有业务脚本之前加载（icons.js 之前）。但它**不依赖**它们：
 * 定义时只读 navigator.language，Store 和 Router 都留到运行时再取 ——
 * 否则这一层会因为「api.js 还没定义 Store」直接抛错，整个 App 白屏。
 *
 * ══ 为什么是「查表」而不是「翻译」 ══
 * translate.js 翻的是**页面上从 GitHub 拉来的内容**（README、issue 正文）。
 * 这里管的是**界面自己的文案**（底栏、设置项）。两套互不干扰：
 * 开着整页翻译，界面仍是这套语言。
 *
 * ══ 缺词怎么办 ══
 * 查不到就回落中文，中文也查不到就返回 key 本身。
 * 刻意不做「缺失告警」：词条是渐进式补的，一次性铺完 6000 行风险太大，
 * 与其让一处漏改把界面炸成 undefined，不如退成中文 —— 至少还能用。
 * ============================================================ */
(function () {
  'use strict';

  var ZH = {
    /* ---- 底栏 ---- */
    'tab.home': '首页',
    'tab.explore': '探索',
    'tab.search': '搜索',
    'tab.profile': '我的',

    /* ---- 启动屏 ---- */
    'splash.sub': 'GitHub 客户端',

    /* ---- 通用 ---- */

    /* ---- 设置页 ---- */
    'settings.title': '设置',
    'settings.appearance': '主题外观',
    'settings.appearance.auto': '跟随系统',
    'settings.appearance.light': '浅色',
    'settings.appearance.dark': '深色',
    'settings.codeFont': '代码字号',
    'settings.startTab': '启动页',
    'settings.startTab.home': '首页',
    'settings.startTab.explore': '探索',
    'settings.startTab.search': '搜索',
    'settings.startTab.profile': '我的',
    'settings.quota': 'API 配额',
    'settings.cache': '清除缓存',
    'settings.about': '关于 GitLite',
    'settings.lang': '界面语言',
    'settings.lang.auto': '跟随系统',
    'settings.lang.zh': '简体中文',
    'settings.lang.en': 'English',
    'settings.login': '登录 GitHub',
    'settings.loginOwn': '登录自己的令牌',
    'settings.switchAccount': '切换账号',
    'settings.note.login': '登录后可解锁通知、评论、Star 等完整能力。',

    /* ---- 我的 ---- */
    'me.edit': '编辑资料',
    'me.newRepo': '新建仓库',
    'me.newGist': '新建 Gist',
    'me.manage': '查看合集',
    'me.repos': '我的仓库',
    'me.stars': '我的 Star',
    'me.issues': '我的议题',
    'me.prs': '我的 PR',
    'me.orgs': '我的组织',
    'me.notifications': '我的通知',
    'me.settings': '设置',
    'me.gists': '我的 Gist',
    'me.notSet': '未设置',

    /* ---- 统计 ---- */
    'stats.repos': '仓库',
    'stats.followers': '粉丝',
    'stats.following': '关注',

    /* ---- 语言切换弹层 ---- */
    'lang.title': '界面语言',
    'lang.switched': '已切换为中文',
    'lang.switched.en': 'Language switched to English'
  };

  var EN = {
    /* ---- Tab bar ---- */
    'tab.home': 'Home',
    'tab.explore': 'Explore',
    'tab.search': 'Search',
    'tab.profile': 'Me',

    /* ---- Back-to-browser chip in the app bar ---- */

    /* ---- Splash ---- */
    'splash.sub': 'GitHub Client',

    /* ---- Common ---- */

    /* ---- Settings ---- */
    'settings.title': 'Settings',
    'settings.appearance': 'Appearance',
    'settings.appearance.auto': 'System',
    'settings.appearance.light': 'Light',
    'settings.appearance.dark': 'Dark',
    'settings.codeFont': 'Code Font Size',
    'settings.startTab': 'Start Page',
    'settings.startTab.home': 'Home',
    'settings.startTab.explore': 'Explore',
    'settings.startTab.search': 'Search',
    'settings.startTab.profile': 'Me',
    'settings.quota': 'API Quota',
    'settings.cache': 'Clear Cache',
    'settings.about': 'About GitLite',
    'settings.lang': 'Language',
    'settings.lang.auto': 'Follow System',
    'settings.lang.zh': '简体中文',
    'settings.lang.en': 'English',
    'settings.login': 'Sign in to GitHub',
    'settings.loginOwn': 'Sign in with your token',
    'settings.switchAccount': 'Switch Account',
    'settings.note.login': 'Sign in to unlock notifications, comments, starring and more.',

    /* ---- Me ---- */
    'me.edit': 'Edit Profile',
    'me.newRepo': 'New Repository',
    'me.newGist': 'New Gist',
    'me.manage': 'View Collections',
    'me.repos': 'My Repositories',
    'me.stars': 'My Stars',
    'me.issues': 'My Issues',
    'me.prs': 'My PRs',
    'me.orgs': 'My Organizations',
    'me.notifications': 'My Notifications',
    'me.settings': 'Settings',
    'me.gists': 'My Gists',
    'me.notSet': 'Not set',

    /* ---- Stats ---- */
    'stats.repos': 'Repositories',
    'stats.followers': 'Followers',
    'stats.following': 'Following',

    /* ---- Language sheet ---- */
    'lang.title': 'Language',
    'lang.switched': '已切换为中文',
    'lang.switched.en': 'Language switched to English'
  };

  /* 语言包只有中文和英文两套。
     「天道仙文」（wx）那一套已按用户要求整条移除：语言选择里不再出现，
     语言包文件（i18n-tiandao.js）也删了 —— 老用户的存档里可能还留着
     'wx'，getManual() 会把它当作非法值丢掉（见下面的清洗）。 */
  var PACKS = { zh: ZH, en: EN };
  var DEFAULT = 'zh';
  var cur = null;
  var manual = null;            // null = 还没读过存档
  var STORE_KEY = 'gh_lang';

  /* ---- 读存档：留到运行时，定义时 Store 还不存在 ---- */
  function getManual() {
    if (manual === null) {
      try {
        manual = (window.Store && window.Store.get)
          ? (window.Store.get(STORE_KEY, '') || '') : '';
      } catch (e) {
     manual = ''; }
      /* 老存档里可能是已经下线的语言码（'wx'）：不认识就当没设过，
         回落到「跟随系统」。不清这条存档 —— 万一以后又加回来，
         用户的偏好还在。 */
      if (manual && !PACKS[manual]) manual = '';
    }
    return manual;
  }

  /**
   * 跟随系统：把 navigator.language 归到我们有的那一档。
   * 'zh-CN' / 'zh-TW' / 'zh' → zh；'en-US' / 'en-GB' → en；
   * 其余（日、德、法…）目前没有对应语言包，回落中文 ——
   * 宁可给一个能用的界面，也不要把整页变成 undefined。
   */
  function fromSystem() {
    var l = '';
    try { l = String(navigator.language || navigator.userLanguage || ''); } catch (e) {
    }
    l = l.toLowerCase();
    if (l.indexOf('zh') === 0) return 'zh';
    if (l.indexOf('en') === 0) return 'en';
    return DEFAULT;
  }

  function resolve() {
    var m = getManual();
    if (PACKS[m]) return m;          // 手动固定过
    return fromSystem();             // 跟随系统
  }

  /** 当前生效的语言码（'zh' / 'en'） */
  function lang() {
    if (!cur) cur = resolve();
    return cur;
  }

  /**
   * 查词条。
   * @param key      词条 key，如 'settings.title'
   * @param fallback 两个语言包都没有时返回的兜底（缺省返回 key 本身）
   */
  var CJK = /[\u4e00-\u9fff]/;

  function t(key, fallback) {
    var pack = PACKS[lang()] || ZH;
    var v = pack[key];
    /* 界面里写死的中文是「以中文为键」批量转换过来的（见 i18n-strings.js）：
     * 业务代码里写 t('删除')，中文模式下这张表根本不参与，
     * 英文模式下才查它。好处是漏一个词也只是那一处退回中文，不会炸。 */
    if ((v === undefined || v === null || v === '') && lang() !== 'zh') {
      try {
        /* 中文模式下这张表不参与；英文走 I18N_STRINGS。
           还是没命中则原样返回 key（即中文），由下面的回落接住。 */
        var flat = window.I18N_STRINGS;
        if (flat && flat[key]) v = flat[key];
      } catch (e) {
    }
    }
    if (v === undefined || v === null || v === '') v = ZH[key];   // 缺词回落中文
    if (v === undefined || v === null || v === '') {
      /* 「整块 HTML 当一个词条」的历史写法（一大批表单写成
         t('<div class="field"><label>克隆地址</label>')）。
         这种长串不在词表里，直接回落就等于整块永远是中文。
         于是把串里的文字片段逐段再翻一次：标签照抄，文字翻，属性里的
         placeholder / title / aria-label 也翻。中文模式下不动，
         避免把已经正确的文本再走一遍。 */
      if (lang() !== 'zh' && typeof key === 'string' && key.indexOf('<') >= 0) {
        var out = key.replace(/(placeholder|title|aria-label)="([^"]*)"/g, function (m0, a, val) {
          return a + '="' + (CJK.test(val) ? t(val) : val) + '"';
        });
        out = out.replace(/[^<>]+/g, function (seg) {
          if (!CJK.test(seg)) return seg;
          var lead = (seg.match(/^\s*/) || [''])[0];
          var tail = (seg.match(/\s*$/) || [''])[0];
          var body = seg.trim();
          if (!body) return seg;
          return lead + t(body) + tail;
        });
        if (out !== key) return out;
      }
      return fallback === undefined ? key : fallback;
    }
    return v;
  }

  /** 手动设置存的是什么（'' = 跟随系统） */
  function pref() { return getManual(); }

  /**
   * 把 [data-i18n] 元素填上当前语言的文案。
   * HTML 里那些写死的中文（底栏、启动屏）走这条路 —— 它们没有对应的
   * 生成代码，只能靠属性标记。
   */
  function applyDom(root) {
    var scope = root || document;
    var list = [];
    try { list = scope.querySelectorAll('[data-i18n]'); } catch (e) {
     return 0; }
    var n = 0;
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      var k = el.getAttribute('data-i18n');
      if (!k) continue;
      var v = t(k);
      if (v) { el.textContent = v; n++; }
    }
    /* 纯图标按钮没有可见文字，文案全在属性上（返回 / 新建 / 下载通道管理…）。
       index.html 里写成 data-i18n-aria / data-i18n-title，切语言时才跟着变。 */
    var pairs = [['data-i18n-aria', 'aria-label'], ['data-i18n-title', 'title']];
    for (var p = 0; p < pairs.length; p++) {
      var sel = '[' + pairs[p][0] + ']';
      var els = [];
      try { els = scope.querySelectorAll(sel); } catch (e) { els = []; }
      for (var j = 0; j < els.length; j++) {
        var key = els[j].getAttribute(pairs[p][0]);
        var val = key ? t(key) : '';
        if (val) { els[j].setAttribute(pairs[p][1], val); n++; }
      }
    }
    return n;
  }

  /**
   * 切换语言并重画界面。
   * @param code 'zh' / 'en' / ''（'' = 跟随系统）
   */
  function setLang(code) {
    code = PACKS[code] ? code : '';
    manual = code;
    try { if (window.Store && window.Store.set) window.Store.set(STORE_KEY, code); } catch (e) {
    }
    cur = resolve();
    /* <html lang> 跟着改：屏幕阅读器、系统字体回退都看它 */
    try { document.documentElement.setAttribute('lang', cur === 'en' ? 'en' : 'zh-CN'); } catch (e) {
    }
    applyDom(document);
    /* 页面里那些由 JS 生成的文案（设置项、我的页列表）不在 [data-i18n] 上，
     * 只能整页重画。Router.reload() 就是重跑当前路由的 render。 */
    try { if (window.Router && window.Router.reload) window.Router.reload(); } catch (e) {
    }
    return cur;
  }

  /** 语言选择弹层：跟随系统 / 简体中文 / English */
  function chooseSheet() {
    var opts = [
      { key: '', label: t('settings.lang.auto'), icon: 'device-desktop' },
      { key: 'zh', label: t('settings.lang.zh'), icon: 'globe' },
      { key: 'en', label: t('settings.lang.en'), icon: 'globe' }
    ];
    var now = pref();
    if (window.UI && typeof window.UI.choose === 'function') {
      /* 第三个参数是「当前选中项」——少了它，弹层里没有勾，
         用户看不出自己现在用的是哪一种。 */
      window.UI.choose(t('lang.title'), opts, now, function (k) {
        if (k === now) return;
        var got = setLang(k);
        if (window.UI && window.UI.toast) {
          window.UI.toast(got === 'en' ? t('lang.switched.en') : t('lang.switched'));
        }
      });
      return;
    }
    /* UI.choose 不可用时退化成直接切：有总比点了没反应强 */
    setLang(now === 'en' ? 'zh' : 'en');
  }

  /**
   * tf('保存失败：{msg}', {msg: e.message}) —— 带占位符的整句翻译。
   *
   * 为什么需要：以前大量文案是「t('保存失败：') + e.message」这样拼出来的，
   * 英文界面只能翻到前半句，后半句（尤其是带变量的部分）永远是中文，
   * 或者语序完全不对（英文里 "failed: xxx" 和 "xxx failed" 是两回事）。
   * 只要整句进字典、变量走占位符，翻译才是完整的。
   */
  function tf(key, vars) {
    var s = t(key);
    if (!vars) return s;
    return String(s).replace(/\{(\w+)\}/g, function (m, k) {
      return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m;
    });
  }

  window.I18n = {
    t: t,
    tf: tf,
    lang: lang,
    pref: pref,
    setLang: setLang,
    applyDom: applyDom,
    chooseSheet: chooseSheet,
    packs: PACKS,
    codes: ['zh', 'en']
  };
  /* 快捷方式：业务代码里写 t('key') 比 I18n.t 短，也更像别的项目的习惯 */
  window.t = t;
  window.tf = tf;

  /* 原来这里挂着一个 bootWx()：启动时若语言是「天道仙文」就补装它的
     DOM 兜底层。仙文已整条移除，这段自检也一并删掉 —— 少一个
     MutationObserver 常驻在整页上，长时间读长 README 也更省电。 */
})();
