/* ============================================================
 * app.js — 路由、主题、导航、通知轮询与启动流程
 * ============================================================ */
(function () {
  'use strict';
  var U = window.Util, UI = window.UI, P = window.Pages;

  var RESERVED = ['login', 'notifications', 'explore', 'search', 'settings', 'downloads', 'gists', 'gist', 'issues', 'pulls', 'orgs', 'topics', 'apps', 'sponsors', 'collections', 'trending', 'events', 'marketplace', 'about', 'profile'];

  /* 右上角「下载管理」入口的当前按钮实例（角标刷新用；不在该页时为 null） */

  /*
   * 取身份，失败先静默重试几次再认输。
   *
   * 为什么需要它：链路上的偶发拦截（VPN / 代理 / 网关）会返回
   *   403 {"detail":"No policy rule matched the request"}
   * 这不是 GitHub 的答复，重试一次往往就通了。而以前身份拉取只跑一次，
   * 失败立刻 gate(0, true) → 铺出「需要联网完成一次验证」——
   * 用户满格信号却看到这页，以为是 App 坏了。
   *
   * 所以：拿不到身份时先在后台重试，重试成功用户完全无感。
   * 全部失败才走原来的判定（fail-closed / 401 放行）。
   *
   * 注意 me() 默认带 60 秒缓存，重试必须 cache:0 + dedupe:false，
   * 否则每一次重试都命中同一份缓存结果，等于没重试。
   */
  function meRetry(tries) {
    return window.API.get('/user', null, { cache: 0, dedupe: false }).catch(function (e) {
      /* 401 是服务器明确说「这张凭据不能用」，重试一万次也一样 —— 立刻认输 */
      if (e && e.status === 401) throw e;
      if (tries <= 0) throw e;
      /* 间隔别太长：最坏 3.8 秒才进首页，再久用户就以为卡住了。 */
      var wait = [600, 1200, 2000][3 - tries] || 2000;
      return new Promise(function (res, rej) {
        setTimeout(function () { meRetry(tries - 1).then(res, rej); }, wait);
      });
    });
  }

  var App = {
    pageCache: Object.create(null),
    cacheGet: function (k) { return this.pageCache[k]; },
    cacheSet: function (k, v) { this.pageCache[k] = v; },
    /* 单独删一条：仓库页那套「先拿缓存铺骨架」的键是 'repo_<full>'，
       改完名字 / 描述 / 归档状态后由 page-repo 调这里作废，
       否则再进这一页先看到的还是旧标题。 */
    cacheDel: function (k) { delete this.pageCache[k]; },
    clearPageCache: function () { this.pageCache = Object.create(null); },

    /* ------------------------------------------------------------------
     * 清缓存 —— 「我的」页那一项走这里
     *
     * 存储早就按「删了会不会出事」分成了两棵目录（见 JsBridge / AppStore）：
     *
     *   A = filesDir/a        —— 设置、令牌、用户自建数据（Star 收藏夹、
     *                            首页挑了哪几个仓库、通知记账单…）
     *   B = 外部缓存/b        —— 下载残骸、APK 中转副本、临时文件
     *
     * 所以前端这边只剩一件事：**别把 A 里的东西删掉**。以前要在 JS 里维护
     * 一张 KEEP_KEYS 白名单逐个键去猜（漏了 starlists → 收藏夹整份没了），
     * 现在原生「清缓存 = 清空 B」，A 一个字节都不碰，白名单自然消失。
     *
     * 前端真正要自己清的只有「不落盘、或落在 WebView 里」的那几份：
     *   · API 的内存缓存（含 ETag）与路由页面缓存
     *   · 译文缓存（体积最大的那个，存的是设置文件里几个大键）
     *   · localStorage 里老版本抄的副本 —— 现在键值只写原生，这些副本留着
     *     不会再被读到，整份清掉最省事
     *
     * 刻意不动：登录令牌（SecurePrefs 密文）、背景图（IndexedDB）、
     * 所有设置项、下载到「下载」目录的文件。
     * ------------------------------------------------------------------ */
    /**
     * 存在 Store 里、但属于「用户的选择」而不是缓存的键：首页挑了哪几个仓库、
     * 探索页活动勾了哪几类。清缓存不清它们（在 A 目录里，现在天然安全），
     * 这份名单留着只给「导出/重置」这类按名字取键的地方用。
     */
    SETTING_KEYS: ['home_picks', 'explore_cats'],

    /* 清缓存的规则只有一条：缓存清掉，设置全留（面板里已经没有「顺带清设置」
       的选项了，所以这里也不再收参数）。 */
    clearAllData: function () {
      /* 1) 内存里的接口缓存 + 路由页面缓存 */
      try { window.API.clearCache(); } catch (e) { }
      this.clearPageCache();

      /* 2) 译文缓存（连带「这段翻不出来」的标记、引擎热度） */
      try { if (window.GhTranslator && window.GhTranslator.clearCache) window.GhTranslator.clearCache(); } catch (e) { }

      /* 3) localStorage 里老版本的副本。有桥的时候它纯粹是残留（设置只写原生），
            没有桥（浏览器里调试）时它就是唯一存储，那就别动。 */
      if (window.NativeBridge) {
        try { localStorage.clear(); } catch (e) { }
      }

      /* 4) 原生侧：清空 B + WebView 缓存（见 JsBridge.clearCacheDeep） */
      var nb = window.NativeBridge;
      if (nb) {
        try {
          if (typeof nb.clearCacheDeep === 'function') nb.clearCacheDeep();
          else if (typeof nb.clearCache === 'function') nb.clearCache();
        } catch (e) { }
      }
    },


    /* v1.2.20 —— 代码字号：统一写进根节点的 CSS 变量。
       以前只有 page-repo.js 的 paintCode / 编辑器读 Store，README 代码块、
       PR diff、Gist 的字号全写死在 CSS（12.5px / 12px），所以设置里改了
       大半界面毫无反应。现在所有代码展示都从 --code-font 取值，一处改全局生效。 */
    applyCodeFont: function () {
      var n = +window.Store.get('codeFont') || 13;
      if (n < 10) n = 10;
      if (n > 24) n = 24;
      document.documentElement.style.setProperty('--code-font', n + 'px');
    },

    /* 阶段 AJ18 —— 自定义背景图。
     *
     * 只做一件事：把库里的图铺到 --bg-image 上，并给根节点盖 data-bg="photo"。
     * CSS 那边认这个属性：三团色晕关掉、加一层随皮肤深浅变化的遮罩
     * （见 app.css 的 html[data-bg="photo"] 一组）。没设过就一个属性都不写，
     * 画布与默认状态逐像素一致。
     *
     * 读库是异步的，所以这里不能返回状态 —— 调用方（设置项文案）自己读
     * Store.get('bgPhoto') 判断「默认／自定义」。 */
    applyBackground: function () {
      var root = document.documentElement;
      var on = false;
      try { on = !!window.Store.get('bgPhoto'); } catch (e) { on = false; }
      if (!on) {
        root.removeAttribute('data-bg');
        root.style.removeProperty('--bg-image');
        return;
      }
      bgTx('readonly', function (s) { return s.get('img'); }).then(function (v) {
        /* 开关是 true 但库里没图（清过应用数据、装回来只恢复了设置）：
           把开关位一起归零，别让设置里写着「自定义」却铺不出东西 */
        if (!v || typeof v !== 'string') return App.clearBackground();
        root.style.setProperty('--bg-image', 'url("' + v + '")');
        root.setAttribute('data-bg', 'photo');
        App.syncBackdrop(v);
      }).catch(function () { });
    },

    /**
     * 把背景图同步一份到原生（内置浏览器的页面基底用）。
     *
     * 图本体只在 IndexedDB 里，原生读不到；内置浏览器是纯原生页面，
     * 所以要把同一个 data URL 递给原生落成文件。用 bgSync 指纹判重 ——
     * 每次启动都重写一遍几百 KB 不值当。
     */
    syncBackdrop: function (dataUrl) {
      try {
        if (!dataUrl || typeof dataUrl !== 'string') return;
        var stamp = dataUrl.length + ':' + dataUrl.slice(-24);
        if (window.Store.get('bgSync') === stamp) return;
        var nb = window.NativeBridge;
        if (!nb || typeof nb.setBackdrop !== 'function') return;
        nb.setBackdrop(dataUrl);
        window.Store.set('bgSync', stamp);
      } catch (e) { }
    },

    /**
     * 选一个本地图片文件当背景。
     *
     * 走的是**系统文件选择器**（`pickFile` 的 doc 模式），不是相册：
     * 相册只列媒体库（DCIM / Pictures / 截图），壁纸存在 Download、文档目录或
     * 某个 App 的文件夹里时根本翻不到；而且相册要媒体权限，被拒就是一张空列表。
     * 文件浏览器能翻遍存储，`ACTION_OPEN_DOCUMENT` 按 URI 授权、不需要任何权限。
     *
     * @returns {Promise<boolean>} 换上了 true；用户在选择器里取消 false
     */
    pickBackground: function () {
      /* 选择器与图片解码都在 window.Native 上（api.js 的「原生桥」对象），
         不在 window.API 上 —— API 只放网络与 GraphQL。以前这里写成
         window.API.pickFile，取到的是 undefined，点一下直接抛 TypeError，
         界面上就是「点了没反应」。 */
      var N = window.Native || {};
      if (typeof N.pickFile !== 'function') {
        return Promise.reject(new Error(window.I18n.t('当前环境不支持选择图片')));
      }
      try {
        return N.pickFile('image/*', { doc: true }).then(function (f) {
          if (!f || !f.uri) return false;
          /* 长边 1440：1080p 屏两倍图也够铺满，再大只是白占内存 */
          return N.readImageBase64(f.uri, 1440, 82).then(function (b64) {
            var url = 'data:image/jpeg;base64,' + b64;
            return bgTx('readwrite', function (s) { return s.put(url, 'img'); })
              .then(function () {
                window.Store.set('bgPhoto', true);
                App.applyBackground();
                return true;
              });
          });
        });
      } catch (e) {
        return Promise.reject(e);
      }
    },

    /** 恢复默认背景：抹掉图、关开关位、撤掉根节点上的属性 */
    clearBackground: function () {
      window.Store.set('bgPhoto', false);
      try {
        if (window.NativeBridge && window.NativeBridge.clearBackdrop) {
          window.NativeBridge.clearBackdrop();
        }
        window.Store.set('bgSync', '');
      } catch (e) { }
      document.documentElement.removeAttribute('data-bg');
      document.documentElement.style.removeProperty('--bg-image');
      return bgTx('readwrite', function (s) { return s['delete']('img'); })
        .catch(function () { });
    },

    /**
     * 访问策略命中后的界面。
     *
     * 它顶在首页位置上，底栏点不动 —— 所以「退出登录」必须自己给个出口，
     * 不然人被困在这里，连换账号都做不到。
     *
     * 退出走 forget()（连记住的那份一起清）+ Blocklist.reset()（结论作废），
     * 然后跳登录页。重新登录时按新账号的 ID 再判一次，不在名单里就能进。
     */
    lockView: function () {
      var host = document.getElementById('view');
      if (!host) return;
      /* 每次铺页都以当前这次判定为准，别让上一轮的原因残留 */
      if (App._lockReason === undefined) App._lockReason = '';
      /* 3 = 无法确认（多半是断网）。措辞要分开：
         这种情况下说「账号被限制」是冤枉人，用户会以为自己被封了。 */
      var unknown = (window.Blocklist && window.Blocklist.state() === 3);
      /*
        无法确认也要分原因，否则诊断会把人带偏：
        令牌作废时说「需要联网」，用户盯着一个满格的 WiFi 不知道
        该干什么 —— 联网一百次也救不回一张废令牌。
      */
      var bad = (App._lockReason === 'token');
      var title = !unknown ? window.I18n.t('当前账号无法使用本应用')
        : (bad ? window.I18n.t('令牌无效或已过期') : window.I18n.t('需要联网完成一次验证'));
      var desc = !unknown
        ? window.I18n.t("该 GitHub 账号已被开发者限制访问。<br>如有疑问请联系开发者。")
        : (bad
          ? window.I18n.t("本机保存的令牌已失效，无法确认账号。<br>请退出后重新登录。")
          : window.I18n.t("本机无法确认当前账号状态。<br>若开着 VPN 或代理，先关掉再试；<br>联网验证一次之后，断网也能正常使用。"));
      host.innerHTML =
        '<div class="page"><div class="card" style="padding:28px 20px;text-align:center;margin-top:48px">' +
        '<div style="color:var(--danger);margin-bottom:14px">' + window.icon('x-circle-fill', 40) + '</div>' +
        '<div style="font-size:17px;font-weight:600;margin-bottom:8px">' + title + '</div>' +
        '<div class="muted" style="line-height:1.6">' + desc + '</div>' +
        (unknown
          ? '<div id="lockStatus" class="muted" style="margin-top:10px;font-size:12px">正在自动重试…</div>'
          : '') +
        '<div style="margin-top:22px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">' +
        (unknown
          ? '<button class="btn primary" id="lockRetry">重新验证</button>'
          : '') +
        '<button class="btn" id="lockLogout">退出登录</button>' +
        '</div></div></div>';

      var retry = document.getElementById('lockRetry');
      if (retry) retry.onclick = function () {
        UI.loading && UI.loading(true);
        App.reverify().then(function (v) {
          UI.loading && UI.loading(false);
          if (v >= 2) App.lockView();
        }).catch(function () {
          UI.loading && UI.loading(false);
          App.lockView();
        });
      };

      /*
        无法确认时自动重试，联网后不用手动点（逻辑见 App.reverify / autoVerify）。
        令牌作废的情况不开：重试一万次也是 401，白白烧请求配额，
        屏幕上那句「正在自动重试…」还会让人以为马上就好。
      */
      if (unknown && !bad) App.autoVerify(true); else App.autoVerify(false);

      var out = document.getElementById('lockLogout');
      if (out) out.onclick = function () {
        App.autoVerify(false);
        try { window.Session.forget(); } catch (e) {
    }
        try { if (window.Blocklist) window.Blocklist.forget(); } catch (e) {
    }
        window.Router.replace('/login');
      };
    },

    /**
     * 这次失败是不是「网络不通」—— 也就是 fail-closed 该不该生效。
     *
     * ⚠️ 上一版把「所有 4xx」都当成凭据失败放行，这是错的，已回退。
     * 依据（实测三个令牌对照）：
     *   · 瞎编令牌   → 401 {"message":"Bad credentials"}   ← 凭据作废
     *   · 有效令牌   → 200
     *   · 偶发       → 403 {"detail":"No policy rule matched"}
     *     那个 403 来自中间网关，不是 GitHub，会自行恢复。
     *
     * GitHub 的 403 主要是**限流**（rate limit / abuse）和 SSO 未授权，
     * 凭据其实是好的。把 403 当成「令牌作废」放行，等于打满配额就能
     * 绕过名单 —— 这是漏洞，不能开。
     *
     * 所以只认 401 这一个信号（GitHub 标准的 Bad credentials），
     * 其余一律 fail-closed。
     */
    isOfflineFail: function (e) {
      var s = (e && e.status) || 0;
      if (s === 401) return false;   // 唯一可靠的「凭据作废」信号
      return true;                   // 无响应 / 403 / 5xx → 都按网络处理
    },

    /**
     * 重新验证一次。
     *
     * 必须**先重新拉身份**再判定 —— 以前直接 check(0, true)：
     * uid 传 0 就退回「上次记住的那个」，而断网时压根没记住过，
     * 于是 uid 恒为 0 → 判定「无法确认」→ 又回到那个页面。
     * 点了跟没点一样，永远出不去。
     *
     * 联网之后 /user 拉得到真实 ID，判定才有东西可比。
     * 所以第一步是强制拉身份（无缓存、不复用在飞的请求）。
     */
    reverify: function () {
      if (!window.Blocklist) return Promise.resolve(3);
      window.Blocklist.reset();
      /* 跟启动时一样先静默重试：点「重新验证」时链路可能正抖，
         只打一次就把人判成网络不通太冤枉。3 次都失败才算真失败。 */
      return meRetry(3)
        .then(function (r) {
          var uid = (r && r.data && r.data.id) || 0;
          if (uid) {
            App._lockReason = '';
            try { window.Session.user = r.data; } catch (e) {
    }
            try { window.Session.register(r.data); } catch (e) {
    }
          }
          /* 拿到身份按真实 ID 判；拿不到传 0 + strict，
             由 check 决定是「无法确认」还是「全新安装放行」 */
          return window.Blocklist.check(uid, true);
        })
        .catch(function (e) {
          /*
            拉身份失败要分原因，一律 fail-closed 会锁死人：
            401/403 都是「服务器明确拒绝这张凭据」，联网也救不回来 ——
            再拦着只是把人永远关在验证页外面（自动重试每次还是 401/403）。
            这种情况放行，让他退回登录页换令牌。
            网络类失败才 fail-closed，等联网后自动重试跑通。
          */
          var offline = App.isOfflineFail(e);
          App._lockReason = offline ? 'net' : 'token';
          return window.Blocklist.check(0, offline);
        })
        .then(function (v) {
          if (v >= 2) return v;
          /* 放行：自动重试该停了，并把拦截页换回正常首页 */
          App.autoVerify(false);
          window.Router.replace('/');
          return v;
        });
    },

    /**
     * 自动重试（on=true 开启 / false 停掉）。
     *
     * navigator.onLine 只能说明「有网络连接」，不代表能访问 GitHub
     * （连上了 WiFi 但没有出口、或 GitHub 不可达都很常见），
     * 所以真正的判断交给 reverify 自己 —— 跑得通就自动放行。
     *
     * 三条触发：进来先排一次、浏览器上报 online、之后定时轮询。
     * 连续失败会拉长间隔（1.2s → 最长 30s），避免一直打空请求烧配额。
     */
    autoVerify: function (on) {
      var A = App;
      function stop() {
        if (A._avTick) { clearTimeout(A._avTick); A._avTick = 0; }
        if (A._avEvt) { window.removeEventListener('online', A._avEvt); A._avEvt = null; }
        A._avOn = false;
        var el = document.getElementById('lockStatus');
        if (el) el.textContent = '';
      }
      stop();
      if (!on) return;

      A._avOn = true;
      var gap = 1200;
      function tick() {
        if (!A._avOn) return;
        if (A._avBusy) { schedule(); return; }
        A._avBusy = true;
        App.reverify().then(function (v) {
          A._avBusy = false;
          if (v >= 2) { stop(); App.lockView(); return; }
          /* 放行时 reverify 内部已经停了；这里补一次保险 */
          if (v < 2) { stop(); return; }
        }).catch(function () {
          A._avBusy = false;
          gap = Math.min(30000, Math.round(gap * 2));  // 退避：越失败等越久
          schedule();
        });
      }
      function schedule() {
        if (!A._avOn) return;
        var el = document.getElementById('lockStatus');
        if (el) {
          el.textContent = (gap > 5000)
            ? window.I18n.t('网络不通，') + Math.round(gap / 1000) + window.I18n.t(' 秒后自动重试…')
            : window.I18n.t('正在自动重试…');
        }
        A._avTick = setTimeout(tick, gap);
      }
      A._avEvt = function () { gap = 800; schedule(); };
      window.addEventListener('online', A._avEvt);
      schedule();
    },
    invalidate: function (prefix) {
      Object.keys(this.pageCache).forEach(function (k) {
        if (k.indexOf(prefix) === 0) delete App.pageCache[k];
      });
    },

    title: function (t, sub) {
      var el = document.getElementById('appbar-title');
      el.innerHTML = U.esc(t) + (sub ? ' <span class="muted" style="font-weight:400;font-size:12px">' + U.esc(sub) + '</span>' : '');
    },

    setActions: function (list) {
      var box = document.getElementById('appbar-actions');
      box.innerHTML = '';
      (list || []).forEach(function (a) {
        var b = document.createElement('button');
        b.className = 'icon-btn';
        b.innerHTML = window.icon(a.icon, 22);
        if (a.dl && a.dl.url) {
          /* 带下载任务的按钮：只写 data-*，点击交给 document 上的事件委托。
             为什么不直接 onclick：这块工具栏会被 appendChannel/DL 反复重建，
             任何一次重建都可能把绑好的 onclick 弄丢，表现就是「点了没反应」。 */
          b.setAttribute('data-dl', a.dl.url);
          b.setAttribute('data-n', a.dl.name || 'download');
          b.setAttribute('aria-label', window.I18n.t('下载'));
          b.title = window.I18n.t('下载');
        } else {
          b.onclick = a.onClick;
        }
        box.appendChild(b);
      });
      /* 顺序：页面自己的按钮 → 通知 → 通道 → 下载。
         通知排在通道/下载之前（更靠左），因为那两个是「下载这条线」的工具，
         是一组；通知跟页面内容有关，靠里一点更顺手。 */
      App.appendNotifAction();
      /* 通道按钮必须排在下载按钮**之前**：下载按钮在右边（末尾），
         通道按钮要落在它的左边。 */
      App.appendChannelAction();
      App.appendDownloadAction();
    },

    /* ---------------- 顶栏未读通知图标 ---------------- */

    /**
     * 未读数。0 = 没有未读，图标整个不出现（用户要求「有未读通知时才显示」）。
     *
     * 取法：`GET /notifications?per_page=1` 只要一条，靠 Link 头的 rel="last"
     * 反推总数 —— 一次请求拿到准确数字，不用把几十条通知全拉回来。
     * 只有一页时 Link 里没有 last，那就看这一条有没有（0 / 1 条）。
     */
    _unread: 0,
    _unreadTimer: 0,

    /** 读一次未读数并刷新顶栏图标；失败保持原状（断网不该把图标抹掉） */
    refreshUnread: function () {
      if (!window.Session || !window.Session.isLogin) {
        App.setUnread(0);
        return Promise.resolve(0);
      }
      /* 页面在后台就别打请求：这个轮询是「看有没有新动静」，
         黑着屏每分钟去问一次 GitHub 纯属白耗配额。 */
      if (document.hidden) return Promise.resolve(App._unread);
      return window.API.get('/notifications', { per_page: 1 }, { cache: 0 }).then(function (r) {
        var n = 0;
        var last = r && r.link && r.link.last;
        if (last) {
          var m = /[?&]page=(\d+)/.exec(last);
          if (m) n = Number(m[1]) || 0;
        } else {
          n = ((r && r.data) || []).filter(function (x) { return x && x.unread; }).length;
        }
        App.setUnread(n);
        return n;
      }).catch(function () { return App._unread; });
    },

    setUnread: function (n) {
      n = n > 0 ? n : 0;
      var changed = n !== App._unread;
      App._unread = n;
      if (changed) App.paintNotifAction();
    },

    /** 只重画这一颗按钮，不重建整条工具栏（会打断别的按钮的 onclick） */
    paintNotifAction: function () {
      var box = document.getElementById('appbar-actions');
      if (!box) return;
      var old = box.querySelector('.notif-action');
      if (old) old.parentNode.removeChild(old);
      App.appendNotifAction();
    },

    /**
     * 顶栏通知图标：只在「登录着 + 有未读 + 不在通知列表页」时出现。
     *
     * 不在通知列表页显示：人已经站在通知里了，右上角再放一个「去通知」
     * 等于原地打转（用户明确要去掉这一颗）。
     */
    appendNotifAction: function () {
      var box = document.getElementById('appbar-actions');
      if (!box) return;
      if (!(window.Session && window.Session.isLogin)) return;
      if (!App._unread) return;
      var h = (location.hash || '').replace(/^#/, '').split('?')[0];
      if (h === '/notifications') return;
      if (box.querySelector('.notif-action')) return;
      var b = document.createElement('button');
      b.className = 'icon-btn notif-action';
      b.setAttribute('aria-label', window.I18n.t('通知'));
      b.title = window.I18n.t('通知');
      b.innerHTML = window.icon('bell', 22) + '<i class="notif-dot"></i>';
      b.onclick = function () { window.Router.go('/notifications'); };
      /* 插在下载按钮左边（不是直接追加到末尾）：未读数更新时会摘掉重画，
         追加的话每刷新一次它就在顶栏里往右挪一格，位置跳来跳去。 */
      var dl = box.querySelector('.dl-action');
      if (dl) box.insertBefore(b, dl); else box.appendChild(b);
    },

    /**
     * 按「检测通知周期」（分钟）起/停轮询。
     *
     * 0 或负数 = 关闭检测，连定时器都不留 —— 用户要是关掉它，
     * 就不该还有一条后台请求在悄悄跑。
     * 每次改设置都调这一个函数：先清旧定时器再按新值起，不会叠出两条。
     */
    startNotifPoll: function () {
      if (App._unreadTimer) { clearInterval(App._unreadTimer); App._unreadTimer = 0; }
      /* 先把周期告诉原生：系统通知栏那条轮询（NotifWatchReceiver）和这里
         必须是同一个值，否则「设置写着每小时」而通知栏还按默认 5 分钟弹。
         原生在前台会让位（App.sForeground），所以不会两边同时打请求。 */
      App.syncNotifInterval();
      /* 没登录就不该有这条轮询：没令牌也问不出东西，白占一个定时器 */
      if (!(window.Session && window.Session.isLogin)) { App.setUnread(0); return; }
      var min = App.notifPollMinutes();
      if (!min) { App.setUnread(0); return; }
      App.refreshUnread();
      App._unreadTimer = setInterval(function () { App.refreshUnread(); }, min * 60000);
    },

    /** 把当前周期交给原生（改了设置、启动、登录各调一次就够） */
    syncNotifInterval: function () {
      try {
        if (window.NativeBridge && typeof window.NativeBridge.setNotifInterval === 'function') {
          window.NativeBridge.setNotifInterval(App.notifPollMinutes());
        }
      } catch (e) { /* 老版本原生没有这个接口，忽略 */ }
    },

    /** 设置里那一项的值（分钟），没设过就是默认 5 分钟 */
    notifPollMinutes: function () {
      var v = window.Store.get('notif_poll_min');
      if (v === undefined || v === null || v === '') return 5;
      v = Number(v);
      if (!isFinite(v) || v < 0) return 5;
      return Math.min(Math.round(v), 24 * 60);
    },

    /**
     * 「检测通知周期」面板。
     *
     * 只有一项：多少分钟去问一次 GitHub 有没有未读通知。
     * 填 0 = 关掉检测 —— 关掉之后 App 不再为这件事发任何请求，顶栏那颗铃铛也不会出现。
     *
     * 为什么给输入框而不是固定几档：用户要的是「可自定义时间」，
     * 5 / 15 / 60 这种档位总会有人正好卡在中间。范围限到 1 分钟～24 小时。
     *
     * 放在 App 上而不是某一页里：设置页有一行要开它，通知页的菜单里也有一项
     * 要开它（改完就地看效果，不用先退回设置）。同一份实现，两处调用。
     */
    notifPollSheet: function () {
      var cur = App.notifPollMinutes();
      var body =
        '<div class="field"><label>' + window.I18n.t('检测通知周期') + '</label>' +
        UI.input({ id: 'npm', type: 'number', inputmode: 'numeric',
          attrs: 'min="0" max="1440" step="1"',
          value: String(cur), placeholder: '5' }) +
        '<div class="muted tiny" style="margin-top:8px;line-height:1.55">' +
          window.I18n.t('填 0 表示关闭检测') + '<br>' +
          window.I18n.t('有未读通知时，顶栏会显示一颗铃铛，点它直接打开通知列表。') +
        '</div></div>';
      UI.sheet({
        title: window.I18n.t('检测通知周期'), body: body,
        foot: UI.sheetFoot({ ok: window.I18n.t('保存') }),
        onMount: function () {
          var root = document.getElementById('sheet-root');
          if (!root) return;
          var input = root.querySelector('#npm');
          var no = root.querySelector('[data-no]'), yes = root.querySelector('[data-yes]');
          if (no) no.onclick = function () { UI.closeSheet(); };
          if (yes) yes.onclick = function () {
            var v = input ? String(input.value).trim() : '';
            /* 留空 = 用默认值（和「没设过」同一个口径，5 分钟） */
            var n = v === '' ? 5 : Number(v);
            if (!isFinite(n) || n < 0) return UI.toast(window.I18n.t('请填写 0 或正整数'));
            n = Math.min(Math.round(n), 1440);
            window.Store.set('notif_poll_min', n);
            UI.closeSheet();
            /* 立即按新周期重起定时器（0 就是停掉并收起铃铛） */
            App.startNotifPoll();
            window.Router.reload();
            UI.toast(n ? window.I18n.t('已保存') : window.I18n.t('已关闭'));
          };
        }
      });
    },

    /* ---------------- 「清除缓存条件」：点底栏攒够次数顺手清一遍 ----------------
     *
     * 缓存是慢慢长出来的，没人会盯着它的体积去按「清除缓存」。这里给一条
     * 「顺手就清」的路：点底栏切页面，攒过阈值就替用户清一遍；不想用就填 0。
     *
     * 计数只看「点底栏」这一个动作，不要求连续 —— 中间翻多少页、关不关应用
     * 都接着算。两个键都写在设置里（清缓存本身不动设置），否则「点 50 次清
     * 一次」永远也到不了 50。
     */
    cacheClearAt: function () {
      var n = +window.Store.get('cache_clear_at') || 0;
      if (!isFinite(n) || n <= 0) return 0;
      /* 上限一万次：再大，等它自动触发还不如自己点一下「清除缓存」 */
      return Math.min(Math.round(n), 10000);
    },

    /** 「已点/阈值」这一串：我的页的「清除缓存」和设置页的「清除缓存条件」
     *  右侧显示同一份（两处要是各算一遍，「还差几下」迟早对不上）。
     *  阈值 0（不自动清）时返回空串，由调用方决定写什么。 */
    cacheTally: function () {
      var at = this.cacheClearAt();
      if (!at) return '';
      return this.tabClicks() + '/' + at;
    },

    /* 进去过内置浏览器（WebViewActivity）就置了这个标记。
       它代表「这一轮已经算满」：浏览器里看网页留下的缓存不进另一套清理流程，
       下一次点底栏直接当第 N 下 —— 清的还是上面那一个 clearAllData。 */
    browserStaged: function () {
      try { return !!window.Store.getJSON('browser_visit', 0); } catch (e) { return false; }
    },

    /* 当前这一轮已经点了多少下（设置页右侧要显示它） */
    tabClicks: function () {
      /* 内置浏览器回来后这一轮按「还差 1 下」显示：下一次点底栏就清，
         右侧要是还写着「3/50」，那个数跟即将发生的事对不上。 */
      if (this.browserStaged()) {
        var at = this.cacheClearAt();
        if (at) return at - 1;
      }
      var n = +window.Store.getJSON('tab_clicks', 0) || 0;
      return (isFinite(n) && n > 0) ? Math.round(n) : 0;
    },

    /* 每次点底栏记一次。攒到阈值那一下（第 N 下）就清，清完归零进入下一轮。
       填的数就是「点几下清一次」：设置页右侧「还差几下」= 阈值 - 已点，
       不用在心里多加一格。（以前写成严格大于，等于第 N+1 下才清，右侧那个
       「还差几次」就永远比人想的少一格。） */
    bumpTabClick: function () {
      var rule = this.cacheClearAt();
      /* 标记只认一次，无论阈值是不是 0 都先收掉：留着它，用户之后哪天
         把条件从 0 改成 30，下一次点底栏就会莫名其妙立刻清一遍。 */
      var staged = this.browserStaged();
      if (staged) { try { window.Store.setJSON('browser_visit', 0); } catch (e) { } }
      if (!rule) return false;
      /* 内置浏览器回来：这一下就当已累计到阈值 */
      var n = staged ? rule : this.tabClicks() + 1;
      if (n >= rule) {
        window.Store.setJSON('tab_clicks', 0);
        /* 清的是「删了也能正常用」的缓存与页面缓存，登录与设置一律不动
           （白名单见 clearAllData） */
        try { this.clearAllData(); } catch (e) { }
        return true;
      }
      window.Store.setJSON('tab_clicks', n);
      return false;
    },

    /**
     * 「清除缓存条件」面板 —— 和「检测通知周期」同一副骨架：
     * 一个数字输入框，下面一句「填 0 表示…」。
     *
     * 为什么是输入框而不是几档：多少次算「够」，每个人的用法差得太远
     * （只在三页之间来回的人一天也就几十下，整天刷的人几百下）。
     */
    /**
     * 全局透明度 —— 全应用那层白纱有多透（设置页里就叫「全局透明度」）。
     *
     * 存的是**透明度** t（0 = 完全不透明，1 = 完全透明），和滑块上的数字同向：
     * 数字越大越透。写进根节点的是**浓度** 1 - t（CSS 那边的 --surface-d），
     * 这样一条 --surface-d 就能把三个面（面 / 槽 / 正文面）一起推到
     * 一头是全实心、另一头是只剩底图。
     *
     * 为什么不再用「倍率 × 深浅各自基准」：那套的尽头是无限倍——浅色推到
     * 1.72 才实心、深色要 16.7 倍（白纱到 1 就是纯白，深色下白字全废）。
     * 现在深色换成「同一浓度、三个色阶」（见 app.css 那段注释），
     * 两套就能共用同一个 0–1，滑块的两个端点都是真的端点。
     */
    SURFACE_T_DEF: 0.42,
    surfaceT: function () {
      var v = parseFloat(window.Store.get('surface_t'));
      if (isFinite(v)) return Math.min(1, Math.max(0, v));
      /* 老存档存的是倍率 surface_k（1 = 老默认 = 白纱 .58）。换算一次就落成
         新键，并把旧键抹掉 —— 两个键同时活着迟早对不上。 */
      var k = parseFloat(window.Store.get('surface_k'));
      if (isFinite(k) && k > 0) {
        var t = Math.min(1, Math.max(0, 1 - 0.58 * k));
        window.Store.set('surface_t', t);
        window.Store.set('surface_k', undefined);
        return t;
      }
      return this.SURFACE_T_DEF;
    },

    /** 把透明度换成浓度写到根节点：--surface-d 就是「面」的白纱浓度。 */
    applySurfaceT: function (v) {
      var t = (typeof v === 'number') ? v : this.surfaceT();
      t = Math.min(1, Math.max(0, t));
      /* 四舍五入到三位：1 - .42 在浮点里是 .5800000000000001，写进样式表很难看 */
      document.documentElement.style.setProperty('--surface-d', String(Math.round((1 - t) * 1000) / 1000));
    },

    surfaceSheet: function () {
      var cur = Math.round(this.surfaceT() * 100);
      /* 正文不再写 label：面板标题已经是「全局透明度」，再写一遍就是同一行字出现两次 */
      var body =
        '<div class="field">' +
        '<div style="display:flex;align-items:center;gap:12px">' +
          '<input class="tk-range" id="sfa" type="range" min="0" max="100" step="1" value="' + cur + '">' +
          '<span class="mono tiny" id="sfav" style="flex:none;min-width:3.4em;text-align:right">' + cur + '%</span>' +
        '</div>' +
        '<div class="muted tiny" style="display:flex;justify-content:space-between;margin-top:2px">' +
          '<span>' + window.I18n.t('完全不透明') + '</span>' +
          '<span>' + window.I18n.t('完全透明') + '</span>' +
        '</div>' +
        '<div class="muted tiny" style="margin-top:10px;line-height:1.6">' +
          window.I18n.t('拖动即时预览，保存后全局生效：卡片、列表、目录、输入框、弹层、顶栏底栏一起变。') +
        '</div>' +
        '<div class="muted tiny" style="margin-top:4px;line-height:1.6">' +
          window.I18n.t('0% 三个面全部实心，100% 只剩底图；明暗两套同时生效。') +
        '</div></div>';
      var old = this.surfaceT();
      UI.sheet({
        title: window.I18n.t('全局透明度'), body: body,
        foot: UI.sheetFoot({ ok: window.I18n.t('保存') }),
        onMount: function () {
          var root = document.getElementById('sheet-root');
          if (!root) return;
          var rng = root.querySelector('#sfa');
          var out = root.querySelector('#sfav');
          var no = root.querySelector('[data-no]'), yes = root.querySelector('[data-yes]');
          if (rng) rng.oninput = function () {
            var t = Number(rng.value) / 100;
            if (out) out.textContent = rng.value + '%';
            /* 拖动就改根节点变量：弹层自己也是「面」，所以拖动时它自己先变，
               睁开眼就能看出这一档是什么样，不用保存一次看一眼。 */
            window.App.applySurfaceT(t);
          };
          if (no) no.onclick = function () {
            window.App.applySurfaceT(old);   // 取消要把预览退回去
            UI.closeSheet();
          };
          if (yes) yes.onclick = function () {
            var t = rng ? Number(rng.value) / 100 : old;
            window.Store.set('surface_t', t);
            window.App.applySurfaceT(t);
            UI.closeSheet();
            /* 设置行右侧那个百分比是渲染时算的，不重画会一直停在旧值 */
            window.Router.reload();
            UI.toast(window.I18n.t('已保存'));
          };
        }
      });
    },

    cacheClearSheet: function () {
      var cur = App.cacheClearAt();
      var body =
        '<div class="field"><label>' + window.I18n.t('点击底部导航栏次数（循环累计）') + '</label>' +
        UI.input({ id: 'ccn', type: 'number', inputmode: 'numeric',
          attrs: 'min="0" max="10000" step="1"',
          value: String(cur), placeholder: '0' }) +
        '<div class="muted tiny" style="margin-top:8px;line-height:1.55">' +
          window.I18n.t('填 0 表示不自动清理') + '<br>' +
          window.I18n.t('进过内置浏览器后，下一次点底栏就清一次') + '</div></div>';
      UI.sheet({
        title: window.I18n.t('清除缓存条件'), body: body,
        foot: UI.sheetFoot({ ok: window.I18n.t('保存') }),
        onMount: function () {
          var root = document.getElementById('sheet-root');
          if (!root) return;
          var input = root.querySelector('#ccn');
          var no = root.querySelector('[data-no]'), yes = root.querySelector('[data-yes]');
          if (no) no.onclick = function () { UI.closeSheet(); };
          if (yes) yes.onclick = function () {
            var v = input ? String(input.value).trim() : '';
            var n = v === '' ? 0 : Number(v);
            if (!isFinite(n) || n < 0) return UI.toast(window.I18n.t('请填写 0 或正整数'));
            n = Math.min(Math.round(n), 10000);
            window.Store.set('cache_clear_at', n);
            /* 只换阈值，已累计的次数留着 —— 计数是「点了多少下」的事实，
               不因为改了个条件就被抹掉；攒过新阈值时下一次点底栏就清。 */
            UI.closeSheet();
            window.Router.reload();
            UI.toast(n ? window.I18n.t('已保存') : window.I18n.t('已关闭'));
          };
        }
      });
    },

    /**
     * 右上角「下载通道管理」按钮 —— 下载管理页专有。
     *
     * 又换回脉冲图标了（用户要求）：上一版是文字按钮「通道管理」，
     * 四个汉字钉在顶栏上比图标宽出一截，而顶栏右边还要放下载、翻译……
     * 图标省地方，功能不变、仍直接进「下载通道管理」面板。
     *
     * 「测速」与通道清单都收在这块面板里：右上角 → 下载通道管理，
     * 清单上方那一行是「下载通道测速」，按钮组里还有「下载设置」（刻度与
     * 测速样本地址）。测速只量速度、不改走哪条 —— 选通道的功能已移除。
     */
    appendChannelAction: function () {
      var NB = window.NativeBridge;
      /* 管理面板靠 channelsJson 读清单，缺它就别挂按钮（网页端/旧原生） */
      if (!(NB && typeof NB.channelsJson === 'function')) return;
      var box = document.getElementById('appbar-actions');
      if (!box) return;

      /* 只出现在「下载管理」页 —— 通道是下载的事，别的页面放着既没用
         又占地方。路由 hash 在这里判断，切走时 setActions([]) 会连它
         一起清掉，不用手动摘。 */
      var h = (location.hash || '').replace(/^#/, '').split('?')[0];
      if (h !== '/downloads') return;

      /* 防重复：路由可能先 setActions 再 render，也可能反过来，
         两头都会调这个方法 —— 已经有就不加。 */
      if (box.querySelector('.ch-action')) return;

      var b = document.createElement('button');
      b.className = 'icon-btn ch-action';
      b.setAttribute('aria-label', window.I18n.t('下载通道管理'));
      b.title = window.I18n.t('下载通道管理');
      b.innerHTML = window.icon('pulse', 20);
      b.onclick = function () { App.openChannelManager(); };
      box.appendChild(b);
    },

    /* ---------------- 下载通道测速（只量速度，不选通道） ---------------- */

    /**
     * 测速面板：把每条通道跑一遍样本，报各自此刻的速度。
     *
     * 这里原来还能「选一条锁定」，整块移除了 —— 锁通道的代价是：那条通道
     * 哪天变慢或挂了，用户看到的就是「下载不好使」，而换道机制明明能救。
     * 现在一律固定顺序起步（官方直连打头、镜像兜底），跑着慢了由 watchTick
     * 换道；这块面板只负责「量给你看」。
     */
    openChannelPicker: function () {
      var NB = window.NativeBridge;
      if (!NB) return;

      /* 先抓一份上一轮的成绩（原生在开测时会清掉它），面板首帧就有数字可看 */
      var cached = {};
      try {
        (JSON.parse(NB.channelProbe() || '[]') || []).forEach(function (r) {
          if (r.state === 'ok' && r.bps > 0) cached[r.key] = r.bps;
        });
      } catch (e) {
     }

      /*
        ⚠️ 必须走 UI.sheet（标准弹层），不能自己 createElement 挂到 body 上。

        之前是自己拼一个 .sheet-mask + .sheet 直接 appendChild 到 body。
        那个自造浮层**不在 #sheet-root 里**，于是 handleBack() 的弹层分支
        根本认不出它 —— 返回键一路落到「路由回退 / 再按一次退出」，
        面板却还盖在最上层，用户看到的就是「按返回键没反应」。

        走 UI.sheet 之后：
          · 返回键：handleBack 检测到 #sheet-root.show → closeSheet() → 关
          · Esc 键：UI.sheet 内部已监听
          · 点遮罩 / ✕：都是标准行为
          · 外观与「翻译」等其它设置弹窗完全一致
      */
      var timer = null;
      /* 速度格式化统一在 U.speed（下载管理页也用那一份） */
      function fmtBps(bps) { return U.speed(bps); }

      UI.sheet({
        title: window.I18n.t('下载通道测速'),
        icon: 'pulse',
        body:
          '<div class="ch-tip">' + window.I18n.t('点开就量一轮，量完就停。下面的速度是这一轮的实测值，') +
          window.I18n.t('这个面板只量速度，不改走哪条 —— 下载时慢了会自动换道。') +
          window.I18n.t('「不可用」只是这一轮没连上，不代表这条通道坏了 —— 再测一次可能就活了。') +
          window.I18n.t("标「待观察」的是 CI 测不出速度的，多半是海外 IP 被拒，") +
          window.I18n.t('你这边未必 —— 测一下就知道。</div>') +
          '<div class="ch-warn" id="ch-warn" hidden></div>' +
          '<div class="list-row ch-row" id="ch-re">' +
          '<span class="ch-ico">' + window.icon('sync', 15) + '</span>' +
          '<span class="row-main"><span class="row-title">' + window.I18n.t('重新测速') + '</span>' +
          '<span class="row-desc">' + window.I18n.t('再量一轮，量完就停') + '</span></span>' +
          '</div>' +
          '<div class="list ch-list" id="ch-list"></div>',
        onMount: function (bodyEl) {
          var list = bodyEl.querySelector('#ch-list');
          if (!list) return;
          var warnEl = bodyEl.querySelector('#ch-warn');

          /*
            「不可用」什么时候红：**只看这一条通道自己**。

            上一版是按整屏聚合的 —— 只要任意一条通道读出过字节，其余所有
            「不可用」都转灰。结果是：A 通道红了，B 通道随后测出速度，
            A 那一行的红当场消失，看起来像「A 的红色被 B 的测速状态带跑了」。
            可 A 确实不通，它红不红跟 B 通不通没有关系。

            现在这条规则是逐行的、互不影响的：
              · 这一行这一轮一个字节都没读到（state=fail）→ 红；
              · 这一行读到了数据 → 它本来显示的就是速度（ok 色），谈不上红；
              · 「无法测速」是样本本身取不到（整轮零数据），由面板顶部的
                提示条统一说明，行上仍是弱化灰，不跟着凑热闹。
            于是红色只由「它自己通不通」决定，测速跑完也不会自己变，
            点「重新测速」就是新一轮的判定。
          */
          function render(rows, targetOk) {
            var html = '';
            rows.forEach(function (r) {
              var v, stale = false;
              if (r.state === 'ok' && r.bps > 0) {
                v = fmtBps(r.bps);
              } else if (r.state === 'fail') {
                /* 靶标本身取不到时也不能说通道不可用 —— 那是尺子断了 */
                v = targetOk === false ? window.I18n.t('无法测速') : window.I18n.t('不可用');
              } else if (cached && cached[r.key] && cached[r.key] > 0) {
                /* 还在测，但上一轮有成绩 —— 先显示旧的，别整屏「测量中」 */
                v = fmtBps(cached[r.key]); stale = true;
              } else {
                v = window.I18n.t('测量中…');
              }
              /* 只有「这一条自己没读到数据」才是红；别的通道什么状态都不影响它 */
              var dead = r.state === 'fail' && r.bps <= 0 && targetOk !== false;
              html += '<div class="list-row ch-row">' +
                '<span class="ch-ico">' + window.icon('globe', 15) + '</span>' +
                '<span class="row-main">' +
                '<span class="row-title">' + r.name +
                (r.verified ? '' : ' <span class="ch-tag">待观察</span>') +
                ' <span class="ch-host">' + r.host + '</span></span>' +
                '<span class="row-desc">' + (stale ? window.I18n.t('上次实测，正在刷新…')
                  : (r.state === 'ok' && r.bps > 0 ? (window.I18n.t('实测 ') + fmtBps(r.bps)) : v)) + '</span>' +
                '</span>' +
                '<span class="row-acts ch-speed' +
                (r.state === 'ok' ? ' ok' : (r.state === 'fail' ? ' bad' : '')) +
                (dead ? ' dead' : '') + (stale ? ' stale' : '') + '">' + v + '</span>' +
                '</div>';
            });
            list.innerHTML = html;
          }

          /** 画一帧，返回「这一轮还在跑吗」 */
          function paint() {
            var rows = [];
            try { rows = JSON.parse(NB.channelProbe() || '[]') || []; } catch (e) {
           }
            /* 靶标能不能用，决定「不可用」到底该怪谁。
               原生没这个方法（旧包）时按可用处理，保持原有观感。 */
            var targetOk = true, probing = false;
            try {
              if (typeof NB.probeState === 'function') {
                var st = JSON.parse(NB.probeState() || '{}') || {};
                if (st.targetOk === false) targetOk = false;
                probing = !!st.probing;
              }
            } catch (e) {
           }
            if (warnEl) {
              if (targetOk) {
                warnEl.hidden = true;
                warnEl.textContent = '';
              } else {
                warnEl.hidden = false;
                warnEl.textContent = window.I18n.t(
                  '测速用的样本文件这会儿取不到：直连和所有通道都没读到数据，' +
                  '所以每条通道都测不出速度。这不代表你的通道坏了 —— 换个网络再点「重新测速」。');
              }
            }
            render(rows, targetOk);
            return probing;
          }

          /*
            轮询只在「这一轮还在跑」期间进行 —— 跑完就撤掉定时器。

            以前是 setInterval 一直挂着（配合原生那种一轮接一轮的循环），
            现在原生只跑一轮，跑完还在每 500ms 重画同一份结果，纯属白耗电；
            更糟的是面板上「测量中…」会永远留着，看起来像卡住了。
          */
          var ticks = 0;
          function poll() {
            if (timer) { clearInterval(timer); timer = null; }
            paint();
            timer = setInterval(function () {
              ticks++;
              var probing = paint();
              /* 60 拍（约 30 秒）兜底：原生那边万一没把 probing 收回去，
                 也不至于让面板一直转圈 */
              if (!probing || ticks > 60) { clearInterval(timer); timer = null; }
            }, 500);
          }

          var reBtn = bodyEl.querySelector('#ch-re');
          if (reBtn) {
            reBtn.onclick = function () {
              ticks = 0;                     /* 新一轮 = 重新判定每一行 */
              try { NB.startChannelProbe(); } catch (e) {
             }
              poll();
            };
          }

          try { NB.startChannelProbe(); } catch (e) {
         }
          poll();
        },
        onClose: function () {
          if (timer) { clearInterval(timer); timer = null; }
          /* 必须通知原生层停：否则面板关了测速线程还在跑，费电又费流量 */
          try { if (NB.stopChannelProbe) NB.stopChannelProbe(); } catch (e) {
         }
        }
      });
    },

    /* ---------------- 下载设置（刻度与「这次走哪条」） ----------------
     *
     * 这里原来有三样东西散在两处：「选择下载通道」在通道管理面板里、
     * 「慢阈值 / 进度保护」在「通道策略」面板里，而「通道策略」还带一套
     * 三档排序（镜像优先 / 官方优先 / 只走官方）。
     *
     * 那三档已经整块删掉：它们只决定「谁排前面」，排在后面不等于不走 ——
     * 慢了照样换道，所以档位省下的只是「先试直连」这一跳，却要用户先理解
     * 一套排序概念。现在候选顺序固定为「官方直连打头、镜像兜底」，
     * 国内外网络的差别交给换道去处理。
     *
     * 面板里现在三样东西，都是「下载怎么跑」的旋钮，改完即生效：
     *   测速样本地址 —— 「尺子」本身。原生默认用本项目的 speed-test.txt，
     *                    你可以换一个对这边网络更友好的地址；留空回默认。
     *   慢阈值       —— 多慢算慢（文字在左、数字框在右）
     *   进度保护比例 —— 过半后还保不保（同上）
     *
     * 「选下载通道」不在这里，也已经没有这个功能了 —— 见 openChannelPicker。
     */
    openDownloadSettings: function () {
      var NB = window.NativeBridge;
      var tun = { slowKb: 200, keepRatio: 0.5, defaultKb: 200, defaultRatio: 0.5, minKb: 32, maxKb: 10240 };
      try { tun = JSON.parse((NB && NB.getDlTuning ? NB.getDlTuning() : '') || '{}') || tun; } catch (e) {
     }
      var state = { slowKb: Number(tun.slowKb) || 200, keepRatio: Number(tun.keepRatio) };
      if (!(state.keepRatio > 0)) state.keepRatio = 0.5;
      var minKb = Number(tun.minKb) || 32;
      var maxKb = Number(tun.maxKb) || 10240;

      /* 测速样本：原生侧默认是本项目的一个 Release 附件（speed-test.txt），
         这里允许换 —— 换的理由只有一个：「尺子」自己对你这边的网络不友好，
         量出来全是 0，看着像所有通道都死了。 */
      var probe = { custom: '', def: '' };
      try { probe = JSON.parse((typeof NB.channelProbeUrl === 'function' ? NB.channelProbeUrl() : '') || '{}') || probe; } catch (e) {
     }

      /* 默认值与范围写在顶部一句里，而不是每个数字框下面挂两行说明 ——
         说明一长，行高就被撑到 100px 上下，一屏放不下三行 */
      var body =
        '<div class="ch-tip">' +
        window.I18n.t("两个刻度改完立刻生效，不用重装：慢阈值默认 ") + (Number(tun.defaultKb) || 200) +
        window.I18n.t(" KB/s（") + minKb + '～' + maxKb + window.I18n.t("），进度保护比例默认 ") +
        (Number(tun.defaultRatio) || 0.5) + window.I18n.t("（0.1～1）。") + '</div>' +
        '<div class="list">' +
        /* 数字框放在文字右侧：这两个刻度是「填个数」而不是「点一下进下一层」，
           一行里直接改完，少一次进出。行与数字框都取自共用件（UI.settingRow /
           UI.numBox），和「活动筛选」里的时间范围是同一套。 */
        UI.settingRow({
          title: window.I18n.t('慢阈值'),
          desc: window.I18n.t('连续 3 秒都低于它就换道'),
          control: UI.numBox({ id: 'ds-slow', value: state.slowKb, unit: 'KB/s',
            attrs: 'min="' + minKb + '" max="' + maxKb + '"' })
        }) +
        UI.settingRow({
          title: window.I18n.t('进度保护速度比例'),
          desc: window.I18n.t('过半后仍高于「慢阈值 × 此值」就不换道'),
          control: UI.numBox({ id: 'ds-keep', value: state.keepRatio, inputmode: 'decimal', unit: '×',
            attrs: 'step="0.1" min="0.1" max="1"' })
        }) + '</div>' +
        /* 样本地址是一整条 URL，放行右会挤成两行 —— 单独一块 field，失焦即存 */
        '<div class="section"></div>' +
        UI.field({
          label: window.I18n.t('测速样本地址'),
          control: UI.input({ id: 'ds-sample', mono: 1, value: probe.custom || '',
            placeholder: probe.def || 'https://…', autocomplete: 'off',
            attrs: 'spellcheck="false" maxlength="512"' }),
          hint: window.I18n.t("留空就用内置默认样本。") +
            (probe.def ? '<br>' + window.I18n.t('内置默认：') + U.esc(probe.def) : '')
        });

      UI.sheet({
        title: window.I18n.t('下载设置'), icon: 'gear', body: body,
        onMount: function () {
          var root = document.getElementById('sheet-root');
          var saveTune = function (msg) {
            try {
              if (NB && NB.setDlTuning) NB.setDlTuning(JSON.stringify(state));
            } catch (e) {
            }
            UI.toast(msg);
          };

          /* 两个数字框：失焦/回车校验，越界夹回范围并写回框里，
             不留「框里 50000、实际按 10240 跑」这种对不上的状态 */
          var slowIn = root.querySelector('#ds-slow');
          if (slowIn) slowIn.onchange = function () {
            var v = Math.round(Number(slowIn.value));
            if (!isFinite(v)) v = state.slowKb;
            if (v < minKb) v = minKb;
            if (v > maxKb) v = maxKb;
            slowIn.value = v;
            if (v === state.slowKb) return;
            state.slowKb = v;
            saveTune(window.I18n.t('慢阈值已更新：') + v + ' KB/s');
          };
          /* 样本地址：失焦/回车才存。填错了（不是 http(s)）就地退回原值，
             不让「框里看着改了、实际没存」 */
          var sampleIn = root.querySelector('#ds-sample');
          if (sampleIn) sampleIn.onchange = function () {
            var v = String(sampleIn.value || '').trim();
            var ok = false;
            try { ok = NB.setChannelProbeUrl(v); } catch (e) {
              ok = false;
            }
            if (!ok) {
              sampleIn.value = probe.custom || '';
              UI.toast(window.I18n.t("地址要以 http:// 或 https:// 开头，且不能有空格"));
              return;
            }
            probe.custom = v;
            sampleIn.blur();
            UI.toast(v ? window.I18n.t('测速样本已更新') : window.I18n.t('已恢复默认样本'));
          };

          var keepIn = root.querySelector('#ds-keep');
          if (keepIn) keepIn.onchange = function () {
            var v = Number(keepIn.value);
            if (!isFinite(v)) v = state.keepRatio;
            if (v < 0.1) v = 0.1;
            if (v > 1) v = 1;
            v = Math.round(v * 100) / 100;
            keepIn.value = v;
            if (v === state.keepRatio) return;
            state.keepRatio = v;
            saveTune(window.I18n.t('进度保护比例已更新：') + v);
          };
        }
      });
    },

    /* ---------------- 下载通道管理 / 新增通道 ----------------
     *
     * 通道原本是编译期写死的数组：某条镜像挂了、或者自己有台反代，
     * 都只能改代码重打包。这里把它开放给用户，写回原生侧的存档，
     * 下载候选链、测速面板、进度条上的通道名立刻按新清单走。
     *
     * 为什么管理界面不复用那张「点一下就是选中」的面板：
     * 同一行既要「选中」又要「编辑」，点哪儿都得猜。分成两张，
     * 挑选归挑选，增删改归管理。
     */

    openChannelManager: function () {
      var NB = window.NativeBridge;
      if (!NB || typeof NB.channelsJson !== 'function') {
        /* 以前这里直接 return：点了没反应，看起来像按钮坏了。
           缺这套桥（旧原生 / 网页预览）时明说一句。 */
        UI.toast(window.I18n.t('当前版本不支持'));
        return;
      }
      var rows = [];
      try { rows = JSON.parse(NB.channelsJson() || '[]') || []; } catch (e) {
     }

      function reopen() { try { App.openChannelManager(); } catch (e) {
     } }

      /* 按钮组（新增通道 / 下载设置）原来压在面板底栏，和通道清单隔着样本行 ——
         想动清单得先滑过一整屏设置。现在按钮在上、清单在下：上半屏是「能做什么」，
         下半屏才是「现在有什么」。
         「下载设置」紧挨着「新增通道」：管清单和管理刻度是同一类事，
         但刻度不属于清单，所以进下一层面板，不和清单行混排。
         「恢复默认」已随内置通道一起撤掉 —— 出厂清单现在是空的，
         那个按钮点下去只会把用户自己加的几条清光，没有任何东西可「恢复」。 */
      var acts =
        '<div class="ch-acts">' +
        '<button class="btn primary" data-add>' + window.I18n.t('新增通道') + '</button>' +
        '<button class="btn" data-dlset>' + window.I18n.t('下载设置') + '</button>' +
        '</div>';

      /* 列表上方那行：进测速面板。它只量速度、不选通道，所以放在「有哪些
         通道」的正上方 —— 读清单和量清单是连着做的两件事。 */
      var speedRow =
        '<div class="list">' +
        '<div class="list-row ch-row" id="ch-speed">' +
        '<span class="ch-ico">' + window.icon('pulse', 15) + '</span>' +
        '<span class="row-main"><span class="row-title">' + window.I18n.t('下载通道测速') + '</span>' +
        '<span class="row-desc">' + window.I18n.t('量一遍每条通道此刻的速度，只测不改') + '</span></span>' +
        '<span class="row-acts">' + window.icon('chevron-right', 16) + '</span>' +
        '</div></div>';

      /* 清单本体（放最后）：每条一行，点开改、右侧删 */
      var chList = '<div class="list">' + rows.map(function (r, i) {
        return '<div class="list-row ch-row" data-ch-i="' + i + '">' +
          '<span class="ch-ico">' + window.icon('globe', 15) + '</span>' +
          '<span class="row-main">' +
          '<span class="row-title">' + U.esc(r.label || r.host || '') + '</span>' +
          '<span class="row-desc mono">' + U.esc(r.prefix || '') + '</span></span>' +
          '<span class="row-acts"><button class="icon-btn" data-del="' + i + '" aria-label="' + window.I18n.t("删除") + '">' +
          window.icon('trash', 16) + '</button></span></div>';
      }).join('') + '</div>';

      var body =
        '<div class="ch-tip">' + (rows.length
          ? window.I18n.t("共 ") + rows.length + window.I18n.t(" 条通道。点一条可以改地址或名字，右侧垃圾桶直接删掉；改完下一轮测速立刻按新清单走。")
          : window.I18n.t("还没有添加通道。下载会直连 GitHub；网络不稳时可以在下面新增一条代理。")) + '</div>' +
        acts +
        '<div class="section"></div>' + speedRow +
        '<div class="section"></div>' + chList;

      UI.sheet({
        /* 不再用底栏：三枚按钮已经在 body 里（清单上方） */
        title: window.I18n.t('下载通道管理'), icon: 'gear', body: body,
        onMount: function (bodyEl, closeFn) {
          var root = document.getElementById('sheet-root');
          UI.$$('[data-ch-i]', bodyEl).forEach(function (el) {
            el.onclick = function (ev) {
              /* 点垃圾桶不算「点这条」，别让删除按钮顺带把编辑打开 */
              if (ev.target && ev.target.closest && ev.target.closest('[data-del]')) return;
              var r = rows[Number(el.getAttribute('data-ch-i'))];
              closeFn();
              App.openChannelEditor(r || null);
            };
          });
          UI.$$('[data-del]', bodyEl).forEach(function (b) {
            b.onclick = function (ev) {
              ev.stopPropagation();
              var r = rows[Number(b.getAttribute('data-del'))];
              if (!r) return;
              UI.confirm(window.I18n.t('删除通道'),
                window.I18n.t("将删除「") + (r.label || r.host) + '」（' + r.prefix + window.I18n.t("）。之后下载不再经过它，随时可以再加回来。"),
                window.I18n.t('删除'), true).then(function (ok) {
                if (!ok) return;
                var done = false;
                try { done = NB.channelRemove(r.id); } catch (e) {
               }
                UI.toast(done ? window.I18n.t('已删除 ') + (r.label || r.host) : window.I18n.t('删除失败'));
                if (done) { try { NB.startChannelProbe(); } catch (e) {
               } }
                closeFn();
                reopen();
              });
            };
          });
          var speedLink = bodyEl.querySelector('#ch-speed');
          if (speedLink) speedLink.onclick = function () { closeFn(); App.openChannelPicker(); };
          var addBtn = root.querySelector('[data-add]');
          if (addBtn) addBtn.onclick = function () { closeFn(); App.openChannelEditor(null); };
          /* 下载设置也是「进下一层」：它管的是刻度与选通道，和这份清单不是一类东西 */
          var dlsetBtn = root.querySelector('[data-dlset]');
          if (dlsetBtn) dlsetBtn.onclick = function () { closeFn(); App.openDownloadSettings(); };
        }
      });
    },

    /** 新增（ch 为空）或修改一条通道 */
    openChannelEditor: function (ch) {
      var NB = window.NativeBridge;
      if (!NB) return;
      var isNew = !ch;
      var body =
        UI.field({
          label: window.I18n.t('通道地址'), req: 1,
          /* 新增时输入框留空（以前预填「https://」，光标还得先跳过去再删）：
             占位符已经把正确写法摆在眼前，保存时缺协议头会自动补 https:// */
          control: UI.input({ id: 'ce-prefix', mono: 1, value: isNew ? '' : (ch.prefix || ''),
            placeholder: 'https://ghproxy.example.com/', autocomplete: 'off', attrs: 'spellcheck="false"' }),
          hint: window.I18n.t("拼法是「这个前缀 + 原始下载地址」，所以要能代理文件，并保留下载路径。以斜杠结尾，例如 https://gh.example.com/。")
        }) +
        UI.field({
          label: window.I18n.t('显示名称'),
          control: UI.input({ id: 'ce-label', value: isNew ? '' : (ch.label || ''),
            placeholder: window.I18n.t("留空则用域名"), autocomplete: 'off', maxlength: 24 })
        }) +
        (isNew ? '' : '<div class="hint" style="padding:0 12px;color:var(--fg-muted)">' +
          window.I18n.t("改名不影响正在进行的下载；改地址会让这条通道的旧测速成绩作废。") + '</div>');

      UI.sheet({
        title: isNew ? window.I18n.t('新增通道') : window.I18n.t('编辑通道'),
        icon: isNew ? 'plus' : 'gear',
        body: body,
        foot: UI.sheetFoot({
          extra: isNew ? '' : '<button class="btn danger" data-del>' + window.I18n.t('删除') + '</button>',
          ok: window.I18n.t('保存')
        }),
        onMount: function () {
          var root = document.getElementById('sheet-root');
          var q = function (sel) { return root.querySelector(sel); };
          var pEl = q('#ce-prefix'), lEl = q('#ce-label');
          setTimeout(function () { try { pEl.focus(); pEl.setSelectionRange(pEl.value.length, pEl.value.length); } catch (e) { } }, 60);

          q('[data-no]').onclick = function () { UI.closeSheet(); App.openChannelManager(); };

          function back() { UI.closeSheet(); App.openChannelManager(); }

          var delBtn = q('[data-del]');
          if (delBtn) delBtn.onclick = function () {
            UI.confirm(window.I18n.t('删除通道'),
              window.I18n.t("将删除「") + (ch.label || ch.prefix) + window.I18n.t("」，之后下载不再经过它。"),
              window.I18n.t('删除'), true).then(function (ok) {
              if (!ok) return;
              var done = false;
              try { done = NB.channelRemove(ch.id); } catch (e) {
             }
              UI.toast(done ? window.I18n.t('已删除') : window.I18n.t('删除失败'));
              back();
            });
          };

          q('[data-yes]').onclick = function () {
            var prefix = String(pEl.value || '').trim();
            var label = String(lEl.value || '').trim();
            /* 输入框不再预填协议：没写协议头的按 https 补上，写错了（ftp:// 之类）照旧拦 */
            if (prefix && !/:\/\//.test(prefix)) prefix = 'https://' + prefix;
            if (!/^https?:\/\//i.test(prefix)) {
              return UI.toast(window.I18n.t("地址要以 http:// 或 https:// 开头"));
            }
            if (prefix.indexOf(' ') >= 0) return UI.toast(window.I18n.t('地址里不能有空格'));
            var done = false;
            try {
              done = isNew ? NB.channelAdd(prefix, label) : NB.channelUpdate(ch.id, prefix, label);
            } catch (e) {
              done = false;
            }
            if (!done) return UI.toast(window.I18n.t("保存失败：地址不合法，或与已有通道重复"));
            UI.toast(isNew ? window.I18n.t('已新增通道') : window.I18n.t('已保存'));
            /* 清单变了，旧成绩对不上号 —— 不在管理面板里偷偷起一轮：
               测速面板一打开本来就会按新清单重跑一轮，这里只需要把
               已经作废的旧成绩从缓存里去掉，免得首帧还显示着已删通道的数 */
            back();
          };
        }
      });
    },

    /**
     * 右上角常驻的「下载管理」入口。
     *
     * 必须挂在 setActions 末尾而不是让页面自己加：路由每次渲染都会先
     * setActions([]) 清空，页面自己的菜单又是异步挂上去的 —— 只有在这里
     * 兜底追加，才能保证任何页面（含异步渲染完的页面）右上角都有它。
     *
     * 图标：早先用 archive，是因为发布详情页右上角还有一枚 download
     * 「下载源码包」按钮，两个一样的图标并排，用户分不清哪个是哪个。
     * 那枚按钮已经移除（源码包挪进发布详情的正文列表），撞车没了，
     * 所以这里换回 download —— 这个入口是「去哪儿看下载」，用下载箭头最直白。
     */
    appendDownloadAction: function () {
      if (!(window.NativeBridge && typeof window.NativeBridge.downloadStatus === 'function')) return;
      var box = document.getElementById('appbar-actions');
      if (!box) return;
      var h = (location.hash || '').replace(/^#/, '').split('?')[0];
      if (h === '/downloads') return;                    // 已经在下载页，不必再给入口
      var b = document.createElement('button');
      b.className = 'icon-btn dl-action';
      b.setAttribute('aria-label', window.I18n.t('下载管理'));
      b.title = window.I18n.t('下载管理');
      b.innerHTML = window.icon('download', 22);
      /* 单击进下载列表；长按直接开「下载通道管理」—— 慢的时候十有八九是
         要换通道，让人先进列表再点「通道管理」是白白多一跳。
         长按松手会顺带合成一次 click，所以要用 bindLongPress 的 wasLong
         把那一次吞掉，否则面板刚开就被下载列表页顶掉。 */
      var wasLong = UI.bindLongPress(b, function () { App.openChannelManager(); });
      b.onclick = function () {
        if (wasLong()) return;
        Router.go('/downloads');
      };
      box.appendChild(b);
      /* 按用户要求去掉角标：这里原本每 2/15 秒问一次原生「还有几个在跑」，
         数字又只代表「进行中」，容易被读成「有 N 条没下完」。入口本身照旧。 */
    },

    /* 系统当前是不是深色。
       优先级：原生 systemDark() → 浏览器 prefers-color-scheme → 当作浅色。
       为什么原生优先（这是真机反馈「系统浅色、App 却渲染成深色」之后修的）：
       Android WebView 里的 prefers-color-scheme 并不可靠 —— 它受 WebSettings
       的 force-dark / algorithmic-darkening 影响，部分机型或 WebView 版本下
       会一直返回 light，或者反过来一直返回 dark，于是「跟随系统」就跟着错了。
       Configuration.uiMode 是系统给的权威值，不受 WebView 配置干扰。
       浏览器里没有 NativeBridge，退回媒体查询，保证桌面调试行为一致。 */
    systemIsDark: function () {
      try {
        if (window.NativeBridge && typeof NativeBridge.systemDark === 'function') {
          return !!NativeBridge.systemDark();
        }
      } catch (e) {
    }
      try {
        return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      } catch (e) {
    
        return false;
      }
    },

    applyTheme: function () {
      var s = window.Store.load();
      var t = s.theme || 'auto';
      if (t === 'auto') t = App.systemIsDark() ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', t);
      /* 主题色读 --bg-top：画布现在是一条渐变，顶条贴着页面最上沿，
         取顶端的颜色才接得上（原来取 --canvas 是纯色时代的事）。
         两套皮肤、明暗都由令牌算好，这里不再写任何 GitHub 旧值兜底。 */
      var _cs0 = null, _cv = '';
      try {
        _cs0 = getComputedStyle(document.documentElement);
        _cv = _cs0.getPropertyValue('--bg-top').trim();
      } catch (e) {}
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', _cv || '#ffffff');
      /* color-scheme 交给实际主题，不再写死 "light dark"。
         写死时浏览器会认为「页面自己做深浅色」，于是滚动条、输入框这类
         原生控件按**系统**着色，而系统可能是浅色、页面却是深色，两者就错位。
         现在它跟 data-theme 一致，原生控件和页面永远同色。 */
      var cs = document.querySelector('meta[name="color-scheme"]');
      if (cs) cs.setAttribute('content', t === 'dark' ? 'dark' : 'light');
      var l = document.getElementById('hljs-light'), d = document.getElementById('hljs-dark');
      if (l && d) { l.disabled = t === 'dark'; d.disabled = t !== 'dark'; }
      try {
        if (window.NativeBridge && NativeBridge.setStatusBar) {
          /* ⚠️ 这里传的颜色**已经不会被采用了**（原生侧强制透明），
             保留只是为了让它顺带刷新状态栏图标的明暗。
             状态栏必须是透明的，理由见 app.css 里「顶栏浮到状态栏底下」那节：
             给它上实色，就等于在页面顶上贴一条不透明的色带，
             玻璃再怎么调也接不上，看着就是「标题被顶下去、上面空一块」。 */
          var _cs = _cs0 || getComputedStyle(document.documentElement);
          /* 底部导航栏区域 WebView 铺不到（无 LAYOUT_HIDE_NAVIGATION），保持透明会漏出
             白色 windowBackground → 深色主题屏幕底一条白边。
             传的必须是画布**底端**那一档（--bg-bottom）：画布是渐变的，
             再传统一的 --canvas，屏幕最下面就会与页面差出一层色阶。 */
          var _band = _cs.getPropertyValue('--bg-bottom').trim() ||
                      _cs.getPropertyValue('--canvas').trim();
          NativeBridge.setStatusBar(_band || '#ffffff');
        }
      } catch (e) {
    }
    },

    /**
     * 把原生量出来的安全区写进 CSS 变量 --safe-t / --safe-b / --safe-l / --safe-r。
     *
     * ⚠️ 为什么不能只靠 CSS 的 env(safe-area-inset-top)：
     * Android WebView 对它的支持不可靠 —— 只在部分版本 + viewport-fit=cover
     * 的组合下才返回非 0，而且返回的是「刘海高度」而非「状态栏高度」，
     * 大多数机型上这两个值并不相等。
     *
     * 本应用是 edge-to-edge（SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN），WebView 铺满
     * 整个屏幕、含被状态栏盖住的那一条。前端拿不到状态栏高度的话，
     * 顶栏就会被状态栏压住一截 —— 表现出来就是「首页/搜索页的标题位置不对」。
     *
     * 原生返回的是「设备像素」数组 [top, bottom, left, right]，这里要除以 DPR
     * 换成 CSS px —— 魅族 20 这类 DPR≈3 的机器，状态栏量出来是 100+ 设备像素，
     * 不除就是 100px，顶栏会被撑到半屏高。
     *
     * 左右两值（第 3、4 位）是「适配所有机型」补上的：横屏时刘海/挖孔跑到
     * 侧边，曲面屏左右本来就有不可触控的弧面。老版本 NativeBridge 只返回两个
     * 值，这里用 `|| 0` 兜住，不会把变量写成 NaN。
     *
     * ⚠️ 第 2 位（bottom）的语义已经在原生侧订正过了 —— 它是「页面还要让多少」，
     * 不再是「系统导航栏有多高」。minSdk 是 24，Android 7~10 以前一律塞的是
     * navigation_bar_height 资源（写死的 48dp），跟「这台机器当下画没画导航栏」
     * 毫无关系：手势导航的机器、压根没有软导航栏的实体键机器，照样拿到 48dp。
     * 朴素样式下 --nav-lift 为 0，这 48dp 就整条变成「底栏到屏幕底边的缝」——
     * 「有的手机上这一排离家出走」就是它。改成去量「WebView 到底伸没伸到屏幕
     * 底边」之后，这个数在正常机型上就是 0 或很小的值。
     *
     * 这里再补一道防御上限：某些 ROM 会把底部避让量报成离谱的大数。
     * 屏幕底那一条再怎么样也到不了屏高的 8%，超了铁定是错的 ——
     * 宁可贴底，也不要让底栏飞到半空中。
     */
    applySafeInsets: function () {
      var root = document.documentElement;
      var dpr = window.devicePixelRatio || 1;
      try {
        if (!(window.NativeBridge && NativeBridge.safeInsets)) return;
        var raw = NativeBridge.safeInsets();
        var v = JSON.parse(raw);
        if (!v || v.length < 2) return;
        var top = Math.max(0, Math.round((v[0] || 0) / dpr));
        var bot = Math.max(0, Math.round((v[1] || 0) / dpr));
        var lft = Math.max(0, Math.round((v[2] || 0) / dpr));
        var rgt = Math.max(0, Math.round((v[3] || 0) / dpr));
        /* 阶段 AI（四轮审计修复） B4：硬顶原来写死 32css px，三键导航真实 48px 会被砍掉 16px。
           把上限抬到 48（原生已按真实可见区域给值），不再削足适履。 */
        var cap = Math.max(12, Math.min(48, Math.round((window.innerHeight || 640) * 0.08)));
        if (bot > cap) bot = cap;
        /* 第 5 位是导航栏模式（0 未知 / 1 三键 / 2 两键 / 3 手势 / 9 无软导航栏），
           不参与排版，挂在根元素上纯粹是为了万一再出问题能一眼看出来。 */
        if (v.length > 4) root.setAttribute('data-navmode', String(v[4] | 0));
        root.style.setProperty('--safe-t', top + 'px');
        root.style.setProperty('--safe-b', bot + 'px');
        root.style.setProperty('--safe-l', lft + 'px');
        root.style.setProperty('--safe-r', rgt + 'px');
      } catch (e) {
    
        /* 拿不到就保持 CSS 里的 env() 兜底，不要把变量写成 0 ——
           写 0 会让顶栏彻底贴到屏幕最顶上，比原来更糟。 */
      }
    },

    /**
     * 这个 WebView 认不认 backdrop-filter。
     *
     * 老机型 / 定制 ROM（老款 Flyme、运营商机）的 WebView 不认，此时玻璃层
     * 只剩一层半透明色罩，底下滚过的列表会直接透上来，比不做玻璃还难看。
     * 认不出来时 app.css 会把色罩提到接近不透明（见「全机型适配」一节）。
     *
     * 两个属性都要试：只认 -webkit- 前缀的引擎（Chromium 76~117）和只认标准
     * 名的引擎都存在，任一认即可。
     */
    detectGlassSupport: function () {
      var ok = false;
      try {
        if (window.CSS && CSS.supports) {
          ok = CSS.supports('backdrop-filter', 'blur(2px)') ||
               CSS.supports('-webkit-backdrop-filter', 'blur(2px)');
        } else {
          // CSS.supports 都没有的老引擎，玻璃基本也不用想了
          ok = false;
        }
      } catch (e) {
     ok = false; }
      document.documentElement.setAttribute('data-glass-support', ok ? '1' : '0');
      return ok;
    },

    showBack: function (show) {
      var b = document.getElementById('btn-back');
      b.hidden = !show;
      if (show && !b.innerHTML) b.innerHTML = window.icon('arrow-left', 22);
      // 返回按钮与系统返回键走同一套逻辑，保证行为一致
      if (show) b.onclick = function () { App.handleBack(); };
    },

    /**
     * 统一的返回处理，返回 true 表示「已消费」（调用方不应再退出应用）。
     *
     * 优先级（从内到外，符合用户直觉）：
     *   1. 图片查看器（全屏覆盖）
     *   2. 打开的弹层 / 确认框 / 菜单（最新打开的最先关）
     *   3. 仓库页的 tab 层：回到「代码」
     *   4. 纵向层级回退（详情 / 议题 / Release 这类，逐级退回）
     *   5. 停在标签页上：回到首页
     *   6. 已经在首页：交给「再按一次退出」
     */
    handleBack: function () {
      // 1) 图片查看器
      var viewer = document.getElementById('viewer-root');
      if (viewer && viewer.classList.contains('show')) {
        if (window.UI && UI.closeViewer) { UI.closeViewer(); return true; }
        viewer.classList.remove('show');
        viewer.innerHTML = '';
        return true;
      }

      // 2) 弹层
      var sheet = document.getElementById('sheet-root');
      if (sheet && sheet.classList.contains('show')) {
        // 强制更新这类弹层标记为不可关闭：吞掉返回键，不给绕过的路径
        if (sheet.dataset.lock === '1') return true;
        if (window.UI && UI.closeSheet) UI.closeSheet();
        return true;
      }

      /*
        3) 仓库页：只要人在这个仓库里、且不在「代码」tab，返回一律先回代码。

        仓库页顶上那一排 tab（代码 / 议题 / 拉取请求 / Actions / 发布 / 更多），
        加上「更多」里进去的提交记录、分支、标签、贡献者…，以前是跟着 history
        逐级退，于是：

          · 从「代码」连点「议题 → 拉取请求 → 发布」之后，要按三次返回才回得到
            代码 —— 用户只想「退出这一个 tab」，不是把刚才走过的路倒着走一遍；
          · 从搜索结果 / 通知直接点进「议题」时，历史里压根没有「代码」这一条，
            一按返回就整个退出仓库页了 —— 明明还在仓库里，人却被弹走了。

        现在统一：在仓库里、不在代码 tab → 落到代码 tab；已经在代码 tab →
        继续往上退（回搜索 / 回首页…），也就是第 4 步那些。

        用 replace 而不是 go：tab 之间是不堆历史的横向切换（见 pushRoute），
        这里再 push 一条的话，历史会攒成「代码 → 议题 → 代码 → 议题」，
        按返回变成在这两页之间来回跳，永远退不出去。

        tree/blob 这类「代码 tab 里再往里走」的不在此列 —— 它们的 tab 就是
        code，返回照旧逐级退回仓库根；议题详情 / Release 详情 / 提交详情同理，
        先退回它自己那个 tab。
      */
      var cur = parseHash(location.hash);
      if (cur && cur.name === 'repo' && cur.ctx && cur.ctx.tab && cur.ctx.tab !== 'code'
          && repoTabKey(location.hash)) {
        Router.replace('/' + cur.ctx.owner + '/' + cur.ctx.repo);
        return true;
      }

      /*
        3.5) 页面自己要先吃的返回键。

            典型是通知列表的多选态：长按选中几条之后按返回，用户想的是
            「退出选择」，不是「离开这一页」。页面在状态变化时把自己挂到
            App.onPageBack 上，返回 true 表示已经消费掉；Router.render 每次
            换页都会清掉，不会有上一页的钩子拦住新页面。
      */
      if (App.onPageBack && App.onPageBack()) return true;

      // 4) 纵向层级：有就逐级退回去
      if (Router.canGoBack()) {
        history.back();
        return true;
      }

      /*
        5) 已经没有纵向层级了，但人还没回到首页 —— 回首页，别直接退出。

        底部几个标签是并列的一级入口，用户从「探索」切到「搜索」再按返回时，
        期望的是「退回到主界面」而不是「App 直接没了」。
        这里用 Router.go('/') 而不是 history.back()：横向切标签走的是
        replaceState，history 里根本没有标签之间的条目可退。

        注意这一步只是「兜底」：正常的二级页面（下载管理、登录、仓库详情…）
        都是 pushState 进来的，routeDepth > 0，会在第 3 步就逐级退回「进来前
        的那个页面」，根本走不到这里。曾经把 /downloads 也塞进 TAB_ROOTS，
        结果从探索页进下载管理被当成「横向切标签」replace 掉了历史，
        一按返回就落到这里被甩回首页 —— 所以 TAB_ROOTS 只准放底部标签。
      */
      var here = (location.hash || '#/').replace(/^#/, '').split('?')[0];
      if (here !== '' && here !== '/') {
        /* 优先回「这一页属于哪个标签」（探索页的子页 → 探索页），
           没有归属才回首页。这样即使是从外部链接直接进到子页（没有历史层），
           返回也是「按层级退一层」，而不是一下子跳到首页。 */
        var r = null;
        try { r = parseHash(location.hash || '#/'); } catch (e) { }
        /* 自己名下那些并列列表（`/me?tab=repos|stars|orgs|followers|following`，
           从「我的」点进来的）：没有纵向层级时退回「我的」，而不是甩回首页。
           P.user 没有 tab 归属 —— 它既能看别人也能看自己，所以在这里按登录名判。 */
        if (r && r.name === 'user' && r.ctx && window.Session && window.Session.user &&
            r.ctx.login === window.Session.user.login) {
          Router.go('/profile');
          return true;
        }
        var pg = r && (P[r.name] || null);
        var tabPath = pg && pg.tab ? TAB_PATH_OF[pg.tab] : '';
        if (tabPath && tabPath !== here) { Router.go(tabPath); return true; }
        Router.go('/');
        return true;
      }
      // 6) 就在首页：交给「再按一次退出」
      return false;
    },

    /* ---- 悬浮胶囊底栏：跟手拖动 + 滑动指示器 ----
       violet_Box 这枚指示器由 DampedDragAnimation 的三根弹簧（位移 / 速度 /
       按压进度）实时驱动，按住底栏左右拖，指示器跟手，松手吸附到最近一格。
       那套依赖 Compose 的 backdrop / capsule 库，GitLite 是纯 WebView 拿不到，
       所以这里用「直接写 transform + CSS transition 分段」做近似：
         - 拖动中：关掉 transition，transform 直接跟随手指（绝不掉帧）
         - 松手后：打开 transition，用 cubic-bezier 做阻尼回弹
       回弹曲线抄的是 violet 的 value spring(1f, 1000f)：快起、慢收、几乎不过冲，
       对应 cubic-bezier(.2,.9,.2,1)。

       手势冲突的处理（这是能不能做成的关键）：
         底栏是 fixed 的独立层，不参与 #view 的滚动，所以横滑不会和页面滚动打架。
         但「竖直方向起手、结果横着划」这类误判必须挡掉 —— 起手 8px 内若纵向
         位移大于横向，判定为纵向手势直接放弃接管，交给系统。
       还有两件事 CSS 仍然还原不了，写在这里备忘：
         1. vibrancy()：真实的高光色分离（下面用 saturate()+blur() 逼近）
         2. lens()：透镜折射边缘，CSS 没有对应能力 */
    _tabIdx: -1,
    _indSx: 1,
    _indSy: 1,
    _indX: 0,        // 拖动中的实时位移（px，相对胶囊内衬）
    _dragging: false,

    _tabStep: function () {
      var bar = document.getElementById('tabbar');
      var n = UI.$$('#tabbar .tab').length || 1;
      return bar && bar.clientWidth > 0 ? (bar.clientWidth - 8) / n : 0;
    },

    paintTabIndicator: function () {
      var bar = document.getElementById('tabbar');
      var ind = document.getElementById('tab-ind');
      if (!bar || !ind) return;
      var n = UI.$$('#tabbar .tab').length || 1;
      ind.style.setProperty('--tab-count', n);
      if (App._tabIdx < 0) ind.classList.add('idle');
      else ind.classList.remove('idle');
      var x = App._dragging ? App._indX : App._tabIdx * App._tabStep();
      if (App._tabIdx < 0 && !App._dragging) x = 0;
      ind.style.transform = 'translateX(' + x.toFixed(2) + 'px) scale(' +
        App._indSx + ',' + App._indSy + ')';
    },

    /* 拖动中直接把位移喂进去，不经过任何缓动 */
    dragTabIndicator: function (x) {
      App._indX = x;
      App.paintTabIndicator();
    },

    /* 按压时压扁指示器，松开回弹 —— violet 的 pressedScale = 78/56 那路 check */
    setTabIndicatorScale: function (sx, sy) {
      App._indSx = sx; App._indSy = sy;
      App.paintTabIndicator();
    },

    setTab: function (name) {
      var idx = -1;
      UI.$$('#tabbar .tab').forEach(function (t, i) {
        var on = t.getAttribute('data-tab') === name;
        t.classList.toggle('active', on);
        if (on) idx = i;
      });
      App._tabIdx = idx;
      App.paintTabIndicator();
    },

    /* 拖动结束：吸附到最近一格并切页。
       阈值取半格，和 violet 的「过半即切」一致；即使没到半格也会回弹到原格，
       所以不会出现「松手后停在两格中间」这种脏状态。 */
    settleTabIndicator: function () {
      var step = App._tabStep();
      var idx = step > 0 ? Math.round(App._indX / step) : 0;
      var n = UI.$$('#tabbar .tab').length;
      idx = Math.max(0, Math.min(n - 1, idx));
      App._dragging = false;
      var tabs = UI.$$('#tabbar .tab');
      var name = tabs[idx] && tabs[idx].getAttribute('data-tab');
      var map = { home: '/', explore: '/explore', search: '/search', profile: '/profile' };
      if (name && idx !== App._tabIdx) {
        App.setTab(name);
        if (map[name]) Router.go(map[name]);
      } else {
        App.paintTabIndicator();
      }
    },

    /* 按用户要求删除了应用库（含底栏「我的」上的可更新红点），
       这两个刷新函数一并去掉。 */
  };
  window.App = App;

  /* ---------------- 路由解析 ---------------- */
  function parseHash(hash) {
    var raw = (hash || '').replace(/^#/, '');
    if (!raw || raw === '/') return { name: 'feed', ctx: {} };
    var qi = raw.indexOf('?');
    var query = {};
    if (qi >= 0) {
      raw.substring(qi + 1).split('&').forEach(function (kv) {
        if (!kv) return;
        var p = kv.split('=');
        query[decodeURIComponent(p[0])] = decodeURIComponent((p[1] || '').replace(/\+/g, ' '));
      });
      raw = raw.substring(0, qi);
    }
    var segs = raw.split('/').filter(function (s) { return s !== ''; }).map(function (s) {
      try { return decodeURIComponent(s); } catch (e) {
     return s; }
    });
    var first = (segs[0] || '').toLowerCase();

    if (segs.length === 1) {
      if (RESERVED.indexOf(first) < 0) return { name: 'user', ctx: { login: segs[0], query: query } };
      if (first === 'gist') return null;
    }
    switch (first) {
      case 'login': return { name: 'login', ctx: { query: query } };
      case 'notifications': return { name: 'notifications', ctx: { query: query } };
      case 'explore': return { name: 'explore', ctx: { query: query } };
      case 'search': return { name: 'search', ctx: { query: query } };
      case 'settings': return { name: 'settings', ctx: { query: query } };
      case 'downloads': return { name: 'downloads', ctx: { query: query } };
      case 'profile': return { name: 'profile', ctx: { query: query } };
      case 'gists': return { name: 'gists', ctx: { query: query } };
      case 'gist': return { name: 'gist', ctx: { id: segs[1], query: query } };
      case 'issues': return { name: 'issuesMine', ctx: { query: query } };
      case 'pulls': return { name: 'pullsMine', ctx: { query: query } };
    }

    if (segs.length >= 2) {
      /* ref 在这里兜一次底：/owner/repo?ref=main 这种「只换了分支」的链接
         （解析 GitHub 链接时会产出这种形式），不带过来就默认分支。
         tree/blob 分支后面还会按 ?ref= 再算一遍路径，两边不冲突。 */
      var ctx = { owner: segs[0], repo: segs[1], query: query, tab: 'code', ref: query.ref || '' };
      if (segs.length === 2) return { name: 'repo', ctx: ctx };
      var sub = segs[2];
      if (sub === 'tree' || sub === 'blob') {
        ctx.kind = sub;
        /* ref 优先走 ?ref=：分支名 / 标签名常常自带斜杠（feature/login、
           release/v1.2），放在路径里只能靠 %2F 撑着不被拆成两段，而部分
           WebView 会把 %2F 又解码回 '/'，结果 ref 只剩第一段、后半截被当成
           文件路径 —— 表现出来就是「切到这个分支却说什么都找不到」。
           查询参数不参与 split('/')，带几个斜杠都稳。
           旧的 /tree/<ref>/<path> 形式继续认，老链接和历史记录不失效。 */
        var from = 3;   // 文件路径从第几段开始
        if (query.ref) {
          ctx.ref = query.ref;   // ref 在查询参数里，路径就紧跟着 tree/blob
        } else {
          ctx.ref = segs[3] || '';
          from = 4;              // 旧格式：第 3 段让给 ref
        }
        ctx.path = segs.slice(from).join('/');
        // blob 后面没跟路径就当目录看，否则会拿空路径去要文件内容，必然 404
        if (sub === 'blob' && !ctx.path) ctx.kind = 'tree';
        return { name: 'repo', ctx: ctx };
      }
      if (sub === 'issues' && segs[3]) return { name: 'issue', ctx: Object.assign(ctx, { tab: 'issues', number: segs[3] }) };
      if (sub === 'pull' && segs[3]) return { name: 'issue', ctx: Object.assign(ctx, { tab: 'pulls', number: segs[3], isPR: true }) };
      if (sub === 'actions' && segs[3]) return { name: 'run', ctx: Object.assign(ctx, { tab: 'actions', id: segs[3] }) };
      if (sub === 'releases') {
        /* tag 优先走 ?tag=：标签名自带斜杠的仓库不止一家（release/2026-09），
           放在路径里会被 split('/') 切成好几段，只剩第一段去查 ——
           必然 404。查询参数不参与分段，带几个斜杠都稳，
           和上面 tree/blob 的 ref 是同一处考虑。
           老形式（第 4 段即 tag）继续认，历史链接不失效。 */
        if (query.tag) return { name: 'release', ctx: Object.assign(ctx, { tab: 'releases', tag: query.tag }) };
        if (segs[3]) return { name: 'release', ctx: Object.assign(ctx, { tab: 'releases', tag: segs[3] }) };
      }
      if (sub === 'commit' && segs[3]) return { name: 'commit', ctx: Object.assign(ctx, { tab: 'commits', sha: segs[3] }) };
      // 仓库子页白名单：不在名单里的第 3 段会被当成文件路径，
      // 所以每加一个 tab 都必须来这里登记，否则点进去只会落到代码页
      var allow = ['issues', 'pulls', 'actions', 'releases', 'commits', 'contributors', 'branches', 'tags', 'settings', 'stargazers', 'watchers', 'forks', 'milestones', 'collaborators'];
      if (allow.indexOf(sub) >= 0) { ctx.tab = sub; return { name: 'repo', ctx: ctx }; }
      return { name: 'repo', ctx: ctx };
    }
    return { name: 'feed', ctx: {} };
  }

  /* ---------------- 路由控制 ---------------- */
  // 标签根页面：这些是「顶层」，从它们再返回应当退出应用而不是继续回退
  /*
    标签根页面：底部四个并列的一级入口（首页 / 探索 / 搜索 / 我的）。
    「通知」不在其中 —— 1.2.110 起它从底栏撤掉，改成「我的 → 查看合集 → 通知」
    的一层内页，返回键要能退回「我的」，所以不能算标签根。
    在它们之间横向切换不堆历史、也不算「深入一层」。

    这里**只放底部标签**，别把 /downloads、/login 这类也算进来：
    下载管理和登录页是从右上角入口或流程里进去的内页，有各自的返回按钮，
    用户按返回时期望「退回到刚才那个页面」，而不是被甩回首页。
    定这份名单的判据是「底部导航栏上有没有它的位置」，不是「路径看起来短不短」。
  */
  var TAB_ROOTS = ['/', '/explore', '/search', '/profile'];
  /* 标签名 → 标签根路径（返回时回「所属标签」用） */
  var TAB_PATH_OF = {
    home: '/', explore: '/explore', search: '/search', profile: '/profile'
  };

  /**
   * 这个路径是不是「某个仓库的 tab 层」—— /owner/repo 后面最多只跟一个 tab 名
   * （代码 / 议题 / 拉取请求 / Actions / 发布 / 更多，以及「更多」里进去的
   * 提交记录、分支、标签、贡献者、里程碑…）。
   *
   * 是的话返回 'owner/repo' 作为「同一个仓库」的判据，否则返回 null。
   *
   * 文件浏览（tree / blob）、议题详情、Release 详情、提交详情都不算 ——
   * 那些是从 tab 再往里走的一层，返回要先退回它自己的 tab，不能直接跳到代码页。
   */
  function repoTabKey(hashOrPath) {
    var r = parseHash(hashOrPath || '');
    if (!r || r.name !== 'repo') return null;
    var c = r.ctx || {};
    if (!c.owner || !c.repo) return null;
    if (c.kind || c.number || c.sha || c.tag || c.id) return null;
    return c.owner + '/' + c.repo;
  }

  /**
   * 应用内路由深度。
   * 不从 history.length 推断（那个值包含应用外的历史），而是自己计数：
   * pushState 前进 +1，popstate / replace 回退 -1，下限 0。
   */
  var routeDepth = 0;

  /**
   * 统一的「向前导航」：写入历史栈并渲染。
   * 用 pushState 而不是 location.hash —— 后者在部分 WebView 下与
   * goBack() 配合不稳定（回退后 hash 与历史条目对不上，页面不刷新）。
   */
  function pushRoute(path) {
    var target = '#' + path;
    var base = location.pathname + location.search;
    // 已经在目标页：原地重渲染即可，不要再堆一条历史
    if (location.hash === target) { Router.render(); return; }

    /*
      标签根页面之间横向切换：只在「当前也确实在标签页」时才 replace，
      不堆历史条目。底部标签是并列的一级入口，来回切不该在历史里留痕 ——
      留了就会变成「首页→通知→探索→按返回，退到通知，再返回退到首页，
      再返回才退出」，返回键像是在把标签倒着走一遍。

      但「从详情页点标签栏」不能算横向：那是真的往回退了一层，必须 push，
      否则 replace 会把详情页那条历史覆盖掉，用户再按返回就直接退出了。
      判据因此是「当前位置也是标签页」——注意比的是当前位置，不是目标位置。
    */
    // 横向 = 当前位置是标签根页（不管目标是哪，详情页回标签一定走 push）
    var hereIsRoot = Router.isRoot(location.hash || '#/');
    var isLateral = hereIsRoot && Router.isRoot(path);
    /*
      同一个仓库里换 tab（代码 → 议题 → 发布…）也算横向，同样不堆历史。

      这跟底部标签是同一个道理：那一排 tab 是仓库页内部的并列视图，来回切
      不该在历史里留痕 —— 留了就成了「议题 → 拉取请求 → 发布 → 按返回退到
      拉取请求 → 再退到议题」，返回键在把刚才走过的 tab 倒着走一遍，而用户
      想的是「退出这个 tab，回代码」。

      配合 handleBack 里那条「不在代码 tab 就回到代码」，历史栈里始终只有
      「进仓库前那一页 + 当前 tab」两条，一次返回到代码、再一次返回出仓库。

      只认 tab 层：从议题详情回议题列表、从文件浏览回仓库根，都是真的退了一层，
      必须 push，否则 replace 会把详情那条历史盖掉，用户再按返回就退出仓库了。
    */
    if (!isLateral) {
      var tk1 = repoTabKey(location.hash), tk2 = repoTabKey(path);
      if (tk1 && tk2 && tk1 === tk2) isLateral = true;
    }
    /* 同一个标签子视图里换筛选项（热门仓库的「今日/本周/本月」、语言 chips）：
       页没变、只是数据换了，跟搜索页换关键词一个性质，不该在历史里压一层。
       判据是「tag 子视图 key 相同」，`?tab=trending&range=weekly` 与
       `?tab=trending&range=daily&lang=Go` 同 key，而 `tab=lists` 不同。 */
    if (!isLateral) {
      var sk1 = tabSubKey(location.hash || '#/'), sk2 = tabSubKey(path);
      if (sk1 && sk1 === sk2) isLateral = true;
    }
    if (isLateral) {
      if (window.history && history.replaceState) {
        history.replaceState({ ghRoute: true, depth: routeDepth, lateral: true }, '', base + target);
        Router.render();
        return;
      }
      location.replace(target);
      Router.render();
      return;
    }
    routeDepth++;
    try {
      if (window.history && history.pushState) {
        history.pushState({ ghRoute: true, depth: routeDepth, lateral: false },
            '', base + target);
        Router.render();
        return;
      }
    } catch (e) {
     /* 降级 */ }
    location.hash = target;
    setTimeout(function () {
      if (location.hash === target && Router.current !== target) Router.render();
    }, 30);
  }

  /**
   * 页面真正的滚动容器。
   *
   * 普通页面滚的是 #view 自己；但「头顶固定」的列表面板（UI.listPanel 的
   * pin:true，结构见 .lp-page）把 #view 撑成定高、自己内部滚 —— 这时候
   * #view.scrollTop 恒为 0，滚动位置全在 .lp-scroll 里。记位置和还原位置都得
   * 问它，否则 Gist 那种页面返回时永远落回顶部。
   */
  function scrollerOf(host) {
    return (host && host.querySelector && host.querySelector('.lp-scroll')) || host;
  }

  var Router = {
    current: null,
    /* 每个路由的滚动位置。返回时按路由还原，避免「点进详情再返回回到顶部」*/
    scrollMemo: Object.create(null),
    backNav: false,          // 本次 render 是不是「回退」触发的
    go: function (path) {
      path = path || '/';
      if (path.charAt(0) !== '/') path = '/' + path;
      var target = '#' + path;
      if (location.hash === target) { this.reload(); return; }
      /*
        注意：这里不能对标签根页面用 location.replace。
        replace 会「替换」当前历史条目而不是新增，导致从某个详情页点首页后
        再按返回键直接退出应用（回不到原来的详情页）。
        统一用 pushState：既产生历史条目，又能自定义状态。
      */
      pushRoute(path);
    },
    /** 替换当前历史条目（登录跳转、退出登录等「不该回退」的场景用） */
    replace: function (path) {
      path = path || '/';
      if (path.charAt(0) !== '/') path = '/' + path;
      var target = '#' + path;
      if (location.hash === target) { this.render(); return; }
      var base = location.pathname + location.search;
      if (window.history && history.replaceState) {
        // replace 不改变层级：登录成功等场景要「抹掉」上一页而不是堆叠
        history.replaceState({ ghRoute: true, replace: true, depth: routeDepth }, '', base + target);
        Router.render();
      } else {
        location.replace(target);
        setTimeout(function () { Router.render(); }, 30);
      }
    },
    reload: function () { this.render(); },
    /** 当前路由是否属于「标签根页面」（首页 / 探索 / 搜索 / 我的）
     *
     * 带查询串的不算根：`/explore?tab=trending`（热门仓库）是
     * 探索页再往里一层。以前这里把 query 裁掉再比 TAB_ROOTS，于是
     * 「探索 → 发现 → 热门仓库」被当成横向切标签 replace 掉，历史里没留下
     * 这一层；返回时深度为 0，handleBack 落到第 5 步兜底，人就被甩回首页。
     */
    isRoot: function (path) {
      var raw = (path || '').replace(/^#/, '');
      /* 只有「?tab=…」这种标签页内部子视图才算往里一层。不能一律把带查询串的
         都判成非根：搜索页每次改关键词/筛选都是 Router.go('/search?q=…')，
         那样会把每次输入都压一条历史，返回键变成把搜索步骤倒着走一遍。 */
      if (isTabSubView(raw)) return false;
      var p = raw.split('?')[0];
      return p === '' || p === '/' || TAB_ROOTS.indexOf(p) >= 0;
    },

    /**
     * 是否还有可回退的上一层。
     *
     * 只看纵向深度，不看「当前在不在标签页」。
     *
     * 这里原来还有一条兜底：深度为 0 但当前停留在某个标签页时，也返回 true，
     * 想着「让用户能退回起始页」。但它跟 pushRoute 里的 isLateral 是矛盾的 ——
     * 横向切标签时深度故意不加（pushRoute 里 `if (!isLateral) routeDepth++`），
     * 兜底却反过来认定「横向也有一层可退」。结果是：
     *
     *   首页 → 点「通知」→ 点「探索」→ 按返回
     *   退到「通知」→ 再按返回 → 退到「首页」→ 再按返回 → 才退出
     *
     * 用户看到的就是「返回键在标签页之间倒着走一遍」。底部几个标签是并列的
     * 一级入口，来回切不该攒出返回层 —— 在任何一个标签页按返回，都应当是
     * 「没有上一层了」，交给「再按一次退出」。
     *
     * 纵向层级（详情页、议题、Release…）不受影响，仍然逐级回退。
     */
    canGoBack: function () {
      return routeDepth > 0;
    },
    render: function () {
      /* 访问策略：命中名单就只画这一页，任何路由都不再进去。
         放在 render 里而不是某个页面的 render 里 —— 那样只挡一条路，
         用户换个 hash 照样能进。这里是最外层，跑不掉。 */
      /* 2=命中名单，3=无法确认（断网且本机有使用痕迹）—— 两种都拦。
         只拦 2 的话，断网那次判定会被随后的正常渲染盖掉。 */
      if (window.Blocklist && window.Blocklist.state() >= 2) { App.lockView(); return; }
      /* 换页一律退出编辑态：底部导航要回来，否则从编辑页返回后
         整条底栏还藏着（编辑态是由页面自己挂到 <html> 上的）。 */
      document.documentElement.removeAttribute('data-editing');
      var hash = location.hash || '#/';
      /*
        渲染纪元（viewEpoch）：每进一次 render 就换一把新令牌。

        为什么需要它 —— 页面的异步回调会裸写 #view。

        各页面的 render 都是「先同步铺骨架，再发请求，等响应回来把内容
        写进 host」。这条链有个致命的竞态：响应比用户的返回键慢时，
        回调落地时页面已经换了人 —— 回调不知道，照旧 host.innerHTML = ...
        把刚画好的新页面整个覆盖掉。实测路径：

          搜索页点进仓库 → 详情接口还没回 → 按返回（路由已画好搜索页、
          顶栏已是「搜索」）→ 仓库响应这时才落地 → 搜索页被整个顶掉，
          屏幕上变成「顶栏是搜索、内容是仓库详情」的缝合画面。

        搜索页自己有 renderSeq 防护（page-home.js），但那是补丁不是制度 ——
        首页 / 仓库 / 议题 / 用户…全都裸奔。现在把令牌升级到 Router：
        render 一进来就递增，页面在 render 里把当前纪元拍下来，
        异步回调落地前先对一下纪元，对不上就整份丢弃（含错误框，
        错误框同样会把新页面顶掉）。写子容器（#tabbody、#nlist 这类）
        的回调不需要这个 —— 页面被清空后子容器已脱离文档，写了也看不见。
      */
      Router.viewEpoch = (Router.viewEpoch || 0) + 1;
      /* 换页时把上一页的弹层整叠收掉：弹层现在可以叠好几层，
         留着的话下一张页面上会浮着上一页的确认框 */
      if (window.UI && UI.closeAllSheets) UI.closeAllSheets();
      // 离开上一页前记下滚动位置，回退时要还原（议题 #2）
      var prev = document.getElementById('view');
      if (prev && Router.current && Router.current !== hash) {
        Router.scrollMemo[Router.current] = scrollerOf(prev).scrollTop;
      }
      Router.current = hash;
      var r = parseHash(hash);
      if (!r) { location.hash = '#/'; return; }
      /* 保存当前匹配到的路由（页面名 + ctx），供下载等逻辑判断
         「现在身处议题还是 Release」，不用各处再去解析 hash */
      Router.route = r;
      var page = P[r.name] || P.feed;
      var host = document.getElementById('view');
      var restore = Router.backNav ? (Router.scrollMemo[hash] || 0) : 0;
      host.innerHTML = '';
      host.scrollTop = 0;   /* 换页一律回到顶部；pin 页面另有自己的滚动区，是新建的，天然在顶 */
      App.setActions([]);
      /* 换页作废上一页的返回钩子（见 handleBack 3.5） */
      App.onPageBack = null;
      document.getElementById('fab').hidden = true;

      var noTab = !!page.noTab;
      document.getElementById('tabbar').hidden = noTab;
      host.classList.toggle('no-tabbar', noTab);
      /* 只看「在不在标签根」：标签页不显示返回箭头，标签页往里的
         `/explore?tab=…` 这类子页要显示 —— 以前多一个 `!(page.tab)`，
         而 P.explore 整页都带 tab:'explore'，于是子页的箭头也被吞了。 */
      App.showBack(!noTab && hash !== '#/' && !isTabPath(hash));

      var title = typeof page.title === 'function' ? page.title(r.ctx) : (page.title || 'GitLite');
      var sub = typeof page.subtitle === 'function' ? page.subtitle(r.ctx) : page.subtitle;
      App.title(title, sub);
      App.setTab(page.tab || '');
      if (page.menu) {
        App.setActions([{
          icon: 'kebab-horizontal', onClick: function () {
            UI.menu(window.I18n.t('菜单'), page.menu()).then(function (k) { if (k && page.onMenu) page.onMenu(k); });
          }
        }]);
      }

      UI.loading(true);
      var done = function () {
        UI.loading(false);
        /* 数据落地之后再还原一次：骨架那几行撑不到原位置，等真内容上来才够得着 */
        if (restore) setTimeout(applyRestore, 0);
      };
      /*
        还原滚动位置：页面内容几乎都是异步画出来的 —— 骨架只有几行时，
        把 scrollTop 设成 400 会被夹回 0，等真正的列表落地早就忘了要还原。
        所以不是「来两次」，而是**连着几帧重试**：内容一撑开就够得着，
        到位就停；页面已经换人（返回键比数据快）也停。
      */
      function applyRestore() {
        var sc = scrollerOf(host);
        var tries = 0;
        (function tick() {
          if (!sc || Router.current !== hash) return;
          if (sc.scrollTop !== restore) sc.scrollTop = restore;
          if (sc.scrollTop >= restore - 1) return;      // 到位
          if (tries++ > 12) return;                      // 撑不开就算了，别一直跑
          setTimeout(tick, 60);
        })();
      }
      try {
        var ret = page.render(r.ctx, host);
        if (restore) applyRestore();
        if (ret && ret.then) ret.then(done, done); else done();
      } catch (e) {
    
        done();
        host.innerHTML = UI.errorBox(e);
      }
      var path = hash.substring(1);
      var qi = path.indexOf('?');
      if (qi > 0) path = path.substring(0, qi);
      window.Store.set('lastPath', path);
    }
  };
  window.Router = Router;

  /**
   * 这个路径在不在底部导航栏上。
   *
   * 名单直接复用 TAB_ROOTS，不另抄一份 —— 之前两处各写一遍，改了一处漏了
   * 另一处，就是「下载管理被当成底部标签」这类问题的温床。
   */
  /* `/explore?tab=trending` 这一类：标签根页 + `?tab=` 子视图，算「往里一层」。
     与 Router.isRoot 共用同一判据，避免两处口径打架。 */
  function isTabSubView(path) {
    var raw = (path || '').replace(/^#/, '');
    var q = raw.indexOf('?');
    if (q < 0) return false;
    if (TAB_ROOTS.indexOf(raw.slice(0, q)) < 0) return false;
    return /(^|&)tab=/.test(raw.slice(q + 1));
  }

  /* 标签子视图的 key：`/explore|trending`。不是子视图就返回空串。
     用来判断「还是同一页，只是筛选项变了」—— 这种跳转走 replace。 */
  function tabSubKey(path) {
    var raw = (path || '').replace(/^#/, '');
    if (!isTabSubView(raw)) return '';
    var q = raw.slice(raw.indexOf('?') + 1).split('&'), tab = '';
    for (var i = 0; i < q.length; i++) {
      if (q[i].indexOf('tab=') === 0) { tab = q[i].slice(4); break; }
    }
    return raw.slice(0, raw.indexOf('?')) + '|' + tab;
  }

  function isTabPath(hash) {
    var raw = (hash || '').replace(/^#/, '');
    /* 与 Router.isRoot 同一口径：`/explore?tab=…` 不是标签页本身，是它下面
       的一层，得给返回箭头（以前裁掉 query 再判，子页顶栏没有返回键）。 */
    if (isTabSubView(raw)) return false;
    return TAB_ROOTS.indexOf(raw.split('?')[0]) >= 0;
  }

  /* ---------------- 底部导航 ----------------
     按压反馈和拖动都统一由胶囊那一层的 pointer 处理（见下方 initTabDrag），
     这里只留点击。指针事件会从按钮冒泡到胶囊，所以不需要在按钮上再挂一遍 ——
     挂两遍的后果是 setTabIndicatorScale 被调用两次，松手时的回弹会打架。 */
  UI.$$('#tabbar .tab').forEach(function (t) {
    t.onclick = function () {
      var name = t.getAttribute('data-tab');
      var map = { home: '/', explore: '/explore', search: '/search', profile: '/profile' };
      // 先落指示器再跳路由：否则要等页面渲染完才动，手感像是「点了没反应」
      App.setTab(name);
      /* 「清除缓存条件」：这一下算一次；攒过阈值就地清一遍再走，清完归零。
         清的那一下要出声 —— 否则「清除缓存」右侧的数字忽然归零，人不知道
         是清了还是没算上。 */
      if (App.bumpTabClick()) UI.toast(window.I18n.t('已自动清理缓存'));
      Router.go(map[name]);
    };
  });
  // 胶囊宽度随视口变化，等分步长要跟着重算，旋屏/分屏后指示器才不会错位
  window.addEventListener('resize', function () { App.paintTabIndicator(); });

  /* ---------------- 底栏跟手拖动 ----------------
     把整条胶囊当成一个可拖的滑块：按住往左右划，指示器实时跟手，
     松手吸附到最近一格并切页。

     为什么用 pointer 事件而不是 touch：
       pointer 一套就能覆盖触摸和鼠标，桌面调试和真机行为一致，
       setPointerCapture 还能保证手指划出胶囊范围也不会丢事件。

     为什么必须做「纵向放弃」判定：
       底栏只有 64px 高，用户很容易在划页面时误触到它。起手 8px 内如果
       纵向位移大于横向，判定不是横滑手势，直接不接管 —— 否则页面就划不动了。
     下面两个监听器一个挂胶囊、一个挂每个 tab：
       - 挂胶囊：处理在胶囊空白处（内衬、格子之间）起手的情况
       - 挂 tab：处理从按钮上起手的情况，按钮自身有 :active 反馈，两边都要管 */
  (function initTabDrag() {
    var bar = document.getElementById('tabbar');
    if (!bar) return;
    var startX = 0, startY = 0, baseX = 0, moved = false, decided = false, active = false, pid = null;

    function onDown(e) {
      if (App._tabIdx < 0) return;       // 无选中页（详情页）时底栏是隐藏的
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      active = true; pid = e.pointerId;
      startX = e.clientX; startY = e.clientY;
      baseX = App._tabIdx * App._tabStep();
      App._indX = baseX;
      moved = false; decided = false;
      App.setTabIndicatorScale(1.06, .9);
    }

    function onMove(e) {
      if (!active || e.pointerId !== pid) return;
      var dx = e.clientX - startX, dy = e.clientY - startY;
      if (!decided) {
        // 前 8px 定性质：纵向为主就放弃，把页面滚动的权利还给用户
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        decided = true;
        if (Math.abs(dy) > Math.abs(dx)) { onCancel(); return; }
        App._dragging = true;
        // 接管之后关掉过渡，位移直接跟手，绝不能有缓动延迟
        bar.classList.add('dragging');
        var ind = document.getElementById('tab-ind');
        if (ind) ind.style.transition = 'none';
        try { bar.setPointerCapture(pid); } catch (err) {
    }
      }
      moved = true;
      var step = App._tabStep();
      var max = step * ((UI.$$('#tabbar .tab').length || 1) - 1);
      // 拖到两端之外要有阻尼：位移按 1/3 折算，给出「到头了」的手感
      var x = baseX + dx;
      if (x < 0) x = x / 3;
      else if (x > max) x = max + (x - max) / 3;
      App.dragTabIndicator(x);
    }

    function finish(e) {
      if (!active || (e && e.pointerId !== pid)) return;
      active = false;
      bar.classList.remove('dragging');
      var ind = document.getElementById('tab-ind');
      if (ind) ind.style.transition = '';
      App.setTabIndicatorScale(1, 1);
      if (App._dragging) {
        try { bar.releasePointerCapture(pid); } catch (err) {
    }
        App.settleTabIndicator();
      }
      App._dragging = false;
      pid = null;
    }

    function onCancel(e) {
      if (!active || (e && e.pointerId && e.pointerId !== pid)) return;
      active = false; decided = true;
      bar.classList.remove('dragging');
      var ind = document.getElementById('tab-ind');
      if (ind) ind.style.transition = '';
      App.setTabIndicatorScale(1, 1);
      App._dragging = false;
      App.paintTabIndicator();   // 回弹到当前格
      pid = null;
    }

    bar.addEventListener('pointerdown', onDown);
    bar.addEventListener('pointermove', onMove);
    bar.addEventListener('pointerup', finish);
    bar.addEventListener('pointercancel', onCancel);

    // 拖动结束后浏览器还会补一个 click。如果不拦，松手就会顺手把
    // 「手指停在哪一格的按钮」也点一遍，出现切了两页的怪事。
    bar.addEventListener('click', function (e) {
      if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; }
    }, true);
  })();

  /* ---------------- 自定义背景图的存放（IndexedDB） ----------------
   *
   * 为什么不塞进设置：Store.set 每次都把整份设置 JSON 重写一遍。
   * 一张缩过的背景图也有 200~500KB（data URL 还要再涨 1/3），塞进 settings
   * 会让每次改设置都拖着它走；更要命的是它属于「设置文件」，一旦写坏就是
   * 整份设置一起坏。以前还有 localStorage 5MB 配额这一层 —— 撑爆之后设置会
   * **静默存不上**（try/catch 吞掉），
   * 用户改什么都不生效。IndexedDB 没这个压力。
   *
   * 也不放进「清除缓存」的清扫范围：它属于用户自己选的资料，
   * 与「清缓存保留全部设置」是同一个口径。
   */
  var _bgDB = null;
  function bgDb() {
    if (_bgDB) return _bgDB;
    _bgDB = new Promise(function (resolve, reject) {
      var r;
      try { r = indexedDB.open('gh_bg', 1); } catch (e) { reject(e); return; }
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error || new Error('indexedDB')); };
    }).catch(function (e) { _bgDB = null; throw e; });   // 失败不缓存，下次还能重试
    return _bgDB;
  }
  function bgTx(mode, fn) {
    return bgDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var req = fn(db.transaction('kv', mode).objectStore('kv'));
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  /* ---------------- 启动页可选去向 ---------------- */
  /*
    一张表驱动：设置页那张单选面板、设置行右侧的当前值、开机跳转，三处都读它。

    以前只有底栏四个标签，值就是 'home' / 'explore' …，跳转靠 boot 里那张小 map；
    现在多了「我的 → 查看合集」的八行和「首页 → 快捷地址」，再散着写必然出现
    「面板里选得到、开机时不认」的错配 —— 所以合成一张表。

    path 里的 `me:` 前缀表示「要用登录名才拼得出来」：`me:repos` → `/<login>?tab=repos`。
    action 表示「不是一条路由，而是一个动作」：最近动态是面板，快捷地址是首页那枚按钮。
  */
  App.startTargets = function () {
    var t = window.I18n.t;
    return [
      { key: 'home', icon: 'home', label: t('settings.startTab.home'), path: '/' },
      { key: 'explore', icon: 'telescope', label: t('settings.startTab.explore'), path: '/explore' },
      { key: 'search', icon: 'search', label: t('settings.startTab.search'), path: '/search' },
      { key: 'profile', icon: 'person', label: t('settings.startTab.profile'), path: '/profile' },
      '-',
      /* 「我的 → 查看合集」面板里的每一行，顺序与那张面板一致 */
      { key: 'repos', icon: 'repo', label: t('me.repos'), path: 'me:repos', needLogin: true },
      { key: 'stars', icon: 'star', label: t('me.stars'), path: 'me:stars', needLogin: true },
      { key: 'issues', icon: 'issue-opened', label: t('me.issues'), path: '/issues/mine', needLogin: true },
      { key: 'prs', icon: 'git-pull-request', label: t('me.prs'), path: '/pulls/mine', needLogin: true },
      { key: 'gists', icon: 'code-square', label: t('me.gists'), path: '/gists', needLogin: true },
      { key: 'orgs', icon: 'organization', label: t('me.orgs'), path: 'me:orgs', needLogin: true },
      { key: 'notifs', icon: 'bell', label: t('me.notifications'), path: '/notifications', needLogin: true },
      { key: 'events', icon: 'pulse', label: t('最近动态'), action: 'events', needLogin: true },
      '-',
      /* 首页顶部那枚可自定义按钮（`home_shortcut`）：开机就按它分流打开 */
      { key: 'hslink', icon: 'link-external', label: t('首页-快捷地址'), action: 'homeshortcut' }
    ];
  };

  /* 老存档里的键 → 现在的键。'notifications' 是「通知」还挂在底栏那年的写法：
     它对应的是同一个页面，直接把人的选择接过去，比一律回落首页更讲道理。 */
  var START_ALIAS = { notifications: 'notifs' };

  /** 按 key 取一项；不认识的值回落到首页 */
  App.startTarget = function (key) {
    key = START_ALIAS[key] || key;
    var list = App.startTargets(), first = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] === '-') continue;
      if (!first) first = list[i];
      if (list[i].key === key) return list[i];
    }
    return first;
  };

  /**
   * 「启动页」选择面板。
   *
   * 入口在「我的」页的「设置」按钮下方那一行。设置页里不再放第二份 ——
   * 同一个面板两个入口，加一个去向就得两处对齐文案与当前值，迟早不一致。
   * 需要登录的去向在未登录时只提示、不写存档（存了也跳不动）。
   */
  App.startTabSheet = function () {
    var s = window.Store.settings || window.Store.load();
    window.UI.choose(window.I18n.t('settings.startTab'), App.startTargets(), s.startTab, function (v) {
      var t = App.startTarget(v);
      if (t.needLogin && !window.Session.isLogin) return window.UI.toast(window.I18n.t('请先登录'));
      window.Store.set('startTab', v);
      window.Router.reload();
    });
  };

  /** 当前登录名；没拿到 /user 时是空串 */
  function meLogin() {
    var u = window.Session && window.Session.user;
    return (u && u.login) || '';
  }

  /** `me:repos` → `/<login>?tab=repos`；登录名还没到手时返回 null */
  function startPath(t) {
    if (!t || !t.path) return null;
    if (t.path.indexOf('me:') !== 0) return t.path;
    var login = meLogin();
    return login ? '/' + login + '?tab=' + t.path.slice(3) : null;
  }

  /**
   * 开机补跳。
   *
   * 两类去向不能在第一帧就判：
   *   · `me:` 开头的那几条要用登录名拼路由，/user 有时还没回来；
   *   · 「最近动态」是面板、要先落在「我的」页，「快捷地址」要等首页建好。
   * 所以放到 render 之后再补，最多等 3 秒 —— 还是拿不到登录名就停在首页，
   * 不做「跳到 #undefined」那种事。
   */
  function startDeferred(t) {
    var tries = 0;
    (function step() {
      if (tries++ > 25) return;
      if (t.action === 'events') {
        var lg = meLogin();
        if (!lg) { setTimeout(step, 120); return; }
        if (String(location.hash).indexOf('#/profile') !== 0) window.Router.replace('/profile');
        setTimeout(function () { try { if (window.RepoTools) window.RepoTools.events(lg); } catch (e) { } }, 420);
        return;
      }
      if (t.action === 'homeshortcut') {
        setTimeout(function () { try { if (window.HomeShortcut) window.HomeShortcut.open(); } catch (e) { } }, 420);
        return;
      }
      var p = startPath(t);
      if (!p) { setTimeout(step, 120); return; }
      if (p !== '/') window.Router.replace(p);
    })();
  }

  /* ---------------- 启动 ---------------- */
  /**
   * 清掉历史版本遗留在 localStorage 里的明文令牌。
   *
   * 早期版本把令牌用明文存在 gh_token / gh_saved_token 两个键里。
   * 现在虽然不写了，但老用户升级上来之后那两个键还在原地躺着 ——
   * 必须主动抹掉，否则修了等于没修。
   */
  function purgeLegacyToken() {
    try {
      ['gh_token', 'gh_saved_token'].forEach(function (k) {
        if (localStorage.getItem(k) !== null) localStorage.removeItem(k);
      });
    } catch (e) {
    }
  }

  function start() {
    purgeLegacyToken();
    /* 界面语言：把 HTML 里那些写死的中文（底栏、启动屏）换成当前语言。
     * 必须赶在首帧之前 —— 晚了会先闪一下中文再跳成别的语言。
     * 页面里由 JS 生成的文案不走这条路，它们每次 render 都会重新调 t()。 */
    try { if (window.I18n) window.I18n.applyDom(document); } catch (e) {
    }
    window.iconFill();
    try { if (window.UI && UI.startRateTicker) UI.startRateTicker(); } catch (e) { }
    App.applySafeInsets(); // 必须先拿真实状态栏高度：顶栏高度和 #view 的让位量都依赖它
    App.detectGlassSupport(); // 玻璃能力要落在首帧之前，不支持时 CSS 降级规则才来得及生效
    App.applyTheme();
    App.applySurfaceT();   // 全局透明度：首帧前把浓度钉在根节点，否则会先实一下再变
    App.applyCodeFont();   // 代码字号：首帧前把变量钉在根节点
    App.applyBackground(); // 自定义背景图：读 IndexedDB 是异步的，先发出去，图到了再铺
    // 旋转屏幕 / 手势导航切换都会改变安全区，跟着重算
    window.addEventListener('resize', function () { App.applySafeInsets(); });
    window.addEventListener('orientationchange', function () { App.applySafeInsets(); });
    /* 系统主题变化的监听。媒体查询这条只在浏览器/支持的 WebView 上有效，
       所以另外挂在 AppOnResume 上（见下）—— 从系统设置改完主题切回 App 时，
       Activity 会 resume，那时再对一次系统的权威值，保证跟随系统不跑偏。 */
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', function () { if (window.Store.get('theme') === 'auto') App.applyTheme(); });
    }

    var token = window.Session.init();
    var boot = function () {
      document.getElementById('splash').remove();
      document.getElementById('app').hidden = false;
      var hash = location.hash;
      var pendingStart = null;
      if (!hash || hash === '#' || hash === '#/') {
        /* 启动页：App.startTargets() 那张表是唯一的一份，这里只做分流。
           不认识的老值（比如底栏撤掉「通知」那年留下的 'notifications'）
           由 startTarget() 回落成首页，不会拼出 '#undefined'。 */
        var st = App.startTarget(window.Store.get('startTab') || 'home');
        var sp = startPath(st);
        if (window.Session.isLogin) {
          if (st.action) {
            pendingStart = st;                       // 面板 / 按钮类：render 之后再动
            if (st.action === 'events') location.replace('#/profile');
          } else if (sp && sp !== '/') {
            location.replace('#' + sp);
          } else if (st.path && st.path.indexOf('me:') === 0) {
            pendingStart = st;                       // 登录名还没到手，补跳
          }
        }
      }
      Router.render();
      if (pendingStart) startDeferred(pendingStart);
      /* 未读通知检测：按设置里的周期（默认 5 分钟）轮询一次未读数，
         有未读才在顶栏挂那颗铃铛。条目的读取仍在通知页自己做，
         这里只问「有几条」。 */
      if (window.Session.isLogin) App.startNotifPoll();
      /* 下载角标连同它的轮询一起删了（用户要求）：右上角下载入口只剩图标，
         不再定期调用 downloadStatus() 去算「还有几个在跑」。 */

      /* 按用户要求，本版删除了应用自身的更新检测（启动检查 / 回到前台复查 /
         设置里的「检查更新」都一并去掉）。App 不会再向任何更新源发起请求，
         也不会再弹更新提示，装哪个版本就一直是什么版本。 */
    };

    /*
      访问策略。三条路都要判，一条都不能漏：
        · 有令牌且 me() 通 → 拿真实 ID 判
        · 有令牌但 me() 不通（断网 / 令牌失效）→ 用记住的 ID 判
        · 没令牌（未登录 / 已退出）→ 同样用记住的 ID 判

      以前只在第一条路判，另外两条直接 boot() —— 于是「登录时断网」
      和「退出登录再断网」都能直接进去，名单形同虚设。
    */
    function gate(uid, strict) {
      if (!window.Blocklist) { boot(); return; }
      window.Blocklist.check(uid, strict).then(function (v) {
        boot();
        /* 放行了就把上次的原因清掉，别让下一轮拦截页沿用旧文案 */
        if (v < 2) App._lockReason = '';
        if (v >= 2) App.lockView();
      }).catch(function () { boot(); });
    }

    if (token) {
      meRetry(3).then(function (r) {
        /* r.data 必须是对象才认。
         * 解析失败（网络层把 body 弄丢、返回空串等）时 r.data 是 null，
         * 这里若直接赋值，后面任何读 user.login 的地方都会抛
         * "Cannot read properties of null"，整个首页白屏只剩一个报错。
         * 与其让一处小故障炸掉整个页面，不如当成「没登录」继续启动。 */
        if (r && r.data && typeof r.data === 'object') {
          window.Session.user = r.data;
          /* 登记进账号串：这样「切换账号」里能看到它，下次不用重新粘贴令牌 */
          try { window.Session.register(r.data); } catch (e) {
    }
        } else {
          window.Session.user = null;
        }
        gate(r && r.data ? r.data.id : 0);
      }).catch(function (e) {
        /*
          ⚠️ 这里以前无条件 gate(0, true) —— 不管是 401 还是断网都按拦处理。

          401 时 forget() 已经把记住的 ID 清掉了（这是对的，不能记住一张
          废令牌），于是 check() 里 n=0，只能靠 strict 决定；strict 又是
          恒 true，结果必定判 3 —— 铺出「需要联网完成一次验证」。

          可失败原因压根不是网络：满格 5G 也救不回一张废令牌，自动重试
          每次都是 401，永远成功不了，人就卡在那页出不去。

          现在按原因分开：
            · 401（令牌作废）→ 放行回登录页，让人重新登录。
              拦着没意义：作废令牌什么都做不了，跟「退出登录」等价，
              放他出去换令牌才是正解。
            · 网络类失败 → 才 fail-closed，等联网后自动重试放行。
        */
        var offline = App.isOfflineFail(e);
        if (!offline) {
          /* 401/403：令牌已被证明不能用，不能「记住」—— 记住它，
             下次打开就会回填一个登不进去的令牌，用户只会以为是 App 坏了。 */
          window.Session.forget();
          App._lockReason = 'token';
          UI.toast(window.I18n.t('登录状态已失效，请重新登录'));
        } else {
          App._lockReason = 'net';
        }
        gate(0, offline);
      });
    } else gate(0);

    window.addEventListener('hashchange', function () {
      /*
        回退时 popstate 已经渲染过（并且还原了滚动位置），这里再渲染一次
        会把刚还原的位置冲掉 —— hash 没变就跳过。
      */
      if ((location.hash || '#/') === Router.current) return;
      Router.backNav = true;      // 单独由 hashchange 触发的，多半也是前进/后退
      Router.render();
      Router.backNav = false;
    });

    /*
      浏览器/系统返回键的回退入口。
      用 popstate 而不是只靠 hashchange：pushState 产生的条目不会触发
      hashchange，只有 popstate 能捕获回退，并用 state.depth 还原层级。
    */
    window.addEventListener('popstate', function (e) {
      var d = e && e.state && typeof e.state.depth === 'number' ? e.state.depth : null;
      if (d !== null) routeDepth = Math.max(0, d);
      else routeDepth = Math.max(0, routeDepth - 1);
      Router.backNav = true;
      Router.render();
      Router.backNav = false;
    });

    /*
      下拉刷新（顶部下拉手势）

      这里必须做「手势方向判定」，否则会误伤所有横向滚动的条：仓库页那一排
      tab（代码/议题/拉取请求/Actions/发布/更多）、文件树的面包屑，都是
      overflow-x: auto 的横向滚动容器。手指横着划不可能绝对水平，必然带竖向
      抖动，只按 dy 判断的话，dy 攒到 70px 就触发 reload —— 用户看到的就是
      「在 tab 栏上拖一下，页面自己刷新了，还把拉到最右的位置弹回最左」。

      判定规则（一次手势只判定一次，判定后不再改判）：
        1. 起点落在某个可横向滚动的容器里 → 这次手势归那个容器，页面不接管；
        2. 否则比较 |dx| 与 |dy|：横向位移占优 → 同样放弃；
        3. 只有明确是竖向下拉（dy > 0 且竖向占优）才继续走刷新逻辑。

      另外：判定前留 8px 死区，手指刚落下时的微小抖动不参与判定，避免
      「点一下 tab 就被判成横向」这种误杀（真要竖向下拉的人不会只动 8px）。
    */
    var view = document.getElementById('view');
    var startX = 0, startY = 0, pulling = false, decided = false, xHost = null;
    var DEAD_ZONE = 8, REFRESH_DIST = 70;

    /** 从 target 往上找第一个真正能横向滚动的祖先（含自身），找不到返回 null */
    function findScrollableX(el) {
      while (el && el !== view && el.nodeType === 1) {
        if (el.scrollWidth - el.clientWidth > 2) {
          var ox = window.getComputedStyle(el).overflowX;
          if (ox === 'auto' || ox === 'scroll') return el;
        }
        el = el.parentElement;
      }
      return null;
    }

    view.addEventListener('touchstart', function (e) {
      if (view.scrollTop > 0 || !e.touches || !e.touches[0]) { pulling = false; return; }
      var t = e.touches[0];
      startX = t.clientX; startY = t.clientY;
      pulling = true; decided = false;
      xHost = findScrollableX(e.target);
    }, { passive: true });

    view.addEventListener('touchmove', function (e) {
      if (!pulling || !e.touches || !e.touches[0]) return;
      var t = e.touches[0];
      var dx = t.clientX - startX, dy = t.clientY - startY;

      if (!decided) {
        if (Math.abs(dx) < DEAD_ZONE && Math.abs(dy) < DEAD_ZONE) return;
        decided = true;
        // 起点在横向滚动容器里，或手指主要在横着走 → 交给那个容器，页面不接管
        if (xHost || Math.abs(dx) > Math.abs(dy)) { pulling = false; return; }
      }
      if (dy > REFRESH_DIST && view.scrollTop <= 0) {
        pulling = false; UI.haptic();
        // 下拉刷新同样要先清缓存：菜单「刷新」和下拉手势都只是 Router.reload，
        // 而不少页面（首页 /user 60s、/user/repos 30s、搜索 5 分钟）带内存缓存，
        // 不清的话手势拉到底、请求却命中旧缓存，用户看到的就是「拉了没反应」。
        try { window.API.clearCache(); } catch (e) {
    }
        Router.reload();
      }
    }, { passive: true });

    function endPull() { pulling = false; decided = false; xHost = null; }
    view.addEventListener('touchend', endPull, { passive: true });
    view.addEventListener('touchcancel', endPull, { passive: true });

    /*
      下载委托：**唯一**的下发口。

      发布页的附件行和右上角「下载」图标都只带 data-dl / data-n，
      处理函数统一在这里取（window.Pages.releaseDownloadFrom）。

      为什么不再逐个 onclick 绑：页面内容会被翻译回填、骨架屏重绘、
      路由复用容器，重刷一次新节点上就没有处理函数了 —— 用户看到的是
      「点了没提示、也没效果」，而且连报错都不会有。挂在 document 上，
      DOM 怎么变都不影响点击。

      捕获阶段 + stopPropagation：避免同一次点击又触发别的委托
      （比如 a[target=_blank] 那条把 Release 附件当外链丢给浏览器）。
    */
    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-dl]') : null;
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      if (window.Pages && typeof window.Pages.releaseDownloadFrom === 'function') {
        window.Pages.releaseDownloadFrom(el);
      }
    }, true);

    // 兜底委托：任何带 data-go / data-p 的元素都能导航
    // 用标记位去重，已单独绑定 onclick 的元素不会重复触发
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var hit = t.closest('[data-go],[data-p]');
      if (!hit || hit.__bound) return;
      var dest = hit.getAttribute('data-go') || hit.getAttribute('data-p');
      if (dest) { e.preventDefault(); window.Router.go(dest); }
    }, true);

    // 外链统一由应用接管（网页进内置浏览器，非网页 scheme 才交系统）
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[target="_blank"]') : null;
      if (!a) return;
      /* 正文里的图片让路：GitHub 把上传的截图包在 <a target=_blank> 里，
       * 点图片应该看大图（md.js 绑的），长按才是打开这个链接页。
       * 这里挂在捕获阶段，跑在 img 自己的 onclick 之前 —— 不让路的话
       * 内嵌浏览器直接就开了，「查看大图」永远轮不到出场。 */
      if (e.target.tagName === 'IMG' && e.target.closest('.md')) return;
      e.preventDefault();
      var href = a.getAttribute('href') || '';
      if (/^https?:/i.test(href)) {
        /* 网页链接不再甩去系统浏览器：应用自己接（内置浏览器里能看、能下载、能翻） */
        var n = window.NativeBridge || {};
        if (n.openLink) n.openLink(href, '');
        else if (n.openInApp) n.openInApp(href, '');
        else window.open(href, '_blank');
      } else if (/^(mailto:|tel:)/i.test(href)) {
        if (window.NativeBridge && NativeBridge.openExternal) NativeBridge.openExternal(href);
      }
    }, true);

    // 原生侧触发的刷新/返回
    window.AppOnResume = function () {
        /* #16：恢复快照后重画。图标是 icons.js 同步注入的 <svg>，
           底栏胶囊指示器按视口宽度算等分步长；快照里若留着旧宽度或空占位，
           挂后台重进就会「某些图标错位」。纯幂等，不重载、不丢滚动位置。 */
        try { if (window.iconFill) window.iconFill(document); } catch (e) {}
        try { if (window.App && App.paintTabIndicator) App.paintTabIndicator(); } catch (e) {}
        try { if (window.App && App.applySafeInsets) App.applySafeInsets(); } catch (e) {}
        /* 部分 ROM 回前台时视口尚未稳定，延迟一帧再补一次 */
        setTimeout(function () {
          try { if (window.iconFill) window.iconFill(document); } catch (e) {}
          try { if (window.App && App.paintTabIndicator) App.paintTabIndicator(); } catch (e) {}
            try { if (window.App && App.applySafeInsets) App.applySafeInsets(); } catch (e) {}
        }, 140);
      /* 安全区可能变了（横竖屏、导航方式切换、部分机型状态栏高度随设置变化），
         每次回前台都对一次。 */
      App.applySafeInsets();
      /* 从系统设置里改完深浅色再切回来时，WebView 的媒体查询往往不触发，
         这里借 resume 重新对一次系统的权威值，保证「跟随系统」不跑偏。 */
      if ((window.Store.get('theme') || 'auto') === 'auto') App.applyTheme();
      /*
        切回前台时补一次验证。

        典型场景：断网被拦 → 切出去开数据/WiFi → 切回来。
        不补这一下的话，只能干等轮询那一轮（最多几十秒），
        用户会以为卡死了。
      */
      try {
        if (window.Blocklist && window.Blocklist.state() >= 2) {
          App.reverify().then(function (v) { if (v >= 2) App.lockView(); });
        }
      } catch (e) {
     /* 忽略 */ }
      /* 回前台补一次未读数：定时器在后台不跑（refreshUnread 里判 document.hidden），
         不补的话得干等下一个周期，中间这段时间图标是旧数。 */
      try { if (window.Session && Session.isLogin) App.refreshUnread(); } catch (e) {}
    };
  /* 恢复历史快照 / bfcache 时 pageshow 一定派发，比只等 onResume 更兜底。
     #16（vivo Y33s 报告）与 ColorOS 后台冻结后的一加 ACE 都走这条路径。 */
  window.addEventListener('pageshow', function () {
    try { if (window.iconFill) window.iconFill(document); } catch (e) {}
    try { if (window.App && App.paintTabIndicator) App.paintTabIndicator(); } catch (e) {}
    try { if (window.App && App.applySafeInsets) App.applySafeInsets(); } catch (e) {}
    setTimeout(function () {
      try { if (window.App && App.paintTabIndicator) App.paintTabIndicator(); } catch (e) {}
      }, 140);
  });


    initKeyboardAware();
  }

  /**
   * 键盘感知：把键盘占用的高度写入 CSS 变量 --kb，并同步 --vvh（可视视口高度）。
   * 底部弹层据此抬到键盘之上，保证表单输入框始终可见。
   *
   * 关键点：这里不能依赖「窗口变小」来判断键盘，因为 WebView 在 adjustPan 下
   * 窗口尺寸不变；统一用 visualViewport 与 layout viewport 的高度差来算。
   */
  function initKeyboardAware() {
    var vv = window.visualViewport;
    var root = document.documentElement;
    var raf = 0;

    function measure() {
      var layoutH = window.innerHeight || root.clientHeight || 0;
      var vvH = (vv && vv.height) ? vv.height : layoutH;
      var kb = Math.max(0, Math.round(layoutH - vvH));
      // 小于一个键盘的最小高度时视为没弹出，避免地址栏收缩等噪声
      if (kb < 120) kb = 0;
      var prev = root.style.getPropertyValue('--kb');
      var next = kb + 'px';
      if (prev !== next) root.style.setProperty('--kb', next);
      root.style.setProperty('--vvh', Math.round(vvH) + 'px');
      root.classList.toggle('kb-open', kb > 0);

      // 键盘弹出后，把被遮住的输入框滚进可视区域
      if (kb > 0) {
        ensureSheetVisible();
        ensureViewVisible();
      }
    }

    /**
     * 把滚动容器里被键盘遮住的输入框滚上来。
     *
     * 主页面（#view）和底部弹层（.sheet-body）共用同一套算法。
     * 以前只做了弹层那一支，整页表单没人管 —— 编辑 Gist、新建 Issue、
     * 写评论这类页面里，输入框落在键盘线以下就再也露不出来，
     * 用户打字看不见自己写了什么。
     *
     * 优先滚当前聚焦的那个（用户此刻就在它里面打字），
     * 焦点不在输入框时才退而找第一个被遮住的。
     */
    function ensureVisible(container) {
      if (!container) return;
      var kb = parseInt(root.style.getPropertyValue('--kb'), 10) || 0;
      if (kb <= 0) return;
      var limit = window.innerHeight - kb;
      var boxRect = container.getBoundingClientRect();
      var visibleBottom = Math.min(limit, boxRect.bottom);

      var ae = document.activeElement;
      var target = null;
      if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && container.contains(ae)) {
        target = ae;
      } else {
        var nodes = container.querySelectorAll('input, textarea, select, [contenteditable="true"]');
        for (var i = 0; i < nodes.length; i++) {
          var rr = nodes[i].getBoundingClientRect();
          if (rr.height > 0 && rr.bottom > visibleBottom - 8) { target = nodes[i]; break; }
        }
      }
      if (!target) return;

      /* 撑满内容的就地编辑区不参与这一套：它比可视区还高，
         算出来的 delta 一定超出可滚范围，最后会掉进下面那个
         scrollIntoView(center) 兜底，把光标甩到看不见的地方。
         它的光标定位由 UI.editReveal 自己管。 */
      if (target.hasAttribute && target.hasAttribute('data-grow')) return;

      var tr = target.getBoundingClientRect();
      /* 余量 16px：贴着键盘线会看不出光标，留出一行更舒服 */
      if (tr.bottom <= visibleBottom - 16) return;

      var delta = tr.bottom - visibleBottom + 16;
      var max = Math.max(0, container.scrollHeight - container.clientHeight);
      container.scrollTop = Math.min(max, container.scrollTop + delta);
      /* 滚到底仍露不出来（控件比可视区还高）时用块居中兜底 */
      if (target.getBoundingClientRect().bottom > visibleBottom - 8) {
        try { target.scrollIntoView({ block: 'center' }); } catch (e) {
     }
      }
    }

    function ensureViewVisible() {
      /* 键盘动画 200ms 左右才结束，早于这个点量到的高度是中间态 */
      setTimeout(function () { ensureVisible(document.getElementById('view')); }, 120);
    }

    /**
     * 弹层内容可能在视口之外（例如底部弹层里的靠下字段）。
     * 键盘弹出后，把第一个落在键盘线以下的表单控件滚进可视区。
     */
    function ensureSheetVisible() {
      setTimeout(function () {
        var sheetRoot = document.getElementById('sheet-root');
        if (!sheetRoot || !sheetRoot.classList.contains('show')) return;
        ensureVisible(sheetRoot.querySelector('.sheet-body'));
      }, 120);
    }

    function schedule() {
      if (raf) return;
      raf = requestAnimationFrame(function () { raf = 0; measure(); });
    }

    if (vv) {
      vv.addEventListener('resize', schedule);
      vv.addEventListener('scroll', schedule);
    }
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);

    // 输入框获得焦点时也要重新测量（部分机型键盘动画结束才更新尺寸）
    document.addEventListener('focusin', function () { schedule(); setTimeout(schedule, 260); }, true);

    // 弹层打开时重置一次，避免上一个页面的键盘状态残留
    window.addEventListener('hashchange', function () { root.style.setProperty('--kb', '0px'); });

    measure();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

/* ============================================================
   顶栏发丝线（iOS 15+ 行为）
   iOS 的导航栏在「内容滚到它下面之前」是完全没有下边框的，
   看上去跟背景融成一片；只有内容开始从下面穿过去，底边才浮出
   一条 0.5px 的发丝线，用来把导航栏和内容划开。
   这条线没法纯靠 CSS 判断，得跟着滚动状态开关类名。
   类名压在 #appbar 上，只有 .is-scrolled 时才画出那条线。
   ============================================================ */
(function () {
  var bar = document.getElementById('appbar');
  var view = document.getElementById('view');
  if (!bar || !view) return;

  var last = null;
  function sync() {
    var on = (view.scrollTop || 0) > 1;
    if (on === last) return;
    last = on;
    bar.classList.toggle('is-scrolled', on);
  }

  view.addEventListener('scroll', sync, { passive: true });
  // 切页面后滚动位置归零，类名要跟着撤掉
  window.addEventListener('hashchange', function () { setTimeout(sync, 60); });
  sync();
})();
